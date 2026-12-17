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
 * Images: auto-rotated, metadata stripped, capped at 2200 px wide. That file
 * feeds emails and share images. The site gets AVIF and WebP at each of
 * POST_IMAGE_WIDTHS that fits, so the build does no work for post media.
 *
 * Videos: an H.264 MP4, capped at 1440 px on the short edge, with HDR
 * tone-mapped to SDR. It gets the highest CRF (smallest file) that keeps
 * full-length VMAF close to the original's (see vmafTargets). When the
 * original is already web-ready and smaller, its stream is served as is. The
 * poster is the first frame, or <name>.poster.jpeg when that exists, and gets
 * the same AVIF and WebP widths as an image.
 *
 * Nothing is ever deleted from R2: sent emails and older deploys may still
 * point at replaced files.
 *
 * A Cloudflare response header rule marks any media path with two or more
 * dots in it (name.<hash>.ext) as immutable, so keep that naming. The zone's
 * plan has no regex in rules, so the rule can't check for the hash itself.
 */
import { execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import sharp, { type Sharp } from "sharp";
import {
   type ImageEntry,
   type ImageFormat,
   type MediaManifest,
   postImageWidths,
   type VideoEntry,
   type VideoVariant,
} from "@/lib/media";

const ROOT = path.resolve(import.meta.dirname, "..");
const MEDIA_DIR = path.join(ROOT, "media");
const MANIFEST_PATH = path.join(ROOT, "src/data/media.json");
const WORK_DIR = path.join(ROOT, ".tmp/media");
const BUCKET = "masonmcelvain-media";

// Bump these when the encode settings below change, so the next run
// re-encodes everything made with the old settings.
const IMAGE_RECIPE = 2;
const VIDEO_RECIPE = 1;
// Kept apart from VIDEO_RECIPE so a poster change doesn't re-encode videos.
const POSTER_RECIPE = 1;

const MAX_IMAGE_WIDTH = 2200; // The widest post image variant we serve.
// AVIF q60 looks about as close to the source as WebP q80 and is 20–35%
// smaller (#1434). Effort 2 is as small as Sharp's default of 4, and faster.
const AVIF = { quality: 60, effort: 2 };
const WEBP = { quality: 80 };
const UPLOAD_CONCURRENCY = 4;
const UPLOAD_ATTEMPTS = 3;
const MAX_SHORT_EDGE = 1440;
// VMAF targets; see vmafTargets.
const MIN_VMAF = 96;
const MAX_BELOW_CEILING = 2;
const MAX_WORST_SECOND_DROP = 4;
const KEYFRAME_SECONDS = 5;
const MAX_CRF_RETRIES = 4;

const IMAGE_TYPES: Record<string, string> = {
   ".jpg": "image/jpeg",
   ".jpeg": "image/jpeg",
   ".png": "image/png",
};
const VIDEO_EXTENSIONS = new Set([".mp4", ".mov", ".m4v"]);
const POSTER_PATTERN = /\.poster\.(jpe?g|png)$/i;

// x264 settings, as ab-av1 crf-search flags and as ffmpeg output flags.
const X264_SEARCH_ARGS = ["--preset", "slow", "--enc", "profile:v=high"];
const X264_ENCODE_ARGS = ["-preset", "slow", "-profile:v", "high"];
/** Where to start when ab-av1's sample search finds nothing. */
const FALLBACK_CRF = 21;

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
   const variants = await encodeFormats(file, key, info.width);
   const entry: ImageEntry = {
      kind: "image",
      key: objectKey,
      width: info.width,
      height: info.height,
      source: { sha256, recipe: IMAGE_RECIPE },
      formats: variants.formats,
   };
   await publishAll(
      [
         { key: objectKey, data, contentType: IMAGE_TYPES[ext]! },
         ...variants.files,
      ],
      options,
   );
   if (options.upload) manifest[key] = entry;
   else console.log(JSON.stringify(entry, null, 3));
   return `${info.width}×${info.height}, ${formatBytes(data.length)}, ${variants.summary}`;
}

