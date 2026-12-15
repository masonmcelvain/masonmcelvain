import A from "./A.astro";
import Blockquote from "./Blockquote.astro";
import H2 from "./H2.astro";
import H3 from "./H3.astro";
import H4 from "./H4.astro";
import Hr from "./Hr.astro";
import ImageCarousel from "./ImageCarousel.astro";
import ImageWithCaption from "./ImageWithCaption.astro";
import Li from "./Li.astro";
import Ol from "./Ol.astro";
import P from "./P.astro";
import Ul from "./Ul.astro";
import VideoWithCaption from "./VideoWithCaption.astro";

/**
 * Email versions of the components post MDX uses, plus inline-styled
 * markdown elements in place of the site's Tailwind prose styles.
 */
export const emailComponents = {
   ImageCarousel,
   ImageWithCaption,
   VideoWithCaption,
   h2: H2,
   h3: H3,
   h4: H4,
   p: P,
   a: A,
   ul: Ul,
   ol: Ol,
   li: Li,
   blockquote: Blockquote,
   hr: Hr,
};
