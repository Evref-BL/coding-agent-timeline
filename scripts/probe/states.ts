// The states `compare` brings each page to, by name: what a click, a key or
// a search shows, from the page as it opens. Add one where a change shows
// something none of these does; `--only` runs those whose name matches.
import type { Page } from "@playwright/test";
import type { Pages } from "./trees.ts";
import type { Viewport } from "./browser.ts";

export interface State extends Viewport {
  /** Its name, in the report and the files: words joined by -. */
  name: string;
  /** The page it opens. */
  page: keyof Pages;
  /** What brings the page to it, once open. */
  go?: (p: Page) => Promise<unknown>;
  /** What may differ whatever the change, as the size of an export that
   * holds the page's own script: its text reads ▒ on both sides. */
  mask?: string[];
  /** Whether it shows what the pointer is on, as a tooltip: the pointer then
   * stays where `go` left it. */
  pointer?: boolean;
}

/** Presses a range of the header: All, Week, Day or Hour. */
export const range = (p: Page, name: string) => p.locator(`#presets button:text-is("${name}")`).click();

/** Searches for `q`, and waits for what it found. */
export async function search(p: Page, q: string) {
  await p.fill("#q", q);
  await p.waitForFunction(() => document.querySelector("#panel [data-go]"));
}

/** Searches for `q` and opens the first of what it found of kind `go`, as
 * the panel names it (p a prompt, s a session, x a call, c a commit, r a
 * pull request, l a release, m0 an item of the first resource), that holds
 * `text`. */
export async function find(p: Page, q: string, go: string, text?: string) {
  await search(p, q);
  await p
    .locator(`#panel [data-go="${go}"]`, text ? { hasText: text } : {})
    .first()
    .click();
}

/** Opens a lane's colours, by a right-click on the lane header of the
 * session titled `title`, found by its tooltip. */
async function colours(p: Page, title: string) {
  const at = await p.evaluate((title) => {
    const tl = document.querySelector<HTMLCanvasElement>("#tl")!,
      tip = document.querySelector<HTMLElement>("#tip")!,
      box = tl.getBoundingClientRect();
    for (let y = box.top + 2; y < Math.min(box.bottom, innerHeight); y += 3)
      for (let x = box.left + 20; x < box.left + 200; x += 30) {
        tl.dispatchEvent(new PointerEvent("pointermove", { clientX: x, clientY: y, bubbles: true }));
        if (!tip.hidden && tip.innerText.startsWith(title + "\n")) return { x, y };
      }
    return null;
  }, title);
  if (!at) throw new Error(`no session's lane header is titled ${title}`);
  await p.mouse.click(at.x, at.y, { button: "right" });
}

/** Moves the pointer onto the timeline where its tooltip holds `text`,
 * found by moving over it in small steps. */
async function hover(p: Page, text: string) {
  const at = await p.evaluate((text) => {
    const tl = document.querySelector<HTMLCanvasElement>("#tl")!,
      tip = document.querySelector<HTMLElement>("#tip")!,
      box = tl.getBoundingClientRect();
    for (let y = box.top + 30; y < Math.min(box.bottom, innerHeight); y += 3)
      for (let x = box.left + 212; x < box.right - 20; x += 3) {
        tl.dispatchEvent(new PointerEvent("pointermove", { clientX: x, clientY: y, bubbles: true }));
        if (!tip.hidden && tip.innerText.includes(text)) return { x, y };
      }
    return null;
  }, text);
  if (!at) throw new Error(`no tooltip on the timeline holds ${text}`);
  await p.mouse.move(at.x, at.y);
  await p.waitForFunction(() => !document.querySelector<HTMLElement>("#tip")!.hidden);
}

/** Hides marks of the legend, by their names. */
async function hideMarks(p: Page, names: string[]) {
  for (const name of names) await p.locator("#legend [data-mark]", { hasText: new RegExp(`^${name}$`) }).click();
}

const turn = (p: Page) => find(p, "price", "p", "Add the price list");

/** Markers as the page keeps them, on the fixture: one on a turn, one on a
 * call by its time and tool, a time marker, and one whose session is not in
 * the data, most with a comment. */
const MARKERS = [
  {
    t: 1793610900,
    n: "Catalogue",
    c: "The catalogue's prices come from the supplier.\nCheck them before the release.",
    at: { s: "aaaa1111-0000-4000-8000-000000000001", p: "aaaa1111-u031" },
  },
  { t: 1793613600, n: "Coffee break" },
  {
    t: 1793714405,
    n: "Image made",
    c: "The image the parser loads in.",
    at: { s: "cccc3333-0000-4000-8000-000000000003", c: "@2026-11-03T14:00:05Z/image_create" },
  },
  {
    t: 1793718000,
    n: "Gone",
    c: "A session another build left out.",
    at: { s: "99999999-0000-4000-8000-000000000009", p: "99999999-u001" },
  },
];