type Probe = {
   width: number;
   height: number;
   fps: number;
   duration: number;
   hdr: boolean;
   hasAudio: boolean;
   /** H.264 8-bit 4:2:0 SDR with AAC or no audio: browsers play it as is. */
   webReady: boolean;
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
   if (
      sameVideo &&
      existing.poster.source === posterSource &&
      existing.poster.recipe === POSTER_RECIPE
   ) {
      return "unchanged";
   }
   if (options.dryRun) {
      return sameVideo ? "would replace the poster" : "would encode video";
   }

   const probe = await probeVideo(file);
   const { width, height } = fitShortEdge(probe.width, probe.height);
   const vf = videoFilter(probe, width, height);

   let variants: VideoVariant[];
   if (sameVideo) {
      console.log(`\n${key}: replacing the poster`);
      variants = existing.variants;
   } else {
      console.log(
         `\n${key}: ${probe.width}×${probe.height}${probe.hdr ? " HDR" : ""} → ${width}×${height}`,
      );
      let encode = await encodeH264(file, key, probe, vf);
      if (probe.webReady && width === probe.width && height === probe.height) {
         const copy = await copyOriginal(file, key);
         if (copy.variant.bytes < encode.variant.bytes) {
            console.log(
               `  serving the original stream (${formatBytes(copy.variant.bytes)}) instead of the encode`,
            );
            encode = copy;
         }
      }
      await publish(encode.variant.key, encode.data, "video/mp4", options);
      variants = [encode.variant];
   }

   const posterData = posterFile
      ? await sharp(posterFile)
           .rotate()
           .resize(width, height, { fit: "cover" })
           .keepIccProfile()
           .jpeg({ quality: 90, mozjpeg: true })
           .toBuffer()
      : await firstFrame(file, vf);
   const posterKey = hashedKey(key, posterData, ".poster.jpeg");
   const posterVariants = await encodeFormats(
      posterData,
      key.replace(/\.mp4$/, ".poster.jpeg"),
      width,
   );
   await publishAll(
      [
         { key: posterKey, data: posterData, contentType: "image/jpeg" },
         ...posterVariants.files,
      ],
      options,
   );

   const entry: VideoEntry = {
      kind: "video",
      width,
      height,
      duration: Math.round(probe.duration * 100) / 100,
      hasAudio: probe.hasAudio,
      source: { sha256, recipe: VIDEO_RECIPE },
      poster: {
         key: posterKey,
         width,
         height,
         source: posterSource,
         recipe: POSTER_RECIPE,
         formats: posterVariants.formats,
      },
      variants,
   };
   if (options.upload) manifest[key] = entry;
   else console.log(JSON.stringify(entry, null, 3));
   const source = (await fs.stat(file)).size;
   return variants
      .map(
         (v) =>
            `${v.key.split(".").at(-2)} ${formatBytes(v.bytes)} (${Math.round((v.bytes / source) * 100)}%), ${v.vmaf ? `VMAF ${v.vmaf.mean} of ${v.vmaf.ceiling}` : "the original stream"}`,
      )
      .join("; ");
}

type Upload = { key: string; data: Buffer; contentType: string };

/**
 * AVIF and WebP at each post width that fits, from the original so nothing
 * is compressed twice. Keys look like "blog/x/bear.3f9a1c2e.480.avif".
 */
