import { startActiveObservation } from "@langfuse/tracing";
import OpenAI from "openai";
import { zodTextFormat } from "openai/helpers/zod";
import type {
  FunctionTool,
  ResponseInput,
  ResponseInputItem,
  ResponseUsage,
} from "openai/resources/responses/responses";
import { z } from "zod";
import { env } from "../config.ts";
import { log } from "../lib/log.ts";

/** USD per 1M tokens: input, cached input, output. Source: OpenAI pricing page, 2026-12-10. */
const PRICES: Record<string, [number, number, number]> = {
  "gpt-6.2-astra": [8, 0.4, 40],
  "gpt-6.2-sol": [2, 0.1, 10],
  "gpt-6-luna": [0.1, 0.01, 0.5],
};

export type Effort = "low" | "medium" | "high";

export class BudgetExceededError extends Error {}
export class ModelUnavailableError extends Error {}

/** Cost and deadline for one investigation, shared by all of its model calls. */
export class Budget {
  spentUsd = 0;
  readonly capUsd: number;
  readonly deadline: number;
  readonly signal: AbortSignal;
  constructor(capUsd: number, timeoutMs: number, signal?: AbortSignal) {
    this.capUsd = capUsd;
    this.deadline = Date.now() + timeoutMs;
    this.signal = signal ?? new AbortController().signal;
  }
  add(model: string, usage: ResponseUsage | null | undefined): number {
    if (!usage) return 0;
    const [input, cached, output] = PRICES[model] ?? [8, 8, 40];
    const hit = usage.input_tokens_details?.cached_tokens ?? 0;
    const cost = ((usage.input_tokens - hit) * input + hit * cached + usage.output_tokens * output) / 1e6;
    this.spentUsd += cost;
    return cost;
  }
  check(): void {
    if (this.signal.aborted) throw new DOMException("Investigation canceled", "AbortError");
    if (this.spentUsd >= this.capUsd) throw new BudgetExceededError(`cost cap of $${this.capUsd} reached`);
    if (Date.now() >= this.deadline) throw new BudgetExceededError("time limit reached");
  }
  remainingMs(max: number): number {
    return Math.max(1_000, Math.min(max, this.deadline - Date.now()));
  }
}

let openai: OpenAI | undefined;
const client = () => {
  openai ??= new OpenAI({
    apiKey: env().OPENAI_API_KEY,
    ...(env().OPENAI_BASE_URL ? { baseURL: env().OPENAI_BASE_URL } : {}),
    maxRetries: 3,
  });
  return openai;
};

/** Cap concurrent calls so one busy tenant can't exhaust the provider's rate limit. */
let active = 0;
const waiting: (() => void)[] = [];
async function slot<T>(run: () => Promise<T>): Promise<T> {
  if (active >= 12) await new Promise<void>((resolve) => waiting.push(resolve));
  active++;
  try {
    return await run();
  } finally {
    active--;
    waiting.shift()?.();
  }
}

/** If a tier is down, the next one covers for it. */
const fallbackFor = (model: string): string | null => {
  const e = env();
  if (model === e.MODEL_WORKER) return e.MODEL_LEAD;
  if (model === e.MODEL_LEAD) return e.MODEL_ESCALATION;
  return null;
};

export interface Tool {
  name: string;
  description: string;
  parameters: z.ZodObject;
  run(args: never): Promise<unknown>;
}
export const tool = <S extends z.ZodObject>(definition: {
  name: string;
  description: string;
  parameters: S;
  run(args: z.infer<S>): Promise<unknown>;
}): Tool => definition as unknown as Tool;

const toFunctionTool = (t: Tool): FunctionTool => {
  const { $schema: _, ...parameters } = z.toJSONSchema(t.parameters) as Record<string, unknown>;
  return { type: "function", name: t.name, description: t.description, strict: true, parameters };
};

export interface AskOptions<S extends z.ZodType> {
  name: string;
  model: string;
  effort: Effort;
  instructions: string;
  input: string | ResponseInput;
  schema: S;
  budget: Budget;
  tools?: Tool[];
  maxToolCalls?: number;
  timeoutMs?: number;
}

/**
 * One agent turn: runs read-only tools until the model returns an answer that fits `schema`.
 * Tool failures go back to the model as text so it can adapt instead of crashing the run.
 */
