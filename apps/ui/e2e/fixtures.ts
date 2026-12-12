import { readFileSync } from "node:fs";
import { test as base, type Page } from "@playwright/test";
import type { ActionView, Dossier, Evidence, InvestigationView, TenantConfig } from "@traceline/contracts";

/** A real result, recorded from the eval scenario "token-expired". */
export const dossier: Dossier = JSON.parse(readFileSync(new URL("dossier.json", import.meta.url), "utf8"));

const kinds = { chg: "change", sig: "duplicate", kb: "prior_incident", tkt: "customer_signal" } as const;
const evidence = (id: string, title: string, data = {}): Evidence => ({
  id,
  kind: kinds[id.split("-")[0] as keyof typeof kinds],
  title,
  summary: `Details of ${title}`,
  url: `https://example.com/${id}`,
  observedAt: dossier.timeline.find((e) => e.evidenceId === id)?.at ?? null,
  score: null,
  data,
});
const action = (id: string, type: ActionView["type"], label: string): ActionView => ({
  id,
  type,
  label,
  rationale: `Why: ${label}`,
  status: "offered",
  resultUrl: null,
  resultText: null,
  error: null,
});

export const investigation = (over: Partial<InvestigationView> = {}): InvestigationView => ({
  id: "run-1",
  issueKey: "OPS-1",
  status: "completed",
  trigger: "panel",
  startedAt: "2026-12-12T20:02:00.000Z",
  finishedAt: "2026-12-12T20:02:28.000Z",
  costUsd: 0.03,
  progress: [],
  dossier,
  evidence: [
    evidence("tkt-1", "OPS-1: Card payments failing with CARD_TOKEN_EXPIRED"),
    evidence("chg-1", "PR #102 in payments-api: Simplify chargeCard", { changeId: "pay-simplify-charge" }),
    evidence("chg-2", "PR #106 in payments-api: Log the provider error code"),
    evidence("chg-3", "PR #101 in payments-api: Raise card token cache TTL", { changeId: "pay-token-ttl" }),
    evidence("kb-1", "Postmortem: expired card tokens declined payments (March)"),
    evidence("kb-2", "Runbook: payments-api"),
    evidence("sig-1", "SUP-1: My saved card is declined at checkout"),
    evidence("sig-2", "SUP-2: Cannot pay with the card on my account"),
  ],
  actions: [
    action("a-draft", "postmortem_draft", "Draft the postmortem"),
    action("a-revert", "revert_pr", "Open a revert of PR #102"),
    action("a-status", "status_update", "Send customers a status update"),
  ],
  shadowMode: false,
  error: null,
  ...over,
});

export const config: TenantConfig = {
  incidentProjects: ["OPS"],
  incidentPriorities: ["Highest", "High"],
  incidentIssueTypes: [],
  supportProjects: [],
  spike: { enabled: true, threshold: 3, windowMinutes: 10, targetProject: null },
  lookbackHours: 72,
  serviceMap: [],
  knowledgeSpaces: [],
  postmortemSpace: null,
  shadowMode: false,
  postComment: true,
  dailyCostCapUsd: 20,
};

export type Answer = unknown | ((body: Record<string, unknown>) => unknown);
/** Answers calls by path. {status, error} becomes a failed response. */
export const test = base.extend<{ engine: (answers: Record<string, Answer>) => Promise<Map<string, unknown[]>> }>({
  engine: async ({ page }: { page: Page }, use) => {
    const problems: string[] = [];
    page.on("pageerror", (e) => problems.push(e.message));
    await use(async (answers) => {
      const calls = new Map<string, unknown[]>();
      await page.route(/\/(jira|bitbucket|twg)(\/|$)/, async (route) => {
        const path = new URL(route.request().url()).pathname;
        const body = route.request().postDataJSON() ?? {};
        calls.set(path, [...(calls.get(path) ?? []), body]);
        const answer = path in answers ? answers[path] : path === "/twg" ? { data: {} } : undefined;
        const value = (typeof answer === "function" ? answer(body) : answer) as { status?: unknown; error?: string };
        const failed = typeof value?.status === "number";
        await route.fulfill({ status: failed ? (value.status as number) : 200, json: value ?? {} });
      });
      return calls;
    });
    if (problems.length) throw new Error(`The page threw: ${problems.join("; ")}`);
  },
});
export { expect } from "@playwright/test";
