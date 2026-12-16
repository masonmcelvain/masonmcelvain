import { test as base, expect } from "@playwright/test";

/**
 * Fails any test whose page throws an uncaught error or breaks the Content
 * Security Policy, and keeps post images
 * and videos off the network: the tests are about the page's scripts, not
 * the media on R2.
 */
export const test = base.extend<{ pageErrors: Error[] }>({
   pageErrors: [
      async ({ page }, use) => {
         const errors: Error[] = [];
         page.on("pageerror", (error) => errors.push(error));
         page.on("console", (message) => {
            if (
               message.type() === "error" &&
               message.text().includes("Content Security Policy")
            ) {
               errors.push(new Error(message.text()));
            }
         });
         await page.route(/^https:\/\/media\.masonmcelvain\.com\//, (route) =>
            route.abort(),
         );
         await use(errors);
         expect(
            errors,
            "uncaught errors and CSP violations on the page",
         ).toEqual([]);
      },
      { auto: true },
   ],
});

export { expect };
