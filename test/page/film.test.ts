// Film…, in Export and in the replay: the export as a film, its controls
// and transcript, and what saving or sharing it gives. test/film.test.ts tests its story and time.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test, type Route } from "@playwright/test";
import { BufferSource, Input, MP4 } from "mediabunny";
import { opened } from "../../browser/share.ts";
import { generate } from "../../scripts/probe/generate.ts";
import type { PageData } from "../../lib/data.ts";
import { SHARE } from "../../lib/share-rules.ts";
import { errors, exported, fitsHeld, open, openData, page, press, ROOT, setUp, tmp, usePage } from "./helpers.ts";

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

/** Has the page download what it saves, as where the browser has no save dialog. */
const downloading = () =>
  page.evaluate(() => {
    (window as { showSaveFilePicker?: unknown }).showSaveFilePicker = undefined;
  });

/** Saves what `a` makes, and answers the file. */
async function saved(a: string): Promise<[file: string, name: string]> {
  await downloading();
  const [download] = await Promise.all([page.waitForEvent("download", { timeout: 120_000 }), button(a).click()]);
  const file = path.join(tmp, download.suggestedFilename());
  await download.saveAs(file);
  return [file, download.suggestedFilename()];
}

test("Film… plays what Export holds, and Close gives the page back", async () => {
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
      .locator("canvas[data-part=stage]")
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

/** Opens the film of what the replay shows, with its Film… button. */
async function fromReplay() {
  await page.locator("#replayBtn").click();
  await page.locator("#replay [data-a=film]").click();
  await film().waitFor();
}

test("the replay's Film… is the film of what is in view, as Export holds it", async () => {
  await press("All");
  await fromReplay();
  await film().locator(".words summary").click();
  await film().locator(".words li").first().waitFor();
  assert.equal(await film().locator(".words li.call").count(), fixture.calls.length / 8);
  await button("close").click();
  await page.waitForFunction(() => !document.querySelector<HTMLDialogElement>("dialog.filmView")?.open);
  assert.equal(await page.evaluate(() => document.activeElement!.getAttribute("data-a")), "film");
  assert.deepEqual(errors, []);
});

test("the replay's Film… leaves out what the Export box leaves out", async () => {
  await press("All");
  await page.locator("#expBtn").click();
  await page.locator("#expPop [data-keep=prompts]").uncheck();
  await page.keyboard.press("Escape");
  await fromReplay();
  await film().locator(".words summary").click();
  await film().locator(".words li").first().waitFor();
  const shown = await film().innerText();
  // Those that are no subject or title, which it keeps.
  const kept = [
    ...fixture.commits.map((c) => c[3]),
    ...fixture.prs.map((p) => p.x),
    ...fixture.sessions.map((s) => s.title),
  ];
  const prompts = fixture.prompts.map((p) => p.x).filter((x) => x.length >= 12 && !kept.some((k) => k.includes(x)));
  assert.ok(prompts.length > 0);
  for (const x of prompts) assert.ok(!shown.includes(x), `the film shows ${JSON.stringify(x)}`);
});

/** Where the film's parts and controls are, in the dialog's box of parts. */
const layout = () =>
  film()
    .locator(".parts")
    .evaluate((box) => {
      const rect = (q: string) => box.querySelector(q)!.getBoundingClientRect();
      const [top, stage, bottom, outer] = [
        rect("[data-part=top]"),
        rect("[data-part=stage]"),
        rect("[data-part=bottom]"),
        box.getBoundingClientRect(),
      ];
      const row = document.querySelector(".filmView .film .row")!.getBoundingClientRect();
      return {
        // What the box holds beyond its three parts.
        extra: box.scrollHeight - (top.height + rect(".stage").height + bottom.height),
        topLeft: top.left - outer.left,
        topWidth: Math.round(top.width) - box.clientWidth,
        scrolls: box.scrollHeight > box.clientHeight + 1,
        // How far the box scrolls.
        overflow: box.scrollHeight - box.clientHeight,
        stage: [stage.top - outer.top, stage.bottom - outer.top],
        bottom: bottom.bottom - outer.bottom,
        height: box.clientHeight,
        controls: row.bottom <= innerHeight,
      };
    });

test("the picture fits under the bar, its stage scrolling between the header and the captions", async () => {
  await playing();
  // Its parts alone, the header as wide as the box.
  let at = await layout();
  assert.ok(Math.abs(at.extra) <= 1, `the box holds ${at.extra}px more than its parts`);
  assert.equal(at.topLeft, 0);
  assert.equal(at.topWidth, 0);
  assert.ok(at.controls, "Play shows under it");
  // On a phone, Play shows under it.
  const fitted = () =>
    page.waitForFunction(() => {
      const row = document.querySelector(".filmView .film .row")!;
      return row.getBoundingClientRect().bottom <= innerHeight;
    });
  await page.setViewportSize({ width: 390, height: 664 });
  await fitted();
  // And turned on its side, the controls narrower.
  await page.setViewportSize({ width: 844, height: 390 });
  await fitted();
  // Too low for all of it: the stage scrolls, its canvas no taller than what is in view.
  await page.setViewportSize({ width: 1440, height: 420 });
  await fitted();
  at = await layout();
  assert.ok(at.scrolls);
  assert.ok(at.stage[1] - at.stage[0] <= at.height);
  await film()
    .locator(".parts")
    .evaluate((box) => box.scrollTo(0, box.scrollHeight));
  await page.waitForFunction(() => {
    const box = document.querySelector(".filmView .parts")!;
    return box.scrollTop > 0;
  });
  at = await layout();
  assert.ok(Math.abs(at.bottom) < 1, `the captions stay at its foot: ${JSON.stringify(at)}`);
  assert.ok(at.stage[0] >= 0 && at.stage[1] <= at.height + 1, "the stage's canvas stays in view");
  assert.deepEqual(errors, []);
});

/** Waits for the frame after next, when the film has fitted itself to a new size. */
const settled = () =>
  page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));

