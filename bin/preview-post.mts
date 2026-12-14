import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { renderPostEmail } from "@/email/render";

// Writes the email version of a post to .tmp/ for previewing in a browser.
// Replaces the Next.js dev-only /email-preview/[slug] route: the MDX compile
// step uses dynamic code evaluation, which Cloudflare Workers don't allow.
async function main() {
   const slug = process.argv[2];
   if (!slug) {
      console.error("Usage: pnpm email:preview <post-slug>");
      process.exit(1);
   }

   const rendered = await renderPostEmail(slug);
   if (!rendered) {
      console.error(`No post found for slug "${slug}"`);
      process.exit(1);
   }

   const outDir = path.join(process.cwd(), ".tmp");
   await mkdir(outDir, { recursive: true });
   const outFile = path.join(outDir, `email-${slug}.html`);
   await writeFile(outFile, rendered.html);
   console.log(`Wrote ${outFile}`);
}

void main();
