// Play, in Export: the export as a film, its controls and transcript, and
// what saving or sharing it gives. test/film.test.ts tests its story and time.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test, type Route } from "@playwright/test";
import { BufferSource, Input, MP4 } from "mediabunny";
import { opened } from "../../browser/share.ts";
import type { PageData } from "../../lib/data.ts";
import { SHARE } from "../../lib/share-rules.ts";
import { errors, exported, open, page, press, ROOT, setUp, tmp, usePage } from "./helpers.ts";

setUp();
test.use({ permissions: ["clipboard-read", "clipboard-write"] });

const film = () => page.locator("dialog.filmView");
const button = (a: string) => film().locator(`[data-a=${a}]`);
const position = () => film().getByLabel("Position");
const fixture = JSON.parse(
  fs.readFileSync(path.join(ROOT, "test", "fixture", "expected", "forges", "data.json"), "utf8"),
) as PageData;

/** Opens the film of all the page holds. */
async function playing() {
  await press("All");
  await page.locator("#expBtn").click();
  await page.locator("#expFilm").click();
  await film().waitFor();
}

/** Saves what `a` makes where the browser has no save dialog, and answers the file. */
async function saved(a: string): Promise<[file: string, name: string]> {
  await page.evaluate(() => {
    (window as { showSaveFilePicker?: unknown }).showSaveFilePicker = undefined;
  });
  const [download] = await Promise.all([page.waitForEvent("download", { timeout: 120_000 }), button(a).click()]);
  const file = path.join(tmp, download.suggestedFilename());
  await download.saveAs(file);
  return [file, download.suggestedFilename()];
}

test("Play plays what Export holds, and Close gives the page back", async () => {
  await playing();
  assert.ok(!(await page.locator("#expPop").isVisible()), "Export closes");
  assert.ok(await button("close").evaluate((el) => el === document.activeElement));
  assert.equal(await position().inputValue(), "0");
  await button("play").click();
  await page.waitForFunction(
    () => Number(document.querySelector<HTMLInputElement>(".filmView [type=range]")!.value) > 300,
  );
  await button("play").click();
  assert.equal(await button("play").innerText(), "Play");
  // Its picture is drawn.
  assert.ok(
    await film()
      .locator("canvas")
      .evaluate(
        (c: HTMLCanvasElement) => new Set(c.getContext("2d")!.getImageData(0, 0, c.width, c.height).data).size > 20,
      ),
  );
  // The transcript tells each call whole, the image it went to, and the subagents' work.
  await film().locator(".words summary").click();
  const lines = film().locator(".words li");
  await lines.first().waitFor();
  assert.equal(await film().locator(".words li.call").count(), fixture.calls.length / 8);
  const image = fixture.plugins!.pharo.resources[0].items[0].n;
  assert.ok(
    await film()
      .locator(".words li.call code", { hasText: ` on ${image}` })
      .count(),
  );
  // A time in it takes the film there.
  await lines.last().locator("button").click();
  assert.ok(Number(await position().inputValue()) > 0);
  await page.keyboard.press("Escape");
  await page.waitForFunction(() => !document.querySelector<HTMLDialogElement>("dialog.filmView")?.open);
  assert.equal(await page.evaluate(() => document.activeElement!.id), "expBtn");
  assert.deepEqual(errors, []);
});

test("a film saved as a page opens on its film, with its title and length", async () => {
  await playing();
  await film().getByLabel("Title").fill("Jam prices");
  await film().getByLabel("Length").selectOption("30 seconds");
  assert.match(await film().locator(".length").innerText(), /0:30$/);
  const [file, name] = await saved("page");
  assert.equal(name, "Jam-prices.html");
  assert.deepEqual(exported(file).init.film, { title: "Jam prices", length: 30 });
  const first = page;
  usePage(await open(file));
  try {
    await film().waitFor();
    assert.equal(await film().getByLabel("Title").inputValue(), "Jam prices");
    assert.match(await film().locator(".length").innerText(), /^0:00 \/ 0:30$/);
    // Closed, the export is a timeline as any other.
    await button("close").click();
    assert.ok(await page.locator("#expBtn").isVisible());
    assert.deepEqual(errors, []);
  } finally {
    await page.close();
    usePage(first);
  }
});

test("a video saved lasts as long as the film, and making one can be cancelled", async () => {
  test.setTimeout(180_000);
  await playing();
  await film().getByLabel("Length").selectOption("30 seconds");
  await button("video").click();
  await button("cancel").click();
  await button("video").waitFor();
  assert.equal(await film().getByRole("alert").count(), 0);
  const [file, name] = await saved("video");
  assert.match(name, /\.mp4$/);
  const input = new Input({ formats: [MP4], source: new BufferSource(fs.readFileSync(file)) });
  const track = await input.getPrimaryVideoTrack();
  assert.ok(track);
  assert.equal(track.displayWidth, 1920);
  assert.ok(Math.abs((await input.computeDuration()) - 30) < 0.1);
  assert.equal((await track.computePacketStats()).packetCount, 900);
  assert.deepEqual(errors, []);
});

test("Copy a link shares the export, opening on its film", async () => {
  const asked: Buffer[] = [];
  await page.route(`${SHARE}/**`, async (route: Route) => {
    const headers = { "access-control-allow-origin": "null", "access-control-allow-headers": "authorization" };
    asked.push(route.request().postDataBuffer()!);
    return route.fulfill({ status: 201, headers, json: { until: Date.now() + 86_400_000 } });
  });
  await playing();
  await film().getByLabel("Title").fill("Jam prices");
  await button("link").click();
  await film().getByText("Copied the link.").waitFor();
  const link = new URL(await page.evaluate(() => navigator.clipboard.readText()));
  const { fetch } = globalThis;
  try {
    globalThis.fetch = async () => new Response(new Uint8Array(asked[0]));
    Object.assign(globalThis, { location: link });
    const shared = (await opened(link.hash.slice(1))) as PageData;
    assert.deepEqual(shared.init!.film, { title: "Jam prices" });
    assert.equal(shared.calls.length, fixture.calls.length);
  } finally {
    globalThis.fetch = fetch;
    Reflect.deleteProperty(globalThis, "location");
  }
});
