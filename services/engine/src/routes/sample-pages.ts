import { built, pages, repos } from "@traceline/sample-world";
import { Hono } from "hono";
import { html } from "hono/html";
import type { HtmlEscapedString } from "hono/utils/html";
import { samplePullRequest } from "../sample/sample.ts";

type Html = HtmlEscapedString | Promise<HtmlEscapedString>;

const layout = (title: string, body: Html) => html`<!doctype html>
  <html lang="en">
    <head>
      <meta charset="utf-8" />
      <meta name="viewport" content="width=device-width, initial-scale=1" />
      <meta name="robots" content="noindex" />
      <title>${title} · Traceline sample shop</title>
      <link rel="icon" href="/icon.svg" type="image/svg+xml" />
      <link rel="stylesheet" href="/sample.css" />
    </head>
    <body>
      <header class="bar">
        <a class="mark" href="/">Traceline</a>
        <a href="/sample/">Sample shop</a>
        <a href="/setup/">Set up</a>
      </header>
      <main>${body}</main>
      <footer>
        An invented online shop. Traceline's sample incidents read its code and wiki, so anyone can try Traceline
        without connecting their own.
      </footer>
    </body>
  </html>`;

const prNumber = (id: string) => 100 + built().findIndex((b) => b.id === id);

/** Minimal markdown: the sample wiki only uses headings, lists and paragraphs. */
function wiki(body: string) {
  const out: Html[] = [];
  let list: string[] = [];
  const flush = () => {
    if (list.length) out.push(html`<ul>${list.map((item) => html`<li>${item}</li>`)}</ul>`);
    list = [];
  };
  for (const line of body.split("\n")) {
    if (line.startsWith("- ")) list.push(line.slice(2));
    else {
      flush();
      if (line.startsWith("## ")) out.push(html`<h2>${line.slice(3)}</h2>`);
      else if (line.trim()) out.push(html`<p>${line}</p>`);
    }
  }
  flush();
  return out;
}

const diffLines = (diff: string) =>
  diff.split("\n").map((line) => {
    const kind =
      line.startsWith("+++") || line.startsWith("---") || line.startsWith("diff ")
        ? "file"
        : line.startsWith("@@")
          ? "hunk"
          : line.startsWith("+")
            ? "add"
            : line.startsWith("-")
              ? "del"
              : "ctx";
    return html`<span class="${kind}">${line || " "}</span>`;
  });

const kindName = { postmortem: "Postmortem", runbook: "Runbook", other: "Page" } as const;

/** Public, read-only pages for the sample shop, linked from the evidence of sample incidents. */
export const samplePages = new Hono()
  .use(async (c, next) => {
    await next();
    c.header("Cache-Control", "public, max-age=300");
  })
  .get("/", (c) =>
    c.html(
      layout(
        "The sample shop",
        html`<p class="eyebrow">Sample shop</p>
          <h1>A small online shop, five services, one bad week</h1>
          <p class="lede">
            Traceline's sample incidents read this shop instead of your own code. Its history is real code:
            ${built().length} pull requests across five repositories, written so that some of them break things. The
            wiki holds the postmortems and runbooks its team wrote after earlier incidents.
          </p>
          <section>
            <h2>Repositories</h2>
            <div class="repos">
              ${Object.entries(repos).map(
                ([name, repo]) =>
                  html`<article>
                    <h3>${name}</h3>
                    <p>${repo.description}</p>
                    <ol>
                      ${built()
                        .filter((b) => b.repo === name)
                        .map(
                          (b) =>
                            html`<li>
                              <a href="/sample/${name}/pull/${prNumber(b.id)}">#${prNumber(b.id)} ${b.title}</a>
                              <span>${b.author}</span>
                            </li>`,
                        )}
                    </ol>
                  </article>`,
              )}
            </div>
          </section>
          <section>
            <h2>Wiki</h2>
            <ul class="pages">
              ${pages.map(
                (p) => html`<li><a href="/sample/wiki/${p.id}"><span>${kindName[p.kind]}</span>${p.title}</a></li>`,
              )}
            </ul>
          </section>`,
      ),
    ),
  )
  .get("/wiki/:id", (c) => {
    const page = pages.find((p) => p.id === c.req.param("id"));
    if (!page) return c.notFound();
    return c.html(
      layout(
        page.title,
        html`<p class="eyebrow"><a href="/sample/">Sample shop</a> / Wiki / ${kindName[page.kind]}</p>
          <h1>${page.title}</h1>
          <article class="wiki">${wiki(page.body)}</article>`,
      ),
    );
  })
  .get("/:repo/pull/:id", (c) => {
    const repo = c.req.param("repo");
    const id = Number(c.req.param("id"));
    const change = Number.isInteger(id) ? samplePullRequest(repo, id) : null;
    if (!change) return c.notFound();
    const added = change.files.reduce((n, f) => n + f.added, 0);
    const removed = change.files.reduce((n, f) => n + f.removed, 0);
    return c.html(
      layout(
        `#${id} ${change.title}`,
        html`<p class="eyebrow"><a href="/sample/">Sample shop</a> / ${repo} / Pull request #${id}</p>
          <h1>${change.title}</h1>
          <p class="meta">
            Merged into <code>main</code> by ${change.author}.
            <span class="add">+${added}</span> <span class="del">-${removed}</span> in ${change.files.length}
            file${change.files.length === 1 ? "" : "s"}
          </p>
          ${change.description ? html`<p class="lede">${change.description}</p>` : ""}
          <pre class="diff"><code>${diffLines(change.diff)}</code></pre>`,
      ),
    );
  })
  .get("/:repo", (c) => c.redirect("/sample/"));
