// What the probes share in the browser: a page opened as the page tests open
// it, at the fixture's build time, and two screenshots compared pixel by
// pixel.
import { pathToFileURL } from "node:url";
import { chromium, type Browser, type BrowserContext, type Page } from "@playwright/test";
import { END } from "./generate.ts";

/** Chromium's flags for screenshots that are the same from run to run:
 * partial raster and GPU raster each change a corner's pixels at times. */
export const STEADY = ["--disable-partial-raster", "--disable-gpu-rasterization"];

/** Native date fields use macOS's system locale; pictures.yml pins it to en-GB. */
export const launchBrowser = (args: string[] = []) =>
  chromium.launch({
    args: [...args, "--lang=en-GB"],
    env: { ...process.env, LANG: "en_GB.UTF-8", LC_ALL: "en_GB.UTF-8" },
  });

/** The window a page opens in. */
export interface Viewport {
  dark?: boolean;
  width?: number;
  height?: number;
}

/** A page opened in a context of its own, the errors it threw or logged, and
 * when it first drew, in milliseconds from the start of its navigation. */
export interface Opened {
  page: Page;
  context: BrowserContext;
  errors: string[];
  drawn: number;
}

/** A page that did not open: why, and the errors it threw or logged. */
export class OpenFailed extends Error {
  readonly errors: string[];
  constructor(message: string, errors: string[]) {
    super(message);
    this.errors = errors;
  }
}

/** `file` opened, once the page has drawn, at the fixture's build time
 * unless `clock` is false. It says it runs on Linux, so that its keys read
 * the same on any machine. A page whose clock is fixed reads time to the
 * millisecond only, and a timer it sets after clearing one may wait for the
 * next event: what times the page leaves its clock be. A page that has not
 * drawn within `timeout` milliseconds throws OpenFailed, its context closed. */
export async function openPage(
  browser: Browser,
  file: string,
  {
    dark,
    width = 1400,
    height = 900,
    clock = true,
    timeout = 15000,
  }: Viewport & { clock?: boolean; timeout?: number } = {},
): Promise<Opened> {
  const context = await browser.newContext({
    viewport: { width, height },
    deviceScaleFactor: 1,
    locale: "en-GB",
    timezoneId: "Europe/Paris",
    colorScheme: dark ? "dark" : "light",
  });
  await context.addInitScript(() => {
    Object.defineProperty(Navigator.prototype, "platform", { get: () => "Linux x86_64" });
    // When the counts first say something: the page has drawn.
    const seen = new MutationObserver(() => {
      if (!document.querySelector("#stats")?.textContent) return;
      (window as { probeDrawn?: number }).probeDrawn = performance.now();
      seen.disconnect();
    });
    seen.observe(document, { subtree: true, childList: true, characterData: true });
  });
  const page = await context.newPage(),
    errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e).split("\n")[0]));
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text());
  });
  try {
    if (clock) await page.clock.setFixedTime(new Date(END));
    await page.goto(pathToFileURL(file).href, { timeout });
    await page.waitForFunction(() => (window as { probeDrawn?: number }).probeDrawn != null, null, { timeout });
    const drawn = await page.evaluate(() => (window as { probeDrawn?: number }).probeDrawn!);
    return { page, context, errors, drawn };
  } catch (e) {
    await context.close();
    const why =
      (e as Error).name === "TimeoutError" ? `within ${timeout / 1000} s` : (e as Error).message.split("\n")[0];
    throw new OpenFailed(`the page did not draw ${why}`, errors);
  }
}

/** Waits for what the page puts off a moment, the search, the counts and the
 * zoom history, which keeps a range half a second after the view rests, and
 * for two frames drawn. */
export const settle = (page: Page) =>
  page.evaluate(async () => {
    await new Promise((done) => setTimeout(done, 650));
    for (let i = 0; i < 2; i++) await new Promise((done) => requestAnimationFrame(done));
  });

/** How two PNGs differ: the pixels that differ and the box around them, and
 * an image of the box in each, side by side, with a third that shows the
 * pixels that differ in red. Two sizes give both images whole. */
