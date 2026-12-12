import type { BbDiffStat, BitbucketClient } from "../atlassian/bitbucket.ts";
import type { Change } from "../investigation/ports.ts";

const MAX_FILES = 100;
const MAX_BYTES = 5_000_000;

export interface RevertPlan {
  head: string;
  baseBranch: string;
  branch: string;
  title: string;
  /** path -> content to write, null to delete */
  files: Map<string, Buffer | null>;
  /** Why this cannot be reverted automatically. Empty when it is safe. */
  blockers: string[];
}

type Reader = Pick<BitbucketClient, "branchHead" | "diffstat" | "file">;

const same = (a: Buffer | null, b: Buffer | null) => (a === null || b === null ? a === b : a.equals(b));

/**
 * A revert is safe only if every file the change touched is still exactly as the change left it.
 * If anyone edited one since, restoring the old version would silently undo their work too.
 */
export async function planRevert(bb: Reader, change: Change): Promise<RevertPlan> {
  const name = change.prId ? `pr-${change.prId}` : change.commit.slice(0, 10);
  const plan: RevertPlan = {
    head: "",
    baseBranch: change.branch,
    branch: `traceline/revert-${name}`,
    title: change.prId
      ? `Revert PR #${change.prId}: ${change.title}`
      : `Revert ${change.commit.slice(0, 10)}: ${change.title}`,
    files: new Map(),
    blockers: [],
  };
  const head = await bb.branchHead(change.repo, change.branch);
  if (!head) return { ...plan, blockers: [`The branch ${change.branch} no longer exists.`] };
  plan.head = head;
  const parent = change.parentCommit;
  if (!parent) return { ...plan, blockers: ["The version before this change is unknown."] };
  const stats = await bb.diffstat(change.repo, `${change.commit}..${parent}`);
  if (stats.length === 0) return { ...plan, blockers: ["This change did not modify any files."] };
  if (stats.length > MAX_FILES)
    return { ...plan, blockers: [`The change touches ${stats.length} files, too many to revert safely from here.`] };

  for (const path of touched(stats)) {
    const [before, after, now] = await Promise.all([
      bb.file(change.repo, parent, path),
      bb.file(change.repo, change.commit, path),
      bb.file(change.repo, head, path),
    ]);
    if ((before?.length ?? 0) > MAX_BYTES) plan.blockers.push(`${path} is too large to restore from here.`);
    else if (same(now, before))
      continue; // Already back to the old version.
    else if (!same(now, after)) plan.blockers.push(`${path} was changed again after this was merged.`);
    else plan.files.set(path, before);
  }
  if (plan.blockers.length === 0 && plan.files.size === 0)
    plan.blockers.push("This change has already been undone on the main branch.");
  return plan;
}

const touched = (stats: BbDiffStat[]) => [
  ...new Set(stats.flatMap((s) => [s.old?.path, s.new?.path]).filter((p): p is string => Boolean(p))),
];
