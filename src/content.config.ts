import { defineCollection } from "astro:content";
import { glob } from "astro/loaders";
import { z } from "astro/zod";

// Posts render twice from the same MDX: the site page and the newsletter
// email (src/pages/blog/[slug]/email.astro).
const posts = defineCollection({
   loader: glob({ pattern: "*.mdx", base: "./src/content/posts" }),
   schema: z.object({
      title: z.string(),
      // YYYY-MM-DD string, sorted lexically.
      date: z.string(),
      description: z.string().optional(),
      // Path under https://media.masonmcelvain.com, e.g. /blog/x/y.jpg
      image: z.string(),
      imageAlt: z.string(),
   }),
});

export const collections = { posts };
