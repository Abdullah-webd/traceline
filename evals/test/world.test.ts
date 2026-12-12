import { describe, expect, it } from "vitest";
import { fixture } from "../src/fixture.ts";
import { scenarios } from "../src/scenarios.ts";
import { buildChanges } from "../world/index.ts";

describe("the eval world", () => {
  it("applies every change cleanly", () => {
    const built = buildChanges();
    expect(new Set(built.map((b) => b.id)).size).toBe(built.length);
    for (const b of built)
      expect(
        b.files.reduce((n, f) => n + f.added + f.removed, 0),
        b.id,
      ).toBeGreaterThan(0);
  });
  it("gives every scenario its culprit, merged before the incident", () => {
    expect(new Set(scenarios.map((s) => s.id)).size).toBe(scenarios.length);
    for (const s of scenarios) {
      const { changes, issue } = fixture(s);
      for (const id of s.culprits)
        expect(changes.find((c) => c.id === id)?.mergedAt.getTime(), s.id).toBeLessThan(
          new Date(issue.createdAt).getTime(),
        );
      expect(new Set(changes.map((c) => c.id)).size).toBe(changes.length);
    }
  });
});
