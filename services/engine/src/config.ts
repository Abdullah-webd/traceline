import { TenantConfig } from "@traceline/contracts";
import { z } from "zod";

const Env = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  PORT: z.coerce.number().default(8080),
  LOG_LEVEL: z.string().default("info"),
  DATABASE_URL: z.string().min(1),
  OPENAI_API_KEY: z.string().min(1),
  OPENAI_BASE_URL: z.string().url().optional(),
  MODEL_LEAD: z.string().default("gpt-6.2-sol"),
  MODEL_WORKER: z.string().default("gpt-6-luna"),
  MODEL_ESCALATION: z.string().default("gpt-6.2-astra"),
  MAX_COST_PER_INVESTIGATION_USD: z.coerce.number().default(1),
  /** 32+ chars. Derives the token-encryption and action-signing keys. */
  ENGINE_SECRET: z.string().min(32),
  /** JSON settings a newly installed site starts with. For single-company deployments; unset otherwise. */
  DEFAULT_SETTINGS: z
    .string()
    .default("{}")
    .transform((value) => TenantConfig.parse(JSON.parse(value))),
  FORGE_JIRA_APP_ID: z.string().min(1),
  FORGE_BITBUCKET_APP_ID: z.string().min(1),
  FORGE_JWKS_URL: z.string().url().default("https://forge.cdn.prod.atlassian-dev.net/.well-known/jwks.json"),
  LANGFUSE_PUBLIC_KEY: z.string().optional(),
  LANGFUSE_SECRET_KEY: z.string().optional(),
  LANGFUSE_BASE_URL: z.string().optional(),
  /** Where this engine is reached from outside, for links in tickets. Railway sets the domain itself. */
  PUBLIC_URL: z.string().url().optional(),
  RAILWAY_PUBLIC_DOMAIN: z.string().optional(),
  /** Off unless set to "true": traces then include ticket text, pages and code. */
  TRACE_CONTENT: z
    .string()
    .optional()
    .transform((value) => value === "true"),
});
export type Env = z.infer<typeof Env>;

let cached: Env | undefined;
export function env(): Env {
  if (!cached) {
    const parsed = Env.safeParse(process.env);
    if (!parsed.success) {
      const missing = parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`);
      throw new Error(`Invalid environment:\n  ${missing.join("\n  ")}`);
    }
    cached = parsed.data;
  }
  return cached;
}

export function publicUrl(): string {
  const e = env();
  if (e.PUBLIC_URL) return e.PUBLIC_URL.replace(/\/$/, "");
  if (e.RAILWAY_PUBLIC_DOMAIN) return `https://${e.RAILWAY_PUBLIC_DOMAIN}`;
  return `http://localhost:${e.PORT}`;
}
