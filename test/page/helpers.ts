// What the page tests share: the fixture's page written once per file and
// worker, and a page of its own for each test, in the fresh context
// @playwright/test gives each test, so that its storage and history start as
// a first visit's whatever the tests before it did. playwright.config.ts
// sets the context's viewport, locale and time zone.
import assert from "node:assert/strict";
import fs from "node:fs";
import { createServer } from "node:http";
import os from "node:os";
import path from "node:path";
import { test, type BrowserContext, type Page } from "@playwright/test";
import esbuild, { type BuildOptions, type Loader } from "esbuild";
import { writePage } from "../../lib/build.ts";
import { pageData, readData } from "../../lib/data.ts";
import type { PageData } from "../../lib/data.ts";
import { unpackData } from "../../lib/page-file.ts";

export const ROOT = path.resolve(import.meta.dirname, "..", "..");
const EXPECTED = path.join(ROOT, "test", "fixture", "expected", "page.json");
const UPDATE = process.env.UPDATE_EXPECTED === "1";
export const NOW = new Date("2026-11-05T12:00:00Z");

/** The fixture's data, as the page tests' page holds it: built at NOW. Its
 * type is the one a test reads it as. */
export function fixtureData<T = PageData>(): T {
  const data = JSON.parse(
    fs.readFileSync(path.join(ROOT, "test", "fixture", "expected", "forges", "data.json"), "utf8"),
  ) as { built: string };
  data.built = "2026-11-05T12:00:00+00:00";
  return data as T;
}

/** What `view` reads off the page. */
export interface View {
  sub: string;
  stats: string;
  panel: string;
  range: [string, string];
}

/** What an export holds: the page's data, and the view it opens on. */
export type Exported = PageData &
  Required<Pick<PageData, "init" | "agents" | "callAgents" | "agentPrompts" | "compactions" | "apiErrors">>;

/** A tooltip `tooltips` found: where the pointer was, and the text. */
export interface Tip {
  x: number;
  y: number;
  t: string;
}

export let tmp: string, context: BrowserContext, page: Page, errors: string[];
const shown: Record<string, unknown> = {};
/** Makes `p` the page the helpers and the tests act on. */
export const usePage = (p: Page) => {
  page = p;
};

/** Registers the hooks: a file's tests each get a fresh page of the fixture. */
export function setUp() {
  test.beforeAll(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "coding-agent-timeline-page-"));
    writePage(tmp, JSON.stringify(fixtureData()));
  });
  test.beforeEach(async ({ context: fresh }) => {
    context = fresh;
    page = await open(path.join(tmp, "timeline.html"));
  });
  // UPDATE_EXPECTED=1 rewrites the views this file recorded, and only those;
  // playwright.config.ts then runs one worker, so that no two files write
  // page.json at once.
  test.afterAll(() => {
    fs.rmSync(tmp, { recursive: true, force: true });
    if (UPDATE && Object.keys(shown).length) {
      const all = { ...(JSON.parse(fs.readFileSync(EXPECTED, "utf8")) as object), ...shown };
      fs.writeFileSync(EXPECTED, JSON.stringify(all, null, 1) + "\n");
      for (const name of Object.keys(shown)) delete shown[name];
    }
  });
}

/** A page opened at NOW, its errors kept. */
export async function open(file: string) {
  const p = await context.newPage();
  errors = [];
  p.on("pageerror", (e) => errors.push(String(e)));
  p.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  await p.clock.setFixedTime(NOW);
  await p.goto("file://" + file);
  await p.waitForFunction(() => document.querySelector("#stats")!.textContent.length > 0);
  return p;
}

/** Writes `data` as the page `name`.html, opens it at `address`, and makes
 * it the page the helpers and the tests act on. Answers the page's file. */
export async function openData(data: unknown, name: string, address = ""): Promise<string> {
  const file = writePage(tmp, JSON.stringify(data), path.join(tmp, `${name}.html`));
  usePage(await open(file + address));
  return file;
}

/** Shows the range from `from` to `to`, as typed in its two fields. */
export async function showRange(from: string, to: string) {
  await page.fill("#from", from);
  await page.fill("#to", to);
  await page.locator("#to").press("Enter");
}

/** What the page shows outside its canvases, once the counts and search it
 * puts off a moment are done. */
