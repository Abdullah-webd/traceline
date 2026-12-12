import { eq } from "drizzle-orm";
import { Hono } from "hono";
import { streamSSE } from "hono/streaming";
import { z } from "zod";
import { ApiError } from "../atlassian/http.ts";
import type { ForgeContext } from "../auth/fit.ts";
import { saveToken } from "../auth/tokens.ts";
import { startChat } from "../chat.ts";
import { db, schema } from "../db/client.ts";
import { cancel, latest, start } from "../investigation/runs.ts";
import { UserError } from "../lib/errors.ts";
import { watch } from "../lib/events.ts";
import { log } from "../lib/log.ts";
import type { AppEnv } from "../routes/auth.ts";
import { accountOf, type ForgeTokens, jiraAs, type Tenant } from "../tenants.ts";
import {
  contextTasks,
  createTask,
  findTask,
  refresh,
  SETTLED,
  setTask,
  type Task,
  TERMINAL,
  toUpdate,
  toWire,
} from "./store.ts";

class RpcError extends Error {
  readonly code: number;
  readonly reason: string | null;
  constructor(code: number, message: string, reason: string | null = null) {
    super(message);
    this.code = code;
    this.reason = reason;
  }
}
const notFound = () => new RpcError(-32001, "Task not found", "TASK_NOT_FOUND");

const Rpc = z.object({
  jsonrpc: z.literal("2.0"),
  id: z.union([z.string(), z.number()]).nullish(),
  method: z.string(),
  params: z.record(z.string(), z.unknown()).default({}),
});
const Message = z.object({
  message: z.object({
    contextId: z.string().nullish(),
    taskId: z.string().nullish(),
    parts: z.array(z.object({ text: z.string().optional(), data: z.unknown().optional() })),
  }),
});
/** The structured part Jira adds to its first message. */
const JiraInvocation = z.object({
  agentAccountId: z.string().optional(),
  invocationType: z.string().optional(),
  comment: z.object({ body: z.string().default("") }).nullish(),
  issue: z.object({ id: z.union([z.string(), z.number()]).transform(String), key: z.string().optional() }).optional(),
});

export interface Caller {
  ctx: ForgeContext;
  tenant: Tenant;
  accountId: string | null;
}

const KEY = /\b[A-Z][A-Z0-9_]{1,9}-\d{1,9}\b/;
const WANTS_RUN = /\b(investigat|re-?run|look into|root.?cause|start over|try again|retry|analy[sz]e)/i;

/** Turn one message into a task: a new investigation, a follow-up answer, or a question back. */
export async function handleMessage(caller: Caller, params: unknown): Promise<Task> {
  const parsed = Message.safeParse(params);
  if (!parsed.success) throw new RpcError(-32602, "Invalid message");
  const { message } = parsed.data;
  const { tenant, accountId } = caller;
  const said = message.parts
    .map((p) => p.text ?? "")
    .join("\n")
    .trim()
    .slice(0, 8_000);
  const invocation = message.parts
    .map((p) => (p.data ? JiraInvocation.safeParse(p.data) : null))
    .find((r) => r?.success)?.data;

  const agentId = invocation?.agentAccountId;
  if (agentId && agentId !== "UNKNOWN" && agentId !== tenant.agentAccountId)
    await db().update(schema.tenant).set({ agentAccountId: agentId }).where(eq(schema.tenant.id, tenant.id));

  const contextId =
    message.contextId && /^[0-9a-f-]{36}$/i.test(message.contextId) ? message.contextId : crypto.randomUUID();
  const history = message.contextId ? await contextTasks(tenant.id, contextId) : [];
  if (history.some((h) => h.accountId && accountId && h.accountId !== accountId)) throw notFound();
  const current = history[0] ? await refresh(history[0]) : null;
  if (current && !SETTLED.has(current.state)) return current;

  // Read the ticket as the person asking, so nobody learns about a ticket they cannot open.
  const named = invocation?.issue?.id ?? said.match(KEY)?.[0];
  const previous = history.map((h) => h.investigationId ?? h.aboutId).find(Boolean);
  const base = { tenantId: tenant.id, contextId, accountId };
  let issue: { id: string; key: string } | null = null;
  if (named) {
    try {
      issue = await (await jiraAs(tenant, accountId)).issue(named);
    } catch (error) {
      if (error instanceof ApiError && [401, 403, 404].includes(error.status))
        return createTask({
          ...base,
          state: "TASK_STATE_INPUT_REQUIRED",
          text: `I could not open ${invocation?.issue?.key ?? named}. It may not exist, or you may not have access to it. Which ticket should I look at?`,
        });
      throw error;
    }
  } else if (previous) {
    const [run] = await db().select().from(schema.investigation).where(eq(schema.investigation.id, previous));
    if (run) issue = { id: run.issueId, key: run.issueKey };
  }
  if (current?.state === "TASK_STATE_INPUT_REQUIRED") await setTask(current.id, "TASK_STATE_COMPLETED", current.text);
  if (!issue)
    return createTask({
      ...base,
      state: "TASK_STATE_INPUT_REQUIRED",
      text: "Which ticket should I investigate? Give me its key, for example OPS-123.",
    });

  const done = await latest(tenant.id, issue.id, true);
  // An assignment or a direct request runs; anything else about an investigated ticket is a question.
  const question = invocation?.issue ? (invocation.comment?.body.trim().slice(0, 8_000) ?? "") : said;
  if (done && question && !WANTS_RUN.test(question))
    return startChat({ tenant, accountId, contextId, question, investigation: done });
  try {
    const { investigation, joined } = await start({
      tenant,
      issue,
      trigger: invocation?.issue ? "assigned" : "chat",
      accountId,
    });
    return createTask({
      ...base,
      investigationId: investigation.id,
      state: "TASK_STATE_WORKING",
      text: joined
        ? `Joining the investigation of ${issue.key} already in progress`
        : `Starting the investigation of ${issue.key}`,
    });
  } catch (error) {
    if (error instanceof UserError) return createTask({ ...base, state: "TASK_STATE_FAILED", text: error.message });
    throw error;
  }
}

