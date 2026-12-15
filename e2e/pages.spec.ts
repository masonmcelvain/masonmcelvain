import { expect, test } from "./fixtures";

test("every page linked from the blog index renders", async ({ page }) => {
   await page.goto("/blog");
   const hrefs = await page
      .locator('main a[href^="/blog/"]')
      .evaluateAll((links) => [
         ...new Set(links.map((link) => link.getAttribute("href")!)),
      ]);
   expect(hrefs.length).toBeGreaterThan(0);

   for (const href of ["/", "/blog", ...hrefs]) {
      const response = await page.goto(href);
      expect(response?.status(), href).toBe(200);
      await expect(page.locator("h1").first(), href).toBeVisible();
   }
});

test("unknown pages get the 404 page", async ({ page }) => {
   const response = await page.goto("/blog/no-such-post");
   expect(response?.status()).toBe(404);
});
