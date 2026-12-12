import { timingSafeEqual } from "node:crypto";
import api, { assumeTrustedRoute } from "@forge/api";
import world from "./world.json";

const reply = (statusCode, body) => ({
  statusCode,
  headers: { "Content-Type": ["application/json"] },
  body: JSON.stringify(body),
});

async function bb(method, path, body) {
  const res = await api.asApp().requestBitbucket(assumeTrustedRoute(`/2.0${path}`), {
    method,
    headers: { Accept: "application/json", ...(body && { "Content-Type": body.type }) },
    ...(body && { body: body.text }),
  });
  const text = await res.text();
  if (!res.ok)
    throw Object.assign(new Error(`${method} ${path}: ${res.status} ${text.slice(0, 500)}`), { status: res.status });
  return { location: res.headers.get("location"), json: text.startsWith("{") ? JSON.parse(text) : null };
}

const json = (value) => ({ type: "application/json", text: JSON.stringify(value) });
const email = (name) => `${name.toLowerCase().replaceAll(" ", ".")}@example.com`;

/** One commit. File names are form fields starting with a slash, so they cannot clash with the options. */
function commit(repo, { branch, parent, message, author, files }) {
  const form = new URLSearchParams({ branch, message, author: `${author} <${email(author)}>` });
  if (parent) form.set("parents", parent);
  for (const [path, text] of Object.entries(files)) form.set(`/${path}`, text);
  return bb("POST", `${repo}/src`, { type: "application/x-www-form-urlencoded", text: form.toString() });
}

/** Creates one repository with the code as it was before any change. */
async function seedRepo(workspace, name) {
  const { description, files } = world.repos[name];
  const repo = `/repositories/${workspace}/${name}`;
  await bb("POST", repo, json({ scm: "git", is_private: true, description }));
  await commit(repo, { branch: "main", message: "Initial import", author: "Priya Nair", files });
  return { repo: name, files: Object.keys(files).length };
}

/** Opens and merges one change as a pull request. */
async function seedChange(workspace, id) {
  const change = world.changes.find((c) => c.id === id);
  const repo = `/repositories/${workspace}/${change.repo}`;
  const main = (await bb("GET", `${repo}/refs/branches/main`)).json.target.hash;
  await commit(repo, {
    branch: change.id,
    parent: main,
    message: change.title,
    author: change.author,
    files: change.after,
  });
  const pr = await bb(
    "POST",
    `${repo}/pullrequests`,
    json({
      title: change.title,
      description: change.description,
      source: { branch: { name: change.id } },
      destination: { branch: { name: "main" } },
      close_source_branch: true,
    }),
  );
  await bb("POST", `${repo}/pullrequests/${pr.json.id}/merge`, json({ merge_strategy: "merge_commit" }));
  return { change: id, repo: change.repo, pr: pr.json.id };
}

export async function seed(request) {
  const given = Buffer.from(request.headers["x-seed-key"]?.[0] ?? "");
  const expected = Buffer.from(process.env.SEED_KEY ?? "");
  if (expected.length < 32 || given.length !== expected.length || !timingSafeEqual(given, expected))
    return reply(401, { error: "Wrong seed key" });
  const { workspace, repo, change } = JSON.parse(request.body);
  try {
    return reply(200, await (repo ? seedRepo(workspace, repo) : seedChange(workspace, change)));
  } catch (error) {
    return reply(502, { error: error.message });
  }
}
