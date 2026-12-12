import { eq } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import { db, schema } from "../db/client.ts";
import { log } from "../lib/log.ts";
import { enqueue } from "../queue.ts";
import { autoConnect, checkAccess } from "../tenants.ts";
import type { AppEnv } from "./auth.ts";

/** Forge posts either the bare event or {payload, context}, depending on the caller. */
export const unwrap = (body: unknown): Record<string, unknown> => {
  const outer = z.record(z.string(), z.unknown()).safeParse(body);
  if (!outer.success) return {};
  const inner = z.record(z.string(), z.unknown()).safeParse(outer.data.payload ?? outer.data.event);
  return inner.success ? inner.data : outer.data;
};

const Installed = z.object({ installerAccountId: z.string() });

const IssueEvent = z.object({
  eventType: z.string(),
  selfGenerated: z.boolean().optional(),
  issue: z.object({
    id: z.union([z.string(), z.number()]).transform(String),
    fields: z.object({ assignee: z.object({ accountId: z.string() }).nullish() }).nullish(),
  }),
  changelog: z
    .object({ items: z.array(z.object({ field: z.string(), to: z.string().nullish() })).default([]) })
    .nullish(),
});

/** Jira events. Verify, queue, answer: Forge allows five seconds. */
export const jiraEvents = new Hono<AppEnv>()
  .post("/issue", async (c) => {
    const event = IssueEvent.safeParse(unwrap(await c.req.json().catch(() => null)));
    if (!event.success) {
      log.warn({ issues: event.error.issues.map((i) => i.path.join(".")) }, "unexpected issue event shape");
      return c.body(null, 204);
    }
    const { id: tenantId, agentAccountId } = c.get("tenant");
    const issueId = event.data.issue.id;
    const job = { tenantId, issueId };
    const items = event.data.changelog?.items ?? [];
    const fields = new Set(items.map((i) => i.field.toLowerCase()));
    const created = event.data.eventType === "avi:jira:created:issue";
    const assignee = created
      ? event.data.issue.fields?.assignee?.accountId
      : items.find((i) => i.field.toLowerCase() === "assignee")?.to;
    // Jira calls the agent when a person assigns it. Automation rules, bulk edits and the API
    // only produce this event, so handle it too; the job joins a run the agent call started.
    if (agentAccountId && assignee === agentAccountId)
      await enqueue("assigned", { ...job, at: Date.now() }, { singletonKey: `${tenantId}:${issueId}`, startAfter: 5 });
    if (created || fields.has("priority"))
      await enqueue("issue-created", job, { singletonKey: `${tenantId}:${issueId}` });
    if (fields.has("status") || fields.has("resolution"))
      await enqueue("postmortem", job, { singletonKey: `${tenantId}:${issueId}` });
    return c.body(null, 204);
  })
  // Installation, upgrade and the hourly schedule all do the same job: the auth
  // middleware has already stored the fresh app token that came with the call.
  .post("/lifecycle", async (c) => {
    const tenant = c.get("tenant");
    const installed = Installed.safeParse(unwrap(await c.req.json().catch(() => null)));
    if (installed.success && c.get("forge").products.includes("jira")) {
      const { installerAccountId } = installed.data;
      await db().update(schema.tenant).set({ installerAccountId }).where(eq(schema.tenant.id, tenant.id));
      await autoConnect(installerAccountId);
    }
    // Not awaited: Forge allows five seconds for the answer.
    void checkAccess(c.get("forge"), tenant, c.get("tokens")).then((access) =>
      log.info({ tenant: tenant.id, ...access }, "app token refreshed"),
    );
    return c.body(null, 204);
  })
  .post("/uninstall", async (c) => {
    const tenant = c.get("tenant");
    const { installationId, products } = c.get("forge");
    await db().delete(schema.authToken).where(eq(schema.authToken.installationId, installationId));
    if (!products.includes("jira")) {
      // Only Confluence was removed. The Jira side keeps working without it.
      await db().update(schema.tenant).set({ confluenceInstallationId: null }).where(eq(schema.tenant.id, tenant.id));
      return c.body(null, 204);
    }
    await db().delete(schema.tenant).where(eq(schema.tenant.id, tenant.id));
    log.info({ tenant: tenant.id }, "uninstalled, site data deleted");
    return c.body(null, 204);
  });

const Repo = z.object({ slug: z.string().optional(), uuid: z.string() });
const BbEvent = z.discriminatedUnion("eventType", [
  z.object({
    eventType: z.literal("avi:bitbucket:fulfilled:pullrequest"),
    repository: Repo,
    pullrequest: z.object({ id: z.number() }),
  }),
  z.object({
    eventType: z.literal("avi:bitbucket:push:repository"),
    repository: Repo,
    push: z.object({
      ref: z.string(),
      mainbranch: z.boolean().default(false),
      before: z.string().nullish(),
      after: z.string().nullish(),
    }),
  }),
  z.object({
    eventType: z.literal("avi:bitbucket:completed:deployment"),
    repository: Repo,
    deployment: z.object({ uuid: z.string() }),
    environment: z.object({ name: z.string(), type: z.string() }),
  }),
]);

export const bitbucketEvents = new Hono<AppEnv>()
  .post("/repository", async (c) => {
    const parsed = BbEvent.safeParse(unwrap(await c.req.json().catch(() => null)));
    if (!parsed.success) {
      log.warn({ issues: parsed.error.issues.map((i) => i.path.join(".")) }, "unexpected Bitbucket event shape");
      return c.body(null, 204);
    }
    const event = parsed.data;
    const workspaceId = c.get("workspace").id;
    const repo = event.repository.slug ?? event.repository.uuid;
    if (event.eventType === "avi:bitbucket:fulfilled:pullrequest")
      await enqueue("ingest-pr", { workspaceId, repo, prId: event.pullrequest.id });
    else if (event.eventType === "avi:bitbucket:push:repository") {
      const { mainbranch, after, before, ref } = event.push;
      // A merge also arrives as a push. Waiting lets the pull request be indexed first.
      if (mainbranch && after)
        await enqueue(
          "ingest-push",
          { workspaceId, repo, branch: ref, from: before ?? null, to: after },
          { startAfter: 20 },
        );
    } else
      await enqueue("ingest-deployment", {
        workspaceId,
        repo,
        deploymentId: event.deployment.uuid,
        environment: event.environment.name,
        environmentType: event.environment.type,
      });
    return c.body(null, 204);
  })
  .post("/lifecycle", async (c) => {
    const { id } = c.get("workspace");
    const installed = Installed.safeParse(unwrap(await c.req.json().catch(() => null)));
    if (installed.success) {
      const { installerAccountId } = installed.data;
      await db().update(schema.workspace).set({ installerAccountId }).where(eq(schema.workspace.id, id));
      await autoConnect(installerAccountId);
    }
    await enqueue("reconcile", { workspaceId: id }, { singletonKey: id });
    return c.body(null, 204);
  })
  .post("/uninstall", async (c) => {
    const workspace = c.get("workspace");
    await db().delete(schema.authToken).where(eq(schema.authToken.installationId, workspace.installationId));
    await db()
      .update(schema.tenant)
      .set({ bbWorkspaceId: null, bbInstallationId: null })
      .where(eq(schema.tenant.bbWorkspaceId, workspace.id));
    await db().delete(schema.changeEvent).where(eq(schema.changeEvent.workspaceId, workspace.id));
    await db().delete(schema.deployment).where(eq(schema.deployment.workspaceId, workspace.id));
    await db().delete(schema.workspace).where(eq(schema.workspace.id, workspace.id));
    return c.body(null, 204);
  });
