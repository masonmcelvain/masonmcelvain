import { mediaUrl } from "@/lib/media";
import { SITE_ORIGIN } from "./constants";

// Inline styles for the email version of a post. Email clients ignore or
// strip most stylesheets, so every element carries its own styles.

export const FONT_STACK =
   "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif";

export const colors = {
   text: "#1a1a1a",
   subtle: "#6b7280",
   link: "#2563eb",
   border: "#e5e7eb",
};

// Space beside text. Media runs to the screen edges on phones, so the page
// wrapper can't have side padding, and Gmail drops the negative margins that
// would cancel it. Each text element carries this margin instead.
export const GUTTER = 16;

export const text = {
   fontFamily: FONT_STACK,
   fontSize: "16px",
   lineHeight: "1.6",
   color: colors.text,
   margin: `16px ${GUTTER}px`,
};

export const heading = {
   fontFamily: FONT_STACK,
   color: colors.text,
   lineHeight: "1.3",
};

export const link = {
   color: colors.link,
   textDecoration: "underline",
};

export const caption = {
   ...text,
   fontSize: "14px",
   color: colors.subtle,
   textAlign: "center",
   margin: `8px ${GUTTER}px 0`,
};

export const hr = {
   border: "none",
   borderTop: `1px solid ${colors.border}`,
   margin: `32px ${GUTTER}px`,
};

export const BODY_WIDTH = 600;
const MAX_FIGURE_HEIGHT = 640;
export const PHOTO_ASPECT = { portrait: 3 / 4, landscape: 4 / 3 };
export const VIDEO_ASPECT = { portrait: 9 / 16, landscape: 16 / 9 };
const MOBILE_VIDEO_HEIGHT = 840;
export const MOBILE_VIDEO_WIDTH = Math.round(
   MOBILE_VIDEO_HEIGHT * VIDEO_ASPECT.portrait,
);
export const CAROUSEL_HEIGHT = 320;

export function figureWidth(aspectRatio: number) {
   return Math.min(BODY_WIDTH, Math.round(MAX_FIGURE_HEIGHT * aspectRatio));
}

// Resize email images with Cloudflare Image Transformations on the site's
// zone. width=1200 is 2x the 600px email width. No format=auto: some email
// clients and image proxies mishandle WebP/AVIF, so keep the source format.
export function emailImageUrl(src: string) {
   return `${SITE_ORIGIN}/cdn-cgi/image/width=1200,quality=75,fit=scale-down/${mediaUrl(src)}`;
}

/** Absolute URL of the post an email page renders. */
export function postUrl(slug: string | undefined) {
   return `${SITE_ORIGIN}/blog/${slug}`;
}
