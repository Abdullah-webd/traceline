import { defineConfig } from "@playwright/test";

/** The three app screens, built with a stand-in for the Forge bridge. Tests answer the engine's calls. */
export default defineConfig({
  testDir: "apps/ui/e2e",
  outputDir: ".verify/e2e",
  forbidOnly: Boolean(process.env.CI),
  use: { baseURL: "http://localhost:4179", viewport: { width: 760, height: 1000 }, timezoneId: "UTC" },
  webServer: {
    command: "node ../../../node_modules/vite/bin/vite.js preview --outDir . --port 4179 --strictPort",
    cwd: "apps/ui/dist",
    port: 4179,
    reuseExistingServer: false,
  },
});
