import { and, desc, eq, inArray } from "drizzle-orm";
import { db, schema } from "../db/client.ts";
import { dossierMarkdown } from "../investigation/render.ts";
import { byId, dossierOf } from "../investigation/runs.ts";
import { announce } from "../lib/events.ts";

const t = schema.a2aTask;
export type Task = typeof t.$inferSelect;

export const TERMINAL = new Set([
  "TASK_STATE_COMPLETED",
  "TASK_STATE_FAILED",
  "TASK_STATE_CANCELED",
  "TASK_STATE_REJECTED",
]);
/** States after which a stream closes: nothing more happens until the person replies. */
export const SETTLED = new Set([...TERMINAL, "TASK_STATE_INPUT_REQUIRED"]);

export async function createTask(values: {
  tenantId: string;
  contextId: string;
  accountId: string | null;
  investigationId?: string | null;
  aboutId?: string | null;
  state: string;
  text: string;
}): Promise<Task> {
  const [row] = await db().insert(t).values(values).returning();
  return row as Task;
}

/** Scoped to the tenant and the person: conversations are private. */
export async function findTask(tenantId: string, id: string, accountId: string | null): Promise<Task | null> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
  const [row] = await db()
    .select()
    .from(t)
    .where(and(eq(t.id, id), eq(t.tenantId, tenantId)));
  if (!row || (row.accountId && accountId && row.accountId !== accountId)) return null;
  return row;
}

export async function contextTasks(tenantId: string, contextId: string): Promise<Task[]> {
  return db()
    .select()
    .from(t)
    .where(and(eq(t.tenantId, tenantId), eq(t.contextId, contextId)))
    .orderBy(desc(t.createdAt))
    .limit(20);
}

/** Terminal tasks never change again. */
export async function setTask(id: string, state: string, text: string): Promise<void> {
  await db()
    .update(t)
    .set({ state, text, messageId: crypto.randomUUID(), updatedAt: new Date() })
    .where(
      and(eq(t.id, id), inArray(t.state, ["TASK_STATE_SUBMITTED", "TASK_STATE_WORKING", "TASK_STATE_INPUT_REQUIRED"])),
    );
  await announce(id);
}

/** Bring a task up to date with the investigation it follows. */
export async function refresh(task: Task): Promise<Task> {
  if (!task.investigationId || TERMINAL.has(task.state)) return task;
  const run = await byId(task.investigationId);
  let next: [string, string];
  if (!run) next = ["TASK_STATE_FAILED", "This investigation no longer exists. Ask me to start a new one."];
  else if (run.status === "completed") {
    const dossier = await dossierOf(run.id);
    next = dossier
      ? ["TASK_STATE_COMPLETED", dossierMarkdown(dossier)]
      : ["TASK_STATE_FAILED", "The investigation finished without a result. Ask me to start a new one."];
  } else if (run.status === "failed")
    next = ["TASK_STATE_FAILED", run.error ?? "The investigation failed. Ask me to start a new one."];
  else if (run.status === "canceled") next = ["TASK_STATE_CANCELED", "Investigation canceled."];
  else next = ["TASK_STATE_WORKING", run.progress.at(-1)?.text ?? `Starting the investigation of ${run.issueKey}`];
  if (next[0] === task.state && next[1] === task.text) return task;
  await db()
    .update(t)
    .set({ state: next[0], text: next[1], messageId: crypto.randomUUID(), updatedAt: new Date() })
    .where(and(eq(t.id, task.id), eq(t.state, task.state), eq(t.text, task.text)));
  const [row] = await db().select().from(t).where(eq(t.id, task.id));
  return row ?? task;
}

const statusOf = (task: Task) => ({
  state: task.state,
  timestamp: task.updatedAt.toISOString(),
  message: {
    messageId: task.messageId,
    role: "ROLE_AGENT",
    parts: [{ text: task.text }],
    taskId: task.id,
    contextId: task.contextId,
  },
});
export const toWire = (task: Task) => ({ id: task.id, contextId: task.contextId, status: statusOf(task) });
export const toUpdate = (task: Task) => ({ taskId: task.id, contextId: task.contextId, status: statusOf(task) });
