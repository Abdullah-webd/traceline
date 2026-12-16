import type {
  ActionStatus,
  ActionType,
  Dossier,
  EvidenceKind,
  InvestigationStatus,
  ProgressStep,
  TenantConfig,
} from "@traceline/contracts";
import { sql } from "drizzle-orm";
import {
  boolean,
  customType,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  primaryKey,
  real,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

const tsvector = customType<{ data: string }>({ dataType: () => "tsvector" });
const at = (name: string) => timestamp(name, { withTimezone: true, mode: "date" });

export const tenant = pgTable(
  "tenant",
  {
    id: uuid().primaryKey().defaultRandom(),
    cloudId: text("cloud_id").notNull(),
    installationId: text("installation_id").notNull(),
    jiraApiBase: text("jira_api_base").notNull(),
    confluenceApiBase: text("confluence_api_base"),
    confluenceInstallationId: text("confluence_installation_id"),
    siteUrl: text("site_url"),
    /** Forge environment of the Jira app; Jira names the issue panel's open state after it. */
    forgeEnvironmentId: text("forge_environment_id"),
    agentAccountId: text("agent_account_id"),
    installerAccountId: text("installer_account_id"),
    bbWorkspaceId: text("bb_workspace_id"),
    bbInstallationId: text("bb_installation_id"),
    config: jsonb().$type<TenantConfig>().notNull(),
    createdAt: at("created_at").notNull().defaultNow(),
  },
  (t) => [uniqueIndex("tenant_cloud_id").on(t.cloudId), uniqueIndex("tenant_bb_workspace").on(t.bbWorkspaceId)],
);

/** A Bitbucket workspace that installed app B, whether or not it is linked to a site yet. */
export const workspace = pgTable("workspace", {
  id: text().primaryKey(),
  installationId: text("installation_id").notNull(),
  apiBase: text("api_base").notNull(),
  slug: text(),
  installerAccountId: text("installer_account_id"),
  /** One-time code a workspace admin pastes into Traceline's Jira settings to connect the two. */
  linkCode: text("link_code"),
  linkCodeExpiresAt: at("link_code_expires_at"),
  backfilledAt: at("backfilled_at"),
  createdAt: at("created_at").notNull().defaultNow(),
});

/** Short-lived Forge tokens, encrypted at rest. subject = "system" or an account id. */
export const authToken = pgTable(
  "auth_token",
  {
    installationId: text("installation_id").notNull(),
    subject: text().notNull(),
    sealed: text().notNull(),
    expiresAt: at("expires_at").notNull(),
  },
  (t) => [primaryKey({ columns: [t.installationId, t.subject] })],
);

export const changeEvent = pgTable(
  "change_event",
  {
    id: uuid().primaryKey().defaultRandom(),
    workspaceId: text("workspace_id").notNull(),
    repo: text().notNull(),
    kind: text().$type<"pr" | "commit">().notNull(),
    prId: integer("pr_id"),
    commit: text().notNull(),
    parentCommit: text("parent_commit"),
    branch: text().notNull(),
    title: text().notNull(),
    description: text().notNull().default(""),
    authorName: text("author_name"),
    authorEmail: text("author_email"),
    authorAccountId: text("author_account_id"),
    reviewers: jsonb().$type<string[]>().notNull().default([]),
    url: text(),
    mergedAt: at("merged_at").notNull(),
    files: jsonb()
      .$type<{ path: string; oldPath: string | null; status: string; added: number; removed: number }[]>()
      .notNull(),
    diff: text().notNull().default(""),
    diffTruncated: boolean("diff_truncated").notNull().default(false),
    search: tsvector().generatedAlwaysAs(
      sql`to_tsvector('simple', regexp_replace(coalesce(title,'') || ' ' || coalesce(description,'') || ' ' || left(coalesce(diff,''), 200000), '[^a-zA-Z0-9_]+', ' ', 'g'))`,
    ),
    createdAt: at("created_at").notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("change_event_commit").on(t.workspaceId, t.repo, t.commit),
    index("change_event_recent").on(t.workspaceId, t.repo, t.mergedAt.desc()),
    index("change_event_search").using("gin", t.search),
  ],
);

export const deployment = pgTable(
  "deployment",
  {
    id: text().primaryKey(),
    workspaceId: text("workspace_id").notNull(),
    repo: text().notNull(),
    environment: text().notNull(),
    environmentType: text("environment_type").notNull(),
    status: text().notNull(),
    commit: text(),
    url: text(),
    at: at("at").notNull(),
  },
  (t) => [index("deployment_recent").on(t.workspaceId, t.repo, t.at.desc())],
);

export const investigation = pgTable(
  "investigation",
  {
    id: uuid().primaryKey().defaultRandom(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenant.id, { onDelete: "cascade" }),
    issueId: text("issue_id").notNull(),
    issueKey: text("issue_key").notNull(),
    trigger: text().notNull(),
    /** Whose permissions reads use; null = app identity (automatic runs). */
    actorAccountId: text("actor_account_id"),
    status: text().$type<InvestigationStatus>().notNull().default("queued"),
    t0: at("t0"),
    brief: jsonb(),
    progress: jsonb().$type<ProgressStep[]>().notNull().default([]),
    costUsd: numeric("cost_usd", { precision: 10, scale: 6, mode: "number" }).notNull().default(0),
    error: text(),
    createdAt: at("created_at").notNull().defaultNow(),
    finishedAt: at("finished_at"),
  },
  (t) => [
    index("investigation_issue").on(t.tenantId, t.issueId, t.createdAt.desc()),
    uniqueIndex("investigation_one_active").on(t.tenantId, t.issueId).where(sql`status in ('queued','running')`),
  ],
);

export const evidence = pgTable(
  "evidence",
  {
    investigationId: uuid("investigation_id")
      .notNull()
      .references(() => investigation.id, { onDelete: "cascade" }),
    id: text().notNull(),
    kind: text().$type<EvidenceKind>().notNull(),
    title: text().notNull(),
    summary: text().notNull(),
    url: text(),
    observedAt: at("observed_at"),
    score: real(),
    data: jsonb().$type<Record<string, unknown>>().notNull(),
  },
  (t) => [primaryKey({ columns: [t.investigationId, t.id] })],
);

export const dossier = pgTable(
  "dossier",
  {
    investigationId: uuid("investigation_id")
      .notNull()
      .references(() => investigation.id, { onDelete: "cascade" }),
    version: integer().notNull(),
    body: jsonb().$type<Dossier>().notNull(),
    createdAt: at("created_at").notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.investigationId, t.version] })],
);

