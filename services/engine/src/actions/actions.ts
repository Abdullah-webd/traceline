import type { ActionPreview, Dossier } from "@traceline/contracts";
import { and, eq, inArray, lt } from "drizzle-orm";
import { z } from "zod";
import { code, codeBlock, doc, h, p, strong, text, textDoc, ul } from "../atlassian/adf.ts";
import { ApiError } from "../atlassian/http.ts";
import type { JiraClient } from "../atlassian/jira.ts";
import { TokenUnavailableError } from "../auth/tokens.ts";
import { env } from "../config.ts";
import { db, schema } from "../db/client.ts";
import { changeById } from "../investigation/change-store.ts";
import type { Change } from "../investigation/ports.ts";
import { data, STATUS_UPDATE } from "../investigation/prompts.ts";
import { byId, dossierOf, evidenceOf, type Investigation } from "../investigation/runs.ts";
import { signConfirm, verifyConfirm } from "../lib/crypto.ts";
import { UserError } from "../lib/errors.ts";
import { announce } from "../lib/events.ts";
import { log } from "../lib/log.ts";
import { ask, Budget } from "../llm/client.ts";
import { sampleChanges, sampleFor } from "../sample/sample.ts";
import { audit, bitbucketFor, confluenceAs, issueUrl, jiraAs, type Tenant } from "../tenants.ts";
import { postmortemStorage, writePostmortem } from "./postmortem.ts";
import { planRevert, type RevertPlan } from "./revert.ts";
import type { Action } from "./view.ts";

const a = schema.action;

interface Context {
  tenant: Tenant;
  accountId: string;
  action: Action;
  run: Investigation;
  dossier: Dossier;
  jira: JiraClient;
}
interface Result {
  text: string;
  url?: string | null;
}

export async function load(tenant: Tenant, accountId: string, actionId: string, issueId: string): Promise<Context> {
  const [action] = /^[0-9a-f-]{36}$/i.test(actionId)
    ? await db()
        .select()
        .from(a)
        .where(and(eq(a.id, actionId), eq(a.tenantId, tenant.id)))
    : [];
  const run = action ? await byId(action.investigationId) : null;
  const dossier = run ? await dossierOf(run.id) : null;
  if (!action || !run || !dossier || run.issueId !== issueId)
    throw new UserError("This action is no longer available. Reload the panel.", 404);
  return { tenant, accountId, action, run, dossier, jira: await jiraAs(tenant, accountId) };
}

const keysOf = (action: Action) => z.object({ issueKeys: z.array(z.string()) }).parse(action.payload).issueKeys;
const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

/* ---------- Revert ---------- */
async function revertPlan(
  ctx: Context,
): Promise<{ change: Change; plan: RevertPlan; bb: Awaited<ReturnType<typeof bitbucketFor>> }> {
  if (await sampleFor(ctx.tenant.id, ctx.run.issueId))
    throw new UserError("The sample shop's code cannot be changed, so this revert is a preview only.", 409);
  const workspaceId = ctx.tenant.bbWorkspaceId;
  if (!workspaceId)
    throw new UserError("Bitbucket is not connected. A Jira admin can connect it in the Traceline settings.");
  const { changeId } = z.object({ changeId: z.string() }).parse(ctx.action.payload);
  const change = await changeById(workspaceId, changeId);
  if (!change) throw new UserError("The suspect change is no longer in Traceline's index.", 404);
  const bb = await bitbucketFor(workspaceId);
  // The pull request is opened by the app, so check the person could have opened it themselves.
  if (!(await bb.canWrite(change.repo, ctx.accountId)))
    throw new UserError(`You need write access to ${change.repo} in Bitbucket to open a revert.`, 403);
  return { change, plan: await planRevert(bb, change), bb };
}

const revertDescription = (ctx: Context, change: Change) =>
  [
    `Reverts ${change.prId ? `pull request #${change.prId}` : change.commit} (${change.title}).`,
    `Traceline found this change to be the most likely cause of ${ctx.run.issueKey}.`,
    `Why: ${ctx.dossier.hypotheses[0]?.mechanism ?? ""}`,
    `Incident: ${issueUrl(ctx.tenant, ctx.run.issueKey)}`,
    "Every file restored here is unchanged since the original merge. Review before merging.",
  ].join("\n\n");

