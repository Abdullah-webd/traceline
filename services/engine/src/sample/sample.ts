import {
  type BuiltChange,
  built,
  diffMentions,
  pages,
  placeChanges,
  type Scenario,
  scenarios,
  searchPages,
} from "@traceline/sample-world";
import { and, desc, eq } from "drizzle-orm";
import { doc, p, strong, text } from "../atlassian/adf.ts";
import type { JiraClient } from "../atlassian/jira.ts";
import { publicUrl } from "../config.ts";
import { db, schema } from "../db/client.ts";
import type { Change, ChangePort, KnowledgePort } from "../investigation/ports.ts";
import { UserError } from "../lib/errors.ts";
import { audit, issueUrl, type Tenant } from "../tenants.ts";

const s = schema.sampleIncident;
export type SampleIncident = typeof s.$inferSelect;
export const SAMPLE_LABEL = "traceline-sample";

/** The incidents offered to people trying Traceline. Each has a past postmortem and customer reports to find. */
export const SAMPLES = [
  {
    id: "token-expired",
    name: "Card payments declined",
    pitch: "Returning customers' saved cards fail. A postmortem from March holds the fix.",
  },
  {
    id: "duplicate-email",
    name: "The same email sent many times",
    pitch: "Shoppers get eight copies of one order confirmation. Support is filling up.",
  },
  {
    id: "double-orders",
    name: "Customers charged twice",
    pitch: "A double click on Pay now creates two orders. It did not happen last week.",
  },
] as const;
export type SampleId = (typeof SAMPLES)[number]["id"];

function scenario(id: string): Scenario {
  const found = scenarios.find((x) => x.id === id);
  if (!found || !SAMPLES.some((x) => x.id === id)) throw new UserError("Choose one of the sample incidents.");
  return found;
}

/* ---------- Where the sample shop lives ---------- */

const repoUrl = (repo: string) => `${publicUrl()}/sample/${repo}`;
export const sampleChangeUrl = (repo: string, prId: number) => `${repoUrl(repo)}/pull/${prId}`;
export const samplePageUrl = (id: string) => `${publicUrl()}/sample/wiki/${id}`;
/** Pull request numbers follow the shop's history, the same on every site. */
const prIdOf = (index: number) => 100 + index;

function toChange(b: BuiltChange, index: number, mergedAt: Date): Change {
  const prId = prIdOf(index);
  return {
    id: `sample:${b.id}`,
    workspaceId: "sample",
    repo: b.repo,
    kind: "pr",
    prId,
    commit: `sample-${index}`,
    parentCommit: `sample-${index}-parent`,
    branch: "main",
    title: b.title,
    description: b.description,
    authorName: b.author,
    authorEmail: null,
    authorAccountId: null,
    reviewers: [],
    url: sampleChangeUrl(b.repo, prId),
    mergedAt,
    files: b.files,
    diff: b.diff,
    diffTruncated: false,
  };
}

/** The shop's changes as they would have looked before this sample incident. */
export const sampleChanges = (sample: Pick<SampleIncident, "scenario" | "startedAt">): Change[] =>
  placeChanges(scenario(sample.scenario), sample.startedAt).map((x) => toChange(x.change, x.index, x.mergedAt));

export function sampleChangePort(sample: SampleIncident): ChangePort {
  const changes = sampleChanges(sample);
  const within = (c: Change, from: Date, to: Date) => c.mergedAt >= from && c.mergedAt <= to;
  return {
    services: async () => [...new Set(built().map((b) => b.repo))].map((repo) => ({ repo, service: repo })),
    between: async (from, to) =>
      changes.filter((c) => within(c, from, to)).sort((a, b) => b.mergedAt.getTime() - a.mergedAt.getTime()),
    deployments: async () => [],
    search: async (query, from, to) =>
      changes.filter((c) => within(c, from, to) && diffMentions(query, c.diff)).slice(0, 10),
  };
}

export const sampleKnowledgePort: KnowledgePort = {
  search: async (query) =>
    searchPages(query).map((x) => ({
      id: x.id,
      title: x.title,
      spaceKey: "SHOP",
      excerpt: x.body.slice(0, 160),
      url: samplePageUrl(x.id),
      updatedAt: null,
    })),
  page: async (id) => {
    const found = pages.find((x) => x.id === id);
    if (!found) throw new UserError("That page is not in the sample shop.", 404);
    return { id, title: found.title, createdAt: null, updatedAt: null, text: found.body, url: samplePageUrl(id) };
  },
};

