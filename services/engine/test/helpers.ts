import { sql } from "drizzle-orm";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from "jose";
import type { JiraIssue } from "../src/atlassian/jira.ts";
import { setKeySource } from "../src/auth/fit.ts";
import { db, runMigrations } from "../src/db/client.ts";
import type { Change, Ports } from "../src/investigation/ports.ts";

const { publicKey, privateKey } = await generateKeyPair("RS256");
export async function useLocalKeys() {
  setKeySource(createLocalJWKSet({ keys: [{ ...(await exportJWK(publicKey)), kid: "t", alg: "RS256" }] }));
}

export const CLOUD = "cloud-1";
export const ENVIRONMENT = "22222222-2222-4222-8222-222222222222";
export function invocation(
  app: "jira" | "bitbucket" = "jira",
  over: {
    principal?: string;
    issue?: { id: string; key: string };
    audience?: string;
    expired?: boolean;
    cloudId?: string;
    product?: "confluence";
  } = {},
) {
  const id = app === "jira" ? process.env.FORGE_JIRA_APP_ID : process.env.FORGE_BITBUCKET_APP_ID;
  const cloudId = over.cloudId ?? CLOUD;
  const contexts =
    app === "jira"
      ? [
          { name: "jira", cloudId, apiBaseUrl: `https://api.atlassian.com/ex/jira/${cloudId}` },
          { name: "confluence", cloudId, apiBaseUrl: `https://api.atlassian.com/ex/confluence/${cloudId}` },
        ].filter((c) => c.name === (over.product ?? "jira"))
      : [{ name: "bitbucket", workspaceId: "{ws-1}", apiBaseUrl: "https://api.bitbucket.org/2.0" }];
  return new SignJWT({
    app: {
      installation: { id: `install-${over.product ?? app}-${cloudId}`, contexts },
      apiBaseUrl: contexts[0]?.apiBaseUrl,
      module: { key: "m" },
      environment: { id: `ari:cloud:ecosystem::environment/${ENVIRONMENT}`, type: "PRODUCTION" },
    },
    context: {
      ...(app === "jira" ? { cloudId, siteUrl: "https://example.atlassian.net" } : { workspaceId: "{ws-1}" }),
      ...(over.issue ? { extension: { issue: over.issue } } : {}),
    },
    ...(over.principal ? { principal: over.principal } : {}),
  })
    .setProtectedHeader({ alg: "RS256", kid: "t" })
    .setIssuer("forge/invocation-token")
    .setAudience(over.audience ?? `ari:cloud:ecosystem::app/${id}`)
    .setIssuedAt()
    .setExpirationTime(over.expired ? Math.floor(Date.now() / 1000) - 60 : "5m")
    .sign(privateKey);
}

export async function freshDb() {
  await db().execute(sql`drop schema if exists public cascade`);
  await db().execute(sql`drop schema if exists drizzle cascade`);
  await db().execute(sql`create schema public`);
  await runMigrations();
}

export const T0 = new Date("2026-12-01T14:00:00Z");
export const hoursBefore = (h: number) => new Date(T0.getTime() - h * 3_600_000);

export const change = (over: Partial<Change>): Change => ({
  id: crypto.randomUUID(),
  workspaceId: "ws-1",
  repo: "payments-api",
  kind: "pr",
  prId: 1,
  commit: crypto.randomUUID().replace(/-/g, ""),
  parentCommit: "base",
  branch: "main",
  title: "Update docs",
  description: "",
  authorName: "Sam",
  authorEmail: null,
  authorAccountId: null,
  reviewers: [],
  url: null,
  mergedAt: hoursBefore(1),
  files: [{ path: "README.md", oldPath: "README.md", status: "modified", added: 1, removed: 0 }],
  diff: "+hello",
  diffTruncated: false,
  ...over,
});

export const issue = (over: Partial<JiraIssue> = {}): JiraIssue => ({
  id: "10001",
  key: "OPS-1",
  projectKey: "OPS",
  summary: "Checkout returns CARD_TOKEN_EXPIRED",
  description: "All card payments fail in retryCharge.",
  issueType: "Incident",
  status: "Open",
  statusCategory: "new",
  priority: "High",
  assignee: null,
  reporter: null,
  labels: [],
  components: [],
  createdAt: T0.toISOString(),
  resolvedAt: null,
  ...over,
});

export const ports = (over: { changes?: Change[]; duplicates?: JiraIssue[]; failKnowledge?: boolean } = {}): Ports => ({
  issues: {
    issue: async () => issue(),
    comments: async () => [],
    search: async () => over.duplicates ?? [],
    url: (k) => `https://example.atlassian.net/browse/${k}`,
  },
  knowledge: {
    search: async () => {
      if (over.failKnowledge) throw new Error("Confluence 503");
      return [];
    },
    page: async () => {
      throw new Error("not found");
    },
  },
  changes: {
    services: async () => [{ repo: "payments-api", service: "payments-api" }],
    between: async (from, to) => (over.changes ?? []).filter((c) => c.mergedAt >= from && c.mergedAt <= to),
    deployments: async () => [],
    search: async () => [],
  },
});