async function runRevert(ctx: Context): Promise<Result> {
  const { change, plan, bb } = await revertPlan(ctx);
  const existing = await bb.openPullRequestFrom(change.repo, plan.branch);
  if (existing)
    return { text: `Revert pull request #${existing.id} is already open`, url: existing.links?.html?.href ?? null };
  if (plan.blockers.length)
    throw new UserError(`This change cannot be reverted automatically. ${plan.blockers.join(" ")}`, 409);
  // A branch without a pull request means an earlier attempt stopped halfway; the commit is already there.
  if (!(await bb.branchHead(change.repo, plan.branch)))
    await bb.commitFiles(change.repo, {
      branch: plan.branch,
      parent: plan.head,
      message: `${plan.title}\n\nOpened from ${ctx.run.issueKey} by Traceline.`,
      files: plan.files,
    });
  const pr = await bb.openPullRequest(change.repo, {
    title: plan.title.slice(0, 250),
    description: revertDescription(ctx, change),
    source: plan.branch,
    destination: plan.baseBranch,
  });
  const url = pr.links?.html?.href ?? null;
  await ctx.jira
    .addComment(
      ctx.run.issueKey,
      doc(p(text("Opened "), text(`revert pull request #${pr.id}`, url ?? undefined), text(" for review."))),
      true,
    )
    .catch((error: Error) => log.warn({ err: error.message }, "could not comment about the revert"));
  return { text: `Opened revert pull request #${pr.id} for review`, url };
}

/* ---------- Hotfix ticket ---------- */
async function hotfix(ctx: Context) {
  const { dossier, run, tenant, jira } = ctx;
  const projects = await jira.projects();
  const own = run.issueKey.replace(/-\d+$/, "");
  const candidates = [...tenant.config.incidentProjects, own, tenant.config.spike.targetProject];
  // Engineering work belongs in a software project when one is configured, not in the support queue.
  const project =
    candidates.map((k) => projects.find((x) => x.key === k && x.type === "software")).find(Boolean) ??
    projects.find((x) => x.key === own);
  if (!project) throw new UserError(`You do not have access to project ${own}.`, 403);
  const types = await jira.issueTypes(project.key).catch(() => []);
  const type =
    ["Bug", "Task", "[System] Incident"].map((n) => types.find((t) => t.name === n)).find(Boolean) ?? types[0];
  if (!type) throw new UserError(`You cannot create tickets in ${project.key}.`, 403);
  const fields = await jira.createFields(project.key, type.id);
  const top = dossier.hypotheses[0];
  const suspect = top?.suspect ?? null;
  const assignee =
    suspect?.authorAccountId &&
    fields.has("assignee") &&
    (await jira.assignableUser(project.key, suspect.authorAccountId))
      ? suspect.authorAccountId
      : null;
  return {
    project,
    type,
    fields,
    top,
    suspect,
    assignee,
    summary: `Hotfix: ${top?.title ?? run.issueKey}`.slice(0, 240),
  };
}

async function runHotfix(ctx: Context): Promise<Result> {
  const { dossier, run, tenant, jira } = ctx;
  const plan = await hotfix(ctx);
  const { top, suspect } = plan;
  const created = await jira.createIssue({
    project: { key: plan.project.key },
    issuetype: { id: plan.type.id },
    summary: plan.summary,
    ...(plan.fields.has("labels") ? { labels: ["traceline", "hotfix"] } : {}),
    ...(plan.assignee ? { assignee: { accountId: plan.assignee } } : {}),
    description: doc(
      p(strong("Incident: "), text(run.issueKey, issueUrl(tenant, run.issueKey))),
      p(text(dossier.summary)),
      h(3, "Suspected cause"),
      p(text(top?.mechanism ?? "Not established.")),
      ...(suspect
        ? [
            p(
              strong("Change: "),
              text(suspect.prId ? `PR #${suspect.prId}: ${suspect.title}` : suspect.title, suspect.url ?? undefined),
              text(` in ${suspect.repo}`),
            ),
          ]
        : []),
      ...(top?.codeReferences ?? []).flatMap((r) => [p(code(r.path)), codeBlock(r.snippet, "text"), p(text(r.why))]),
      ...(top?.reasons.length ? [h(3, "Evidence"), ul(top.reasons.map((r) => [text(r.text)]))] : []),
      ...(dossier.knownFix ? [h(3, "What worked before"), p(text(dossier.knownFix.text))] : []),
    ),
  });
  await linkAs(jira, ["Relates", "Problem/Incident"], run.issueKey, created.key).catch((error: Error) =>
    log.warn({ err: error.message }, "could not link the hotfix ticket"),
  );
  return { text: `Created ${created.key}`, url: issueUrl(tenant, created.key) };
}

