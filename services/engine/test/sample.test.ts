import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app.ts";
import { closeDb, db, schema } from "../src/db/client.ts";
import type { Ports } from "../src/investigation/ports.ts";
import * as runs from "../src/investigation/runs.ts";
import { sampleChanges } from "../src/sample/sample.ts";
import type { Tenant } from "../src/tenants.ts";
import { ENVIRONMENT, freshDb, invocation, useLocalKeys } from "./helpers.ts";

const queued = vi.hoisted(() => [] as { name: string; data: Record<string, unknown> }[]);
vi.mock("../src/queue.ts", () => ({
  enqueue: async (name: string, data: Record<string, unknown>) => void queued.push({ name, data }),
}));

/** Records what the investigation was given, and blames the change a real run names for this sample. */
const seen = vi.hoisted(() => ({ ports: null as Ports | null, issue: "" }));
vi.mock("../src/investigation/investigate.ts", () => ({
  investigate: async (input: { issue: { key: string }; ports: Ports }) => {
    seen.ports = input.ports;
    seen.issue = input.issue.key;
    const now = new Date().toISOString();
    return {
      brief: {},
      t0: new Date(),
      evidence: [],
      dossier: {
        version: 1,
        issueKey: input.issue.key,
        service: "payments-api",
        summary: "Saved cards are declined",
        impact: "2 tickets",
        t0: now,
        hypotheses: [
          {
            rank: 1,
            title: "chargeCard no longer refreshes expired tokens",
            mechanism: "m",
            confidence: "medium",
            reasons: [],
            counterEvidence: [],
            codeReferences: [],
            suspect: {
              changeId: "sample:pay-simplify-charge",
              repo: "payments-api",
              prId: 102,
              title: "Simplify chargeCard",
              authorName: "Priya Nair",
              authorAccountId: null,
              mergedAt: now,
              url: null,
              score: 0.7,
              features: {},
            },
          },
        ],
        knownFix: null,
        affectedCustomers: { count: 0, issueKeys: [] },
        timeline: [],
        sources: [],
        notes: [],
        aiAvailable: true,
        generatedAt: now,
      },
    };
  },
}));

/** A tiny Jira with one project, where alice is an admin and bob is not. */
const jira = {
  created: [] as { key: string; fields: Record<string, unknown> }[],
  properties: new Map<string, unknown>(),
};
vi.stubGlobal("fetch", async (input: URL | string, init: RequestInit = {}) => {
  const url = new URL(input);
  const who = String(new Headers(init.headers).get("authorization")).replace("Bearer ", "");
  const ok = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
  const path = url.pathname.replace(/^\/ex\/jira\/[^/]+/, "");
  if (who === "user-revoked") return ok({ code: 401, message: "Unauthorized" }, 401);
  if (path.endsWith("/mypermissions"))
    return ok({ permissions: { ADMINISTER: { havePermission: who === "user-alice" } } });
  if (path === "/rest/api/3/project/search")
    return ok({
      isLast: true,
      values: [
        { key: "DEMO", name: "Demo service space", projectTypeKey: "service_desk" },
        { key: "OPS", name: "Shop Operations", projectTypeKey: "service_desk" },
      ],
    });
  // Like a new site: the starter service space lets the admin edit in general, but only its agents work its tickets.
  if (path === "/rest/api/3/permissions/project" && init.method === "POST") {
    const agents = JSON.parse(String(init.body)).permissions.includes("SERVICEDESK_AGENT");
    return ok({ projects: agents ? [{ key: "OPS" }] : [{ key: "DEMO" }, { key: "OPS" }] });
  }
  if (path === "/rest/api/3/priority") return ok([{ name: "High" }]);
  if (path.endsWith("/createmeta/OPS/issuetypes"))
    return ok({
      issueTypes: [
        { id: "1", name: "[System] Incident", subtask: false },
        { id: "2", name: "[System] Service request", subtask: false },
      ],
    });
  if (/\/createmeta\/OPS\/issuetypes\/\d$/.test(path)) return ok({ fields: [{ fieldId: "labels" }] });
  if (path === "/rest/api/3/issue" && init.method === "POST") {
    const { fields } = JSON.parse(String(init.body));
    const key = `OPS-${jira.created.length + 1}`;
    jira.created.push({ key, fields });
    return ok({ id: String(20000 + jira.created.length), key }, 201);
  }
  const issue = path.match(/\/issue\/(OPS-\d+|2\d{4})$/);
  if (issue) {
    const found = jira.created.find((c, i) => c.key === issue[1] || String(20001 + i) === issue[1]);
    if (!found) return ok({}, 404);
    return ok({
      id: String(20001 + jira.created.indexOf(found)),
      key: found.key,
      fields: { summary: found.fields.summary, created: new Date().toISOString(), project: { key: "OPS" } },
    });
  }
  if (path.endsWith("/comment")) return init.method === "POST" ? ok({ id: "1" }, 201) : ok({ comments: [] });
  if (path.includes("/properties/")) {
    const key = decodeURIComponent(path);
    if (init.method === "PUT") {
      jira.properties.set(key, JSON.parse(String(init.body)));
      return ok({}, 201);
    }
    return jira.properties.has(key) ? ok({ key, value: jira.properties.get(key) }) : ok({}, 404);
  }
  return ok({ message: `unexpected ${path}` }, 404);
});

