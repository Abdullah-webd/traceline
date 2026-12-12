import type { JiraIssue } from "../../services/engine/src/atlassian/jira.ts";
import type { Change, Ports } from "../../services/engine/src/investigation/ports.ts";
import { type BuiltChange, buildChanges, pages } from "../world/index.ts";
import type { Scenario } from "./scenarios.ts";

const built = buildChanges();
const HOUR = 3_600_000;
export const T0 = new Date("2026-12-08T14:20:00Z");

/** Small deterministic generator, so every run sees the same world. */
function random(seed: string) {
  let h = 2166136261;
  for (const ch of seed) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
  return () => {
    h = Math.imul(h ^ (h >>> 15), 2246822507);
    h = Math.imul(h ^ (h >>> 13), 3266489909);
    h ^= h >>> 16;
    return (h >>> 0) / 4294967296;
  };
}

const toChange = (b: BuiltChange, index: number, mergedAt: Date): Change => ({
  id: b.id,
  workspaceId: "evals",
  repo: b.repo,
  kind: "pr",
  prId: 100 + index,
  commit: `c${index}`,
  parentCommit: `p${index}`,
  branch: "main",
  title: b.title,
  description: b.description,
  authorName: b.author,
  authorEmail: null,
  authorAccountId: null,
  reviewers: [],
  url: `https://bitbucket.example/${b.repo}/${100 + index}`,
  mergedAt,
  files: b.files,
  diff: b.diff,
  diffTruncated: false,
});

const words = (text: string) => text.toLowerCase().match(/[\p{L}\p{N}_]{3,}/gu) ?? [];
/** Like Jira and Confluence: every query word must appear, or a prefix of it. */
const matches = (query: string, text: string) => {
  const have = words(text);
  const stem = (w: string) => w.replace(/(ing|ed|es|s)$/, "");
  return words(query).every((q) => have.some((w) => stem(w) === stem(q)));
};

export function fixture(scenario: Scenario): { issue: JiraIssue; ports: Ports; changes: Change[] } {
  const next = random(scenario.id);
  const decoys = scenario.decoys ?? [];
  const named = new Set([...scenario.culprits, ...decoys]);
  // Where no code is to blame, another fault on the same service would make the answer ambiguous.
  // Everywhere else they stay in: telling two risky changes apart is the job.
  const others = built
    .filter((b) => !named.has(b.id) && (scenario.culprits.length > 0 || b.repo !== scenario.service))
    .map((b) => ({ b, order: next() }))
    .sort((x, y) => x.order - y.order)
    .slice(0, 9)
    .map(({ b }) => ({ b, hours: 1 + next() * 68 }));
  const placed = [
    ...scenario.culprits.map((id, i) => ({ id, hours: scenario.hours + i * 2 })),
    ...decoys.map((id, i) => ({ id, hours: 0.3 + i * 0.5 })),
  ].map(({ id, hours }) => {
    const b = built.find((x) => x.id === id);
    if (!b) throw new Error(`${scenario.id}: unknown change ${id}`);
    return { b, hours };
  });
  const changes = [...placed, ...others].map(({ b, hours }) =>
    toChange(b, built.indexOf(b), new Date(T0.getTime() - hours * HOUR)),
  );

  const issue: JiraIssue = {
    id: "1",
    key: "OPS-1",
    projectKey: "OPS",
    summary: scenario.summary,
    description: scenario.description,
    issueType: "Incident",
    status: "Open",
    statusCategory: "new",
    priority: "High",
    assignee: null,
    reporter: null,
    labels: [],
    components: [],
    createdAt: new Date(T0.getTime() + 10 * 60_000).toISOString(),
    resolvedAt: null,
  };
  const tickets = [
    ...(scenario.reports ?? []).map((summary, i) => ({ summary, at: T0.getTime() + (5 + i * 4) * 60_000 })),
    ...(scenario.noise ?? ["Question about my invoice", "Please delete my account"]).map((summary, i) => ({
      summary,
      at: T0.getTime() - (i + 1) * HOUR,
    })),
  ].map(
    (t, i): JiraIssue => ({
      ...issue,
      id: `s${i}`,
      key: `SUP-${i + 1}`,
      projectKey: "SUP",
      issueType: "Service Request",
      summary: t.summary,
      description: "",
      createdAt: new Date(t.at).toISOString(),
    }),
  );

  return {
    issue,
    changes,
    ports: {
      issues: {
        issue: async () => issue,
        comments: async () => [],
        search: async ({ text, from, to }) =>
          tickets.filter(
            (t) => matches(text, t.summary) && new Date(t.createdAt) >= from && new Date(t.createdAt) <= to,
          ),
        url: (key) => `https://jira.example/browse/${key}`,
      },
      knowledge: {
        search: async (text) =>
          pages
            .filter((p) => matches(text, `${p.title} ${p.body}`))
            .map((p) => ({
              id: p.id,
              title: p.title,
              spaceKey: "ENG",
              excerpt: p.body.slice(0, 160),
              url: `https://wiki.example/${p.id}`,
              updatedAt: null,
            })),
        page: async (id) => {
          const p = pages.find((x) => x.id === id);
          if (!p) throw new Error("Page not found");
          return {
            id: p.id,
            title: p.title,
            createdAt: null,
            updatedAt: null,
            text: p.body,
            url: `https://wiki.example/${p.id}`,
          };
        },
      },
      changes: {
        services: async () => [...new Set(built.map((b) => b.repo))].map((repo) => ({ repo, service: repo })),
        between: async (from, to) => changes.filter((c) => c.mergedAt >= from && c.mergedAt <= to),
        deployments: async () => [],
        search: async (text, from, to) =>
          changes
            .filter(
              (c) =>
                c.mergedAt >= from && c.mergedAt <= to && words(text).some((w) => c.diff.toLowerCase().includes(w)),
            )
            .slice(0, 10),
      },
    },
  };
}