async function encodeFormats(
   input: string | Buffer,
   key: string,
   width: number,
) {
   const encoders = [
      {
         type: "image/avif",
         ext: "avif",
         encode: (s: Sharp) => s.avif(AVIF),
      },
      {
         type: "image/webp",
         ext: "webp",
         encode: (s: Sharp) => s.webp(WEBP),
      },
   ] as const;
   const files: Upload[] = [];
   const formats: ImageFormat[] = [];
   for (const { type, ext, encode } of encoders) {
      const encoded = await Promise.all(
         postImageWidths(width).map(async (w) => {
            const data = await encode(
               sharp(input).rotate().resize({ width: w }).keepIccProfile(),
            ).toBuffer();
            return {
               key: hashedKey(key, data, `.${w}.${ext}`),
               width: w,
               data,
            };
         }),
      );
      formats.push({
         type,
         files: encoded.map(({ key, width }) => ({ key, width })),
      });
      files.push(
         ...encoded.map(({ key, data }) => ({ key, data, contentType: type })),
      );
   }
   const total = files.reduce((sum, file) => sum + file.data.length, 0);
   return {
      formats,
      files,
      summary: `${files.length} variants, ${formatBytes(total)}`,
   };
}

type Encode = { variant: VideoVariant; data: Buffer };

async function encodeH264(
   file: string,
   key: string,
   probe: Probe,
   vf: string,
): Promise<Encode> {
   const ceiling = await vmafScores(file, undefined, vf);
   const target = vmafTargets(ceiling.mean);
   let crf = round1(await searchCrf(file, vf, target.mean));

   const out = path.join(WORK_DIR, `${path.basename(key)}.h264.mp4`);
   for (let attempt = 0; ; attempt++) {
      await encodeVideo(file, out, probe, vf, crf);
      const scores = await vmafScores(file, out, vf);
      const vmaf = {
         mean: round(scores.mean),
         ceiling: round(ceiling.mean),
         worstSecondDrop: round(
            worstSecondDrop(scores.frames, ceiling.frames, probe.fps),
         ),
      };
      const passed =
         vmaf.mean >= target.mean &&
         vmaf.worstSecondDrop <= target.worstSecondDrop;
      console.log(
         `  crf ${crf}: VMAF ${vmaf.mean} (target ${round(target.mean)} of ${vmaf.ceiling}), worst second ${vmaf.worstSecondDrop} below${passed ? "" : " (below target)"}`,
      );
      if (passed || attempt === MAX_CRF_RETRIES) {
         if (!passed) {
            console.warn(`  kept crf ${crf} after retries`);
         }
         const data = await fs.readFile(out);
         const objectKey = hashedKey(key, data, ".h264.mp4");
         const type = await codecString(out);
         await fs.rm(out);
         return {
            variant: { key: objectKey, type, crf, bytes: data.length, vmaf },
            data,
         };
      }
      crf = Math.max(0, round1(crf - 1));
   }
}

/**
 * Each clip is held to its own ceiling: the VMAF of the original against
 * itself. Identical frames don't score 100 when there's a lot of motion
 * (handheld climbing clips top out around 95), so a fixed target can be out
 * of reach. The mean has to reach MIN_VMAF, or MAX_BELOW_CEILING under the
 * ceiling when that's lower. No one-second stretch may fall more than
 * MAX_WORST_SECOND_DROP further below the original than the mean target
 * allows, which catches a section that visibly falls apart.
 */
function vmafTargets(ceiling: number) {
   const mean = Math.min(MIN_VMAF, ceiling - MAX_BELOW_CEILING);
   return { mean, worstSecondDrop: ceiling - mean + MAX_WORST_SECOND_DROP };
}

/**
 * The most an encode's one-second average falls below the original's own
 * score over the same second. A per-frame percentile doesn't work here: on a
 * 4-second clip the 1st percentile is the second-worst frame, and chasing one
 * invisible frame inflated a file past its source's size.
 */
function worstSecondDrop(scores: number[], ceiling: number[], fps: number) {
   if (scores.length !== ceiling.length) {
      fail(
         `The encode has ${scores.length} frames but the original has ${ceiling.length}, so VMAF compared the wrong frames.`,
      );
   }
   const drops = scores.map((score, i) => ceiling[i]! - score);
   const window = Math.min(drops.length, Math.max(1, Math.round(fps)));
   let sum = drops.slice(0, window).reduce((a, b) => a + b, 0);
   let worst = sum;
   for (let i = window; i < drops.length; i++) {
      sum += drops[i]! - drops[i - window]!;
      worst = Math.max(worst, sum);
   }
   return worst / window;
}

