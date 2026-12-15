import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app.ts";
import { closeDb, db, schema } from "../src/db/client.ts";
import * as runs from "../src/investigation/runs.ts";
import { startEvents, stopEvents } from "../src/lib/events.ts";
import { change, freshDb, hoursBefore, invocation, issue, T0, useLocalKeys } from "./helpers.ts";

const queued = vi.hoisted(() => [] as { name: string; data: Record<string, unknown> }[]);
vi.mock("../src/queue.ts", () => ({
  enqueue: async (name: string, data: Record<string, unknown>) => void queued.push({ name, data }),
}));

const gate = vi.hoisted(() => ({ release: () => {}, wait: Promise.resolve() as Promise<void>, fail: false }));
vi.mock("../src/investigation/investigate.ts", () => ({
  investigate: async (input: {
    issue: { key: string };
    onProgress: (s: string, t: string) => Promise<void>;
    budget: { signal: AbortSignal };
  }) => {
    await input.onProgress("investigating", "Checking 4 changes");
    await Promise.race([
      gate.wait,
      new Promise((_, no) =>
        input.budget.signal.addEventListener("abort", () => no(new DOMException("x", "AbortError"))),
      ),
    ]);
    if (gate.fail) throw new Error("boom: internal detail");
    return {
      brief: {},
      t0: T0,
      evidence: [],
      dossier: {
        version: 1,
        issueKey: input.issue.key,
        service: "payments-api",
        summary: "PR 7 broke it",
        impact: "2 tickets",
        t0: T0.toISOString(),
        hypotheses: [
          {
            rank: 1,
            title: "Retry",
            mechanism: "m",
            confidence: "high",
            reasons: [],
            counterEvidence: [],
            codeReferences: [],
            suspect: {
              changeId: "c1",
              repo: "payments-api",
              prId: 7,
              title: "Retry",
              authorName: "Sam",
              authorAccountId: "sam",
              mergedAt: T0.toISOString(),
              url: "https://bb/7",
              score: 0.7,
              features: {},
            },
          },
        ],
        knownFix: null,
        affectedCustomers: { count: 2, issueKeys: ["SUP-1", "SUP-2"] },
        timeline: [],
        sources: [],
        notes: [],
        aiAvailable: true,
        generatedAt: T0.toISOString(),
      },
    };
  },
}));

/** A tiny Jira: two people, one of whom cannot see OPS-2. */
const jira = { comments: [] as string[], links: [] as string[], created: 0 };
vi.stubGlobal("fetch", async (input: URL | string, init: RequestInit = {}) => {
  const url = new URL(input);
  const who = String(new Headers(init.headers).get("authorization")).replace("Bearer ", "");
  const ok = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
  const raw = (id: string, key: string) => ({
    id,
    key,
    fields: {
      summary: issue().summary,
      created: T0.toISOString(),
      project: { key: "OPS" },
      issuelinks: jira.links.map((k) => ({ type: { name: "Relates" }, outwardIssue: { key: k } })),
    },
  });
  const path = url.pathname.replace(/^\/ex\/jira\/[^/]+/, "");
  if (path === "/rest/api/3/myself") return ok({ accountId: who.replace("user-", "") });
  if (/\/issue\/(OPS-1|10001)$/.test(path)) return ok(raw("10001", "OPS-1"));
  if (/\/issue\/OPS-2$/.test(path)) return who === "user-alice" ? ok(raw("10002", "OPS-2")) : ok({}, 404);
  if (path.endsWith("/comment"))
    return init.method === "POST"
      ? ok({ id: String(jira.comments.push(String(init.body))) }, 201)
      : ok({ comments: [] });
  if (path.endsWith("/issueLinkType")) return ok({ issueLinkTypes: [{ name: "Relates" }] });
  if (path.endsWith("/issueLink")) {
    jira.links.push(JSON.parse(String(init.body)).outwardIssue.key);
    return ok({}, 201);
  }
  if (path.endsWith("/mypermissions"))
    return ok({ permissions: { ADMINISTER: { havePermission: who === "user-alice" } } });
  if (path.includes("/properties/")) return ok({});
  if (url.pathname.endsWith("/wiki/api/v2/spaces"))
    return ok({
      results: [
        { id: "1", key: "~alice", name: "Alice's space" },
        { id: "2", key: "ENG", name: "Engineering" },
      ],
    });
  return ok({ message: `unexpected ${path}` }, 404);
});

