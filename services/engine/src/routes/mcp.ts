import { and, eq } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import { load, preview } from "../actions/actions.ts";
import { ApiError } from "../atlassian/http.ts";
import type { JiraIssue } from "../atlassian/jira.ts";
import { saveToken } from "../auth/tokens.ts";
import { db, schema } from "../db/client.ts";
import { compactDiff } from "../investigation/agents.ts";
import { livePorts } from "../investigation/live-ports.ts";
import { dossierMarkdown } from "../investigation/render.ts";
import { active, byId, dossierOf, latest, start } from "../investigation/runs.ts";
import { UserError } from "../lib/errors.ts";
import { watch } from "../lib/events.ts";
import { accountOf, issueUrl, jiraAs, type Tenant } from "../tenants.ts";
import type { AppEnv } from "./auth.ts";
import { unwrap } from "./forge.ts";

const KEY = /\b[A-Z][A-Z0-9_]{1,9}-\d{1,9}\b/;
const Inputs = z.object({
  issueKey: z.string().optional(),
  query: z.string().max(500).optional(),
  context: z
    .object({ jira: z.object({ issueKey: z.union([z.string(), z.number()]).optional() }).optional() })
    .optional(),
});
type Input = z.infer<typeof Inputs>;

interface Caller {
  tenant: Tenant;
  accountId: string;
}

/** Opened with the caller's own token, so a tool never reveals a ticket they cannot see. */
async function ticket({ tenant, accountId }: Caller, input: Input): Promise<JiraIssue> {
  const key =
    input.issueKey?.toUpperCase().match(KEY)?.[0] ?? String(input.context?.jira?.issueKey ?? "").match(KEY)?.[0];
  if (!key) throw new UserError("Which ticket? Give its key, for example OPS-123.");
  try {
    return await (await jiraAs(tenant, accountId)).issue(key);
  } catch (error) {
    if (error instanceof ApiError && [401, 403, 404].includes(error.status))
      throw new UserError(`${key} does not exist, or you do not have access to it.`, 404);
    throw error;
  }
}

