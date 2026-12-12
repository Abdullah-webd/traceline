import { z } from "zod";
import type { JiraIssue } from "../atlassian/jira.ts";
import { env } from "../config.ts";
import { ask, type Budget, tool } from "../llm/client.ts";
import type { Change, Ports } from "./ports.ts";
import {
  CHANGE_INVESTIGATOR,
  data,
  KNOWLEDGE_INVESTIGATOR,
  PLANNER,
  SIGNAL_INVESTIGATOR,
  SYNTHESIZER,
} from "./prompts.ts";
import type { ScoredChange } from "./score.ts";
import type { Draft } from "./verify.ts";

/* ---------- Planner ---------- */
export const Brief = z.object({
  service: z.string().nullable(),
  symptoms: z.array(z.string()),
  signature: z.array(z.string()),
  firstSignalAt: z.string().nullable(),
  firstSignalExact: z.boolean(),
  searchPhrases: z.array(z.string()),
});
export type Brief = z.infer<typeof Brief>;

export async function plan(
  issue: JiraIssue,
  comments: { author: string; at: string; body: string }[],
  services: string[],
  budget: Budget,
): Promise<Brief> {
  const brief = await ask({
    name: "planner",
    model: env().MODEL_LEAD,
    effort: "low",
    instructions: PLANNER,
    schema: Brief,
    budget,
    input: [
      `Known services: ${services.join(", ") || "(none indexed)"}`,
      `Ticket ${issue.key}, created ${new Date(issue.createdAt).toISOString()}`,
      data("ticket", {
        summary: issue.summary,
        description: issue.description.slice(0, 12_000),
        components: issue.components,
        labels: issue.labels,
        comments: comments.slice(-10).map((c) => ({ at: c.at, body: c.body.slice(0, 1_500) })),
      }),
    ].join("\n\n"),
  });
  return {
    ...brief,
    service: brief.service && services.includes(brief.service) ? brief.service : null,
    signature: [...new Set(brief.signature.map((s) => s.trim()).filter((s) => s.length > 2))].slice(0, 12),
    searchPhrases: brief.searchPhrases.slice(0, 4),
  };
}

/* ---------- Diff rendering ---------- */

/** Trim a diff to a budget while keeping whole files, most relevant first. */
export function compactDiff(diff: string, terms: string[], max: number): string {
  if (diff.length <= max) return diff;
  const files = diff.split(/(?=^diff --git )/m);
  const rank = (file: string) => {
    const lower = file.toLowerCase();
    const noise = /^diff --git .*(lock|\.min\.|\.snap|dist\/|vendor\/)/m.test(file) ? -100 : 0;
    return noise + terms.filter((t) => lower.includes(t.toLowerCase())).length * 10 - file.length / 10_000;
  };
  let out = "";
  const skipped: string[] = [];
  for (const file of files.sort((a, b) => rank(b) - rank(a))) {
    if (out.length + file.length <= max) out += file;
    else if (max - out.length > 1_500) out += `${file.slice(0, max - out.length - 60)}\n[... file truncated ...]\n`;
    else skipped.push(file.match(/^diff --git a\/(\S+)/)?.[1] ?? "file");
  }
  return skipped.length ? `${out}\n[${skipped.length} more files not shown: ${skipped.slice(0, 20).join(", ")}]` : out;
}

/* ---------- Change investigator ---------- */
const Assessment = z.object({
  changeId: z.string(),
  plausibility: z.enum(["likely", "possible", "unlikely"]),
  mechanism: z.string(),
  codeReferences: z.array(z.object({ path: z.string(), snippet: z.string(), why: z.string() })),
});
export type Assessment = z.infer<typeof Assessment>;

const describe = (id: string, s: ScoredChange) => ({
  id,
  repo: s.change.repo,
  pr: s.change.prId,
  title: s.change.title,
  description: s.change.description.slice(0, 400),
  mergedAt: s.change.mergedAt.toISOString(),
  deployedToProductionAt: s.deployedAt?.toISOString() ?? null,
  files: s.change.files.slice(0, 15).map((f) => `${f.path} (+${f.added} -${f.removed})`),
  heuristicScore: Number(s.score.toFixed(2)),
  matchedIncidentTerms: s.matchedTerms,
  riskMarkers: s.risks,
});

