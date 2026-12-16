// @ts-check
import cloudflare from "@astrojs/cloudflare";
import mdx from "@astrojs/mdx";
import sitemap from "@astrojs/sitemap";
import { sentryAstro as sentry } from "@sentry/astro/integration";
import tailwindcss from "@tailwindcss/vite";
import {
   defineConfig,
   envField,
   fontProviders,
   sharpImageService,
} from "astro/config";

// Unicode range of Fontsource's latin subset, the only one served. The site's
// text is English; the rest (emoji, arrows) is outside every subset and comes
// from system fonts anyway. With one file per font, preloading is exact.
const LATIN =
   "U+0000-00FF,U+0131,U+0152-0153,U+02BB-02BC,U+02C6,U+02DA,U+02DC,U+0304,U+0308,U+0329,U+2000-206F,U+20AC,U+2122,U+2191,U+2193,U+2212,U+2215,U+FEFF,U+FFFD";

/**
 * The latin file of a Fontsource package, as a local font variant. `src` takes
 * a package import, so fonts come from node_modules and builds need no network.
 * @param {string} pkg Fontsource package name
 * @param {string} weight Weight, or range for variable fonts
 * @param {string} file File name in the package's files/ folder
 */
function fontsourceLatin(pkg, weight, file) {
   return {
      src: /** @type {[string]} */ ([`${pkg}/files/${file}`]),
      weight,
      style: /** @type {"normal"} */ ("normal"),
      unicodeRange: /** @type {[string]} */ ([LATIN]),
   };
}

export default defineConfig({
   site: "https://masonmcelvain.com",
   // Keep the extensionless, slash-free URLs the Next.js site used
   // (/blog/summer-26). Workers static assets serve /x from x.html.
   trailingSlash: "never",
   build: { format: "file" },
   prefetch: { prefetchAll: true },
   security: {
      // Astro adds a CSP <meta> to every page, with hashes for the scripts
      // and styles it renders. Everything else is served from this origin,
      // except post videos, which stream from R2.
      csp: {
         directives: [
            "default-src 'self'",
            "media-src 'self' https://media.masonmcelvain.com",
            "object-src 'none'",
            "base-uri 'self'",
            "form-action 'self'",
         ],
         styleDirective: {
            resources: [
               { resource: "'self'", kind: "element" },
               // Inline style attributes: aspect ratios, the site logo and
               // the social icon colors.
               { resource: "'unsafe-inline'", kind: "attribute" },
            ],
         },
      },
   },
   adapter: cloudflare({
      // Every page is prerendered, so optimize images with Sharp at build
      // time. Sharp can't run inside Workers, and nothing optimizes images
      // at runtime.
      imageService: "compile",
   }),
   // Nothing uses sessions; skip provisioning a KV namespace for them.
   session: false,
   markdown: {
      // No post has a code block, and Shiki's inline styles would break the
      // CSP. Use Prism if posts ever need highlighting.
      syntaxHighlight: false,
   },
   integrations: [
      mdx(),
      sitemap(),
      sentry({
         org: "masonmcelvain",
         project: "masonmcelvain",
         authToken: process.env.SENTRY_AUTH_TOKEN,
         telemetry: false,
         // Server errors only. The browser SDK would add ~30 KB (gzipped) to
         // every page of a static blog that has little to go wrong client-side.
         enabled: { client: false, server: true },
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
            variants: [
               fontsourceLatin(
                  "@fontsource-variable/hanken-grotesk",
                  "100 900",
                  "hanken-grotesk-latin-wght-normal.woff2",
               ),
            ],
         },
      },
      {
         provider: fontProviders.local(),
         name: "Bricolage Grotesque",
         cssVariable: "--font-bricolage",
         fallbacks: ["ui-sans-serif", "system-ui", "sans-serif"],
         options: {
            variants: [
               fontsourceLatin(
                  "@fontsource-variable/bricolage-grotesque",
                  "200 800",
                  "bricolage-grotesque-latin-wght-normal.woff2",
               ),
            ],
         },
      },
      {
         provider: fontProviders.local(),
         name: "Space Mono",
         cssVariable: "--font-space-mono",
         fallbacks: ["ui-monospace", "monospace"],
         options: {
            variants: [
               fontsourceLatin(
                  "@fontsource/space-mono",
                  "400",
                  "space-mono-latin-400-normal.woff2",
               ),
               fontsourceLatin(
                  "@fontsource/space-mono",
                  "700",
                  "space-mono-latin-700-normal.woff2",
               ),
            ],
         },
      },
   ],
   vite: {
      plugins: [tailwindcss()],
   },
   image: {
      // Encoder defaults for every image that sets no `quality`. AVIF q60
      // looks about as close to the source as WebP q80 and is 20–35% smaller
      // (#1434). Effort 2 gives the same size as Sharp's default of 4 in a
      // fraction of the time.
      //
      // Astro's cache keys and output file names don't include these
      // options. After changing them, clear node_modules/.astro so cached
      // files are re-encoded, and expect browsers to keep the old files under
      // the old names (they're served as immutable).
      service: sharpImageService({
         webp: { quality: 80 },
         avif: { quality: 60, effort: 2 },
      }),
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
