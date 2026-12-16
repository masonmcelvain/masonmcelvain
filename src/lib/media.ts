import manifest from "@/data/media.json" with { type: "json" };

const ORIGIN = "https://media.masonmcelvain.com";

/** How the media pipeline (bin/media.mts) made an entry. */
export type MediaSource = {
   /** sha256 of the original file in media/. */
   sha256: string;
   /** Bumped when the pipeline's encode settings change. */
   recipe: number;
};

/** One format of an image at every width that fits it, for a srcset. */
export type ImageFormat = {
   type: "image/avif" | "image/webp";
   files: { key: string; width: number }[];
};

export type ImageEntry = {
   kind: "image";
   /**
    * R2 object key of the full-size JPEG or PNG, with a content hash in the
    * file name. Emails and share images are made from it.
    */
   key: string;
   width: number;
   height: number;
   source: MediaSource;
   /** In the order browsers should try them: AVIF, then WebP. */
   formats: ImageFormat[];
};

export type VideoVariant = {
   key: string;
   /** A `<source type>` value, codecs included. */
   type: string;
   /** null when the original's stream is served as is. */
   crf: number | null;
   bytes: number;
   /**
    * Full-length VMAF: the mean, the original's score against itself, and the
    * most any one-second stretch fell below the original there. null when
    * the original's stream is served as is.
    */
   vmaf: { mean: number; ceiling: number; worstSecondDrop: number } | null;
};

export type VideoEntry = {
   kind: "video";
   width: number;
   height: number;
   duration: number;
   hasAudio: boolean;
   source: MediaSource;
   poster: {
      key: string;
      width: number;
      height: number;
      /** sha256 of the `<name>.poster.*` override, or "first-frame". */
      source: string;
      /** Bumped when the poster's encode settings change. */
      recipe: number;
      formats: ImageFormat[];
   };
   /** In the order browsers should try them. For now just one H.264 file. */
   variants: VideoVariant[];
};

export type MediaEntry = ImageEntry | VideoEntry;

/**
 * Keyed by the path under media/, e.g. "blog/fall-26/rafting.mp4". Video keys
 * always end in .mp4, even when the original is rafting.MOV.
 */
export type MediaManifest = Record<string, MediaEntry>;

const entries = manifest as MediaManifest;

/**
 * The pipeline's entry for a path as written in MDX
 * ("/blog/fall-26/rafting.mp4"), or undefined when there's none.
 */
export function mediaEntry(src: string): MediaEntry | undefined {
   return entries[src.replace(/^\//, "")];
}

function missing(src: string): never {
   throw new Error(
      `${src} isn't in src/data/media.json. Run \`pnpm media\` on its folder.`,
   );
}

/** The pipeline's image entry for a path. Throws when there's none. */
export function imageEntry(src: string): ImageEntry {
   const entry = mediaEntry(src);
   return entry?.kind === "image" ? entry : missing(src);
}

/** The pipeline's video entry for a path. Throws when there's none. */
export function videoEntry(src: string): VideoEntry {
   const entry = mediaEntry(src);
   return entry?.kind === "video" ? entry : missing(src);
}

/**
 * The public URL for a media path. Pipeline images resolve to their hashed
 * object; anything else is used as an R2 key or an absolute URL.
 */
export function mediaUrl(src: string) {
   if (src.startsWith("http")) return src;
   const entry = mediaEntry(src);
   return new URL(entry?.kind === "image" ? entry.key : src, ORIGIN).href;
}

/**
 * Stable fragment id for a video, derived from its source path so the site
 * component and the email version's link agree.
 */
export function videoAnchorId(src: string) {
   const fileName =
      src
         .split("/")
         .pop()
         ?.replace(/\.[^.]+$/, "") ?? src;
   const slug = fileName
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "");
   return `video-${slug}`;
}

/**
 * Widths for post images. They cover common phones (Moto G needs ~721 px,
 * Pixel ~1082), the iPad (1640) and a 2× laptop at full content width (2200).
 */
export const POST_IMAGE_WIDTHS = [
   480, 640, 750, 828, 1080, 1280, 1640, 1920, 2200,
];

/** The post widths that fit inside a source image, so none are upscaled. */
export function postImageWidths(sourceWidth: number) {
   if (sourceWidth >= POST_IMAGE_WIDTHS.at(-1)!) return POST_IMAGE_WIDTHS;
   return [...POST_IMAGE_WIDTHS.filter((w) => w < sourceWidth), sourceWidth];
}

// The post column's width at each breakpoint, from BaseLayout: px-4 below
// sm, px-6 up to lg, then a fixed 60rem and 68.75rem.
const REM = 16;
const XL_CONTENT = 68.75 * REM;
const LG_CONTENT = 60 * REM;
// Post image frames stop at 85vh tall from sm up.
const MAX_FRAME_VH = 0.85;

/**
 * `sizes` for a post image frame with the given aspect ratio (width /
 * height). From sm up the frame is capped at 85vh tall, so a portrait image
 * is drawn much narrower than the column on a laptop. Where that cap applies
 * depends on the viewport height, so it's written as media queries.
 *
 * `min(68.75rem, 85vh * ratio)` would say this more simply, but `min()` in
 * `sizes` couldn't be tested in Firefox or Safari when this was written, and a
 * browser skips an entry it can't parse. If those browsers are later verified
 * to support it, these entries could switch to `min()`.
 */
export function postImageSizes(aspectRatio: number) {
   const capped = `${+(MAX_FRAME_VH * 100 * aspectRatio).toFixed(2)}vh`;
   // The viewport height at which the 85vh cap stops binding at a column width.
   const fullWidthAt = (column: number) =>
      Math.ceil(column / (MAX_FRAME_VH * aspectRatio));
   // Between sm and lg the column is 100vw - 3rem. Ignoring the 3rem, the cap
   // binds when the viewport is wider than 0.85 × ratio, which errs by at most
   // 3rem in the image's favor.
   const wideRatio = Math.round(MAX_FRAME_VH * aspectRatio * 1000);
   return [
      `(min-width: 1280px) and (min-height: ${fullWidthAt(XL_CONTENT)}px) ${XL_CONTENT / REM}rem`,
      `(min-width: 1280px) ${capped}`,
      `(min-width: 1024px) and (min-height: ${fullWidthAt(LG_CONTENT)}px) ${LG_CONTENT / REM}rem`,
      `(min-width: 1024px) ${capped}`,
      `(min-width: 640px) and (min-aspect-ratio: ${wideRatio}/1000) ${capped}`,
      "(min-width: 640px) calc(100vw - 3rem)",
      "calc(100vw - 2rem)",
   ].join(", ");
}
