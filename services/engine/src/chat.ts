import { and, asc, eq, isNull, lt, sql } from "drizzle-orm";
import { z } from "zod";
import { createTask, setTask, type Task } from "./a2a/store.ts";
import { env } from "./config.ts";
import { db, schema } from "./db/client.ts";
import { compactDiff } from "./investigation/agents.ts";
import { livePorts } from "./investigation/live-ports.ts";
import type { Ports } from "./investigation/ports.ts";
import { CHAT, data } from "./investigation/prompts.ts";
import { dossierOf, evidenceOf, type Investigation, spentToday } from "./investigation/runs.ts";
import { isAbort } from "./lib/errors.ts";
import { log } from "./lib/log.ts";
import { ask, Budget, tool } from "./llm/client.ts";
import type { Tenant } from "./tenants.ts";

interface ChatInput {
  tenant: Tenant;
  accountId: string | null;
  contextId: string;
  question: string;
  investigation: Investigation;
}

/** Returns at once; the answer arrives through the task, like an investigation does. */
export async function startChat(input: ChatInput): Promise<Task> {
  const task = await createTask({
    tenantId: input.tenant.id,
    contextId: input.contextId,
    accountId: input.accountId,
    aboutId: input.investigation.id,
    state: "TASK_STATE_WORKING",
    text: `Checking the evidence for ${input.investigation.issueKey}`,
  });
  void answer(input)
    .then((text) => setTask(task.id, "TASK_STATE_COMPLETED", text))
    .catch(async (error) => {
      if (!isAbort(error))
        log.error({ task: task.id, err: error instanceof Error ? error.message : String(error) }, "chat failed");
      await setTask(task.id, "TASK_STATE_FAILED", "I could not answer that just now. Ask again in a moment.").catch(
        () => {},
      );
    });
  return task;
}

export function chatTools(ports: Ports, around: Date) {
  const from = new Date(around.getTime() - 14 * 86_400_000);
  const to = new Date(around.getTime() + 7 * 86_400_000);
  return [
    tool({
      name: "search_changes",
      description: "Search merged code changes around the incident by identifier or keyword.",
      parameters: z.object({ keywords: z.string() }),
      run: async ({ keywords }) =>
        (await ports.changes.search(keywords, from, to)).map((c) => ({
          repo: c.repo,
          pr: c.prId,
          title: c.title,
          author: c.authorName,
          mergedAt: c.mergedAt,
          url: c.url,
          diff: data("diff", compactDiff(c.diff, keywords.split(/\s+/), 3_500)),
        })),
    }),
    tool({
      name: "search_tickets",
      description: "Search tickets created around the incident by a few keywords.",
      parameters: z.object({ keywords: z.string() }),
      run: async ({ keywords }) =>
        data(
          "tickets",
          (await ports.issues.search({ text: keywords, from, to })).slice(0, 10).map((t) => ({
            key: t.key,
            summary: t.summary,
            status: t.status,
            createdAt: t.createdAt,
            url: ports.issues.url(t.key),
          })),
        ),
    }),
    tool({
      name: "search_pages",
      description: "Search Confluence postmortems and runbooks by a few keywords.",
      parameters: z.object({ keywords: z.string() }),
      run: async ({ keywords }) => data("pages", await ports.knowledge.search(keywords, to)),
    }),
    tool({
      name: "read_page",
      description: "Read one Confluence page by id.",
      parameters: z.object({ pageId: z.string() }),
      run: async ({ pageId }) => data("page", (await ports.knowledge.page(pageId)).text.slice(0, 9_000)),
    }),
  ];
}

export async function answer(input: ChatInput): Promise<string> {
  const { tenant, investigation: run, question } = input;
  if ((await spentToday(tenant.id)) >= tenant.config.dailyCostCapUsd)
    return "Traceline has reached this site's AI budget for the last 24 hours. The dossier in the panel is still available.";
  const turns = schema.chatTurn;
  const [dossier, evidence, ports, past] = await Promise.all([
    dossierOf(run.id),
    evidenceOf(run.id),
    livePorts(tenant, input.accountId, run.issueKey.replace(/-\d+$/, ""), run.issueId),
    db().select().from(turns).where(eq(turns.contextId, input.contextId)).orderBy(asc(turns.createdAt)),
  ]);
  const budget = new Budget(0.25, 90_000);
  const result = await ask({
    name: "chat",
    model: env().MODEL_LEAD,
    effort: "low",
    instructions: CHAT,
    schema: z.object({ answer: z.string() }),
    budget,
    maxToolCalls: 6,
    timeoutMs: 80_000,
    tools: chatTools(ports, run.t0 ?? run.createdAt),
    input: [
      { role: "user", content: [data("dossier", dossier), data("evidence", evidence)].join("\n\n") },
      ...past.slice(-10).map((t) => ({ role: t.role, content: t.text })),
      { role: "user", content: question },
    ],
  });
  // Follow-ups count toward the site's daily budget through the investigation they belong to.
  const i = schema.investigation;
  await db()
    .update(i)
    .set({ costUsd: sql`${i.costUsd} + ${budget.spentUsd}` })
    .where(eq(i.id, run.id));
  await db().insert(turns).values({ tenantId: tenant.id, contextId: input.contextId, role: "user", text: question });
  await db()
    .insert(turns)
    .values({ tenantId: tenant.id, contextId: input.contextId, role: "assistant", text: result.answer });
  return result.answer;
}

/** Answers do not survive an engine restart; tell the person instead of leaving them waiting. */
export async function failStuckChats(): Promise<void> {
  const t = schema.a2aTask;
  const stuck = await db()
    .select({ id: t.id })
    .from(t)
    .where(
      and(
        isNull(t.investigationId),
        eq(t.state, "TASK_STATE_WORKING"),
        lt(t.updatedAt, new Date(Date.now() - 4 * 60_000)),
      ),
    );
  for (const { id } of stuck) await setTask(id, "TASK_STATE_FAILED", "This was interrupted. Ask again in a moment.");
}
