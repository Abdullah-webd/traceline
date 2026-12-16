import { TenantConfig } from "@traceline/contracts";
import { eq } from "drizzle-orm";
import { BitbucketClient } from "./atlassian/bitbucket.ts";
import { ConfluenceClient } from "./atlassian/confluence.ts";
import { ApiError } from "./atlassian/http.ts";
import { JiraClient } from "./atlassian/jira.ts";
import type { ForgeContext } from "./auth/fit.ts";
import { getToken, SYSTEM, saveToken, TokenUnavailableError } from "./auth/tokens.ts";
import { env } from "./config.ts";
import { db, schema } from "./db/client.ts";
import { log } from "./lib/log.ts";

export type Tenant = typeof schema.tenant.$inferSelect;
export type Workspace = typeof schema.workspace.$inferSelect;
const t = schema.tenant;

export interface ForgeTokens {
  system?: string | undefined;
  user?: string | undefined;
}

/** Every verified Jira call refreshes what we know about the site. */
export async function ensureTenant(ctx: ForgeContext, tokens: ForgeTokens): Promise<Tenant> {
  if (!ctx.cloudId || !ctx.jiraApiBase) throw new Error("This call is not from a Jira site");
  await saveToken(ctx.installationId, SYSTEM, tokens.system);
  const [found] = await db().select().from(t).where(eq(t.cloudId, ctx.cloudId));

  // The Confluence installation belongs to the site's tenant but has its own id and tokens.
  if (!ctx.products.includes("jira") && ctx.products.includes("confluence")) {
    const values = { confluenceInstallationId: ctx.installationId, confluenceApiBase: ctx.confluenceApiBase };
    if (found?.confluenceInstallationId === ctx.installationId) return hydrate(found);
    const [row] = found
      ? await db().update(t).set(values).where(eq(t.id, found.id)).returning()
      : await db()
          .insert(t)
          .values({
            ...values,
            cloudId: ctx.cloudId,
            installationId: ctx.installationId,
            jiraApiBase: ctx.jiraApiBase,
            config: env().DEFAULT_SETTINGS,
          })
          .returning();
    return hydrate(row as Tenant);
  }

  const forgeEnvironmentId = ctx.environmentId ?? found?.forgeEnvironmentId ?? null;
  if (
    found &&
    found.installationId === ctx.installationId &&
    found.jiraApiBase === ctx.jiraApiBase &&
    found.siteUrl &&
    found.forgeEnvironmentId === forgeEnvironmentId
  )
    return hydrate(found);
  let siteUrl = ctx.siteUrl ?? found?.siteUrl ?? null;
  const token = tokens.system ?? tokens.user;
  if (!siteUrl && token)
    siteUrl = await new JiraClient(ctx.jiraApiBase, token)
      .serverInfo()
      .then((info) => info.baseUrl)
      .catch((error: Error) => {
        log.warn({ err: error.message }, "could not read the site URL");
        return null;
      });
  const values = {
    installationId: ctx.installationId,
    jiraApiBase: ctx.jiraApiBase,
    confluenceApiBase: ctx.confluenceApiBase,
    siteUrl,
    forgeEnvironmentId,
  };
  const [row] = await db()
    .insert(t)
    .values({ ...values, cloudId: ctx.cloudId, config: env().DEFAULT_SETTINGS })
    .onConflictDoUpdate({ target: t.cloudId, set: values })
    .returning();
  return hydrate(row as Tenant);
}

/** Config saved by an older version gets the newer fields' defaults. */
const hydrate = (row: Tenant): Tenant => ({ ...row, config: TenantConfig.parse(row.config) });

export async function tenantById(id: string): Promise<Tenant> {
  const [row] = await db().select().from(t).where(eq(t.id, id));
  if (!row) throw new Error("Traceline is no longer installed on this site");
  return hydrate(row);
}

export const allTenants = async () => (await db().select().from(t)).map(hydrate);

/** A client acting as one person, or as the app when accountId is null. */
export async function jiraAs(tenant: Tenant, accountId: string | null): Promise<JiraClient> {
  return new JiraClient(tenant.jiraApiBase, await getToken(tenant.installationId, accountId ?? SYSTEM));
}

export async function confluenceAs(tenant: Tenant, accountId: string | null): Promise<ConfluenceClient> {
  if (!tenant.confluenceApiBase) throw new Error("Confluence is not connected");
  // People's tokens come from Jira; the app's own token comes from its Confluence installation.
  const installation = accountId ? tenant.installationId : (tenant.confluenceInstallationId ?? tenant.installationId);
  return new ConfluenceClient(
    tenant.confluenceApiBase,
    await getToken(installation, accountId ?? SYSTEM),
    tenant.siteUrl,
  );
}

export async function bitbucketFor(workspaceId: string): Promise<BitbucketClient> {
  const [row] = await db().select().from(schema.workspace).where(eq(schema.workspace.id, workspaceId));
  if (!row) throw new TokenUnavailableError(SYSTEM);
  return new BitbucketClient(row.apiBase, await getToken(row.installationId, SYSTEM), row.id);
}

