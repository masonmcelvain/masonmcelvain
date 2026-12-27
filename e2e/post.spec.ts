import { expect, test } from "./fixtures";

// A post with a table of contents, carousels and videos. Swap it for another
// if it's ever rewritten without them.
const POST = "/blog/fall-26";

test.describe("keyboard shortcuts", () => {
   test.use({ viewport: { width: 1280, height: 800 } });

   test("j, k, G and g scroll the page", async ({ page }) => {
      await page.goto(POST);
      const legend = page.getByRole("button", {
         name: "Dismiss keyboard shortcuts",
      });
      await expect(legend).toBeVisible();
      const scrollY = () => page.evaluate(() => window.scrollY);

      await page.keyboard.press("j");
      await expect.poll(scrollY).toBe(150);
      await page.keyboard.press("k");
      await expect.poll(scrollY).toBe(0);

      await page.keyboard.press("Shift+G");
      await expect
         .poll(() =>
            page.evaluate(
               () =>
                  window.scrollY + window.innerHeight >=
                  document.documentElement.scrollHeight - 2,
            ),
         )
         .toBe(true);
      await page.keyboard.press("g");
      await expect.poll(scrollY).toBe(0);

      await legend.click();
      await expect(legend).toBeHidden();
   });

   test("are ignored with modifier keys", async ({ page }) => {
      await page.goto(POST);
      await page.keyboard.press("Control+j");
      await page.keyboard.press("Alt+j");
      // Give a would-be scroll animation time to run.
      await page.waitForTimeout(300);
      expect(await page.evaluate(() => window.scrollY)).toBe(0);
   });

   test("are ignored while typing", async ({ page }) => {
      await page.goto(POST);
      const input = page.getByLabel("Email address");
      // Focusing the footer input scrolls to it; wait for that to settle.
      await input.focus();
      const scrollY = () => page.evaluate(() => window.scrollY);
      let settled = -1;
      await expect
         .poll(async () => settled === (settled = await scrollY()))
         .toBe(true);

      await input.pressSequentially("jjj");
      await page.waitForTimeout(300);
      await expect(input).toHaveValue("jjj");
      expect(await scrollY()).toBe(settled);
   });
});

test.describe("table of contents", () => {
   test("the popover jumps to a heading and closes", async ({ page }) => {
      await page.setViewportSize({ width: 390, height: 800 });
      await page.goto(POST);
      const popover = page.locator("#toc-popover");

      await page.getByRole("button", { name: "Table of contents" }).click();
      await expect(popover).toBeVisible();
      const link = popover.locator("[data-toc-link]").last();
      const id = await link.getAttribute("data-toc-link");
      await link.click();

      await expect(popover).toBeHidden();
      await expect(page).toHaveURL(new RegExp(`#${id}$`));
      await expect(link).toHaveAttribute("aria-current", "location");
   });

   test("the sidebar marks the heading being read", async ({ page }) => {
      await page.setViewportSize({ width: 1600, height: 900 });
      await page.goto(POST);
      const sidebar = page
         .getByRole("navigation", { name: "Table of contents" })
         .first();
      await expect(sidebar).toBeVisible();
      const links = sidebar.locator("[data-toc-link]");
      const first = links.first();
      const firstId = await first.getAttribute("data-toc-link");

      await page.evaluate(
         (id) => document.getElementById(id!)!.scrollIntoView(),
         firstId,
      );
      await expect(first).toHaveAttribute("aria-current", "location");
      await expect(sidebar.locator('[aria-current="location"]')).toHaveCount(1);
   });
});

test("carousel buttons and dots change the slide, looping at the ends", async ({
   page,
}) => {
   await page.goto(POST);
   const carousel = page.locator("image-carousel").first();
   await carousel.scrollIntoViewIfNeeded();
   const dots = carousel.getByRole("button", { name: /^Go to slide/ });
   const count = await dots.count();
   expect(count).toBeGreaterThan(1);
   const selected = () =>
      dots.evaluateAll((all) =>
         all.findIndex((dot) => dot.getAttribute("aria-current") === "true"),
      );

   await expect.poll(selected).toBe(0);
   await carousel.getByRole("button", { name: "Next slide" }).click();
   await expect.poll(selected).toBe(1);
   await dots.nth(0).click();
   await expect.poll(selected).toBe(0);
   await carousel.getByRole("button", { name: "Previous slide" }).click();
   await expect.poll(selected).toBe(count - 1);
});

test("quick clicks on a carousel arrow each move a slide", async ({ page }) => {
   await page.goto(POST);
   const carousel = page.locator("image-carousel").nth(1);
   await carousel.scrollIntoViewIfNeeded();
   const dots = carousel.getByRole("button", { name: /^Go to slide/ });
   // Click twice in one task, before the first scroll can get anywhere.
   await carousel
      .getByRole("button", { name: "Next slide" })
      .evaluate((button: HTMLButtonElement) => {
         button.click();
         button.click();
      });
   await expect(dots.nth(2)).toHaveAttribute("aria-current", "true");
   await expect
      .poll(() =>
         carousel
            .locator("[data-viewport]")
            .evaluate((el) => el.scrollLeft / el.clientWidth),
      )
      .toBe(2);
});

