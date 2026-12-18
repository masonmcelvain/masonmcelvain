/** Phones and tablets. Keep in step with the `touch` variant in global.css. */
export const isTouch = window.matchMedia(
   "(hover: none) and (pointer: coarse)",
).matches;