// biome-ignore lint/suspicious/noExplicitAny: responses are asserted field by field.
const json = async (res: Promise<Response>): Promise<any> => (await res).json();
const app = createApp();
const call = async (
  path: string,
  body: unknown,
  over: {
    user?: string;
    issue?: { id: string; key: string };
    noAuth?: boolean;
    app?: "jira" | "bitbucket";
    ui?: boolean;
    product?: "confluence";
  } = {},
) => {
  const user = over.user ?? "alice";
  return app.request(path, {
    method: "POST",
    headers: {
      ...(over.noAuth
        ? {}
        : {
            authorization: `Bearer ${await invocation(over.app ?? "jira", over.ui ? { principal: user, ...(over.issue ? { issue: over.issue } : {}) } : over.product ? { product: over.product } : {})}`,
          }),
      "x-forge-oauth-system": "system-token",
      "x-forge-oauth-user": `user-${user}`,
    },
    body: JSON.stringify(body),
  });
};
const rpc = async (method: string, params: unknown, user = "alice") =>
  json(call("/jira/a2a", { jsonrpc: "2.0", id: 1, method, params }, { user }));
const assign = (key = "OPS-1") => ({
  message: {
    messageId: "m",
    role: "ROLE_USER",
    parts: [
      { text: "Investigate" },
      {
        data: {
          userAccountId: "alice",
          agentAccountId: "agent",
          invocationType: "assign",
          issue: { id: "10001", fields: { key } },
        },
      },
    ],
  },
});
const say = (text: string, contextId?: string) => ({
  message: { messageId: "m", role: "ROLE_USER", parts: [{ text }], ...(contextId ? { contextId } : {}) },
});
async function sse(res: Response) {
  const text = await res.text();
  return text
    .split("\n")
    .filter((l) => l.startsWith("data: "))
    .map((l) => JSON.parse(l.slice(6)).result);
}
const runQueued = () =>
  Promise.all(
    queued
      .splice(0)
      .filter((q) => q.name === "investigate")
      .map((q) => runs.execute(String(q.data.investigationId))),
  );

beforeAll(async () => {
  await useLocalKeys();
  await freshDb();
  await startEvents();
});
afterAll(async () => {
  await stopEvents();
  await closeDb();
});
beforeEach(async () => {
  await db().delete(schema.tenant);
  queued.length = 0;
  Object.assign(jira, { comments: [], links: [] });
  Object.assign(gate, { wait: Promise.resolve(), fail: false });
});

describe("access", () => {
  it("rejects calls Forge did not sign", async () => {
    expect((await call("/jira/a2a", {}, { noAuth: true })).status).toBe(401);
    expect((await call("/jira/a2a", {}, { app: "bitbucket" })).status).toBe(401);
  });
  it("reports health", async () => expect((await app.request("/health")).status).toBe(200));
});

