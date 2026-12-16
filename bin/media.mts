/**
 * The media pipeline. Encodes the originals in media/<dir> for the web,
 * uploads the results to R2 under content-hashed names, and records them in
 * src/data/media.json, keyed by their path under media/ (with .mp4 for every
 * video). MDX refers to that path ("/blog/fall-26/rafting.mp4"), and the
 * components look it up in the manifest.
 *
 *   pnpm media blog/fall-26             encode and upload what's new or changed
 *   pnpm media blog/fall-26 --dry-run   list what would happen
 *   pnpm media blog/fall-26 --no-upload encode into .tmp/media/out to look at
 *
 * Images: auto-rotated, metadata stripped, capped at 2200 px wide. Astro still
 * makes the AVIF/WebP variants at build time.
 *
 * Videos: an AV1 and an H.264 MP4, capped at 1440 px on the short edge, with
 * HDR tone-mapped to SDR. Each variant gets the highest CRF (smallest file)
 * whose full-length VMAF averages MIN_VMAF, with no one-second stretch below
 * MIN_VMAF_WORST_SECOND. The AV1 file is dropped if it isn't smaller than the
 * H.264 one. The poster is the first frame, or <name>.poster.jpeg when that
 * exists.
 *
 * Nothing is ever deleted from R2: sent emails and older deploys may still
 * point at replaced files.
 */
import { execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import sharp from "sharp";
import type {
   ImageEntry,
   MediaManifest,
   VideoEntry,
   VideoVariant,
} from "@/lib/media";

const ROOT = path.resolve(import.meta.dirname, "..");
const MEDIA_DIR = path.join(ROOT, "media");
const MANIFEST_PATH = path.join(ROOT, "src/data/media.json");
const WORK_DIR = path.join(ROOT, ".tmp/media");
const BUCKET = "masonmcelvain-media";

// Bump these when the encode settings below change, so the next run
// re-encodes everything made with the old settings.
const IMAGE_RECIPE = 1;
const VIDEO_RECIPE = 1;

const MAX_IMAGE_WIDTH = 2200; // The widest post image variant we serve.
const MAX_SHORT_EDGE = 1440;
const MIN_VMAF = 96;
// Catches a stretch that visibly falls apart. A per-frame percentile doesn't
// work here: on a 4-second clip the 1st percentile is the second-worst frame,
// and chasing one invisible frame inflated a file past its source's size.
const MIN_VMAF_WORST_SECOND = 92;
const KEYFRAME_SECONDS = 5;
const MAX_CRF_RETRIES = 4;

const IMAGE_TYPES: Record<string, string> = {
   ".jpg": "image/jpeg",
   ".jpeg": "image/jpeg",
   ".png": "image/png",
};
const VIDEO_EXTENSIONS = new Set([".mp4", ".mov", ".m4v"]);
const POSTER_PATTERN = /\.poster\.(jpe?g|png)$/i;

type Codec = {
   name: "av1" | "h264";
   encoder: string;
   pixFmt: string;
   /** ab-av1 crf-search flags beyond the shared ones. */
   searchArgs: string[];
   /** The same settings as ffmpeg output flags. */
   encodeArgs: string[];
   /** How far to lower the CRF when the full encode misses the target. */
   crfStep: number;
   /** SVT-AV1 through ffmpeg only takes whole CRFs. */
   wholeCrf: boolean;
};

const CODECS: Codec[] = [
   {
      name: "av1",
      encoder: "libsvtav1",
      pixFmt: "yuv420p10le",
      searchArgs: ["--preset", "5"],
      encodeArgs: ["-preset", "5"],
      crfStep: 2,
      wholeCrf: true,
   },
   {
      name: "h264",
      encoder: "libx264",
      pixFmt: "yuv420p",
      searchArgs: ["--preset", "slow", "--enc", "profile:v=high"],
      encodeArgs: ["-preset", "slow", "-profile:v", "high"],
      crfStep: 1,
      wholeCrf: false,
   },
];

const run = promisify(execFile);
const MAX_BUFFER = 64 * 1024 * 1024;

type Options = { dryRun: boolean; upload: boolean };

async function main() {
   const args = process.argv.slice(2);
   const dir = args.find((arg) => !arg.startsWith("--"));
   const options: Options = {
      dryRun: args.includes("--dry-run"),
      upload: !args.includes("--no-upload"),
   };
   if (!dir) {
      console.error(
         "Usage: pnpm media <dir under media/> [--dry-run|--no-upload]",
      );
      process.exit(1);
   }
   const root = path.resolve(MEDIA_DIR, dir.replace(/^media\//, ""));
   if (!root.startsWith(MEDIA_DIR + path.sep)) {
      fail(`${dir} must be a folder under media/`);
   }
   await checkTools();

   const files = await listOriginals(root);
   if (files.length === 0) fail(`No images or videos in ${root}`);

   const manifest = await readManifest();
   const keys = new Map<string, string>();
   for (const file of files) {
      const key = manifestKey(file);
      if (keys.has(key))
         fail(`${keys.get(key)} and ${file} both map to ${key}`);
      keys.set(key, file);
   }

   const summary: string[] = [];
   for (const [key, file] of keys) {
      const result = isVideo(file)
         ? await processVideo(file, key, manifest, options)
         : await processImage(file, key, manifest, options);
      summary.push(`${key}: ${result}`);
      if (options.upload && !options.dryRun) await writeManifest(manifest);
   }
   console.log(`\n${summary.join("\n")}`);
}

async function processImage(
   file: string,
   key: string,
   manifest: MediaManifest,
   options: Options,
) {
   const sha256 = await hashFile(file);
   const existing = manifest[key];
   if (
      existing?.kind === "image" &&
      existing.source.sha256 === sha256 &&
      existing.source.recipe === IMAGE_RECIPE
   ) {
      return "unchanged";
   }
   if (options.dryRun) return "would encode image";

   console.log(`\n${key}: encoding image`);
   const ext = path.extname(file).toLowerCase();
   // rotate() with no angle applies the EXIF orientation. Sharp drops the
   // rest of the metadata (GPS included) unless told to keep it; keep the
   // ICC profile so Display P3 photos keep their colors.
   let image = sharp(file)
      .rotate()
      .resize({ width: MAX_IMAGE_WIDTH, withoutEnlargement: true })
      .keepIccProfile();
   image =
      IMAGE_TYPES[ext] === "image/png"
         ? image.png({ compressionLevel: 9 })
         : image.jpeg({ quality: 90, mozjpeg: true });
   const { data, info } = await image.toBuffer({ resolveWithObject: true });

   const objectKey = hashedKey(key, data, ext);
   const entry: ImageEntry = {
      kind: "image",
      key: objectKey,
      width: info.width,
      height: info.height,
      source: { sha256, recipe: IMAGE_RECIPE },
   };
   await publish(objectKey, data, IMAGE_TYPES[ext]!, options);
   if (options.upload) manifest[key] = entry;
   else console.log(JSON.stringify(entry, null, 3));
   return `${info.width}×${info.height}, ${formatBytes(data.length)}`;
}

type Probe = {
   width: number;
   height: number;
   fps: number;
   duration: number;
   hdr: boolean;
   hasAudio: boolean;
};

async function processVideo(
   file: string,
   key: string,
   manifest: MediaManifest,
   options: Options,
) {
   const sha256 = await hashFile(file);
   const posterFile = await findPoster(file);
   const posterSource = posterFile ? await hashFile(posterFile) : "first-frame";
   const existing = manifest[key];
   const sameVideo =
      existing?.kind === "video" &&
      existing.source.sha256 === sha256 &&
      existing.source.recipe === VIDEO_RECIPE;
   if (sameVideo && existing.poster.source === posterSource) return "unchanged";
   if (options.dryRun) {
      return sameVideo ? "would replace the poster" : "would encode video";
   }

   const probe = await probeVideo(file);
   const { width, height } = fitShortEdge(probe.width, probe.height);
   const filter = (pixFmt: string) => videoFilter(probe, width, height, pixFmt);

   let variants: VideoVariant[];
   if (sameVideo) {
      console.log(`\n${key}: replacing the poster`);
      variants = existing.variants;
   } else {
      console.log(
         `\n${key}: ${probe.width}×${probe.height}${probe.hdr ? " HDR" : ""} → ${width}×${height}`,
      );
      const encodes: Encode[] = [];
      for (const codec of CODECS) {
         encodes.push(await encodeVariant(file, key, probe, codec, filter));
      }
      const h264 = encodes.find((e) => e.variant.key.endsWith(".h264.mp4"))!;
      variants = [];
      for (const { variant, data } of encodes) {
         if (variant !== h264.variant && variant.bytes >= h264.variant.bytes) {
            console.log(`  dropping ${variant.key}: not smaller than H.264`);
            continue;
         }
         await publish(variant.key, data, "video/mp4", options);
         variants.push(variant);
      }
   }

   const posterData = posterFile
      ? await sharp(posterFile)
           .rotate()
           .resize(width, height, { fit: "cover" })
           .keepIccProfile()
           .jpeg({ quality: 90, mozjpeg: true })
           .toBuffer()
      : await firstFrame(file, filter("yuv420p"));
   const posterKey = hashedKey(key, posterData, ".poster.jpeg");
   await publish(posterKey, posterData, "image/jpeg", options);

   const entry: VideoEntry = {
      kind: "video",
      width,
      height,
      duration: Math.round(probe.duration * 100) / 100,
      hasAudio: probe.hasAudio,
      source: { sha256, recipe: VIDEO_RECIPE },
      poster: { key: posterKey, width, height, source: posterSource },
      variants,
   };
   if (options.upload) manifest[key] = entry;
   else console.log(JSON.stringify(entry, null, 3));
   const source = (await fs.stat(file)).size;
   return variants
      .map(
         (v) =>
            `${v.key.split(".").at(-2)} ${formatBytes(v.bytes)} (${Math.round((v.bytes / source) * 100)}%), VMAF ${v.vmaf.mean}/${v.vmaf.worstSecond}`,
      )
      .join("; ");
}

type Encode = { variant: VideoVariant; data: Buffer };

async function encodeVariant(
   file: string,
   key: string,
   probe: Probe,
   codec: Codec,
   filter: (pixFmt: string) => string,
): Promise<Encode> {
   const vf = filter(codec.pixFmt);
   const found = await searchCrf(file, codec, vf);
   let crf = codec.wholeCrf ? Math.floor(found) : Math.round(found * 10) / 10;

   const out = path.join(WORK_DIR, `${path.basename(key)}.${codec.name}.mp4`);
   for (let attempt = 0; ; attempt++) {
      await encodeVideo(file, out, probe, codec, vf, crf);
      const vmaf = await measureVmaf(out, file, vf, probe.fps);
      const passed =
         vmaf.mean >= MIN_VMAF && vmaf.worstSecond >= MIN_VMAF_WORST_SECOND;
      console.log(
         `  ${codec.name} crf ${crf}: VMAF ${vmaf.mean} mean, ${vmaf.worstSecond} worst second${passed ? "" : " (below target)"}`,
      );
      if (passed || attempt === MAX_CRF_RETRIES) {
         if (!passed) {
            console.warn(`  ${codec.name}: kept crf ${crf} after retries`);
         }
         const data = await fs.readFile(out);
         const objectKey = hashedKey(key, data, `.${codec.name}.mp4`);
         const type = `video/mp4; codecs="${await codecString(out, codec)}${probe.hasAudio ? ", mp4a.40.2" : ""}"`;
         await fs.rm(out);
         return {
            variant: { key: objectKey, type, crf, bytes: data.length, vmaf },
            data,
         };
      }
      crf = Math.max(0, Math.round((crf - codec.crfStep) * 10) / 10);
   }
}

/** ab-av1 samples the clip to find the CRF that should hit MIN_VMAF. */
async function searchCrf(file: string, codec: Codec, vf: string) {
   const { stdout } = await run(
      "ab-av1",
      [
         "crf-search",
         ...["--input", file],
         ...["--encoder", codec.encoder],
         ...codec.searchArgs,
         ...["--pix-format", codec.pixFmt],
         ...["--vfilter", vf],
         ...["--keyint", `${KEYFRAME_SECONDS}s`],
         ...["--min-vmaf", String(MIN_VMAF)],
         // Never give up on size: a small source can need a bigger encode.
         ...["--max-encoded-percent", "1000"],
         ...["--temp-dir", WORK_DIR],
         ...["--stdout-format", "json"],
         "--quiet",
      ],
      { maxBuffer: MAX_BUFFER },
   );
   const done = stdout
      .split("\n")
      .filter((line) => line.startsWith("{"))
      .map((line) => JSON.parse(line) as { type: string; crf: number })
      .findLast((message) => message.type === "crf-search-done");
   if (!done) fail(`ab-av1 found no CRF for ${file}:\n${stdout}`);
   return done.crf;
}

async function encodeVideo(
   file: string,
   out: string,
   probe: Probe,
   codec: Codec,
   vf: string,
   crf: number,
) {
   await ffmpeg([
      ...["-i", file],
      ...["-map", "0:v:0", "-map", "0:a:0?"],
      // Drops the location and device metadata phones embed.
      ...["-map_metadata", "-1", "-map_chapters", "-1"],
      ...["-vf", vf],
      ...["-c:v", codec.encoder, ...codec.encodeArgs],
      ...["-crf", String(crf)],
      ...["-g", String(Math.round(probe.fps * KEYFRAME_SECONDS))],
      ...(probe.hasAudio ? ["-c:a", "aac", "-b:a", "128k"] : ["-an"]),
      ...["-movflags", "+faststart"],
      out,
   ]);
}

/**
 * VMAF of the whole encode against the original after the same scaling and
 * tone-mapping, so it measures the encode alone.
 */
async function measureVmaf(
   encoded: string,
   original: string,
   vf: string,
   fps: number,
) {
   const log = path.join(WORK_DIR, "vmaf.json");
   const [w, h] = vf
      .match(/^scale=(\d+):(\d+)/)!
      .slice(1)
      .map(Number) as [number, number];
   // VMAF's default model expects about 1080p. Upscale smaller videos to
   // that, as ab-av1 does, so scores from both agree.
   const upscale =
      Math.max(w, h) < 1728 && Math.min(w, h) < 972
         ? `,scale=${w > h ? "1920:-2" : "-2:1920"}:flags=bicubic`
         : "";
   await ffmpeg([
      ...["-i", encoded, "-i", original],
      ...[
         "-lavfi",
         `[0:v]format=yuv420p10le${upscale},setpts=PTS-STARTPTS[d];` +
            `[1:v]${vf},format=yuv420p10le${upscale},setpts=PTS-STARTPTS[r];` +
            `[d][r]libvmaf=log_fmt=json:log_path=${log}:n_threads=${os.availableParallelism()}`,
      ],
      ...["-f", "null", "-"],
   ]);
   const result = JSON.parse(await fs.readFile(log, "utf8")) as {
      frames: { metrics: { vmaf: number } }[];
      pooled_metrics: { vmaf: { mean: number } };
   };
   await fs.rm(log);
   const scores = result.frames.map((f) => f.metrics.vmaf);
   // The lowest average over any run of one second's worth of frames.
   const window = Math.min(scores.length, Math.max(1, Math.round(fps)));
   let sum = scores.slice(0, window).reduce((a, b) => a + b, 0);
   let worst = sum;
   for (let i = window; i < scores.length; i++) {
      sum += scores[i]! - scores[i - window]!;
      worst = Math.min(worst, sum);
   }
   const round = (n: number) => Math.round(n * 100) / 100;
   return {
      mean: round(result.pooled_metrics.vmaf.mean),
      worstSecond: round(worst / window),
   };
}

/** The codecs parameter of a `<source type>`, read from the encode. */
async function codecString(file: string, codec: Codec) {
   const { streams } = await ffprobe(file, ["-select_streams", "v:0"]);
   const level = Number(streams[0]!.level);
   if (codec.name === "av1") {
      // Main profile, seq_level_idx, Main tier, 10-bit.
      return `av01.0.${String(level).padStart(2, "0")}M.10`;
   }
   // High profile (100 = 0x64) with no constraint flags.
   return `avc1.6400${level.toString(16).padStart(2, "0")}`;
}

async function firstFrame(file: string, vf: string) {
   const png = await ffmpeg(
      [
         ...["-i", file],
         ...["-vf", `${vf},format=rgb24`],
         ...["-frames:v", "1", "-f", "image2pipe", "-c:v", "png", "-"],
      ],
      true,
   );
   return sharp(png).jpeg({ quality: 90, mozjpeg: true }).toBuffer();
}

/**
 * Scale to the output size, then tone-map HDR (iPhone HLG or PQ) to SDR. The
 * tone-map chain came from the old upload script: mobius is near-identity
 * through the midtones and only rolls off above diffuse white, so brightness
 * survives. Running it on SDR darkens the video, so SDR skips it.
 */
function videoFilter(
   probe: Probe,
   width: number,
   height: number,
   pixFmt: string,
) {
   return [
      // out_range=tv also converts full-range (GoPro) sources correctly.
      `scale=${width}:${height}:flags=lanczos:out_range=tv`,
      ...(probe.hdr
         ? [
              "zscale=t=linear:npl=100",
              "format=gbrpf32le",
              "zscale=p=bt709",
              "tonemap=mobius:desat=0",
              "zscale=t=bt709:m=bt709:r=tv",
              // Tag the frames, so the encoders write BT.709 into the file.
              "setparams=color_primaries=bt709:color_trc=bt709:colorspace=bt709",
           ]
         : []),
      `format=${pixFmt}`,
   ].join(",");
}

/** Caps the short edge at MAX_SHORT_EDGE, with even sides for 4:2:0. */
function fitShortEdge(width: number, height: number) {
   const scale = Math.min(1, MAX_SHORT_EDGE / Math.min(width, height));
   const even = (n: number) => Math.max(2, Math.round((n * scale) / 2) * 2);
   return { width: even(width), height: even(height) };
}

async function probeVideo(file: string): Promise<Probe> {
   const { streams, format } = await ffprobe(file, []);
   const video = streams.find((s) => s.codec_type === "video");
   if (!video?.width || !video.height) fail(`No video stream in ${file}`);
   // Phones store portrait video as landscape plus a rotation, which ffmpeg
   // applies while filtering.
   const rotation = Number(
      video.side_data_list?.find((d) => d.rotation !== undefined)?.rotation ??
         0,
   );
   const turned = Math.abs(rotation) % 180 === 90;
   const [num, den] = (video.avg_frame_rate ?? "30/1").split("/").map(Number);
   return {
      width: turned ? video.height : video.width,
      height: turned ? video.width : video.height,
      fps: num && den ? num / den : 30,
      duration: Number(format.duration),
      hdr: ["smpte2084", "arib-std-b67"].includes(video.color_transfer ?? ""),
      hasAudio: streams.some((s) => s.codec_type === "audio"),
   };
}

type FfprobeStream = {
   codec_type?: string;
   width?: number;
   height?: number;
   level?: number;
   avg_frame_rate?: string;
   color_transfer?: string;
   side_data_list?: { rotation?: number | string }[];
};

async function ffprobe(file: string, args: string[]) {
   const { stdout } = await run(
      "ffprobe",
      [
         ...["-v", "error", "-print_format", "json"],
         ...["-show_streams", "-show_format"],
         ...args,
         file,
      ],
      { maxBuffer: MAX_BUFFER },
   );
   return JSON.parse(stdout) as {
      streams: FfprobeStream[];
      format: { duration?: string };
   };
}

/** Runs ffmpeg, returning stdout when asked. Shows stderr if it fails. */
function ffmpeg(args: string[], captureStdout = false): Promise<Buffer> {
   return new Promise((resolve, reject) => {
      const child = spawn(
         "ffmpeg",
         ["-hide_banner", "-loglevel", "error", "-y", ...args],
         { stdio: ["ignore", captureStdout ? "pipe" : "ignore", "pipe"] },
      );
      const out: Buffer[] = [];
      let err = "";
      child.stdout?.on("data", (chunk: Buffer) => out.push(chunk));
      child.stderr?.on("data", (chunk: Buffer) => (err += chunk.toString()));
      child.on("error", reject);
      child.on("close", (code) => {
         if (code === 0) resolve(Buffer.concat(out));
         else reject(new Error(`ffmpeg exited with ${code}:\n${err}`));
      });
   });
}

/** Uploads to R2, or with --no-upload saves under .tmp/media/out. */
async function publish(
   objectKey: string,
   data: Buffer,
   contentType: string,
   options: Options,
) {
   if (!options.upload) {
      const out = path.join(WORK_DIR, "out", objectKey);
      await fs.mkdir(path.dirname(out), { recursive: true });
      await fs.writeFile(out, data);
      console.log(`  saved ${path.relative(ROOT, out)}`);
      return;
   }
   const tmp = path.join(WORK_DIR, "upload", path.basename(objectKey));
   await fs.mkdir(path.dirname(tmp), { recursive: true });
   await fs.writeFile(tmp, data);
   console.log(`  uploading ${objectKey} (${formatBytes(data.length)})`);
   await run(
      "pnpm",
      [
         ...["exec", "cf", "r2", "objects", "put", objectKey],
         ...["--bucket-name", BUCKET],
         ...["--file", tmp],
         ...["--content-type", contentType],
      ],
      { cwd: ROOT, maxBuffer: MAX_BUFFER },
   );
   await fs.rm(tmp);
}

/** "blog/x/rafting.mov" → "blog/x/rafting.3f9a1c2e.av1.mp4" */
function hashedKey(key: string, data: Buffer, suffix: string) {
   const hash = createHash("sha256").update(data).digest("hex").slice(0, 8);
   const base = key.slice(0, key.length - path.extname(key).length);
   return `${base}.${hash}${suffix}`;
}

async function hashFile(file: string) {
   return createHash("sha256")
      .update(await fs.readFile(file))
      .digest("hex");
}

async function findPoster(video: string) {
   const base = video.slice(0, video.length - path.extname(video).length);
   for (const ext of [".jpeg", ".jpg", ".png"]) {
      const candidate = `${base}.poster${ext}`;
      if (await exists(candidate)) return candidate;
   }
   return undefined;
}

async function listOriginals(root: string) {
   const entries = await fs.readdir(root, {
      recursive: true,
      withFileTypes: true,
   });
   const files: string[] = [];
   for (const entry of entries) {
      if (!entry.isFile() || entry.name.startsWith(".")) continue;
      const file = path.join(entry.parentPath, entry.name);
      const ext = path.extname(entry.name).toLowerCase();
      if (POSTER_PATTERN.test(entry.name)) continue;
      if (ext === ".heic") {
         fail(`${file}: export HEIC photos from the phone as JPEG instead`);
      }
      if (IMAGE_TYPES[ext] || VIDEO_EXTENSIONS.has(ext)) files.push(file);
      else console.warn(`Skipping ${file}: not an image or video`);
   }
   return files.sort();
}

/**
 * The file's path under media/. Videos always end in .mp4, whatever the
 * camera wrote (rafting.MOV → rafting.mp4), since that's what the site serves
 * and what older posts already use.
 */
function manifestKey(file: string) {
   const key = path.relative(MEDIA_DIR, file).split(path.sep).join("/");
   if (!isVideo(file)) return key;
   return `${key.slice(0, key.length - path.extname(key).length)}.mp4`;
}

function isVideo(file: string) {
   return VIDEO_EXTENSIONS.has(path.extname(file).toLowerCase());
}

async function readManifest(): Promise<MediaManifest> {
   return JSON.parse(await fs.readFile(MANIFEST_PATH, "utf8")) as MediaManifest;
}

/** Sorted keys and the repo's 3-space indent keep diffs small. */
async function writeManifest(manifest: MediaManifest) {
   const sorted = Object.fromEntries(
      Object.entries(manifest).sort(([a], [b]) => a.localeCompare(b)),
   );
   await fs.writeFile(MANIFEST_PATH, `${JSON.stringify(sorted, null, 3)}\n`);
}

async function checkTools() {
   if (process.platform !== "linux") {
      fail(
         "The media pipeline's tools in mise.toml are pinned for Linux only.",
      );
   }
   try {
      const { stdout } = await run("ffmpeg", ["-hide_banner", "-filters"], {
         maxBuffer: MAX_BUFFER,
      });
      for (const filter of ["libvmaf", "zscale"]) {
         if (!new RegExp(`\\s${filter}\\s`).test(stdout)) {
            fail(`This ffmpeg has no ${filter}. Run \`mise install\`.`);
         }
      }
      await run("ab-av1", ["--version"]);
   } catch (error) {
      fail(`Missing ffmpeg or ab-av1. Run \`mise install\`.\n${String(error)}`);
   }
   await fs.mkdir(WORK_DIR, { recursive: true });
}

async function exists(file: string) {
   return fs.access(file).then(
      () => true,
      () => false,
   );
}

function formatBytes(bytes: number) {
   return bytes >= 1024 * 1024
      ? `${(bytes / 1024 / 1024).toFixed(1)} MB`
      : `${Math.round(bytes / 1024)} KB`;
}

function fail(message: string): never {
   console.error(message);
   process.exit(1);
}

void main();
