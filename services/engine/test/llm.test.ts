import { describe, expect, it } from "vitest";
import { Budget, BudgetExceededError, toInput } from "../src/llm/client.ts";

describe("toInput", () => {
  it("drops the fields the SDK added, and keeps the rest", () => {
    expect(toInput({ type: "function_call", call_id: "c", arguments: "{}", parsed_arguments: null })).toEqual({
      type: "function_call",
      call_id: "c",
      arguments: "{}",
    });
    expect(toInput({ type: "message", content: [{ type: "output_text", text: "x", parsed: {} }] })).toEqual({
      type: "message",
      content: [{ type: "output_text", text: "x" }],
    });
  });
});

describe("Budget", () => {
  it("stops at the cost cap, counting cached input at its own price", () => {
    const budget = new Budget(0.01, 60_000);
    budget.add("gpt-6.2-sol", {
      input_tokens: 2_000,
      input_tokens_details: { cached_tokens: 1_000 },
      output_tokens: 100,
    } as never);
    expect(budget.spentUsd).toBeCloseTo(0.0031, 6);
    budget.check();
    budget.spentUsd = 0.01;
    expect(() => budget.check()).toThrow(BudgetExceededError);
  });
  it("stops at the deadline", () => expect(() => new Budget(1, -1).check()).toThrow("time limit"));
});
