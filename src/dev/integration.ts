import { createReadStream } from "node:fs";
import fs from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
import type { AstroIntegration } from "astro";
import sharp from "sharp";

/**
 * Dev-only pages for checking media quality by eye. Nothing here is built:
 * the page is only injected under `astro dev`, and the middleware runs in the
 * Vite dev server (Node), where it can read the media/ originals.
 *
 *   /dev/media                          the default samples
 *   /dev/media?src=/blog/x/y.jpg&src=…  any post images or videos
 */
export function devMediaPages(): AstroIntegration {
   return {
      name: "dev-media-pages",
      hooks: {
         "astro:config:setup": ({ command, injectRoute }) => {
            if (command !== "dev") return;
            injectRoute({
               pattern: "/dev/media",
               entrypoint: "./src/dev/media.astro",
               prerender: false,
            });
         },
         "astro:server:setup": ({ server }) => {
            server.middlewares.use("/dev/media/original", (req, res) =>
               handle(res, () => serveOriginal(req, res)),
            );
            server.middlewares.use("/dev/media/encode", (req, res) =>
               handle(res, () => serveLocalEncode(req, res)),
            );
         },
      },
   };
}

const ROOT = path.resolve(import.meta.dirname, "../..");
const MEDIA_DIR = path.join(ROOT, "media");
const ENCODE_DIR = path.join(ROOT, ".tmp/media/out");
const ORIGIN = "https://media.masonmcelvain.com";
const VIDEO_EXTENSIONS = new Set([".mp4", ".mov", ".m4v"]);
const VIDEO_TYPES: Record<string, string> = {
   ".mp4": "video/mp4",
   ".m4v": "video/mp4",
   ".mov": "video/quicktime",
};

/**
 * The original of a post image or video, or with ?w= an image resized to
 * that width as a lossless PNG. That's the reference the served AVIF/WebP is
 * judged against: the same pixels, minus the lossy encode.
 *
 * Looks in media/ first, so pipeline media is compared with the camera
 * original and not with the JPEG on R2. Anything else comes from R2.
 */
async function serveOriginal(req: IncomingMessage, res: ServerResponse) {
   const url = new URL(req.url ?? "", "http://localhost");
   const src = url.searchParams.get("src") ?? "";
   const width = Number(url.searchParams.get("w")) || undefined;
   const local = await findLocalOriginal(src);

   if (!width) {
      if (local) return sendFile(req, res, local);
      res.writeHead(302, { Location: r2Url(src) }).end();
      return;
   }
   const input = local ?? (await download(r2Url(src)));
   const png = await memo(`${src}@${width}`, () =>
      sharp(input)
         .rotate()
         .resize({ width, withoutEnlargement: true })
         .keepIccProfile()
         .png({ compressionLevel: 1 })
         .toBuffer(),
   );
   res.writeHead(200, {
      "Content-Type": "image/png",
      "Content-Length": png.length,
      "Cache-Control": "no-store",
   }).end(png);
}

/**
 * The newest local encode of a video from `pnpm media <dir> --no-upload`,
 * for checking a video before it's uploaded.
 */
async function serveLocalEncode(req: IncomingMessage, res: ServerResponse) {
   const src = new URL(req.url ?? "", "http://localhost").searchParams.get(
      "src",
   );
   const key = toKey(src ?? "");
   const dir = path.join(ENCODE_DIR, path.dirname(key));
   const name = path.basename(key, path.extname(key));
   const encodes = await Promise.all(
      (await fs.readdir(dir).catch(() => []))
         .filter((f) => f.startsWith(`${name}.`) && f.endsWith(".h264.mp4"))
         .map(async (f) => {
            const file = path.join(dir, f);
            return { file, mtime: (await fs.stat(file)).mtimeMs };
         }),
   );
   const newest = encodes.sort((a, b) => b.mtime - a.mtime)[0];
   if (!newest) {
      res.writeHead(404).end();
      return;
   }
   await sendFile(req, res, newest.file);
}

/** "/blog/x/y.mp4" → "blog/x/y.mp4", refusing anything outside blog/. */
function toKey(src: string) {
   const key = path.posix.normalize(src.replace(/^\//, ""));
   if (!key.startsWith("blog/")) throw new HttpError(400, `Bad src: ${src}`);
   return key;
}

function r2Url(src: string) {
   return new URL(toKey(src), ORIGIN).href;
}

/**
 * media/<key>, matching any video extension for a video key, since the
 * manifest says .mp4 for an original that may be a .MOV.
 */
async function findLocalOriginal(src: string) {
   const key = toKey(src);
   const file = path.join(MEDIA_DIR, key);
   const ext = path.extname(key).toLowerCase();
   if (!VIDEO_EXTENSIONS.has(ext)) {
      return (await exists(file)) ? file : undefined;
   }
   const dir = path.dirname(file);
   const name = path.basename(file, path.extname(file));
   const match = (await fs.readdir(dir).catch(() => [])).find(
      (f) =>
         path.basename(f, path.extname(f)) === name &&
         VIDEO_EXTENSIONS.has(path.extname(f).toLowerCase()),
   );
   return match ? path.join(dir, match) : undefined;
}

/** Sends a file with Range support, which Safari needs to play video. */
async function sendFile(
   req: IncomingMessage,
   res: ServerResponse,
   file: string,
) {
   const { size } = await fs.stat(file);
   const type =
      VIDEO_TYPES[path.extname(file).toLowerCase()] ??
      "application/octet-stream";
   const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range ?? "");
   const headers = {
      "Content-Type": type,
      "Accept-Ranges": "bytes",
      "Cache-Control": "no-store",
   };
   if (!range || (!range[1] && !range[2])) {
      res.writeHead(200, { ...headers, "Content-Length": size });
      createReadStream(file).pipe(res);
      return;
   }
   const start = range[1]
      ? Number(range[1])
      : Math.max(0, size - Number(range[2]));
   const end =
      range[1] && range[2] ? Math.min(Number(range[2]), size - 1) : size - 1;
   if (start >= size || start > end) {
      res.writeHead(416, { "Content-Range": `bytes */${size}` }).end();
      return;
   }
   res.writeHead(206, {
      ...headers,
      "Content-Length": end - start + 1,
      "Content-Range": `bytes ${start}-${end}/${size}`,
   });
   createReadStream(file, { start, end }).pipe(res);
}

const cache = new Map<string, Promise<Buffer>>();
function memo(key: string, make: () => Promise<Buffer>) {
   if (!cache.has(key)) {
      const made = make();
      made.catch(() => cache.delete(key));
      cache.set(key, made);
   }
   return cache.get(key)!;
}

function download(url: string) {
   return memo(url, async () => {
      const response = await fetch(url);
      if (!response.ok) {
         throw new HttpError(response.status, `${url}: ${response.status}`);
      }
      return Buffer.from(await response.arrayBuffer());
   });
}

class HttpError extends Error {
   constructor(
      readonly status: number,
      message: string,
   ) {
      super(message);
   }
}

async function handle(res: ServerResponse, serve: () => Promise<void>) {
   try {
      await serve();
   } catch (error) {
      const status = error instanceof HttpError ? error.status : 500;
      if (!res.headersSent) res.writeHead(status);
      res.end(String(error));
   }
}

async function exists(file: string) {
   return fs.access(file).then(
      () => true,
      () => false,
   );
}
