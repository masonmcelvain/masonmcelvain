import { test as base, expect } from "@playwright/test";

/**
 * Fails any test whose page throws an uncaught error, and keeps post images
 * and videos off the network: the tests are about the page's scripts, not
 * the media on R2.
 */
export const test = base.extend<{ pageErrors: Error[] }>({
   pageErrors: [
      async ({ page }, use) => {
         const errors: Error[] = [];
         page.on("pageerror", (error) => errors.push(error));
         await page.route(/^https:\/\/media\.masonmcelvain\.com\//, (route) =>
            route.abort(),
         );
         await use(errors);
         expect(errors, "uncaught errors on the page").toEqual([]);
      },
      { auto: true },
   ],
});

export { expect };
