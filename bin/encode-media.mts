/**
 * Encodes the videos in posts for the web, uploads them to R2 and records them
 * in src/data/media.json, which VideoWithCaption renders from.
 *
 *    pnpm media:encode                   every video not in the manifest yet
 *    pnpm media:encode <src>...          just these, e.g. /blog/fall-26/rafting.mp4
 *    pnpm media:encode --force <src>     encode again even if it's there
 *    pnpm media:encode --dry-run <src>   encode and report, but upload nothing
 *    pnpm media:encode --poster-at 2.5   take the poster frame 2.5 s in
 *
 * Each video gets AV1 and H.264 at up to 1080p, plus a 720p H.264 for small
 * phones. Each one uses the highest CRF (the smallest file) that still scores
 * VMAF ≥ 95 on average and ≥ 90 on the worst 1% of frames, so a hard clip
 * gets more bits and an easy one fewer. The original stays where it is: old
 * newsletters link to it.
 *
 * Needs an ffmpeg built with libvmaf and libsvtav1 (Homebrew's has both; set
 * FFMPEG and FFPROBE to use another), and R2 S3 credentials in .env.local:
 * AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY and CLOUDFLARE_ACCOUNT_ID.
 */
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { createWriteStream } from "node:fs";
import {
   mkdir,
   readFile,
   readdir,
   rename,
   rm,
   stat,
   writeFile,
} from "node:fs/promises";
import { availableParallelism } from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream } from "node:stream/web";
import { parseArgs, promisify } from "node:util";
import { AwsClient } from "aws4fetch";
import {
   mediaUrl,
   type EncodedVideo,
   type MediaManifest,
   type VideoSource,
} from "@/lib/media";

const run = promisify(execFile);

const FFMPEG = process.env.FFMPEG ?? "ffmpeg";
const FFPROBE = process.env.FFPROBE ?? "ffprobe";
const BUCKET = "masonmcelvain-media";
const MANIFEST = "src/data/media.json";
const POSTS = "src/content/posts";
const CACHE = "node_modules/.cache/encode-media";
const THREADS = availableParallelism();

// Every file uploaded here is named by its content, so it never changes.
const CACHE_CONTROL = "public, max-age=31536000, immutable";

const VMAF_MEAN = 95;
const VMAF_P1 = 90;
const AUDIO_BITRATE = "96k";

type Variant = {
   name: string;
   codec: "av1" | "h264";
   /** The video's shorter side is scaled down to this, never up. */
   shortSide: number;
   /** The CRFs to search, best quality first. */
   crf: [number, number];
   media?: string;
};

// In the order browsers should try them. Browsers that report AV1 support
// take the first. Safari only does so with hardware decoding, so older
// iPhones fall through to H.264.
const VARIANTS: Variant[] = [
   { name: "av1", codec: "av1", shortSide: 1080, crf: [20, 55] },
   {
      name: "720.h264",
      codec: "h264",
      shortSide: 720,
      crf: [16, 32],
      media: "(max-width: 480px)",
   },
   { name: "h264", codec: "h264", shortSide: 1080, crf: [16, 32] },
];

type Probe = {
   width: number;
   height: number;
   duration: number;
   hasAudio: boolean;
   transfer?: string;
};

type Score = { mean: number; p1: number };

type Trial = { crf: number; file: string; bytes: number; score: Score };

async function main() {
   const { values, positionals } = parseArgs({
      allowPositionals: true,
      options: {
         force: { type: "boolean", default: false },
         "dry-run": { type: "boolean", default: false },
         "poster-at": { type: "string", default: "0" },
      },
   });
   const dryRun = values["dry-run"];
   const posterAt = Number(values["poster-at"]);
   if (!Number.isFinite(posterAt) || posterAt < 0) {
      throw new Error(`--poster-at must be a number of seconds`);
   }

   await checkFfmpeg();
   const upload = dryRun ? undefined : r2Uploader();

   const manifest = await readManifest();
   const videos = await videosInPosts();
   const requested = positionals.length ? positionals : [...videos.keys()];
   const todo = requested.filter((src) => {
      if (!videos.has(src)) {
         throw new Error(
            `${src} isn't the src of a VideoWithCaption in a post`,
         );
      }
      return values.force || !manifest[src];
   });
   if (!todo.length) {
      console.log("Every video is already encoded. Use --force to redo one.");
      return;
   }

   for (const [i, src] of todo.entries()) {
      console.log(`\n[${i + 1}/${todo.length}] ${src}`);
      const entry = await encodeVideo(src, {
         muted: videos.get(src)!.muted,
         posterAt,
         upload,
      });
      if (dryRun) continue;
      // Save after each video, so a stopped run keeps what it finished.
      manifest[src] = entry;
      await writeManifest(manifest);
   }
   if (dryRun) console.log("\nDry run: nothing was uploaded or recorded.");
}