const tools: Record<string, (caller: Caller, input: Input) => Promise<unknown>> = {
  async investigate(caller, input) {
    const issue = await ticket(caller, input);
    const { investigation } = await start({
      tenant: caller.tenant,
      issue,
      trigger: "mcp",
      accountId: caller.accountId,
    });
    // Most runs finish inside the call limit; a longer one is picked up with get-dossier.
    const until = Date.now() + 18_000;
    const changes = watch([investigation.id]);
    let run = (await byId(investigation.id)) ?? investigation;
    while (["queued", "running"].includes(run.status) && Date.now() < until) {
      await changes.next(Math.max(500, until - Date.now()));
      run = (await byId(run.id)) ?? run;
    }
    changes.close();
    const dossier = run.status === "completed" ? await dossierOf(run.id) : null;
    return dossier
      ? {
          status: "completed",
          issue: issue.key,
          url: issueUrl(caller.tenant, issue.key),
          dossier: dossierMarkdown(dossier),
        }
      : {
          status: run.status,
          issue: issue.key,
          progress: run.progress.map((s) => s.text),
          next:
            run.status === "failed"
              ? run.error
              : "Still working. Call get-dossier for this ticket in about 30 seconds.",
        };
  },
  async "get-dossier"(caller, input) {
    const issue = await ticket(caller, input);
    const run = await latest(caller.tenant.id, issue.id, true);
    const dossier = run ? await dossierOf(run.id) : null;
    if (dossier) return { status: "completed", issue: issue.key, url: issueUrl(caller.tenant, issue.key), dossier };
    const now = await active(caller.tenant.id, issue.id);
    return {
      status: now ? now.status : "none",
      issue: issue.key,
      next: now ? "Still working. Try again shortly." : "Not investigated yet. Call investigate first.",
    };
  },
  async "find-suspects"(caller, input) {
    const issue = await ticket(caller, input);
    const ports = await livePorts(caller.tenant, caller.accountId, issue.projectKey, issue.id);
    const created = new Date(issue.createdAt);
    const from = new Date(created.getTime() - caller.tenant.config.lookbackHours * 3_600_000);
    const query = input.query?.trim();
    const changes = query
      ? await ports.changes.search(query, from, created)
      : (await ports.changes.between(from, created)).slice(0, 15);
    return {
      issue: issue.key,
      window: { from: from.toISOString(), to: created.toISOString() },
      changes: changes.map((c) => ({
        repo: c.repo,
        pullRequest: c.prId,
        title: c.title,
        author: c.authorName,
        mergedAt: c.mergedAt,
        url: c.url,
        files: c.files.slice(0, 20).map((f) => f.path),
        ...(query ? { diff: compactDiff(c.diff, query.split(/\s+/), 2_000) } : {}),
      })),
    };
  },
  async "similar-incidents"(caller, input) {
    const query = input.query?.trim();
    if (!query) throw new UserError("Describe the problem in a few words.");
    const now = new Date();
    const ports = await livePorts(
      caller.tenant,
      caller.accountId,
      caller.tenant.config.incidentProjects[0] ??
        (await ticket(caller, input).catch(() => null))?.projectKey ??
        "TRACELINE",
    );
    const [tickets, pages] = await Promise.allSettled([
      ports.issues.search({
        text: query,
        from: new Date(now.getTime() - 365 * 86_400_000),
        to: now,
        resolvedOnly: true,
      }),
      ports.knowledge.search(query, now),
    ]);
    return {
      tickets:
        tickets.status === "fulfilled"
          ? tickets.value
              .slice(0, 8)
              .map((t) => ({ key: t.key, summary: t.summary, resolvedAt: t.resolvedAt, url: ports.issues.url(t.key) }))
          : "Ticket search is unavailable.",
      pages:
        pages.status === "fulfilled"
          ? pages.value.map(({ title, url, excerpt }) => ({ title, url, excerpt }))
          : "Confluence search is unavailable.",
    };
  },
  /** Shows what would happen. A person confirms it in the panel; a model cannot. */
  async "preview-links"(caller, input) {
    const issue = await ticket(caller, input);
    const run = await latest(caller.tenant.id, issue.id, true);
    const [action] = run
      ? await db()
          .select()
          .from(schema.action)
          .where(and(eq(schema.action.investigationId, run.id), eq(schema.action.type, "link_duplicates")))
      : [];
    if (!action)
      return {
        issue: issue.key,
        matchingTickets: [],
        next: run ? "No matching tickets were found." : "Not investigated yet. Call investigate first.",
      };
    const { effect, fields } = await preview(await load(caller.tenant, caller.accountId, action.id, issue.id));
    return {
      issue: issue.key,
      status: action.status,
      effect,
      fields,
      next:
        action.status === "done"
          ? "These tickets are already linked."
          : `Confirm it in the Traceline panel on ${issueUrl(caller.tenant, issue.key)}`,
    };
  },
};

/** Rovo MCP tools and Rovo agent actions. */
export const mcp = new Hono<AppEnv>().post("/:tool", async (c) => {
  const run = tools[c.req.param("tool")];
  if (!run) throw new UserError("Unknown tool", 404);
  const ctx = c.get("forge");
  const token = c.get("tokens").user;
  const accountId = await accountOf(ctx, token);
  if (!accountId || !token) throw new UserError("Sign in to Atlassian to use Traceline.", 403);
  await saveToken(ctx.installationId, accountId, token);
  const input = Inputs.parse(unwrap(await c.req.json().catch(() => null)));
  try {
    return c.json((await run({ tenant: c.get("tenant"), accountId }, input)) as object);
  } catch (error) {
    // Tools answer in words, so the model can tell the person what to do next.
    if (error instanceof UserError) return c.json({ error: error.message });
    throw error;
  }
});
