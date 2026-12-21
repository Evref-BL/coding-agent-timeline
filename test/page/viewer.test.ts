import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { test, expect, chromium, type Page } from "@playwright/test";
import { writePage } from "../../lib/build.ts";
import { diffImages, STEADY } from "../../scripts/probe/browser.ts";
import type { Timeline, TimelineOptions, TimelineView } from "../../browser/contracts.ts";
import { generate, END } from "../../scripts/probe/generate.ts";
import { bundle, exported, fixtureData, serveHost } from "./helpers.ts";

declare global {
  interface Window {
    embeddedReady: boolean;
    embeddedOne: Timeline;
    embeddedTwo: Timeline;
    embeddedEvents: ({ ref: string } | null)[];
    told: { views: TimelineView[]; times: number[] };
    busy: boolean[];
    hostMoved: HTMLElement;
    embeddedMount: (id: string, generated?: boolean) => Timeline;
    embeddedRaw: (host: HTMLElement, options: TimelineOptions) => Timeline;
    embeddedCreate: (options: TimelineOptions) => Timeline;
    fixtureData: unknown;
    generatedData: unknown;
    liveData?: unknown;
    manyData?: unknown;
    retiredCanvas: WeakRef<HTMLCanvasElement>;
    hostKeys: string[];
    cspErrors: string[];
    __zod_globalConfig: { jitless: boolean };
  }
}
const REF = "claude:aaaa1111-0000-4000-8000-000000000001/aaaa1111-u001";
let url: string, close: () => Promise<void>, tmp: string;

test.beforeAll(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cat-viewer-"));
  const viewer = await bundle(`
      import { createTimeline, mountTimeline } from "@evref-bl/coding-agent-timeline/viewer";
      const fixture = await (await fetch('/fixture')).json();
      const generated = await (await fetch('/generated')).json();
      window.embeddedRaw = mountTimeline;
      window.embeddedCreate = createTimeline;
      window.fixtureData = fixture;
      window.generatedData = generated;
      window.embeddedEvents = [];
      window.hostKeys = [];
      document.addEventListener("keydown", event => window.hostKeys.push(event.key));
      window.embeddedMount = (id, large = false) => mountTimeline(document.getElementById(id), {
        data: large ? generated : fixture, onSelect: value => window.embeddedEvents.push(value),
      });
      history.replaceState({host: true}, '', '#host-route');
      localStorage.setItem('host', 'keep');
      window.embeddedReady = true;
    `);
  const fixture = fixtureData<{ built: string }>();
  fixture.built = END;
  writePage(tmp, JSON.stringify(fixture));
  ({ url, close } = await serveHost({
    "/": [
      "text/html",
      `<!doctype html><meta charset="utf-8"><link rel="icon" href="data:,"><link rel="stylesheet" href="/host.css"><input id="outside"><button id="hostButton">Host</button><div id="one"></div><div id="two"></div><script type="module" src="/viewer.js"></script>`,
    ],
    "/host.css": [
      "text/css",
      "body{margin:0} #one{width:1400px;height:900px} #two{width:1000px;height:700px} button{font-size:30px;border:7px solid magenta}",
    ],
    "/viewer.js": ["text/javascript", viewer],
    "/fixture": ["application/json", JSON.stringify(fixture)],
    "/generated": ["application/json", JSON.stringify(generate({ sessions: 100, seed: 7 }))],
  }));
});
test.afterAll(async () => {
  await close();
  fs.rmSync(tmp, { recursive: true, force: true });
});
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    window.__zod_globalConfig = { jitless: false };
    window.cspErrors = [];
    document.addEventListener("securitypolicyviolation", (event) =>
      window.cspErrors.push(`${event.effectiveDirective}:${event.blockedURI}`),
    );
  });
  await page.clock.setFixedTime(new Date(END));
  await page.goto(url);
  await page.waitForFunction(() => window.embeddedReady);
});

test("the browser import is inert and invalid data leaves the host untouched", async ({ page }) => {
  assert.equal(await page.locator("canvas").count(), 0);
  const result = await page.evaluate(() => {
    const host = document.getElementById("one")!;
    try {
      window.embeddedRaw(host, { data: { v: 999 } });
      return false;
    } catch {
      return host.shadowRoot === null && host.childNodes.length === 0 && history.state.host;
    }
  });
  assert.equal(result, true);
});

test("failed mounts restore the host and preserve initialization and cleanup errors", async ({ page }) => {
  const result = await page.evaluate(async () => {
    const data: unknown = await (await fetch("/fixture")).json();
    const host = document.getElementById("one")!;
    let themeRejected = false;
    try {
      window.embeddedRaw(host, { data, theme: "invalid" } as unknown as TimelineOptions);
    } catch {
      themeRejected = !host.shadowRoot && !host.childNodes.length;
    }
    // oxlint-disable-next-line typescript/unbound-method -- save and restore the prototype for deliberate failure injection
    const fill = CanvasRenderingContext2D.prototype.fillRect;
    // oxlint-disable-next-line typescript/unbound-method -- the interceptor calls this original with its receiver
    const remove = EventTarget.prototype.removeEventListener;
    const bootstrap = new Error("Deliberate core initialization failure");
    let errors: string[] = [],
      cause = false;
    try {
      // The first draw fails, once the core listens on its roots.
      CanvasRenderingContext2D.prototype.fillRect = () => {
        throw bootstrap;
      };
      EventTarget.prototype.removeEventListener = function (...args) {
        if (this instanceof ShadowRoot) throw new Error("Deliberate cleanup failure");
        return remove.apply(this, args);
      };
      try {
        window.embeddedRaw(host, { data });
      } catch (error) {
        const aggregate = error as AggregateError;
        errors = aggregate.errors?.map((value) => String(value)) ?? [];
        cause = aggregate.cause === bootstrap;
      }
    } finally {
      CanvasRenderingContext2D.prototype.fillRect = fill;
      EventTarget.prototype.removeEventListener = remove;
    }
    const fallback = document.createElement("p");
    fallback.textContent = "Fallback";
    host.append(fallback);
    return { themeRejected, cause, errors, reusable: !host.shadowRoot && fallback.getClientRects().length > 0 };
  });
  assert(result.themeRejected && result.reusable && result.cause);
  assert(result.errors.some((value) => value.includes("core initialization")));
  assert(result.errors.some((value) => value.includes("release all timeline resources")));
});

test("destroy returns the container to ordinary light DOM", async ({ page }) => {
  const visible = await page.evaluate(() => {
    const controller = window.embeddedMount("one");
    controller.destroy();
    const host = document.getElementById("one")!;
    const fallback = document.createElement("p");
    fallback.textContent = "Fallback";
    host.append(fallback);
    return !host.shadowRoot && fallback.getClientRects().length > 0;
  });
  assert(visible);
});

test("handled keys stay in CAT and API selections do not echo", async ({ page }) => {
  await page.evaluate((ref) => {
    window.embeddedOne = window.embeddedMount("one");
    window.embeddedOne.select(ref);
    window.embeddedOne.setView(window.embeddedOne.getView());
  }, REF);
  assert.deepEqual(await page.evaluate(() => window.embeddedEvents), []);
  await page.locator("#one").locator("#keysBtn").focus();
  await page.keyboard.press("?");
  await page.keyboard.press("Escape");
  await page.keyboard.press("ArrowRight");
  assert.deepEqual(await page.evaluate(() => window.hostKeys), []);
  await page.keyboard.press("F8");
  assert.deepEqual(await page.evaluate(() => window.hostKeys), ["F8"]);
});

for (const [width, height, windowWidth] of [
  [500, 600, 1400],
  [780, 400, 800],
]) {
  test(`a ${width}×${height} dock uses its own dimensions in a ${windowWidth}px window`, async ({ page }) => {
    await page.setViewportSize({ width: windowWidth, height: 900 });
    await page.evaluate(
      ([w, h]) => {
        const host = document.getElementById("one")!;
        host.style.width = w + "px";
        host.style.height = h + "px";
        window.embeddedOne = window.embeddedMount("one");
      },
      [width, height],
    );
    await expect
      .poll(() =>
        page
          .locator("#one")
          .locator("#tl")
          .evaluate((el) => el.clientWidth),
      )
      .toBeGreaterThan(width - 70);
    const size = await page
      .locator("#one")
      .locator(".cat-root")
      .evaluate((el) => ({
        height: el.getBoundingClientRect().height,
        scroll: document.getElementById("one")!.scrollHeight,
      }));
    assert(size.height <= height + 1 && size.scroll <= height + 1, JSON.stringify(size));
  });
}

