import { dossier, expect, investigation, test } from "./fixtures.ts";

const STATE = "/jira/panel/state";
const state = (run: unknown, bitbucket = true) => ({ investigation: run, connected: { bitbucket }, shadowMode: false });

test("goes from an empty ticket, through live progress, to the report", async ({ page, engine }) => {
  let polls = 0;
  const step = (text: string) => ({ at: `2026-12-12T20:02:0${text.length % 10}.000Z`, stage: "x", text });
  const calls = await engine({
    [STATE]: () => {
      if (!calls.has("/jira/panel/investigate")) return state(null, false);
      polls++;
      const progress = [step("Reading OPS-1"), step("Checking 12 changes")].slice(0, polls);
      return state(investigation(polls < 3 ? { status: "running", dossier: null, progress } : {}));
    },
    "/jira/panel/investigate": {},
  });
  await page.goto("/panel/");
  await expect(page.getByText("Bitbucket is not connected")).toBeVisible();
  await page.getByRole("button", { name: "Investigate this ticket" }).click();
  await expect(page.getByText("Reading OPS-1")).toBeVisible();
  await expect(page.getByText("Checking 12 changes")).toBeVisible();
  await expect(page.getByRole("heading", { name: dossier.hypotheses[0]?.title })).toBeVisible();
  await expect(page.getByText("High confidence")).toBeVisible();
});

test("shows every part of the report, with links to the evidence", async ({ page, engine }) => {
  await engine({
    [STATE]: state(investigation()),
    "/twg": {
      data: {
        pullRequests: { edges: [{ node: { id: "1", title: "Fix tokens", status: "OPEN", url: "https://x.y" } }] },
      },
    },
  });
  await page.goto("/panel/");
  for (const name of ["How it unfolded", "What you can do now", "What worked last time", "Impact"])
    await expect(page.getByRole("heading", { name })).toBeVisible();
  await expect(page.getByText("2 h 30 min before the first sign", { exact: true })).toBeVisible();
  await expect(page.getByText("cacheTtlSeconds", { exact: true }).first()).toBeVisible();
  await expect(page.getByText("Fix tokens")).toBeVisible();
  await page.getByRole("button", { name: "Other explanations" }).click();
  await expect(page.getByRole("heading", { name: dossier.hypotheses[1]?.title })).toBeVisible();
  await page.getByRole("button", { name: "Everything Traceline looked at" }).click();
  await expect(page.getByText("12 changes in the window, 4 diffs read")).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
});

test("a person reviews a revert before it runs", async ({ page, engine }) => {
  const done = {
    ...investigation().actions[1],
    status: "done",
    resultText: "Opened revert pull request #9",
    resultUrl: "https://x.y/9",
  };
  const calls = await engine({
    [STATE]: () => state(investigation()),
    "/jira/panel/actions/a-revert/preview": {
      actionId: "a-revert",
      type: "revert_pr",
      title: "Open a revert of PR #102",
      effect: "Opens a pull request into main that restores 1 file. Nothing is merged.",
      fields: [{ label: "Repository", value: "payments-api" }],
      diff: "diff --git a/src/charge.ts b/src/charge.ts\n--- a\n+++ b\n@@ -1 +1 @@\n-old line\n+new line",
      editableText: null,
      warnings: [],
      shadowMode: false,
      confirmToken: "token-1",
    },
    "/jira/panel/actions/a-revert/execute": done,
  });
  await page.goto("/panel/");
  const row = page.getByRole("listitem").filter({ hasText: "Open a revert of PR #102" });
  await row.getByRole("button", { name: "Review" }).click();
  await expect(row.getByText("Nothing is merged.")).toBeVisible();
  await expect(row.getByText("+new line")).toBeVisible();
  expect(calls.has("/jira/panel/actions/a-revert/execute")).toBe(false);
  await row.getByRole("button", { name: "Open the revert" }).click();
  await expect(row.getByRole("link", { name: "Opened revert pull request #9" })).toBeVisible();
  expect(calls.get("/jira/panel/actions/a-revert/execute")).toEqual([{ confirmToken: "token-1" }]);
});

test("a status update can be edited, and a failure can be retried", async ({ page, engine }) => {
  const offered = investigation().actions[2];
  let tries = 0;
  const calls = await engine({
    [STATE]: () => state(investigation()),
    "/jira/panel/actions/a-status/preview": {
      actionId: "a-status",
      type: "status_update",
      title: "",
      effect: "Posts this message on 2 tickets. Customers will see it.",
      fields: [],
      diff: null,
      editableText: "We are working on it.",
      warnings: ["Customers can read this."],
      shadowMode: false,
      confirmToken: "token-2",
    },
    "/jira/panel/actions/a-status/execute": () =>
      ++tries === 1
        ? { status: 409, error: "This confirmation has expired. Open the action again to review it." }
        : { ...offered, status: "done", resultText: "Posted on 2 tickets" },
  });
  await page.goto("/panel/");
  const row = page.getByRole("listitem").filter({ hasText: "Send customers a status update" });
  await row.getByRole("button", { name: "Review" }).click();
  await row.getByRole("textbox").fill("");
  await expect(row.getByRole("button", { name: "Send the update" })).toBeDisabled();
  await row.getByRole("textbox").fill("Payments are slow. We are on it.");
  await row.getByRole("button", { name: "Send the update" }).click();
  await expect(row.getByRole("alert")).toContainText("expired");
  await row.getByRole("button", { name: "Send the update" }).click();
  await expect(row.getByText("Posted on 2 tickets")).toBeVisible();
  expect(calls.get("/jira/panel/actions/a-status/execute")?.[1]).toEqual({
    confirmToken: "token-2",
    text: "Payments are slow. We are on it.",
  });
});

test("says what went wrong when a run fails or the engine is away", async ({ page, engine }) => {
  let first = true;
  await engine({
    [STATE]: () => {
      if (first) {
        first = false;
        return { status: 500, error: "Something went wrong in Traceline. Try again." };
      }
      return state(investigation({ status: "failed", dossier: null, error: "The AI budget for today is used up." }));
    },
  });
  await page.goto("/panel/");
  await expect(page.getByRole("alert")).toContainText("Something went wrong");
  // React runs effects twice only in development, so this click is the second request.
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(page.getByText("The AI budget for today is used up.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Investigate again" })).toBeVisible();
});

test("shows the finished report without motion when the person prefers that", async ({ page, engine }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await engine({ [STATE]: state(investigation()) });
  await page.goto("/panel/");
  await expect(page.getByText("OPS-1 created")).toBeVisible();
  await expect(page.getByText("OPS-1 created").locator("xpath=ancestor::li")).toHaveCSS("opacity", "1");
});

test("says when a ticket is a sample, without asking for Bitbucket", async ({ page, engine }) => {
  await engine({ [STATE]: { ...state(null, false), sample: true } });
  await page.goto("/panel/");
  await expect(page.getByText("Sample incident.")).toBeVisible();
  await expect(page.getByText("Bitbucket is not connected")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Investigate this ticket" })).toBeVisible();
});
