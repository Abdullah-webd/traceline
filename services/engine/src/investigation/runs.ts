import { randomBytes } from "node:crypto";
import { startActiveObservation, updateActiveObservation } from "@langfuse/tracing";
import type { InvestigationView, ProgressStep } from "@traceline/contracts";
import { and, desc, eq, inArray, lt, sql } from "drizzle-orm";
import { offerActions } from "../actions/offer.ts";
import { actionView } from "../actions/view.ts";
import { ApiError } from "../atlassian/http.ts";
import { TokenUnavailableError } from "../auth/tokens.ts";
import { env } from "../config.ts";
import { db, schema } from "../db/client.ts";
import { isAbort, UserError } from "../lib/errors.ts";
import { announce, onChange } from "../lib/events.ts";
import { log } from "../lib/log.ts";
import { Budget } from "../llm/client.ts";
import { enqueue } from "../queue.ts";
import { audit, jiraAs, type Tenant, tenantById } from "../tenants.ts";
import { investigate } from "./investigate.ts";
import { livePorts } from "./live-ports.ts";
import { PROMPT_VERSION } from "./prompts.ts";
import { dossierComment } from "./render.ts";

const i = schema.investigation;
export type Investigation = typeof i.$inferSelect;
const TIME_LIMIT_MS = 4 * 60_000;
export const PROPERTY = "traceline";

export async function spentToday(tenantId: string): Promise<number> {
  const [row] = await db()
    .select({ usd: sql<number>`coalesce(sum(${i.costUsd}), 0)::float` })
    .from(i)
    .where(and(eq(i.tenantId, tenantId), sql`${i.createdAt} > now() - interval '24 hours'`));
  return row?.usd ?? 0;
}

/** Start an investigation, or join the one already running for this ticket. */
export async function start(input: {
  tenant: Tenant;
  issue: { id: string; key: string };
  trigger: "assigned" | "chat" | "panel" | "auto" | "spike" | "mcp" | "sample";
  accountId: string | null;
}): Promise<{ investigation: Investigation; joined: boolean }> {
  const { tenant, issue } = input;
  for (let attempt = 0; attempt < 3; attempt++) {
    const running = await active(tenant.id, issue.id);
    if (running) return { investigation: running, joined: true };
    if ((await spentToday(tenant.id)) >= tenant.config.dailyCostCapUsd)
      throw new UserError(
        `Traceline has reached this site's AI budget of $${tenant.config.dailyCostCapUsd} for the last 24 hours. A Jira admin can raise it in the Traceline settings.`,
        429,
      );
    const [row] = await db()
      .insert(i)
      .values({
        tenantId: tenant.id,
        issueId: issue.id,
        issueKey: issue.key,
        trigger: input.trigger,
        actorAccountId: input.accountId,
      })
      .onConflictDoNothing()
      .returning();
    if (!row) continue;
    await enqueue("investigate", { investigationId: row.id });
    // From the panel it is already open; anywhere else, open it so people find the work on the ticket.
    if (input.trigger !== "panel") await openPanel(tenant, issue.key);
    await audit(
      tenant,
      "investigation.started",
      { issueKey: issue.key, trigger: input.trigger },
      { actor: input.accountId, investigationId: row.id },
    );
    return { investigation: row, joined: false };
  }
  throw new UserError("Another investigation of this ticket is just starting. Try again in a moment.", 409);
}

export async function active(tenantId: string, issueId: string): Promise<Investigation | null> {
  const [row] = await db()
    .select()
    .from(i)
    .where(and(eq(i.tenantId, tenantId), eq(i.issueId, issueId), inArray(i.status, ["queued", "running"])));
  return row ?? null;
}

export async function byId(id: string): Promise<Investigation | null> {
  const [row] = await db().select().from(i).where(eq(i.id, id));
  return row ?? null;
}

export async function latest(tenantId: string, issueId: string, completedOnly = false): Promise<Investigation | null> {
  const [row] = await db()
    .select()
    .from(i)
    .where(and(eq(i.tenantId, tenantId), eq(i.issueId, issueId), ...(completedOnly ? [eq(i.status, "completed")] : [])))
    .orderBy(desc(i.createdAt))
    .limit(1);
  return row ?? null;
}

