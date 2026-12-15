// @ts-check
import cloudflare from "@astrojs/cloudflare";
import mdx from "@astrojs/mdx";
import react from "@astrojs/react";
import sitemap from "@astrojs/sitemap";
import { sentryAstro as sentry } from "@sentry/astro/integration";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig, envField } from "astro/config";

export default defineConfig({
   site: "https://masonmcelvain.com",
   // Keep the extensionless, slash-free URLs the Next.js site used
   // (/blog/summer-26). Workers static assets serve /x from x.html.
   trailingSlash: "never",
   build: { format: "file" },
   prefetch: { prefetchAll: true },
   adapter: cloudflare({
      // Every page is prerendered, so optimize images with Sharp at build
      // time. Sharp can't run inside Workers, and nothing optimizes images
      // at runtime.
      imageService: "compile",
   }),
   // Nothing uses sessions; skip provisioning a KV namespace for them.
   session: false,
   integrations: [
      mdx(),
      react(),
      sitemap(),
      sentry({
         org: "masonmcelvain",
         project: "masonmcelvain",
         authToken: process.env.SENTRY_AUTH_TOKEN,
         telemetry: false,
         sourcemaps: {
            // The Cloudflare adapter writes its build output here, not to
            // dist/, where Sentry looks by default.
            assets: [".cloudflare/output/v1/workers/default/**/*"],
            // Keep client maps out of the public static assets.
            filesToDeleteAfterUpload: [
               ".cloudflare/output/v1/workers/default/assets/**/*.map",
            ],
         },
      }),
   ],
   vite: {
      plugins: [tailwindcss()],
   },
   image: {
      // Post images live in R2. Astro downloads and optimizes them at build
      // time; only this host and the blog prefix are allowed.
      remotePatterns: [
         {
            protocol: "https",
            hostname: "media.masonmcelvain.com",
            pathname: "/blog/**",
         },
      ],
   },
   env: {
      schema: {
         RESEND_API_KEY: envField.string({
            context: "server",
            access: "secret",
         }),
         RESEND_AUDIENCE_ID: envField.string({
            context: "server",
            access: "secret",
         }),
         PUBLIC_SENTRY_DSN: envField.string({
            context: "client",
            access: "public",
            optional: true,
         }),
      },
   },
});