export async function assessChanges(input: {
  brief: Brief;
  t0: Date;
  from: Date;
  candidates: Map<string, ScoredChange>;
  ports: Ports;
  budget: Budget;
}): Promise<Assessment[]> {
  const { candidates, brief } = input;
  const idOf = new Map([...candidates].map(([id, s]) => [s.change.id, id]));
  const result = await ask({
    name: "change-investigator",
    model: env().MODEL_WORKER,
    effort: "medium",
    instructions: CHANGE_INVESTIGATOR,
    schema: z.object({ assessments: z.array(Assessment) }),
    budget: input.budget,
    maxToolCalls: 12,
    timeoutMs: 90_000,
    tools: [
      tool({
        name: "get_diff",
        description: "Read the code diff of one candidate change by its id, for example chg-1.",
        parameters: z.object({ changeId: z.string() }),
        run: async ({ changeId }) => {
          const found = candidates.get(changeId);
          if (!found) throw new Error(`unknown change id ${changeId}; use an id from the candidates`);
          return { id: changeId, diff: data("diff", compactDiff(found.change.diff, brief.signature, 18_000)) };
        },
      }),
      tool({
        name: "search_changes",
        description:
          "Find changes merged before the incident whose title, description or diff contains the given identifier or words.",
        parameters: z.object({ text: z.string() }),
        run: async ({ text }) => {
          const hits = await input.ports.changes.search(text, input.from, input.t0);
          const known = hits.flatMap((c: Change) => {
            const id = idOf.get(c.id);
            return id ? [{ id, title: c.title, repo: c.repo }] : [];
          });
          return known.length ? known : "No candidate change matches.";
        },
      }),
    ],
    input: [
      `Incident started at ${input.t0.toISOString()}.`,
      data("incident", brief),
      data(
        "candidate changes",
        [...candidates].map(([id, s]) => describe(id, s)),
      ),
    ].join("\n\n"),
  });
  return result.assessments.filter((a) => candidates.has(a.changeId));
}

/* ---------- Knowledge investigator ---------- */
export interface KnowledgeFinding {
  pageId: string;
  kind: "prior_incident" | "runbook";
  title: string;
  url: string | null;
  updatedAt: string | null;
  relevance: string;
  fix: string | null;
  codeTerms: string[];
}

export async function searchKnowledge(input: {
  brief: Brief;
  t0: Date;
  ports: Ports;
  budget: Budget;
}): Promise<KnowledgeFinding[]> {
  const read = new Map<string, { title: string; url: string | null; updatedAt: string | null }>();
  const urls = new Map<string, string>();
  const result = await ask({
    name: "knowledge-investigator",
    model: env().MODEL_WORKER,
    effort: "low",
    instructions: KNOWLEDGE_INVESTIGATOR,
    schema: z.object({
      pages: z.array(
        z.object({
          pageId: z.string(),
          kind: z.enum(["prior_incident", "runbook"]),
          relevance: z.string(),
          fix: z.string().nullable(),
          codeTerms: z.array(z.string()),
        }),
      ),
    }),
    budget: input.budget,
    maxToolCalls: 10,
    timeoutMs: 60_000,
    tools: [
      tool({
        name: "confluence_search",
        description: "Search Confluence pages by a few keywords. Returns page ids, titles and excerpts.",
        parameters: z.object({ keywords: z.string() }),
        run: async ({ keywords }) => {
          const hits = await broaden(
            keywords,
            (text) => input.ports.knowledge.search(text, input.t0),
            (hit) => hit.id,
          );
          for (const hit of hits) urls.set(hit.id, hit.url);
          return hits.length
            ? hits.map(({ id, title, excerpt }) => ({ id, title, excerpt: excerpt.slice(0, 240) }))
            : "No pages match. Try fewer or different words.";
        },
      }),
      tool({
        name: "confluence_read",
        description: "Read one Confluence page by id.",
        parameters: z.object({ pageId: z.string() }),
        run: async ({ pageId }) => {
          const page = await input.ports.knowledge.page(pageId);
          read.set(pageId, { title: page.title, url: urls.get(pageId) ?? page.url, updatedAt: page.updatedAt });
          return { title: page.title, content: data("page", page.text.slice(0, 9_000)) };
        },
      }),
    ],
    input: data("incident", input.brief),
  });
  const seen = new Set<string>();
  return result.pages.flatMap((p) => {
    const page = read.get(p.pageId);
    if (!page || seen.has(p.pageId)) return [];
    seen.add(p.pageId);
    return [{ ...p, ...page }];
  });
}

/** Both Jira and Confluence want every word to match. When that finds nothing, try the words one by one. */
async function broaden<T>(
  keywords: string,
  search: (text: string) => Promise<T[]>,
  id: (hit: T) => string,
): Promise<T[]> {
  const exact = await search(keywords);
  const words = [...new Set(keywords.split(/\s+/).filter((w) => w.length > 3))].slice(0, 5);
  if (exact.length > 0 || words.length < 2) return exact;
  const found = new Map<string, { hit: T; count: number }>();
  for (const list of await Promise.all(words.map(search)))
    for (const hit of list) {
      const seen = found.get(id(hit));
      found.set(id(hit), { hit, count: (seen?.count ?? 0) + 1 });
    }
  return [...found.values()]
    .sort((a, b) => b.count - a.count)
    .slice(0, 10)
    .map((f) => f.hit);
}

/* ---------- Signal investigator ---------- */
export interface SignalFinding {
  duplicates: { issue: JiraIssue; reason: string }[];
  earliest: Date | null;
}

