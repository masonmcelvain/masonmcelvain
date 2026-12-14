import type { APIRoute } from "astro";

// Newsletter emails sent while the site ran on Next.js/Vercel embed images
// as /_next/image?url=<encoded R2 URL>&w=1200&q=75. Those emails live in
// inboxes forever, so this permanently redirects each one to a Cloudflare
// Image Transformations URL for the same R2 original.
//
// Astro ignores page files and folders that start with "_", so this is a
// dynamic segment that only answers for "_next".

export const prerender = false;

const SITE_ORIGIN = "https://masonmcelvain.com";
const MEDIA_HOST = "media.masonmcelvain.com";
// The same shape next.config.mjs allowed: /blog/<seg>/<seg>[/<seg>], where a
// segment is [A-Za-z0-9._-] characters or %20. Keeps this from being an open
// redirect or a way to transform arbitrary images.
const SEGMENT = "(?:[A-Za-z0-9._-]|%20)+";
const MEDIA_PATH = new RegExp(`^/blog(?:/${SEGMENT}){2,3}$`);
// Next.js's default deviceSizes, the only widths its optimizer accepted.
const ALLOWED_WIDTHS = [640, 750, 828, 1080, 1200, 1920, 2048, 3840];
// Set to false to redirect to the untransformed R2 object instead, e.g. if
// Image Transformations is ever turned off on the zone.
const USE_TRANSFORMATIONS = true;

const notFound = () => new Response("Not found", { status: 404 });

export const GET: APIRoute = ({ params, url }) => {
   if (params.legacyPrefix !== "_next") {
      return notFound();
   }

   let source: URL;
   try {
      source = new URL(url.searchParams.get("url") ?? "");
   } catch {
      return notFound();
   }
   if (
      source.protocol !== "https:" ||
      source.hostname !== MEDIA_HOST ||
      source.port ||
      source.search ||
      source.hash ||
      !MEDIA_PATH.test(source.pathname)
   ) {
      return notFound();
   }

   const requestedWidth = Number(url.searchParams.get("w"));
   const width = ALLOWED_WIDTHS.includes(requestedWidth)
      ? requestedWidth
      : 1200;
   const requestedQuality = Number(url.searchParams.get("q"));
   const quality =
      Number.isInteger(requestedQuality) &&
      requestedQuality >= 1 &&
      requestedQuality <= 100
         ? requestedQuality
         : 75;

   const location = USE_TRANSFORMATIONS
      ? `${SITE_ORIGIN}/cdn-cgi/image/width=${width},quality=${quality},fit=scale-down/${source.href}`
      : source.href;

   return new Response(null, {
      status: 301,
      headers: {
         Location: location,
         // Cloudflare's asset router guards /_next/image against abuse: unless
         // the request is a browser image fetch, it returns 403 for any Worker
         // response whose content type isn't image/* or text/plain. Email
         // clients and their image proxies don't send `Sec-Fetch-Dest: image`.
         "Content-Type": "text/plain",
         "Cache-Control": "public, max-age=31536000, immutable",
      },
   });
};
