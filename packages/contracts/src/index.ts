import { z } from "zod";

/* ---------- Evidence ---------- */

export const EvidenceKind = z.enum([
  "change",
  "deployment",
  "prior_incident",
  "runbook",
  "customer_signal",
  "duplicate",
  "owner",
]);
export type EvidenceKind = z.infer<typeof EvidenceKind>;

export const SuspicionFeatures = z.object({
  timeProximity: z.number(),
  serviceMatch: z.number(),
  signatureOverlap: z.number(),
  diffRisk: z.number(),
  priorIncidentMatch: z.number(),
  deployed: z.number(),
});
export type SuspicionFeatures = z.infer<typeof SuspicionFeatures>;

export const Evidence = z.object({
  id: z.string(),
  kind: EvidenceKind,
  title: z.string(),
  summary: z.string(),
  url: z.string().nullable(),
  /** When the thing happened (merge, page update, ticket creation). */
  observedAt: z.string().nullable(),
  score: z.number().nullable(),
  data: z.record(z.string(), z.unknown()),
});
export type Evidence = z.infer<typeof Evidence>;

/* ---------- Dossier ---------- */

export const Confidence = z.enum(["high", "medium", "low"]);
export type Confidence = z.infer<typeof Confidence>;

export const CodeReference = z.object({
  path: z.string(),
  snippet: z.string(),
  why: z.string(),
});
export type CodeReference = z.infer<typeof CodeReference>;

export const Claim = z.object({
  text: z.string(),
  evidenceIds: z.array(z.string()),
});
export type Claim = z.infer<typeof Claim>;

export const SuspectChange = z.object({
  changeId: z.string(),
  repo: z.string(),
  prId: z.number().nullable(),
  title: z.string(),
  authorName: z.string().nullable(),
  authorAccountId: z.string().nullable(),
  mergedAt: z.string(),
  url: z.string().nullable(),
  score: z.number(),
  features: SuspicionFeatures,
});
export type SuspectChange = z.infer<typeof SuspectChange>;

export const Hypothesis = z.object({
  rank: z.number().int(),
  title: z.string(),
  mechanism: z.string(),
  confidence: Confidence,
  reasons: z.array(Claim),
  counterEvidence: z.array(Claim),
  codeReferences: z.array(CodeReference),
  suspect: SuspectChange.nullable(),
});
export type Hypothesis = z.infer<typeof Hypothesis>;

export const ActionType = z.enum([
  "revert_pr",
  "hotfix_ticket",
  "link_duplicates",
  "status_update",
  "postmortem_draft",
]);
export type ActionType = z.infer<typeof ActionType>;

export const ActionStatus = z.enum(["offered", "running", "done", "failed", "shadow"]);
export type ActionStatus = z.infer<typeof ActionStatus>;

export const ActionView = z.object({
  id: z.string(),
  type: ActionType,
  label: z.string(),
  rationale: z.string(),
  status: ActionStatus,
  resultUrl: z.string().nullable(),
  resultText: z.string().nullable(),
  error: z.string().nullable(),
});
export type ActionView = z.infer<typeof ActionView>;

export const TimelineEntry = z.object({
  at: z.string(),
  kind: z.enum(["change", "deployment", "signal", "incident", "detection"]),
  label: z.string(),
  evidenceId: z.string().nullable(),
  suspect: z.boolean(),
});
export type TimelineEntry = z.infer<typeof TimelineEntry>;

export const SourceStatus = z.object({
  source: z.enum(["changes", "knowledge", "signals", "ownership"]),
  status: z.enum(["ok", "empty", "unavailable"]),
  detail: z.string(),
});
export type SourceStatus = z.infer<typeof SourceStatus>;

export const Dossier = z.object({
  version: z.number().int(),
  issueKey: z.string(),
  service: z.string().nullable(),
  summary: z.string(),
  impact: z.string(),
  t0: z.string(),
  hypotheses: z.array(Hypothesis),
  knownFix: Claim.nullable(),
  affectedCustomers: z.object({ count: z.number().int(), issueKeys: z.array(z.string()) }),
  timeline: z.array(TimelineEntry),
  sources: z.array(SourceStatus),
  notes: z.array(z.string()),
  aiAvailable: z.boolean(),
  generatedAt: z.string(),
});
export type Dossier = z.infer<typeof Dossier>;

/* ---------- Panel API ---------- */

export const InvestigationStatus = z.enum(["queued", "running", "completed", "failed", "canceled"]);
export type InvestigationStatus = z.infer<typeof InvestigationStatus>;

export const ProgressStep = z.object({
  at: z.string(),
  stage: z.string(),
  text: z.string(),
});
export type ProgressStep = z.infer<typeof ProgressStep>;

export const InvestigationView = z.object({
  id: z.string(),
  issueKey: z.string(),
  status: InvestigationStatus,
  trigger: z.string(),
  startedAt: z.string(),
  finishedAt: z.string().nullable(),
  costUsd: z.number(),
  progress: z.array(ProgressStep),
  dossier: Dossier.nullable(),
  evidence: z.array(Evidence),
  actions: z.array(ActionView),
  shadowMode: z.boolean(),
  error: z.string().nullable(),
});
export type InvestigationView = z.infer<typeof InvestigationView>;

export const ActionPreview = z.object({
  actionId: z.string(),
  type: ActionType,
  title: z.string(),
  /** Plain statement of exactly what will happen on confirm. */
  effect: z.string(),
  fields: z.array(z.object({ label: z.string(), value: z.string() })),
  diff: z.string().nullable(),
  editableText: z.string().nullable(),
  warnings: z.array(z.string()),
  shadowMode: z.boolean(),
  confirmToken: z.string(),
});
export type ActionPreview = z.infer<typeof ActionPreview>;

/* ---------- Config ---------- */

export const TenantConfig = z.object({
  /** Projects whose high-priority issues Traceline investigates automatically. */
  incidentProjects: z.array(z.string()).default([]),
  incidentPriorities: z.array(z.string()).default(["Highest", "High"]),
  incidentIssueTypes: z.array(z.string()).default([]),
  /** Projects customers report into; watched for spikes. */
  supportProjects: z.array(z.string()).default([]),
  spike: z
    .object({
      enabled: z.boolean().default(true),
      threshold: z.number().int().min(2).max(50).default(3),
      windowMinutes: z.number().int().min(1).max(240).default(10),
      /** Project new spike incidents are created in. */
      targetProject: z.string().nullable().default(null),
    })
    .default({ enabled: true, threshold: 3, windowMinutes: 10, targetProject: null }),
  lookbackHours: z.number().int().min(1).max(336).default(72),
  serviceMap: z.array(z.object({ repo: z.string(), service: z.string() })).default([]),
  knowledgeSpaces: z.array(z.string()).default([]),
  postmortemSpace: z.string().nullable().default(null),
  shadowMode: z.boolean().default(false),
  postComment: z.boolean().default(true),
  dailyCostCapUsd: z.number().min(0).max(1000).default(20),
});
export type TenantConfig = z.infer<typeof TenantConfig>;
export const defaultConfig = (): TenantConfig => TenantConfig.parse({});
