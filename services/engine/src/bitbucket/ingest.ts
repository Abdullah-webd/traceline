import { and, eq } from "drizzle-orm";
import type { BbCommit, BbDiffStat, BbPullRequest, BitbucketClient } from "../atlassian/bitbucket.ts";
import { db, schema } from "../db/client.ts";
import { log } from "../lib/log.ts";
import { bitbucketFor } from "../tenants.ts";

const c = schema.changeEvent;
const MAX_DIFF = 400_000;
export const BACKFILL_DAYS = 30;

type NewChange = typeof c.$inferInsert;

const emailOf = (raw: string) => raw.match(/<([^>]+)>/)?.[1] ?? null;
const nameOf = (raw: string) => raw.replace(/<[^>]*>/, "").trim() || null;
const isBot = (user?: { type?: string }) => user?.type !== undefined && user.type !== "user";

const toFiles = (stats: BbDiffStat[]) =>
  stats.map((s) => ({
    path: s.new?.path ?? s.old?.path ?? "",
    oldPath: s.old?.path ?? null,
    status: s.status,
    added: s.lines_added,
    removed: s.lines_removed,
  }));

/** The commit the main branch was on before the merge, for every merge strategy. */
export function baseOf(merge: BbCommit, prCommits: BbCommit[]): string | null {
  // Fast-forward: the PR's own commits became the branch, so the base is below the oldest one.
  const own = new Map(prCommits.map((x) => [x.hash, x]));
  let base = merge.parents[0]?.hash ?? null;
  if (!own.has(merge.hash)) return base;
  while (base) {
    const older: BbCommit | undefined = own.get(base);
    if (!older) break;
    base = older.parents[0]?.hash ?? null;
  }
  return base;
}

async function save(values: NewChange): Promise<void> {
  const { workspaceId: _, repo: __, commit: ___, ...rest } = values;
  await db()
    .insert(c)
    .values(values)
    .onConflictDoUpdate({ target: [c.workspaceId, c.repo, c.commit], set: rest });
}

async function contents(bb: BitbucketClient, repo: string, commit: string, base: string | null) {
  const spec = base ? `${commit}..${base}` : commit;
  const [diff, stats] = await Promise.all([bb.diff(repo, spec), bb.diffstat(repo, spec)]);
  return {
    diff: diff.slice(0, MAX_DIFF).replaceAll("\0", ""),
    diffTruncated: diff.length > MAX_DIFF,
    files: toFiles(stats),
  };
}

const has = async (workspaceId: string, repo: string, commit: string, kind?: "pr") =>
  (
    await db()
      .select({ id: c.id })
      .from(c)
      .where(and(eq(c.workspaceId, workspaceId), eq(c.repo, repo), eq(c.commit, commit), kind && eq(c.kind, kind)))
  ).length > 0;

export async function ingestPullRequest(
  workspaceId: string,
  repo: string,
  prId: number,
  client?: BitbucketClient,
): Promise<void> {
  const bb = client ?? (await bitbucketFor(workspaceId));
  const pr: BbPullRequest = await bb.pullRequest(repo, prId);
  const main = (await bb.repo(repo)).mainbranch?.name;
  if (pr.state !== "MERGED" || !pr.merge_commit || pr.destination.branch.name !== main) return;
  const [merge, commits] = await Promise.all([bb.commit(repo, pr.merge_commit.hash), bb.prCommits(repo, prId)]);
  if (await has(workspaceId, repo, merge.hash, "pr")) return;
  const base = baseOf(merge, commits);
  // A bot-opened PR still has a human behind the code.
  const coder = commits.at(-1)?.author;
  const author = isBot(pr.author) || !pr.author?.account_id ? coder?.user : pr.author;
  await save({
    workspaceId,
    repo,
    kind: "pr",
    prId,
    commit: merge.hash,
    parentCommit: base,
    branch: main,
    title: pr.title,
    description: pr.description ?? "",
    authorName: author?.display_name ?? (coder ? nameOf(coder.raw) : (pr.author?.display_name ?? null)),
    authorEmail: coder ? emailOf(coder.raw) : null,
    authorAccountId: author?.account_id ?? null,
    reviewers: (pr.participants ?? []).filter((p) => p.approved).flatMap((p) => p.user.display_name ?? []),
    url: pr.links?.html?.href ?? null,
    mergedAt: new Date(merge.date),
    ...(await contents(bb, repo, merge.hash, base)),
  });
  log.info({ repo, prId }, "indexed pull request");
}

