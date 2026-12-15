import { config, expect, test } from "./fixtures.ts";

const admin = {
  config,
  projects: [
    { key: "OPS", name: "Shop Operations" },
    { key: "HELP", name: "Shop Support" },
  ],
  priorities: ["Highest", "High", "Medium"],
  spaces: [{ key: "SHOP", name: "Online Shop" }],
  bitbucket: null,
  spentTodayUsd: 0.42,
  activity: [{ type: "spike.incident", payload: { issueKey: "OPS-2" }, at: "2026-12-12T20:00:00.000Z" }],
  samples: {
    options: [
      { id: "token-expired", name: "Card payments declined", pitch: "Saved cards fail." },
      { id: "duplicate-email", name: "The same email sent many times", pitch: "Eight copies of one email." },
    ],
    recent: [],
  },
};
const connected = {
  workspace: "traceline-labs",
  changes: 29,
  latest: "2026-12-12T20:00:00.000Z",
  indexing: false,
  repos: ["payments-api"],
};

test.use({ viewport: { width: 1100, height: 900 } });

test("connects Bitbucket with a code and explains a wrong one", async ({ page, engine }) => {
  let on = false;
  await engine({
    "/jira/admin/state": () => ({ ...admin, bitbucket: on ? connected : null }),
    "/jira/admin/connect": ({ code }: Record<string, unknown>) => {
      on = code === "GOOD-CODE";
      return on ? { bitbucket: connected } : { status: 400, error: "That code is wrong or has expired." };
    },
    "/jira/admin/disconnect": () => {
      on = false;
      return { bitbucket: null };
    },
  });
  await page.goto("/admin/");
  await page.getByLabel("Connection code").fill("BAD");
  await page.getByRole("button", { name: "Connect" }).click();
  await expect(page.getByRole("alert")).toContainText("wrong or has expired");
  await page.getByLabel("Connection code").fill("GOOD-CODE");
  await page.getByRole("button", { name: "Connect" }).click();
  await expect(page.getByText("29 merged changes indexed")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Service names" })).toBeVisible();
  await page.getByRole("button", { name: "Disconnect" }).click();
  await page.getByRole("button", { name: "Disconnect" }).click();
  await expect(page.getByLabel("Connection code")).toBeVisible();
});

test("saves exactly what was changed", async ({ page, engine }) => {
  const calls = await engine({
    "/jira/admin/state": { ...admin, bitbucket: connected },
    "/jira/admin/config": (body: Record<string, unknown>) => ({ config: body }),
  });
  await page.goto("/admin/");
  await expect(page.getByText("Incident created from customer reports: OPS-2")).toBeVisible();
  const support = page.getByRole("group", { name: "Support projects" }).getByRole("combobox");
  await support.fill("help");
  await support.press("Enter");
  await support.press("Escape");
  await page.getByLabel("Matching reports").fill("999");
  await page.getByRole("switch", { name: "Shadow mode" }).click();
  await page.getByLabel("Create postmortem drafts in").selectOption("SHOP");
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByText("Settings saved")).toBeVisible();
  expect(calls.get("/jira/admin/config")).toEqual([
    {
      ...config,
      supportProjects: ["HELP"],
      spike: { ...config.spike, threshold: 50 },
      shadowMode: true,
      postmortemSpace: "SHOP",
    },
  ]);
});

test("discards changes", async ({ page, engine }) => {
  await engine({ "/jira/admin/state": admin });
  await page.goto("/admin/");
  await page.getByRole("button", { name: "Remove Shop Operations" }).click();
  await expect(page.getByText("You have unsaved changes")).toBeVisible();
  await page.getByRole("button", { name: "Discard" }).click();
  await expect(page.getByRole("button", { name: "Remove Shop Operations" })).toBeVisible();
  await expect(page.getByText("You have unsaved changes")).toBeHidden();
});

test("the Bitbucket page creates a code and notices the connection", async ({ page, engine }) => {
  let site: string | null = null;
  await engine({
    "/bitbucket/page/state": () => ({ workspace: "traceline-labs", site, changes: 29, latest: null, indexing: false }),
    "/bitbucket/page/code": () => ({ code: "ABCD-EFGH-JKLM", expiresAt: new Date(Date.now() + 900_000).toISOString() }),
    "/bitbucket/page/disconnect": () => {
      site = null;
      return { ok: true };
    },
  });
  await page.goto("/workspace/");
  await page.getByRole("button", { name: "Create a connection code" }).click();
  await expect(page.getByText("ABCD-EFGH-JKLM")).toBeVisible();
  site = "https://one.atlassian.net";
  await expect(page.getByRole("link", { name: "one.atlassian.net" })).toBeVisible({ timeout: 8_000 });
  await page.getByRole("button", { name: "Disconnect" }).click();
  await page.getByRole("button", { name: "Disconnect" }).click();
  await expect(page.getByRole("heading", { name: "Connect to Jira" })).toBeVisible();
});

test("creates a sample incident in the chosen project", async ({ page, engine }) => {
  const calls = await engine({
    "/jira/admin/state": admin,
    "/jira/admin/sample": ({ projectKey }: Record<string, unknown>) => ({
      issueKey: `${projectKey}-9`,
      url: `https://site.example/browse/${projectKey}-9`,
      reports: [`${projectKey}-7`, `${projectKey}-8`],
      investigationId: "run-9",
      recent: [
        {
          issueKey: `${projectKey}-9`,
          url: "#",
          name: "The same email sent many times",
          createdAt: "2026-12-12T20:00:00.000Z",
        },
      ],
    }),
  });
  await page.goto("/admin/");
  await expect(page.getByRole("heading", { name: "Using Traceline on your own incidents" })).toBeVisible();
  await expect(page.getByText("The sample above is all you need to try Traceline.")).toBeVisible();
  await page.getByRole("radio", { name: /The same email sent many times/ }).check();
  await page.getByLabel("Create the tickets in").selectOption("HELP");
  await page.getByRole("button", { name: "Create the sample incident" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Created HELP-9" })).toContainText("2 customer reports");
  expect(calls.get("/jira/admin/sample")).toEqual([{ projectKey: "HELP", sample: "duplicate-email" }]);
});

test("offers a sample only in projects the person can edit, and says why when there are none", async ({
  page,
  engine,
}) => {
  await engine({ "/jira/admin/state": { ...admin, sampleProjects: [{ key: "HELP", name: "Shop Support" }] } });
  await page.goto("/admin/");
  const select = page.getByLabel("Create the tickets in");
  await expect(select.locator("option")).toHaveText(["Shop Support (HELP)"]);

  await engine({ "/jira/admin/state": { ...admin, sampleProjects: [] } });
  await page.reload();
  await expect(page.getByText(/cannot edit tickets in any project here/)).toBeVisible();
  await expect(page.getByRole("button", { name: "Create the sample incident" })).toHaveCount(0);
});
