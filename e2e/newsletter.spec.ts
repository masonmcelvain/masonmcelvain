import { expect, test } from "./fixtures";

const form = (page: import("@playwright/test").Page) =>
   page.locator("email-subscription");

test("subscribing sends the address and thanks the reader", async ({
   page,
}) => {
   // Resend is never called from tests: answer the action the way Astro
   // serializes a successful result.
   let body = "";
   await page.route("**/_actions/subscribe", async (route) => {
      body = route.request().postData() ?? "";
      await route.fulfill({
         contentType: "application/json+devalue",
         body: '[{"success":1},true]',
      });
   });
   await page.goto("/blog");

   const subscription = form(page);
   await subscription.getByLabel("Email address").fill("reader@example.com");
   await subscription.getByRole("button", { name: "Subscribe" }).click();

   await expect(
      subscription.getByText("Thanks for subscribing!"),
   ).toBeVisible();
   await expect(subscription.getByLabel("Email address")).toHaveValue("");
   expect(body).toContain("reader@example.com");
});

test("the server rejects a malformed address", async ({ page }) => {
   // "a@b" passes the browser's type="email" check but not the action's
   // schema, so this reaches the real action without calling Resend.
   await page.goto("/blog");
   const subscription = form(page);
   await subscription.getByLabel("Email address").fill("a@b");
   await subscription.getByRole("button", { name: "Subscribe" }).click();

   await expect(
      subscription.getByText("Please enter a valid email"),
   ).toBeVisible();
});

test("rapid repeat submissions are turned away", async ({ page }) => {
   await page.route("**/_actions/subscribe", (route) =>
      route.fulfill({
         contentType: "application/json+devalue",
         body: '[{"success":1},true]',
      }),
   );
   await page.goto("/blog");
   const subscription = form(page);
   const input = subscription.getByLabel("Email address");
   const button = subscription.getByRole("button", { name: "Subscribe" });

   for (let i = 0; i < 4; i++) {
      await input.fill("reader@example.com");
      await button.click();
   }
   await expect(subscription.getByText("You're silly")).toBeVisible();
});