for (const setting of ["transform", "filter", "contain"] as const) {
  test(`tooltip and colours use local coordinates under ${setting}`, async ({ page }) => {
    await page.evaluate((property) => {
      const host = document.getElementById("one")!;
      const ancestor = document.createElement("section");
      host.before(ancestor);
      ancestor.append(host);
      ancestor.style.margin = "40px";
      ancestor.style[property] =
        property === "transform" ? "translate(25px, 20px)" : property === "filter" ? "brightness(1)" : "paint";
      window.embeddedOne = window.embeddedMount("one");
    }, setting);
    const root = page.locator("#one"),
      canvas = root.locator("#tl"),
      tip = root.locator("#tip");
    const box = (await canvas.boundingBox())!;
    let found = false;
    for (let y = 35; y < Math.min(box.height - 5, 250); y += 10) {
      await page.mouse.move(box.x + 40, box.y + y);
      if (!(await tip.isVisible())) continue;
      const at = (await tip.boundingBox())!;
      assert(Math.abs(at.x - (box.x + 54)) <= 2, JSON.stringify({ at, box }));
      await page.mouse.click(box.x + 40, box.y + y, { button: "right" });
      const colours = root.locator("#colorPop");
      if (!(await colours.isVisible())) continue;
      assert(Math.abs((await colours.boundingBox())!.x - (box.x + 40)) <= 2);
      found = true;
      break;
    }
    assert(found, "No tooltip/colour lane was exercised");
  });
}

test("popups stay beside the pointer after a narrow dock scrolls", async ({ page }) => {
  await page.evaluate(() => {
    const host = document.getElementById("one")!;
    host.style.width = "500px";
    host.style.height = "600px";
    window.embeddedOne = window.embeddedMount("one");
  });
  const root = page.locator("#one"),
    canvas = root.locator("#tl"),
    tip = root.locator("#tip");
  const scrolled = await root.locator(".cat-root").evaluate((element) => {
    const timeline = element.querySelector("#tl")!;
    element.scrollTop += timeline.getBoundingClientRect().top - element.getBoundingClientRect().top - 50;
    return element.scrollTop;
  });
  assert(scrolled > 0);
  const box = (await canvas.boundingBox())!;
  let found = false;
  for (let y = Math.max(box.y + 35, 40); y < Math.min(box.y + box.height - 5, 350); y += 10) {
    await page.mouse.move(box.x + 40, y);
    if (!(await tip.isVisible())) continue;
    const at = (await tip.boundingBox())!;
    assert(Math.abs(at.y - (y + 14)) <= 2, JSON.stringify({ at, y }));
    await page.mouse.click(box.x + 40, y, { button: "right" });
    const colours = root.locator("#colorPop");
    if (!(await colours.isVisible())) continue;
    assert(Math.abs((await colours.boundingBox())!.y - y) <= 2);
    found = true;
    break;
  }
  assert(found, "No scrolled tooltip/colour lane was exercised");
});

test("embedded desktop pixels match the standalone renderer", async ({ browserName }) => {
  test.skip(browserName !== "chromium", "Uses the common Chromium raster baseline");
  const browser = await chromium.launch({ args: STEADY });
  try {
    for (const [width, height, dark] of [
      [1400, 900, false],
      [1000, 700, false],
      [1400, 900, true],
    ] as const) {
      const context = await browser.newContext({
        viewport: { width, height },
        colorScheme: dark ? "dark" : "light",
        locale: "en-GB",
        timezoneId: "Europe/Paris",
      });
      const native = await context.newPage(),
        embedded = await context.newPage();
      await native.clock.setFixedTime(new Date(END));
      await embedded.clock.setFixedTime(new Date(END));
      await native.goto(pathToFileURL(path.join(tmp, "timeline.html")).href);
      await expect(native.locator("#stats")).not.toBeEmpty();
      await embedded.goto(url);
      await embedded.waitForFunction(() => window.embeddedReady);
      await embedded.evaluate(
        ([w, h]) => {
          document.getElementById("outside")!.remove();
          document.getElementById("hostButton")!.remove();
          document.getElementById("two")!.remove();
          const host = document.getElementById("one")!;
          host.style.width = w + "px";
          host.style.height = h + "px";
          window.embeddedOne = window.embeddedMount("one");
        },
        [width, height],
      );
      await embedded.waitForTimeout(700);
      await native.waitForTimeout(100);
      const old = await native.screenshot({ animations: "disabled", caret: "hide" });
      const next = await embedded
        .locator("#one")
        .locator(".cat-root")
        .screenshot({ animations: "disabled", caret: "hide" });
      const diff = await diffImages(embedded, old, next);
      if (diff.image) fs.writeFileSync(path.join(tmp, `embedded-${width}-${dark}.png`), diff.image);
      assert.equal(diff.pixels, 0, `Embedded pixels differ at ${width}×${height}, dark=${dark}`);
      await context.close();
    }
  } finally {
    await browser.close();
  }
});

test("the embedded timeline reads as the standalone page to assistive technology", async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 1400, height: 900 }, locale: "en-GB" });
  try {
    const native = await context.newPage(),
      embedded = await context.newPage();
    await native.clock.setFixedTime(new Date(END));
    await embedded.clock.setFixedTime(new Date(END));
    await native.goto(pathToFileURL(path.join(tmp, "timeline.html")).href);
    await expect(native.locator("#stats")).not.toBeEmpty();
    await embedded.goto(url);
    await embedded.waitForFunction(() => window.embeddedReady);
    await embedded.evaluate(() => {
      window.embeddedOne = window.embeddedMount("one");
    });
    await expect(embedded.locator("#one").locator("#stats")).not.toBeEmpty();
    const tree = async (at: import("@playwright/test").Locator) => (await at.ariaSnapshot()).split("\n");
    assert.deepEqual(await tree(embedded.locator("#one")), await tree(native.locator("body")));
  } finally {
    await context.close();
  }
});

test("two viewers isolate their state, host styles, navigation and persistence", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(String(error)));
  const before = await page.evaluate(() => ({
    hash: location.hash,
    state: history.state,
    length: history.length,
    local: JSON.stringify(localStorage),
    session: JSON.stringify(sessionStorage),
  }));
  await page.evaluate(() => {
    window.embeddedOne = window.embeddedMount("one");
    window.embeddedTwo = window.embeddedMount("two", true);
  });
  assert.equal(await page.locator("iframe").count(), 0);
  await expect(page.locator("#one").locator("#sub")).toContainText("13 sessions");
  await expect(page.locator("#two").locator("#sub")).toContainText("100 sessions");
  assert.equal(await page.evaluate((ref) => window.embeddedOne.select(ref), REF), true);
  const selected = await page.evaluate(() => ({
    first: window.embeddedOne.getView().ref,
    second: window.embeddedTwo.getView().ref,
    events: window.embeddedEvents,
  }));
  assert.equal(selected.first, REF);
  assert.equal(selected.second, null);
  assert.equal(selected.events.length, 0);
  await page
    .locator("#one")
    .locator("#panel button")
    .filter({ hasText: /^Next →$/ })
    .click();
  const next = await page.evaluate(() => ({
    ref: window.embeddedOne.getView().ref,
    event: window.embeddedEvents.at(-1)?.ref,
  }));
  assert.notEqual(next.ref, REF);
  assert.equal(next.ref, next.event);
  const sizes = await page.evaluate(() => ({
    host: getComputedStyle(document.getElementById("hostButton")!).fontSize,
    viewer: getComputedStyle(document.getElementById("one")!.firstElementChild!.shadowRoot!.getElementById("keysBtn")!)
      .fontSize,
  }));
  assert.equal(sizes.host, "30px");
  assert.equal(sizes.viewer, "13px");
  await page.locator("#hostButton").focus();
  await page.keyboard.press("?");
  assert.equal(await page.locator("dialog[open]").count(), 0);
  await page
    .locator("#one")
    .locator("#tl")
    .click({ position: { x: 300, y: 80 } });
  await page.keyboard.press("?");
  assert.equal(await page.locator("#one").locator("dialog[open]").count(), 1);
  await page.keyboard.press("Escape");
  await page.locator("#two").locator("#keysBtn").focus();
  await page.keyboard.press("?");
  assert.equal(await page.locator("#two").locator("dialog[open]").count(), 1);
  assert.equal(await page.locator("#one").locator("dialog[open]").count(), 0);
  await page.keyboard.press("Escape");
  const after = await page.evaluate(() => ({
    hash: location.hash,
    state: history.state,
    length: history.length,
    local: JSON.stringify(localStorage),
    session: JSON.stringify(sessionStorage),
  }));
  assert.deepEqual(after, before);
  assert.deepEqual(errors, []);
});

test("view and theme APIs redraw without changing data or the host", async ({ page }) => {
  await page.evaluate(() => {
    window.embeddedOne = window.embeddedMount("one");
  });
  const before = await page.evaluate(() => window.embeddedOne.getView());
  const next = { from: before.to - 3600, to: before.to, ref: REF };
  await page.evaluate((view) => window.embeddedOne.setView(view), next);
  assert.deepEqual(await page.evaluate(() => window.embeddedOne.getView()), next);
  await page.evaluate(() => window.embeddedOne.setTheme("dark"));
  const dark = await page.evaluate(() =>
    getComputedStyle(document.getElementById("one")!.firstElementChild!.shadowRoot!.querySelector(".cat-root")!)
      .getPropertyValue("--page")
      .trim(),
  );
  assert.equal(dark, "#11111b");
  await page.evaluate(() => window.embeddedOne.setTheme("light"));
  const light = await page.evaluate(() =>
    getComputedStyle(document.getElementById("one")!.firstElementChild!.shadowRoot!.querySelector(".cat-root")!)
      .getPropertyValue("--page")
      .trim(),
  );
  assert.equal(light, "#f9f9f9");
  await assert.rejects(
    page.evaluate(() => window.embeddedOne.setView({ from: 0, to: 1, ref: null })),
    /one minute/,
  );
});

