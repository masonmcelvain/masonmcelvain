import rss from "@astrojs/rss";
import type { APIRoute } from "astro";
import { getCollection } from "astro:content";
import { byDateDescending } from "@/lib/dates";

export const GET: APIRoute = async ({ site }) => {
   const posts = (await getCollection("posts")).sort(byDateDescending);

   return rss({
      title: "Mason's blog",
      description: "Posts by Mason McElvain",
      site: site!,
      items: posts.map((post) => ({
         title: post.data.title,
         description: post.data.description,
         pubDate: post.data.date,
         link: `/blog/${post.id}`,
      })),
      customData: "<language>en-us</language>",
      trailingSlash: false,
   });
};
