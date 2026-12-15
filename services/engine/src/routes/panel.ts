import { Hono } from "hono";
import { execute, load, preview } from "../actions/actions.ts";
import { actionView } from "../actions/view.ts";
import { saveToken } from "../auth/tokens.ts";
import { active, cancel, latest, start, view } from "../investigation/runs.ts";
import { UserError } from "../lib/errors.ts";
import { sampleFor } from "../sample/sample.ts";
import type { AppEnv } from "./auth.ts";

/** The issue panel. Ticket and person come from the signed token, never from the request. */
export const panel = new Hono<AppEnv & { Variables: { accountId: string; issue: { id: string; key: string } } }>()
  .use(async (c, next) => {
    const { principal, issue, installationId } = c.get("forge");
    if (!principal || !issue) throw new UserError("Open Traceline from a ticket.", 403);
    await saveToken(installationId, principal, c.get("tokens").user);
    c.set("accountId", principal);
    c.set("issue", issue);
    await next();
  })
  .post("/state", async (c) => {
    const tenant = c.get("tenant");
    const [run, sample] = await Promise.all([
      latest(tenant.id, c.get("issue").id),
      sampleFor(tenant.id, c.get("issue").id),
    ]);
    return c.json({
      investigation: run ? await view(run, tenant) : null,
      connected: { bitbucket: tenant.bbWorkspaceId !== null },
      sample: sample !== null,
      shadowMode: tenant.config.shadowMode,
    });
  })
  .post("/investigate", async (c) => {
    const tenant = c.get("tenant");
    const { investigation } = await start({
      tenant,
      issue: c.get("issue"),
      trigger: "panel",
      accountId: c.get("accountId"),
    });
    return c.json({ investigation: await view(investigation, tenant) });
  })
  .post("/cancel", async (c) => {
    const run = await active(c.get("tenant").id, c.get("issue").id);
    if (run) await cancel(run.id);
    return c.json({ ok: true });
  })
  .post("/actions/:id/preview", async (c) => {
    const ctx = await load(c.get("tenant"), c.get("accountId"), c.req.param("id"), c.get("issue").id);
    return c.json(await preview(ctx));
  })
  .post("/actions/:id/execute", async (c) => {
    const ctx = await load(c.get("tenant"), c.get("accountId"), c.req.param("id"), c.get("issue").id);
    return c.json(actionView(await execute(ctx, await c.req.json())));
  });