/* ---------- Links ---------- */
async function linkAs(jira: JiraClient, preferred: string[], inward: string, outward: string): Promise<void> {
  const types = await jira.linkTypes();
  const type = preferred.find((name) => types.includes(name)) ?? types[0];
  if (!type) throw new UserError("Issue linking is turned off on this site.");
  await jira.link(type, inward, outward);
}

/** Skips tickets already linked, so a retry after a partial failure only does what is left. */
export async function linkDuplicates(
  jira: JiraClient,
  incident: string,
  keys: string[],
): Promise<{ linked: string[]; failed: string[] }> {
  const already = new Set((await jira.links(incident)).map((l) => l.key));
  const linked: string[] = [];
  const failed: string[] = [];
  for (const key of keys) {
    if (key === incident) continue;
    if (already.has(key)) linked.push(key);
    else
      try {
        await linkAs(jira, ["Problem/Incident", "Duplicate", "Relates"], incident, key);
        linked.push(key);
      } catch (error) {
        log.warn({ err: error instanceof Error ? error.message : String(error) }, "could not link a ticket");
        failed.push(key);
      }
  }
  return { linked, failed };
}

async function runLinks(ctx: Context): Promise<Result> {
  const { linked, failed } = await linkDuplicates(ctx.jira, ctx.run.issueKey, keysOf(ctx.action));
  if (failed.length)
    throw new UserError(
      `Linked ${linked.length}. Could not link ${failed.join(", ")}: check that you can edit those tickets, then retry.`,
    );
  return { text: `Linked ${plural(linked.length, "ticket")}` };
}

/* ---------- Status update ---------- */
async function draftStatus(ctx: Context): Promise<string> {
  const budget = new Budget(0.1, 22_000);
  const d = ctx.dossier;
  const { message } = await ask({
    name: "status-update",
    model: env().MODEL_WORKER,
    effort: "low",
    instructions: STATUS_UPDATE,
    schema: z.object({ message: z.string() }),
    budget,
    timeoutMs: 18_000,
    input: data("facts", {
      customerSymptoms: d.summary,
      impact: d.impact,
      startedAt: d.t0,
      knownFix: d.knownFix?.text ?? null,
      status: "The cause is being worked on. It is not confirmed as fixed.",
    }),
  });
  return message;
}

async function runStatus(ctx: Context, message: string): Promise<Result> {
  const posted = new Set(z.object({ posted: z.array(z.string()).default([]) }).parse(ctx.action.payload).posted);
  const failed: string[] = [];
  for (const key of keysOf(ctx.action)) {
    if (posted.has(key)) continue;
    try {
      await ctx.jira.addComment(key, textDoc(message));
      posted.add(key);
      // Recorded one by one: a retry must never message the same customer twice.
      await db()
        .update(a)
        .set({ payload: { ...ctx.action.payload, posted: [...posted] } })
        .where(eq(a.id, ctx.action.id));
    } catch (error) {
      log.warn({ err: error instanceof Error ? error.message : String(error) }, "could not post a status update");
      failed.push(key);
    }
  }
  if (failed.length)
    throw new UserError(
      `Posted on ${plural(posted.size, "ticket")}. Could not post on ${failed.join(", ")}. Retry to send only those.`,
    );
  return { text: `Posted on ${plural(posted.size, "ticket")}` };
}

/* ---------- Postmortem ---------- */
/**
 * The space set in the settings. When none is set and a person is acting, the first team space they can
 * open (personal spaces, whose keys start with "~", only if there is nothing else): the preview names it,
 * so they see where the draft goes before they confirm. The app writing on its own (accountId null)
 * never guesses.
 */
async function postmortemSpace(tenant: Tenant, accountId: string | null) {
  const key = tenant.config.postmortemSpace;
  if (!key && !accountId)
    throw new UserError("Choose a Confluence space for postmortems in the Traceline settings first.");
  const wiki = await confluenceAs(tenant, accountId);
  const spaces = await wiki.spaces();
  if (key) {
    const space = spaces.find((s) => s.key === key);
    if (!space) throw new UserError(`You do not have access to the Confluence space ${key}.`, 403);
    return { wiki, space, fromSettings: true };
  }
  const space = spaces.find((s) => !s.key.startsWith("~")) ?? spaces[0];
  if (!space) throw new UserError("You cannot open any Confluence space, so there is nowhere to put the draft.", 403);
  return { wiki, space, fromSettings: false };
}

