import { describe, expect, it } from "vitest";
import { confidenceFor, deployedAt, riskMarkers, scoreChanges } from "../src/investigation/score.ts";
import { change, hoursBefore, T0 } from "./helpers.ts";

const ctx = {
  t0: T0,
  service: "payments-api",
  serviceOf: (r: string) => r,
  signature: ["CARD_TOKEN_EXPIRED", "retryCharge"],
  deployments: [],
  priorTerms: [],
};

describe("scoreChanges", () => {
  it("ranks the change that mentions the failing code above a newer unrelated one", () => {
    const culprit = change({
      title: "Retry charges",
      diff: "+throw new Error('CARD_TOKEN_EXPIRED') // retryCharge",
      mergedAt: hoursBefore(5),
    });
    const newer = change({ title: "Fix typo", mergedAt: hoursBefore(0.2) });
    const ranked = scoreChanges([newer, culprit], ctx);
    expect(ranked[0]?.change.id).toBe(culprit.id);
    expect(ranked[0]?.matchedTerms).toEqual(["CARD_TOKEN_EXPIRED", "retryCharge"]);
  });

  it("matches a camelCase identifier against its parts", () => {
    const [scored] = scoreChanges([change({ diff: "+function chargeRetryPolicy() { retry(charge) }" })], {
      ...ctx,
      signature: ["retryCharge"],
    });
    expect(scored?.features.signatureOverlap).toBeGreaterThan(0);
  });

  it("measures time from the production deployment, not the merge", () => {
    const c = change({ mergedAt: hoursBefore(40) });
    const d = {
      id: "d",
      workspaceId: "ws-1",
      repo: "payments-api",
      environment: "prod",
      environmentType: "Production",
      status: "SUCCESSFUL",
      commit: null,
      url: null,
      at: hoursBefore(1),
    };
    const [scored] = scoreChanges([c], { ...ctx, deployments: [d] });
    expect(scored?.features.timeProximity).toBeGreaterThan(0.9);
    expect(scored?.features.deployed).toBe(1);
    expect(deployedAt(c, [{ ...d, status: "FAILED" }])).toBeNull();
  });
});

describe("riskMarkers", () => {
  it("flags removed error handling and changed limits", () => {
    const c = change({ diff: "-  } catch (e) { fallback() }\n-const TIMEOUT_MS = 3000\n+const TIMEOUT_MS = 300" });
    expect(riskMarkers(c)).toEqual([
      "removes error handling, a guard or a retry",
      "changes a timeout, limit or pool size",
    ]);
  });
});

describe("confidenceFor", () => {
  const strong = {
    score: 0.7,
    runnerUp: 0.4,
    plausibility: "likely" as const,
    verifiedCodeReferences: 1,
    hasDirectEvidence: true,
  };
  it("needs every independent signal for high", () => {
    expect(confidenceFor(strong)).toBe("high");
    expect(confidenceFor({ ...strong, runnerUp: 0.68 })).toBe("medium");
    expect(confidenceFor({ ...strong, verifiedCodeReferences: 0 })).toBe("medium");
    expect(confidenceFor({ ...strong, plausibility: "possible", score: 0.4 })).toBe("low");
    expect(confidenceFor({ ...strong, plausibility: "unlikely" })).toBe("low");
  });
});