export const a2a = new Hono<AppEnv>();

a2a.post("/", async (c) => {
  const body = Rpc.safeParse(await c.req.json().catch(() => null));
  if (!body.success) return c.json({ jsonrpc: "2.0", id: null, error: { code: -32600, message: "Invalid request" } });
  const { id = null, method, params } = body.data;
  const reply = (result: unknown) => ({ jsonrpc: "2.0", id, result });
  const failure = (error: unknown) => {
    const known = error instanceof RpcError;
    if (!known) log.error({ method, err: error instanceof Error ? error.stack : String(error) }, "A2A request failed");
    return {
      jsonrpc: "2.0",
      id,
      error: {
        code: known ? error.code : -32603,
        message: known ? error.message : "Traceline could not handle this request",
        ...(known && error.reason
          ? {
              data: [
                {
                  "@type": "type.googleapis.com/google.rpc.ErrorInfo",
                  reason: error.reason,
                  domain: "a2a-protocol.org",
                  metadata: {},
                },
              ],
            }
          : {}),
      },
    };
  };

  const tenant = c.get("tenant");
  const ctx = c.get("forge");
  const tokens: ForgeTokens = c.get("tokens");
  let caller: Caller;
  try {
    const accountId = await accountOf(ctx, tokens.user);
    if (accountId) await saveToken(ctx.installationId, accountId, tokens.user);
    caller = { ctx, tenant, accountId };
  } catch (error) {
    return c.json(failure(error));
  }

  const stream = (task: Task) =>
    streamSSE(c, async (sse) => {
      const gone = new AbortController();
      sse.onAbort(() => gone.abort());
      const changes = watch([task.id, ...(task.investigationId ? [task.investigationId] : [])], gone.signal);
      try {
        let shown = task;
        await sse.writeSSE({ data: JSON.stringify(reply({ task: toWire(task) })) });
        while (!SETTLED.has(shown.state)) {
          const row = await findTask(tenant.id, shown.id, caller.accountId);
          if (!row || gone.signal.aborted) return;
          const fresh = await refresh(row);
          if (fresh.state !== shown.state || fresh.text !== shown.text) {
            await sse.writeSSE({ data: JSON.stringify(reply({ statusUpdate: toUpdate(fresh) })) });
            shown = fresh;
          } else {
            await changes.next(10_000);
            await sse.write(": keep-alive\n\n");
          }
        }
      } finally {
        changes.close();
      }
    });

  const load = async () => {
    const task = await findTask(tenant.id, String(params.id ?? ""), caller.accountId);
    if (!task) throw notFound();
    return refresh(task);
  };

  try {
    switch (method) {
      case "SendMessage":
        return c.json(reply({ task: toWire(await handleMessage(caller, params)) }));
      case "SendStreamingMessage":
        return stream(await handleMessage(caller, params));
      case "GetTask":
        return c.json(reply(toWire(await load())));
      case "SubscribeToTask": {
        const task = await load();
        if (TERMINAL.has(task.state))
          throw new RpcError(-32004, "The task has already finished", "UNSUPPORTED_OPERATION");
        return stream(task);
      }
      case "CancelTask": {
        const task = await load();
        if (TERMINAL.has(task.state))
          throw new RpcError(-32002, "The task has already finished", "TASK_NOT_CANCELABLE");
        if (task.investigationId) await cancel(task.investigationId);
        await setTask(task.id, "TASK_STATE_CANCELED", "Investigation canceled.");
        return c.json(reply(toWire((await findTask(tenant.id, task.id, caller.accountId)) ?? task)));
      }
      default:
        throw new RpcError(-32601, `Method ${method} is not supported`);
    }
  } catch (error) {
    return c.json(failure(error));
  }
});
