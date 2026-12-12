import type { Dossier, Evidence, Hypothesis, SourceStatus, TimelineEntry } from "@traceline/contracts";
import type { JiraIssue } from "../atlassian/jira.ts";
import { env } from "../config.ts";
import { log } from "../lib/log.ts";
import { type Budget, BudgetExceededError, ModelUnavailableError } from "../llm/client.ts";
import {
  type Assessment,
  assessChanges,
  type Brief,
  compactDiff,
  findSignals,
  type KnowledgeFinding,
  plan,
  type SignalFinding,
  searchKnowledge,
  synthesize,
} from "./agents.ts";
import type { Change, Deployment, Ports } from "./ports.ts";
import { confidenceFor, type ScoredChange, type ScoringContext, scoreChanges } from "./score.ts";
import { type Draft, findProblems, quotedInDiff, strip, type VerifyInput } from "./verify.ts";

/** Clocks and merge timestamps disagree slightly; nothing merged later than this can be a cause. */
const GRACE_MS = 2 * 60_000;
const MAX_CANDIDATES = 12;

export interface InvestigateInput {
  issue: JiraIssue;
  ports: Ports;
  lookbackHours: number;
  budget: Budget;
  version?: number;
  onProgress?: (stage: string, text: string) => Promise<void> | void;
}

export interface InvestigateResult {
  dossier: Dossier;
  evidence: Evidence[];
  brief: Brief;
  t0: Date;
}

const iso = (value: Date | string) => new Date(value).toISOString();
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const clock = (d: Date) => `${d.toISOString().slice(0, 16).replace("T", " ")} UTC`;

/** Without a model we can still pull the obvious identifiers out of a ticket. */
export function fallbackBrief(issue: JiraIssue, services: string[]): Brief {
  const body = `${issue.summary}\n${issue.description}`;
  const identifiers = body.match(
    /\b(?:[A-Z][A-Z0-9]+_[A-Z0-9_]+|[a-z]+(?:[A-Z][a-z0-9]+)+|[A-Z][a-z]+(?:[A-Z][a-z]+)+|[\w-]+(?:\/[\w.-]+)+|[a-z]+(?:_[a-z0-9]+)+)\b/g,
  );
  const lower = `${body} ${issue.components.join(" ")}`.toLowerCase();
  return {
    service: services.find((s) => lower.includes(s.toLowerCase())) ?? null,
    symptoms: [issue.summary],
    signature: [...new Set(identifiers ?? [])].slice(0, 12),
    firstSignalAt: null,
    firstSignalExact: false,
    searchPhrases: [issue.summary.split(/\s+/).slice(0, 5).join(" ")],
  };
}

function startOf(issue: JiraIssue, brief: Brief): Date {
  const created = new Date(issue.createdAt);
  const claimed = brief.firstSignalExact && brief.firstSignalAt ? new Date(brief.firstSignalAt) : null;
  const plausible =
    claimed &&
    !Number.isNaN(claimed.getTime()) &&
    claimed <= created &&
    created.getTime() - claimed.getTime() < 14 * 86_400_000;
  return plausible ? claimed : created;
}

