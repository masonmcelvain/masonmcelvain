import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { renderPostEmail } from "@/email/render";

// Writes the email version of a post (HTML and plain text) to .tmp/ for
// previewing in a browser.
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
   await writeFile(path.join(outDir, `email-${slug}.txt`), rendered.text);
   console.log(`Wrote ${outFile} (and .txt)`);
}

void main();