test("carousels scroll sideways with a trackpad", async ({ page }) => {
   await page.goto(POST);
   const carousel = page.locator("image-carousel").nth(1);
   await carousel.scrollIntoViewIfNeeded();
   await carousel.locator("[data-viewport]").hover();
   await page.mouse.wheel(600, 0);
   await expect(
      carousel.getByRole("button", { name: "Go to slide 2" }),
   ).toHaveAttribute("aria-current", "true");
});

test("carousels scroll with the arrow keys", async ({ page }) => {
   await page.goto(POST);
   const carousel = page.locator("image-carousel").nth(1);
   await carousel.getByRole("group", { name: "Photos" }).focus();
   await page.keyboard.press("ArrowRight");
   await expect(
      carousel.getByRole("button", { name: "Go to slide 2" }),
   ).toHaveAttribute("aria-current", "true");
});

test.describe("on a phone", () => {
   test.use({
      viewport: { width: 390, height: 844 },
      isMobile: true,
      hasTouch: true,
   });

   test("media spans the screen without causing sideways scroll", async ({
      page,
   }) => {
      await page.goto(POST);
      for (const media of [
         page.locator("header figure > div").first(),
         page.locator("video-with-caption figure > div").first(),
         page.locator("image-carousel [data-viewport]").first(),
      ]) {
         const box = await media.boundingBox();
         expect(box?.x).toBe(0);
         expect(box?.width).toBe(390);
         await expect(media).toHaveCSS("border-radius", "0px");
      }
      expect(
         await page.evaluate(() => document.documentElement.scrollWidth),
      ).toBe(390);
   });

   test("carousels load the slides next to the selected one", async ({
      page,
   }) => {
      await page.goto(POST);
      // The second carousel has enough slides for some to stay unloaded.
      const carousel = page.locator("image-carousel").nth(1);
      const loading = () =>
         carousel
            .locator("[data-viewport] img")
            .evaluateAll((all) =>
               all.map((img) => (img as HTMLImageElement).loading),
            );
      expect(new Set(await loading())).toEqual(new Set(["lazy"]));
      await carousel.scrollIntoViewIfNeeded();
      await expect
         .poll(loading)
         .toEqual(["eager", "eager", "lazy", "lazy", "lazy", "lazy"]);
   });

   test("carousels scroll natively and keep the dots in step", async ({
      page,
   }) => {
      await page.goto(POST);
      const carousel = page.locator("image-carousel").nth(1);
      await carousel.scrollIntoViewIfNeeded();
      const viewport = carousel.locator("[data-viewport]");
      await expect(viewport).toHaveCSS("scroll-snap-type", "x mandatory");
      const dots = carousel.getByRole("button", { name: /^Go to slide/ });

      await viewport.evaluate((el) =>
         el.scrollTo({ left: el.clientWidth, behavior: "instant" }),
      );
      await expect(dots.nth(1)).toHaveAttribute("aria-current", "true");
      await dots.nth(3).tap();
      await expect(dots.nth(3)).toHaveAttribute("aria-current", "true");
      await expect
         .poll(() => viewport.evaluate((el) => el.scrollLeft / el.clientWidth))
         .toBe(3);
   });

   test("videos play without controls until tapped", async ({ page }) => {
      // Media is off the network, so fake a successful start.
      await page.addInitScript(() => {
         HTMLMediaElement.prototype.play = async function () {
            this.dispatchEvent(new Event("playing"));
         };
      });
      await page.goto(POST);
      const figure = page.locator("video-with-caption").first();
      const video = figure.locator("video").first();

      await figure.getByRole("button", { name: "Play video" }).tap();
      await expect(video).not.toHaveAttribute("controls");
      const show = figure.getByRole("button", { name: "Show video controls" });
      await show.tap();
      await expect(video).toHaveAttribute("controls");
      await expect(show).toHaveCount(0);
   });
});

test.describe("without JavaScript", () => {
   test.use({ javaScriptEnabled: false });

   test("videos show a native player with a poster", async ({ page }) => {
      await page.goto(POST);
      const figure = page.locator("video-with-caption").first();
      await figure.scrollIntoViewIfNeeded();

      await expect(
         figure.getByRole("button", { name: "Play video" }),
      ).toBeHidden();
      const videos = figure.locator("video");
      await expect(videos).toHaveCount(2);
      await expect(videos.first()).toBeHidden();
      const fallback = figure.locator("video[data-noscript]");
      await expect(fallback).toBeVisible();
      await expect(fallback).toHaveAttribute("controls");
      await expect(fallback).toHaveAttribute("poster", /.+/);
   });
});
