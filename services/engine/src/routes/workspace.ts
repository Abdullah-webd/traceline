import { randomInt } from "node:crypto";
import { count, eq, max } from "drizzle-orm";
import { Hono } from "hono";
import { db, schema } from "../db/client.ts";
import { UserError } from "../lib/errors.ts";
import type { AppEnv } from "./auth.ts";

const ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
const newCode = () =>
  Array.from({ length: 12 }, () => ALPHABET[randomInt(ALPHABET.length)])
    .join("")
    .replace(/(.{4})(?=.)/g, "$1-");

/** Bitbucket workspace settings page. Only workspace admins can open it. */
export const workspacePage = new Hono<AppEnv>()
  .post("/state", async (c) => {
    const workspace = c.get("workspace");
    const ce = schema.changeEvent;
    const [[site], [index]] = await Promise.all([
      db()
        .select({ siteUrl: schema.tenant.siteUrl })
        .from(schema.tenant)
        .where(eq(schema.tenant.bbWorkspaceId, workspace.id)),
      db()
        .select({ changes: count(), latest: max(ce.mergedAt) })
        .from(ce)
        .where(eq(ce.workspaceId, workspace.id)),
    ]);
    return c.json({
      workspace: workspace.slug,
      site: site?.siteUrl ?? null,
      changes: index?.changes ?? 0,
      latest: index?.latest ?? null,
      indexing: workspace.backfilledAt === null,
    });
  })
  .post("/code", async (c) => {
    if (c.get("forge").moduleKey === null) throw new UserError("Open this from the workspace settings.", 403);
    const linkCode = newCode();
    const linkCodeExpiresAt = new Date(Date.now() + 15 * 60_000);
    await db()
      .update(schema.workspace)
      .set({ linkCode, linkCodeExpiresAt })
      .where(eq(schema.workspace.id, c.get("workspace").id));
    return c.json({ code: linkCode, expiresAt: linkCodeExpiresAt.toISOString() });
  })
  .post("/disconnect", async (c) => {
    await db()
      .update(schema.tenant)
      .set({ bbWorkspaceId: null, bbInstallationId: null })
      .where(eq(schema.tenant.bbWorkspaceId, c.get("workspace").id));
    return c.json({ ok: true });
  });
