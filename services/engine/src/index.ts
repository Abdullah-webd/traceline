import { serve } from "@hono/node-server";
import { sql } from "drizzle-orm";
import { releaseStuckActions } from "./actions/actions.ts";
import { createApp } from "./app.ts";
import { purgeExpiredTokens } from "./auth/tokens.ts";
import { ingestDeployment, ingestPullRequest, ingestPush, reconcile } from "./bitbucket/ingest.ts";
import { failStuckChats } from "./chat.ts";
import { env } from "./config.ts";
import { closeDb, db, runMigrations, schema } from "./db/client.ts";
import { execute, failStuck } from "./investigation/runs.ts";
import { startEvents, stopEvents } from "./lib/events.ts";
import { log } from "./lib/log.ts";
import { startTracing, stopTracing } from "./llm/tracing.ts";
import { enqueue, startQueue, stopQueue } from "./queue.ts";
import { handleAssigned, handleIssue, handleResolved, handleSignal, sweep } from "./spikes.ts";

const RETENTION_DAYS = 90;

async function housekeeping() {
  await purgeExpiredTokens();
  const old = sql`now() - make_interval(days => ${RETENTION_DAYS})`;
  await db().delete(schema.changeEvent).where(sql`${schema.changeEvent.mergedAt} < ${old}`);
  await db().delete(schema.deployment).where(sql`${schema.deployment.at} < ${old}`);
  await db().delete(schema.investigation).where(sql`${schema.investigation.createdAt} < ${old}`);
  await db().delete(schema.a2aTask).where(sql`${schema.a2aTask.createdAt} < ${old}`);
  await db().delete(schema.chatTurn).where(sql`${schema.chatTurn.createdAt} < ${old}`);
  await db().delete(schema.signalTicket).where(sql`${schema.signalTicket.reportedAt} < ${old}`);
  await db().delete(schema.signalCluster).where(sql`${schema.signalCluster.lastAt} < ${old}`);
  for (const { id } of await db().select({ id: schema.workspace.id }).from(schema.workspace))
    await enqueue("reconcile", { workspaceId: id }, { singletonKey: id });
}

env();
startTracing();
await runMigrations();
await startEvents();
await startQueue({
  investigate: ({ investigationId }) => execute(investigationId),
  "ingest-pr": ({ workspaceId, repo, prId }) => ingestPullRequest(workspaceId, repo, prId),
  "ingest-push": ({ workspaceId, repo, branch, from, to }) => ingestPush(workspaceId, repo, branch, from, to),
  "ingest-deployment": ingestDeployment,
  reconcile: ({ workspaceId }) => reconcile(workspaceId),
  signal: ({ tenantId, issueId }) => handleSignal(tenantId, issueId),
  "issue-created": ({ tenantId, issueId }) => handleIssue(tenantId, issueId),
  assigned: ({ tenantId, issueId, at }) => handleAssigned(tenantId, issueId, at),
  postmortem: ({ tenantId, issueId }) => handleResolved(tenantId, issueId),
  sweep: async () => {
    await Promise.all([failStuck(), failStuckChats(), releaseStuckActions()]);
    await sweep();
  },
  housekeeping,
});

const server = serve({ fetch: createApp().fetch, port: env().PORT }, ({ port }) =>
  log.info({ port }, "Traceline engine ready"),
);

let stopping = false;
async function stop(signal: string) {
  if (stopping) return;
  stopping = true;
  log.info({ signal }, "stopping");
  server.close();
  await stopQueue();
  await stopEvents();
  await stopTracing().catch(() => {});
  await closeDb();
  process.exit(0);
}
process.on("SIGTERM", () => void stop("SIGTERM"));
process.on("SIGINT", () => void stop("SIGINT"));
