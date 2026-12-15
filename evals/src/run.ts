/**
 * Runs the real pipeline on recorded scenarios with live models.
 *   npm run eval -w @traceline/evals -- [--only id,id] [--limit 15] [--out docs/evals.md]
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { type Scenario, scenarios } from "@traceline/sample-world";
import { env } from "../../services/engine/src/config.ts";
import { investigate } from "../../services/engine/src/investigation/investigate.ts";
import { PROMPT_VERSION } from "../../services/engine/src/investigation/prompts.ts";
import { scoreChanges } from "../../services/engine/src/investigation/score.ts";
import { Budget } from "../../services/engine/src/llm/client.ts";
import { startTracing, stopTracing } from "../../services/engine/src/llm/tracing.ts";
import { fixture } from "./fixture.ts";

const { values } = parseArgs({
  options: { only: { type: "string" }, limit: { type: "string" }, out: { type: "string" } },
});
const chosen = scenarios
  .filter((s) => !values.only || values.only.split(",").includes(s.id))
  .slice(0, Number(values.limit ?? 99));

async function run(scenario: Scenario) {
  const { issue, ports, changes } = fixture(scenario);
  const budget = new Budget(env().MAX_COST_PER_INVESTIGATION_USD, 4 * 60_000);
  const started = Date.now();
  const { dossier, evidence, brief } = await investigate({ issue, ports, lookbackHours: 72, budget });
  const top = dossier.hypotheses[0];
  const named = top?.suspect?.changeId ?? null;
  const all = dossier.hypotheses.flatMap((h) => h.suspect?.changeId ?? []);
  const right = (id: string | null) =>
    scenario.culprits.length ? id !== null && scenario.culprits.includes(id) : id === null;
  // The ranking alone, without the model reading any code.
  const baseline =
    scoreChanges(changes, {
      t0: new Date(dossier.t0),
      service: brief.service,
      serviceOf: (r) => r,
      signature: brief.signature,
      deployments: [],
      priorTerms: [],
    })[0]?.change.id ?? null;
  return {
    scenario,
    named,
    confidence: top?.confidence ?? "low",
    seconds: (Date.now() - started) / 1000,
    costUsd: budget.spentUsd,
    dossier,
    top1: right(named),
    top3: scenario.culprits.length ? all.some((id) => scenario.culprits.includes(id)) : named === null,
    baseline: right(baseline),
    page: scenario.page ? evidence.some((e) => e.data.pageId === scenario.page) : null,
    reports: scenario.reports ? dossier.affectedCustomers.issueKeys.length / scenario.reports.length : null,
    wrongTickets: dossier.affectedCustomers.issueKeys.filter(
      (k) => Number(k.split("-")[1]) > (scenario.reports?.length ?? 0),
    ).length,
  };
}
type Result = Awaited<ReturnType<typeof run>>;

startTracing();
const results: Result[] = [];
const queue = [...chosen];
await Promise.all(
  Array.from({ length: 4 }, async () => {
    for (let s = queue.shift(); s; s = queue.shift()) {
      const r = await run(s).catch((error: Error) => {
        console.error(`${s.id}: ${error.message}`);
        return null;
      });
      if (!r) continue;
      results.push(r);
      console.log(
        `${r.top1 ? "ok  " : "MISS"} ${r.scenario.id.padEnd(22)} ${String(r.named).padEnd(20)} ${r.confidence.padEnd(6)} ${r.seconds.toFixed(0)}s $${r.costUsd.toFixed(3)} page=${r.page} reports=${r.reports}${r.dossier.notes.length ? ` notes=${r.dossier.notes.join(" | ")}` : ""}`,
      );
    }
  }),
);
await stopTracing();

const order = new Map(scenarios.map((s, i) => [s.id, i]));
results.sort((a, b) => (order.get(a.scenario.id) ?? 0) - (order.get(b.scenario.id) ?? 0));
const pct = (list: boolean[]) =>
  list.length
    ? `${Math.round((100 * list.filter(Boolean).length) / list.length)}% (${list.filter(Boolean).length}/${list.length})`
    : "n/a";
const sorted = (f: (r: Result) => number) => results.map(f).sort((a, b) => a - b);
const p = (list: number[], q: number) => list[Math.min(list.length - 1, Math.floor(list.length * q))] ?? 0;
const high = results.filter((r) => r.confidence === "high");
const summary: [string, string][] = [
  ["Right cause named first", pct(results.map((r) => r.top1))],
  ["Right cause in the top three", pct(results.map((r) => r.top3))],
  ["Score ranking alone, no model reading code", pct(results.map((r) => r.baseline))],
  ["No code to blame, and none blamed", pct(results.filter((r) => !r.scenario.culprits.length).map((r) => r.top1))],
  ["Right when confidence was high", pct(high.map((r) => r.top1))],
  ["Matching postmortem or runbook found", pct(results.flatMap((r) => (r.page === null ? [] : [r.page])))],
  [
    "Matching customer tickets found",
    `${Math.round((100 * results.reduce((n, r) => n + (r.reports ?? 0), 0)) / Math.max(1, results.filter((r) => r.reports !== null).length))}%`,
  ],
  ["Unrelated tickets linked", String(results.reduce((n, r) => n + r.wrongTickets, 0))],
  [
    "Time, median and p95",
    `${p(
      sorted((r) => r.seconds),
      0.5,
    ).toFixed(0)} s, ${p(
      sorted((r) => r.seconds),
      0.95,
    ).toFixed(0)} s`,
  ],
  [
    "Cost, median and total",
    `$${p(
      sorted((r) => r.costUsd),
      0.5,
    ).toFixed(3)}, $${results.reduce((n, r) => n + r.costUsd, 0).toFixed(2)}`,
  ],
];
console.log(`\n${summary.map(([k, v]) => `${k.padEnd(46)} ${v}`).join("\n")}`);

mkdirSync(resolve(import.meta.dirname, "../.results"), { recursive: true });
writeFileSync(resolve(import.meta.dirname, "../.results/latest.json"), JSON.stringify(results, null, 1));
if (values.out) {
  const { MODEL_LEAD, MODEL_WORKER, MODEL_ESCALATION } = env();
  writeFileSync(
    resolve(import.meta.dirname, "../..", values.out),
    `# Evaluation

${results.length} scenarios run through the real pipeline with live models on ${new Date().toISOString().slice(0, 10)}. Prompts ${PROMPT_VERSION}; models ${MODEL_LEAD}, ${MODEL_WORKER}, ${MODEL_ESCALATION}.

Each scenario is a ticket, 9 to 13 real code changes from the 72 hours before it, a small Confluence space and a support queue. The changes come from one invented shop in \`evals/world\`. We wrote these scenarios ourselves and fixed problems they revealed, so read the numbers as a regression check, not as a promise about your incidents.

| Measure | Result |
| --- | --- |
${summary.map(([k, v]) => `| ${k} | ${v} |`).join("\n")}

## Every scenario

| Scenario | Expected | Named | Confidence | Right |
| --- | --- | --- | --- | --- |
${results.map((r) => `| ${r.scenario.summary} | ${r.scenario.culprits.join(" or ") || "no code change"} | ${r.named ?? "no code change"} | ${r.confidence} | ${r.top1 ? "yes" : "no"} |`).join("\n")}

Run it again with \`npm run eval -w @traceline/evals -- --out docs/evals.md\`. A full run costs about $${results.reduce((n, r) => n + r.costUsd, 0).toFixed(2)}.
`,
  );
}