/**
 * ab-av1 samples the clip to find the CRF that should hit the target. Its
 * sample scores don't always match a full encode's, and on hard clips it can
 * find nothing, so the full-encode loop has the last word.
 */
async function searchCrf(file: string, vf: string, minVmaf: number) {
   const { stdout } = await run(
      "ab-av1",
      [
         "crf-search",
         ...["--input", file],
         ...["--encoder", "libx264"],
         ...X264_SEARCH_ARGS,
         ...["--pix-format", "yuv420p"],
         ...["--vfilter", vf],
         ...["--keyint", `${KEYFRAME_SECONDS}s`],
         ...["--min-vmaf", minVmaf.toFixed(2)],
         // Never give up on size: a small source can need a bigger encode.
         ...["--max-encoded-percent", "1000"],
         ...["--temp-dir", WORK_DIR],
         ...["--stdout-format", "json"],
         "--quiet",
      ],
      { maxBuffer: MAX_BUFFER },
   ).catch((error: { stdout?: string }) => ({ stdout: error.stdout ?? "" }));
   const done = stdout
      .split("\n")
      .filter((line) => line.startsWith("{"))
      .map((line) => JSON.parse(line) as { type: string; crf: number })
      .findLast((message) => message.type === "crf-search-done");
   if (!done) {
      console.warn(`  ab-av1 found no CRF, starting at ${FALLBACK_CRF}`);
      return FALLBACK_CRF;
   }
   return done.crf;
}

async function encodeVideo(
   file: string,
   out: string,
   probe: Probe,
   vf: string,
   crf: number,
) {
   await ffmpeg([
      ...["-i", file],
      ...["-map", "0:v:0", "-map", "0:a:0?"],
      // Drops the location and device metadata phones embed.
      ...["-map_metadata", "-1", "-map_chapters", "-1"],
      ...["-vf", vf],
      // Keep every frame and its timestamp. Phone video has a variable frame
      // rate, and dropped or doubled frames would throw off vmafScores.
      ...["-fps_mode", "passthrough"],
      ...["-c:v", "libx264", ...X264_ENCODE_ARGS],
      ...["-crf", String(crf)],
      ...["-g", String(Math.round(probe.fps * KEYFRAME_SECONDS))],
      ...(probe.hasAudio ? ["-c:a", "aac", "-b:a", "128k"] : ["-an"]),
      ...["-movflags", "+faststart"],
      out,
   ]);
}

/**
 * Per-frame VMAF against the original after the same scaling and
 * tone-mapping, so it measures the encode alone. Without an encode, it scores
 * the original against itself, which is the clip's ceiling.
 */
async function vmafScores(
   original: string,
   encoded: string | undefined,
   vf: string,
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
   // Pair frames by index. Pairing by timestamp drifts by a frame on
   // variable-frame-rate phone video, which capped one clip's lossless encode
   // at 94.9 against a 97.8 ceiling.
   const byIndex = "settb=1/30,setpts=N";
   const reference = `${vf},format=yuv420p10le${upscale},${byIndex}`;
   const vmaf = `libvmaf=log_fmt=json:log_path=${log}:n_threads=${os.availableParallelism()}`;
   await ffmpeg([
      ...(encoded ? ["-i", encoded] : []),
      ...["-i", original],
      ...[
         "-lavfi",
         encoded
            ? `[0:v]format=yuv420p10le${upscale},${byIndex}[d];` +
              `[1:v]${reference}[r];[d][r]${vmaf}`
            : `[0:v]${reference},split[d][r];[d][r]${vmaf}`,
      ],
      ...["-f", "null", "-"],
   ]);
   const result = JSON.parse(await fs.readFile(log, "utf8")) as {
      frames: { metrics: { vmaf: number } }[];
      pooled_metrics: { vmaf: { mean: number } };
   };
   await fs.rm(log);
   return {
      mean: result.pooled_metrics.vmaf.mean,
      frames: result.frames.map((f) => f.metrics.vmaf),
   };
}