export const action = pgTable(
  "action",
  {
    id: uuid().primaryKey().defaultRandom(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenant.id, { onDelete: "cascade" }),
    investigationId: uuid("investigation_id")
      .notNull()
      .references(() => investigation.id, { onDelete: "cascade" }),
    type: text().$type<ActionType>().notNull(),
    idempotencyKey: text("idempotency_key").notNull(),
    label: text().notNull(),
    rationale: text().notNull(),
    payload: jsonb().$type<Record<string, unknown>>().notNull(),
    status: text().$type<ActionStatus>().notNull().default("offered"),
    actorAccountId: text("actor_account_id"),
    resultUrl: text("result_url"),
    resultText: text("result_text"),
    error: text(),
    updatedAt: at("updated_at").notNull().defaultNow(),
  },
  (t) => [uniqueIndex("action_idempotency").on(t.idempotencyKey), index("action_investigation").on(t.investigationId)],
);

export const a2aTask = pgTable(
  "a2a_task",
  {
    id: uuid().primaryKey().defaultRandom(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenant.id, { onDelete: "cascade" }),
    contextId: uuid("context_id").notNull(),
    accountId: text("account_id"),
    investigationId: uuid("investigation_id").references(() => investigation.id, {
      onDelete: "set null",
    }),
    /** The finished investigation a question is about. investigationId is only set when the task runs one. */
    aboutId: uuid("about_id").references(() => investigation.id, { onDelete: "set null" }),
    state: text().notNull(),
    text: text().notNull(),
    messageId: uuid("message_id").notNull().defaultRandom(),
    updatedAt: at("updated_at").notNull().defaultNow(),
    createdAt: at("created_at").notNull().defaultNow(),
  },
  (t) => [index("a2a_task_context").on(t.tenantId, t.contextId, t.createdAt.desc())],
);

/** Chat turns per context, so follow-ups keep their thread. */
export const chatTurn = pgTable(
  "chat_turn",
  {
    id: uuid().primaryKey().defaultRandom(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenant.id, { onDelete: "cascade" }),
    contextId: uuid("context_id").notNull(),
    role: text().$type<"user" | "assistant">().notNull(),
    text: text().notNull(),
    createdAt: at("created_at").notNull().defaultNow(),
  },
  (t) => [index("chat_turn_context").on(t.contextId, t.createdAt)],
);

export const signalCluster = pgTable(
  "signal_cluster",
  {
    id: uuid().primaryKey().defaultRandom(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenant.id, { onDelete: "cascade" }),
    service: text(),
    symptom: text().notNull(),
    incidentKey: text("incident_key"),
    firstAt: at("first_at").notNull(),
    lastAt: at("last_at").notNull(),
  },
  (t) => [index("signal_cluster_open").on(t.tenantId, t.lastAt.desc())],
);

export const signalTicket = pgTable(
  "signal_ticket",
  {
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenant.id, { onDelete: "cascade" }),
    issueId: text("issue_id").notNull(),
    issueKey: text("issue_key").notNull(),
    clusterId: uuid("cluster_id").references(() => signalCluster.id, { onDelete: "set null" }),
    signature: jsonb().$type<Record<string, unknown>>().notNull(),
    linked: boolean().notNull().default(false),
    reportedAt: at("reported_at").notNull(),
  },
  (t) => [primaryKey({ columns: [t.tenantId, t.issueId] }), index("signal_ticket_cluster").on(t.clusterId)],
);

export const auditEvent = pgTable(
  "audit_event",
  {
    id: uuid().primaryKey().defaultRandom(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenant.id, { onDelete: "cascade" }),
    investigationId: uuid("investigation_id"),
    actor: text().notNull(),
    type: text().notNull(),
    payload: jsonb().$type<Record<string, unknown>>().notNull(),
    at: at("at").notNull().defaultNow(),
  },
  (t) => [index("audit_event_investigation").on(t.tenantId, t.investigationId, t.at)],
);

/** A ticket Traceline created from the sample shop, so anyone can try it without their own code. */
export const sampleIncident = pgTable(
  "sample_incident",
  {
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenant.id, { onDelete: "cascade" }),
    issueId: text("issue_id").notNull(),
    issueKey: text("issue_key").notNull(),
    scenario: text().notNull(),
    /** When the sample problem started: the shop's history is placed before it. */
    startedAt: at("started_at").notNull(),
    reportKeys: jsonb("report_keys").$type<string[]>().notNull().default([]),
    createdBy: text("created_by"),
    createdAt: at("created_at").notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.tenantId, t.issueId] }),
    index("sample_incident_created").on(t.tenantId, t.createdAt),
  ],
);