/** accountId null means the app writes it, used when a ticket is resolved. */
export async function createPostmortem(input: {
  tenant: Tenant;
  accountId: string | null;
  run: Investigation;
  dossier: Dossier;
  jira: JiraClient;
}): Promise<{ text: string; url: string }> {
  const { tenant, run, dossier, jira } = input;
  const { wiki, space } = await postmortemSpace(tenant, input.accountId);
  const [issue, comments, evidence, actions] = await Promise.all([
    jira.issue(run.issueKey),
    jira.comments(run.issueKey),
    evidenceOf(run.id),
    db()
      .select()
      .from(a)
      .where(and(eq(a.investigationId, run.id), eq(a.status, "done"))),
  ]);
  const { postmortem } = await writePostmortem({
    issue,
    comments,
    dossier,
    evidence,
    actions: actions.map((x) => ({ label: x.label, status: x.status, result: x.resultText })),
  });
  const title = `Draft postmortem: ${issue.key} ${issue.summary}`.slice(0, 240);
  const page = await wiki.createPage(
    space.id,
    title,
    postmortemStorage(postmortem, dossier, issue, issueUrl(tenant, issue.key)),
  );
  return { text: "Created the draft in Confluence", url: page.url };
}

/* ---------- Preview ---------- */
export async function preview(ctx: Context): Promise<ActionPreview> {
  const { action, tenant, dossier, run } = ctx;
  const base = {
    actionId: action.id,
    type: action.type,
    title: action.label,
    fields: [] as { label: string; value: string }[],
    diff: null as string | null,
    editableText: null as string | null,
    warnings: [] as string[],
    shadowMode: tenant.config.shadowMode,
    confirmToken: signConfirm(action.id, ctx.accountId),
  };
  switch (action.type) {
    case "revert_pr": {
      const sample = await sampleFor(tenant.id, run.issueId);
      if (sample) {
        const { changeId } = z.object({ changeId: z.string() }).parse(action.payload);
        const change = sampleChanges(sample).find((c) => c.id === changeId);
        if (!change) throw new UserError("The suspect change is not in the sample shop.", 404);
        return {
          ...base,
          effect:
            "This is the sample shop's code, which lives on Traceline's server and not in your Bitbucket, so nothing will be opened. With your own repositories connected, confirming opens this revert as a pull request for review. It is never merged.",
          fields: [
            { label: "Repository", value: `${change.repo} (sample shop)` },
            { label: "Branch", value: `traceline/revert-pr-${change.prId}` },
            { label: "Pull request", value: `Revert PR #${change.prId}: ${change.title}` },
            { label: "Files", value: change.files.map((f) => f.path).join(", ") },
          ],
          diff: change.diff.slice(0, 20_000),
          warnings: ["Preview only: the sample shop's code cannot be changed."],
          confirmToken: "",
        };
      }
      const { change, plan, bb } = await revertPlan(ctx);
      const blocked = plan.blockers.length > 0;
      return {
        ...base,
        effect: blocked
          ? "This change cannot be reverted automatically. Create a hotfix ticket instead."
          : `Opens a pull request into ${plan.baseBranch} that restores ${plural(plan.files.size, "file")}. Nothing is merged.`,
        fields: [
          { label: "Repository", value: change.repo },
          { label: "Branch", value: plan.branch },
          { label: "Pull request", value: plan.title },
          { label: "Files", value: [...plan.files.keys()].join(", ") || "None" },
        ],
        diff: blocked
          ? null
          : (await bb.diff(change.repo, `${change.parentCommit}..${change.commit}`)).slice(0, 20_000),
        warnings: plan.blockers,
        confirmToken: blocked ? "" : base.confirmToken,
      };
    }
    case "hotfix_ticket": {
      const plan = await hotfix(ctx);
      return {
        ...base,
        effect: `Creates a ticket in ${plan.project.name} and links it to ${run.issueKey}.`,
        fields: [
          { label: "Project", value: `${plan.project.name} (${plan.project.key})` },
          { label: "Type", value: plan.type.name },
          { label: "Summary", value: plan.summary },
          { label: "Assignee", value: plan.assignee ? (plan.suspect?.authorName ?? "Change author") : "Unassigned" },
        ],
        warnings:
          plan.suspect?.authorName && !plan.assignee
            ? [
                `${plan.suspect.authorName} cannot be assigned tickets in ${plan.project.key}, so it will be unassigned.`,
              ]
            : [],
      };
    }
    case "link_duplicates":
      return {
        ...base,
        effect: `Links ${plural(keysOf(action).length, "ticket")} to ${run.issueKey}.`,
        fields: [{ label: "Tickets", value: keysOf(action).join(", ") }],
      };
    case "status_update":
      return {
        ...base,
        effect: `Posts this message on ${plural(keysOf(action).length, "ticket")}. Customers will see it.`,
        fields: [{ label: "Tickets", value: keysOf(action).join(", ") }],
        editableText: await draftStatus(ctx).catch((error: Error) => {
          log.warn({ err: error.message }, "could not draft a status update");
          return "";
        }),
        warnings: ["Customers can read this. Check it before you send it."],
      };
    case "postmortem_draft": {
      const { space, fromSettings } = await postmortemSpace(tenant, ctx.accountId);
      return {
        ...base,
        effect: `Creates a page in ${space.name}, titled as a draft.`,
        warnings: fromSettings
          ? []
          : [
              `No postmortem space is chosen in the Traceline settings, so this uses ${space.name}. You can choose another there.`,
            ],
        fields: [
          { label: "Space", value: space.name },
          { label: "Incident", value: `${run.issueKey}, started ${dossier.t0.slice(0, 16).replace("T", " ")} UTC` },
        ],
      };
    }
  }
}

