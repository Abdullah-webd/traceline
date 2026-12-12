import { afterEach, expect, it, vi } from "vitest";
import { BitbucketClient } from "../src/atlassian/bitbucket.ts";

afterEach(() => vi.unstubAllGlobals());

it("follows opaque page tokens and never sends a page number of its own", async () => {
  const pages = [
    { values: [{ hash: "a" }], next: "https://api.bitbucket.org/2.0/x?pagelen=50&page=Zxy9" },
    { values: [{ hash: "b" }] },
  ];
  const asked: (string | null)[] = [];
  vi.stubGlobal("fetch", async (url: URL) => {
    asked.push(url.searchParams.get("page"));
    return Response.json(pages[asked.length - 1]);
  });
  const commits = await new BitbucketClient("https://api.bitbucket.org", "token", "ws").prCommits("repo", 1);
  expect(commits.map((x) => x.hash)).toEqual(["a", "b"]);
  expect(asked).toEqual([null, "Zxy9"]);
});

it("lets only people with write access to the repository act on it", async () => {
  const people = [
    { permission: "read", user: { account_id: "reader" } },
    { permission: "write", user: { account_id: "writer" } },
  ];
  // Answers with everyone, as if the filter in the request were ignored.
  vi.stubGlobal("fetch", async () => Response.json({ values: people }));
  const bb = new BitbucketClient("https://api.bitbucket.org", "token", "ws");
  expect(await bb.canWrite("repo", "writer")).toBe(true);
  expect(await bb.canWrite("repo", "reader")).toBe(false);
  expect(await bb.canWrite("repo", "stranger")).toBe(false);
});