export async function diffImages(page: Page, a: Buffer, b: Buffer, pad = 12) {
  const got = await page.evaluate(
    async ([a, b, pad]) => {
      const load = async (png: string) => {
        const img = new Image();
        img.src = "data:image/png;base64," + png;
        await img.decode();
        const c = new OffscreenCanvas(img.width, img.height),
          x = c.getContext("2d")!;
        x.drawImage(img, 0, 0);
        return x.getImageData(0, 0, img.width, img.height);
      };
      const p = await load(a),
        q = await load(b);
      const out = document.createElement("canvas"),
        draw = out.getContext("2d")!;
      const put = (d: ImageData, x: number, k: number) => {
        const c = new OffscreenCanvas(d.width, d.height);
        c.getContext("2d")!.putImageData(d, 0, 0);
        draw.drawImage(c, x, 0, d.width * k, d.height * k);
      };
      if (p.width !== q.width || p.height !== q.height) {
        out.width = p.width + q.width + 10;
        out.height = Math.max(p.height, q.height);
        put(p, 0, 1);
        put(q, p.width + 10, 1);
        return { pixels: -1, box: null, size: [p.width, p.height, q.width, q.height], url: out.toDataURL() };
      }
      const differs = (i: number) =>
        p.data[i] !== q.data[i] ||
        p.data[i + 1] !== q.data[i + 1] ||
        p.data[i + 2] !== q.data[i + 2] ||
        p.data[i + 3] !== q.data[i + 3];
      let pixels = 0,
        x0 = p.width,
        y0 = p.height,
        x1 = -1,
        y1 = -1;
      for (let i = 0; i < p.data.length; i += 4)
        if (differs(i)) {
          pixels++;
          const x = (i / 4) % p.width,
            y = Math.floor(i / 4 / p.width);
          x0 = Math.min(x0, x);
          y0 = Math.min(y0, y);
          x1 = Math.max(x1, x);
          y1 = Math.max(y1, y);
        }
      if (!pixels) return { pixels, box: null, size: null, url: null };
      const box: [number, number, number, number] = [x0, y0, x1 - x0 + 1, y1 - y0 + 1];
      x0 = Math.max(0, x0 - pad);
      y0 = Math.max(0, y0 - pad);
      x1 = Math.min(p.width - 1, x1 + pad);
      y1 = Math.min(p.height - 1, y1 + pad);
      // Small boxes scaled up, to see their pixels.
      const w = x1 - x0 + 1,
        h = y1 - y0 + 1,
        k = Math.max(1, Math.min(4, Math.floor(1600 / (3 * w)), Math.floor(800 / h)));
      const crop = (d: ImageData) => {
        const o = new ImageData(w, h);
        for (let y = 0; y < h; y++)
          o.data.set(d.data.subarray(((y0 + y) * d.width + x0) * 4, ((y0 + y) * d.width + x1 + 1) * 4), y * w * 4);
        return o;
      };
      const ca = crop(p),
        cb = crop(q),
        red = new ImageData(w, h);
      for (let i = 0; i < ca.data.length; i += 4) {
        const on = [0, 1, 2, 3].some((j) => ca.data[i + j] !== cb.data[i + j]);
        for (let j = 0; j < 3; j++) red.data[i + j] = on ? [255, 0, 0][j] : ca.data[i + j] * 0.3 + 178;
        red.data[i + 3] = 255;
      }
      out.width = 3 * w * k + 20;
      out.height = h * k;
      draw.imageSmoothingEnabled = false;
      put(ca, 0, k);
      put(cb, w * k + 10, k);
      put(red, 2 * (w * k + 10), k);
      return { pixels, box, size: null, url: out.toDataURL() };
    },
    [a.toString("base64"), b.toString("base64"), pad] as const,
  );
  return {
    /** How many pixels differ, or -1 for two sizes. */
    pixels: got.pixels,
    /** Where they are: x, y, width and height. */
    box: got.box,
    /** The two sizes, where they differ. */
    size: got.size,
    image: got.url ? Buffer.from(got.url.slice(got.url.indexOf(",") + 1), "base64") : null,
  };
}