export async function ensureWorkspace(ctx: ForgeContext, tokens: ForgeTokens): Promise<Workspace> {
  if (!ctx.workspaceId) throw new Error("This call is not from a Bitbucket workspace");
  await saveToken(ctx.installationId, SYSTEM, tokens.system);
  const w = schema.workspace;
  const [found] = await db().select().from(w).where(eq(w.id, ctx.workspaceId));
  if (found?.slug && found.installationId === ctx.installationId && found.apiBase === ctx.apiBaseUrl) return found;
  let slug = found?.slug ?? null;
  if (!slug && tokens.system)
    slug = await new BitbucketClient(ctx.apiBaseUrl, tokens.system, ctx.workspaceId)
      .workspace()
      .then((ws) => ws.slug)
      .catch(() => null);
  const values = { installationId: ctx.installationId, apiBase: ctx.apiBaseUrl, slug };
  const [row] = await db()
    .insert(w)
    .values({ id: ctx.workspaceId, ...values })
    .onConflictDoUpdate({ target: w.id, set: values })
    .returning();
  return row as Workspace;
}

const people = new Map<string, { id: string; until: number }>();
/** Who a user token belongs to, according to Jira rather than the request. */
export async function accountOf(ctx: ForgeContext, token: string | undefined): Promise<string | null> {
  if (ctx.principal) return ctx.principal;
  if (!token || !ctx.jiraApiBase) return null;
  const known = people.get(token);
  if (known && known.until > Date.now()) return known.id;
  const { accountId } = await new JiraClient(ctx.jiraApiBase, token).myself();
  if (people.size > 2_000) people.clear();
  people.set(token, { id: accountId, until: Date.now() + 30 * 60_000 });
  return accountId;
}

export const issueUrl = (tenant: Tenant, key: string) => `${tenant.siteUrl ?? ""}/browse/${key}`;

export async function audit(
  tenant: Tenant,
  type: string,
  payload: Record<string, unknown>,
  who: { actor: string | null; investigationId?: string | null },
): Promise<void> {
  await db()
    .insert(schema.auditEvent)
    .values({
      tenantId: tenant.id,
      investigationId: who.investigationId ?? null,
      actor: who.actor ?? "traceline",
      type,
      payload,
    });
}

/** Can the tokens on this call still reach the products? Logged on every refresh, so a lost permission shows up early. */
export async function checkAccess(
  ctx: ForgeContext,
  tenant: Tenant,
  tokens: ForgeTokens,
): Promise<Record<string, string>> {
  const result: Record<string, string> = { products: ctx.products.join("+") };
  const probe = async (name: string, run: () => Promise<unknown>) => {
    result[name] = await run().then(
      () => "ok",
      (error: unknown) => (error instanceof ApiError ? String(error.status) : "error"),
    );
  };
  for (const [who, token] of Object.entries(tokens)) {
    if (!token) continue;
    await probe(`jira.${who}`, async () => {
      const { accountId } = await new JiraClient(tenant.jiraApiBase, token).myself();
      // The app's own account is the agent people assign tickets to.
      if (who === "system" && accountId !== tenant.agentAccountId)
        await db().update(t).set({ agentAccountId: accountId }).where(eq(t.id, tenant.id));
    });
    const { confluenceApiBase, siteUrl } = tenant;
    if (confluenceApiBase) {
      const wiki = new ConfluenceClient(confluenceApiBase, token, siteUrl);
      await probe(`confluenceSearch.${who}`, () => wiki.search("type = page", 1));
      await probe(`confluenceSpaces.${who}`, () => wiki.spaces());
    }
  }
  return result;
}

/**
 * Installing an app needs admin rights, so one person who installed both apps administers both sides
 * and the two can be connected without a code. Anything less clear-cut is left to the settings page.
 */
export async function autoConnect(accountId: string): Promise<void> {
  const w = schema.workspace;
  const [tenants, workspaces] = await Promise.all([
    db().select().from(t).where(eq(t.installerAccountId, accountId)),
    db().select().from(w).where(eq(w.installerAccountId, accountId)),
  ]);
  const [tenant, workspace] = [tenants[0], workspaces[0]];
  if (tenants.length !== 1 || workspaces.length !== 1 || !tenant || !workspace || tenant.bbWorkspaceId) return;
  const [taken] = await db().select({ id: t.id }).from(t).where(eq(t.bbWorkspaceId, workspace.id));
  if (taken) return;
  await db()
    .update(t)
    .set({ bbWorkspaceId: workspace.id, bbInstallationId: workspace.installationId })
    .where(eq(t.id, tenant.id));
  await audit(
    hydrate(tenant),
    "bitbucket.connected",
    { workspace: workspace.slug, automatic: true },
    { actor: accountId },
  );
  log.info({ tenant: tenant.id, workspace: workspace.slug }, "connected Bitbucket: same person installed both apps");
}
