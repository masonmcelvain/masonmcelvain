import { bindings, defineConfig } from "cf/config";

// Cloudflare Workers config, read by the cf CLI and @astrojs/cloudflare.
// Secret values never go here. They're set on the Worker, and locally in
// .dev.vars (gitignored). See MIGRATION.md.
export default defineConfig({
   worker: {
      name: "masonmcelvain",
      compatibilityDate: "2026-12-12",
      // Sentry's Workers SDK relies on Node's AsyncLocalStorage.
      compatibilityFlags: ["nodejs_compat"],
      assets: {
         // Serve /blog/summer-26 from blog/summer-26.html with no trailing
         // slash, matching the URLs the Next.js site used.
         htmlHandling: "auto-trailing-slash",
      },
      // Cutover step: uncomment once the Worker has been checked on its
      // workers.dev URL. Attaching fails while the Vercel A record exists, so
      // delete it right before deploying (MIGRATION.md, Cutover). www gets a
      // redirect rule to the apex instead of serving the site itself.
      // domains: ["masonmcelvain.com"],
      workersDev: true,
      // Workers Builds serves branch Previews on workers.dev. This defaults to
      // workersDev, so set it explicitly to keep Previews if workers.dev is
      // turned off after the cutover.
      previewUrls: true,
      env: {
         // Used by the newsletter signup action (src/actions/index.ts).
         RESEND_API_KEY: bindings.secret(),
         RESEND_AUDIENCE_ID: bindings.secret(),
      },
      observability: {
         enabled: true,
      },
   },
});