export async function cancel(id: string): Promise<void> {
  await db()
    .update(i)
    .set({ status: "canceled", finishedAt: new Date() })
    .where(and(eq(i.id, id), inArray(i.status, ["queued", "running"])));
  await announce(id);
}

export async function dossierOf(investigationId: string) {
  const [row] = await db()
    .select()
    .from(schema.dossier)
    .where(eq(schema.dossier.investigationId, investigationId))
    .orderBy(desc(schema.dossier.version))
    .limit(1);
  return row?.body ?? null;
}

export const evidenceOf = async (investigationId: string) =>
  (await db().select().from(schema.evidence).where(eq(schema.evidence.investigationId, investigationId))).map(
    ({ investigationId: _, observedAt, ...e }) => ({ ...e, observedAt: observedAt?.toISOString() ?? null }),
  );

export async function view(run: Investigation, tenant: Tenant): Promise<InvestigationView> {
  const [dossier, evidence, actions] = await Promise.all([
    dossierOf(run.id),
    evidenceOf(run.id),
    db().select().from(schema.action).where(eq(schema.action.investigationId, run.id)),
  ]);
  return {
    id: run.id,
    issueKey: run.issueKey,
    status: run.status,
    trigger: run.trigger,
    startedAt: run.createdAt.toISOString(),
    finishedAt: run.finishedAt?.toISOString() ?? null,
    costUsd: run.costUsd,
    progress: run.progress,
    dossier,
    evidence,
    actions: actions.map(actionView),
    shadowMode: tenant.config.shadowMode,
    error: run.error,
  };
}

const explain = (error: unknown): string => {
  if (error instanceof UserError || error instanceof TokenUnavailableError) return error.message;
  if (error instanceof ApiError) {
    if (error.status === 404) return `${error.service} could not find this item, or you do not have access to it.`;
    if (error.status === 401)
      return `${error.service} did not accept the Atlassian sign-in Traceline was given. After a password change this clears within a few hours. Try again later.`;
    if (error.status === 403)
      return `${error.service} refused access. Check that Traceline is installed and up to date.`;
    return `${error.service} did not respond correctly. Try again in a few minutes.`;
  }
  return "Something went wrong inside Traceline. Try again in a few minutes.";
};

/** Job handler. Safe to run twice: a retry starts the same investigation over. */
export async function execute(id: string): Promise<void> {
  const [run] = await db()
    .update(i)
    .set({ status: "running", progress: [] })
    .where(and(eq(i.id, id), inArray(i.status, ["queued", "running"])))
    .returning();
  if (!run) return;
  await announce(id);

  const abort = new AbortController();
  const stopWatching = onChange(id, async () => {
    const current = await byId(id).catch(() => null);
    if (current && current.status !== "running") abort.abort();
  });
  const budget = new Budget(env().MAX_COST_PER_INVESTIGATION_USD, TIME_LIMIT_MS, abort.signal);
  try {
    await startActiveObservation(
      "investigation",
      async () => {
        updateActiveObservation({
          input: { issueKey: run.issueKey, trigger: run.trigger, promptVersion: PROMPT_VERSION },
        });
        const tenant = await tenantById(run.tenantId);
        const ports = await livePorts(tenant, run.actorAccountId, run.issueKey.replace(/-\d+$/, ""), run.issueId);
        const result = await investigate({
          issue: await ports.issues.issue(run.issueKey),
          ports,
          lookbackHours: tenant.config.lookbackHours,
          budget,
          onProgress: (stage, message) => step(id, stage, message),
        });
        const saved = await db().transaction(async (tx) => {
          const [done] = await tx
            .update(i)
            .set({
              status: "completed",
              finishedAt: new Date(),
              t0: result.t0,
              brief: result.brief,
              costUsd: budget.spentUsd,
            })
            .where(and(eq(i.id, id), eq(i.status, "running")))
            .returning();
          if (!done) return false;
          await tx.delete(schema.evidence).where(eq(schema.evidence.investigationId, id));
          if (result.evidence.length)
            await tx.insert(schema.evidence).values(
              result.evidence.map((e) => ({
                ...e,
                investigationId: id,
                observedAt: e.observedAt ? new Date(e.observedAt) : null,
              })),
            );
          await tx
            .insert(schema.dossier)
            .values({ investigationId: id, version: result.dossier.version, body: result.dossier })
            .onConflictDoNothing();
          return true;
        });
        if (!saved) return;
        await offerActions(tenant, id, run.issueId, result.dossier);
        await announce(id);
        const top = result.dossier.hypotheses[0];
        updateActiveObservation({
          output: { confidence: top?.confidence, suspect: top?.suspect?.prId ?? null, costUsd: budget.spentUsd },
        });
        await audit(
          tenant,
          "investigation.completed",
          { confidence: top?.confidence ?? null, costUsd: budget.spentUsd },
          { actor: null, investigationId: id },
        );
        await publish(tenant, run, result.dossier);
      },
      { asType: "agent" },
    );
  } catch (error) {
    if (isAbort(error) || abort.signal.aborted) return;
    log.error({ investigation: id, err: error instanceof Error ? error.stack : String(error) }, "investigation failed");
    await db()
      .update(i)
      .set({ status: "failed", error: explain(error), finishedAt: new Date(), costUsd: budget.spentUsd })
      .where(and(eq(i.id, id), eq(i.status, "running")));
    await announce(id);
  } finally {
    stopWatching();
    if (abort.signal.aborted) await db().update(i).set({ costUsd: budget.spentUsd }).where(eq(i.id, id));
  }
}

