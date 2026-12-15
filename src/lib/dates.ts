/**
 * Format a post's date. Pinned to UTC so the output doesn't depend on the
 * build machine's time zone (frontmatter dates are UTC midnight).
 */
export function formatPostDate(date: Date) {
   return date.toLocaleDateString("en-US", {
      year: "numeric",
      month: "long",
      day: "numeric",
      timeZone: "UTC",
   });
}

/** Newest first. */
export function byDateDescending(
   a: { data: { date: Date } },
   b: { data: { date: Date } },
) {
   return b.data.date.getTime() - a.data.date.getTime();
}
