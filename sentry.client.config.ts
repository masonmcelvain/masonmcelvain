import * as Sentry from "@sentry/astro";

// Errors only. Tracing every page view of a static blog cost a large share
// of each page's JavaScript; see bundleSizeOptimizations in astro.config.mjs.
Sentry.init({
   dsn: import.meta.env.PUBLIC_SENTRY_DSN,
});
