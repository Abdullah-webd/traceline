import { type RequestOptions, requestJson } from "./http.ts";

export interface PageHit {
  id: string;
  title: string;
  spaceKey: string | null;
  excerpt: string;
  url: string;
  updatedAt: string | null;
}

export interface Page {
  id: string;
  title: string;
  createdAt: string | null;
  updatedAt: string | null;
  text: string;
  url: string | null;
}

const ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  rsquo: "’",
  lsquo: "‘",
  ldquo: "“",
  rdquo: "”",
  ndash: "–",
  mdash: "—",
  hellip: "…",
  rarr: "→",
};

/** Confluence storage format to readable text. */
export function storageToText(storage: string): string {
  return storage
    .replace(/<ac:parameter[\s\S]*?<\/ac:parameter>/g, "")
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, (_, body: string) => body.replace(/</g, "&lt;"))
    .replace(/<h([1-6])[^>]*>/g, (_, n: string) => `\n${"#".repeat(Number(n))} `)
    .replace(/<li[^>]*>/g, "\n- ")
    .replace(/<\/t[dh]>/g, " | ")
    .replace(/<(br|\/p|\/h[1-6]|\/tr|\/li|\/ac:structured-macro)[^>]*>/g, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&#(\d+);/g, (_, n: string) => String.fromCodePoint(Number(n)))
    .replace(/&([a-z]+);/g, (whole, name: string) => ENTITIES[name] ?? whole)
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export class ConfluenceClient {
  readonly #base: string;
  readonly #token: string;
  readonly #siteUrl: string | null;
  constructor(base: string, token: string, siteUrl: string | null) {
    this.#base = base;
    this.#token = token;
    this.#siteUrl = siteUrl;
  }

  #call<T>(path: string, options?: RequestOptions) {
    return requestJson<T>("Confluence", this.#base, this.#token, path, options);
  }

  #link(webui: string | undefined): string {
    return `${this.#siteUrl ?? ""}/wiki${webui ?? ""}`;
  }

  async search(cql: string, limit = 10): Promise<PageHit[]> {
    const result = await this.#call<{
      results: {
        content?: { id: string; title: string; space?: { key: string } };
        title: string;
        excerpt?: string;
        url?: string;
        lastModified?: string;
        resultGlobalContainer?: { displayUrl?: string };
      }[];
    }>("/wiki/rest/api/search", { query: { cql, limit } });
    return result.results
      .filter((r) => r.content)
      .map((r) => ({
        id: r.content?.id ?? "",
        title: r.content?.title ?? r.title,
        spaceKey: r.content?.space?.key ?? r.resultGlobalContainer?.displayUrl?.match(/\/spaces\/([^/]+)/)?.[1] ?? null,
        excerpt: (r.excerpt ?? "").replace(/@@@(end)?hl@@@/g, ""),
        url: this.#link(r.url),
        updatedAt: r.lastModified ?? null,
      }));
  }

  async page(id: string): Promise<Page> {
    const raw = await this.#call<{
      id: string;
      title: string;
      createdAt?: string;
      version?: { createdAt?: string };
      body?: { storage?: { value?: string } };
      _links?: { webui?: string };
    }>(`/wiki/api/v2/pages/${encodeURIComponent(id)}`, { query: { "body-format": "storage" } });
    return {
      id: raw.id,
      title: raw.title,
      createdAt: raw.createdAt ?? null,
      updatedAt: raw.version?.createdAt ?? raw.createdAt ?? null,
      text: storageToText(raw.body?.storage?.value ?? ""),
      url: raw._links?.webui ? this.#link(raw._links.webui) : null,
    };
  }

  async spaces(): Promise<{ id: string; key: string; name: string }[]> {
    const result = await this.#call<{ results: { id: string; key: string; name: string }[] }>("/wiki/api/v2/spaces", {
      query: { limit: 250 },
    });
    return result.results.map(({ id, key, name }) => ({ id, key, name }));
  }

  async createPage(spaceId: string, title: string, storage: string): Promise<{ id: string; url: string }> {
    const page = await this.#call<{ id: string; _links?: { editui?: string; webui?: string } }>("/wiki/api/v2/pages", {
      method: "POST",
      json: { spaceId, status: "current", title, body: { representation: "storage", value: storage } },
    });
    return { id: page.id, url: this.#link(page._links?.webui) };
  }
}
