import rss from "@astrojs/rss";
import type { APIRoute } from "astro";
import { getCollection } from "astro:content";

export const GET: APIRoute = async ({ site }) => {
   const posts = (await getCollection("posts")).sort((a, b) =>
      a.data.date < b.data.date ? 1 : -1,
   );

   return rss({
      title: "Mason's blog",
      description: "Posts by Mason McElvain",
      site: site!,
      items: posts.map((post) => ({
         title: post.data.title,
         description: post.data.description,
         // YYYY-MM-DD parses as UTC midnight.
         pubDate: new Date(post.data.date),
         link: `/blog/${post.id}`,
      })),
      customData: "<language>en-us</language>",
      trailingSlash: false,
   });
};
