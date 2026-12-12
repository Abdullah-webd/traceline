import { and, desc, eq, gt, sql } from "drizzle-orm";
import { z } from "zod";
import { createPostmortem, linkDuplicates } from "./actions/actions.ts";
import { doc, p, text, ul } from "./atlassian/adf.ts";
import { type JiraClient, type JiraIssue, quote } from "./atlassian/jira.ts";
import { TokenUnavailableError } from "./auth/tokens.ts";
import { env } from "./config.ts";
import { db, schema } from "./db/client.ts";
import { changeStore } from "./investigation/change-store.ts";
import { data, SIGNATURE } from "./investigation/prompts.ts";
import { dossierOf, latest, start } from "./investigation/runs.ts";
import { UserError } from "./lib/errors.ts";
import { log } from "./lib/log.ts";
import { ask, Budget } from "./llm/client.ts";
import { enqueue } from "./queue.ts";
import { allTenants, audit, issueUrl, jiraAs, type Tenant, tenantById } from "./tenants.ts";

const cluster = schema.signalCluster;
const ticket = schema.signalTicket;

export const Signature = z.object({
  isProblemReport: z.boolean(),
  service: z.string().nullable(),
  symptom: z.string(),
  errorCode: z.string().nullable(),
  matchesClusterId: z.string().nullable(),
});
export type Signature = z.infer<typeof Signature>;

export async function classify(
  issue: Pick<JiraIssue, "summary" | "description">,
  services: string[],
  open: { id: string; service: string | null; symptom: string }[],
): Promise<Signature> {
  return ask({
    name: "signature",
    model: env().MODEL_WORKER,
    effort: "low",
    instructions: SIGNATURE,
    schema: Signature,
    budget: new Budget(0.05, 45_000),
    timeoutMs: 40_000,
    input: [
      `Services: ${services.join(", ") || "none known"}`,
      data("open groups", open),
      data("ticket", { summary: issue.summary, description: issue.description.slice(0, 3_000) }),
    ].join("\n\n"),
  });
}

const isIncident = (tenant: Tenant, issue: JiraIssue) => {
  const { incidentProjects, incidentPriorities, incidentIssueTypes } = tenant.config;
  return (
    incidentProjects.includes(issue.projectKey) &&
    issue.statusCategory !== "done" &&
    (issue.priority === null || incidentPriorities.length === 0 || incidentPriorities.includes(issue.priority)) &&
    (incidentIssueTypes.length === 0 || incidentIssueTypes.includes(issue.issueType))
  );
};

/** A new or changed ticket: investigate it if it is an incident, count it if it is a customer report. */
export async function handleIssue(tenantId: string, issueId: string): Promise<void> {
  const tenant = await tenantById(tenantId);
  const issue = await (await jiraAs(tenant, null)).issue(issueId);
  if (isIncident(tenant, issue) && !(await latest(tenant.id, issue.id)))
    await start({ tenant, issue, trigger: "auto", accountId: null }).catch((error) => {
      if (!(error instanceof UserError)) throw error;
      log.warn({ tenant: tenant.id, err: error.message }, "automatic investigation not started");
    });
  if (watches(tenant, issue))
    await enqueue("signal", { tenantId, issueId }, { singletonKey: `${tenantId}:${issueId}` });
}

/** The ticket was given to Traceline. Event delivery can lag, so a run from the last minutes counts. */
export async function handleAssigned(tenantId: string, issueId: string, at: number): Promise<void> {
  const tenant = await tenantById(tenantId);
  const issue = await (await jiraAs(tenant, null)).issue(issueId);
  const last = await latest(tenant.id, issue.id);
  if (last && last.createdAt.getTime() > at - 5 * 60_000) return;
  await start({ tenant, issue, trigger: "assigned", accountId: null }).catch((error) => {
    if (!(error instanceof UserError)) throw error;
    log.warn({ tenant: tenant.id, err: error.message }, "assigned investigation not started");
  });
}

const watches = (tenant: Tenant, issue: JiraIssue) =>
  tenant.config.spike.enabled &&
  tenant.config.supportProjects.includes(issue.projectKey) &&
  // Incidents Traceline opened itself are not customer reports.
  !issue.labels.includes("traceline");

