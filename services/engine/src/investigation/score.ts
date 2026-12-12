import type { Confidence, SuspicionFeatures } from "@traceline/contracts";
import type { Change, Deployment } from "./ports.ts";

export const WEIGHTS: SuspicionFeatures = {
  signatureOverlap: 0.3,
  serviceMatch: 0.2,
  timeProximity: 0.2,
  diffRisk: 0.1,
  priorIncidentMatch: 0.1,
  deployed: 0.1,
};

export interface ScoringContext {
  t0: Date;
  service: string | null;
  serviceOf: (repo: string) => string;
  /** Identifiers from the incident: error codes, exception names, functions, paths, config keys. */
  signature: string[];
  deployments: Deployment[];
  /** Files and symbols named in matching postmortems and runbooks. */
  priorTerms: string[];
}

const words = (value: string) =>
  value
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length > 2);

const changedLines = (diff: string, sign: "+" | "-") =>
  diff.split("\n").filter((line) => line.startsWith(sign) && !line.startsWith(sign.repeat(3)));

const RISKS: { name: string; weight: number; test: (c: Change, added: string, removed: string) => boolean }[] = [
  {
    name: "touches configuration",
    weight: 0.35,
    test: (c) =>
      c.files.some((f) => /(\.(ya?ml|toml|env|ini|properties|conf)$|config|settings|flags?\.)/i.test(f.path)),
  },
  {
    name: "changes a database migration or schema",
    weight: 0.45,
    test: (c, added) => c.files.some((f) => /migrat|schema/i.test(f.path)) || /\b(ALTER|DROP) TABLE\b/i.test(added),
  },
  {
    name: "bumps a dependency",
    weight: 0.35,
    test: (c) =>
      c.files.some((f) =>
        /(package(-lock)?\.json|requirements.*\.txt|go\.(mod|sum)|pom\.xml|Gemfile(\.lock)?|Cargo\.(toml|lock))$/.test(
          f.path,
        ),
      ),
  },
  {
    name: "removes error handling, a guard or a retry",
    weight: 0.45,
    test: (_c, _a, removed) =>
      /\b(catch|except|rescue|retry|retries|finally|fallback|=== null|== null|\?\?|is None|isNaN)\b/i.test(removed),
  },
  {
    name: "changes a timeout, limit or pool size",
    weight: 0.4,
    test: (_c, added, removed) => {
      const limit = /(timeout|ttl|limit|max|pool|concurrency|batch|size)\w*\W{0,4}\d/i;
      return limit.test(added) && limit.test(removed);
    },
  },
];

export function riskMarkers(change: Change): string[] {
  const added = changedLines(change.diff, "+").join("\n");
  const removed = changedLines(change.diff, "-").join("\n");
  return RISKS.filter((r) => r.test(change, added, removed)).map((r) => r.name);
}

/** The production deployment that first carried a change, when deployment data exists. */
export function deployedAt(change: Change, deployments: Deployment[]): Date | null {
  const carrying = deployments
    .filter(
      (d) =>
        d.repo === change.repo &&
        d.environmentType.toLowerCase() === "production" &&
        d.status.toUpperCase() === "SUCCESSFUL" &&
        d.at >= change.mergedAt,
    )
    .sort((a, b) => a.at.getTime() - b.at.getTime());
  return carrying[0]?.at ?? null;
}

/** Share of incident terms found in the change, weighting terms that few other changes contain. */
function overlap(terms: string[], change: Change, all: Change[]): { value: number; matched: string[] } {
  if (terms.length === 0) return { value: 0, matched: [] };
  const haystack = (c: Change) =>
    `${c.title}\n${c.description}\n${c.files.map((f) => f.path).join("\n")}\n${c.diff}`.toLowerCase();
  const own = haystack(change);
  const ownWords = new Set(words(`${change.title} ${change.files.map((f) => f.path).join(" ")} ${change.diff}`));
  const others = all.map(haystack);
  let total = 0;
  let hit = 0;
  const matched: string[] = [];
  for (const term of terms) {
    const needle = term.toLowerCase();
    const frequency = others.filter((text) => text.includes(needle)).length;
    const rarity = 1 / Math.max(1, Math.log2(1 + frequency));
    total += 1;
    const parts = words(term);
    if (needle.length > 2 && own.includes(needle)) {
      hit += 0.5 + 0.5 * rarity;
      matched.push(term);
    } else if (parts.length > 1) {
      const share = parts.filter((w) => ownWords.has(w)).length / parts.length;
      if (share >= 0.6) {
        hit += 0.5 * share * rarity;
        matched.push(term);
      }
    }
  }
  // Three solid matches is already strong evidence, however long the term list is.
  return { value: Math.min(1, hit / Math.min(total, 3)), matched };
}

export interface ScoredChange {
  change: Change;
  features: SuspicionFeatures;
  score: number;
  matchedTerms: string[];
  risks: string[];
  deployedAt: Date | null;
}

export const total = (f: SuspicionFeatures) =>
  (Object.keys(WEIGHTS) as (keyof SuspicionFeatures)[]).reduce((sum, key) => sum + WEIGHTS[key] * f[key], 0);

export function scoreChanges(changes: Change[], ctx: ScoringContext): ScoredChange[] {
  const reposWithDeployments = new Set(
    ctx.deployments.filter((d) => d.environmentType.toLowerCase() === "production").map((d) => d.repo),
  );
  return changes
    .map((change) => {
      const live = deployedAt(change, ctx.deployments);
      const reached = live ?? change.mergedAt;
      const hours = Math.max(0, (ctx.t0.getTime() - reached.getTime()) / 3_600_000);
      const service = ctx.serviceOf(change.repo);
      const signature = overlap(ctx.signature, change, changes);
      const risks = riskMarkers(change);
      const features: SuspicionFeatures = {
        timeProximity: 0.5 ** (hours / 8),
        serviceMatch: ctx.service === null ? 0.4 : service === ctx.service ? 1 : 0,
        signatureOverlap: signature.value,
        diffRisk: Math.min(
          1,
          RISKS.filter((r) => risks.includes(r.name)).reduce((sum, r) => sum + r.weight, 0),
        ),
        priorIncidentMatch: overlap(ctx.priorTerms, change, changes).value,
        deployed: !reposWithDeployments.has(change.repo) ? 0.5 : live && live <= ctx.t0 ? 1 : 0,
      };
      return {
        change,
        features,
        score: total(features),
        matchedTerms: signature.matched,
        risks,
        deployedAt: live,
      };
    })
    .sort((a, b) => b.score - a.score);
}

/**
 * Confidence is decided by code from evidence, not by the model.
 * High needs an independent agreement: a clear score lead, a verified code reference
 * and the model judging the mechanism likely.
 */
export function confidenceFor(input: {
  score: number;
  runnerUp: number;
  plausibility: "likely" | "possible" | "unlikely" | null;
  verifiedCodeReferences: number;
  hasDirectEvidence: boolean;
}): Confidence {
  const lead = input.score - input.runnerUp;
  if (
    input.plausibility === "likely" &&
    input.verifiedCodeReferences > 0 &&
    input.hasDirectEvidence &&
    input.score >= 0.5 &&
    lead >= 0.08
  )
    return "high";
  if (
    (input.plausibility === "likely" && (input.verifiedCodeReferences > 0 || input.score >= 0.45)) ||
    (input.plausibility === "possible" && input.score >= 0.55)
  )
    return "medium";
  return "low";
}