function round(n: number) {
   return Math.round(n * 100) / 100;
}

/** ab-av1 reports CRFs as floats like 22.100000381469727. */
function round1(n: number) {
   return Math.round(n * 10) / 10;
}

/** avc1 profile_idc and constraint flags, in hex, by ffprobe's name. */
const H264_PROFILES: Record<string, string> = {
   "Constrained Baseline": "42E0",
   Main: "4D40",
   High: "6400",
};

/** The codecs parameter of a `<source type>`, read from the file. */
async function codecString(file: string) {
   const { streams } = await ffprobe(file, []);
   const video = streams.find((s) => s.codec_type === "video")!;
   const hasAudio = streams.some((s) => s.codec_type === "audio");
   const level = Number(video.level);
   const codecs = `avc1.${H264_PROFILES[video.profile ?? ""] ?? "6400"}${level.toString(16).padStart(2, "0")}`;
   return `video/mp4; codecs="${codecs}${hasAudio ? ", mp4a.40.2" : ""}"`;
}

/**
 * The original's own streams in a fresh MP4: no re-encode, just +faststart
 * and without the phone's metadata and extra data tracks. Some phone exports
 * are already small enough that a re-encode close to them is bigger.
 */
async function copyOriginal(file: string, key: string): Promise<Encode> {
   const out = path.join(WORK_DIR, `${path.basename(key)}.copy.mp4`);
   await ffmpeg([
      ...["-i", file],
      ...["-map", "0:v:0", "-map", "0:a:0?"],
      ...["-map_metadata", "-1", "-map_chapters", "-1"],
      ...["-c", "copy", "-movflags", "+faststart"],
      out,
   ]);
   const data = await fs.readFile(out);
   const type = await codecString(out);
   await fs.rm(out);
   return {
      variant: {
         key: hashedKey(key, data, ".h264.mp4"),
         type,
         crf: null,
         bytes: data.length,
         vmaf: null,
      },
      data,
   };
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
function videoFilter(probe: Probe, width: number, height: number) {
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
              // Tag the frames, so x264 writes BT.709 into the file.
              "setparams=color_primaries=bt709:color_trc=bt709:colorspace=bt709",
           ]
         : []),
      "format=yuv420p",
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
   const hdr = ["smpte2084", "arib-std-b67"].includes(
      video.color_transfer ?? "",
   );
   const audio = streams.find((s) => s.codec_type === "audio");
   return {
      width: turned ? video.height : video.width,
      height: turned ? video.width : video.height,
      fps: num && den ? num / den : 30,
      duration: Number(format.duration),
      hdr,
      hasAudio: Boolean(audio),
      webReady:
         video.codec_name === "h264" &&
         video.pix_fmt === "yuv420p" &&
         Boolean(H264_PROFILES[video.profile ?? ""]) &&
         !hdr &&
         (!audio || audio.codec_name === "aac"),
   };
}

type FfprobeStream = {
   codec_type?: string;
   codec_name?: string;
   profile?: string;
   pix_fmt?: string;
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
   // The API sometimes fails a put with an empty response when several run
   // at once, so try again before giving up.
   for (let attempt = 1; ; attempt++) {
      try {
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
         break;
      } catch (error) {
         if (attempt === UPLOAD_ATTEMPTS) throw error;
         console.warn(`  retrying ${objectKey}`);
         await new Promise((resolve) => setTimeout(resolve, attempt * 2000));
      }
   }
   await fs.rm(tmp);
}

/** Publishes a few files at a time. */
async function publishAll(uploads: Upload[], options: Options) {
   const queue = [...uploads];
   await Promise.all(
      Array.from({ length: UPLOAD_CONCURRENCY }, async () => {
         for (let next = queue.shift(); next; next = queue.shift()) {
            await publish(next.key, next.data, next.contentType, options);
         }
      }),
   );
}

/** "blog/x/rafting.mov" → "blog/x/rafting.3f9a1c2e.h264.mp4" */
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