describe("A2A", () => {
  it("streams an assignment from task to completed dossier and writes an internal comment", async () => {
    const res = await call("/jira/a2a", { jsonrpc: "2.0", id: 1, method: "SendStreamingMessage", params: assign() });
    const events = sse(res);
    let release = () => {};
    gate.wait = new Promise((done) => {
      release = done;
    });
    await vi.waitFor(() => expect(queued).toHaveLength(1));
    const work = runQueued();
    await vi.waitFor(async () =>
      expect((await db().select().from(schema.a2aTask))[0]?.text).toBe("Checking 4 changes"),
    );
    release();
    await work;
    const list = await events;
    expect(list[0].task.status.state).toBe("TASK_STATE_WORKING");
    const states = list.slice(1).map((e) => e.statusUpdate.status);
    expect(states.map((s) => s.message.parts[0].text)).toContain("Checking 4 changes");
    expect(states.at(-1).state).toBe("TASK_STATE_COMPLETED");
    expect(states.at(-1).message.parts[0].text).toContain("PR #7");
    await vi.waitFor(() => expect(jira.comments).toHaveLength(1));
    expect(jira.comments[0]).toContain('"internal":true');
    const task = await rpc("GetTask", { id: list[0].task.id });
    expect(task.result.status.state).toBe("TASK_STATE_COMPLETED");
  });

  it("joins a second assignment to the running investigation", async () => {
    await rpc("SendMessage", assign());
    await rpc("SendMessage", assign(), "bob");
    expect(queued.filter((q) => q.name === "investigate")).toHaveLength(1);
  });

  it("cancels a run, stops the work and refuses to cancel twice", async () => {
    gate.wait = new Promise(() => {});
    const { result } = await rpc("SendMessage", assign());
    const work = runQueued();
    await vi.waitFor(async () => expect((await db().select().from(schema.investigation))[0]?.progress).toHaveLength(1));
    const canceled = await rpc("CancelTask", { id: result.task.id });
    expect(canceled.result.status.state).toBe("TASK_STATE_CANCELED");
    await work;
    expect((await db().select().from(schema.investigation))[0]?.status).toBe("canceled");
    expect(jira.comments).toHaveLength(0);
    expect((await rpc("CancelTask", { id: result.task.id })).error.code).toBe(-32002);
    expect((await rpc("SubscribeToTask", { id: result.task.id })).error.code).toBe(-32004);
  });

  it("fails with a plain message and allows a retry in the same conversation", async () => {
    gate.fail = true;
    const { result } = await rpc("SendMessage", assign());
    await runQueued();
    const failed = await rpc("GetTask", { id: result.task.id });
    expect(failed.result.status.state).toBe("TASK_STATE_FAILED");
    expect(JSON.stringify(failed)).not.toContain("boom");
    gate.fail = false;
    const again = await rpc("SendMessage", say("try again", result.task.contextId));
    expect(again.result.task.id).not.toBe(result.task.id);
    expect(again.result.task.contextId).toBe(result.task.contextId);
    await runQueued();
    expect((await rpc("GetTask", { id: again.result.task.id })).result.status.state).toBe("TASK_STATE_COMPLETED");
  });

  it("asks which ticket when none is named", async () => {
    const { result } = await rpc("SendMessage", say("hello"));
    expect(result.task.status.state).toBe("TASK_STATE_INPUT_REQUIRED");
    const next = await rpc("SendMessage", say("OPS-1 please", result.task.contextId));
    expect(next.result.task.status.state).toBe("TASK_STATE_WORKING");
  });

  it("remembers the ticket across follow-up questions", async () => {
    await rpc("SendMessage", assign());
    await runQueued();
    const first = await rpc("SendMessage", say("Why this change? OPS-1"));
    const { contextId } = first.result.task;
    await vi.waitFor(async () =>
      expect((await rpc("GetTask", { id: first.result.task.id })).result.status.state).not.toBe("TASK_STATE_WORKING"),
    );
    const next = await rpc("SendMessage", say("What should I check first?", contextId));
    expect(next.result.task.contextId).toBe(contextId);
    expect(next.result.task.status.message.parts[0].text).toContain("OPS-1");
    await vi.waitFor(async () =>
      expect((await rpc("GetTask", { id: next.result.task.id })).result.status.state).not.toBe("TASK_STATE_WORKING"),
    );
  });

  it("keeps conversations and tickets private", async () => {
    const { result } = await rpc("SendMessage", assign());
    expect((await rpc("GetTask", { id: result.task.id }, "bob")).error.code).toBe(-32001);
    const hidden = await rpc("SendMessage", say("investigate OPS-2"), "bob");
    expect(hidden.result.task.status.state).toBe("TASK_STATE_INPUT_REQUIRED");
    expect(queued).toHaveLength(1);
  });

  it("answers bad requests with protocol errors", async () => {
    expect((await rpc("Nope", {})).error.code).toBe(-32601);
    expect((await rpc("SendMessage", {})).error.code).toBe(-32602);
    expect((await rpc("GetTask", { id: "x" })).error).toMatchObject({
      code: -32001,
      data: [{ reason: "TASK_NOT_FOUND" }],
    });
  });

  it("stops at the daily budget", async () => {
    await rpc("SendMessage", assign());
    await runQueued();
    await db().update(schema.investigation).set({ costUsd: 999 });
    const { result } = await rpc("SendMessage", assign());
    expect(result.task.status.state).toBe("TASK_STATE_FAILED");
    expect(result.task.status.message.parts[0].text).toContain("budget");
  });
});

