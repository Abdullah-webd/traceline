import { LangfuseSpanProcessor } from "@langfuse/otel";
import { startActiveObservation } from "@langfuse/tracing";
import { NodeSDK } from "@opentelemetry/sdk-node";
import { InMemorySpanExporter } from "@opentelemetry/sdk-trace-base";
import { expect, test } from "vitest";
import { hideContent } from "../src/llm/tracing.ts";

test("traces keep the measurements and drop the customer's content", async () => {
  const exporter = new InMemorySpanExporter();
  const processor = new LangfuseSpanProcessor({ publicKey: "pk", secretKey: "sk", exporter, mask: hideContent });
  const sdk = new NodeSDK({ instrumentations: [], spanProcessors: [processor] });
  sdk.start();
  await startActiveObservation(
    "lead",
    async (generation) => {
      generation.update({
        model: "some-model",
        input: [{ role: "user", content: "SECRET ticket" }],
        output: { answer: "SECRET code" },
        metadata: { round: 2 },
        usageDetails: { input: 120, output: 30 },
      });
    },
    { asType: "generation" },
  );
  await processor.forceFlush();
  const sent = JSON.stringify(exporter.getFinishedSpans().map((span) => span.attributes));
  await sdk.shutdown();
  expect(sent).not.toContain("SECRET");
  expect(sent).toContain("some-model");
  expect(sent).toContain("120");
});