export const view = (p = page) =>
  p.evaluate(async (): Promise<View> => {
    await new Promise((done) => setTimeout(done, 400));
    await new Promise((done) => requestAnimationFrame(done));
    const text = (sel: string) => document.querySelector<HTMLElement>(sel)!.innerText;
    const value = (sel: string) => document.querySelector<HTMLInputElement>(sel)!.value;
    return {
      sub: text("#sub"),
      stats: text("#stats"),
      panel: text("#panel"),
      range: [value("#from"), value("#to")],
    };
  });

/** Records what the page shows under `name`, and checks it against page.json. */
export async function expectView(name: string, got?: unknown) {
  got ??= await view();
  shown[name] = got;
  if (!UPDATE)
    assert.deepEqual(
      got,
      (JSON.parse(fs.readFileSync(EXPECTED, "utf8")) as Record<string, unknown>)[name],
      `the page's ${name} view differs`,
    );
  assert.deepEqual(errors, []);
}

/** Where to look for tooltips on the timeline (see tooltips). */
export interface Look {
  width?: number | null;
  dx?: number;
  dy?: number;
  changes?: boolean;
}

/** The tooltips the timeline shows, by where the pointer was: the pointer
 * moved over it in small steps, in the page. `width` keeps to the timeline's
 * left part, `dx` and `dy` are the steps across and down, and `changes` keeps a tooltip only
 * where it changes. A tooltip's text is read only when it changes: reading
 * it lays the page out. */
export const tooltips = (look: Look = {}) => scan(look, null);

/** The first of the tooltips that `tooltips(look)` gives whose text `match`
 * matches, or null: the pointer stops there. */
export const tooltip = async (match: RegExp, look: Look = {}): Promise<Tip | null> =>
  (await scan(look, { source: match.source, flags: match.flags.replace(/[gy]/g, "") }))[0] ?? null;

/** A pattern of text that starts with `text`, or that holds it. */
export const starts = (text: string) => new RegExp("^" + escaped(text));
export const holds = (text: string) => new RegExp(escaped(text));
const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const scan = (
  { width = null, dx = 6, dy = 3, changes = false }: Look,
  match: { source: string; flags: string } | null,
) =>
  page.evaluate(
    ({ width, dx, dy, changes, match }) => {
      const tl = document.querySelector<HTMLCanvasElement>("#tl")!,
        tip = document.querySelector<HTMLElement>("#tip")!;
      const box = tl.getBoundingClientRect(),
        right = width ? Math.min(box.right, box.left + width) : box.right,
        wanted = match && new RegExp(match.source, match.flags),
        found: Tip[] = [];
      let html: string | null = null,
        text = "";
      scan: for (let y = box.top + 2; y < box.bottom; y += dy) {
        for (let x = box.left + 2; x < right; x += dx) {
          tl.dispatchEvent(new PointerEvent("pointermove", { clientX: x, clientY: y, bubbles: true }));
          if (tip.hidden) continue;
          if (tip.innerHTML !== html) {
            html = tip.innerHTML;
            text = tip.innerText;
          }
          if (!text || (changes && found.at(-1)?.t === text)) continue;
          if (!wanted) found.push({ x, y, t: text });
          else if (wanted.test(text)) {
            found.push({ x, y, t: text });
            break scan;
          }
        }
      }
      tl.dispatchEvent(new PointerEvent("pointerleave"));
      return found;
    },
    { width, dx, dy, changes, match },
  );

export const press = (name: string) => page.locator(`#presets button:text-is("${name}")`).click();

/** The data of an export the page saved. It keeps to the strict contract,
 * and reads back whole: the page writes no field the contract does not name. */
export function exported(file: string): Exported {
  const html = fs.readFileSync(file, "utf8"),
    start = html.indexOf('<script type="text/plain" id="data">') + 36;
  const data = JSON.parse(unpackData(html.slice(start, html.indexOf("</script>", start)))) as Exported;
  assert.deepEqual(Object.keys(readData(data)), ["data"]);
  assert.deepEqual(pageData.parse(data), data);
  return data;
}

/** A page's markup as the browser reads it, its data left out: an export's
 * is the page's as it was served. */
