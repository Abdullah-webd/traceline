import { createRemoteJWKSet, type JWTPayload, type JWTVerifyGetKey, jwtVerify } from "jose";
import { env } from "../config.ts";

export type ForgeApp = "jira" | "bitbucket";

export interface ForgeContext {
  app: ForgeApp;
  installationId: string;
  cloudId: string | null;
  workspaceId: string | null;
  siteUrl: string | null;
  apiBaseUrl: string;
  jiraApiBase: string | null;
  confluenceApiBase: string | null;
  /** Products this installation covers. Jira and Confluence are installed separately. */
  products: ("jira" | "confluence" | "bitbucket")[];
  principal: string | null;
  moduleKey: string | null;
  /** Issue the calling UI module is rendered on; comes from the signed token, never the body. */
  issue: { id: string; key: string } | null;
  /** The Forge environment (production, staging, development) the call came from, as a bare id. */
  environmentId: string | null;
}

interface FitClaims extends JWTPayload {
  app?: {
    installationId?: string;
    apiBaseUrl?: string;
    module?: { key?: string };
    environment?: { id?: string; type?: string };
    installation?: {
      id?: string;
      contexts?: { name?: string; apiBaseUrl?: string; cloudId?: string; workspaceId?: string }[];
    };
  };
  context?: {
    cloudId?: string;
    workspaceId?: string;
    siteUrl?: string;
    extension?: { issue?: { id?: string | number; key?: string } };
  };
  principal?: string;
}

export class FitError extends Error {}

const ari = (appId: string) => (appId.startsWith("ari:") ? appId : `ari:cloud:ecosystem::app/${appId}`);
const stripBraces = (id: string | undefined) => id?.replace(/^\{|\}$/g, "") ?? null;

let keySource: JWTVerifyGetKey | undefined;
const keys = () => {
  keySource ??= createRemoteJWKSet(new URL(env().FORGE_JWKS_URL));
  return keySource;
};
/** Tests sign with a local key pair. */
export const setKeySource = (source: JWTVerifyGetKey | undefined) => {
  keySource = source;
};

export async function verifyFit(authorization: string | undefined, app: ForgeApp): Promise<ForgeContext> {
  const token = authorization?.match(/^Bearer (.+)$/i)?.[1];
  if (!token) throw new FitError("missing invocation token");
  const audience = ari(app === "jira" ? env().FORGE_JIRA_APP_ID : env().FORGE_BITBUCKET_APP_ID);
  let claims: FitClaims;
  try {
    ({ payload: claims } = await jwtVerify<FitClaims>(token, keys(), {
      audience,
      issuer: "forge/invocation-token",
      clockTolerance: 5,
    }));
  } catch (error) {
    throw new FitError(error instanceof Error ? error.message : "invalid invocation token");
  }

  const contexts = claims.app?.installation?.contexts ?? [];
  const installationId = claims.app?.installation?.id ?? claims.app?.installationId;
  const apiBaseUrl = claims.app?.apiBaseUrl ?? contexts[0]?.apiBaseUrl;
  if (!installationId || !apiBaseUrl) throw new FitError("invocation token has no installation");

  const cloudId = claims.context?.cloudId ?? contexts.find((c) => c.cloudId)?.cloudId ?? null;
  const base = (product: string) =>
    contexts.find((c) => c.apiBaseUrl?.includes(`/ex/${product}/`))?.apiBaseUrl ??
    (apiBaseUrl.includes(`/ex/${product}/`) ? apiBaseUrl : null);
  const issue = claims.context?.extension?.issue;

  return {
    app,
    installationId,
    cloudId,
    workspaceId: stripBraces(claims.context?.workspaceId ?? contexts.find((c) => c.workspaceId)?.workspaceId),
    siteUrl: claims.context?.siteUrl ?? null,
    apiBaseUrl,
    jiraApiBase: base("jira") ?? (cloudId ? `https://api.atlassian.com/ex/jira/${cloudId}` : null),
    confluenceApiBase: base("confluence") ?? (cloudId ? `https://api.atlassian.com/ex/confluence/${cloudId}` : null),
    products: (["jira", "confluence", "bitbucket"] as const).filter((product) =>
      contexts.some((c) => c.name?.toLowerCase() === product || c.apiBaseUrl?.includes(`/ex/${product}/`)),
    ),
    principal: claims.principal ?? null,
    moduleKey: claims.app?.module?.key ?? null,
    issue: issue?.id && issue.key ? { id: String(issue.id), key: issue.key } : null,
    environmentId: claims.app?.environment?.id?.split("/").pop() || null,
  };
}
