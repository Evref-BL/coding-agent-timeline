// The replay of what is in view, in place of the timeline. The film's tests
// test the picture itself; test/page/viewer.test.ts, the replay through new data.
import assert from "node:assert/strict";
import { test } from "@playwright/test";
import { errors, fitsHeld, page, press, setUp } from "./helpers.ts";

setUp();

const replay = () => page.locator("#replay");
const position = () => replay().getByLabel("Position");
const at = async () => Number(await position().inputValue());

/** Points at the timeline, a share `of` its width in, and presses P. */
async function pointAndPress(of: number) {
  const box = (await page.locator("#tl").boundingBox())!;
  await page.mouse.move(box.x + box.width * of, box.y + box.height / 2);
  await page.keyboard.press("p");
  await replay().locator("canvas[data-part=stage]").waitFor();
}

test("P shows the replay at the moment pointed at, and Esc gives the timeline back", async () => {
  await press("All");
  // The fixture's work fills the first half of All.
  await pointAndPress(0.25);
  const middle = await at();
  assert.ok(middle > 0, "not at the start");
  assert.equal(await page.locator("#replayBtn").getAttribute("aria-pressed"), "true");
  // Its picture is drawn.
  assert.ok(
    await replay()
      .locator("canvas[data-part=stage]")
      .evaluate(
        (c: HTMLCanvasElement) => new Set(c.getContext("2d")!.getImageData(0, 0, c.width, c.height).data).size > 20,
      ),
  );
  await page.keyboard.press("Escape");
  assert.ok(await replay().isHidden());
  await pointAndPress(0.35);
  const later = await at();
  assert.ok(later > middle, `${later} after ${middle}, where pointed at later`);
  // P again goes back too.
  await page.keyboard.press("p");
  assert.ok(await replay().isHidden());
  assert.equal(await page.locator("#replayBtn").getAttribute("aria-pressed"), "false");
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
  assert.match((await replay().locator(".parts").getAttribute("aria-label"))!, /: no call runs\.$/);
  // A range without that time, then one with it again: the picture is back at it.
  await press("Week");
  await press("All");
  await page.waitForFunction(
    (was) => Number(document.querySelector<HTMLInputElement>("#replay [type=range]")!.value) === was,
    later,
  );
  assert.deepEqual(errors, []);
});

test("Replay opens at the range's start, plays on, and follows the range", async () => {
  await press("All");
  await page.locator("#replayBtn").click();
  assert.equal(await at(), 0);
  // It takes the focus, on what plays it.
  assert.equal(await page.evaluate(() => document.activeElement!.textContent), "Play");
  await replay().locator("[data-a=play]").click();
  await page.waitForFunction(
    () => Number(document.querySelector<HTMLInputElement>("#replay [type=range]")!.value) > 300,
  );
  await replay().locator("[data-a=play]").click();
  const length = await position().getAttribute("max");
  // Another range makes another film, of what is then in view.
  await press("Week");
  await page.waitForFunction(
    (before) => document.querySelector<HTMLInputElement>("#replay [type=range]")!.max !== before,
    length,
  );
  assert.ok(await replay().locator(".parts").isVisible());
  assert.deepEqual(errors, []);
});

test("The replay and Align take the timeline's place in turn", async () => {
  await page.locator("#replayBtn").click();
  await page.locator("#alignBtn").click();
  assert.ok(await replay().isHidden());
  assert.ok(await page.locator("#align").isVisible());
  await page.locator("#replayBtn").click();
  assert.ok(await page.locator("#align").isHidden());
  assert.equal(await page.locator("#alignBtn").getAttribute("aria-pressed"), "false");
  // Esc in its own controls leaves it, and gives the focus to its button.
  await position().focus();
  await page.keyboard.press("Escape");
  assert.ok(await replay().isHidden());
  assert.equal(await page.evaluate(() => document.activeElement!.id), "replayBtn");
  // P too.
  await page.keyboard.press("Enter");
  await position().focus();
  await page.keyboard.press("p");
  assert.ok(await replay().isHidden());
  assert.equal(await page.evaluate(() => document.activeElement!.id), "replayBtn");
  assert.deepEqual(errors, []);
});

test("the replay fills the timeline's place, and does not scroll, whatever its size", async () => {
  await press("All");
  await page.locator("#replayBtn").click();
  const box = replay().locator(".parts");
  await box.waitFor();
  // The counts and the legend give it their room.
  assert.ok(await page.locator(".stats").isHidden());
  for (const width of [1000, 1200, 1600])
    for (let height = 600; height <= 900; height += 20) {
      await page.setViewportSize({ width, height });
      const held = await fitsHeld("#replay .parts", height);
      const overflow = await box.evaluate((b) => b.scrollHeight - b.clientHeight);
      assert.ok(held, `at ${width}x${height}px it scrolls by ${overflow}px`);
      // Its picture is the box's size: its header is as wide as the box.
      const [canvas, inside] = await box.evaluate((b) => [
        b.querySelector("canvas[data-part=top]")!.getBoundingClientRect().width,
        b.clientWidth,
      ]);
      assert.ok(Math.abs(canvas - inside) < 1, `${canvas} in ${inside}`);
    }
  await page.keyboard.press("Escape");
  assert.ok(await page.locator(".stats").isVisible());
  assert.deepEqual(errors, []);
});

test("Film… saves what the replay shows, at the time it shows", async () => {
  await press("All");
  await pointAndPress(0.25);
  const shown = await at();
  await replay().locator("[data-a=film]").click();
  const film = page.locator("dialog.filmView");
  await film.waitFor();
  // It opens paused at the replay's time, which the film of a capped length puts at its own place.
  assert.equal(await film.locator("[data-a=play]").innerText(), "Play");
  assert.ok(Number(await film.getByLabel("Position").inputValue()) > 0, `from ${shown}`);
  await film.locator("[data-a=close]").click();
  await page.waitForFunction(() => !document.querySelector<HTMLDialogElement>("dialog.filmView")?.open);
  assert.equal(await page.evaluate(() => document.activeElement!.getAttribute("data-a")), "film");
  assert.deepEqual(errors, []);
});
