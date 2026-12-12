import type { ActionView } from "@traceline/contracts";
import type { schema } from "../db/client.ts";

export type Action = typeof schema.action.$inferSelect;
export const actionView = (a: Action): ActionView => ({
  id: a.id,
  type: a.type,
  label: a.label,
  rationale: a.rationale,
  status: a.status,
  resultUrl: a.resultUrl,
  resultText: a.resultText,
  error: a.error,
});