/** A hash of each row of the stage canvas's pixels. */
const stageRows = () =>
  film()
    .locator("canvas[data-part=stage]")
    .evaluate((c: HTMLCanvasElement) => {
      const data = c.getContext("2d")!.getImageData(0, 0, c.width, c.height).data,
        rows: number[] = [];
      for (let y = 0; y < c.height; y++) {
        let hash = 0;
        for (let x = y * c.width * 4; x < (y + 1) * c.width * 4; x++) hash = (hash * 31 + data[x]) | 0;
        rows.push(hash);
      }
      return rows;
    });

/** Moves the film to the first tenth of it where its stage scrolls, and answers its layout there. */
async function scrolling() {
  const max = Number(await position().getAttribute("max"));
  for (let k = 1; k < 10; k++) {
    await position().fill(String(Math.round((max * k) / 10)));
    await settled();
    const at = await layout();
    if (at.scrolls) return at;
  }
  throw new Error("Its stage never scrolls");
}

test("a scrolled stage is drawn where it is scrolled to, paused too", async () => {
  // The picture 960 pixels wide: three quarters of the video's width, a scale
  // floats hold exactly, so that both draws put each edge on the same pixel.
  // Many sessions at once, in a low window: the stage scrolls.
  await openData(generate({ sessions: 100, seed: 7 }), "many");
  await page.setViewportSize({ width: 992, height: 560 });
  await playing();
  const at = await scrolling();
  assert.equal(
    await film()
      .locator(".parts")
      .evaluate((box) => box.clientWidth),
    960,
  );
  const top = await stageRows();
  // Scrolled down, it is drawn again from there.
  const down = Math.floor(Math.min(60, at.overflow) / 3) * 3;
  assert.ok(down > 0);
  await film()
    .locator(".parts")
    .evaluate((box, down) => box.scrollTo(0, down), down);
  await settled();
  const seen = await stageRows();
  // Each row is the one `down` rows lower before: all but where the canvas's
  // edges cut through a card, which the browser may draw apart.
  const same = (shift: number) => seen.slice(0, seen.length - shift).filter((row, r) => row === top[r + shift]).length;
  assert.ok(same(down) > (seen.length - down) / 2, `${same(down)} of ${seen.length - down} rows`);
  assert.ok(same(down) > same(0));
  assert.deepEqual(errors, []);
});

test("a film that fits does not scroll, whatever its height", async () => {
  await press("Day");
  await page.locator("#expBtn").click();
  await page.locator("#expFilm").click();
  await film().waitFor();
  await button("play").click();
  for (let height = 600; height <= 700; height += 3) {
    await page.setViewportSize({ width: 1600, height });
    const held = await fitsHeld(".filmView .parts", height, ".filmView .film .row");
    assert.ok(held, `at ${height}px: ${JSON.stringify(await layout())}`);
    assert.ok(Math.abs((await layout()).extra) <= 1);
  }
  assert.deepEqual(errors, []);
});