describe("panel", () => {
  const ui = { ui: true, issue: { id: "10001", key: "OPS-1" } };
  const investigated = async () => {
    await call("/jira/panel/investigate", {}, ui);
    await runQueued();
    return (await json(call("/jira/panel/state", {}, ui))).investigation;
  };

  it("offers actions, previews one and runs it exactly once", async () => {
    const run = await investigated();
    expect(run.status).toBe("completed");
    expect(run.actions.map((a: { type: string }) => a.type).sort()).toEqual([
      "hotfix_ticket",
      "link_duplicates",
      "postmortem_draft",
      "revert_pr",
      "status_update",
    ]);
    const link = run.actions.find((a: { type: string }) => a.type === "link_duplicates");
    const preview = await json(call(`/jira/panel/actions/${link.id}/preview`, {}, ui));
    expect(preview.effect).toContain("2 tickets");
    const body = { confirmToken: preview.confirmToken };
    const results = await Promise.all(
      [1, 2].map(async () => (await call(`/jira/panel/actions/${link.id}/execute`, body, ui)).status),
    );
    expect(results.sort()).toEqual([200, 409]);
    expect(jira.links.sort()).toEqual(["SUP-1", "SUP-2"]);
    const audit = await db()
      .select()
      .from(schema.auditEvent)
      .where(eq(schema.auditEvent.type, "action.done.link_duplicates"));
    expect(audit[0]?.actor).toBe("alice");
  });

  it("names a team space for the postmortem draft when none is chosen", async () => {
    const run = await investigated();
    const draft = run.actions.find((a: { type: string }) => a.type === "postmortem_draft");
    const preview = await json(call(`/jira/panel/actions/${draft.id}/preview`, {}, ui));
    expect(preview.fields).toContainEqual({ label: "Space", value: "Engineering" });
    expect(preview.warnings.join(" ")).toContain("uses Engineering");
  });

  it("needs a confirmation made for that person", async () => {
    const run = await investigated();
    const link = run.actions.find((a: { type: string }) => a.type === "link_duplicates");
    const { confirmToken } = await json(call(`/jira/panel/actions/${link.id}/preview`, {}, ui));
    expect(
      (await call(`/jira/panel/actions/${link.id}/execute`, { confirmToken }, { ...ui, user: "bob" })).status,
    ).toBe(409);
    expect(jira.links).toEqual([]);
  });

  it("does not expose another ticket's actions", async () => {
    const run = await investigated();
    const res = await call(
      `/jira/panel/actions/${run.actions[0].id}/preview`,
      {},
      { ui: true, issue: { id: "777", key: "OPS-7" } },
    );
    expect(res.status).toBe(404);
  });

  it("changes nothing in shadow mode", async () => {
    const run = await investigated();
    const [tenant] = await db().select().from(schema.tenant);
    if (!tenant) throw new Error("no tenant");
    await db()
      .update(schema.tenant)
      .set({ config: { ...tenant.config, shadowMode: true } });
    const link = run.actions.find((a: { type: string }) => a.type === "link_duplicates");
    const { confirmToken } = await json(call(`/jira/panel/actions/${link.id}/preview`, {}, ui));
    const done = await json(call(`/jira/panel/actions/${link.id}/execute`, { confirmToken }, ui));
    expect(done.status).toBe("shadow");
    expect(jira.links).toEqual([]);
  });

  it("keeps a finished action when the ticket is investigated again", async () => {
    const run = await investigated();
    const link = run.actions.find((a: { type: string }) => a.type === "link_duplicates");
    await db()
      .update(schema.action)
      .set({ status: "done", resultText: "Linked 2 tickets" })
      .where(eq(schema.action.id, link.id));
    const second = await investigated();
    expect(second.id).not.toBe(run.id);
    expect(second.actions.find((a: { type: string }) => a.type === "link_duplicates")).toMatchObject({
      id: link.id,
      status: "done",
    });
  });
});

describe("events", () => {
  it("queues Jira and Bitbucket events, wrapped or not", async () => {
    const created = { eventType: "avi:jira:created:issue", issue: { id: "5" } };
    expect((await call("/jira/events/issue", created)).status).toBe(204);
    expect(
      (
        await call("/jira/events/issue", {
          payload: {
            eventType: "avi:jira:updated:issue",
            issue: { id: "5" },
            changelog: { items: [{ field: "status" }] },
          },
        })
      ).status,
    ).toBe(204);
    await call(
      "/bitbucket/events/repository",
      {
        eventType: "avi:bitbucket:fulfilled:pullrequest",
        repository: { uuid: "{r}", slug: "payments-api" },
        pullrequest: { id: 7 },
      },
      { app: "bitbucket" },
    );
    expect(queued.map((q) => q.name)).toEqual(["issue-created", "postmortem", "ingest-pr"]);
    expect(queued[2]?.data).toEqual({ workspaceId: "ws-1", repo: "payments-api", prId: 7 });
  });
});