/** Commits pushed straight to the main branch, without a pull request. */
export async function ingestPush(
  workspaceId: string,
  repo: string,
  branch: string,
  from: string | null,
  to: string,
  options: { client?: BitbucketClient; since?: Date; max?: number } = {},
): Promise<void> {
  const bb = options.client ?? (await bitbucketFor(workspaceId));
  if ((await bb.repo(repo)).mainbranch?.name !== branch) return;
  const commits = new Map((await bb.commitsBetween(repo, to, from, options.max ?? 50)).map((x) => [x.hash, x]));
  // First parents only: the branch's own history, without commits that came in through merges.
  const line: BbCommit[] = [];
  for (let at = commits.get(to); at; at = at.parents[0] ? commits.get(at.parents[0].hash) : undefined) {
    if (options.since && new Date(at.date) < options.since) break;
    line.push(at);
  }
  if (line.length === 0) return;
  const oldest = new Date(Math.min(...line.map((x) => new Date(x.date).getTime())) - 86_400_000);
  const merged = await bb.mergedPullRequests(repo, oldest, 100);
  const viaPr = new Set(merged.flatMap((pr) => pr.merge_commit?.hash ?? []));
  // Fast-forwarded pull requests leave their own commits on the branch; those belong to the PR entry.
  for (const pr of merged.filter((m) => m.merge_commit && line.some((x) => x.hash === m.merge_commit?.hash)))
    for (const x of await bb.prCommits(repo, pr.id)) viaPr.add(x.hash);
  const full = [...viaPr];
  for (const commit of line) {
    if (full.some((h) => commit.hash.startsWith(h)) || (await has(workspaceId, repo, commit.hash))) continue;
    const base = commit.parents[0]?.hash;
    if (!base) continue; // The first commit of a repository creates it; nothing ran before to break.
    const [title = "", ...body] = commit.message.split("\n");
    await save({
      workspaceId,
      repo,
      kind: "commit",
      prId: null,
      commit: commit.hash,
      parentCommit: base,
      branch,
      title: title || commit.hash.slice(0, 10),
      description: body.join("\n").trim(),
      authorName: commit.author.user?.display_name ?? nameOf(commit.author.raw),
      authorEmail: emailOf(commit.author.raw),
      authorAccountId: commit.author.user?.account_id ?? null,
      reviewers: [],
      url: commit.links?.html?.href ?? null,
      mergedAt: new Date(commit.date),
      ...(await contents(bb, repo, commit.hash, base)),
    });
    log.info({ repo, commit: commit.hash.slice(0, 10) }, "indexed commit");
  }
}

export async function ingestDeployment(input: {
  workspaceId: string;
  repo: string;
  deploymentId: string;
  environment: string;
  environmentType: string;
}): Promise<void> {
  const bb = await bitbucketFor(input.workspaceId);
  // Deployment events name the repository by id only.
  const repo = (await bb.repo(input.repo)).slug;
  const d = await bb.deployment(repo, input.deploymentId);
  const row = {
    workspaceId: input.workspaceId,
    repo,
    environment: input.environment,
    environmentType: input.environmentType,
    status: d.state?.status?.name ?? d.state?.name ?? "COMPLETED",
    commit: d.release?.commit?.hash ?? d.deployable?.commit?.hash ?? null,
    url: d.state?.url ?? d.release?.url ?? null,
    at: d.state?.completed_on ? new Date(d.state.completed_on) : new Date(),
  };
  await db()
    .insert(schema.deployment)
    .values({ id: input.deploymentId, ...row })
    .onConflictDoUpdate({ target: schema.deployment.id, set: row });
}

/** First run loads the last 30 days; later runs pick up anything an event missed. */
export async function reconcile(workspaceId: string): Promise<void> {
  const w = schema.workspace;
  const [workspace] = await db().select().from(w).where(eq(w.id, workspaceId));
  if (!workspace) return;
  const days = workspace.backfilledAt ? 2 : BACKFILL_DAYS;
  const since = new Date(Date.now() - days * 86_400_000);
  const bb = await bitbucketFor(workspaceId);
  let failures = 0;
  for (const repo of await bb.repos()) {
    const branch = repo.mainbranch?.name;
    if (!branch) continue;
    try {
      for (const pr of await bb.mergedPullRequests(repo.slug, since))
        await ingestPullRequest(workspaceId, repo.slug, pr.id, bb);
      const head = await bb.branchHead(repo.slug, branch);
      if (head) await ingestPush(workspaceId, repo.slug, branch, null, head, { client: bb, since, max: 100 });
    } catch (error) {
      failures++;
      log.warn(
        { repo: repo.slug, err: error instanceof Error ? error.message : String(error) },
        "could not index a repository",
      );
    }
  }
  if (failures === 0) await db().update(w).set({ backfilledAt: new Date() }).where(eq(w.id, workspaceId));
}