// biome-ignore lint/suspicious/noExplicitAny: responses are asserted field by field.
const json = async (res: Promise<Response>): Promise<any> => (await res).json();
const app = createApp();
const call = async (path: string, body: unknown, user = "alice", issue?: { id: string; key: string }) =>
  app.request(path, {
    method: "POST",
    headers: {
      authorization: `Bearer ${await invocation("jira", { principal: user, ...(issue ? { issue } : {}) })}`,
      "x-forge-oauth-system": "system-token",
      "x-forge-oauth-user": `user-${user}`,
    },
    body: JSON.stringify(body),
  });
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
});
afterAll(closeDb);
beforeEach(async () => {
  await db().delete(schema.tenant);
  queued.length = 0;
  jira.created = [];
  jira.properties.clear();
  seen.ports = null;
});

describe("sample incidents", () => {
  it("are offered to admins only", async () => {
    const state = await json(call("/jira/admin/state", {}));
    expect(state.samples.options.map((o: { id: string }) => o.id)).toContain("token-expired");
    expect((await call("/jira/admin/sample", { projectKey: "OPS", sample: "token-expired" }, "bob")).status).toBe(403);
    expect(jira.created).toEqual([]);
  });

  it("creates the customer reports and the incident, then investigates the sample shop", async () => {
    const created = await json(call("/jira/admin/sample", { projectKey: "OPS", sample: "token-expired" }));
    expect(created.issueKey).toBe("OPS-3");
    expect(created.reports).toEqual(["OPS-1", "OPS-2"]);
    expect(jira.created.map((c) => c.fields.issuetype)).toEqual([{ id: "2" }, { id: "2" }, { id: "1" }]);
    // Labelled so the customer reports are never counted as a real spike.
    expect(jira.created.every((c) => (c.fields.labels as string[]).includes("traceline"))).toBe(true);
    expect(JSON.stringify(jira.created[2]?.fields.description)).toContain("Sample incident");

    await runQueued();
    expect(seen.issue).toBe("OPS-3");
    const ports = seen.ports as Ports;
    const now = new Date();
    const changes = await ports.changes.between(new Date(now.getTime() - 72 * 3_600_000), now);
    expect(changes.map((c) => c.id)).toContain("sample:pay-simplify-charge");
    expect(changes.every((c) => c.mergedAt <= now)).toBe(true);
    const pages = await ports.knowledge.search("card token expired", now);
    expect(pages[0]?.url).toMatch(/\/sample\/wiki\/pm-token$/);

    const ui = { id: "20003", key: "OPS-3" };
    const state = await json(call("/jira/panel/state", {}, "alice", ui));
    expect(state.sample).toBe(true);
    expect(state.investigation.status).toBe("completed");
    const revert = state.investigation.actions.find((a: { type: string }) => a.type === "revert_pr");
    const preview = await json(call(`/jira/panel/actions/${revert.id}/preview`, {}, "alice", ui));
    expect(preview.confirmToken).toBe("");
    expect(preview.diff).toContain("chargeCard");
    const refused = await call(`/jira/panel/actions/${revert.id}/execute`, { confirmToken: "x" }, "alice", ui);
    expect(refused.status).toBe(409);
  });

  it("opens the Traceline panel on the incident, so nobody has to find it behind View app actions", async () => {
    const panel = `/rest/api/3/issue/OPS-3/properties/ari:cloud:ecosystem::extension/${process.env.FORGE_JIRA_APP_ID}/${ENVIRONMENT}/static/traceline-panel`;
    await call("/jira/admin/sample", { projectKey: "OPS", sample: "token-expired" });
    const [entry] = jira.properties.get(panel) as { id: string; added: number; collapsed: boolean }[];
    expect(entry).toMatchObject({ collapsed: false, id: expect.stringMatching(/^[0-9a-f]{8}$/) });
    expect(jira.properties.has(panel.replace("OPS-3", "OPS-1"))).toBe(false);

    // Someone collapsed it; a later investigation leaves their choice alone.
    jira.properties.set(panel, [{ ...entry, collapsed: true }]);
    await runQueued();
    const tenant = (await db().select().from(schema.tenant))[0] as Tenant;
    await runs.openPanel(tenant, "OPS-3");
    expect(jira.properties.get(panel)).toEqual([{ ...entry, collapsed: true }]);
  });

  it("says why when Atlassian no longer accepts a person's sign-in", async () => {
    const res = await call("/jira/admin/state", {}, "revoked");
    expect(res.status).toBe(502);
    expect((await json(Promise.resolve(res))).error).toMatch(/did not accept the Atlassian sign-in.*password change/);
  });

  it("offers only projects where the person can edit tickets, because Jira hides the panel elsewhere", async () => {
    const state = await json(call("/jira/admin/state", {}));
    expect(state.projects.map((p: { key: string }) => p.key)).toEqual(["DEMO", "OPS"]);
    expect(state.sampleProjects.map((p: { key: string }) => p.key)).toEqual(["OPS"]);
    const res = await call("/jira/admin/sample", { projectKey: "DEMO", sample: "token-expired" });
    expect(res.status).toBe(403);
    expect((await json(Promise.resolve(res))).error).toMatch(/cannot edit tickets in DEMO.*hide the Traceline panel/);
    expect(jira.created).toEqual([]);
  });

  it("refuses an unknown sample or project", async () => {
    expect((await call("/jira/admin/sample", { projectKey: "OPS", sample: "nope" })).status).toBe(400);
    expect((await call("/jira/admin/sample", { projectKey: "HR", sample: "token-expired" })).status).toBe(403);
    expect(jira.created).toEqual([]);
  });
});

describe("the sample shop's public pages", () => {
  const get = (path: string) => app.request(path, { headers: { accept: "text/html" } });

  it("shows the shop, each pull request and each wiki page", async () => {
    const home = await get("/sample/");
    expect(home.status).toBe(200);
    expect(await home.text()).toContain("payments-api");
    const culprit = sampleChanges({ scenario: "token-expired", startedAt: new Date() }).find(
      (c) => c.id === "sample:pay-simplify-charge",
    );
    const pr = await get(new URL(culprit?.url ?? "").pathname);
    expect(pr.status).toBe(200);
    const body = await pr.text();
    expect(body).toContain("Simplify");
    expect(body).toContain('class="del"');
    expect((await get("/sample/wiki/pm-token")).status).toBe(200);
  });

  it("does not invent pages", async () => {
    expect((await get("/sample/checkout-web/pull/102")).status).toBe(404);
    expect((await get("/sample/wiki/nothing")).status).toBe(404);
  });

  it("escapes what it shows", async () => {
    const body = await (await get("/sample/")).text();
    expect(body).not.toContain("<script");
  });
});
