import { beforeEach, describe, expect, it, vi } from "vitest";
import { fallbackBrief, investigate } from "../src/investigation/investigate.ts";
import { Budget, ModelUnavailableError } from "../src/llm/client.ts";
import { change, hoursBefore, issue, ports, T0 } from "./helpers.ts";

const answers = vi.hoisted(() => new Map<string, unknown[]>());
vi.mock("../src/llm/client.ts", async (original) => {
  const actual = await original<typeof import("../src/llm/client.ts")>();
  return {
    ...actual,
    ask: async ({
      name,
      tools,
    }: {
      name: string;
      tools?: { name: string; run: (a: unknown) => Promise<unknown> }[];
    }) => {
      const queue = answers.get(name);
      if (!queue?.length) throw new actual.ModelUnavailableError(`${name} down`);
      const next = queue.length > 1 ? queue.shift() : queue[0];
      if (next instanceof Error) throw next;
      return typeof next === "function" ? next(tools) : next;
    },
  };
});

const culprit = change({
  title: "Retry charges once",
  prId: 7,
  diff: "-  if (expired) refreshToken()\n+  retryCharge(card) // CARD_TOKEN_EXPIRED",
  mergedAt: hoursBefore(3),
});
const brief = {
  service: "payments-api",
  symptoms: ["payments fail"],
  signature: ["CARD_TOKEN_EXPIRED", "retryCharge"],
  firstSignalAt: null,
  firstSignalExact: false,
  searchPhrases: [],
};
const good = {
  summary: "PR 7 broke payments.",
  impact: "Everyone.",
  knownFix: null,
  hypotheses: [
    {
      title: "Token refresh removed",
      mechanism: "m",
      plausibility: "likely",
      suspectId: "chg-1",
      reasons: [{ text: "r", evidenceIds: ["chg-1"] }],
      counterEvidence: [],
      codeReferences: [{ path: "a.ts", snippet: "if (expired) refreshToken()", why: "" }],
    },
  ],
};
const bad = { ...good, hypotheses: [{ ...good.hypotheses[0], reasons: [{ text: "r", evidenceIds: ["chg-42"] }] }] };
const readDiff = async (tools: { name: string; run: (a: unknown) => Promise<unknown> }[]) => {
  await tools.find((t) => t.name === "get_diff")?.run({ changeId: "chg-1" });
  return {
    assessments: [
      {
        changeId: "chg-1",
        plausibility: "likely",
        mechanism: "m",
        codeReferences: [{ path: "a.ts", snippet: "if (expired) refreshToken()", why: "" }],
      },
    ],
  };
};

const run = (p = ports({ changes: [culprit, change({ prId: 8, mergedAt: hoursBefore(1) })] })) =>
  investigate({ issue: issue(), ports: p, lookbackHours: 72, budget: new Budget(1, 60_000) });

beforeEach(() => {
  answers.clear();
  answers.set("planner", [brief]);
  answers.set("change-investigator", [readDiff]);
  answers.set("knowledge-investigator", [{ pages: [] }]);
  answers.set("signal-investigator", [{ tickets: [], earliestReportedAt: null }]);
  answers.set("synthesizer", [good]);
});

describe("investigate", () => {
  it("names the culprit with high confidence when everything agrees", async () => {
    const { dossier } = await run();
    expect(dossier.hypotheses[0]).toMatchObject({ confidence: "high", suspect: { prId: 7 } });
    expect(dossier.timeline.map((t) => t.kind)).toContain("change");
    expect(dossier.sources.map((s) => s.source).sort()).toEqual(["changes", "knowledge", "ownership", "signals"]);
  });

  it("sends an unsupported draft back for repair", async () => {
    answers.set("synthesizer", [bad, good]);
    const { dossier } = await run();
    expect(dossier.hypotheses[0]?.reasons[0]?.evidenceIds).toEqual(["chg-1"]);
    expect(dossier.notes).toEqual([]);
  });

  it("publishes no suspect when nothing survives verification", async () => {
    answers.set("synthesizer", [bad]);
    const { dossier } = await run();
    expect(dossier.hypotheses).toHaveLength(1);
    expect(dossier.hypotheses[0]).toMatchObject({ suspect: null, confidence: "low" });
    expect(dossier.notes.join()).toContain("could not be verified");
  });

  it("carries on when one source is down, and says which", async () => {
    answers.set("knowledge-investigator", [new Error("Confluence 503")]);
    const { dossier } = await run();
    expect(dossier.sources.find((s) => s.source === "knowledge")?.status).toBe("unavailable");
    expect(dossier.hypotheses[0]?.suspect?.prId).toBe(7);
  });

  it("still ranks suspects when the model is down, and labels the result", async () => {
    answers.set("planner", [new ModelUnavailableError("down")]);
    const { dossier } = await run();
    expect(dossier.aiAvailable).toBe(false);
    expect(dossier.hypotheses[0]?.suspect?.prId).toBe(7);
    expect(dossier.hypotheses[0]?.confidence).not.toBe("high");
    expect(dossier.notes.join()).toContain("AI was unavailable");
  });

  it("moves the start back to the first matching ticket and never blames a later change", async () => {
    const early = issue({ id: "9", key: "SUP-9", createdAt: hoursBefore(2).toISOString() });
    answers.set("signal-investigator", [
      async (tools: { run: (a: unknown) => Promise<unknown> }[]) => {
        await tools[0]?.run({ keywords: "card" });
        return { tickets: [{ key: "SUP-9", sameIncident: true, reason: "same" }], earliestReportedAt: null };
      },
    ]);
    const late = change({ prId: 9, mergedAt: hoursBefore(1), diff: "+CARD_TOKEN_EXPIRED retryCharge" });
    const { dossier, evidence } = await run(ports({ changes: [culprit, late], duplicates: [early] }));
    expect(dossier.t0).toBe(hoursBefore(2).toISOString());
    expect(
      evidence
        .filter((e) => e.kind === "change")
        .map((e) => e.title)
        .join(),
    ).not.toContain("#9");
    expect(dossier.affectedCustomers.issueKeys).toEqual(["SUP-9"]);
  });

  it("stops when it is canceled", async () => {
    const abort = new AbortController();
    const budget = new Budget(1, 60_000, abort.signal);
    answers.set("change-investigator", [
      () => {
        abort.abort();
        throw new DOMException("canceled", "AbortError");
      },
    ]);
    await expect(
      investigate({ issue: issue(), ports: ports({ changes: [culprit] }), lookbackHours: 72, budget }),
    ).rejects.toThrow("canceled");
  });
});

describe("fallbackBrief", () => {
  it("finds the service and identifiers without a model", () => {
    const b = fallbackBrief(
      issue({ description: "retryCharge fails in payments-api at src/charge.ts", createdAt: T0.toISOString() }),
      ["payments-api"],
    );
    expect(b.service).toBe("payments-api");
    expect(b.signature).toEqual(expect.arrayContaining(["CARD_TOKEN_EXPIRED", "retryCharge", "src/charge.ts"]));
  });
});
