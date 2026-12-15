// @ts-check
import cloudflare from "@astrojs/cloudflare";
import mdx from "@astrojs/mdx";
import sitemap from "@astrojs/sitemap";
import { sentryAstro as sentry } from "@sentry/astro/integration";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig, envField, fontProviders } from "astro/config";

// Unicode ranges of Fontsource's latin and latin-ext subsets. Posts are in
// English, so the Cyrillic and Vietnamese files aren't served.
const LATIN =
   "U+0000-00FF,U+0131,U+0152-0153,U+02BB-02BC,U+02C6,U+02DA,U+02DC,U+0304,U+0308,U+0329,U+2000-206F,U+20AC,U+2122,U+2191,U+2193,U+2212,U+2215,U+FEFF,U+FFFD";
const LATIN_EXT =
   "U+0100-02BA,U+02BD-02C5,U+02C7-02CC,U+02CE-02D7,U+02DD-02FF,U+0304,U+0308,U+0329,U+1D00-1DBF,U+1E00-1E9F,U+1EF2-1EFF,U+2020,U+20A0-20AB,U+20AD-20C0,U+2113,U+2C60-2C7F,U+A720-A7FF";

/**
 * The latin and latin-ext files of a Fontsource package, as local font
 * variants. `src` takes package imports, so fonts come from node_modules and
 * builds need no network.
 * @param {string} pkg Fontsource package name
 * @param {string} weight Weight, or range for variable fonts
 * @param {(subset: string) => string} file File name for a subset
 */
function fontsourceVariants(pkg, weight, file) {
   /** @param {string} subset @param {string} range */
   const variant = (subset, range) => ({
      src: /** @type {[string]} */ ([`${pkg}/files/${file(subset)}`]),
      weight,
      style: /** @type {"normal"} */ ("normal"),
      unicodeRange: /** @type {[string]} */ ([range]),
   });
   /** @type {[ReturnType<typeof variant>, ReturnType<typeof variant>]} */
   const variants = [variant("latin", LATIN), variant("latin-ext", LATIN_EXT)];
   return variants;
}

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
      sitemap(),
      sentry({
         org: "masonmcelvain",
         project: "masonmcelvain",
         authToken: process.env.SENTRY_AUTH_TOKEN,
         telemetry: false,
         // The browser SDK only reports errors: no tracing or session replay
         // code in the bundle every page loads.
         bundleSizeOptimizations: {
            excludeTracing: true,
            excludeReplayIframe: true,
            excludeReplayShadowDom: true,
            excludeReplayWorker: true,
            excludeDebugStatements: true,
         },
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
   // Astro serves the fonts, writes their @font-face rules, and generates
   // metric-matched fallbacks to limit layout shift while they load.
   fonts: [
      {
         provider: fontProviders.local(),
         name: "Hanken Grotesk",
         cssVariable: "--font-hanken",
         fallbacks: ["ui-sans-serif", "system-ui", "sans-serif"],
         options: {
            variants: fontsourceVariants(
               "@fontsource-variable/hanken-grotesk",
               "100 900",
               (subset) => `hanken-grotesk-${subset}-wght-normal.woff2`,
            ),
         },
      },
      {
         provider: fontProviders.local(),
         name: "Bricolage Grotesque",
         cssVariable: "--font-bricolage",
         fallbacks: ["ui-sans-serif", "system-ui", "sans-serif"],
         options: {
            variants: fontsourceVariants(
               "@fontsource-variable/bricolage-grotesque",
               "200 800",
               (subset) => `bricolage-grotesque-${subset}-wght-normal.woff2`,
            ),
         },
      },
      {
         provider: fontProviders.local(),
         name: "Space Mono",
         cssVariable: "--font-space-mono",
         fallbacks: ["ui-monospace", "monospace"],
         options: {
            variants: [
               ...fontsourceVariants(
                  "@fontsource/space-mono",
                  "400",
                  (subset) => `space-mono-${subset}-400-normal.woff2`,
               ),
               ...fontsourceVariants(
                  "@fontsource/space-mono",
                  "700",
                  (subset) => `space-mono-${subset}-700-normal.woff2`,
               ),
            ],
         },
      },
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