test("destroy, remount and hidden-host resize leave no stale instance", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(String(error)));
  await page.evaluate(() => {
    for (let i = 0; i < 5; i++) {
      const instance = window.embeddedMount("one", i % 2 === 0);
      instance.destroy();
      instance.destroy();
    }
    const host = document.getElementById("one")!;
    host.style.display = "none";
    window.embeddedOne = window.embeddedMount("one");
    host.style.display = "block";
    host.style.width = "1100px";
    host.style.height = "720px";
  });
  await expect(page.locator("#one").locator("#tl")).toBeVisible();
  await page.waitForFunction(
    () =>
      document.getElementById("one")!.firstElementChild!.shadowRoot!.querySelector<HTMLCanvasElement>("#tl")!.width > 0,
  );
  await page.evaluate(() => window.embeddedOne.destroy());
  await assert.rejects(
    page.evaluate(() => window.embeddedOne.getView()),
    /destroyed/,
  );
  assert.equal(await page.locator("canvas").count(), 0);
  await page.waitForTimeout(600);
  assert.deepEqual(errors, []);
});

test("a held destroyed controller does not retain its canvas", async ({ page, context, browserName }) => {
  test.skip(browserName !== "chromium", "Uses Chromium's explicit garbage collection protocol");
  await page.evaluate(() => {
    window.embeddedOne = window.embeddedMount("one");
    window.retiredCanvas = new WeakRef(
      document.getElementById("one")!.firstElementChild!.shadowRoot!.querySelector<HTMLCanvasElement>("#tl")!,
    );
    window.embeddedOne.destroy();
  });
  await page.waitForTimeout(200);
  const debuggerSession = await context.newCDPSession(page);
  await debuggerSession.send("HeapProfiler.collectGarbage");
  assert.equal(await page.evaluate(() => window.retiredCanvas.deref() === undefined), true);
  // A core that new data replaced goes too, while its instance lives on.
  await page.evaluate(() => {
    window.embeddedOne = window.embeddedMount("one");
    window.retiredCanvas = new WeakRef(
      document.getElementById("one")!.firstElementChild!.shadowRoot!.querySelector<HTMLCanvasElement>("#tl")!,
    );
    window.embeddedOne.replaceData(window.generatedData);
  });
  await page.waitForTimeout(200);
  await debuggerSession.send("HeapProfiler.collectGarbage");
  assert.equal(await page.evaluate(() => window.retiredCanvas.deref() === undefined), true);
  await debuggerSession.detach();
});

test("an embedded preview has usable state and links without host storage access", async ({ page, context }) => {
  const before = await page.evaluate(() => JSON.stringify(localStorage));
  await page.evaluate(() => {
    window.embeddedOne = window.embeddedMount("one");
  });
  const root = page.locator("#one");
  await root.locator('#presets button[data-span="all"]').click();
  await root.locator("#expBtn").click();
  await root.locator("#expPreview").click();
  const preview = root.locator(".preview-page");
  assert.equal(await root.locator("iframe").count(), 0);
  await expect(preview.locator("#stats")).not.toBeEmpty();
  await preview.locator("#q").fill("price");
  await preview.locator('#panel [data-go="p"]').first().click();
  const locations = await preview.locator("#locBtn").innerText();
  await preview.locator("#panel").getByRole("button", { name: "Mark", exact: true }).click();
  await expect(preview.locator("#locBtn")).not.toHaveText(locations);
  await preview.locator("#q").fill("https://github.com/example/shop/pull/7");
  await preview.locator("#q").press("Enter");
  const link = preview.locator('a[target="_blank"]').first();
  const href = await link.evaluate((element) => (element as HTMLAnchorElement).href);
  await context.route("https://**", (route) => route.fulfill({ contentType: "text/html", body: "Fixture forge" }));
  const [popup] = await Promise.all([page.waitForEvent("popup"), link.click()]);
  await popup.waitForLoadState("domcontentloaded");
  assert.equal(popup.url(), href);
  await popup.close();
  await root.locator('.expView [data-a="close"]').click();
  assert.equal(await page.evaluate(() => JSON.stringify(localStorage)), before);
  assert.equal(await root.locator(".expView").count(), 0);
  assert.deepEqual(await page.evaluate(() => window.cspErrors), []);
  assert.deepEqual(await page.evaluate(() => window.__zod_globalConfig), { jitless: false });
});

