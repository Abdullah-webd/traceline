import { ApiError, type RequestOptions, request, requestJson } from "./http.ts";

export interface BbUser {
  display_name?: string;
  account_id?: string;
  type?: string;
}
export interface BbCommit {
  hash: string;
  date: string;
  message: string;
  author: { raw: string; user?: BbUser };
  parents: { hash: string }[];
  links?: { html?: { href: string } };
}
export interface BbPullRequest {
  id: number;
  title: string;
  description?: string;
  state: string;
  author?: BbUser;
  merge_commit?: { hash: string } | null;
  source: { branch: { name: string }; commit: { hash: string } | null };
  destination: { branch: { name: string }; commit: { hash: string } | null };
  updated_on: string;
  created_on: string;
  reviewers?: BbUser[];
  participants?: { user: BbUser; approved: boolean; role: string }[];
  closed_by?: BbUser;
  links?: { html?: { href: string } };
}
export interface BbDiffStat {
  status: string;
  lines_added: number;
  lines_removed: number;
  old: { path: string } | null;
  new: { path: string } | null;
}
export interface BbRepo {
  slug: string;
  uuid: string;
  name: string;
  mainbranch?: { name: string } | null;
}

const seg = encodeURIComponent;
const filePath = (path: string) => path.split("/").map(seg).join("/");

export class BitbucketClient {
  readonly #base: string;
  readonly #token: string;
  readonly #ws: string;
  constructor(apiBase: string, token: string, workspaceId: string) {
    this.#base = apiBase.replace(/\/2\.0\/?$/, "").replace(/\/$/, "");
    this.#token = token;
    this.#ws = seg(`{${workspaceId}}`);
  }

  #call<T>(path: string, options?: RequestOptions) {
    return requestJson<T>("Bitbucket", this.#base, this.#token, `/2.0${path}`, options);
  }
  #repo = (repo: string) => `/repositories/${this.#ws}/${seg(repo)}`;

