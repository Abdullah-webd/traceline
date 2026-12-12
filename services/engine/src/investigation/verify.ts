import type { Claim, CodeReference, Evidence } from "@traceline/contracts";

const squash = (value: string) => value.replace(/\s+/g, " ").trim();

/** True when the quoted code really appears in the diff (leading +/- and whitespace ignored). */
export function quotedInDiff(snippet: string, diff: string): boolean {
  const clean = (value: string) =>
    squash(
      value
        .split("\n")
        .map((line) => line.replace(/^[+\- ]/, "").trim())
        .join(" "),
    );
  const needle = clean(snippet);
  if (needle.length < 4) return false;
  // Added and removed lines interleave, so match against each side on its own too.
  const side = (drop: string) =>
    diff
      .split("\n")
      .filter((line) => !line.startsWith(drop))
      .join("\n");
  return [diff, side("-"), side("+")].some((text) => clean(text).includes(needle));
}

export interface DraftHypothesis {
  title: string;
  mechanism: string;
  plausibility: "likely" | "possible" | "unlikely";
  suspectId: string | null;
  reasons: Claim[];
  counterEvidence: Claim[];
  codeReferences: CodeReference[];
}
export interface Draft {
  summary: string;
  impact: string;
  hypotheses: DraftHypothesis[];
  knownFix: Claim | null;
}

export interface VerifyInput {
  evidence: Map<string, Evidence>;
  diffs: Map<string, string>;
  latest: Date;
}

/** Every problem with a draft, worded so the model can repair it. */
export function findProblems(draft: Draft, input: VerifyInput): string[] {
  const problems: string[] = [];
  const checkClaim = (claim: Claim, where: string) => {
    if (claim.evidenceIds.length === 0) problems.push(`${where}: "${claim.text}" cites no evidence.`);
    for (const id of claim.evidenceIds)
      if (!input.evidence.has(id)) problems.push(`${where}: evidence id "${id}" does not exist.`);
  };
  if (draft.hypotheses.length === 0) problems.push("There must be at least one hypothesis.");
  const suspects = new Set<string>();
  draft.hypotheses.forEach((h, index) => {
    const where = `Hypothesis ${index + 1}`;
    for (const claim of [...h.reasons, ...h.counterEvidence]) checkClaim(claim, where);
    if (h.suspectId === null) return;
    const suspect = input.evidence.get(h.suspectId);
    if (suspect?.kind !== "change")
      problems.push(`${where}: suspectId "${h.suspectId}" is not a change in the evidence.`);
    else if (suspect.observedAt && new Date(suspect.observedAt) > input.latest)
      problems.push(`${where}: ${h.suspectId} merged after the incident started, so it cannot be the cause.`);
    if (suspects.has(h.suspectId))
      problems.push(`${where}: ${h.suspectId} is already the suspect of another hypothesis.`);
    suspects.add(h.suspectId);
    if (h.reasons.length === 0) problems.push(`${where}: names a suspect but gives no reasons.`);
    const diff = input.diffs.get(h.suspectId) ?? "";
    for (const ref of h.codeReferences)
      if (!quotedInDiff(ref.snippet, diff))
        problems.push(`${where}: the code "${ref.snippet.slice(0, 80)}" is not in the diff of ${h.suspectId}.`);
  });
  if (draft.knownFix) {
    checkClaim(draft.knownFix, "knownFix");
    const kinds = draft.knownFix.evidenceIds.map((id) => input.evidence.get(id)?.kind);
    if (!kinds.some((k) => k === "prior_incident" || k === "runbook"))
      problems.push("knownFix: must cite a past incident or runbook.");
  }
  return problems;
}

/** Last resort: drop whatever could not be verified. Returns how many statements were removed. */
export function strip(draft: Draft, input: VerifyInput): { draft: Draft; removed: number } {
  let removed = 0;
  const keepClaims = (claims: Claim[]) =>
    claims.flatMap((claim) => {
      const ids = claim.evidenceIds.filter((id) => input.evidence.has(id));
      if (ids.length > 0) return [{ ...claim, evidenceIds: ids }];
      removed++;
      return [];
    });
  const seen = new Set<string>();
  const hypotheses = draft.hypotheses.flatMap((h) => {
    const suspect = h.suspectId === null ? null : input.evidence.get(h.suspectId);
    const invalid =
      h.suspectId !== null &&
      (suspect?.kind !== "change" ||
        seen.has(h.suspectId) ||
        (suspect.observedAt !== null && new Date(suspect.observedAt) > input.latest));
    if (invalid) {
      removed++;
      return [];
    }
    if (h.suspectId) seen.add(h.suspectId);
    const diff = h.suspectId ? (input.diffs.get(h.suspectId) ?? "") : "";
    const codeReferences = h.codeReferences.filter((ref) => quotedInDiff(ref.snippet, diff));
    removed += h.codeReferences.length - codeReferences.length;
    const reasons = keepClaims(h.reasons);
    if (h.suspectId !== null && reasons.length === 0) {
      removed++;
      return [];
    }
    return [{ ...h, reasons, counterEvidence: keepClaims(h.counterEvidence), codeReferences }];
  });
  const [knownFix] = draft.knownFix ? keepClaims([draft.knownFix]) : [];
  const cited = knownFix?.evidenceIds.some((id) =>
    ["prior_incident", "runbook"].includes(input.evidence.get(id)?.kind ?? ""),
  );
  return { draft: { ...draft, hypotheses, knownFix: cited && knownFix ? knownFix : null }, removed };
}