test("an embedded export opens as an offline standalone page with its own CSP", async ({ page, context }) => {
  await page.evaluate(() => {
    window.embeddedOne = window.embeddedMount("one");
    (window as { showSaveFilePicker?: unknown }).showSaveFilePicker = undefined;
  });
  const root = page.locator("#one");
  await root.locator("#expBtn").click();
  const [download] = await Promise.all([page.waitForEvent("download"), root.locator("#expSave").click()]);
  const file = path.join(tmp, download.suggestedFilename());
  await download.saveAs(file);
  const html = fs.readFileSync(file, "utf8");
  assert.match(html, /script-src 'sha256-/);
  assert.doesNotMatch(html, /import\s*\(/);
  const exported = await context.newPage();
  const errors: string[] = [];
  exported.on("pageerror", (error) => errors.push(String(error)));
  await exported.clock.setFixedTime(new Date(END));
  await exported.goto(pathToFileURL(file).href);
  await expect(exported.locator("#stats")).not.toBeEmpty();
  assert.equal(await exported.locator("#expBtn").count(), 1);
  assert.deepEqual(errors, []);
});

/** How many of a canvas's sampled pixels are drawn. */
const drawn = (canvas: HTMLCanvasElement) => {
  const pixels = canvas.getContext("2d")!.getImageData(0, 0, canvas.width, canvas.height).data;
  let count = 0;
  for (let i = 3; i < pixels.length; i += 4 * 97) if (pixels[i]) count++;
  return count;
};

test("surfaces placed apart are one timeline", async ({ page }) => {
  await page.evaluate(() => {
    for (const id of ["one", "two"]) document.getElementById(id)!.remove();
    const place = (id: string, width: number, height?: number, into: HTMLElement = document.body) => {
      const element = document.createElement("div");
      element.id = id;
      element.style.width = width + "px";
      if (height) element.style.height = height + "px";
      into.append(element);
      return element;
    };
    const header = place("s-header", 1300),
      counts = place("s-counts", 1300),
      strip = place("s-strip", 1300);
    const row = document.createElement("div");
    row.style.display = "flex";
    document.body.append(row);
    const timeline = place("s-timeline", 900, 500, row),
      panel = place("s-panel", 360, 500, row);
    window.embeddedOne = window.embeddedCreate({
      data: window.fixtureData,
      onSelect: (value) => window.embeddedEvents.push(value),
      surfaces: { header, counts, strip, timeline, panel },
    });
  });
  const header = page.locator("#s-header"),
    timeline = page.locator("#s-timeline"),
    panel = page.locator("#s-panel");
  await expect(header.locator("#sub")).toContainText("13 sessions");
  await expect(page.locator("#s-counts #stats")).not.toBeEmpty();
  // A region not placed is nowhere in the page.
  assert.equal(await page.locator("#legend").count(), 0);
  await expect.poll(() => timeline.locator("#tl").evaluate(drawn)).toBeGreaterThan(0);
  const sizes = await page.evaluate(() => {
    const size = (id: string, inner: string) =>
      document.getElementById(id)!.firstElementChild!.shadowRoot!.querySelector(inner)!.getBoundingClientRect();
    return {
      header: document.getElementById("s-header")!.getBoundingClientRect().height,
      timeline: size("s-timeline", ".tl-wrap"),
      panel: size("s-panel", "#panel"),
    };
  });
  assert(sizes.header > 30 && sizes.header < 200, JSON.stringify(sizes));
  assert(
    Math.abs(sizes.timeline.width - 900) <= 2 && Math.abs(sizes.timeline.height - 500) <= 2,
    JSON.stringify(sizes),
  );
  assert(Math.abs(sizes.panel.width - 360) <= 2 && Math.abs(sizes.panel.height - 500) <= 2, JSON.stringify(sizes));

  // The header's controls move the timeline; the API's selection shows in
  // the panel, and the panel's own selection reaches the host.
  await header.locator('#presets button[data-span="86400"]').click();
  const day = await page.evaluate(() => window.embeddedOne.getView());
  assert(Math.abs(day.to - day.from - 86400) < 120, JSON.stringify(day));
  assert.equal(await page.evaluate((ref) => window.embeddedOne.select(ref), REF), true);
  await expect(panel.locator("#nx")).toBeVisible();
  await panel.locator("#nx").click();
  const next = await page.evaluate(() => ({
    ref: window.embeddedOne.getView().ref,
    events: window.embeddedEvents,
  }));
  assert.notEqual(next.ref, REF);
  assert.deepEqual(next.events, [{ ref: next.ref }]);

  // The header's theme button sets every surface's theme.
  await header.locator("#themeBtn").click();
  await header.locator("#themeBtn").click();
  assert.deepEqual(
    await page.evaluate(() =>
      [...document.querySelectorAll("cat-viewer")].map(
        (owner) => owner.shadowRoot!.querySelector<HTMLElement>(".cat-root")!.dataset.theme,
      ),
    ),
    ["dark", "dark", "dark", "dark", "dark"],
  );
  await header.locator("#themeBtn").click();

  // Keys work from the timeline's surface and open the sheet there.
  const box = (await timeline.locator("#tl").boundingBox())!;
  await page.mouse.click(box.x + 300, box.y + 20);
  await page.keyboard.press("?");
  await expect(timeline.locator("dialog[open]")).toHaveCount(1);
  await page.keyboard.press("Escape");
  await expect(page.locator("dialog[open]")).toHaveCount(0);
  assert(!(await page.evaluate(() => window.hostKeys)).includes("?"));

  // The tooltip and the colours show beside the pointer, in the timeline.
  let found = false;
  for (let y = 35; y < Math.min(box.height - 5, 250); y += 10) {
    await page.mouse.move(box.x + 40, box.y + y);
    if (!(await timeline.locator("#tip").isVisible())) continue;
    await page.mouse.click(box.x + 40, box.y + y, { button: "right" });
    const colours = timeline.locator("#colorPop");
    if (!(await colours.isVisible())) continue;
    assert(Math.abs((await colours.boundingBox())!.x - (box.x + 40)) <= 2);
    found = true;
    break;
  }
  assert(found, "No tooltip/colour lane was exercised");
  await page.keyboard.press("Escape");
  assert.deepEqual(await page.evaluate(() => window.cspErrors), []);
});

test("a surface mounts, unmounts and mounts again elsewhere", async ({ page }) => {
  const result = await page.evaluate(async () => {
    const one = document.getElementById("one")!,
      two = document.getElementById("two")!;
    const timeline = window.embeddedCreate({ data: window.fixtureData });
    const frames = () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const canvas = (host: HTMLElement) => host.firstElementChild!.shadowRoot!.querySelector<HTMLCanvasElement>("#tl")!;
    // As `drawn` outside, which this page cannot call; a canvas not sized yet
    // has drawn nothing.
    const drawn = (element: HTMLCanvasElement) => {
      if (!element.width || !element.height) return 0;
      const pixels = element.getContext("2d")!.getImageData(0, 0, element.width, element.height).data;
      let count = 0;
      for (let i = 3; i < pixels.length; i += 4 * 97) if (pixels[i]) count++;
      return count;
    };
    // A surface is sized and drawn at the frames after it mounts, which a
    // loaded browser may take a while to run.
    const settled = async (host: HTMLElement) => {
      for (let frame = 0; frame < 300; frame++) {
        const count = drawn(canvas(host));
        if (count) return count;
        await frames();
      }
      return 0;
    };
    const refused = (action: () => unknown) => {
      try {
        action();
        return false;
      } catch {
        return true;
      }
    };
    const unmounted = timeline.getView();
    const drop = timeline.mount("timeline", one);
    const first = await settled(one);
    const twice = refused(() => timeline.mount("timeline", two)),
      overPage = refused(() => timeline.mount("page", two));
    drop();
    drop();
    const emptied = one.childNodes.length === 0;
    const page = timeline.mount("page", two);
    const again = await settled(two),
      underPage = refused(() => timeline.mount("panel", one));
    page();
    const back = timeline.mount("timeline", one);
    const third = await settled(one);
    back();
    timeline.destroy();
    return {
      unmounted: unmounted.to > unmounted.from,
      first,
      twice,
      overPage,
      emptied,
      again,
      underPage,
      third,
      clean: !one.childNodes.length && !two.childNodes.length,
      destroyed: refused(() => timeline.getView()),
    };
  });
  assert.deepEqual(
    { ...result, first: result.first > 0, again: result.again > 0, third: result.third > 0 },
    {
      unmounted: true,
      first: true,
      twice: true,
      overPage: true,
      emptied: true,
      again: true,
      underPage: true,
      third: true,
      clean: true,
      destroyed: true,
    },
  );
});

test("new data replaces the timeline's as a reload would", async ({ page }) => {
  await page.evaluate((ref) => {
    window.embeddedOne = window.embeddedMount("one");
    window.embeddedOne.select(ref);
  }, REF);
  const root = page.locator("#one");
  await root.locator("#foldPanel").click();
  const before = await page.evaluate(() => {
    const view = window.embeddedOne.getView();
    window.embeddedOne.setView({ ...view, from: view.to - 7200 });
    return window.embeddedOne.getView();
  });
  assert.equal(before.ref, REF);
  // The same sessions, built again: the view, the selection and the
  // preferences stay, and the host hears of no selection of its own.
  await page.evaluate(() =>
    window.embeddedOne.replaceData({ ...(window.fixtureData as object), built: "2026-12-07T12:00:00.000Z" }),
  );
  assert.deepEqual(await page.evaluate(() => window.embeddedOne.getView()), before);
  await expect(root.locator("main")).toHaveClass(/panel-folded/);
  await expect(root.locator("#tl")).toHaveCount(1);
  // Other data: its sessions show, and a selection it lacks is cleared.
  await page.evaluate(() => window.embeddedOne.replaceData(window.generatedData));
  await expect(root.locator("#sub")).toContainText("100 sessions");
  const other = await page.evaluate(() => window.embeddedOne.getView());
  assert.equal(other.ref, null);
  // Data it refuses changes nothing.
  const refused = await page.evaluate(() => {
    try {
      window.embeddedOne.replaceData({ v: 999 });
      return false;
    } catch {
      return true;
    }
  });
  assert(refused);
  await expect(root.locator("#sub")).toContainText("100 sessions");
  assert.deepEqual(await page.evaluate(() => window.embeddedOne.getView()), other);
  await expect(root.locator("#tl")).toHaveCount(1);
  assert.deepEqual(await page.evaluate(() => window.embeddedEvents), []);
});

test("new data keeps what the person set up: a comment just typed, the search, the project, the focus", async ({
  page,
}) => {
  await page.evaluate((ref) => {
    window.embeddedOne = window.embeddedMount("one");
    window.embeddedOne.select(ref);
  }, REF);
  const root = page.locator("#one");
  await root.locator("#panel").getByRole("button", { name: "Mark", exact: true }).click();
  await page.keyboard.type("typed just now");
  // Within the pause the comment waits for before it is saved.
  const same = { ...(await page.evaluate(() => window.fixtureData as object)), built: "2026-12-07T12:00:00.000Z" };
  await page.evaluate((data) => window.embeddedOne.replaceData(data), same);
  await expect(root.locator("#panel [data-sec=t-markers] textarea")).toHaveValue("typed just now");

  const project = await root.locator("#proj select").evaluate((select: HTMLSelectElement) => {
    select.selectedIndex = 1;
    select.dispatchEvent(new Event("change", { bubbles: true }));
    return select.value;
  });
  await root.locator("#q").fill("shop");
  await expect.poll(() => root.locator("#panel").innerText()).toContain("shop");
  const shown = await page.evaluate((data) => window.embeddedOne.replaceData(data), same);
  assert.equal(shown.ref, REF);
  await expect(root.locator("#q")).toHaveValue("shop");
  await expect(root.locator("#q")).toBeFocused();
  await expect(root.locator("#proj select")).toHaveValue(project);
  // Typing goes on in the field, and its keys stay the timeline's.
  await page.keyboard.type("s");
  await expect(root.locator("#q")).toHaveValue("shops");
  assert(!(await page.evaluate(() => window.hostKeys)).includes("s"));
  assert.deepEqual(await page.evaluate(() => window.embeddedEvents), []);
});

test("the lanes keep their scroll as a surface moves and as new data comes", async ({ page }) => {
  const scrolled = await page.evaluate(async () => {
    const one = document.getElementById("one")!,
      two = document.getElementById("two")!;
    const frames = () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const wrap = (host: HTMLElement) => host.firstElementChild!.shadowRoot!.querySelector<HTMLElement>("#wrap")!;
    const timeline = window.embeddedCreate({ data: window.generatedData, surfaces: { timeline: two } });
    for (let frame = 0; frame < 300 && wrap(two).scrollHeight <= wrap(two).clientHeight; frame++) await frames();
    wrap(two).scrollTop = 300;
    const before = wrap(two).scrollTop;
    timeline.unmount("timeline");
    timeline.mount("timeline", one);
    const moved = wrap(one).scrollTop;
    timeline.replaceData(window.generatedData);
    const replaced = wrap(one).scrollTop;
    timeline.destroy();
    return { before, moved, replaced };
  });
  assert.equal(scrolled.before, 300);
  assert.deepEqual(scrolled, { before: 300, moved: 300, replaced: 300 });
});

test("a replacement that fails to start leaves the timeline working as it was", async ({ page }) => {
  await page.evaluate((ref) => {
    window.embeddedOne = window.embeddedMount("one");
    window.embeddedOne.select(ref);
  }, REF);
  const before = await page.evaluate(() => window.embeddedOne.getView());
  const failed = await page.evaluate(() => {
    // oxlint-disable-next-line typescript/unbound-method -- save and restore the prototype for deliberate failure injection
    const fill = CanvasRenderingContext2D.prototype.fillRect;
    // The new core's first draw fails, and only that one.
    CanvasRenderingContext2D.prototype.fillRect = () => {
      CanvasRenderingContext2D.prototype.fillRect = fill;
      throw new Error("Deliberate core start failure");
    };
    try {
      window.embeddedOne.replaceData(window.generatedData);
      return null;
    } catch (error) {
      return String(error);
    } finally {
      CanvasRenderingContext2D.prototype.fillRect = fill;
    }
  });
  assert.match(failed ?? "", /Deliberate core start failure/);
  const root = page.locator("#one");
  await expect(root.locator("#sub")).toContainText("13 sessions");
  assert.deepEqual(await page.evaluate(() => window.embeddedOne.getView()), before);
  await expect.poll(() => root.locator("#tl").evaluate(drawn)).toBeGreaterThan(0);
  const box = (await root.locator("#tl").boundingBox())!;
  await page.mouse.click(box.x + 300, box.y + 20);
  await page.keyboard.press("?");
  await expect(root.locator("dialog:modal")).toHaveCount(1);
  await page.keyboard.press("Escape");
  await expect(root.locator("dialog[open]")).toHaveCount(0);
});

test("a surface taken out closes what it had open, which opens again as before", async ({ page }) => {
  await page.evaluate(() => {
    const header = document.getElementById("one")!,
      timeline = document.getElementById("two")!;
    header.style.height = "auto";
    window.embeddedOne = window.embeddedCreate({ data: window.fixtureData, surfaces: { header, timeline } });
  });
  const header = page.locator("#one"),
    timeline = page.locator("#two");
  await expect.poll(() => timeline.locator("#tl").evaluate(drawn)).toBeGreaterThan(0);
  const press = async () => {
    const box = (await timeline.locator("#tl").boundingBox())!;
    await page.mouse.click(box.x + 300, box.y + 20);
  };
  // The keys sheet, open in the timeline as it goes.
  await press();
  await page.keyboard.press("?");
  await expect(timeline.locator("dialog:modal")).toHaveCount(1);
  await page.evaluate(() => {
    window.embeddedOne.unmount("timeline");
    window.embeddedOne.mount("timeline", document.getElementById("two")!);
  });
  await expect(page.locator("dialog[open]")).toHaveCount(0);
  await press();
  await page.keyboard.press("?");
  await expect(timeline.locator("dialog:modal")).toHaveCount(1);
  await page.keyboard.press("Escape");
  await expect(page.locator("dialog[open]")).toHaveCount(0);

  // A toolbar box, and the export's preview, open in the header as it goes.
  await header.locator("#ordBtn").click();
  await expect(header.locator("#ordPop")).toBeVisible();
  const again = () =>
    page.evaluate(() => {
      window.embeddedOne.unmount("header");
      window.embeddedOne.mount("header", document.getElementById("one")!);
    });
  await again();
  await expect(header.locator("#ordPop")).toBeHidden();
  await header.locator("#expBtn").click();
  await header.locator("#expPreview").click();
  await expect(header.locator(".expView")).toHaveCount(1);
  await again();
  await expect(page.locator("dialog[open]")).toHaveCount(0);
  await header.locator("#expBtn").click();
  await header.locator("#expPreview").click();
  await expect(header.locator(".expView:modal .preview-page #stats")).not.toBeEmpty();
  await header.locator('.expView [data-a="close"]').click();
  await expect(page.locator("dialog[open]")).toHaveCount(0);

  // A press in the host, outside the surfaces, closes a box.
  await header.locator("#ordBtn").click();
  await expect(header.locator("#ordPop")).toBeVisible();
  await page.locator("#hostButton").click();
  await expect(header.locator("#ordPop")).toBeHidden();
  assert.deepEqual(await page.evaluate(() => window.cspErrors), []);
});

test("a header folded in the page does not fold surfaces shown apart", async ({ page }) => {
  await page.evaluate(() => {
    window.embeddedOne = window.embeddedCreate({ data: window.fixtureData });
    window.embeddedOne.mount("page", document.getElementById("one")!);
  });
  const one = page.locator("#one"),
    two = page.locator("#two");
  await one.locator("#foldTop").click();
  await expect(one.locator("#stats")).toBeHidden();
  await page.evaluate(() => {
    const two = document.getElementById("two")!,
      counts = document.createElement("div");
    two.style.height = "auto";
    two.after(counts);
    counts.id = "counts";
    window.embeddedOne.unmount("page");
    window.embeddedOne.mount("header", two);
    window.embeddedOne.mount("counts", counts);
  });
  await expect(two.locator("#presets")).toBeVisible();
  await expect(page.locator("#counts #stats")).toBeVisible();
});

test("a surface given at the start comes out alone, and one given no element is left out", async ({ page }) => {
  const result = await page.evaluate(() => {
    const one = document.getElementById("one")!;
    const timeline = window.embeddedCreate({ data: window.fixtureData, surfaces: { timeline: one, panel: undefined } });
    const placed = one.childNodes.length;
    timeline.unmount("timeline");
    timeline.unmount("timeline");
    const emptied = one.childNodes.length === 0;
    timeline.mount("panel", one);
    const panel = one.firstElementChild!.shadowRoot!.querySelector("#panel") !== null;
    timeline.destroy();
    return { placed, emptied, panel, clean: one.childNodes.length === 0 };
  });
  assert.deepEqual(result, { placed: 1, emptied: true, panel: true, clean: true });
});

/** A timeline and its strip apart, whose host records what it is told. */
async function placeTold(page: Page, onTime = true) {
  await page.evaluate((onTime) => {
    for (const id of ["one", "two"]) document.getElementById(id)!.remove();
    const place = (id: string, height?: number) => {
      const element = document.createElement("div");
      element.id = id;
      element.style.width = "1000px";
      if (height) element.style.height = height + "px";
      document.body.append(element);
      return element;
    };
    window.told = { views: [], times: [] };
    window.embeddedOne = window.embeddedCreate({
      data: window.fixtureData,
      onSelect: (value) => window.embeddedEvents.push(value),
      onView: (view) => window.told.views.push(view),
      ...(onTime && { onTime: (time: number) => window.told.times.push(time) }),
      surfaces: { strip: place("s-strip"), timeline: place("s-timeline", 500) },
    });
  }, onTime);
  const box = (await page.locator("#s-timeline #tl").boundingBox())!;
  return {
    box,
    told: () => page.evaluate(() => window.told),
    view: () => page.evaluate(() => window.embeddedOne.getView()),
    /** The x of a time on the lanes, as the timeline draws it. */
    x: (time: number, view: { from: number; to: number }) =>
      box.x + 210 + ((time - view.from) / (view.to - view.from)) * (box.width - 220),
    /** Longer than a range takes to settle. */
    rest: () => page.waitForTimeout(200),
  };
}

test("a host is told the range a person sets, once it rests, and not its own", async ({ page }) => {
  const { box, told, view, rest } = await placeTold(page);
  const opened = await view();
  await page.evaluate((v) => window.embeddedOne.setView({ ...v, from: v.to - 7200 }), opened);
  await page.evaluate((ref) => window.embeddedOne.select(ref), REF);
  await page.evaluate(() => window.embeddedOne.setTheme("dark"));
  await rest();
  assert.deepEqual((await told()).views, []);

  // A drag is told as it ends, a zoom of several turns of the wheel once.
  await page.mouse.move(box.x + 600, box.y + 200);
  await page.mouse.down();
  await page.mouse.move(box.x + 500, box.y + 200, { steps: 5 });
  await page.evaluate(() => window.embeddedOne.setTheme("light"));
  await rest();
  assert.deepEqual((await told()).views, []);
  await page.mouse.up();
  await expect.poll(async () => (await told()).views.length).toBe(1);
  assert.deepEqual((await told()).views[0], await view());
  await page.evaluate(() => {
    const tl = document.querySelector("#s-timeline cat-viewer")!.shadowRoot!.querySelector("#tl")!,
      clientX = tl.getBoundingClientRect().x + 600;
    for (let k = 0; k < 4; k++)
      tl.dispatchEvent(new WheelEvent("wheel", { deltaY: 40, clientX, ctrlKey: true, cancelable: true }));
  });
  await expect.poll(async () => (await told()).views.length).toBe(2);
  await rest();
  const { views } = await told();
  assert.equal(views.length, 2);
  assert.deepEqual(views[1], await view());
  assert(views[1].to - views[1].from > 2 * (views[0].to - views[0].from), JSON.stringify(views));

  // Drawn again as it is, it is told no more.
  await page.evaluate(() => window.embeddedOne.setTheme("dark"));
  await rest();
  assert.equal((await told()).views.length, 2);

  // What the person set before the host's call is told where it stays, and
  // not where the host's own range takes its place.
  const wheel = (then: string) =>
    page.evaluate((then) => {
      const tl = document.querySelector("#s-timeline cat-viewer")!.shadowRoot!.querySelector("#tl")!;
      tl.dispatchEvent(new WheelEvent("wheel", { deltaX: 30, bubbles: true, cancelable: true }));
      if (then === "time") window.embeddedOne.setTime(null);
      else if (then === "same") window.embeddedOne.setView(window.embeddedOne.getView());
      else window.embeddedOne.setView({ ...window.embeddedOne.getView(), from: window.embeddedOne.getView().to - 600 });
    }, then);
  await wheel("time");
  await expect.poll(async () => (await told()).views.length).toBe(3);
  await wheel("same");
  await expect.poll(async () => (await told()).views.length).toBe(4);
  await wheel("other");
  await rest();
  assert.equal((await told()).views.length, 4);

  // New data answers the view it shows, and tells none.
  await page.evaluate(() => window.embeddedOne.replaceData(window.generatedData));
  await rest();
  assert.equal((await told()).views.length, 4);
  // The core of that data tells in its turn, and none does once destroyed.
  await page.mouse.wheel(60, 0);
  await expect.poll(async () => (await told()).views.length).toBe(5);
  await page.mouse.wheel(60, 0);
  await page.evaluate(() => window.embeddedOne.destroy());
  await rest();
  assert.equal((await told()).views.length, 5);
});

test("a host's time is a line down the lanes and on the strip, where it is", async ({ page }) => {
  const { view, x } = await placeTold(page);
  const line = page.locator("#s-timeline #time"),
    label = line.locator("#timeAt"),
    mark = page.locator("#s-strip #stripTime"),
    centre = async (l: typeof line) => {
      const b = (await l.boundingBox())!;
      return b.x + b.width / 2;
    },
    show = (t: number | null) => page.evaluate((t) => window.embeddedOne.setTime(t), t),
    look = (v: TimelineView) => page.evaluate((v) => window.embeddedOne.setView(v), v);
  await expect(line).toBeHidden();
  await expect(mark).toBeHidden();
  const opened = await view(),
    at = opened.from + (opened.to - opened.from) / 4;
  await show(at);
  assert(Math.abs((await centre(line)) - x(at, opened)) <= 1);
  const onStrip = await centre(mark);
  await expect(label).not.toBeEmpty();

  // It keeps its time as the range moves, and is on the strip alone once it
  // is out of view.
  const nearer = { ...opened, from: at - 600, to: at + 1800 },
    beyond = { ...opened, from: at + 600, to: at + 1800 };
  await look(nearer);
  assert(Math.abs((await centre(line)) - x(at, nearer)) <= 1);
  await expect(label).toHaveText(
    await page.evaluate((t) => new Date(Math.floor(t) * 1000).toTimeString().slice(0, 8), at),
  );
  await look(beyond);
  await expect(line).toBeHidden();
  assert(Math.abs((await centre(mark)) - onStrip) <= 1);

  // On the strip it is where a click brings that time in view, at each width
  // the host gives the strip, and over each data.
  const brought = async () => {
    await look(beyond);
    const strip = (await page.locator("#s-strip #ov").boundingBox())!;
    await page.mouse.click(await centre(mark), strip.y + strip.height / 2);
    const { from, to } = await view();
    return Math.abs((from + to) / 2 - at);
  };
  assert((await brought()) < 1800, "1000 px");
  await page.evaluate(() => (document.getElementById("s-strip")!.style.width = "500px"));
  await expect.poll(async () => Math.abs((await centre(mark)) - onStrip)).toBeGreaterThan(50);
  assert((await brought()) < 3600, "500 px");

  // Neither shows a time before or after the period.
  for (const years of [-20, 20]) {
    await show(at + years * 365 * 86400);
    await expect(line).toBeHidden();
    await expect(mark).toBeHidden();
  }

  // New data leaves it, a time that is none is refused, and null takes it away.
  await show(at);
  await page.evaluate((v) => {
    window.embeddedOne.replaceData(window.fixtureData);
    window.embeddedOne.setView(v);
  }, nearer);
  assert(Math.abs((await centre(line)) - x(at, nearer)) <= 1);
  for (const bad of [NaN, Infinity, 1e15]) await assert.rejects(show(bad), /seconds since 1970/);
  await expect(line).toBeVisible();

  // A surface mounted later has it too, and Align covers it.
  await page.evaluate(() => {
    const strip = document.getElementById("s-strip")!;
    window.embeddedOne.unmount("strip");
    window.embeddedOne.mount("strip", strip);
  });
  await expect(mark).toBeVisible();
  await page.evaluate(() => {
    const header = document.createElement("div");
    header.id = "s-header";
    document.body.append(header);
    window.embeddedOne.mount("header", header);
  });
  await page.locator("#s-header #alignBtn").click();
  const shot = async () => (await page.locator("#s-timeline").screenshot()).toString("base64"),
    covered = await shot();
  await show(null);
  assert.equal(await shot(), covered);
  await page.locator("#s-header #alignBtn").click();
  await expect(line).toBeHidden();
  await expect(mark).toBeHidden();
  assert.deepEqual(await page.evaluate(() => window.cspErrors), []);
});

test("a press on the time axis gives the host the time under it", async ({ page }) => {
  const { box, told, view, x, rest } = await placeTold(page);
  const opened = await view(),
    middle = (opened.from + opened.to) / 2,
    tl = page.locator("#s-timeline #tl"),
    pointer = () => tl.evaluate((c) => getComputedStyle(c).cursor);
  await page.mouse.move(x(middle, opened), box.y + 14);
  assert.equal(await pointer(), "ew-resize");
  await page.mouse.down();
  await page.mouse.move(x(middle, opened) + 100, box.y + 60, { steps: 2 });
  // Moved up or down, it is the same time; past an end of the range, that end.
  await page.mouse.move(x(middle, opened) + 100, box.y + 90);
  await page.mouse.move(box.x + box.width + 200, box.y + 14);
  await page.mouse.move(box.x + 100, box.y + 14);
  await page.mouse.up();
  await page.mouse.move(box.x + 500, box.y + 14);
  await rest();
  const { times, views } = await told(),
    pixel = (opened.to - opened.from) / (box.width - 220);
  assert.equal(times.length, 5);
  for (const [k, time] of [middle, middle + 50 * pixel, middle + 100 * pixel, opened.to, opened.from].entries())
    assert(Math.abs(times[k] - time) <= pixel, `${k}: ${times[k]} is not ${time}`);
  // The host alone moves the line, and the range stays.
  await expect(page.locator("#s-timeline #time")).toBeHidden();
  assert.deepEqual(await view(), opened);
  assert.deepEqual(views, []);

  // The lanes, their headers and a marker's flag keep what a press does there.
  await page.mouse.move(box.x + 500, box.y + 200);
  assert.notEqual(await pointer(), "ew-resize");
  await page.mouse.click(box.x + 60, box.y + 14);
  await page.mouse.dblclick(box.x + 400, box.y + 14);
  assert.equal((await told()).times.length, 7);
  await page.mouse.click(box.x + 404, box.y + 14);
  await rest();
  const after = await told();
  assert.equal(after.times.length, 7);
  assert.equal(after.views.length, 1, "the marker's flag did not centre the view");
});

test("the time axis moves the view where the host takes no time", async ({ page }) => {
  const { box, view } = await placeTold(page, false);
  const opened = await view();
  await page.mouse.move(box.x + 600, box.y + 14);
  assert.notEqual(await page.locator("#s-timeline #tl").evaluate((c) => getComputedStyle(c).cursor), "ew-resize");
  await page.mouse.down();
  await page.mouse.move(box.x + 500, box.y + 14, { steps: 3 });
  await page.mouse.up();
  assert((await view()).from > opened.from);
});

test("a press on the time axis ends with its release, wherever that is", async ({ page }) => {
  const { box, told } = await placeTold(page),
    y = box.y + 14,
    count = async () => (await told()).times.length,
    tl = page.locator("#s-timeline #tl");
  // M marks the time pressed: its flag takes the next press there.
  await page.mouse.click(box.x + 400, y);
  assert.equal(await count(), 1);
  await page.keyboard.press("m");
  await page.mouse.click(box.x + 404, y);
  assert.equal(await count(), 1);
  // Released over the lanes, the pointer is theirs again.
  await page.mouse.move(box.x + 800, y);
  await page.mouse.down();
  await page.mouse.move(box.x + 850, box.y + 250);
  await page.mouse.up();
  assert.equal(await count(), 3);
  assert.notEqual(await tl.evaluate((c) => getComputedStyle(c).cursor), "ew-resize");
  // A drag of the lanes that crosses the axis stays theirs.
  await page.mouse.down();
  await page.mouse.move(box.x + 850, y, { steps: 3 });
  assert.notEqual(await tl.evaluate((c) => getComputedStyle(c).cursor), "ew-resize");
  await page.mouse.up();
  assert.equal(await count(), 3);
  // Taken back by the browser, or released while the host has the timeline
  // elsewhere, it asks for no more.
  await page.mouse.move(box.x + 800, y);
  await page.mouse.down();
  await tl.dispatchEvent("pointercancel");
  await page.mouse.move(box.x + 820, y);
  await page.mouse.up();
  assert.equal(await count(), 4);
  await page.mouse.move(box.x + 800, y);
  await page.mouse.down();
  await page.evaluate(() => {
    const host = document.getElementById("s-timeline")!;
    host.remove();
    window.hostMoved = host;
  });
  await page.mouse.up();
  await page.evaluate(() => document.body.append(window.hostMoved));
  await page.mouse.move(box.x + 900, y);
  await page.mouse.move(box.x + 920, y);
  assert.equal(await count(), 5);
});

test("a host follows the time it is given, to the edge of the range", async ({ page }) => {
  const { box } = await placeTold(page);
  await page.evaluate(() => {
    window.embeddedOne.destroy();
    const [strip, timeline] = ["s-strip", "s-timeline"].map((id) => document.getElementById(id));
    const followed: Timeline = window.embeddedCreate({
      data: window.fixtureData,
      onTime(time) {
        window.told.times.push(time);
        followed.setTime(time);
      },
      surfaces: { strip, timeline },
    });
    window.embeddedOne = followed;
  });
  const line = page.locator("#s-timeline #time"),
    left = async () => (await line.boundingBox())!.x - box.x;
  for (let k = 0; k < 12; k++) {
    await page.mouse.move(box.x + 700, box.y + 200);
    await page.mouse.down();
    await page.mouse.move(box.x + 663 - k, box.y + 200, { steps: 2 });
    await page.mouse.up();
    await page.mouse.move(box.x + 400, box.y + 14);
    await page.mouse.down();
    await page.mouse.move(box.x + 100, box.y + 14);
    await expect(line).toBeVisible({ timeout: 500 });
    assert(Math.abs((await left()) - 210) <= 1.5, String(await left()));
    await page.mouse.up();
  }
  // What it does in the callback may be its last.
  await page.evaluate(() => {
    window.embeddedOne.destroy();
    const last: Timeline = window.embeddedCreate({
      data: window.fixtureData,
      onTime(time) {
        last.setTime(time);
        last.setView(last.getView());
        last.destroy();
      },
      surfaces: { timeline: document.getElementById("s-timeline") },
    });
  });
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(String(error)));
  const last = (await page.locator("#s-timeline #tl").boundingBox())!;
  await page.mouse.click(last.x + 500, last.y + 14);
  await expect(page.locator("#s-timeline canvas")).toHaveCount(0);
  assert.deepEqual(errors, []);
});

test("a range a host sets keeps the search and the scroll of a reference still selected", async ({ page }) => {
  await placeTold(page);
  await page.evaluate(() => {
    const header = document.createElement("div");
    document.body.prepend(header);
    window.embeddedOne.mount("header", header);
    window.embeddedOne.replaceData(window.generatedData);
    document.getElementById("s-timeline")!.style.height = "200px";
  });
  const search = page.locator("#q"),
    wrap = page.locator("#s-timeline #wrap"),
    scrolled = () => wrap.evaluate((w) => w.scrollTop),
    nudge = (ref?: string | null) =>
      page.evaluate((ref) => {
        const v = window.embeddedOne.getView();
        window.embeddedOne.setView({ from: v.from + 60, to: v.to + 60, ref: ref === undefined ? v.ref : ref });
      }, ref);
  const first = await page.evaluate(() => {
    const { sessions } = window.generatedData as { sessions: { uid: string }[] };
    return sessions.map((s) => `claude:${s.uid}`).find((ref) => window.embeddedOne.select(ref))!;
  });
  // Wide enough for more lanes than fit.
  await page.evaluate(() => {
    const v = window.embeddedOne.getView();
    window.embeddedOne.setView({ ...v, to: v.from + 20 * 86400 });
  });
  await search.fill("a");
  await wrap.evaluate((w) => (w.scrollTop = 90));
  assert.equal(await scrolled(), 90);
  await nudge();
  assert.equal(await search.inputValue(), "a");
  assert.equal(await scrolled(), 90);
  assert.equal(await page.evaluate(() => window.embeddedOne.getView().ref), first);
  await nudge(null);
  assert.equal(await search.inputValue(), "");
  assert.equal(await page.evaluate(() => window.embeddedOne.getView().ref), null);
});

test.describe("with a finger", () => {
  test.use({ hasTouch: true });
  test("a drag on the time axis gives each time, and a second finger none", async ({ page }) => {
    const { box, told, view } = await placeTold(page),
      opened = await view(),
      client = await page.context().newCDPSession(page),
      at = (x: number, id = 1, y = 14) => ({ x: box.x + x, y: box.y + y, id }),
      touch = (type: "touchStart" | "touchMove" | "touchEnd", touchPoints: { x: number; y: number; id: number }[]) =>
        client.send("Input.dispatchTouchEvent", { type, touchPoints });
    await touch("touchStart", [at(400)]);
    for (let k = 1; k <= 10; k++) await touch("touchMove", [at(400 + 20 * k)]);
    await expect.poll(async () => (await told()).times.length).toBe(11);
    await touch("touchStart", [at(600), at(800, 2, 200)]);
    await touch("touchMove", [at(600), at(850, 2, 200)]);
    await touch("touchMove", [at(620), at(850, 2, 200)]);
    await touch("touchEnd", []);
    await page.waitForTimeout(200);
    const { times } = await told();
    assert.equal(times.length, 12);
    assert(times.every((time, k) => k === 0 || time > times[k - 1]));
    assert.deepEqual(await view(), opened);
  });
});

test("the replay closes as its surface goes", async ({ page }) => {
  await page.evaluate(() => {
    window.embeddedOne = window.embeddedCreate({ data: window.fixtureData });
    window.embeddedOne.mount("page", document.getElementById("one")!);
  });
  const one = page.locator("#one");
  await one.locator("#replayBtn").click();
  await one.locator('#replay [data-a="play"]').click();
  await page.evaluate(() => {
    window.embeddedOne.unmount("page");
    window.embeddedOne.mount("page", document.getElementById("one")!);
  });
  await expect(one.locator("#replay")).toBeHidden();
  await expect(one.locator("#replayBtn")).toHaveAttribute("aria-pressed", "false");
});

test("the replay stays open with new data, where it was", async ({ page }) => {
  await page.evaluate(() => {
    window.embeddedOne = window.embeddedCreate({ data: window.fixtureData });
    window.embeddedOne.mount("page", document.getElementById("one")!);
  });
  const one = page.locator("#one"),
    position = one.locator("#replay").getByLabel("Position");
  await one.locator("#replayBtn").click();
  await position.fill("4000");
  await page.evaluate(() => window.embeddedOne.replaceData(window.fixtureData));
  await expect(one.locator("#replay")).toBeVisible();
  await expect(one.locator("#replayBtn")).toHaveAttribute("aria-pressed", "true");
  await expect(position).toHaveValue("4000");
  // The control that had the focus keeps it.
  await expect(position).toBeFocused();
});

test("the replay's picture keeps its scroll with new data, however far down", async ({ page }) => {
  await page.evaluate(
    (data) => {
      const host = document.getElementById("one")!;
      host.style.width = "600px";
      host.style.height = "420px";
      window.manyData = data;
      window.embeddedOne = window.embeddedCreate({ data });
      window.embeddedOne.mount("page", host);
    },
    generate({ sessions: 400, seed: 7 }),
  );
  const one = page.locator("#one"),
    position = one.locator("#replay").getByLabel("Position"),
    parts = one.locator("#replay .parts");
  await one.locator("#replayBtn").click();
  // Many sessions at once, in a low holder: somewhere, its picture scrolls
  // further than its parts are tall before they are painted.
  const max = Number(await position.getAttribute("max"));
  let at = "";
  for (let k = 1; k < 10 && !at; k++) {
    await position.fill(String(Math.round((max * k) / 1000) * 100));
    if (await parts.evaluate((box) => box.scrollHeight - box.clientHeight > 600)) at = await position.inputValue();
  }
  assert.ok(at, "Its picture never scrolls that far");
  const down = await parts.evaluate((box) => {
    box.scrollTo(0, box.scrollHeight);
    return box.scrollTop;
  });
  await parts.focus();
  // At every frame, what is in sight is where it was: the replay before the
  // new data, over the new one until that has drawn, then the new one.
  const frames = await page.evaluate(async () => {
    window.embeddedOne.replaceData(window.manyData!);
    const root = document.querySelector("#one cat-viewer")!.shadowRoot!,
      seen: (number | "covered")[] = [];
    for (let frame = 0; frame < 8; frame++) {
      await new Promise((done) => requestAnimationFrame(done));
      const covered = root.querySelector("cat-viewer[inert]");
      seen.push(covered ? "covered" : root.querySelector<HTMLElement>("#replay .parts")!.scrollTop);
    }
    return seen;
  });
  assert.equal(frames[0], "covered");
  assert.deepEqual(new Set(frames.filter((frame) => frame !== "covered")), new Set([down]));
  await expect(position).toHaveValue(at);
  await expect(parts).toBeFocused();
});

/** Moves the mouse onto a mark of the lanes of `#one` that has a tip, and
 * answers where, and the tip. */
async function restOnAMark(page: Page): Promise<{ x: number; y: number; told: string }> {
  const one = page.locator("#one"),
    tip = one.locator("#tip"),
    box = (await one.locator("#tl").boundingBox())!;
  for (let y = box.y + 40; y < box.y + box.height - 4; y += 8)
    for (let x = box.x + box.width * 0.3; x < box.x + box.width - 10; x += 24) {
      await page.mouse.move(x, y);
      if (await tip.isVisible()) return { x, y, told: await tip.innerText() };
    }
  throw new Error("No mark on the lanes has a tip");
}

test("new data keeps the tip of what the mouse rests on", async ({ page }) => {
  await page.evaluate(() => (window.embeddedOne = window.embeddedMount("one")));
  const tip = page.locator("#one #tip"),
    { told } = await restOnAMark(page);
  // At every frame, a tip is in sight: the one before, until the new data has drawn.
  const frames = await page.evaluate(async () => {
    window.embeddedOne.replaceData({ ...(window.fixtureData as object), built: "2026-12-07T12:00:00.000Z" });
    const root = document.querySelector("#one cat-viewer")!.shadowRoot!,
      seen: string[] = [];
    for (let frame = 0; frame < 8; frame++) {
      await new Promise((done) => requestAnimationFrame(done));
      const covered = root.querySelector("cat-viewer[inert]");
      seen.push(covered ? "covered" : root.querySelector<HTMLElement>("#tip")!.hidden ? "hidden" : "shown");
    }
    return seen;
  });
  assert.equal(frames[0], "covered");
  assert.ok(!frames.includes("hidden"), `A frame shows no tip: ${frames.join(", ")}`);
  assert.equal(frames.at(-1), "shown");
  assert.equal(await tip.innerText(), told);
});

test("new data shows no tip of the lanes the replay is over", async ({ page }) => {
  await page.evaluate(() => (window.embeddedOne = window.embeddedMount("one")));
  const one = page.locator("#one"),
    replay = one.locator("#replay"),
    tip = one.locator("#tip");
  await one.locator("#replayBtn").click();
  await expect(replay.locator(".parts")).toBeVisible();
  // A mark of the lanes under the replay, found while the replay lets the
  // mouse through; then the mouse rests on the replay over it.
  await replay.evaluate((element: HTMLElement) => (element.style.visibility = "hidden"));
  const { x, y } = await restOnAMark(page);
  await replay.evaluate((element: HTMLElement) => (element.style.visibility = ""));
  await page.mouse.move(0, 0);
  await page.mouse.move(x, y);
  await expect(tip).toBeHidden();
  await page.evaluate(async () => {
    window.embeddedOne.replaceData({ ...(window.fixtureData as object), built: "2026-12-07T12:00:00.000Z" });
    for (let frame = 0; frame < 6; frame++) await new Promise((done) => requestAnimationFrame(done));
  });
  await expect(replay.locator(".parts")).toBeVisible();
  await expect(tip).toBeHidden();
});

test("a live replay whose range ends before its data stops at its end", async ({ page }) => {
  await page.evaluate(() => {
    window.embeddedOne = window.embeddedCreate({ data: window.fixtureData, live: true });
    window.embeddedOne.mount("page", document.getElementById("one")!);
    const { to } = window.embeddedOne.getView();
    window.embeddedOne.replaceData({
      ...(window.fixtureData as object),
      built: new Date((to - 60) * 1000).toISOString(),
    });
  });
  const one = page.locator("#one"),
    length = one.locator("#replay .length");
  await one.locator("#replayBtn").click();
  await expect(length).toHaveText("Live");
  // Data built after the range ends comes, and the range stays: the person
  // moved it back from the present.
  await page.evaluate(() => {
    const { to } = window.embeddedOne.getView();
    window.embeddedOne.replaceData({
      ...(window.fixtureData as object),
      built: new Date((to + 60) * 1000).toISOString(),
    });
  });
  await expect(one.locator('#replay [data-a="play"]')).toHaveText("Play", { timeout: 10_000 });
  await expect(length).not.toHaveText("Live");
});

test("a live replay keeps up with the present, through new data", async ({ page }) => {
  await page.evaluate(() => {
    window.busy = [];
    window.embeddedOne = window.embeddedCreate({
      data: window.fixtureData,
      live: true,
      onBusy: (busy) => window.busy.push(busy),
    });
    window.embeddedOne.mount("page", document.getElementById("one")!);
    // Data built a minute before the range ends: the range follows the present.
    const built = new Date((window.embeddedOne.getView().to - 60) * 1000).toISOString();
    window.liveData = { ...(window.fixtureData as object), built };
    window.embeddedOne.replaceData(window.liveData);
  });
  const one = page.locator("#one"),
    length = one.locator("#replay .length");
  await one.locator("#replayBtn").click();
  // It opens at the end, playing, and waits there for what comes.
  await expect(one.locator('#replay [data-a="play"]')).toHaveText("Pause");
  await expect(length).toHaveText("Live");
  // New data comes, built after the range ends, and the range moves to the
  // present after it, as the live page does. The replay plays what came
  // since the data before was built, from behind its end, and is live at once.
  const position = one.locator("#replay").getByLabel("Position");
  await page.evaluate(() => {
    const { from, to } = window.embeddedOne.getView();
    window.liveData = { ...(window.fixtureData as object), built: new Date((to + 60) * 1000).toISOString() };
    window.embeddedOne.replaceData(window.liveData);
    window.embeddedOne.setView({ from: from + 120, to: to + 120, ref: null });
  });
  await expect(length).toHaveText("Live");
  const behind = await position.evaluate((range: HTMLInputElement) => Number(range.max) - Number(range.value));
  expect(behind).toBeGreaterThan(1000);
  await expect
    .poll(async () => Number(await position.getAttribute("max")) - Number(await position.inputValue()), {
      timeout: 10_000,
    })
    .toBeLessThan(100);
  await expect(length).toHaveText("Live");
  // It is no one thing open that new data would close.
  expect(await page.evaluate(() => window.busy)).toEqual([]);
  // A range moved back before its time leaves the present: the replay stops at its end.
  await page.evaluate(() => {
    const { from, to } = window.embeddedOne.getView();
    window.embeddedOne.setView({ from: from - 2 * 86_400, to: to - 2 * 86_400, ref: null });
  });
  await expect(length).not.toHaveText("Live");
  await expect(one.locator('#replay [data-a="play"]')).toHaveText("Play");
  // At its end, to the range's step.
  expect(await position.evaluate((range: HTMLInputElement) => Number(range.max) - Number(range.value))).toBeLessThan(
    100,
  );
});

test("a live replay's Film… ends at the present, and its page says so", async ({ page }) => {
  await page.evaluate(() => {
    (window as { showSaveFilePicker?: unknown }).showSaveFilePicker = undefined;
    window.embeddedOne = window.embeddedCreate({ data: window.fixtureData, live: true });
    window.embeddedOne.mount("page", document.getElementById("one")!);
    const { to } = window.embeddedOne.getView();
    window.embeddedOne.replaceData({
      ...(window.fixtureData as object),
      built: new Date((to - 60) * 1000).toISOString(),
    });
  });
  const one = page.locator("#one");
  await one.locator("#replayBtn").click();
  await expect(one.locator("#replay .length")).toHaveText("Live");
  await one.locator('#replay [data-a="film"]').click();
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    one.locator('.filmView [data-a="page"]').click(),
  ]);
  const file = path.join(tmp, "live-film.html");
  await download.saveAs(file);
  assert.equal(exported(file).init.film?.present, true);
});

