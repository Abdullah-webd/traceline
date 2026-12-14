import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { defineConfig } from "vite";

const root = resolve(import.meta.dirname, "src");
const part = (name: string) => readFileSync(resolve(root, `parts/${name}.html`), "utf8");
const email = process.env.SUPPORT_EMAIL;

/** The public pages. The engine serves the result, so there is one deployment and one address. */
export default defineConfig({
  root,
  publicDir: resolve(import.meta.dirname, "public"),
  plugins: [
    {
      name: "parts",
      transformIndexHtml: {
        order: "pre",
        handler: (html, { path }) =>
          html
            .replace("<!-- head -->", part("head"))
            .replace("<!-- header -->", () =>
              part("header").replace(`href="${path.replace("index.html", "")}" data-nav`, '$& aria-current="page"'),
            )
            .replace("<!-- footer -->", part("footer"))
            .replaceAll("<!-- contact -->", part(email ? "contact" : "contact-none"))
            .replaceAll("%EMAIL%", email ?? ""),
      },
    },
  ],
  build: {
    outDir: resolve(import.meta.dirname, "../../services/engine/public"),
    emptyOutDir: true,
    rolldownOptions: {
      input: ["index.html", "setup/index.html", "support/index.html", "privacy/index.html", "404.html"].map((f) =>
        resolve(root, f),
      ),
    },
  },
});