export async function ask<S extends z.ZodType>(options: AskOptions<S>): Promise<z.infer<S>> {
  try {
    return await attempt(options);
  } catch (error) {
    const next = fallbackFor(options.model);
    const retryable =
      error instanceof OpenAI.APIError && !(error instanceof OpenAI.APIUserAbortError)
        ? error.status === undefined || error.status === 404 || error.status >= 429
        : error instanceof ModelUnavailableError;
    if (!retryable) throw error;
    log.warn({ model: options.model, next, agent: options.name }, "model call failed");
    if (!next) throw new ModelUnavailableError(error instanceof Error ? error.message : "model unavailable");
    try {
      return await attempt({ ...options, model: next });
    } catch (second) {
      if (second instanceof BudgetExceededError) throw second;
      throw new ModelUnavailableError(second instanceof Error ? second.message : "model unavailable");
    }
  }
}

/** The SDK's parse helper adds fields to the output that the API refuses to take back as input. */
export function toInput(item: object): ResponseInputItem {
  const { parsed_arguments: _, ...rest } = item as Record<string, unknown>;
  if (Array.isArray(rest.content)) rest.content = rest.content.map(({ parsed: __, ...part }) => part);
  return rest as unknown as ResponseInputItem;
}

async function attempt<S extends z.ZodType>(options: AskOptions<S>): Promise<z.infer<S>> {
  const { budget, tools = [] } = options;
  const maxToolCalls = options.maxToolCalls ?? 12;
  const byName = new Map(tools.map((t) => [t.name, t]));
  const functionTools = tools.map(toFunctionTool);
  const input: ResponseInputItem[] =
    typeof options.input === "string" ? [{ role: "user", content: options.input }] : [...options.input];
  let calls = 0;

  for (let round = 0; round < maxToolCalls + 3; round++) {
    budget.check();
    const exhausted = calls >= maxToolCalls;
    const response = await startActiveObservation(
      `${options.name}`,
      async (generation) => {
        generation.update({ model: options.model, input, metadata: { round, effort: options.effort } });
        const result = await slot(() =>
          client().responses.parse(
            {
              model: options.model,
              instructions: options.instructions,
              input,
              reasoning: { effort: options.effort },
              text: { format: zodTextFormat(options.schema, "answer") },
              store: false,
              include: ["reasoning.encrypted_content"],
              prompt_cache_key: `traceline-${options.name}`,
              ...(functionTools.length
                ? { tools: functionTools, tool_choice: exhausted ? ("none" as const) : ("auto" as const) }
                : {}),
            },
            {
              timeout: budget.remainingMs(options.timeoutMs ?? 120_000),
              signal: budget.signal,
            },
          ),
        );
        const cost = budget.add(options.model, result.usage);
        generation.update({
          output: result.output,
          usageDetails: {
            input: result.usage?.input_tokens ?? 0,
            output: result.usage?.output_tokens ?? 0,
          },
          costDetails: { total: cost },
        });
        return result;
      },
      { asType: "generation" },
    );

    const requested = response.output.filter((item) => item.type === "function_call");
    if (requested.length === 0) {
      if (response.output_parsed) return response.output_parsed as z.infer<S>;
      throw new ModelUnavailableError(
        `${options.name}: no usable answer (${response.incomplete_details?.reason ?? "refused or empty"})`,
      );
    }
    input.push(...response.output.map(toInput));
    calls += requested.length;
    const results = await Promise.all(
      requested.map(async (call) => ({
        type: "function_call_output" as const,
        call_id: call.call_id,
        output: await runTool(byName.get(call.name), call.name, call.arguments),
      })),
    );
    input.push(...results);
  }
  throw new ModelUnavailableError(`${options.name}: did not finish within its tool budget`);
}

async function runTool(definition: Tool | undefined, name: string, rawArgs: string): Promise<string> {
  if (!definition) return `Error: there is no tool called ${name}.`;
  return startActiveObservation(
    name,
    async (span) => {
      try {
        const args = definition.parameters.parse(JSON.parse(rawArgs));
        span.update({ input: args });
        const output = JSON.stringify(await definition.run(args as never)) ?? "null";
        span.update({ output: output.slice(0, 4_000) });
        return output.slice(0, 24_000);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        span.update({ level: "WARNING", statusMessage: error instanceof Error ? error.name : "Error" });
        return `Error: ${message.slice(0, 400)}. Try a different query, or answer with what you have.`;
      }
    },
    { asType: "tool" },
  );
}
