// Draws docs/page-parts.png: the page with each of its parts named, as the
// glossary of docs/reading-the-page.md names them. The page is a generated
// one, made up, at a fixed seed, window, clock, locale and time zone, so that
// a rerun draws the same image. Where each part is, the page itself says:
// its elements' boxes, and, for what its canvas draws, its own layout, which
// a module bundled after the page's, into a template of this script's own,
// reads. The template the package ships holds no such module.
//   npm run docs:parts
import type { Page } from "@playwright/test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { probeTemplate } from "./build-page.ts";
import { STEADY, launchBrowser, openPage, settle } from "./probe/browser.ts";
import { generate, writeGenerated } from "./probe/generate.ts";

const ROOT = path.resolve(import.meta.dirname, "..");
const OUT = path.join(ROOT, "docs", "page-parts.png");
const SEED = 6;
const SESSIONS = 12;
const WIDTH = 1280,
  HEIGHT = 800;
// Room around the page for the names, left and right.
const LEFT = 150,
  RIGHT = 110,
  PAD = 14;

/** The module that reads the layout: each lane's kind and place, in the
 * timeline canvas's pixels, where a session's button that opens its
 * subagents' rows is, and where its prompts are drawn. */
const PROBE = `
import { AXIS, GUTTER, PROW, lanes } from "./layout.ts";
import { subsBox, xOf } from "./draw.ts";
import { P, sessPrompts } from "./data.ts";
import { wrap } from "./dom.ts";
globalThis.pageLayout = () => {
  const top = wrap.scrollTop;
  return {
    axis: AXIS,
    gutter: GUTTER,
    prow: PROW,
    lanes: lanes.map((L) => ({
      type: L.type,
      y: L.y - top + AXIS,
      h: L.h,
      key: L.key ?? null,
      s: L.s ?? null,
      subs: L.type === "session" && L.agents.length ? subsBox(L, L.y - top + AXIS) : null,
      prompts: L.type === "session" ? sessPrompts[L.s].filter((k) => P[k].k <= 2).map((k) => xOf(P[k].t)) : null,
    })),
  };
};
`;

/** What the probe answers. */
interface Layout {
  axis: number;
  gutter: number;
  prow: number;
  lanes: {
    type: string;
    y: number;
    h: number;
    key: string | null;
    s: number | null;
    subs: { x: number; y: number; w: number; h: number } | null;
    prompts: number[] | null;
  }[];
}
/** The page, with the probe in it. */
type Probed = { pageLayout: () => Layout };

interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}
/** A part to name: its outline on the page, the side its name goes, and the
 * height on the outline its leader line points at. */
interface Part {
  name: string;
  box: Box;
  side: "left" | "right";
  at: number;
}

const data = generate({ sessions: SESSIONS, seed: SEED, days: 1 });
// The session shown with its subagents' rows: the first with two of them.
const agentsOf = new Map<number, number>();
for (const [s] of data.agents!) agentsOf.set(s, (agentsOf.get(s) ?? 0) + 1);
const shown = data.sessions.findIndex((_, i) => agentsOf.get(i) === 2);
if (shown < 0) throw new Error("no generated session has two subagents: pick another seed");
const session = data.sessions[shown];
// Its time, and some around it, at least two hours: the markers are two
// hours apart, so that one at least is in view.
const pad = Math.max(0.15 * (session.b - session.a), (7200 - (session.b - session.a)) / 2);
const from = (data.t0 + session.a - pad) * 1000,
  to = (data.t0 + session.b + pad) * 1000;

/** Brings the page to the state the image shows: the window, the session's
 * subagents' rows open, the pointer off the page. */
async function bring(page: Page) {
  const local = (ms: number) =>
    page.evaluate((ms) => {
      const d = new Date(ms),
        p = (n: number) => String(n).padStart(2, "0");
      return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
    }, ms);
  await page.fill("#from", await local(from));
  await page.fill("#to", await local(to));
  await page.locator("#to").press("Enter");
  await settle(page);
  const subs = await page.evaluate((s) => {
    const L = (window as unknown as Probed).pageLayout().lanes.find((l) => l.type === "session" && l.s === s),
      tl = document.querySelector("#tl")!.getBoundingClientRect();
    return L?.subs ? { x: tl.left + L.subs.x + L.subs.w / 2, y: tl.top + L.subs.y + L.subs.h / 2 } : null;
  }, shown);
  if (!subs) throw new Error("the session shown has no button for its subagents' rows");
  await page.mouse.click(subs.x, subs.y);
  await page.mouse.move(0, 0);
  await page.locator("#tip").waitFor({ state: "hidden" });
  await settle(page);
}

/** Each part's outline, from the page's elements and its layout. A part
 * inside another named one is outlined a little further in, across the
 * timeline, or out, in the panel, whose parts' text meets their edges;
 * across the timeline, the outlines keep to the lanes' edges, where no text
 * is drawn. */