test("one player plays at a time: the replay pauses as the film plays", async () => {
  await press("All");
  await page.locator("#replayBtn").click();
  const replay = page.locator("#replay [data-a=play]");
  await replay.click();
  assert.equal(await replay.innerText(), "Pause");
  await page.locator("#replay [data-a=film]").click();
  await film().waitFor();
  await button("play").click();
  assert.equal(await button("play").innerText(), "Pause");
  // Its effects run after the next paint.
  await page.waitForFunction(() => document.querySelector("#replay [data-a=play]")!.textContent === "Play");
  await button("close").click();
  assert.equal(await replay.innerText(), "Play");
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

test("a video saved lasts as long as the film, and one cancelled is not saved", async () => {
  test.setTimeout(240_000);
  await playing();
  await film().getByLabel("Length").selectOption("30 seconds");
  const started = Date.now();
  const [file, name] = await saved("video");
  const took = Date.now() - started;
  assert.match(name, /\.mp4$/);
  const input = new Input({ formats: [MP4], source: new BufferSource(fs.readFileSync(file)) });
  const track = await input.getPrimaryVideoTrack();
  assert.ok(track);
  // The codec the browser had: H.264, else VP9.
  test.info().annotations.push({ type: "codec", description: String(track.codec) });
  assert.equal(track.displayWidth, 1920);
  assert.ok(Math.abs((await input.computeDuration()) - 30) < 0.1);
  assert.equal((await track.computePacketStats()).packetCount, 900);

  let downloads = 0;
  page.on("download", () => downloads++);
  await button("video").click();
  await button("cancel").click();
  await button("video").waitFor();
  assert.ok(await button("video").evaluate((el) => el === document.activeElement), "the focus stays in the film");
  // Closing the film stops one too.
  await button("video").click();
  await button("close").click();
  // Longer than the first took to make and save.
  await page.waitForTimeout(took + 1000);
  assert.equal(downloads, 0);
  await page.locator("#expBtn").click();
  await page.locator("#expFilm").click();
  assert.equal(await film().getByRole("alert").count(), 0);
  assert.deepEqual(errors, []);
});

test("a VP9 video has the page's colours", async () => {
  test.setTimeout(120_000);
  await playing();
  // Where the browser makes H.264 too, it is told it cannot.
  await page.evaluate(() => {
    const supported = VideoEncoder.isConfigSupported.bind(VideoEncoder);
    VideoEncoder.isConfigSupported = async (config) =>
      config.codec.startsWith("avc1") ? { supported: false, config } : supported(config);
  });
  await film().getByLabel("Length").selectOption("30 seconds");
  const [file] = await saved("video");
  const track = await new Input({
    formats: [MP4],
    source: new BufferSource(fs.readFileSync(file)),
  }).getPrimaryVideoTrack();
  assert.equal(track?.codec, "vp9");
  const expected = await page.evaluate(() =>
    getComputedStyle(document.documentElement).getPropertyValue("--page").trim(),
  );
  // Played in a page of its own: the timeline's plays no media.
  const blank = path.join(tmp, "blank.html");
  fs.writeFileSync(blank, "<!doctype html><title>Player</title>");
  const player = await page.context().newPage();
  await player.goto(`file://${blank}`);
  const shown = await player.evaluate(async (bytes) => {
    const video = document.createElement("video");
    video.muted = true;
    video.src = URL.createObjectURL(
      new Blob([Uint8Array.from(atob(bytes), (ch) => ch.charCodeAt(0))], { type: "video/mp4" }),
    );
    await new Promise((resolve, reject) => {
      video.onloadeddata = resolve;
      video.onerror = () => reject(new Error(video.error?.message));
    });
    // Its first frame, once it is shown.
    const shownFrame = new Promise((resolve) => video.requestVideoFrameCallback(resolve));
    await video.play();
    await shownFrame;
    video.pause();
    const canvas = new OffscreenCanvas(video.videoWidth, video.videoHeight);
    const context = canvas.getContext("2d")!;
    context.drawImage(video, 0, 0);
    return Array.from(context.getImageData(6, 6, 1, 1).data.slice(0, 3));
  }, fs.readFileSync(file).toString("base64"));
  await player.close();
  const want = [1, 3, 5].map((at) => Number.parseInt(expected.slice(at, at + 2), 16));
  assert.ok(
    shown.every((value, i) => Math.abs(value - want[i]) <= 3),
    `${JSON.stringify(shown)} is not ${expected}`,
  );
});

test("the film follows the page's theme", async () => {
  await page.emulateMedia({ colorScheme: "light" });
  await playing();
  const corner = () =>
    film()
      .locator("canvas[data-part=top]")
      .evaluate((c: HTMLCanvasElement) => Array.from(c.getContext("2d")!.getImageData(2, 2, 1, 1).data.slice(0, 3)));
  const light = await corner();
  await page.emulateMedia({ colorScheme: "dark" });
  await page.waitForFunction((light) => {
    const c = document.querySelector<HTMLCanvasElement>(".filmView canvas[data-part=top]")!;
    return c.getContext("2d")!.getImageData(2, 2, 1, 1).data[0] !== light[0];
  }, light);
  assert.ok((await corner())[0] < light[0]);
  await page.emulateMedia({ colorScheme: "light" });
});

test("a film holds none of the parts Export leaves out", async () => {
  const asked: Buffer[] = [];
  await page.route(`${SHARE}/**`, async (route: Route) => {
    const headers = { "access-control-allow-origin": "null", "access-control-allow-headers": "authorization" };
    asked.push(route.request().postDataBuffer()!);
    return route.fulfill({ status: 201, headers, json: { until: Date.now() + 86_400_000 } });
  });
  await press("All");
  await page.locator("#expBtn").click();
  for (const box of await page.locator("#expPop [data-keep]").all()) await box.uncheck();
  await page.locator("#expFilm").click();
  await film().waitFor();
  await film().locator(".words summary").click();
  await film().locator(".words li").first().waitFor();
  for (const details of await film().locator(".words li details").all())
    await details.evaluate((d) => ((d as HTMLDetailsElement).open = true));
  const names = new Set([...fixture.projects, ...fixture.repos]);
  const private_ = [
    ...fixture.prompts.flatMap((p) => [p.x, p.a ?? "", ...(p.mx ?? []).map(([, text]) => text)]),
    ...fixture.sessions.map((s) => s.title),
    ...fixture.details,
    ...fixture.commits.map((c) => c[3]),
    ...fixture.prs.map((p) => p.x),
    ...fixture.failMsgs,
  ].filter((text) => text.length >= 12 && !names.has(text));
  assert.ok(private_.length > 10);
  const shown = await film().innerText();
  const [file] = await saved("page");
  const savedPage = JSON.stringify(exported(file));
  await button("link").click();
  await film().getByText("Copied the link.").waitFor();
  const link = new URL(await page.evaluate(() => navigator.clipboard.readText()));
  const { fetch } = globalThis;
  let shared: string;
  try {
    globalThis.fetch = async () => new Response(new Uint8Array(asked[0]));
    Object.assign(globalThis, { location: link });
    shared = JSON.stringify(await opened(link.hash.slice(1)));
  } finally {
    globalThis.fetch = fetch;
    Reflect.deleteProperty(globalThis, "location");
  }
  for (const text of private_)
    for (const [where, holds] of Object.entries({ shown, savedPage, shared }))
      assert.ok(!holds.includes(text), `${where} holds ${JSON.stringify(text)}`);
});

test("a film blanks emails, keys and names, as a link does", async () => {
  const data = structuredClone(fixture);
  const key = `sk-ant-${"x7Kq2".repeat(6)}`;
  data.prompts[0].x = `Write to ada.lovelace@example.org about the jam, as Grace Hopper on engine-7, with ${key}`;
  Object.assign(data, { who: { users: ["Grace Hopper"], host: "engine-7" } });
  const first = page;
  await openData(data, "email");
  try {
    await playing();
    await film().locator(".words summary").click();
    await film().locator(".words li").first().waitFor();
    const shown = await film().innerText();
    assert.ok(shown.includes("Write to [redacted email] about the jam"), "the prompt is there, blanked");
    const [file] = await saved("page");
    const savedPage = JSON.stringify(exported(file));
    for (const text of ["lovelace", key, "Grace", "Hopper", "engine-7"])
      for (const [where, holds] of Object.entries({ shown, savedPage }))
        assert.ok(!holds.includes(text), `${where} holds ${text}`);
  } finally {
    await page.close();
    usePage(first);
  }
});

test("a film keeps your name where Export keeps it, and blanks the rest", async () => {
  const data = structuredClone(fixture);
  const key = `sk-ant-${"x7Kq2".repeat(6)}`;
  data.prompts[0].x = `Write to ada.lovelace@example.org about the jam, as Grace Hopper on engine-7, with ${key}`;
  Object.assign(data, { who: { users: ["Grace Hopper"], host: "engine-7" } });
  const first = page;
  await openData(data, "named");
  try {
    await press("All");
    await page.locator("#expBtn").click();
    await page.locator("#expPop [data-keep=name]").check();
    await page.locator("#expFilm").click();
    await film().waitFor();
    await film().locator(".words summary").click();
    await film().locator(".words li").first().waitFor();
    const shown = await film().innerText();
    assert.ok(shown.includes("Write to [redacted email] about the jam, as Grace Hopper on [redacted host]"), shown);
    assert.ok(shown.includes("Your name is kept"));
    const [file] = await saved("page");
    const savedPage = JSON.stringify(exported(file));
    assert.ok(savedPage.includes("Grace Hopper"));
    for (const text of ["lovelace", key, "engine-7"])
      for (const [where, holds] of Object.entries({ shown, savedPage }))
        assert.ok(!holds.includes(text), `${where} holds ${text}`);
  } finally {
    await page.close();
    usePage(first);
  }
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
