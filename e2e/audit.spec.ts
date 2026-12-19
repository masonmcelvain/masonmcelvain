import AxeBuilder from "@axe-core/playwright";
import type { APIRequestContext, Page } from "@playwright/test";
import { expect, test } from "./fixtures";

// Accessibility and SEO checks for every page in the sitemap, so a new post
// is audited without being listed here. The 404 page is left out of the
// sitemap on purpose, so it's added by hand.
//
// Each check uses expect.soft, so one run reports every failing page rather
// than stopping at the first.

const SITE = "https://masonmcelvain.com";
const NOT_FOUND = "/blog/no-such-post";

// The WCAG 2.2 A and AA rules axe can check automatically.
const WCAG_TAGS = [
   "wcag2a",
   "wcag2aa",
   "wcag21a",
   "wcag21aa",
   "wcag22a",
   "wcag22aa",
];

// Search results cut descriptions off at about 160 characters. There's no
// minimum: the posts' short, hand-written descriptions are deliberate.
const MAX_DESCRIPTION_LENGTH = 160;

/** The site paths in the built sitemap, such as "/" and "/blog/summer-26". */
async function sitemapPaths(request: APIRequestContext): Promise<string[]> {
   const locs = async (url: string) => {
      const response = await request.get(url);
      expect(response.status(), url).toBe(200);
      const xml = await response.text();
      return [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]!);
   };
   const sitemaps = await locs("/sitemap-index.xml");
   const pages = (
      await Promise.all(sitemaps.map((url) => locs(new URL(url).pathname)))
   ).flat();
   expect(pages.length).toBeGreaterThan(0);
   return pages.map((url) => {
      expect(url.startsWith(SITE), `${url} is on ${SITE}`).toBe(true);
      return new URL(url).pathname;
   });
}

async function expectNoAxeViolations(page: Page, label: string) {
   const { violations } = await new AxeBuilder({ page })
      .withTags(WCAG_TAGS)
      .analyze();
   // Report rule, impact and the offending elements, not axe's whole result.
   const summary = violations.map((v) => ({
      rule: v.id,
      impact: v.impact,
      help: v.help,
      targets: v.nodes.map((node) => node.target.join(" ")),
   }));
   expect.soft(summary, label).toEqual([]);
}

for (const colorScheme of ["light", "dark"] as const) {
   test(`no WCAG violations in ${colorScheme} mode`, async ({
      page,
      request,
   }) => {
      await page.emulateMedia({ colorScheme });
      for (const path of [...(await sitemapPaths(request)), NOT_FOUND]) {
         await page.goto(path);
         await expectNoAxeViolations(page, `${path} (${colorScheme})`);
      }
   });
}

test("every sitemap page has complete, indexable metadata", async ({
   page,
   request,
}) => {
   const titles = new Map<string, string>();
   const descriptions = new Map<string, string>();

   for (const path of await sitemapPaths(request)) {
      const response = await page.goto(path);
      expect.soft(response?.status(), path).toBe(200);

      const head = page.locator("head");
      const meta = (selector: string) =>
         head.locator(selector).first().getAttribute("content");

      const title = await page.title();
      expect.soft(title, `${path} has a title`).not.toBe("");
      const otherTitle = titles.get(title);
      expect
         .soft(otherTitle, `${path} shares its title with ${otherTitle}`)
         .toBeUndefined();
      titles.set(title, path);

      const description = (await meta('meta[name="description"]')) ?? "";
      expect.soft(description, `${path} has a description`).not.toBe("");
      expect
         .soft(description.length, `${path} description: "${description}"`)
         .toBeLessThanOrEqual(MAX_DESCRIPTION_LENGTH);
      const otherDescription = descriptions.get(description);
      expect
         .soft(
            otherDescription,
            `${path} shares its description with ${otherDescription}`,
         )
         .toBeUndefined();
      descriptions.set(description, path);

      // A sitemap page must be indexable and name itself as canonical, at
      // the extensionless, slash-free URL the site serves.
      expect
         .soft(head.locator('meta[name="robots"][content*="noindex"]'), path)
         .toHaveCount(0);
      expect
         .soft(
            await head.locator('link[rel="canonical"]').getAttribute("href"),
            `${path} canonical`,
         )
         .toBe(new URL(path, SITE).href);

      expect.soft(await page.getAttribute("html", "lang"), path).toBe("en");
      expect.soft(page.locator("h1"), `${path} has one h1`).toHaveCount(1);

      expect.soft(await meta('meta[property="og:title"]'), path).toBe(title);
      expect
         .soft(await meta('meta[property="og:description"]'), path)
         .toBe(description);
      expect
         .soft(await meta('meta[property="og:url"]'), path)
         .toBe(new URL(path, SITE).href);
      expect
         .soft(await meta('meta[property="og:image:alt"]'), path)
         .toBeTruthy();
      expect
         .soft(await meta('meta[name="twitter:card"]'), path)
         .toBe("summary_large_image");

      // Share images are built with the site, so fetch them from the preview
      // server rather than production.
      const image = await meta('meta[property="og:image"]');
      expect.soft(image, `${path} og:image`).toMatch(/^https:\/\//);
      if (image) {
         const imageResponse = await request.get(new URL(image).pathname);
         expect
            .soft(imageResponse.status(), `${path} og:image ${image}`)
            .toBe(200);
      }
   }
});

test("the 404 page is kept out of search results", async ({ page }) => {
   await page.goto(NOT_FOUND);
   await expect(page.locator('meta[name="robots"]')).toHaveAttribute(
      "content",
      /noindex/,
   );
   await expect(page.locator('link[rel="canonical"]')).toHaveCount(0);
});

test("every internal link resolves", async ({ page, request }) => {
   // Link target -> a page that links to it, for the failure message.
   const links = new Map<string, string>();
   for (const path of await sitemapPaths(request)) {
      await page.goto(path);
      const hrefs = await page
         .locator("a[href]")
         .evaluateAll((anchors) =>
            anchors.map((a) => (a as HTMLAnchorElement).href),
         );
      for (const href of hrefs) {
         const url = new URL(href);
         // Same-origin links, and absolute links to the production site.
         if (url.origin !== new URL(page.url()).origin && url.origin !== SITE) {
            continue;
         }
         if (!links.has(url.pathname)) {
            links.set(url.pathname, path);
         }
      }
   }
   expect(links.size).toBeGreaterThan(0);

   for (const [target, from] of links) {
      const response = await request.get(target, { maxRedirects: 0 });
      expect
         .soft(response.status(), `${target} (linked from ${from})`)
         .toBe(200);
   }
});
