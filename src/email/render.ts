import { dev } from "astro";
import { convert } from "html-to-text";
import { postUrl } from "./styles";

export interface PostEmailRender {
   subject: string;
   postUrl: string;
   html: string;
   text: string;
}

/**
 * Render a post's newsletter email. Astro's dev server renders the email
 * page (src/pages/blog/[slug]/email.astro) from the same MDX the site uses;
 * this strips what the dev server adds and derives the plain-text part.
 * Returns null when there's no post with that slug.
 */
export async function renderPostEmail(
   slug: string,
): Promise<PostEmailRender | null> {
   const server = await dev({
      root: process.cwd(),
      logLevel: "error",
      server: { port: 0 },
      devToolbar: { enabled: false },
   });
   let page: string;
   try {
      const response = await fetch(
         `http://localhost:${server.address.port}/blog/${encodeURIComponent(slug)}/email`,
      );
      if (response.status === 404) {
         return null;
      }
      if (!response.ok) {
         throw new Error(`Rendering the email failed: HTTP ${response.status}`);
      }
      page = await response.text();
   } finally {
      await server.stop();
   }

   const html = page
      // Scripts Astro and its integrations inject (Vite client, Sentry,
      // prefetch). Email clients strip them anyway.
      .replace(/<script\b[^>]*>[\s\S]*?<\/script>/g, "")
      // Sentry's tracing meta tags.
      .replace(/<meta name="sentry-[^"]*"[^>]*>\s*/g, "")
      // Dev-only source annotations.
      .replace(/\sdata-astro-source-(?:file|loc)="[^"]*"/g, "");
   const titleHtml = /<title>([\s\S]*?)<\/title>/.exec(html)?.[1] ?? "";

   return {
      subject: convert(titleHtml, { wordwrap: false }),
      postUrl: postUrl(slug),
      html,
      text: toPlainText(html),
   };
}

// Same plain-text options @react-email/render used, so the text part of the
// email reads as it did before.
function toPlainText(html: string) {
   return convert(html, {
      wordwrap: false,
      selectors: [
         { selector: "img", format: "skip" },
         { selector: "[data-skip-in-text=true]", format: "skip" },
         {
            selector: "a",
            options: { linkBrackets: false, hideLinkHrefIfSameAsText: true },
         },
         ...["td", "th"].map((selector) => ({
            selector,
            format: "block",
            options: { leadingLineBreaks: 1, trailingLineBreaks: 1 },
         })),
      ],
   });
}