const partsOf = (page: Page) =>
  page.evaluate((s): Part[] => {
    const box = (el: Element, d = 0): Box => {
      const r = el.getBoundingClientRect();
      return { x: r.left - d, y: r.top - d, w: r.width + 2 * d, h: r.height + 2 * d };
    };
    const $ = (sel: string) => {
      const el = document.querySelector(sel);
      if (!el) throw new Error(`the page has no ${sel}`);
      return el;
    };
    const { axis, gutter, prow, lanes } = (window as unknown as Probed).pageLayout(),
      tl = box($("#tl"));
    // The lanes from..to, across the timeline `d` pixels in from its sides,
    // or across its first `w` pixels, as far as the timeline shows them.
    const across = (from: number, to: number, d: number, w = tl.w): Box => {
      const y = tl.y + lanes[from].y;
      return { x: tl.x + d, y, w: w - 2 * d, h: Math.min(tl.y + lanes[to].y + lanes[to].h, tl.y + tl.h) - y };
    };
    // A box `dx` and `dy` pixels in from its sides: a lane header's, off the
    // edges it shares with the lanes beside it.
    const inset = (b: Box, dx: number, dy: number): Box => ({
      x: b.x + dx,
      y: b.y + dy,
      w: b.w - 2 * dx,
      h: b.h - 2 * dy,
    });
    const mid = (b: Box) => b.y + b.h / 2,
      laneMid = (i: number) => tl.y + lanes[i].y + lanes[i].h / 2;
    // The sessions' group, and another's header where there is one.
    const groups = lanes.flatMap((l, i) => (l.type === "group" ? [i] : [])),
      sessions = groups.find((i) => lanes[i].key === "sessions")!,
      end = groups.at(-1) === sessions ? lanes.length - 1 : groups[groups.indexOf(sessions) + 1] - 1,
      header = groups.find((i) => i !== sessions) ?? sessions;
    // The session shown, its subagents' rows under it.
    const lane = lanes.findIndex((l) => l.type === "session" && l.s === s);
    let last = lane;
    while (lanes[last + 1]?.type === "agent") last++;
    // Another session, for its lane header: the next, else the one before;
    // and the group's name points at a third, where there is one.
    const others = lanes.flatMap((l, i) => (l.type === "session" && (i < lane || i > last) ? [i] : [])),
      other = others.find((i) => i > last) ?? others.at(-1)!,
      third = others.find((i) => i !== other);
    const panel = box($("#panelBox"), -1),
      section = box($("#panel [data-sec=work]"), 5),
      facts = [...document.querySelectorAll("#panel [data-sec=work] .facts > div")],
      fact = box(facts[1] ?? facts[0], 2);
    const group = across(sessions, end, 3),
      timeline = box($(".tl-box"), -1);
    // An element: the first prompt the group's third session shows clear of
    // its lane header, its triangle's box a little wider.
    const holder = third ?? other,
      px = lanes[holder].prompts!.find((x) => x > gutter + 12 && x < tl.w - 12);
    if (px == null) throw new Error("no prompt shown on the session for the element: pick another seed");
    const hw = Math.min(7, prow * 0.42),
      element = { x: tl.x + px - hw - 3, y: tl.y + lanes[holder].y - 2, w: 2 * hw + 6, h: prow + 3 };
    return [
      { name: "header", box: box($("header.top"), -1), side: "left", at: 0 },
      { name: "counts", box: box($("#stats"), -1), side: "left", at: 0 },
      { name: "legend", box: box($("#legend"), -1), side: "left", at: 0 },
      { name: "range strip", box: box($("#ov"), -1), side: "left", at: 0 },
      { name: "timeline", box: timeline, side: "left", at: timeline.y + timeline.h - 16 },
      { name: "time axis", box: { x: tl.x + 3, y: tl.y + 1, w: tl.w - 6, h: axis - 2 }, side: "left", at: 0 },
      { name: "group header", box: across(header, header, 3), side: "left", at: 0 },
      { name: "group", box: group, side: "left", at: third != null ? laneMid(third) : mid(group) },
      { name: "lane", box: across(lane, last, 5), side: "left", at: laneMid(lane) },
      { name: "row", box: across(lane + 1, lane + 1, 7), side: "left", at: 0 },
      { name: "lane header", box: inset(across(other, other, 5, gutter), 0, 3), side: "left", at: 0 },
      { name: "element", box: element, side: "left", at: 0 },
      { name: "panel", box: panel, side: "right", at: panel.y + panel.h - 40 },
      { name: "section", box: section, side: "right", at: section.y + 12 },
      { name: "fact", box: fact, side: "right", at: 0 },
    ].map((p) => ({ ...p, side: p.side as Part["side"], at: p.at || mid(p.box) }));
  }, shown);

