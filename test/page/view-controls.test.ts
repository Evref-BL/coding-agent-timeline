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

test("the range strip moves and resizes its window, previews drags, and draws a new range with Shift", async () => {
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

  // Beside the range, a press brings the range under the pointer, which then
  // carries it: pressing there and dragging lands where a click would.
  const cursor = () => strip.evaluate((c: HTMLCanvasElement) => getComputedStyle(c).cursor),
    // The view's range is read to the minute.
    span = (r: string[]) => Date.parse(r[1]) - Date.parse(r[0]),
    // The header may have moved the strip as the range changed.
    at = (await strip.boundingBox())!,
    y = at.y + 20,
    x = at.x + at.width / 2,
    kept = (await view()).range,
    canvas = await strip.evaluate((c: HTMLCanvasElement) => c.toDataURL());
  const clickAt = async (dx: number) => {
    await page.mouse.move(x + dx, y);
    assert.equal(await cursor(), "pointer", `${dx} is not beside the range`);
    await page.mouse.click(x + dx, y);
    return (await view()).range;
  };
  await page.mouse.move(x, y);
  assert.equal(await cursor(), "pointer");
  await page.mouse.down();
  assert.notEqual(await strip.evaluate((c: HTMLCanvasElement) => c.toDataURL()), canvas, "the press drew no preview");
  assert.deepEqual((await view()).range, kept, "the press applied before release");
  await page.mouse.up();
  const there = (await view()).range;
  assert.notDeepEqual(there, kept, "a click beside the range did not move it");
  // A range some hours wide falls on whole hours.
  assert.ok(
    there.every((t) => t.endsWith(":00")),
    "a click did not round the range to the hour",
  );
  assert.ok(Math.abs(span(there) - span(kept)) <= 1_800_000, "a click changed the range width");
  const further = await clickAt(150);
  await clickAt(0);
  await page.mouse.move(x + 300, y);
  await page.mouse.down();
  await page.mouse.move(x + 150, y);
  await page.mouse.up();
  const carried = (await view()).range;
  assert.ok(
    Math.abs(Date.parse(carried[0]) - Date.parse(further[0])) <= 60_000,
    "pressing beside the range and dragging did not carry it",
  );
  assert.equal(span(carried), span(there), "carrying changed the range width");

  const draw = async (from: number, to: number) => {
    await page.keyboard.down("Shift");
    await page.mouse.move(at.x + from, y);
    assert.equal(await cursor(), "crosshair");
    await page.mouse.down();
    await page.mouse.move(at.x + to, y);
    await page.mouse.up();
    await page.keyboard.up("Shift");
    return span((await view()).range);
  };
  const short = await draw(40, 140),
    long = await draw(40, 240);
  assert.notEqual(short, span(kept), "Shift-drag did not draw a range");
  assert.ok(Math.abs(long / short - 2) < 0.05, "Shift-drag did not draw the range dragged over");
  assert.deepEqual(errors, []);
});

test("Home and End move the range to either end, keeping its width", async () => {
  await setRange();
  const strip = page.locator("#ov"),
    help = "Click or drag to move the range there, drag an edge to resize it, Shift-drag to pick another";
  assert.equal(await strip.getAttribute("title"), help);
  assert.equal(await strip.getAttribute("aria-label"), help);
  const initial = await view(),
    width = Date.parse(initial.range[1]) - Date.parse(initial.range[0]);
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.keyboard.press("Home");
  const home = (await view()).range;
  await page.keyboard.press("End");
  const end = (await view()).range;
  assert.ok(Date.parse(home[0]) < Date.parse(end[0]), "Home and End went to the same place");
  assert.equal(Date.parse(home[1]) - Date.parse(home[0]), width, "Home changed the range width");
  assert.equal(Date.parse(end[1]) - Date.parse(end[0]), width, "End changed the range width");
});

test("dragging a narrow range from beside it keeps its width", async () => {
  await setRange("2026-11-02T10:00", "2026-11-02T11:00");
  const strip = page.locator("#ov"),
    before = await view(),
    box = await strip.boundingBox(),
    old = await overviewWindow(),
    width = old.last - old.first;
  assert.ok(width >= 1 && width < 32, `expected a narrow range, got ${width}px`);
  // Beside the range, as a range a pixel wide is hard to hit.
  const middle = old.last + 5,
    start = Date.parse(before.range[0]),
    end = Date.parse(before.range[1]);
  await page.mouse.move(box!.x + middle, box!.y + 20);
  assert.equal(await strip.evaluate((c: HTMLCanvasElement) => getComputedStyle(c).cursor), "grab");
  await page.mouse.down();
  await page.mouse.move(box!.x + middle - 4, box!.y + 20);
  await page.mouse.up();
  const after = await view();
  assert.equal(Date.parse(after.range[1]) - Date.parse(after.range[0]), end - start, "moving changed the range width");
  assert.ok(Date.parse(after.range[0]) < start, "dragging left did not move the range left");
  assert.deepEqual(errors, []);
});

