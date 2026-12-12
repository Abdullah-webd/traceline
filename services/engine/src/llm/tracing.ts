import { LangfuseSpanProcessor } from "@langfuse/otel";
import { NodeSDK } from "@opentelemetry/sdk-node";
import { env } from "../config.ts";
import { log } from "../lib/log.ts";

let sdk: NodeSDK | undefined;

export function startTracing(): void {
  const { LANGFUSE_PUBLIC_KEY, LANGFUSE_SECRET_KEY, LANGFUSE_BASE_URL, NODE_ENV } = env();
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
      }),
    ],
  });
  sdk.start();
}

export async function stopTracing(): Promise<void> {
  await sdk?.shutdown();
}
