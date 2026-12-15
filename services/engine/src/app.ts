import { existsSync, readFileSync } from "node:fs";
import { relative, resolve } from "node:path";
import { serveStatic } from "@hono/node-server/serve-static";
import { sql } from "drizzle-orm";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { compress } from "hono/compress";
import { secureHeaders } from "hono/secure-headers";
import { ZodError } from "zod";
import { a2a } from "./a2a/router.ts";
import { ApiError } from "./atlassian/http.ts";
import { TokenUnavailableError } from "./auth/tokens.ts";
import { db } from "./db/client.ts";
import { UserError } from "./lib/errors.ts";
import { log } from "./lib/log.ts";
import { admin } from "./routes/admin.ts";
import { type AppEnv, forgeAuth } from "./routes/auth.ts";
import { bitbucketEvents, jiraEvents } from "./routes/forge.ts";
import { mcp } from "./routes/mcp.ts";
import { panel } from "./routes/panel.ts";
import { samplePages } from "./routes/sample-pages.ts";
import { workspacePage } from "./routes/workspace.ts";

// dist/index.js and src/app.ts both sit one level below the package root.
const PUBLIC = relative(process.cwd(), resolve(import.meta.dirname, "../public")) || ".";

export function createApp() {
  const app = new Hono<AppEnv>();

  app.use(async (c, next) => {
    const started = Date.now();
    await next();
    if (c.req.path !== "/health")
      log.info({ method: c.req.method, path: c.req.path, status: c.res.status, ms: Date.now() - started }, "request");
  });
  app.use(bodyLimit({ maxSize: 2_000_000, onError: (c) => c.json({ error: "Request too large" }, 413) }));

  app.get("/health", async (c) => {
    try {
      await db().execute(sql`select 1`);
      return c.json({ status: "ok" });
    } catch {
      return c.json({ status: "database unavailable" }, 503);
    }
  });

  app.use("/jira/*", forgeAuth("jira"));
  app.route("/jira/a2a", a2a);
  app.route("/jira/events", jiraEvents);
  app.route("/jira/panel", panel);
  app.route("/jira/admin", admin);
  app.route("/jira/mcp", mcp);

  app.use("/bitbucket/*", forgeAuth("bitbucket"));
  app.route("/bitbucket/events", bitbucketEvents);
  app.route("/bitbucket/page", workspacePage);

  const site = existsSync(PUBLIC);
  if (site) {
    app.use(compress());
    app.use(secureHeaders({ xFrameOptions: "DENY", referrerPolicy: "strict-origin-when-cross-origin" }));
  }
  app.get("/sample", (c) => c.redirect("/sample/", 301));
  app.route("/sample/", samplePages);
  if (site) {
    app.use(
      serveStatic({
        root: PUBLIC,
        // File names under /assets carry a hash of their content, so a browser never needs to ask twice.
        onFound: (path, c) =>
          c.header("Cache-Control", path.includes("/assets/") ? "public, max-age=31536000, immutable" : "no-cache"),
      }),
    );
  }

  const missing = resolve(PUBLIC, "404.html");
  const page = existsSync(missing) ? readFileSync(missing, "utf8") : undefined;
  app.notFound((c) =>
    page && c.req.header("accept")?.includes("text/html") ? c.html(page, 404) : c.json({ error: "Not found" }, 404),
  );
  app.onError((error, c) => {
    if (error instanceof UserError) return c.json({ error: error.message }, error.status);
    if (error instanceof TokenUnavailableError) return c.json({ error: error.message }, 409);
    if (error instanceof ZodError) return c.json({ error: "The request was not understood. Reload the page." }, 400);
    log.error({ path: c.req.path, err: error.stack }, "request failed");
    if (error instanceof ApiError)
      return c.json(
        {
          error:
            error.status === 401
              ? `${error.service} did not accept the Atlassian sign-in Traceline was given. After a password change this clears within a few hours. Try again later.`
              : error.status === 403
                ? `${error.service} refused access.`
                : `${error.service} did not respond correctly. Try again.`,
        },
        502,
      );
    return c.json({ error: "Something went wrong in Traceline. Try again." }, 500);
  });
  return app;
}