test("a host is told while the person has something open that new data would close", async ({ page }) => {
  await page.evaluate(() => {
    window.busy = [];
    window.embeddedOne = window.embeddedCreate({ data: window.fixtureData, onBusy: (busy) => window.busy.push(busy) });
    window.embeddedOne.mount("page", document.getElementById("one")!);
  });
  const one = page.locator("#one"),
    told = () => page.evaluate(() => window.busy);
  await one.locator("#expBtn").click();
  await expect.poll(told).toEqual([true]);
  // The film opens as Export's box closes: one thing open after another.
  await one.locator("#expFilm").click();
  await expect(one.locator("#filmView dialog")).toBeVisible();
  await page.waitForTimeout(100);
  expect(await told()).toEqual([true]);
  await one.locator('#filmView [data-a="close"]').click();
  await expect.poll(told).toEqual([true, false]);
  // The replay stays open with new data: it is no such thing.
  await one.locator("#replayBtn").click();
  await page.evaluate(() => window.embeddedOne.replaceData(window.fixtureData));
  await expect(one.locator("#replay")).toBeVisible();
  await one.locator("#alignBtn").click();
  await expect.poll(told).toEqual([true, false, true]);
});

test("a host is told of what the data opens on, as the film it asks for", async ({ page }) => {
  await page.evaluate(() => {
    window.busy = [];
    window.embeddedOne = window.embeddedCreate({ data: window.fixtureData, onBusy: (busy) => window.busy.push(busy) });
    window.embeddedOne.mount("page", document.getElementById("one")!);
  });
  const one = page.locator("#one"),
    told = () => page.evaluate(() => window.busy);
  await page.waitForTimeout(100);
  expect(await told()).toEqual([]);
  await page.evaluate(() => {
    const d = window.fixtureData as { init?: object };
    window.embeddedOne.replaceData({ ...d, init: { ...d.init, film: { title: "The fix" } } });
  });
  await expect(one.locator("#filmView dialog")).toBeVisible();
  await expect.poll(told).toEqual([true]);
  await one.locator('#filmView [data-a="close"]').click();
  await expect.poll(told).toEqual([true, false]);
});
