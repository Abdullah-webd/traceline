import { TenantConfig } from "@traceline/contracts";
import { and, count, desc, eq, gt, max } from "drizzle-orm";
import { Hono } from "hono";
import { z } from "zod";
import { ConfluenceClient } from "../atlassian/confluence.ts";
import { ApiError } from "../atlassian/http.ts";
import { JiraClient } from "../atlassian/jira.ts";
import { saveToken, tokenTimes } from "../auth/tokens.ts";
import { db, schema } from "../db/client.ts";
import { spentToday, start } from "../investigation/runs.ts";
import { UserError } from "../lib/errors.ts";
import { log } from "../lib/log.ts";
import { enqueue } from "../queue.ts";
import { createSample, SAMPLES, samplesOf } from "../sample/sample.ts";
import { audit, issueUrl, type Tenant } from "../tenants.ts";
import type { AppEnv } from "./auth.ts";

async function connection(tenant: Tenant) {
  if (!tenant.bbWorkspaceId) return null;
  const ce = schema.changeEvent;
  const [[workspace], [index], repos] = await Promise.all([
    db().select().from(schema.workspace).where(eq(schema.workspace.id, tenant.bbWorkspaceId)),
    db()
      .select({ changes: count(), latest: max(ce.mergedAt) })
      .from(ce)
      .where(eq(ce.workspaceId, tenant.bbWorkspaceId)),
    db().selectDistinct({ repo: ce.repo }).from(ce).where(eq(ce.workspaceId, tenant.bbWorkspaceId)),
  ]);
  return {
    workspace: workspace?.slug ?? tenant.bbWorkspaceId,
    changes: index?.changes ?? 0,
    latest: index?.latest ?? null,
    indexing: workspace?.backfilledAt === null,
    repos: repos.map((r) => r.repo).sort(),
  };
}

/** Jira settings page. The page itself is admin-only; the permission is checked again with the caller's own token. */
export const admin = new Hono<AppEnv & { Variables: { jira: JiraClient; accountId: string } }>()
  .use(async (c, next) => {
    const { principal, installationId } = c.get("forge");
    const token = c.get("tokens").user;
    if (!principal || !token) throw new UserError("Open Traceline from the Jira settings.", 403);
    const jira = new JiraClient(c.get("tenant").jiraApiBase, token);
    const allowed = await jira.can("ADMINISTER").catch((error: unknown) => {
      if (error instanceof ApiError && error.status === 401) log.warn(tokenTimes(token), "Jira refused a user token");
      throw error;
    });
    if (!allowed) throw new UserError("Only Jira admins can change the Traceline settings.", 403);
    // A sample investigation runs later, with this person's permissions.
    await saveToken(installationId, principal, token);
    c.set("jira", jira);
    c.set("accountId", principal);
    await next();
  })
  .post("/state", async (c) => {
    const tenant = c.get("tenant");
    const token = c.get("tokens").user as string;
    const [projects, priorities, spaces, bitbucket, spent, activity, recentSamples] = await Promise.all([
      c.get("jira").projects(),
      c
        .get("jira")
        .call<{ name: string }[]>("/rest/api/3/priority")
        .then((p) => p.map((x) => x.name)),
      tenant.confluenceApiBase
        ? new ConfluenceClient(tenant.confluenceApiBase, token, tenant.siteUrl).spaces().catch(() => null)
        : null,
      connection(tenant),
      spentToday(tenant.id),
      db()
        .select({ type: schema.auditEvent.type, payload: schema.auditEvent.payload, at: schema.auditEvent.at })
        .from(schema.auditEvent)
        .where(eq(schema.auditEvent.tenantId, tenant.id))
        .orderBy(desc(schema.auditEvent.at))
        .limit(15),
      samplesOf(tenant),
    ]);
    const editable = await c.get("jira").editableProjects(projects);
    return c.json({
      config: tenant.config,
      projects,
      priorities,
      spaces,
      bitbucket,
      spentTodayUsd: spent,
      activity,
      samples: { options: SAMPLES, recent: recentSamples },
      // Jira hides an app's issue panel from anyone who cannot edit the ticket, so a sample goes only where this person can.
      sampleProjects: projects.filter((p) => editable.includes(p.key)),
    });
  })
  .post("/config", async (c) => {
    const parsed = TenantConfig.safeParse(await c.req.json());
    if (!parsed.success)
      throw new UserError(`Check these settings: ${parsed.error.issues.map((i) => i.path.join(".")).join(", ")}.`);
    const tenant = c.get("tenant");
    await db().update(schema.tenant).set({ config: parsed.data }).where(eq(schema.tenant.id, tenant.id));
    await audit(tenant, "settings.saved", {}, { actor: c.get("accountId") });
    return c.json({ config: parsed.data });
  })
  .post("/connect", async (c) => {
    const { code } = z.object({ code: z.string().max(40) }).parse(await c.req.json());
    const tenant = c.get("tenant");
    const w = schema.workspace;
    const [workspace] = await db()
      .update(w)
      .set({ linkCode: null, linkCodeExpiresAt: null })
      .where(and(eq(w.linkCode, code.trim().toUpperCase()), gt(w.linkCodeExpiresAt, new Date())))
      .returning();
    if (!workspace)
      throw new UserError("That code is wrong or has expired. Create a new one in the Bitbucket workspace settings.");
    const [taken] = await db()
      .select({ id: schema.tenant.id })
      .from(schema.tenant)
      .where(eq(schema.tenant.bbWorkspaceId, workspace.id));
    if (taken && taken.id !== tenant.id)
      throw new UserError("That workspace is already connected to another Jira site.", 409);
    const [row] = await db()
      .update(schema.tenant)
      .set({ bbWorkspaceId: workspace.id, bbInstallationId: workspace.installationId })
      .where(eq(schema.tenant.id, tenant.id))
      .returning();
    if (!workspace.backfilledAt)
      await enqueue("reconcile", { workspaceId: workspace.id }, { singletonKey: workspace.id });
    await audit(tenant, "bitbucket.connected", { workspace: workspace.slug }, { actor: c.get("accountId") });
    return c.json({ bitbucket: await connection(row as Tenant) });
  })
  .post("/sample", async (c) => {
    const input = z.object({ projectKey: z.string().max(40), sample: z.string().max(40) }).parse(await c.req.json());
    const tenant = c.get("tenant");
    const accountId = c.get("accountId");
    const jira = c.get("jira");
    if (!(await jira.editableProjects(await jira.projects())).includes(input.projectKey))
      throw new UserError(
        `You cannot edit tickets in ${input.projectKey}, so Jira would hide the Traceline panel there. Choose a project you work in.`,
        403,
      );
    const sample = await createSample({
      tenant,
      jira: c.get("jira"),
      accountId,
      projectKey: input.projectKey,
      sampleId: input.sample,
    });
    const { investigation } = await start({
      tenant,
      issue: { id: sample.issueId, key: sample.issueKey },
      trigger: "sample",
      accountId,
    });
    return c.json({
      issueKey: sample.issueKey,
      url: issueUrl(tenant, sample.issueKey),
      reports: sample.reportKeys,
      investigationId: investigation.id,
      recent: await samplesOf(tenant),
    });
  })
  .post("/disconnect", async (c) => {
    const tenant = c.get("tenant");
    await db()
      .update(schema.tenant)
      .set({ bbWorkspaceId: null, bbInstallationId: null })
      .where(eq(schema.tenant.id, tenant.id));
    await audit(tenant, "bitbucket.disconnected", {}, { actor: c.get("accountId") });
    return c.json({ bitbucket: null });
  });
