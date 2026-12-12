import type { TenantConfig } from "@traceline/contracts";
import { and, desc, eq, gte, inArray, lte, sql } from "drizzle-orm";
import { db, schema } from "../db/client.ts";
import type { Change, ChangePort } from "./ports.ts";

const c = schema.changeEvent;

/** The change index, scoped to one Bitbucket workspace. */
export function changeStore(workspaceId: string | null, config: Pick<TenantConfig, "serviceMap">): ChangePort {
  const window = (from: Date, to: Date) =>
    and(eq(c.workspaceId, workspaceId ?? ""), gte(c.mergedAt, from), lte(c.mergedAt, to));
  return {
    async services() {
      if (!workspaceId) return [];
      const repos = await db().selectDistinct({ repo: c.repo }).from(c).where(eq(c.workspaceId, workspaceId));
      return repos.map(({ repo }) => ({
        repo,
        service: config.serviceMap.find((m) => m.repo === repo)?.service || repo,
      }));
    },
    async between(from, to) {
      if (!workspaceId)
        throw new Error("No Bitbucket workspace is connected. Connect one on the Traceline settings page.");
      return db().select().from(c).where(window(from, to)).orderBy(desc(c.mergedAt)).limit(200) as Promise<Change[]>;
    },
    async deployments(from, to) {
      if (!workspaceId) return [];
      const d = schema.deployment;
      return db()
        .select()
        .from(d)
        .where(and(eq(d.workspaceId, workspaceId), gte(d.at, from), lte(d.at, to)))
        .orderBy(desc(d.at))
        .limit(200);
    },
    async search(text, from, to) {
      if (!workspaceId) return [];
      const terms = text
        .split(/[^\p{L}\p{N}_]+/u)
        .filter((t) => t.length > 1)
        .slice(0, 8);
      if (terms.length === 0) return [];
      const query = sql`to_tsquery('simple', ${terms.map((t) => `${t.toLowerCase()}:*`).join(" | ")})`;
      return db()
        .select()
        .from(c)
        .where(and(window(from, to), sql`${c.search} @@ ${query}`))
        .orderBy(sql`ts_rank(${c.search}, ${query}) desc`)
        .limit(10) as Promise<Change[]>;
    },
  };
}

export async function changeById(workspaceId: string, id: string): Promise<Change | null> {
  const [row] = await db()
    .select()
    .from(c)
    .where(and(eq(c.workspaceId, workspaceId), inArray(c.id, [id])));
  return (row as Change | undefined) ?? null;
}
