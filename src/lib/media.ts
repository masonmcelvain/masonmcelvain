import manifest from "@/data/media.json";

const ORIGIN = "https://media.masonmcelvain.com";

export function mediaUrl(src: string) {
   return src.startsWith("http") ? src : new URL(src, ORIGIN).href;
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

/** One encoded file of a video, in the order the `<source>`s are listed. */
export type VideoSource = {
   src: string;
   /** MIME type with the codecs, so browsers skip what they can't decode. */
   type: string;
   /** Only offered to viewports that match, like small phones. */
   media?: string;
   width: number;
   height: number;
   bytes: number;
   crf: number;
   /** Mean and 1st-percentile VMAF against the original at this size. */
   vmaf: { mean: number; p1: number };
};

/** A video's entry in src/data/media.json, written by bin/encode-media.mts. */
export type EncodedVideo = {
   width: number;
   height: number;
   duration: number;
   /** A frame from the video, for when the post's still is another shape. */
   poster: string;
   sources: VideoSource[];
};

export type MediaManifest = Record<string, EncodedVideo>;

/**
 * The encoded variants of a video, keyed by the `src` posts use. Undefined
 * for a video `pnpm media:encode` hasn't processed yet.
 */
export function encodedVideo(src: string): EncodedVideo | undefined {
   return (manifest as MediaManifest)[src];
}