export async function findSignals(input: {
  issue: JiraIssue;
  brief: Brief;
  from: Date;
  to: Date;
  ports: Ports;
  budget: Budget;
}): Promise<SignalFinding> {
  const seen = new Map<string, JiraIssue>();
  const collect = (hits: JiraIssue[]) => {
    const others = hits.filter((hit) => hit.key !== input.issue.key);
    for (const hit of others) seen.set(hit.key, hit);
    return others.map((t) => ({
      key: t.key,
      createdAt: t.createdAt,
      summary: t.summary,
      description: t.description.slice(0, 350),
    }));
  };
  // Customers rarely use our words, so show the model what came in instead of relying on keywords alone.
  const recent = collect(await input.ports.issues.search({ text: "", from: input.from, to: input.to, limit: 40 }));
  const result = await ask({
    name: "signal-investigator",
    model: env().MODEL_WORKER,
    effort: "low",
    instructions: SIGNAL_INVESTIGATOR,
    schema: z.object({
      tickets: z.array(z.object({ key: z.string(), sameIncident: z.boolean(), reason: z.string() })),
      earliestReportedAt: z.string().nullable(),
    }),
    budget: input.budget,
    maxToolCalls: 8,
    timeoutMs: 60_000,
    tools: [
      tool({
        name: "search_tickets",
        description: "Search tickets created around the incident by a few keywords.",
        parameters: z.object({ keywords: z.string() }),
        run: async ({ keywords }) => {
          const hits = await broaden(
            keywords,
            (text) => input.ports.issues.search({ text, from: input.from, to: input.to }),
            (hit) => hit.key,
          );
          const list = collect(hits).slice(0, 15);
          return list.length ? data("tickets", list) : "No tickets match. Try fewer or different words.";
        },
      }),
    ],
    input: [
      `The incident ticket is ${input.issue.key}, created ${input.issue.createdAt}.`,
      data("incident", input.brief),
      data("tickets created around the incident", recent),
    ].join("\n\n"),
  });
  const keys = new Set<string>();
  const duplicates = result.tickets.flatMap((t) => {
    const issue = seen.get(t.key);
    if (!issue || !t.sameIncident || keys.has(t.key)) return [];
    keys.add(t.key);
    return [{ issue, reason: t.reason }];
  });
  const earliest = result.earliestReportedAt ? new Date(result.earliestReportedAt) : null;
  return { duplicates, earliest: earliest && !Number.isNaN(earliest.getTime()) ? earliest : null };
}

/* ---------- Synthesizer ---------- */
const ClaimSchema = z.object({ text: z.string(), evidenceIds: z.array(z.string()) });
const DraftSchema = z.object({
  summary: z.string(),
  impact: z.string(),
  hypotheses: z.array(
    z.object({
      title: z.string(),
      mechanism: z.string(),
      plausibility: z.enum(["likely", "possible", "unlikely"]),
      suspectId: z.string().nullable(),
      reasons: z.array(ClaimSchema),
      counterEvidence: z.array(ClaimSchema),
      codeReferences: z.array(z.object({ path: z.string(), snippet: z.string(), why: z.string() })),
    }),
  ),
  knownFix: ClaimSchema.nullable(),
});

export async function synthesize(input: {
  brief: Brief;
  issue: JiraIssue;
  t0: Date;
  evidence: unknown;
  topDiffs: { id: string; diff: string }[];
  affected: number | null;
  unavailable: string[];
  repair?: { draft: Draft; problems: string[] };
  model?: string;
  budget: Budget;
}): Promise<Draft> {
  const parts = [
    `Incident ${input.issue.key}: started ${input.t0.toISOString()}. Tickets reporting the same problem: ${input.affected}.`,
    input.unavailable.length
      ? `These sources could not be read, so evidence from them is missing: ${input.unavailable.join(", ")}.`
      : "",
    data("ticket", { summary: input.issue.summary, description: input.issue.description.slice(0, 5_000) }),
    data("brief", input.brief),
    data("evidence", input.evidence),
    ...input.topDiffs.map((d) => data(`diff of ${d.id}`, d.diff)),
  ];
  if (input.repair)
    parts.push(
      `Your previous draft failed verification. Fix every problem and return the whole assessment again.\n${input.repair.problems
        .map((p) => `- ${p}`)
        .join("\n")}`,
      data("previous draft", input.repair.draft),
    );
  const draft = await ask({
    name: input.model ? "synthesizer-escalation" : "synthesizer",
    model: input.model ?? env().MODEL_LEAD,
    effort: input.repair ? "medium" : "high",
    instructions: SYNTHESIZER,
    schema: DraftSchema,
    budget: input.budget,
    input: parts.filter(Boolean).join("\n\n"),
  });
  return { ...draft, hypotheses: draft.hypotheses.slice(0, 3) };
}