export async function investigate(input: InvestigateInput): Promise<InvestigateResult> {
  const { issue, ports, budget } = input;
  const progress = async (stage: string, text: string) => input.onProgress?.(stage, text);
  const notes: string[] = [];
  let aiAvailable = true;

  await progress("planning", `Reading ${issue.key}`);
  const services = await ports.changes.services().catch(() => []);
  const serviceOf = (repo: string) => services.find((s) => s.repo === repo)?.service ?? repo;
  const serviceNames = [...new Set(services.map((s) => s.service))];
  const comments = await ports.issues.comments(issue.key).catch(() => []);

  let brief: Brief;
  try {
    brief = await plan(issue, comments, serviceNames, budget);
  } catch (error) {
    if (!(error instanceof ModelUnavailableError)) throw error;
    aiAvailable = false;
    brief = fallbackBrief(issue, serviceNames);
  }
  let t0 = startOf(issue, brief);
  const from = new Date(t0.getTime() - input.lookbackHours * 3_600_000);

  const sources: SourceStatus[] = [];
  const report = (source: SourceStatus["source"], status: SourceStatus["status"], detail: string) =>
    sources.push({ source, status, detail });
  const failed = (source: SourceStatus["source"], error: unknown) => {
    if (budget.signal.aborted) throw error;
    const reason = error instanceof Error ? error.message : String(error);
    log.warn({ source, reason, issue: issue.key }, "investigator failed");
    report(
      source,
      "unavailable",
      error instanceof ModelUnavailableError || error instanceof BudgetExceededError
        ? "The AI model did not answer in time"
        : reason.slice(0, 160),
    );
  };

  /* Changes: deterministic ranking first, then the model reads the diffs. */
  let changes: Change[] = [];
  let deployments: Deployment[] = [];
  let changesRead = true;
  try {
    [changes, deployments] = await Promise.all([
      ports.changes.between(from, new Date(t0.getTime() + GRACE_MS)),
      ports.changes.deployments(from, new Date(t0.getTime() + GRACE_MS)),
    ]);
  } catch (error) {
    changesRead = false;
    failed("changes", error);
  }
  const context = (priorTerms: string[]): ScoringContext => ({
    t0,
    service: brief.service,
    serviceOf,
    signature: brief.signature,
    deployments,
    priorTerms,
  });
  const initial = scoreChanges(changes, context([]));
  const candidates = new Map(initial.slice(0, MAX_CANDIDATES).map((s, i) => [`chg-${i + 1}`, s]));
  await progress(
    "investigating",
    changes.length
      ? `Checking ${plural(changes.length, "change")} merged since ${clock(from)}${brief.service ? `, starting with ${brief.service}` : ""}`
      : `No code changes merged between ${clock(from)} and ${clock(t0)}`,
  );

  const [assessed, knowledge, signals] = await Promise.all([
    (async (): Promise<Assessment[]> => {
      if (!changesRead) return [];
      if (candidates.size === 0) {
        report("changes", "empty", "No changes were merged in the lookback window");
        return [];
      }
      if (!aiAvailable) {
        report("changes", "ok", `${plural(changes.length, "change")} ranked without AI`);
        return [];
      }
      try {
        const result = await assessChanges({ brief, t0, from, candidates, ports, budget });
        const likely = result.filter((a) => a.plausibility === "likely").length;
        await progress(
          "changes",
          likely
            ? `Read ${plural(result.length, "diff")}: ${plural(likely, "change")} could explain this`
            : `Read ${plural(result.length, "diff")}: no clear cause in the code yet`,
        );
        report(
          "changes",
          "ok",
          `${plural(changes.length, "change")} in the window, ${plural(result.length, "diff")} read`,
        );
        return result;
      } catch (error) {
        failed("changes", error);
        return [];
      }
    })(),
    (async (): Promise<KnowledgeFinding[]> => {
      if (!aiAvailable) {
        report("knowledge", "unavailable", "Needs the AI model");
        return [];
      }
      try {
        const found = await searchKnowledge({ brief, t0, ports, budget });
        const first = found.find((f) => f.kind === "prior_incident") ?? found[0];
        if (first) await progress("knowledge", `Found a related page: ${first.title}`);
        report(
          "knowledge",
          found.length ? "ok" : "empty",
          found.length ? plural(found.length, "related page") : "No related postmortem or runbook",
        );
        return found;
      } catch (error) {
        failed("knowledge", error);
        return [];
      }
    })(),
    (async (): Promise<SignalFinding> => {
      const none = { duplicates: [], earliest: null };
      if (!aiAvailable) {
        report("signals", "unavailable", "Needs the AI model");
        return none;
      }
      try {
        const found = await findSignals({
          issue,
          brief,
          from: new Date(t0.getTime() - 2 * 3_600_000),
          to: new Date(new Date(issue.createdAt).getTime() + 7 * 86_400_000),
          ports,
          budget,
        });
        if (found.duplicates.length)
          await progress(
            "signals",
            `${plural(found.duplicates.length, "other ticket")} report${found.duplicates.length === 1 ? "s" : ""} the same problem`,
          );
        report(
          "signals",
          found.duplicates.length ? "ok" : "empty",
          found.duplicates.length ? plural(found.duplicates.length, "matching ticket") : "No other matching tickets",
        );
        return found;
      } catch (error) {
        failed("signals", error);
        return none;
      }
    })(),
  ]);

  /* A matching ticket that predates ours moves the start of the incident, using creation times only. */
  const earliestTicket = signals.duplicates
    .map((d) => new Date(d.issue.createdAt))
    .sort((a, b) => a.getTime() - b.getTime())[0];
  if (earliestTicket && earliestTicket < t0) {
    t0 = earliestTicket;
    notes.push(`Start time moved to ${clock(t0)}, when the first matching ticket was created.`);
  }
  const latest = new Date(t0.getTime() + GRACE_MS);

  /* Re-rank with what past incidents taught us, keeping the ids the investigators already used. */
  const priorTerms = [...new Set(knowledge.flatMap((k) => k.codeTerms).filter((t) => t.length > 3))].slice(0, 15);
  const rescored = new Map(
    scoreChanges(
      changes.filter((c) => c.mergedAt <= latest),
      context(priorTerms),
    ).map((s) => [s.change.id, s]),
  );
  const assessments = new Map(assessed.map((a) => [a.changeId, a]));
  const ranked = [...candidates]
    .flatMap(([id, before]): { id: string; scored: ScoredChange; assessment: Assessment | null }[] => {
      const scored = rescored.get(before.change.id);
      return scored ? [{ id, scored, assessment: assessments.get(id) ?? null }] : [];
    })
    .sort((a, b) => {
      const weight = (x: typeof a) =>
        x.scored.score +
        ({ likely: 0.3, possible: 0.08, unlikely: -0.2 }[x.assessment?.plausibility ?? "possible"] ?? 0);
      return weight(b) - weight(a);
    });

  /* Evidence store */
  const evidence: Evidence[] = [
    {
      id: "tkt-1",
      kind: "customer_signal",
      title: `${issue.key}: ${issue.summary}`,
      summary: issue.description.slice(0, 600) || issue.summary,
      url: ports.issues.url(issue.key),
      observedAt: iso(issue.createdAt),
      score: null,
      data: { issueKey: issue.key, issueId: issue.id, isIncident: true },
    },
  ];
  const diffs = new Map<string, string>();
  for (const { id, scored, assessment } of ranked.slice(0, 8)) {
    const c = scored.change;
    diffs.set(id, c.diff);
    evidence.push({
      id,
      kind: "change",
      title: c.prId
        ? `PR #${c.prId} in ${c.repo}: ${c.title}`
        : `Commit ${c.commit.slice(0, 8)} in ${c.repo}: ${c.title}`,
      summary: assessment?.mechanism ?? `Merged ${clock(c.mergedAt)}; diff not read in detail.`,
      url: c.url,
      observedAt: iso(c.mergedAt),
      score: scored.score,
      data: {
        changeId: c.id,
        repo: c.repo,
        service: serviceOf(c.repo),
        plausibility: assessment?.plausibility ?? null,
        features: scored.features,
        matchedTerms: scored.matchedTerms,
        riskMarkers: scored.risks,
        files: c.files.slice(0, 30).map((f) => f.path),
        codeReferences: (assessment?.codeReferences ?? []).filter((r) => quotedInDiff(r.snippet, c.diff)),
      },
    });
    if (scored.deployedAt)
      evidence.push({
        id: id.replace("chg", "dep"),
        kind: "deployment",
        title: `${c.repo} deployed to production`,
        summary: `First production deployment containing ${id}, ${clock(scored.deployedAt)}.`,
        url: null,
        observedAt: iso(scored.deployedAt),
        score: null,
        data: { changeId: c.id, repo: c.repo },
      });
  }
  knowledge.forEach((k, i) => {
    evidence.push({
      id: `kb-${i + 1}`,
      kind: k.kind,
      title: k.title,
      summary: k.fix ? `${k.relevance} Fix: ${k.fix}` : k.relevance,
      url: k.url,
      observedAt: k.updatedAt,
      score: null,
      data: { pageId: k.pageId, fix: k.fix, codeTerms: k.codeTerms },
    });
  });
  signals.duplicates.forEach((d, i) => {
    evidence.push({
      id: `sig-${i + 1}`,
      kind: "duplicate",
      title: `${d.issue.key}: ${d.issue.summary}`,
      summary: d.reason,
      url: ports.issues.url(d.issue.key),
      observedAt: iso(d.issue.createdAt),
      score: null,
      data: { issueKey: d.issue.key, issueId: d.issue.id, reporter: d.issue.reporter?.accountId ?? null },
    });
  });
  const lead = ranked[0];
  if (lead) {
    const c = lead.scored.change;
    const paths = new Set(c.files.map((f) => f.path));
    const others = [
      ...new Set(
        changes
          .filter((o) => o.id !== c.id && o.repo === c.repo && o.files.some((f) => paths.has(f.path)))
          .map((o) => o.authorName)
          .filter((n): n is string => n !== null && n !== c.authorName),
      ),
    ];
    evidence.push({
      id: "own-1",
      kind: "owner",
      title: c.authorName
        ? `${c.authorName} wrote ${c.prId ? `PR #${c.prId}` : "the top candidate"}`
        : "Author unknown",
      summary: [
        c.reviewers.length ? `Reviewed by ${c.reviewers.join(", ")}.` : "No reviewer recorded.",
        others.length ? `Also changed these files recently: ${others.join(", ")}.` : "",
      ]
        .join(" ")
        .trim(),
      url: c.url,
      observedAt: iso(c.mergedAt),
      score: null,
      data: { accountId: c.authorAccountId, email: c.authorEmail, name: c.authorName, changeId: c.id },
    });
    report("ownership", "ok", c.authorName ? `Author: ${c.authorName}` : "Author not recorded");
  } else report("ownership", "empty", "No candidate change to trace to an owner");

  /* Synthesis, checked by code, repaired at most twice. */
  const verifyInput: VerifyInput = { evidence: new Map(evidence.map((e) => [e.id, e])), diffs, latest };
  const topDiffs = ranked
    .filter((r) => r.assessment?.plausibility !== "unlikely")
    .slice(0, 3)
    .map((r) => ({ id: r.id, diff: compactDiff(r.scored.change.diff, [...brief.signature, ...priorTerms], 9_000) }));
  const unavailable = sources.filter((s) => s.status === "unavailable").map((s) => s.source);
  const base = {
    brief,
    issue,
    t0,
    evidence: evidence.map(({ url: _, ...rest }) => rest),
    topDiffs,
    affected: unavailable.includes("signals") ? null : signals.duplicates.length,
    unavailable,
    budget,
  };

  let draft: Draft | null = null;
  if (aiAvailable) {
    try {
      await progress("synthesizing", "Weighing the evidence");
      draft = await verified(base, verifyInput, notes);
      const first = draft.hypotheses[0];
      const conflict = first && lead && first.suspectId !== null && first.suspectId !== lead.id;
      if (conflict && first.plausibility !== "likely" && budget.spentUsd < budget.capUsd * 0.5) {
        await progress("synthesizing", "The evidence conflicts, so I am taking a second, deeper look");
        draft = await verified({ ...base, model: env().MODEL_ESCALATION }, verifyInput, notes);
      }
    } catch (error) {
      if (budget.signal.aborted) throw error;
      if (error instanceof ModelUnavailableError) aiAvailable = draft !== null;
      else if (error instanceof BudgetExceededError) notes.push(`The investigation stopped early: ${error.message}.`);
      else throw error;
    }
  }
  draft ??= deterministicDraft(ranked, signals.duplicates.length);
  if (!aiAvailable) notes.push("AI was unavailable. Suspects are ranked by the evidence score only.");

  const byId = new Map(ranked.map((r) => [r.id, r]));
  const hypotheses: Hypothesis[] = draft.hypotheses.map((h, index) => {
    const suspect = h.suspectId ? byId.get(h.suspectId) : undefined;
    const runnerUp = Math.max(
      0,
      ...ranked
        .filter((r) => r.id !== h.suspectId && r.assessment?.plausibility !== "unlikely")
        .map((r) => r.scored.score),
    );
    const cited = h.reasons.flatMap((r) => r.evidenceIds);
    return {
      rank: index + 1,
      title: h.title,
      mechanism: h.mechanism,
      confidence: suspect
        ? confidenceFor({
            score: suspect.scored.score,
            // Only the first hypothesis can lead the field.
            runnerUp: index === 0 ? runnerUp : 1,
            plausibility: h.plausibility,
            verifiedCodeReferences: h.codeReferences.length,
            hasDirectEvidence: suspect.scored.matchedTerms.length > 0 || cited.some((id) => id.startsWith("kb-")),
          })
        : // Nothing in the code to verify against, so never claim more than medium.
          h.plausibility === "likely" && cited.length > 0
          ? "medium"
          : "low",
      reasons: h.reasons,
      counterEvidence: h.counterEvidence,
      codeReferences: h.codeReferences,
      suspect: suspect
        ? {
            changeId: suspect.scored.change.id,
            repo: suspect.scored.change.repo,
            prId: suspect.scored.change.prId,
            title: suspect.scored.change.title,
            authorName: suspect.scored.change.authorName,
            authorAccountId: suspect.scored.change.authorAccountId,
            mergedAt: iso(suspect.scored.change.mergedAt),
            url: suspect.scored.change.url,
            score: suspect.scored.score,
            features: suspect.scored.features,
          }
        : null,
    };
  });

  const suspectIds = new Set(draft.hypotheses.map((h) => h.suspectId));
  const timeline: TimelineEntry[] = [
    ...evidence
      .filter((e) => ["change", "deployment", "duplicate"].includes(e.kind) && e.observedAt)
      .filter(
        (e) =>
          e.kind !== "change" || suspectIds.has(e.id) || evidence.filter((x) => x.kind === "change").indexOf(e) < 4,
      )
      .filter((e) => e.kind !== "deployment" || suspectIds.has(e.id.replace("dep", "chg")))
      .map(
        (e): TimelineEntry => ({
          at: e.observedAt as string,
          kind: e.kind === "duplicate" ? "signal" : (e.kind as "change" | "deployment"),
          label: e.title,
          evidenceId: e.id,
          suspect: suspectIds.has(e.id) || (e.kind === "deployment" && suspectIds.has(e.id.replace("dep", "chg"))),
        }),
      ),
    { at: iso(t0), kind: "incident" as const, label: "First sign of the problem", evidenceId: null, suspect: false },
    {
      at: iso(issue.createdAt),
      kind: "detection" as const,
      label: `${issue.key} created`,
      evidenceId: null,
      suspect: false,
    },
  ].sort((a, b) => a.at.localeCompare(b.at));

  return {
    brief,
    t0,
    evidence,
    dossier: {
      version: input.version ?? 1,
      issueKey: issue.key,
      service: brief.service,
      summary: draft.summary,
      impact: draft.impact,
      t0: iso(t0),
      hypotheses,
      knownFix: draft.knownFix,
      affectedCustomers: {
        count: new Set(signals.duplicates.map((d) => d.issue.reporter?.accountId ?? d.issue.key)).size,
        issueKeys: signals.duplicates.map((d) => d.issue.key),
      },
      timeline,
      sources,
      notes: [...new Set(notes)],
      aiAvailable,
      generatedAt: new Date().toISOString(),
    },
  };
}