  async #pages<T>(path: string, query: RequestOptions["query"], max: number): Promise<T[]> {
    const out: T[] = [];
    let params: RequestOptions["query"] = { pagelen: Math.min(50, max), ...query };
    for (let page = 1; out.length < max && page <= 20; page++) {
      const result: { values: T[]; next?: string } = await this.#call(path, { query: params });
      out.push(...result.values);
      if (!result.next) break;
      // Some lists use opaque page tokens and refuse page=1, so only ever repeat what "next" says.
      params = Object.fromEntries(new URL(result.next).searchParams);
    }
    return out.slice(0, max);
  }

  workspace(): Promise<{ slug: string; name: string }> {
    return this.#call(`/workspaces/${this.#ws}`);
  }
  /** Whether a person, by Atlassian account id, may push to a repository themselves. */
  async canWrite(repo: string, accountId: string): Promise<boolean> {
    const people = await this.#pages<{ permission: string; user?: BbUser }>(
      `/workspaces/${this.#ws}/permissions/repositories/${seg(repo)}`,
      { q: `user.account_id="${accountId.replace(/[^\w:-]/g, "")}"` },
      1_000,
    );
    // Checked here as well, in case the filter is ignored.
    return people.some((p) => p.user?.account_id === accountId && ["write", "admin"].includes(p.permission));
  }
  repos(): Promise<BbRepo[]> {
    return this.#pages(`/repositories/${this.#ws}`, {}, 200);
  }
  repo(slug: string): Promise<BbRepo> {
    return this.#call(this.#repo(slug));
  }
  pullRequest(repo: string, id: number): Promise<BbPullRequest> {
    return this.#call(`${this.#repo(repo)}/pullrequests/${id}`);
  }
  mergedPullRequests(repo: string, since: Date, max = 200): Promise<BbPullRequest[]> {
    return this.#pages(
      `${this.#repo(repo)}/pullrequests`,
      { state: "MERGED", sort: "-updated_on", q: `updated_on > ${since.toISOString()}` },
      max,
    );
  }
  commit(repo: string, hash: string): Promise<BbCommit> {
    return this.#call(`${this.#repo(repo)}/commit/${seg(hash)}`);
  }
  prCommits(repo: string, id: number): Promise<BbCommit[]> {
    return this.#pages(`${this.#repo(repo)}/pullrequests/${id}/commits`, {}, 50);
  }
  async commitsBetween(repo: string, include: string, exclude: string | null, max = 30): Promise<BbCommit[]> {
    const result = await this.#call<{ values: BbCommit[] }>(`${this.#repo(repo)}/commits`, {
      query: { include, ...(exclude ? { exclude } : {}), pagelen: max },
    });
    return result.values;
  }
  /** spec "a..b" = changes in a that are not in b (Bitbucket order). */
  async diff(repo: string, spec: string): Promise<string> {
    const response = await request("Bitbucket", this.#base, this.#token, `/2.0${this.#repo(repo)}/diff/${seg(spec)}`, {
      accept: "text/plain",
      query: { topic: false },
      timeoutMs: 30_000,
    });
    return response.text();
  }
  diffstat(repo: string, spec: string): Promise<BbDiffStat[]> {
    return this.#pages(`${this.#repo(repo)}/diffstat/${seg(spec)}`, { topic: false }, 500);
  }
  /** File bytes at a commit, or null when the path does not exist there. */
  async file(repo: string, commit: string, path: string): Promise<Buffer | null> {
    try {
      const response = await request(
        "Bitbucket",
        this.#base,
        this.#token,
        `/2.0${this.#repo(repo)}/src/${seg(commit)}/${filePath(path)}`,
        { accept: "*/*" },
      );
      return Buffer.from(await response.arrayBuffer());
    } catch (error) {
      if (error instanceof ApiError && error.status === 404) return null;
      throw error;
    }
  }
  async branchHead(repo: string, name: string): Promise<string | null> {
    try {
      const branch = await this.#call<{ target: { hash: string } }>(
        `${this.#repo(repo)}/refs/branches/${filePath(name)}`,
      );
      return branch.target.hash;
    } catch (error) {
      if (error instanceof ApiError && error.status === 404) return null;
      throw error;
    }
  }
  /** One commit on a new branch; content null deletes the path. */
  async commitFiles(
    repo: string,
    input: { branch: string; parent: string; message: string; author?: string; files: Map<string, Buffer | null> },
  ): Promise<void> {
    const form = new FormData();
    form.set("branch", input.branch);
    form.set("parents", input.parent);
    form.set("message", input.message);
    if (input.author) form.set("author", input.author);
    for (const [path, content] of input.files) {
      if (content === null) form.append("files", path);
      else form.set(`/${path}`, new Blob([new Uint8Array(content)]), path.split("/").pop());
    }
    await request("Bitbucket", this.#base, this.#token, `/2.0${this.#repo(repo)}/src`, {
      method: "POST",
      form,
      timeoutMs: 45_000,
    });
  }
  openPullRequest(
    repo: string,
    input: { title: string; description: string; source: string; destination: string },
  ): Promise<BbPullRequest> {
    return this.#call(`${this.#repo(repo)}/pullrequests`, {
      method: "POST",
      json: {
        title: input.title,
        description: input.description,
        source: { branch: { name: input.source } },
        destination: { branch: { name: input.destination } },
        close_source_branch: true,
      },
    });
  }
  async openPullRequestFrom(repo: string, branch: string): Promise<BbPullRequest | null> {
    const found = await this.#pages<BbPullRequest>(
      `${this.#repo(repo)}/pullrequests`,
      { q: `source.branch.name = "${branch}" AND state = "OPEN"` },
      1,
    );
    return found[0] ?? null;
  }
  deployment(
    repo: string,
    uuid: string,
  ): Promise<{
    uuid: string;
    environment?: { uuid: string };
    release?: { commit?: { hash: string }; url?: string; name?: string };
    deployable?: { commit?: { hash: string } };
    state?: { name?: string; status?: { name?: string }; completed_on?: string; url?: string };
  }> {
    return this.#call(`${this.#repo(repo)}/deployments/${seg(uuid)}`);
  }
}
