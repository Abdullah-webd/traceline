import { createHash } from "node:crypto";
import type { ActionType, Dossier } from "@traceline/contracts";
import { sql } from "drizzle-orm";
import { db, schema } from "../db/client.ts";
import type { Tenant } from "../tenants.ts";

interface Offer {
  type: ActionType;
  key: string;
  label: string;
  rationale: string;
  payload: Record<string, unknown>;
}

/** Which actions make sense for a dossier. Plain rules; the model has no say in what can be done. */
export function offersFor(d: Dossier, issueId: string): Offer[] {
  const offers: Offer[] = [];
  const top = d.hypotheses[0];
  const suspect = top?.suspect;
  if (suspect && top.confidence !== "low")
    offers.push({
      type: "revert_pr",
      key: `revert:${suspect.changeId}`,
      label: suspect.prId ? `Open a revert of PR #${suspect.prId}` : "Open a revert of the suspect commit",
      rationale: `Undoes the suspect change in ${suspect.repo}. Opens a pull request for review and never merges it.`,
      payload: { changeId: suspect.changeId },
    });
  if (top)
    offers.push({
      type: "hotfix_ticket",
      key: `hotfix:${issueId}`,
      label: "Create a hotfix ticket",
      rationale: suspect?.authorName
        ? `Hands the evidence to ${suspect.authorName}, who wrote the suspect change.`
        : "Hands the evidence to the team that owns the fix.",
      payload: {},
    });
  if (d.affectedCustomers.issueKeys.length) {
    const keys = [...d.affectedCustomers.issueKeys].sort();
    offers.push({
      type: "link_duplicates",
      key: `link:${issueId}:${createHash("sha256").update(keys.join()).digest("hex").slice(0, 16)}`,
      label: `Link ${keys.length} matching ticket${keys.length === 1 ? "" : "s"}`,
      rationale: "Connects every report of this problem to the incident.",
      payload: { issueKeys: keys },
    });
    offers.push({
      type: "status_update",
      key: `status:${issueId}:${d.version}:${d.generatedAt}`,
      label: "Send customers a status update",
      rationale: "Posts one reviewed message on every matching ticket.",
      payload: { issueKeys: keys },
    });
  }
  offers.push({
    type: "postmortem_draft",
    key: `postmortem:${issueId}`,
    label: "Draft the postmortem",
    rationale: "Writes a first draft in Confluence from this investigation.",
    payload: {},
  });
  return offers;
}

export async function offerActions(
  tenant: Tenant,
  investigationId: string,
  issueId: string,
  d: Dossier,
): Promise<void> {
  const a = schema.action;
  for (const offer of offersFor(d, issueId)) {
    const fresh = { label: offer.label, rationale: offer.rationale, payload: offer.payload };
    const pending = sql`${a.status} in ('offered','failed','shadow')`;
    await db()
      .insert(a)
      .values({
        tenantId: tenant.id,
        investigationId,
        type: offer.type,
        idempotencyKey: `${tenant.id}:${offer.key}`,
        ...fresh,
      })
      // The same action from an earlier investigation moves here, keeping its result if it already ran.
      .onConflictDoUpdate({
        target: a.idempotencyKey,
        set: {
          investigationId,
          label: sql`case when ${pending} then excluded.label else ${a.label} end`,
          rationale: sql`case when ${pending} then excluded.rationale else ${a.rationale} end`,
          payload: sql`case when ${pending} then excluded.payload else ${a.payload} end`,
          status: sql`case when ${a.status} = 'shadow' then 'offered' else ${a.status} end`,
        },
      });
  }
}
