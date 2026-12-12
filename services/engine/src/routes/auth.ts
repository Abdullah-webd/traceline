import { createMiddleware } from "hono/factory";
import { FitError, type ForgeApp, type ForgeContext, verifyFit } from "../auth/fit.ts";
import { log } from "../lib/log.ts";
import { ensureTenant, ensureWorkspace, type ForgeTokens, type Tenant, type Workspace } from "../tenants.ts";

export interface AppEnv {
  Variables: { forge: ForgeContext; tokens: ForgeTokens; tenant: Tenant; workspace: Workspace };
}

/** Accept only calls Forge signed for one of our two apps. */
export const forgeAuth = (app: ForgeApp) =>
  createMiddleware<AppEnv>(async (c, next) => {
    let ctx: ForgeContext;
    try {
      ctx = await verifyFit(c.req.header("authorization"), app);
    } catch (error) {
      if (!(error instanceof FitError)) throw error;
      log.warn({ path: c.req.path, err: error.message }, "rejected a call without a valid Forge token");
      return c.json({ error: "Unauthorized" }, 401);
    }
    const tokens = { system: c.req.header("x-forge-oauth-system"), user: c.req.header("x-forge-oauth-user") };
    c.set("forge", ctx);
    c.set("tokens", tokens);
    if (app === "jira") c.set("tenant", await ensureTenant(ctx, tokens));
    else c.set("workspace", await ensureWorkspace(ctx, tokens));
    return next();
  });
