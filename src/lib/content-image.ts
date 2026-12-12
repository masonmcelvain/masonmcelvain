import { getImage } from "astro:assets";
import { mediaUrl } from "@/lib/media";

// Same layout breakpoints the Next.js site used for post images.
export const CONTENT_IMAGE_SIZES =
   "(min-width: 1280px) 68.75rem, (min-width: 1024px) 60rem, 100vw";
const CONTENT_IMAGE_WIDTHS = [640, 960, 1280, 1920];

export type ContentImage = {
   src: string;
   srcset: string;
   sizes: string;
   width: number;
   height: number;
};

/**
 * Optimize an R2 post image at build time. `src` is a media path like
 * `/blog/summer-26/bryce.jpeg`. Astro downloads the original, writes resized
 * copies into the build output, and reports the original dimensions so
 * layouts can reserve space without waiting for the image to load.
 */
export async function getContentImage(src: string): Promise<ContentImage> {
   const image = await getImage({
      src: mediaUrl(src),
      inferSize: true,
      widths: CONTENT_IMAGE_WIDTHS,
      sizes: CONTENT_IMAGE_SIZES,
   });
   return {
      src: image.src,
      srcset: image.srcSet.attribute,
      sizes: CONTENT_IMAGE_SIZES,
      width: Number(image.attributes.width),
      height: Number(image.attributes.height),
   };
}
