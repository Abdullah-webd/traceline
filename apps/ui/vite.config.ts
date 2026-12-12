import { resolve } from "node:path";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const here = import.meta.dirname;
const app = process.env.APP ?? "panel";
/** Preview builds swap the Forge bridge for one that talks to a local test server. */
const preview = process.env.MODE === "preview";

export default defineConfig({
  root: resolve(here, "src", app),
  // Forge serves each app from a folder it chooses, so every path has to be relative.
  base: "./",
  plugins: [react()],
  resolve: preview ? { alias: { "@forge/bridge": resolve(here, "src/preview/bridge.ts") } } : {},
  build: {
    outDir: preview
      ? resolve(here, "dist", app)
      : resolve(here, `../${app === "workspace" ? "bitbucket" : "jira"}/static/${app}`),
    emptyOutDir: true,
  },
});