async function verified(base: Parameters<typeof synthesize>[0], input: VerifyInput, notes: string[]): Promise<Draft> {
  let draft = await synthesize(base);
  for (let round = 0; round < 2; round++) {
    const problems = findProblems(draft, input);
    if (problems.length === 0) return draft;
    log.info({ round, problems: problems.length }, "draft failed verification");
    try {
      draft = await synthesize({ ...base, repair: { draft, problems } });
    } catch (error) {
      // Out of time or model gone: keep the verifiable part of what we have.
      if (base.budget.signal.aborted) throw error;
      break;
    }
  }
  const result = strip(draft, input);
  if (result.removed > 0)
    notes.push(
      `${plural(result.removed, "statement")} could not be verified against the evidence and ${result.removed === 1 ? "was" : "were"} removed.`,
    );
  if (result.draft.hypotheses.length === 0)
    result.draft.hypotheses.push({
      title: "Cause not established",
      mechanism: "No explanation survived verification against the evidence.",
      plausibility: "unlikely",
      suspectId: null,
      reasons: [],
      counterEvidence: [],
      codeReferences: [],
    });
  return result.draft;
}

function deterministicDraft(
  ranked: { id: string; scored: ScoredChange; assessment: Assessment | null }[],
  affected: number,
): Draft {
  const top = ranked.slice(0, 3).filter((r) => r.scored.score >= 0.25);
  return {
    summary: top[0]
      ? `The strongest match by timing and content is "${top[0].scored.change.title}" in ${top[0].scored.change.repo}. This ranking has not been confirmed by reading the code in context.`
      : "No recent code change stands out. Check infrastructure, third-party services and configuration changed outside Bitbucket.",
    impact: affected ? `${plural(affected, "other ticket")} report the same problem.` : "Impact has not been sized.",
    hypotheses: top.length
      ? top.map((r) => ({
          title: r.scored.change.title,
          mechanism: r.assessment?.mechanism ?? "Ranked by evidence score. Read the diff before acting.",
          plausibility: r.assessment?.plausibility ?? ("possible" as const),
          suspectId: r.id,
          reasons: [
            {
              text: [
                `Merged ${clock(r.scored.change.mergedAt)}`,
                r.scored.matchedTerms.length ? `mentions ${r.scored.matchedTerms.slice(0, 4).join(", ")}` : "",
                r.scored.risks.length ? r.scored.risks.join(", ") : "",
              ]
                .filter(Boolean)
                .join("; "),
              evidenceIds: [r.id],
            },
          ],
          counterEvidence: [],
          codeReferences: (r.assessment?.codeReferences ?? []).filter((ref) =>
            quotedInDiff(ref.snippet, r.scored.change.diff),
          ),
        }))
      : [
          {
            title: "Cause not established",
            mechanism: "No recent change matches the symptoms.",
            plausibility: "unlikely",
            suspectId: null,
            reasons: [],
            counterEvidence: [],
            codeReferences: [],
          },
        ],
    knownFix: null,
  };
}