/** One change of the sample shop by its index-based pull request number, for the public pages. */
export function samplePullRequest(repo: string, prId: number): BuiltChange | null {
  const all = built();
  const change = all[prId - 100];
  return change && change.repo === repo ? change : null;
}

/* ---------- Sample incidents on a site ---------- */

export async function sampleFor(tenantId: string, issueId: string): Promise<SampleIncident | null> {
  const [row] = await db()
    .select()
    .from(s)
    .where(and(eq(s.tenantId, tenantId), eq(s.issueId, issueId)));
  return row ?? null;
}

export async function samplesOf(tenant: Tenant) {
  const rows = await db().select().from(s).where(eq(s.tenantId, tenant.id)).orderBy(desc(s.createdAt)).limit(10);
  return rows.map((r) => ({
    issueKey: r.issueKey,
    url: issueUrl(tenant, r.issueKey),
    name: SAMPLES.find((x) => x.id === r.scenario)?.name ?? r.scenario,
    createdAt: r.createdAt.toISOString(),
  }));
}

const pick = (types: { id: string; name: string }[], names: string[]) =>
  names.map((n) => types.find((t) => t.name.toLowerCase() === n.toLowerCase())).find(Boolean);

/**
 * Create the incident and the customer reports as the person asking, so everything is theirs to see and delete.
 * The investigation then reads these real tickets, and the sample shop's code and wiki in place of their own.
 */
export async function createSample(input: {
  tenant: Tenant;
  jira: JiraClient;
  accountId: string;
  projectKey: string;
  sampleId: string;
}): Promise<SampleIncident> {
  const { tenant, jira, projectKey } = input;
  const chosen = scenario(input.sampleId);
  const project = (await jira.projects()).find((x) => x.key === projectKey);
  if (!project) throw new UserError(`You do not have access to project ${projectKey}.`, 403);
  const types = await jira.issueTypes(project.key);
  const incidentType = pick(types, ["[System] Incident", "Incident", "Bug", "Task"]) ?? types[0];
  const reportType =
    pick(types, ["[System] Service request", "Service request", "Support", "Task", "Bug"]) ?? incidentType;
  if (!incidentType || !reportType) throw new UserError(`You cannot create tickets in ${project.key}.`, 403);
  const [incidentFields, reportFields] = await Promise.all([
    jira.createFields(project.key, incidentType.id),
    reportType.id === incidentType.id ? null : jira.createFields(project.key, reportType.id),
  ]);
  const labelsFor = (fields: Set<string>) => (fields.has("labels") ? { labels: ["traceline", SAMPLE_LABEL] } : {});
  const note = p(
    strong("Sample incident. "),
    text("Traceline created this ticket to show how it works. The code and past postmortems it reads come from "),
    text("Traceline's sample shop", `${publicUrl()}/sample/`),
    text(", not from your Bitbucket or Confluence. Delete it whenever you like."),
  );
  const startedAt = new Date(Date.now() - 10 * 60_000);

  // Customers write first; the incident follows, as it would on a real night.
  const reportKeys: string[] = [];
  for (const summary of chosen.reports ?? []) {
    const created = await jira.createIssue({
      project: { key: project.key },
      issuetype: { id: reportType.id },
      summary,
      ...labelsFor(reportFields ?? incidentFields),
      description: doc(p(text(summary)), note),
    });
    reportKeys.push(created.key);
  }
  const incident = await jira.createIssue({
    project: { key: project.key },
    issuetype: { id: incidentType.id },
    summary: chosen.summary,
    ...labelsFor(incidentFields),
    description: doc(p(text(chosen.description)), note),
  });
  const [row] = await db()
    .insert(s)
    .values({
      tenantId: tenant.id,
      issueId: incident.id,
      issueKey: incident.key,
      scenario: chosen.id,
      startedAt,
      reportKeys,
      createdBy: input.accountId,
    })
    .returning();
  if (!row) throw new Error("sample incident not saved");
  await audit(
    tenant,
    "sample.created",
    { issueKey: incident.key, scenario: chosen.id, reports: reportKeys },
    { actor: input.accountId },
  );
  return row;
}
