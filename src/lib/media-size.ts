import { inferRemoteSize } from "astro:assets";
import { mediaEntry, mediaUrl } from "./media";

/**
 * An image's size. Pipeline images have it in the manifest; older ones are
 * read from R2 at build time. Kept out of media.ts because astro:assets only
 * resolves inside Astro, and the email scripts import media.ts too.
 */
export async function mediaSize(src: string) {
   const entry = mediaEntry(src);
   if (entry?.kind === "image") {
      return { width: entry.width, height: entry.height };
   }
   return inferRemoteSize(mediaUrl(src));
}
