import {
  type BuiltChange,
  built,
  diffMentions,
  matches,
  pages,
  placeChanges,
  type Scenario,
  searchPages,
} from "@traceline/sample-world";
import type { JiraIssue } from "../../services/engine/src/atlassian/jira.ts";
import type { Change, Ports } from "../../services/engine/src/investigation/ports.ts";

const HOUR = 3_600_000;
export const T0 = new Date("2026-12-08T14:20:00Z");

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

export function fixture(scenario: Scenario): { issue: JiraIssue; ports: Ports; changes: Change[] } {
  const changes = placeChanges(scenario, T0).map((p) => toChange(p.change, p.index, p.mergedAt));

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
          searchPages(text).map((p) => ({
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
        services: async () => [...new Set(built().map((b) => b.repo))].map((repo) => ({ repo, service: repo })),
        between: async (from, to) => changes.filter((c) => c.mergedAt >= from && c.mergedAt <= to),
        deployments: async () => [],
        search: async (text, from, to) =>
          changes.filter((c) => c.mergedAt >= from && c.mergedAt <= to && diffMentions(text, c.diff)).slice(0, 10),
      },
    },
  };
}