export const markup = (html: string) =>
  page.evaluate((html) => {
    const doc = new DOMParser().parseFromString(html, "text/html");
    doc.querySelector("#data")!.textContent = "";
    return doc.documentElement.outerHTML;
  }, html);

/** The data of the export the dialog saves, and where it saved it. */
export async function saveExport(name: string): Promise<[data: Exported, file: string, suggested: string]> {
  await page.evaluate(() => {
    (window as { showSaveFilePicker?: unknown }).showSaveFilePicker = undefined;
  });
  const [download] = await Promise.all([page.waitForEvent("download"), page.click("#expSave")]);
  const file = path.join(tmp, name);
  await download.saveAs(file);
  return [exported(file), file, download.suggestedFilename()];
}

/** How many pixels of the accent colour each point has around it, on the
 * timeline. */
export const accentNear = (pts: { x: number; y: number }[], r = 6) =>
  page.evaluate(
    ([pts, r]) => {
      const tl = document.querySelector<HTMLCanvasElement>("#tl")!,
        box = tl.getBoundingClientRect(),
        k = tl.width / box.width,
        ctx = tl.getContext("2d")!;
      const [ar, ag, ab] = getComputedStyle(document.documentElement)
        .getPropertyValue("--accent")
        .trim()
        .match(/\w\w/g)!
        .map((h) => parseInt(h, 16)) as [number, number, number];
      return pts.map(({ x, y }) => {
        const d = ctx.getImageData(
          Math.round((x - box.left - r) * k),
          Math.round((y - box.top - r) * k),
          Math.round(2 * r * k),
          Math.round(2 * r * k),
        ).data;
        let n = 0;
        for (let i = 0; i < d.length; i += 4)
          if (Math.abs(d[i] - ar) < 14 && Math.abs(d[i + 1] - ag) < 14 && Math.abs(d[i + 2] - ab) < 14) n++;
        return n;
      });
    },
    [pts, r] as const,
  );

/**
 * Whether, within two seconds, the page is `height` tall and the box `box`
 * has not scrolled for five frames running, with `row`, if given, in view:
 * a fit runs a frame after it sees a resize, and a busy machine takes more.
 */
export async function fitsHeld(box: string, height: number, row?: string): Promise<boolean> {
  await page.evaluate(() => {
    (window as { held?: number }).held = 0;
  });
  return page
    .waitForFunction(
      ([box, height, row]) => {
        const w = window as { held?: number },
          b = document.querySelector(box as string)!,
          fits =
            innerHeight === height &&
            b.scrollHeight === b.clientHeight &&
            (!row || document.querySelector(row as string)!.getBoundingClientRect().bottom <= innerHeight);
        w.held = fits ? (w.held ?? 0) + 1 : 0;
        return w.held >= 5;
      },
      [box, height, row ?? ""] as const,
      { polling: "raf", timeout: 2000 },
    )
    .then(
      () => true,
      () => false,
    );
}

/** `contents` bundled for the browser, as a host's build bundles it: the
 * package's own name resolves from ROOT. `options` adds to esbuild's. */
export async function bundle(
  contents: string,
  { loader = "ts", ...options }: Pick<BuildOptions, "jsx" | "define"> & { loader?: Loader } = {},
): Promise<string> {
  const built = await esbuild.build({
    absWorkingDir: ROOT,
    bundle: true,
    write: false,
    format: "esm",
    platform: "browser",
    target: "esnext",
    ...options,
    stdin: { resolveDir: ROOT, loader, contents },
  });
  return built.outputFiles[0].text;
}

/** A host serving `documents`, each its type and text by its path, under the
 * strict content security policy a host may set. Answers its address, and
 * how to stop it. */
export async function serveHost(
  documents: Record<string, [type: string, text: string]>,
): Promise<{ url: string; close: () => Promise<void> }> {
  const server = createServer((request, response) => {
    const resource = documents[request.url ?? "/"];
    if (!resource) {
      response.writeHead(404).end();
      return;
    }
    response.setHeader(
      "Content-Security-Policy",
      "default-src 'self'; script-src 'self'; style-src 'self'; img-src data:; connect-src 'self'",
    );
    response.setHeader("content-type", resource[0]);
    response.end(resource[1]);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert(address && typeof address !== "string");
  return {
    url: `http://127.0.0.1:${address.port}`,
    close: () => new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve()))),
  };
}