/** Group one customer ticket with others like it; open an incident when the group crosses the threshold. */
export async function handleSignal(tenantId: string, issueId: string): Promise<void> {
  const tenant = await tenantById(tenantId);
  const jira = await jiraAs(tenant, null);
  const issue = await jira.issue(issueId);
  if (!watches(tenant, issue)) return;
  const { threshold, windowMinutes } = tenant.config.spike;
  const reportedAt = new Date(issue.createdAt);

  const outcome = await db().transaction(async (tx) => {
    // One ticket at a time per site, so three arriving together still land in one group.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`signal:${tenant.id}`}, 0))`);
    const [known] = await tx
      .select()
      .from(ticket)
      .where(and(eq(ticket.tenantId, tenant.id), eq(ticket.issueId, issue.id)));
    if (known) return null;
    const open = await tx
      .select()
      .from(cluster)
      .where(
        and(
          eq(cluster.tenantId, tenant.id),
          gt(cluster.lastAt, new Date(reportedAt.getTime() - Math.max(windowMinutes, 240) * 60_000)),
        ),
      )
      .orderBy(desc(cluster.lastAt))
      .limit(25);
    const services = [
      ...new Set((await changeStore(tenant.bbWorkspaceId, tenant.config).services()).map((s) => s.service)),
    ];
    const signature = await classify(
      issue,
      services,
      open.map(({ id, service, symptom }) => ({ id, service, symptom })),
    );
    const record = { tenantId: tenant.id, issueId: issue.id, issueKey: issue.key, signature, reportedAt };
    if (!signature.isProblemReport) {
      await tx.insert(ticket).values(record);
      return null;
    }
    let group = open.find((o) => o.id === signature.matchesClusterId);
    if (group) {
      const lastAt = reportedAt > group.lastAt ? reportedAt : group.lastAt;
      await tx.update(cluster).set({ lastAt }).where(eq(cluster.id, group.id));
    } else
      [group] = await tx
        .insert(cluster)
        .values({
          tenantId: tenant.id,
          service: signature.service && services.includes(signature.service) ? signature.service : null,
          symptom: signature.symptom,
          firstAt: reportedAt,
          lastAt: reportedAt,
        })
        .returning();
    if (!group) return null;
    await tx.insert(ticket).values({ ...record, clusterId: group.id });
    const members = await tx
      .select()
      .from(ticket)
      .where(
        and(
          eq(ticket.clusterId, group.id),
          gt(ticket.reportedAt, new Date(reportedAt.getTime() - windowMinutes * 60_000)),
        ),
      )
      .orderBy(ticket.reportedAt);
    if (group.incidentKey) return { kind: "joined" as const, incident: group.incidentKey };
    if (members.length < threshold) return null;
    if (tenant.config.shadowMode) {
      log.info({ tenant: tenant.id, tickets: members.length }, "spike seen in shadow mode");
      return { kind: "shadow" as const, keys: members.map((m) => m.issueKey) };
    }
    const incident = await openIncident(tenant, jira, group, members);
    await tx.update(cluster).set({ incidentKey: incident.key }).where(eq(cluster.id, group.id));
    return { kind: "opened" as const, incident, keys: members.map((m) => m.issueKey) };
  });

  if (!outcome) return;
  if (outcome.kind === "shadow") return audit(tenant, "spike.shadow", { tickets: outcome.keys }, { actor: null });
  if (outcome.kind === "joined") {
    await linkDuplicates(jira, outcome.incident, [issue.key]);
    return;
  }
  await audit(tenant, "spike.incident", { incident: outcome.incident.key, tickets: outcome.keys }, { actor: null });
  await linkDuplicates(jira, outcome.incident.key, outcome.keys);
  await start({ tenant, issue: outcome.incident, trigger: "spike", accountId: null });
}

