/**
 * Format a post's YYYY-MM-DD date. Pinned to UTC so the output doesn't depend
 * on the build machine's time zone (`new Date("2026-08-10")` is UTC midnight).
 */
export function formatPostDate(date: string) {
   return new Date(date).toLocaleDateString("en-US", {
      year: "numeric",
      month: "long",
      day: "numeric",
      timeZone: "UTC",
   });
}