/** The page opened again holding `MARKERS`. */
async function withMarkers(p: Page) {
  await p.evaluate((list) => localStorage.setItem("usage-timeline.markers", JSON.stringify(list)), MARKERS);
  await p.reload();
  await p.waitForFunction(() => document.querySelector("#stats")?.textContent);
}

export const STATES: State[] = [
  // The fixture's page: each view and surface.
  { name: "open", page: "fixture" },
  { name: "all", page: "fixture", go: (p) => range(p, "All") },
  { name: "day", page: "fixture", go: (p) => range(p, "Day") },
  { name: "search", page: "fixture", go: (p) => search(p, "price") },
  { name: "turn", page: "fixture", go: turn },
  { name: "pick-session", page: "fixture", go: (p) => find(p, "aaaa1111", "s") },
  { name: "pick-call", page: "fixture", go: (p) => find(p, "image_start", "x") },
  {
    name: "pick-subagent-prompt",
    page: "fixture",
    go: async (p) => {
      await find(p, "review the prices", "p");
      await p.locator("#panel [data-pk^='aprompt:']").first().click();
    },
  },
  { name: "pick-commit", page: "fixture", go: (p) => find(p, "Fix the totals", "c") },
  { name: "pick-pr", page: "fixture", go: (p) => find(p, "price list", "r") },
  { name: "pick-release", page: "fixture", go: (p) => find(p, "v1.0", "l") },
  { name: "pick-item", page: "fixture", go: (p) => find(p, "lab-dev", "m0") },
  {
    name: "failures",
    page: "fixture",
    go: async (p) => {
      await range(p, "All");
      await p.locator("#panel [data-fs]").first().click();
    },
  },
  {
    name: "legend-hidden",
    page: "fixture",
    go: async (p) => {
      await range(p, "All");
      await hideMarks(p, ["Shell", "Prompt", "Open"]);
    },
  },
  {
    name: "lane-hidden",
    page: "fixture",
    go: async (p) => {
      await range(p, "All");
      await p.locator("[data-sec=mixer] [data-mh]").first().click();
    },
  },
  {
    name: "align",
    page: "fixture",
    go: async (p) => {
      await range(p, "All");
      await p.click("#alignBtn");
    },
  },
  {
    name: "align-turns",
    page: "fixture",
    go: async (p) => {
      await range(p, "All");
      await p.click("#alignBtn");
      await p.selectOption("#alignBy", "turns");
    },
  },
  {
    name: "colours",
    page: "fixture",
    go: async (p) => {
      await range(p, "All");
      await colours(p, "Price list");
    },
  },
  {
    name: "export",
    page: "fixture",
    mask: ["#expSize"],
    go: async (p) => {
      await p.click("#expBtn");
      await p.waitForFunction(() => document.querySelector("#expSize")?.textContent !== "…");
    },
  },
  { name: "keys", page: "fixture", go: (p) => p.click("#keysBtn") },
  {
    name: "tooltip",
    page: "fixture",
    pointer: true,
    go: async (p) => {
      await turn(p);
      await p.locator('#panel button:text-is("Zoom to turn")').click();
      await hover(p, "Bash · Shell");
    },
  },
  { name: "locations", page: "fixture", go: (p) => p.click("#locBtn") },
  {
    name: "markers",
    page: "fixture",
    go: async (p) => {
      await withMarkers(p);
      await p.click("#locBtn");
    },
  },
  {
    name: "marker-turn",
    page: "fixture",
    go: async (p) => {
      await turn(p);
      await p.click("#mark");
      await p.fill("#panel [data-sec=t-markers] textarea", "Where the prices first came in.");
    },
  },
  {
    name: "markers-in-view",
    page: "fixture",
    go: async (p) => {
      await withMarkers(p);
      await range(p, "All");
    },
  },
  { name: "order", page: "fixture", go: (p) => p.click("#ordBtn") },
  {
    name: "hidden",
    page: "fixture",
    go: async (p) => {
      await range(p, "All");
      await p.locator("[data-sec=mixer] [data-mh]").first().click();
      await p.click("#hidBtn");
    },
  },
  { name: "scope", page: "fixture", go: (p) => p.click("#scopeBtn") },
  { name: "dark", page: "fixture", dark: true, go: (p) => range(p, "All") },
  { name: "dark-turn", page: "fixture", dark: true, go: turn },
  { name: "narrow", page: "fixture", width: 760, go: (p) => range(p, "All") },
  { name: "narrow-turn", page: "fixture", width: 760, go: turn },
  // A generated page: the sessions of a week, and many of each thing.
  { name: "generated", page: "generated" },
  { name: "generated-all", page: "generated", go: (p) => range(p, "All") },
  { name: "generated-search", page: "generated", go: (p) => search(p, "Prompt 1") },
  { name: "generated-turn", page: "generated", go: (p) => find(p, "Prompt 7.", "p") },
  { name: "generated-dark", page: "generated", dark: true },
  // A session's report.
  { name: "report", page: "report" },
  { name: "report-call", page: "report", go: (p) => find(p, "method_compile", "x") },
];