// Each part's colour, readable on white, apart from those it sits in or
// beside.
const COLOURS: Record<string, string> = {
  header: "#c92a2a",
  counts: "#e67700",
  legend: "#1971c2",
  "range strip": "#2b8a3e",
  timeline: "#d9480f",
  "time axis": "#6741d9",
  "group header": "#0b7285",
  group: "#c2255c",
  lane: "#5c940d",
  row: "#1864ab",
  "lane header": "#862e9c",
  element: "#9c36b5",
  panel: "#2b8a3e",
  section: "#c92a2a",
  fact: "#1971c2",
};

/** The page's screenshot with each part outlined, its name beside the page
 * and a line from the name to the part. */
function annotated(png: Buffer, parts: Part[]): string {
  const W = LEFT + WIDTH + RIGHT,
    H = PAD + HEIGHT + PAD,
    GAP = 32;
  const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;");
  const lines: string[] = [],
    names: string[] = [];
  // Names spread down each side in the order of what they point at, so that
  // no two overlap and no two lines cross.
  for (const side of ["left", "right"] as const) {
    const list = parts
      .map((p) => ({ p, colour: COLOURS[p.name] ?? "#212529" }))
      .filter(({ p }) => p.side === side)
      .sort((a, b) => a.p.at - b.p.at);
    const ys = list.map(({ p }) => PAD + p.at);
    for (let i = 1; i < ys.length; i++) ys[i] = Math.max(ys[i], ys[i - 1] + GAP);
    for (let i = ys.length - 1; i >= 0; i--) ys[i] = Math.min(ys[i], (ys[i + 1] ?? H - PAD + GAP) - GAP);
    list.forEach(({ p, colour }, i) => {
      const b = { x: LEFT + p.box.x, y: PAD + p.box.y, w: p.box.w, h: p.box.h };
      const ax = side === "left" ? b.x : b.x + b.w,
        ay = Math.min(b.y + b.h - 3, Math.max(b.y + 3, PAD + p.at)),
        y = ys[i],
        ex = side === "left" ? LEFT - 10 : LEFT + WIDTH + 10;
      lines.push(
        `<rect x="${b.x}" y="${b.y}" width="${b.w}" height="${b.h}" rx="4" fill="none" stroke="${colour}" stroke-width="2"/>`,
        `<path d="M${ex} ${y} L${ax} ${ay}" stroke="${colour}" stroke-width="1.5" fill="none"/>`,
        `<circle cx="${ax}" cy="${ay}" r="3" fill="${colour}"/>`,
      );
      const place = side === "left" ? `right: ${W - ex}px` : `left: ${ex}px`;
      names.push(`<div class="name" style="${place}; top: ${y}px; color: ${colour}">${esc(p.name)}</div>`);
    });
  }
  return `<!doctype html><html><head><style>
html, body { margin: 0; background: #fff; }
.name {
  position: absolute;
  transform: translateY(-50%);
  padding: 3px 10px;
  border: 1.5px solid currentColor;
  border-radius: 13px;
  background: #fff;
  font: 600 15px system-ui, -apple-system, "Segoe UI", sans-serif;
  white-space: nowrap;
}
</style></head><body>
<div style="position: relative; width: ${W}px; height: ${H}px">
<img src="data:image/png;base64,${png.toString("base64")}" style="position: absolute; left: ${LEFT}px; top: ${PAD}px; width: ${WIDTH}px; height: ${HEIGHT}px; box-shadow: 0 0 0 1px #d0d4da">
<svg width="${W}" height="${H}" style="position: absolute; left: 0; top: 0">${lines.join("")}</svg>
${names.join("\n")}
</div></body></html>`;
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "coding-agent-timeline-parts-"));
const browser = await launchBrowser(STEADY);
try {
  const file = await writeGenerated(path.join(tmp, "parts.html"), data, await probeTemplate(PROBE));
  const { page, context, errors } = await openPage(browser, file, { width: WIDTH, height: HEIGHT });
  await bring(page);
  const shot = await page.screenshot();
  const parts = await partsOf(page);
  if (errors.length) throw new Error(`the page logged: ${errors.join("; ")}`);
  await context.close();
  const out = await browser.newPage({
    viewport: { width: LEFT + WIDTH + RIGHT, height: PAD + HEIGHT + PAD },
    deviceScaleFactor: 1,
  });
  await out.setContent(annotated(shot, parts));
  fs.writeFileSync(OUT, await out.screenshot());
  console.log(`${path.relative(ROOT, OUT)}: ${(fs.statSync(OUT).size / 1024).toFixed(0)} KB`);
} finally {
  await browser.close();
  fs.rmSync(tmp, { recursive: true, force: true });
}