/* ---------- Execute ---------- */
const Input = z.object({ confirmToken: z.string(), text: z.string().max(4_000).optional() });

export async function execute(ctx: Context, body: unknown): Promise<Action> {
  const { confirmToken, text: message = "" } = Input.parse(body);
  const { action, tenant, accountId } = ctx;
  if (!verifyConfirm(confirmToken, action.id, accountId))
    throw new UserError("This confirmation has expired. Open the action again to review it.", 409);
  if (action.type === "status_update" && !message.trim()) throw new UserError("Write a message before you send it.");

  // One row, one winner: a double click or a second responder cannot run it again.
  const [claimed] = await db()
    .update(a)
    .set({ status: "running", actorAccountId: accountId, error: null, updatedAt: new Date() })
    .where(and(eq(a.id, action.id), inArray(a.status, ["offered", "failed", "shadow"])))
    .returning();
  if (!claimed) throw new UserError("Someone already started this action.", 409);
  await announce(claimed.investigationId);
  const who = { actor: accountId, investigationId: claimed.investigationId };

  const finish = async (set: Partial<Action>) => {
    const [row] = await db()
      .update(a)
      .set({ ...set, updatedAt: new Date() })
      .where(eq(a.id, action.id))
      .returning();
    await announce(claimed.investigationId);
    return row as Action;
  };
  if (tenant.config.shadowMode) {
    await audit(tenant, `action.shadow.${action.type}`, { label: action.label }, who);
    return finish({ status: "shadow", resultText: "Shadow mode is on, so nothing was changed." });
  }
  try {
    const live = { ...ctx, action: claimed };
    const result: Result = await {
      revert_pr: () => runRevert(live),
      hotfix_ticket: () => runHotfix(live),
      link_duplicates: () => runLinks(live),
      status_update: () => runStatus(live, message.trim()),
      postmortem_draft: () => createPostmortem(live),
    }[action.type]();
    await audit(tenant, `action.done.${action.type}`, { label: action.label, url: result.url ?? null }, who);
    return finish({ status: "done", resultText: result.text, resultUrl: result.url ?? null });
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    log.error({ action: action.id, type: action.type, err: detail }, "action failed");
    await audit(tenant, `action.failed.${action.type}`, { label: action.label }, who);
    const refused = error instanceof ApiError && (error.status === 401 || error.status === 403);
    return finish({
      status: "failed",
      error:
        error instanceof UserError || error instanceof TokenUnavailableError
          ? detail
          : refused
            ? `${error.service} refused this. Check that you have permission, then try again.`
            : "This did not go through. Try again in a moment.",
    });
  }
}

/** An engine restart in the middle of an action leaves it running; let people retry it. */
export async function releaseStuckActions(): Promise<void> {
  await db()
    .update(a)
    .set({
      status: "failed",
      error: "This was interrupted. Check whether it went through, then try again.",
      updatedAt: new Date(),
    })
    .where(and(eq(a.status, "running"), lt(a.updatedAt, new Date(Date.now() - 10 * 60_000))));
}