async function openIncident(
  tenant: Tenant,
  jira: JiraClient,
  group: typeof cluster.$inferSelect,
  members: (typeof ticket.$inferSelect)[],
): Promise<{ id: string; key: string }> {
  const { config } = tenant;
  const project =
    config.spike.targetProject ?? config.incidentProjects[0] ?? (members[0]?.issueKey ?? "").replace(/-\d+$/, "");
  const types = await jira.issueTypes(project);
  const type =
    ["Incident", "[System] Incident", "Bug", "Task"].map((n) => types.find((t) => t.name === n)).find(Boolean) ??
    types[0];
  if (!type) throw new Error(`Traceline cannot create tickets in ${project}`);
  const fields = await jira.createFields(project, type.id);
  const symptom = group.symptom.charAt(0).toUpperCase() + group.symptom.slice(1);
  return jira.createIssue({
    project: { key: project },
    issuetype: { id: type.id },
    summary: `${symptom} (${members.length} customer reports)`.slice(0, 240),
    ...(fields.has("labels") ? { labels: ["traceline", "customer-spike"] } : {}),
    ...(fields.has("priority") ? { priority: { name: config.incidentPriorities[0] ?? "High" } } : {}),
    description: doc(
      p(
        text(
          `Traceline opened this because ${members.length} customers reported the same problem within ${config.spike.windowMinutes} minutes.`,
        ),
      ),
      ...(group.service ? [p(text(`Service: ${group.service}`))] : []),
      p(text(`First report: ${members[0]?.reportedAt.toISOString()}`)),
      ul(members.map((m) => [text(m.issueKey, issueUrl(tenant, m.issueKey))])),
    ),
  });
}

/** Forge can deliver events minutes late, so look for new tickets ourselves as well. */
export async function sweep(): Promise<void> {
  for (const tenant of await allTenants()) {
    const projects = [
      ...new Set([
        ...tenant.config.incidentProjects,
        ...(tenant.config.spike.enabled ? tenant.config.supportProjects : []),
      ]),
    ];
    if (projects.length === 0) continue;
    try {
      const jira = await jiraAs(tenant, null);
      const found = await jira.search(
        `project in (${projects.map(quote).join(", ")}) AND created >= -10m ORDER BY created ASC`,
        50,
      );
      for (const issue of found) {
        const [seen] = await db()
          .select({ id: ticket.issueId })
          .from(ticket)
          .where(and(eq(ticket.tenantId, tenant.id), eq(ticket.issueId, issue.id)));
        const pending =
          (watches(tenant, issue) && !seen) || (isIncident(tenant, issue) && !(await latest(tenant.id, issue.id)));
        if (pending)
          await enqueue(
            "issue-created",
            { tenantId: tenant.id, issueId: issue.id },
            { singletonKey: `${tenant.id}:${issue.id}` },
          );
      }
    } catch (error) {
      if (error instanceof TokenUnavailableError) log.info({ tenant: tenant.id }, "sweep skipped: no app token yet");
      else log.warn({ tenant: tenant.id, err: error instanceof Error ? error.message : String(error) }, "sweep failed");
    }
  }
}

/** When an investigated incident is resolved, write the first postmortem draft while the facts are fresh. */
export async function handleResolved(tenantId: string, issueId: string): Promise<void> {
  const tenant = await tenantById(tenantId);
  if (!tenant.config.postmortemSpace || tenant.config.shadowMode) return;
  const run = await latest(tenant.id, issueId, true);
  const dossier = run ? await dossierOf(run.id) : null;
  if (!run || !dossier) return;
  const jira = await jiraAs(tenant, null);
  if ((await jira.issue(issueId)).statusCategory !== "done") return;
  const a = schema.action;
  const [claimed] = await db()
    .update(a)
    .set({ status: "running", updatedAt: new Date() })
    .where(and(eq(a.investigationId, run.id), eq(a.type, "postmortem_draft"), eq(a.status, "offered")))
    .returning();
  if (!claimed) return;
  try {
    const page = await createPostmortem({ tenant, accountId: null, run, dossier, jira });
    await db()
      .update(a)
      .set({ status: "done", resultText: page.text, resultUrl: page.url, updatedAt: new Date() })
      .where(eq(a.id, claimed.id));
    await audit(tenant, "action.done.postmortem_draft", { url: page.url }, { actor: null, investigationId: run.id });
    await jira.addComment(
      run.issueKey,
      doc(p(text("Traceline drafted a postmortem: "), text("open it in Confluence", page.url))),
      true,
    );
  } catch (error) {
    // Back to offered, so the retry or a person in the panel can pick it up.
    await db()
      .update(a)
      .set({ status: "offered", updatedAt: new Date() })
      .where(and(eq(a.id, claimed.id), eq(a.status, "running")));
    throw error;
  }
}
