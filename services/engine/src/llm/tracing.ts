import { LangfuseSpanProcessor } from "@langfuse/otel";
import { NodeSDK } from "@opentelemetry/sdk-node";
import { env } from "../config.ts";
import { log } from "../lib/log.ts";

let sdk: NodeSDK | undefined;

/** Measurements leave this server, customer content does not. Set TRACE_CONTENT=true to debug with your own data. */
export const hideContent = ({ data }: { data: unknown }) => (typeof data === "number" ? data : "[not recorded]");

export function startTracing(): void {
  const { LANGFUSE_PUBLIC_KEY, LANGFUSE_SECRET_KEY, LANGFUSE_BASE_URL, NODE_ENV, TRACE_CONTENT } = env();
  if (!LANGFUSE_PUBLIC_KEY || !LANGFUSE_SECRET_KEY) {
    log.warn("Langfuse keys missing: LLM calls will not be traced");
    return;
  }
  sdk = new NodeSDK({
    instrumentations: [],
    spanProcessors: [
      new LangfuseSpanProcessor({
        publicKey: LANGFUSE_PUBLIC_KEY,
        secretKey: LANGFUSE_SECRET_KEY,
        ...(LANGFUSE_BASE_URL ? { baseUrl: LANGFUSE_BASE_URL } : {}),
        environment: NODE_ENV,
        ...(TRACE_CONTENT ? {} : { mask: hideContent }),
      }),
    ],
  });
  sdk.start();
}

export async function stopTracing(): Promise<void> {
  await sdk?.shutdown();
}
