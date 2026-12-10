import assert from "node:assert/strict";
import { test } from "@playwright/test";
import { setUp, page, errors, view, tooltips } from "./helpers.ts";

setUp();

async function setRange(from = "2026-11-02T10:00", to = "2026-11-02T18:00") {
  await page.fill("#from", from);
  await page.fill("#to", to);
  await page.locator("#to").press("Enter");
}

async function overviewWindow() {
  return page.locator("#ov").evaluate((canvas: HTMLCanvasElement) => {
    const ctx = canvas.getContext("2d")!,
      style = getComputedStyle(canvas),
      helper = document.createElement("canvas").getContext("2d")!;
    helper.fillStyle = style.getPropertyValue("--band").trim();
    helper.fillRect(0, 0, 1, 1);
    const color = helper.getImageData(0, 0, 1, 1).data,
      scale = canvas.width / canvas.clientWidth,
      y = Math.floor(canvas.clientHeight * 0.6 * scale),
      pixels = ctx.getImageData(0, y, canvas.width, 1).data;
    let first = -1,
      last = -1;
    for (let x = 0; x < canvas.width; x++) {
      const i = x * 4;
      if (pixels[i] === color[0] && pixels[i + 1] === color[1] && pixels[i + 2] === color[2]) {
        if (first < 0) first = x;
        last = x;
      }
    }
    return { first: first / scale, last: last / scale };
  });
}

test("the range strip moves and resizes its window, previews drags, and picks a new range outside", async () => {
  await setRange();
  const strip = page.locator("#ov"),
    before = await view(),
    box = await strip.boundingBox(),
    old = await overviewWindow(),
    originalCanvas = await strip.evaluate((c: HTMLCanvasElement) => c.toDataURL());
  await page.mouse.move(box!.x + (old.first + old.last) / 2, box!.y + 20);
  assert.equal(await strip.evaluate((c: HTMLCanvasElement) => getComputedStyle(c).cursor), "grab");
  await page.mouse.down();
  await page.mouse.move(box!.x + (old.first + old.last) / 2 + 25, box!.y + 20);
  const preview = await strip.evaluate((c: HTMLCanvasElement) => c.toDataURL());
  assert.notEqual(preview, originalCanvas, "preview did not draw");
  assert.deepEqual((await view()).range, before.range, "the preview applied before release");
  await page.mouse.up();
  assert.notDeepEqual((await view()).range, before.range, "dragging inside did not move the range");
  const movedRange = (await view()).range;
  await page.keyboard.press("z");
  assert.deepEqual((await view()).range, before.range, "zoom back did not undo the drag");
  await page.keyboard.press("Shift+z");
  assert.deepEqual((await view()).range, movedRange, "zoom forward did not restore the drag");

  const moved = await overviewWindow();
  assert.ok(moved.first > old.first, "the range did not move right");
  await page.mouse.move(box!.x + moved.last, box!.y + 20);
  assert.equal(await strip.evaluate((c: HTMLCanvasElement) => getComputedStyle(c).cursor), "ew-resize");
  await page.mouse.down();
  await page.mouse.move(box!.x + moved.last + 20, box!.y + 20);
  await page.mouse.up();
  const resized = await overviewWindow();
  assert.ok(resized.last > moved.last, "dragging the right edge did not resize the range");

  await page.mouse.move(box!.x + resized.first, box!.y + 20);
  await page.mouse.down();
  await page.mouse.move(box!.x + resized.first - 20, box!.y + 20);
  await page.mouse.up();
  assert.ok((await overviewWindow()).first < resized.first, "dragging the left edge did not resize the range");

  const outside = box!.width / 2;
  await page.mouse.move(box!.x + outside, box!.y + 20);
  assert.equal(await strip.evaluate((c: HTMLCanvasElement) => getComputedStyle(c).cursor), "crosshair");
  await page.mouse.down();
  await page.mouse.move(box!.x + outside - 50, box!.y + 20);
  await page.mouse.up();
  assert.notDeepEqual((await view()).range, before.range, "dragging outside did not choose a new range");
  assert.deepEqual(errors, []);
});

test("Home and End keys and strip buttons move the range to either end", async () => {
  await setRange();
  const initial = await view(),
    width = Date.parse(initial.range[1]) - Date.parse(initial.range[0]);
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.keyboard.press("Home");
  const homeKey = (await view()).range;
  await page.locator("#ovEnd").click();
  const endButton = (await view()).range;
  await page.keyboard.press("End");
  assert.deepEqual((await view()).range, endButton, "End key differs from the End button");
  await page.locator("#ovHome").click();
  assert.deepEqual((await view()).range, homeKey, "Home button differs from the Home key");
  assert.equal(Date.parse(homeKey[1]) - Date.parse(homeKey[0]), width, "Home changed the range width");
  assert.equal(Date.parse(endButton[1]) - Date.parse(endButton[0]), width, "End changed the range width");
});

test("the time axis adds a marker, and arrows move the view only without a selection", async () => {
  await setRange("2026-11-02T09:58", "2026-11-02T18:00");
  const timeline = page.locator("#tl"),
    box = await timeline.boundingBox();
  await page.mouse.dblclick(box!.x + box!.width / 2, box!.y + 10);
  const markers = await page.evaluate(() => JSON.parse(localStorage.getItem("usage-timeline.markers") || "[]"));
  assert.equal(markers.length, 1, "axis double-click did not add a marker");

  const start = await view();
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.keyboard.press("ArrowRight");
  const right = await view();
  assert.ok(
    Math.abs(Date.parse(right.range[0]) - Date.parse(start.range[0]) - 48 * 60_000) <= 60_000,
    "right arrow did not move by one tenth",
  );
  await page.keyboard.press("ArrowLeft");
  assert.ok(
    Math.abs(Date.parse((await view()).range[0]) - Date.parse(start.range[0])) <= 60_000,
    "left arrow did not reverse the move",
  );
  await page.keyboard.press("Shift+ArrowLeft");
  const left = await view();
  assert.ok(
    Math.abs(Date.parse(left.range[0]) - Date.parse(start.range[0]) + 8 * 60 * 60_000) <= 120_000,
    "shift-left did not move by one width",
  );
  await page.keyboard.press("Shift+ArrowRight");
  assert.ok(
    Math.abs(Date.parse((await view()).range[0]) - Date.parse(start.range[0])) <= 60_000,
    "shift-right did not reverse the move",
  );

  const prompt = (await tooltips()).find((tip) => /^Prompt \d+ ·/.test(tip.t));
  assert.ok(prompt, "no prompt is available to select");
  await page.mouse.click(prompt.x, prompt.y);
  const selected = await page.locator("#panel").innerText();
  await page.keyboard.press("ArrowRight");
  assert.notEqual(await page.locator("#panel").innerText(), selected, "right arrow did not step the selection");
  assert.deepEqual(errors, []);
});