async function encodeVideo(
   src: string,
   options: {
      muted: boolean;
      posterAt: number;
      upload?: (file: string, key: string, type: string) => Promise<void>;
   },
): Promise<EncodedVideo> {
   const source = await download(src);
   const probe = await probeVideo(source);
   if (probe.transfer === "smpte2084" || probe.transfer === "arib-std-b67") {
      throw new Error(
         `${src} is HDR. Tonemap it to SDR with bin/r2-upload-videos.sh first.`,
      );
   }
   const withAudio = probe.hasAudio && !options.muted;
   const work = path.join(CACHE, "work", src);
   await rm(work, { recursive: true, force: true });
   await mkdir(work, { recursive: true });

   const top = fit(probe, 1080);
   const sources: VideoSource[] = [];
   for (const variant of VARIANTS) {
      const size = fit(probe, variant.shortSide);
      // A small original doesn't need a separate small copy.
      if (variant.shortSide < 1080 && size.width === top.width) continue;

      const best = await searchCrf(source, work, variant, size);
      const file = path.join(work, `${variant.name}.mp4`);
      await muxAudio(best.file, source, file, variant.codec, withAudio);
      const bytes = (await stat(file)).size;
      const key = hashedKey(src, variant.name, "mp4", await readFile(file));
      const type = `video/mp4; codecs="${await codecs(file, withAudio)}"`;
      await options.upload?.(file, key, type);
      console.log(
         `  ${variant.name}: CRF ${best.crf}, ${mb(bytes)}, ` +
            `VMAF ${best.score.mean.toFixed(1)} (1%: ${best.score.p1.toFixed(1)})`,
      );
      sources.push({
         src: `/${key}`,
         type,
         ...(variant.media && { media: variant.media }),
         ...size,
         bytes,
         crf: best.crf,
         vmaf: {
            mean: round(best.score.mean, 2),
            p1: round(best.score.p1, 2),
         },
      });
   }

   const posterFile = path.join(work, "poster.jpg");
   await extractPoster(source, posterFile, top, options.posterAt);
   const posterKey = hashedKey(
      src,
      "poster",
      "jpg",
      await readFile(posterFile),
   );
   await options.upload?.(posterFile, posterKey, "image/jpeg");
   console.log(`  poster: ${options.posterAt} s in`);

   const original = (await stat(source)).size;
   const smallest = Math.min(...sources.map((s) => s.bytes));
   console.log(`  original ${mb(original)} → ${mb(smallest)} smallest`);

   await rm(work, { recursive: true, force: true });
   return {
      ...top,
      duration: round(probe.duration, 3),
      poster: `/${posterKey}`,
      sources,
   };
}

/**
 * Finds the highest CRF that passes the VMAF targets. Quality falls as CRF
 * rises, so this is a binary search; only the passing file is kept.
 */
async function searchCrf(
   source: string,
   work: string,
   variant: Variant,
   size: Size,
): Promise<Trial> {
   let [lo, hi] = variant.crf;
   const trials = new Map<number, Trial>();
   const tryCrf = async (crf: number) => {
      const file = path.join(work, `${variant.name}.crf${crf}.mp4`);
      await encodeVideoTrack(source, file, variant.codec, crf, size);
      const score = await vmaf(file, source, size);
      const trial = { crf, file, bytes: (await stat(file)).size, score };
      trials.set(crf, trial);
      console.log(
         `    ${variant.name} CRF ${crf}: ${mb(trial.bytes)}, ` +
            `VMAF ${score.mean.toFixed(2)} (1%: ${score.p1.toFixed(2)})`,
      );
      return trial;
   };

   let best: Trial | undefined;
   while (lo <= hi) {
      const mid = Math.floor((lo + hi) / 2);
      const trial = await tryCrf(mid);
      if (passes(trial.score)) {
         best = trial;
         lo = mid + 1;
      } else {
         hi = mid - 1;
      }
   }
   if (!best) {
      const crf = variant.crf[0];
      best = trials.get(crf) ?? (await tryCrf(crf));
      console.warn(
         `  ⚠ ${variant.name} misses the VMAF target even at CRF ${crf}; using it anyway`,
      );
   }
   for (const trial of trials.values()) {
      if (trial !== best) await rm(trial.file, { force: true });
   }
   return best;
}

