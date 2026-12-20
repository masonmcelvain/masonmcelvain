import { expect, test } from "./fixtures";

test.describe("on a phone", () => {
   test.use({
      viewport: { width: 390, height: 844 },
      isMobile: true,
      hasTouch: true,
   });

   test("collage photos span the screen without causing sideways scroll", async ({
      page,
   }) => {
      await page.goto("/");
      const photo = page.locator("main label:has(picture)").first();
      for (const element of [photo.locator(".."), photo]) {
         await element.scrollIntoViewIfNeeded();
         const box = await element.boundingBox();
         expect(box?.x).toBe(0);
         expect(box?.width).toBe(390);
      }
      expect(
         await page.evaluate(() => document.documentElement.scrollWidth),
      ).toBe(390);
   });
});
