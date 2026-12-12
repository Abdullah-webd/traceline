import type { Evidence } from "@traceline/contracts";
import { describe, expect, it } from "vitest";
import { type Draft, findProblems, quotedInDiff, strip } from "../src/investigation/verify.ts";
import { hoursBefore, T0 } from "./helpers.ts";

const ev = (id: string, kind: Evidence["kind"], at: Date | null = hoursBefore(1)): [string, Evidence] => [
  id,
  { id, kind, title: id, summary: "", url: null, observedAt: at?.toISOString() ?? null, score: null, data: {} },
];
const input = {
  evidence: new Map([
    ev("chg-1", "change"),
    ev("chg-2", "change", new Date(T0.getTime() + 3_600_000)),
    ev("kb-1", "runbook", null),
  ]),
  diffs: new Map([["chg-1", "@@\n-  const ttl = 3600\n+  const ttl = 60\n   return ttl"]]),
  latest: T0,
};
const hypothesis = {
  title: "t",
  mechanism: "m",
  plausibility: "likely" as const,
  suspectId: "chg-1" as string | null,
  reasons: [{ text: "r", evidenceIds: ["chg-1"] }],
  counterEvidence: [],
  codeReferences: [{ path: "a", snippet: "const ttl = 60", why: "" }],
};
const draft = (over: Partial<Draft> = {}): Draft => ({
  summary: "",
  impact: "",
  hypotheses: [hypothesis],
  knownFix: null,
  ...over,
});

describe("quotedInDiff", () => {
  const diff = input.diffs.get("chg-1") as string;
  it("accepts added, removed and multi-line quotes, whatever the spacing", () => {
    expect(quotedInDiff("const ttl = 60", diff)).toBe(true);
    expect(quotedInDiff("+ const ttl = 60\n  return   ttl", diff)).toBe(true);
    expect(quotedInDiff("const ttl = 3600", diff)).toBe(true);
  });
  it("rejects invented code and trivial snippets", () => {
    expect(quotedInDiff("const ttl = 30", diff)).toBe(false);
    expect(quotedInDiff("}", diff)).toBe(false);
  });
});

describe("findProblems", () => {
  it("passes a supported draft", () => expect(findProblems(draft(), input)).toEqual([]));
  it.each([
    ["an unknown evidence id", { reasons: [{ text: "r", evidenceIds: ["chg-9"] }] }, "does not exist"],
    ["an uncited reason", { reasons: [{ text: "r", evidenceIds: [] }] }, "cites no evidence"],
    [
      "a suspect merged after the incident",
      { suspectId: "chg-2", codeReferences: [], reasons: [{ text: "r", evidenceIds: ["chg-2"] }] },
      "merged after",
    ],
    ["a suspect that is not a change", { suspectId: "kb-1", codeReferences: [] }, "is not a change"],
    ["invented code", { codeReferences: [{ path: "a", snippet: "drop table users", why: "" }] }, "is not in the diff"],
  ])("rejects %s", (_name, over, message) => {
    expect(findProblems(draft({ hypotheses: [{ ...hypothesis, ...over }] }), input).join()).toContain(message);
  });
  it("only accepts a known fix that cites a page", () => {
    expect(findProblems(draft({ knownFix: { text: "x", evidenceIds: ["chg-1"] } }), input)).toHaveLength(1);
    expect(findProblems(draft({ knownFix: { text: "x", evidenceIds: ["kb-1"] } }), input)).toEqual([]);
  });
});

describe("strip", () => {
  it("leaves only statements that verify", () => {
    const { draft: clean, removed } = strip(
      draft({
        hypotheses: [
          { ...hypothesis, codeReferences: [{ path: "a", snippet: "made up code", why: "" }] },
          { ...hypothesis, suspectId: "chg-2" },
        ],
        knownFix: { text: "x", evidenceIds: ["nope"] },
      }),
      input,
    );
    expect(clean.hypotheses).toHaveLength(1);
    expect(clean.hypotheses[0]?.codeReferences).toEqual([]);
    expect(clean.knownFix).toBeNull();
    expect(removed).toBe(3);
    expect(findProblems(clean, input)).toEqual([]);
  });
});
