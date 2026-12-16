import { bindings, defineConfig } from "cf/config";

// Cloudflare Workers config, read by the cf CLI and @astrojs/cloudflare.
// Secret values never go here. They're set on the Worker, and locally in
// .dev.vars (gitignored).
export default defineConfig({
   worker: {
      name: "masonmcelvain",
      compatibilityDate: "2026-12-12",
      assets: {
         // Serve /blog/summer-26 from blog/summer-26.html with no trailing
         // slash, matching the URLs the Next.js site used.
         htmlHandling: "auto-trailing-slash",
      },
      // www gets a redirect rule to the apex instead of serving the site.
      domains: ["masonmcelvain.com"],
      // Only the custom domain serves the site.
      workersDev: false,
      // Workers Builds serves branch Previews on workers.dev. This defaults to
      // workersDev, so it has to be set explicitly.
      previewUrls: true,
      env: {
         // Used by the newsletter signup action (src/actions/index.ts).
         RESEND_API_KEY: bindings.secret(),
         RESEND_AUDIENCE_ID: bindings.secret(),
      },
      observability: {
         enabled: true,
         // Groups errors from the subscribe action, including handled ones
         // logged with console.error. Deploying without this turns it off.
         issues: { enabled: true },
      },
   },
});
