import { type BuiltChange, buildChanges } from "./build.ts";
import type { Scenario } from "./scenarios.ts";

const HOUR = 3_600_000;
let cache: BuiltChange[] | undefined;
/** Building the world replays every edit, so it happens once per process. */
export const built = (): BuiltChange[] => {
  cache ??= buildChanges();
  return cache;
};

/** Small deterministic generator, so a scenario always sees the same world. */
export function random(seed: string) {
  let h = 2166136261;
  for (const ch of seed) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
  return () => {
    h = Math.imul(h ^ (h >>> 15), 2246822507);
    h = Math.imul(h ^ (h >>> 13), 3266489909);
    h ^= h >>> 16;
    return (h >>> 0) / 4294967296;
  };
}

export interface Placed {
  change: BuiltChange;
  /** Its position in the shop's history, used as the pull request number. */
  index: number;
  mergedAt: Date;
}

/**
 * The changes merged before a scenario's first symptom at t0: the culprits, the decoys merged
 * closer to it, and nine others from the 70 hours before, chosen the same way every time.
 */
export function placeChanges(scenario: Scenario, t0: Date): Placed[] {
  const all = built();
  const next = random(scenario.id);
  const decoys = scenario.decoys ?? [];
  const named = new Set([...scenario.culprits, ...decoys]);
  // Where no code is to blame, another fault on the same service would make the answer ambiguous.
  // Everywhere else they stay in: telling two risky changes apart is the job.
  const others = all
    .filter((b) => !named.has(b.id) && (scenario.culprits.length > 0 || b.repo !== scenario.service))
    .map((b) => ({ b, order: next() }))
    .sort((x, y) => x.order - y.order)
    .slice(0, 9)
    .map(({ b }) => ({ b, hours: 1 + next() * 68 }));
  const placed = [
    ...scenario.culprits.map((id, i) => ({ id, hours: scenario.hours + i * 2 })),
    ...decoys.map((id, i) => ({ id, hours: 0.3 + i * 0.5 })),
  ].map(({ id, hours }) => {
    const b = all.find((x) => x.id === id);
    if (!b) throw new Error(`${scenario.id}: unknown change ${id}`);
    return { b, hours };
  });
  return [...placed, ...others].map(({ b, hours }) => ({
    change: b,
    index: all.indexOf(b),
    mergedAt: new Date(t0.getTime() - hours * HOUR),
  }));
}