function passes(score: Score) {
   return score.mean >= VMAF_MEAN && score.p1 >= VMAF_P1;
}

type Size = { width: number; height: number };

/** Scales the shorter side down to `shortSide`, keeping both sides even. */
function fit(probe: Size, shortSide: number): Size {
   const scale = Math.min(1, shortSide / Math.min(probe.width, probe.height));
   const even = (n: number) => Math.max(2, Math.round((n * scale) / 2) * 2);
   return { width: even(probe.width), height: even(probe.height) };
}

/** Encodes the picture only. Audio is added once, to the chosen file. */
async function encodeVideoTrack(
   source: string,
   out: string,
   codec: Variant["codec"],
   crf: number,
   size: Size,
) {
   const scale = `scale=${size.width}:${size.height}:flags=lanczos`;
   const args =
      codec === "av1"
         ? // 10-bit AV1 bands less in gradients at the same size.
           ["-c:v", "libsvtav1", "-preset", "6", "-crf", `${crf}`]
         : [
              "-c:v",
              "libx264",
              "-preset",
              "slow",
              "-crf",
              `${crf}`,
              "-profile:v",
              "high",
           ];
   const pixFmt = codec === "av1" ? "yuv420p10le" : "yuv420p";
   await ffmpeg([
      "-i",
      source,
      "-map",
      "0:v:0",
      "-vf",
      `${scale},format=${pixFmt}`,
      ...args,
      "-an",
      out,
   ]);
}

/**
 * Scores an encode against the original scaled to the same size, the way the
 * VMAF model expects. Returns the mean and the 1st percentile over frames.
 */
async function vmaf(file: string, source: string, size: Size): Promise<Score> {
   const log = `${file}.vmaf.json`;
   await ffmpeg([
      "-i",
      file,
      "-i",
      source,
      "-lavfi",
      `[0:v]setpts=PTS-STARTPTS,format=yuv420p[dist];` +
         `[1:v]scale=${size.width}:${size.height}:flags=bicubic,setpts=PTS-STARTPTS,format=yuv420p[ref];` +
         `[dist][ref]libvmaf=log_fmt=json:log_path=${log}:n_threads=${THREADS}`,
      "-f",
      "null",
      "-",
   ]);
   const result = JSON.parse(await readFile(log, "utf8")) as {
      frames: { metrics: { vmaf: number } }[];
   };
   await rm(log, { force: true });
   const scores = result.frames
      .map((f) => f.metrics.vmaf)
      .sort((a, b) => a - b);
   if (!scores.length) throw new Error(`VMAF scored no frames of ${file}`);
   const mean = scores.reduce((sum, s) => sum + s, 0) / scores.length;
   const p1 = scores[Math.floor((scores.length - 1) * 0.01)];
   return { mean, p1 };
}

/** Adds the audio track (or not), and moves the index up front to stream. */
async function muxAudio(
   video: string,
   source: string,
   out: string,
   codec: Variant["codec"],
   withAudio: boolean,
) {
   const audio = withAudio
      ? [
           "-map",
           "1:a:0",
           // Browsers that decode AV1 also decode Opus.
           ...(codec === "av1" ? ["-c:a", "libopus"] : ["-c:a", "aac"]),
           "-b:a",
           AUDIO_BITRATE,
        ]
      : [];
   await ffmpeg([
      "-i",
      video,
      "-i",
      source,
      "-map",
      "0:v:0",
      "-c:v",
      "copy",
      ...audio,
      "-movflags",
      "+faststart",
      out,
   ]);
}

