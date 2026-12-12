import { PgBoss } from "pg-boss";
import { env } from "./config.ts";
import { log } from "./lib/log.ts";

/** Job payloads carry ids only. Tokens and ticket text never go through the queue. */
export interface Jobs {
  investigate: { investigationId: string };
  "ingest-pr": { workspaceId: string; repo: string; prId: number };
  "ingest-push": { workspaceId: string; repo: string; branch: string; from: string | null; to: string };
  "ingest-deployment": {
    workspaceId: string;
    repo: string;
    deploymentId: string;
    environment: string;
    environmentType: string;
  };
  reconcile: { workspaceId: string };
  signal: { tenantId: string; issueId: string };
  "issue-created": { tenantId: string; issueId: string };
  assigned: { tenantId: string; issueId: string; at: number };
  postmortem: { tenantId: string; issueId: string };
  sweep: Record<string, never>;
  housekeeping: Record<string, never>;
}
export type JobName = keyof Jobs;

const OPTIONS: Record<JobName, { retryLimit: number; expireInSeconds: number; concurrency: number }> = {
  investigate: { retryLimit: 1, expireInSeconds: 420, concurrency: 6 },
  "ingest-pr": { retryLimit: 5, expireInSeconds: 120, concurrency: 4 },
  "ingest-push": { retryLimit: 5, expireInSeconds: 180, concurrency: 2 },
  "ingest-deployment": { retryLimit: 5, expireInSeconds: 60, concurrency: 2 },
  reconcile: { retryLimit: 3, expireInSeconds: 900, concurrency: 1 },
  signal: { retryLimit: 3, expireInSeconds: 120, concurrency: 4 },
  "issue-created": { retryLimit: 5, expireInSeconds: 60, concurrency: 4 },
  assigned: { retryLimit: 3, expireInSeconds: 60, concurrency: 2 },
  postmortem: { retryLimit: 2, expireInSeconds: 180, concurrency: 1 },
  sweep: { retryLimit: 0, expireInSeconds: 120, concurrency: 1 },
  housekeeping: { retryLimit: 1, expireInSeconds: 300, concurrency: 1 },
};

let boss: PgBoss | undefined;

export async function startQueue(handlers: { [N in JobName]: (data: Jobs[N]) => Promise<void> }): Promise<void> {
  boss = new PgBoss({ connectionString: env().DATABASE_URL, max: 5 });
  boss.on("error", (error) => log.error({ err: error.message }, "queue error"));
  await boss.start();
  for (const name of Object.keys(OPTIONS) as JobName[]) {
    const { retryLimit, expireInSeconds, concurrency } = OPTIONS[name];
    const settings = { retryLimit, expireInSeconds, retryBackoff: true, retryDelay: 5 };
    if (await boss.getQueue(name)) await boss.updateQueue(name, settings);
    else await boss.createQueue(name, settings);
    const handler = handlers[name] as (data: unknown) => Promise<void>;
    for (let i = 0; i < concurrency; i++)
      await boss.work(name, { batchSize: 1, pollingIntervalSeconds: 1 }, async ([job]) => {
        if (!job) return;
        try {
          await handler(job.data);
        } catch (error) {
          log.error(
            { job: name, id: job.id, err: error instanceof Error ? error.message : String(error) },
            "job failed",
          );
          throw error;
        }
      });
  }
  await boss.schedule("sweep", "* * * * *", {});
  await boss.schedule("housekeeping", "17 * * * *", {});
}

export async function enqueue<N extends JobName>(
  name: N,
  data: Jobs[N],
  options: { startAfter?: number; singletonKey?: string } = {},
): Promise<void> {
  if (!boss) throw new Error("Queue is not running");
  await boss.send(name, data, {
    ...(options.startAfter ? { startAfter: options.startAfter } : {}),
    ...(options.singletonKey ? { singletonKey: options.singletonKey, singletonSeconds: 60 } : {}),
  });
}

export async function stopQueue(): Promise<void> {
  await boss?.stop({ graceful: true, timeout: 20_000 });
  boss = undefined;
}
