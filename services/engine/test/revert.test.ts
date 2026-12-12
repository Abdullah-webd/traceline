import { describe, expect, it } from "vitest";
import { planRevert } from "../src/actions/revert.ts";
import type { BbCommit } from "../src/atlassian/bitbucket.ts";
import { baseOf } from "../src/bitbucket/ingest.ts";
import { change } from "./helpers.ts";

const c = change({ commit: "merge", parentCommit: "base", prId: 7, title: "Retry" });
/** tree[commit][path] */
const repo = (tree: Record<string, Record<string, string>>, paths: [string | null, string | null][]) => ({
  branchHead: async () => ("head" in tree ? "head" : null),
  diffstat: async () =>
    paths.map(([o, n]) => ({
      status: "",
      lines_added: 0,
      lines_removed: 0,
      old: o ? { path: o } : null,
      new: n ? { path: n } : null,
    })),
  file: async (_r: string, commit: string, path: string) => {
    const body = tree[commit]?.[path];
    return body === undefined ? null : Buffer.from(body);
  },
});

describe("planRevert", () => {
  it("restores edits, deletes added files and brings back removed ones", async () => {
    const plan = await planRevert(
      repo(
        {
          base: { "a.ts": "old", "gone.ts": "x" },
          merge: { "a.ts": "new", "added.ts": "y" },
          head: { "a.ts": "new", "added.ts": "y", "other.ts": "z" },
        },
        [
          ["a.ts", "a.ts"],
          [null, "added.ts"],
          ["gone.ts", null],
        ],
      ),
      c,
    );
    expect(plan.blockers).toEqual([]);
    expect([...plan.files].map(([k, v]) => [k, v?.toString() ?? null])).toEqual([
      ["a.ts", "old"],
      ["added.ts", null],
      ["gone.ts", "x"],
    ]);
  });
  it("refuses when someone changed a file since, so their work is not lost", async () => {
    const plan = await planRevert(repo({ base: { a: "1" }, merge: { a: "2" }, head: { a: "3" } }, [["a", "a"]]), c);
    expect(plan.blockers.join()).toContain("changed again");
  });
  it("refuses when it was already undone", async () => {
    const plan = await planRevert(repo({ base: { a: "1" }, merge: { a: "2" }, head: { a: "1" } }, [["a", "a"]]), c);
    expect(plan.blockers.join()).toContain("already been undone");
  });
  it("refuses when the branch is gone", async () =>
    expect((await planRevert(repo({}, []), c)).blockers).toHaveLength(1));
});

describe("baseOf", () => {
  const k = (hash: string, ...parents: string[]): BbCommit => ({
    hash,
    date: "",
    message: "",
    author: { raw: "" },
    parents: parents.map((p) => ({ hash: p })),
  });
  it("uses the first parent of a merge commit and of a squash", () => {
    expect(baseOf(k("m", "main1", "f2"), [k("f2", "f1"), k("f1", "main0")])).toBe("main1");
    expect(baseOf(k("sq", "main1"), [k("f1", "main0")])).toBe("main1");
  });
  it("goes below every commit of a fast-forward", () =>
    expect(baseOf(k("f2", "f1"), [k("f2", "f1"), k("f1", "main0")])).toBe("main0"));
});