async function extractPoster(
   source: string,
   out: string,
   size: Size,
   at: number,
) {
   await ffmpeg([
      "-ss",
      `${at}`,
      "-i",
      source,
      "-frames:v",
      "1",
      "-vf",
      `scale=${size.width}:${size.height}:flags=lanczos`,
      // Near-lossless: the site re-encodes it to AVIF and WebP at build time.
      "-q:v",
      "2",
      out,
   ]);
}

/** The RFC 6381 codecs string, read back from the file. */
async function codecs(file: string, withAudio: boolean) {
   const { streams } = await ffprobeJson(file, [
      "-show_entries",
      "stream=codec_type,codec_name,profile,level,pix_fmt",
   ]);
   const video = streams.find((s) => s.codec_type === "video")!;
   let videoCodec: string;
   if (video.codec_name === "av1") {
      // av01.<profile>.<level><tier>.<bit depth>; profile 0 is Main.
      if (video.profile !== "Main") {
         throw new Error(`Unexpected AV1 profile ${video.profile}`);
      }
      const depth = video.pix_fmt?.includes("10") ? "10" : "08";
      videoCodec = `av01.0.${String(video.level).padStart(2, "0")}M.${depth}`;
   } else if (video.codec_name === "h264") {
      // avc1.<profile_idc><constraint flags><level_idc>; High is 0x64.
      if (video.profile !== "High") {
         throw new Error(`Unexpected H.264 profile ${video.profile}`);
      }
      videoCodec = `avc1.6400${Number(video.level).toString(16).padStart(2, "0")}`;
   } else {
      throw new Error(`Unexpected codec ${video.codec_name}`);
   }
   if (!withAudio) return videoCodec;
   const audio = streams.find((s) => s.codec_type === "audio")!;
   return `${videoCodec}, ${audio.codec_name === "opus" ? "opus" : "mp4a.40.2"}`;
}

async function probeVideo(file: string): Promise<Probe> {
   const { streams, format } = await ffprobeJson(file, [
      "-show_entries",
      "stream=codec_type,width,height,color_transfer:stream_side_data=rotation:format=duration",
   ]);
   const video = streams.find((s) => s.codec_type === "video");
   if (!video?.width || !video.height) throw new Error(`${file} has no video`);
   // Phones sometimes store portrait video sideways with a rotation flag.
   // ffmpeg applies it when decoding, so swap the probed sides to match.
   const rotation = Math.abs(
      Number(
         video.side_data_list?.find((d) => d.rotation != null)?.rotation ?? 0,
      ),
   );
   const sideways = rotation % 180 === 90;
   return {
      width: sideways ? video.height : video.width,
      height: sideways ? video.width : video.height,
      duration: Number(format?.duration),
      hasAudio: streams.some((s) => s.codec_type === "audio"),
      transfer: video.color_transfer,
   };
}

type ProbeStream = {
   codec_type?: string;
   codec_name?: string;
   profile?: string;
   level?: number;
   pix_fmt?: string;
   width?: number;
   height?: number;
   color_transfer?: string;
   side_data_list?: { rotation?: number }[];
};

async function ffprobeJson(file: string, args: string[]) {
   const { stdout } = await run(FFPROBE, [
      "-v",
      "error",
      ...args,
      "-of",
      "json",
      file,
   ]);
   return JSON.parse(stdout) as {
      streams: ProbeStream[];
      format?: { duration?: string };
   };
}

async function ffmpeg(args: string[]) {
   await run(
      FFMPEG,
      ["-nostdin", "-hide_banner", "-v", "error", "-y", ...args],
      {
         maxBuffer: 64 * 1024 * 1024,
      },
   );
}

async function checkFfmpeg() {
   const { stdout: filters } = await run(FFMPEG, ["-hide_banner", "-filters"]);
   const { stdout: encoders } = await run(FFMPEG, [
      "-hide_banner",
      "-encoders",
   ]);
   const missing = [
      !/\blibvmaf\b/.test(filters) && "libvmaf",
      !/\blibsvtav1\b/.test(encoders) && "libsvtav1",
      !/\blibx264\b/.test(encoders) && "libx264",
      !/\blibopus\b/.test(encoders) && "libopus",
   ].filter(Boolean);
   if (missing.length) {
      throw new Error(
         `${FFMPEG} was built without ${missing.join(", ")}. ` +
            `Homebrew's ffmpeg has them all, or point FFMPEG and FFPROBE at another build.`,
      );
   }
}

