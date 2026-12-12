import { createTwoFilesPatch } from "diff";
import { changes, type WorldChange } from "./changes.ts";
import { repos } from "./repos.ts";

export * from "./knowledge.ts";
export { changes, repos, type WorldChange };

export interface BuiltChange extends WorldChange {
  diff: string;
  files: { path: string; oldPath: string | null; status: string; added: number; removed: number }[];
  /** Full content of every touched file after the change. */
  after: Record<string, string>;
}

/** Apply every change in order and work out its diff. Throws if an edit no longer fits. */
export function buildChanges(): BuiltChange[] {
  const state = new Map(Object.entries(repos).map(([name, repo]) => [name, { ...repo.files }]));
  return changes.map((change) => {
    const files = state.get(change.repo);
    if (!files) throw new Error(`${change.id}: unknown repository ${change.repo}`);
    const before: Record<string, string | null> = {};
    for (const edit of change.edits) {
      const now = files[edit.path] ?? null;
      before[edit.path] ??= now;
      if (edit.find === null) {
        if (now !== null) throw new Error(`${change.id}: ${edit.path} already exists`);
        files[edit.path] = edit.replace;
      } else {
        if (now?.split(edit.find).length !== 2)
          throw new Error(`${change.id}: text to replace not found once in ${edit.path}`);
        files[edit.path] = now.replace(edit.find, () => edit.replace);
      }
    }
    const after = Object.fromEntries(Object.keys(before).map((path) => [path, files[path] ?? ""]));
    const patches = Object.entries(before).map(([path, old]) => {
      const body = createTwoFilesPatch(
        old === null ? "/dev/null" : `a/${path}`,
        `b/${path}`,
        old ?? "",
        after[path] ?? "",
        "",
        "",
        { context: 3 },
      )
        .split("\n")
        .slice(1)
        .join("\n");
      const lines = body.split("\n");
      const count = (sign: string) => lines.filter((l) => l.startsWith(sign) && !l.startsWith(sign.repeat(3))).length;
      return {
        text: `diff --git a/${path} b/${path}\n${body}`,
        file: {
          path,
          oldPath: old === null ? null : path,
          status: old === null ? "added" : "modified",
          added: count("+"),
          removed: count("-"),
        },
      };
    });
    return { ...change, after, diff: patches.map((p) => p.text).join("\n"), files: patches.map((p) => p.file) };
  });
}
