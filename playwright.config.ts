import { defineConfig, devices } from "@playwright/test";

const PORT = 4321;

// Browser smoke tests for the site's hand-written scripts (newsletter form,
// keyboard shortcuts, table of contents, carousel), plus accessibility and
// SEO audits of every page in the sitemap (audit.spec.ts). They run against
// `astro preview`, which serves the production build in workerd, so run
// `pnpm build` first.
export default defineConfig({
   testDir: "e2e",
   forbidOnly: !!process.env.CI,
   retries: process.env.CI ? 1 : 0,
   reporter: process.env.CI ? [["github"], ["list"]] : "list",
   use: {
      baseURL: `http://localhost:${PORT}`,
      trace: "retain-on-failure",
   },
   projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
   webServer: {
      // --ignore-lock keeps the server in the foreground even when Astro
      // detects a coding agent, which it would otherwise background.
      command: `pnpm preview --port ${PORT} --ignore-lock`,
      url: `http://localhost:${PORT}`,
      reuseExistingServer: !process.env.CI,
   },
});