/** Downloads an original from R2 once, and reuses it on later runs. */
async function download(src: string) {
   const file = path.join(CACHE, "sources", src);
   if (await exists(file)) return file;
   await mkdir(path.dirname(file), { recursive: true });
   const response = await fetch(mediaUrl(src));
   if (!response.ok || !response.body) {
      throw new Error(`Couldn't download ${src}: ${response.status}`);
   }
   const partial = `${file}.part`;
   await pipeline(
      Readable.fromWeb(response.body as ReadableStream),
      createWriteStream(partial),
   );
   await rename(partial, file);
   return file;
}

/** `blog/post/clip.<variant>.<content hash>.<ext>`, next to the original. */
function hashedKey(src: string, variant: string, ext: string, bytes: Buffer) {
   const hash = createHash("sha256").update(bytes).digest("hex").slice(0, 10);
   const { dir, name } = path.posix.parse(src.replace(/^\//, ""));
   return path.posix.join(dir, `${name}.${variant}.${hash}.${ext}`);
}

/**
 * Uploads through R2's S3 API, which (unlike `cf r2 objects put`) can set
 * Cache-Control on the object. Skips keys that already exist: names are
 * content hashes, so an existing key already holds the same bytes.
 */
function r2Uploader() {
   const accessKeyId = requireEnv("AWS_ACCESS_KEY_ID");
   const secretAccessKey = requireEnv("AWS_SECRET_ACCESS_KEY");
   const accountId = requireEnv("CLOUDFLARE_ACCOUNT_ID");
   const r2 = new AwsClient({
      accessKeyId,
      secretAccessKey,
      service: "s3",
      region: "auto",
   });
   const endpoint = `https://${accountId}.r2.cloudflarestorage.com/${BUCKET}`;

   return async (file: string, key: string, type: string) => {
      const url = `${endpoint}/${key}`;
      const head = await r2.fetch(url, { method: "HEAD" });
      if (head.ok) return;
      const put = await r2.fetch(url, {
         method: "PUT",
         body: await readFile(file),
         headers: { "Content-Type": type, "Cache-Control": CACHE_CONTROL },
      });
      if (!put.ok) {
         throw new Error(
            `Upload of ${key} failed: ${put.status} ${await put.text()}`,
         );
      }
   };
}

/** Each VideoWithCaption in a post, by its src, and whether it's muted. */
async function videosInPosts() {
   const videos = new Map<string, { muted: boolean }>();
   for (const name of (await readdir(POSTS)).sort()) {
      if (!name.endsWith(".mdx")) continue;
      const mdx = await readFile(path.join(POSTS, name), "utf8");
      for (const [tag] of mdx.matchAll(/<VideoWithCaption\b[^>]*>/g)) {
         const src = /\bsrc="([^"]+)"/.exec(tag)?.[1];
         if (!src) throw new Error(`A VideoWithCaption in ${name} has no src`);
         videos.set(src, { muted: /\smuted(?=[\s/>=])/.test(tag) });
      }
   }
   return videos;
}

async function readManifest(): Promise<MediaManifest> {
   return JSON.parse(await readFile(MANIFEST, "utf8")) as MediaManifest;
}

async function writeManifest(manifest: MediaManifest) {
   const sorted = Object.fromEntries(
      Object.entries(manifest).sort(([a], [b]) => a.localeCompare(b)),
   );
   await writeFile(MANIFEST, `${JSON.stringify(sorted, null, 3)}\n`);
}

function requireEnv(name: string) {
   const value = process.env[name];
   if (!value) throw new Error(`Set ${name} in .env.local`);
   return value;
}

async function exists(file: string) {
   return stat(file).then(
      () => true,
      () => false,
   );
}

function mb(bytes: number) {
   return `${(bytes / 1e6).toFixed(1)} MB`;
}

function round(n: number, digits: number) {
   return Number(n.toFixed(digits));
}

main().catch((error: unknown) => {
   console.error(error instanceof Error ? error.message : error);
   process.exit(1);
});
