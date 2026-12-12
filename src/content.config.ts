import { defineCollection } from "astro:content";
import { glob } from "astro/loaders";
import { z } from "astro/zod";

// Posts are plain MDX files so the email tooling (lib/posts.ts,
// bin/send-post.mts) can keep reading them with plain fs.
const posts = defineCollection({
   loader: glob({ pattern: "*.mdx", base: "./src/content/posts" }),
   schema: z.object({
      title: z.string(),
      // YYYY-MM-DD string, sorted lexically like lib/posts.ts does.
      date: z.string(),
      description: z.string().optional(),
      // Path under https://media.masonmcelvain.com, e.g. /blog/x/y.jpg
      image: z.string(),
      imageAlt: z.string(),
   }),
});

export const collections = { posts };
