// Moment: the picture of a moment of what is in view, in place of the
// timeline. The film's tests test the picture itself.
import assert from "node:assert/strict";
import { test } from "@playwright/test";
import { errors, page, press, setUp } from "./helpers.ts";

setUp();

const moment = () => page.locator("#moment");
const position = () => moment().getByLabel("Position");
const at = async () => Number(await position().inputValue());

/** Points at the timeline, a share `of` its width in, and presses P. */
async function pointAndPress(of: number) {
  const box = (await page.locator("#tl").boundingBox())!;
  await page.mouse.move(box.x + box.width * of, box.y + box.height / 2);
  await page.keyboard.press("p");
  await moment().locator("canvas[data-part=stage]").waitFor();
}

test("P shows the picture of the moment pointed at, and Esc gives the timeline back", async () => {
  await press("All");
  // The fixture's work fills the first half of All.
  await pointAndPress(0.25);
  const middle = await at();
  assert.ok(middle > 0, "not at the start");
  assert.equal(await page.locator("#momentBtn").getAttribute("aria-pressed"), "true");
  // Its picture is drawn.
  assert.ok(
    await moment()
      .locator("canvas[data-part=stage]")
      .evaluate(
        (c: HTMLCanvasElement) => new Set(c.getContext("2d")!.getImageData(0, 0, c.width, c.height).data).size > 20,
      ),
  );
  await page.keyboard.press("Escape");
  assert.ok(await moment().isHidden());
  await pointAndPress(0.35);
  const later = await at();
  assert.ok(later > middle, `${later} after ${middle}, where pointed at later`);
  // P again goes back too.
  await page.keyboard.press("p");
  assert.ok(await moment().isHidden());
  assert.equal(await page.locator("#momentBtn").getAttribute("aria-pressed"), "false");
  assert.deepEqual(errors, []);
});

test("a moment where nothing happens is that moment, kept while the range leaves it", async () => {
  await press("All");
  // After the fixture's last call.
  await pointAndPress(0.7);
  const early = await at();
  await page.keyboard.press("Escape");
  await pointAndPress(0.9);
  const later = await at();
  assert.ok(early > 0 && later > early, `${early} then ${later}`);
  // Its time, in words, with its day.
  assert.match((await position().getAttribute("aria-valuetext"))!, /\d{4}/);
  assert.match((await moment().locator(".parts").getAttribute("aria-label"))!, /: no call runs\.$/);
  // A range without that time, then one with it again: the picture is back at it.
  await press("Week");
  await press("All");
  await page.waitForFunction(
    (was) => Number(document.querySelector<HTMLInputElement>("#moment [type=range]")!.value) === was,
    later,
  );
  assert.deepEqual(errors, []);
});

test("Moment opens at the range's start, plays on, and follows the range", async () => {
  await press("All");
  await page.locator("#momentBtn").click();
  assert.equal(await at(), 0);
  // It takes the focus, on what plays it.
  assert.equal(await page.evaluate(() => document.activeElement!.textContent), "Play");
  await moment().locator("[data-a=play]").click();
  await page.waitForFunction(
    () => Number(document.querySelector<HTMLInputElement>("#moment [type=range]")!.value) > 300,
  );
  await moment().locator("[data-a=play]").click();
  const length = await position().getAttribute("max");
  // Another range makes another film, of what is then in view.
  await press("Week");
  await page.waitForFunction(
    (before) => document.querySelector<HTMLInputElement>("#moment [type=range]")!.max !== before,
    length,
  );
  assert.ok(await moment().locator(".parts").isVisible());
  assert.deepEqual(errors, []);
});

test("Moment and Align take the timeline's place in turn", async () => {
  await page.locator("#momentBtn").click();
  await page.locator("#alignBtn").click();
  assert.ok(await moment().isHidden());
  assert.ok(await page.locator("#align").isVisible());
  await page.locator("#momentBtn").click();
  assert.ok(await page.locator("#align").isHidden());
  assert.equal(await page.locator("#alignBtn").getAttribute("aria-pressed"), "false");
  // Esc in its own controls leaves it, and gives the focus to its button.
  await position().focus();
  await page.keyboard.press("Escape");
  assert.ok(await moment().isHidden());
  assert.equal(await page.evaluate(() => document.activeElement!.id), "momentBtn");
  // P too.
  await page.keyboard.press("Enter");
  await position().focus();
  await page.keyboard.press("p");
  assert.ok(await moment().isHidden());
  assert.equal(await page.evaluate(() => document.activeElement!.id), "momentBtn");
  assert.deepEqual(errors, []);
});

test("a moment that fits does not scroll, whatever its size", async () => {
  await press("Day");
  await page.locator("#momentBtn").click();
  const box = moment().locator(".parts");
  await box.waitFor();
  for (const width of [1000, 1200])
    for (let height = 600; height <= 760; height += 8) {
      await page.setViewportSize({ width, height });
      await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
      const overflow = await box.evaluate((b) => b.scrollHeight - b.clientHeight);
      assert.equal(overflow, 0, `at ${width}x${height}px`);
    }
  assert.deepEqual(errors, []);
});