test("dragging inside the edge of a wide range resizes it", async () => {
  await setRange("2026-10-28T00:00", "2026-11-03T00:00");
  const strip = page.locator("#ov"),
    box = await strip.boundingBox(),
    old = await overviewWindow(),
    width = old.last - old.first;
  assert.ok(width > 32, `expected a wide range, got ${width}px`);
  const before = await view(),
    start = Date.parse(before.range[0]),
    end = Date.parse(before.range[1]);
  let edge = -1;
  for (let x = 1; x <= 8 && edge < 0; x++) {
    await page.mouse.move(box!.x + old.first + x, box!.y + 20);
    if ((await strip.evaluate((c: HTMLCanvasElement) => getComputedStyle(c).cursor)) === "ew-resize") edge = x;
  }
  assert.ok(edge > 0, "the inside edge did not show the resize cursor");
  await page.mouse.move(box!.x + old.first + edge, box!.y + 20);
  await page.mouse.down();
  // Far enough for the start to pass a midnight: a range of days falls on them.
  await page.mouse.move(box!.x + old.first + edge + 60, box!.y + 20);
  await page.mouse.up();
  const after = await view();
  assert.ok(Date.parse(after.range[0]) > start, "dragging the inside edge did not move the start");
  assert.equal(Date.parse(after.range[1]), end, "dragging the inside edge changed the end");
  assert.deepEqual(errors, []);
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

/** Where the strip shows the pointer cursor, beside the range, from the left. */
async function besideRange() {
  const strip = page.locator("#ov"),
    box = (await strip.boundingBox())!;
  for (let x = 4; x < box.width; x += 8) {
    await page.mouse.move(box.x + x, box.y + 20);
    if ((await strip.evaluate((c: HTMLCanvasElement) => getComputedStyle(c).cursor)) === "pointer")
      return { x: box.x + x, y: box.y + 20 };
  }
  throw new Error("the strip shows the range everywhere");
}
/** The local days between a range's two dates. */
const daysOf = (r: string[]) => (Date.parse(r[1].slice(0, 10)) - Date.parse(r[0].slice(0, 10))) / 86_400_000;

test("a week or an hour moved on the range strip falls on whole days or hours", async () => {
  await page.locator('#presets button[data-span="604800"]').click();
  const at = await besideRange();
  await page.mouse.click(at.x, at.y);
  const range = (await view()).range;
  assert.ok(
    range.every((t) => t.endsWith("T00:00")),
    `the week does not run from midnight to midnight: ${range.join(" – ")}`,
  );
  assert.equal(daysOf(range), 7);

  await page.locator('#presets button[data-span="3600"]').click();
  const near = await besideRange();
  await page.mouse.click(near.x, near.y);
  const hour = (await view()).range;
  assert.ok(
    hour.every((t) => t.endsWith(":00")),
    `the hour does not start on the hour: ${hour.join(" – ")}`,
  );
  assert.equal(Date.parse(hour[1] + "Z") - Date.parse(hour[0] + "Z"), 3_600_000);
  assert.deepEqual(errors, []);
});

test.describe("in New York", () => {
  // Its clocks go back on 1 November 2026, inside the fixture's days.
  test.use({ timezoneId: "America/New_York" });
  test("Week counts days on the clock across a clock change", async () => {
    await setRange("2026-10-29T10:00", "2026-10-31T10:00");
    await page.locator('#presets button[data-span="604800"]').click();
    const range = (await view()).range;
    assert.ok(range[0] < "2026-11-01" && range[1] > "2026-11-01", `the week misses the change: ${range.join(" – ")}`);
    assert.equal(range[0].slice(11), range[1].slice(11), `the week ends at another time of day: ${range.join(" – ")}`);
    assert.equal(daysOf(range), 7);
  });
});

test("Esc drops a drag on the range strip and keeps the range", async () => {
  await setRange();
  const strip = page.locator("#ov"),
    box = (await strip.boundingBox())!,
    old = await overviewWindow(),
    before = (await view()).range,
    canvas = await strip.evaluate((c: HTMLCanvasElement) => c.toDataURL()),
    x = box.x + (old.first + old.last) / 2;
  await page.mouse.move(x, box.y + 20);
  await page.mouse.down();
  await page.mouse.move(x + 60, box.y + 20);
  await page.keyboard.press("Escape");
  assert.equal(await strip.evaluate((c: HTMLCanvasElement) => c.toDataURL()), canvas, "Esc left the preview");
  await page.mouse.up();
  assert.deepEqual((await view()).range, before, "the range moved after Esc");
  assert.deepEqual(errors, []);
});