async function step(id: string, stage: string, message: string): Promise<void> {
  const entry: ProgressStep = { at: new Date().toISOString(), stage, text: message };
  await db()
    .update(i)
    .set({ progress: sql`${i.progress} || ${JSON.stringify([entry])}::jsonb` })
    .where(and(eq(i.id, id), eq(i.status, "running")));
  await announce(id);
}

/**
 * Jira keeps an issue panel open on a ticket through an issue property named after the panel module.
 * Setting it shows the Traceline panel on the ticket without anyone finding it behind "View app actions".
 * A ticket that already has it keeps it, so a panel someone closed or collapsed stays that way.
 */
export async function openPanel(tenant: Tenant, issueKey: string): Promise<void> {
  const app = env().FORGE_JIRA_APP_ID.split("/").pop();
  if (!tenant.forgeEnvironmentId || !app) return;
  const property = `ari:cloud:ecosystem::extension/${app}/${tenant.forgeEnvironmentId}/static/traceline-panel`;
  try {
    const jira = await jiraAs(tenant, null);
    if ((await jira.property(issueKey, property)) !== null) return;
    await jira.setProperty(issueKey, property, [
      { added: Date.now(), id: randomBytes(4).toString("hex"), collapsed: false },
    ]);
  } catch (error) {
    log.warn({ issueKey, err: error instanceof Error ? error.message : String(error) }, "could not open the panel");
  }
}

/** Put the result on the ticket as the app. The dossier is already saved, so a failure here only costs the comment. */
async function publish(
  tenant: Tenant,
  run: Investigation,
  d: NonNullable<InvestigationView["dossier"]>,
): Promise<void> {
  const top = d.hypotheses[0];
  try {
    const jira = await jiraAs(tenant, null);
    await jira.setProperty(run.issueKey, PROPERTY, {
      investigationId: run.id,
      confidence: top?.confidence ?? "low",
      service: d.service,
      suspect: top?.suspect?.prId ? `${top.suspect.repo}#${top.suspect.prId}` : null,
      affected: d.affectedCustomers.count,
      investigatedAt: d.generatedAt,
    });
    // Internal on service projects: customers must never see the engineering analysis.
    if (tenant.config.postComment) await jira.addComment(run.issueKey, dossierComment(d), true);
  } catch (error) {
    log.warn(
      { investigation: run.id, err: error instanceof Error ? error.message : String(error) },
      "could not publish to the ticket",
    );
  }
}

/** A crash can leave a run marked active forever; close it so the ticket is not blocked. */
export async function failStuck(): Promise<void> {
  const stuck = await db()
    .update(i)
    .set({ status: "failed", error: "The investigation was interrupted. Start it again.", finishedAt: new Date() })
    .where(and(inArray(i.status, ["queued", "running"]), lt(i.createdAt, new Date(Date.now() - 20 * 60_000))))
    .returning({ id: i.id });
  for (const { id } of stuck) await announce(id);
}