describe("assignment by automation or API", () => {
  it("queues a run when the ticket is given to Traceline, and only then", async () => {
    await call("/jira/events/lifecycle", {});
    await vi.waitFor(async () =>
      expect((await db().select().from(schema.tenant))[0]?.agentAccountId).toBe("system-token"),
    );
    const update = (to: string) => ({
      eventType: "avi:jira:updated:issue",
      issue: { id: "10001" },
      changelog: { items: [{ field: "assignee", to }] },
    });
    await call("/jira/events/issue", update("someone"));
    expect(queued).toHaveLength(0);
    await call("/jira/events/issue", update("system-token"));
    expect(queued.map((q) => q.name)).toEqual(["assigned"]);
    const { handleAssigned } = await import("../src/spikes.ts");
    const { tenantId, issueId, at } = (queued[0] ?? { data: {} }).data as {
      tenantId: string;
      issueId: string;
      at: number;
    };
    queued.length = 0;
    await handleAssigned(tenantId, issueId, at);
    await handleAssigned(tenantId, issueId, at);
    expect(queued.map((q) => q.name)).toEqual(["investigate"]);
  });
});

describe("installations", () => {
  it("keeps one tenant for a site with separate Jira and Confluence installations", async () => {
    await call("/jira/events/lifecycle", {});
    await call("/jira/events/lifecycle", {}, { product: "confluence" });
    const [tenant, ...others] = await db().select().from(schema.tenant);
    expect(others).toEqual([]);
    expect(tenant).toMatchObject({
      installationId: "install-jira-cloud-1",
      confluenceInstallationId: "install-confluence-cloud-1",
    });
    await call("/jira/events/uninstall", {}, { product: "confluence" });
    expect(await db().select().from(schema.tenant)).toMatchObject([{ confluenceInstallationId: null }]);
    await call("/jira/events/uninstall", {});
    expect(await db().select().from(schema.tenant)).toEqual([]);
  });
});

describe("connecting Bitbucket", () => {
  it("links a workspace to a site only with the code its admin created", async () => {
    const { code } = await json(call("/bitbucket/page/code", {}, { app: "bitbucket" }));
    expect(code).toMatch(/^[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$/);
    expect((await call("/jira/admin/connect", { code }, { ui: true, user: "bob" })).status).toBe(403);
    expect((await call("/jira/admin/connect", { code: "WRONG" }, { ui: true })).status).toBe(400);
    expect((await json(call("/jira/admin/connect", { code }, { ui: true }))).bitbucket).toMatchObject({
      indexing: true,
    });
    expect((await call("/jira/admin/connect", { code }, { ui: true })).status).toBe(400);
  });

  it("connects by itself only when one person installed both apps", async () => {
    const connected = async () => (await db().select().from(schema.tenant))[0]?.bbWorkspaceId;
    await call("/bitbucket/events/lifecycle", { installerAccountId: "bb-admin" }, { app: "bitbucket" });
    await call("/jira/events/lifecycle", { installerAccountId: "jira-admin" });
    expect(await connected()).toBeNull();
    await call("/bitbucket/events/lifecycle", { installerAccountId: "jira-admin" }, { app: "bitbucket" });
    expect(await connected()).toBe("ws-1");
  });

  it("searches only the connected workspace, within the window", async () => {
    const { changeStore } = await import("../src/investigation/change-store.ts");
    await db()
      .insert(schema.changeEvent)
      .values(change({ title: "Retry charges", diff: "+retryCharge()", mergedAt: hoursBefore(2) }));
    const store = changeStore("ws-1", { serviceMap: [{ repo: "payments-api", service: "Payments" }] });
    expect(await store.search("retryCharge", hoursBefore(5), T0)).toHaveLength(1);
    expect(await store.search("retryCharge", hoursBefore(1), T0)).toHaveLength(0);
    expect(await store.services()).toEqual([{ repo: "payments-api", service: "Payments" }]);
    expect(await changeStore("other-workspace", { serviceMap: [] }).search("retryCharge", hoursBefore(5), T0)).toEqual(
      [],
    );
  });
});
