// How long the page takes to do what a user does most, on a generated page:
// open, redraw as the pointer moves onto a call, a session's card or a
// marker, open a call clicked, settle after a zoom, go back to In view on
// Esc, and search. For one tree or several side by side, each the median of
// its runs, the trees' runs taking turns.
//   npm run bench:page -- [ref ...] [--runs 5] [--sessions 500] [--seed 1]
// With no ref, the working tree, which "." names too.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import { chromium, type Page } from "@playwright/test";
import { openPage } from "./browser.ts";
import { generate } from "./generate.ts";
import { Trees, WORKING, writePages } from "./trees.ts";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    runs: { type: "string", default: "5" },
    sessions: { type: "string", default: "500" },
    seed: { type: "string", default: "1" },
  },
});

/** What is timed, in milliseconds, by name. */
const TIMED = {
  open: "open, to the first draw",
  hoverCall: "hover onto a call",
  hoverCard: "hover onto a card",
  hoverMarker: "hover onto a marker",
  click: "click on a call",
  settle: "settle after a zoom",
  esc: "Esc back to In view",
  search: "search",
} as const;
type Timed = Record<keyof typeof TIMED, number>;

/** Times, in the page, what TIMED names but the opening. A redraw is too
 * quick for the page's clock: it is the mean of many. Each of the others is
 * the median of a few. */
const measure = (page: Page, kinds: string[]) =>
  page.evaluate(async (kinds): Promise<Omit<Timed, "open"> | string> => {
    const tl = document.querySelector<HTMLCanvasElement>("#tl")!,
      tip = document.querySelector<HTMLElement>("#tip")!,
      panel = document.querySelector<HTMLElement>("#panel")!,
      box = tl.getBoundingClientRect(),
      bottom = Math.min(box.bottom, innerHeight) - 4;
    const move = (x: number, y: number) =>
      tl.dispatchEvent(new PointerEvent("pointermove", { clientX: x, clientY: y, bubbles: true }));
    const press = (x: number, y: number) => {
      for (const type of ["pointerdown", "pointerup"])
        tl.dispatchEvent(new PointerEvent(type, { clientX: x, clientY: y, button: 0, bubbles: true, pointerId: 1 }));
    };
    const frame = () => new Promise((done) => requestAnimationFrame(done));
    const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[xs.length >> 1];

    /** How long an action keeps the page busy: `now`, the action, the renders
     * it queues and the layout they need; and `later`, the same for each
     * timer of 250 ms or less set until those are done, as the counts that
     * follow the view a moment after it rests, or the search that waits for
     * the typing to pause. Longer timers, as the zoom history's, are left
     * out. */
    const after = (act: () => void) =>
      new Promise<{ now: number; later: number }>((resolve) => {
        const set = window.setTimeout,
          clear = window.clearTimeout,
          live = new Set<number>();
        let now = 0,
          later = 0,
          done = false;
        const end = (late = false) => {
          if (done || (live.size && !late)) return;
          done = true;
          window.setTimeout = set;
          window.clearTimeout = clear;
          resolve({ now, later: late ? NaN : later });
        };
        // The renders a change queues run in microtasks: two on, and laid
        // out, they are done.
        const timed = (f: () => void, took: (ms: number) => void) => {
          const t = performance.now();
          f();
          queueMicrotask(() =>
            queueMicrotask(() => {
              document.body.getBoundingClientRect();
              took(performance.now() - t);
              end();
            }),
          );
        };
        window.setTimeout = ((fn: TimerHandler, delay = 0, ...args: unknown[]) => {
          if (typeof fn !== "function" || delay > 250) return set(fn, delay, ...args);
          const id = set(() => {
            live.delete(id);
            timed(
              () => (fn as (...a: unknown[]) => void)(...args),
              (ms) => (later += ms),
            );
          }, delay);
          live.add(id);
          return id;
        }) as typeof window.setTimeout;
        window.clearTimeout = ((id?: number) => {
          if (id != null) live.delete(id);
          clear(id);
        }) as typeof window.clearTimeout;
        set(() => end(true), 3000);
        timed(act, (ms) => (now = ms));
      });

    // Points on calls, sessions' cards and markers, each on a thing of its
    // own: a call by its tooltip's first line, which names its kind.
    const callTip = new RegExp(`^[^\\n]+ · (${kinds.map((k) => k.replace(/\W/g, "\\$&")).join("|")})( · subagent)?\\n`);
    const scan = (xs: [number, number, number], ys: [number, number, number], is: (t: string) => boolean) => {
      const found: [number, number][] = [],
        seen = new Set<string>();
      for (let y = ys[0]; y < ys[1] && found.length < 30; y += ys[2])
        for (let x = xs[0]; x < xs[1] && found.length < 30; x += xs[2]) {
          move(x, y);
          if (tip.hidden) continue;
          const t = tip.innerText;
          if (!seen.has(t) && is(t)) found.push([x, y]);
          seen.add(t);
        }
      return found;
    };
    const cards = scan([box.left + 20, box.left + 200, 30], [box.top + 30, bottom, 4], (t) =>
        t.includes("right-click for a colour"),
      ),
      markers = scan([box.left + 210, box.right - 10, 2], [box.top + 14, box.top + 15, 1], (t) =>
        /· marker \d+\n/.test(t),
      ),
      // Right of the cards, in small steps: in view from the start of the
      // week, the first lanes' calls lie close to its left edge.
      calls = scan([box.left + 212, box.right - 20, 3], [box.top + 30, bottom, 3], (t) => callTip.test(t));
    tl.dispatchEvent(new PointerEvent("pointerleave"));
    if (calls.length < 2) return `found ${calls.length} call to click on`;
    await new Promise((done) => setTimeout(done, 700));

    const hover = (points: [number, number][]) => {
      if (points.length < 2) return NaN;
      move(...points.at(-1)!);
      const n = 300,
        t = performance.now();
      for (let i = 0; i < n; i++) move(...points[i % points.length]);
      tip.getBoundingClientRect();
      return (performance.now() - t) / n;
    };
    const hoverCall = hover(calls),
      hoverCard = hover(cards),
      hoverMarker = hover(markers);
    tl.dispatchEvent(new PointerEvent("pointerleave"));

    const clicks: number[] = [],
      escs: number[] = [];
    for (let i = 0; i < 10; i++) {
      const click = await after(() => press(...calls[i % calls.length]));
      clicks.push(click.now + click.later);
      await frame();
      const esc = await after(() =>
        document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })),
      );
      escs.push(esc.now + esc.later);
      const title = panel.querySelector("h2")?.textContent;
      if (title !== "In view") return `Esc went back to ${title}, not In view`;
      await frame();
    }
    const settles: number[] = [];
    for (let i = 0; i < 10; i++)
      settles.push((await after(() => document.querySelector<HTMLElement>(i % 2 ? "#zout" : "#zin")!.click())).later);
    const q = document.querySelector<HTMLInputElement>("#q")!,
      type = (text: string) => () => {
        q.value = text;
        q.dispatchEvent(new InputEvent("input", { bubbles: true }));
      };
    const searches: number[] = [];
    for (let i = 1; i <= 5; i++) {
      searches.push((await after(type(`Prompt ${i}`))).later);
      await after(type(""));
    }
    return {
      hoverCall,
      hoverCard,
      hoverMarker,
      click: median(clicks),
      settle: median(settles),
      esc: median(escs),
      search: median(searches),
    };
  }, kinds);

const refs = positionals.length ? positionals : [WORKING];
const trees = new Trees(fs.mkdtempSync(path.join(os.tmpdir(), "coding-agent-timeline-bench-")));
process.on("SIGINT", () => {
  trees.remove();
  process.exit(130);
});
const started = Date.now();
try {
  const sides = refs.map((ref) => trees.checkout(ref));
  // The page opens on the week before now, its clock left be: the data ends now.
  const now = new Date(Math.floor(Date.now() / 60000) * 60000).toISOString(),
    data = generate({ sessions: +values.sessions, seed: +values.seed, end: now });
  const kinds = [...Object.values(data.plugins).flatMap((p) => p.kinds), ...data.kinds].map((k) => k.n);
  const files = await Promise.all(
    sides.map(async (t, k) => (await writePages(t, path.join(trees.tmp, `pages-${k}`), data)).generated),
  );
  const browser = await chromium.launch();
  const runs: Timed[][] = sides.map(() => []);
  try {
    for (let r = 0; r < +values.runs; r++)
      for (const [k, file] of files.entries()) {
        const t = Date.now(),
          opened = await openPage(browser, file, { clock: false }),
          open = Date.now() - t;
        try {
          const got = await measure(opened.page, kinds);
          const wrong = typeof got === "string" ? [got] : opened.errors;
          if (wrong.length) throw new Error(`${sides[k].name}: ${wrong.join("; ")}`);
          runs[k].push({ open, ...(got as Omit<Timed, "open">) });
        } finally {
          await opened.context.close();
        }
      }
  } finally {
    await browser.close();
  }
  // A time that could not be taken, as a marker on a page with none, is NaN.
  const median = (xs: number[]) => {
    const got = xs.filter((x) => !Number.isNaN(x)).sort((a, b) => a - b);
    return got.length ? got[got.length >> 1] : NaN;
  };
  const cell = (ms: number) => (Number.isNaN(ms) ? "–" : ms < 10 ? ms.toFixed(2) : ms.toFixed(0)).padStart(10);
  const letters = sides.map((_, k) => String.fromCharCode(97 + k));
  console.log(
    [
      ...sides.map((t, k) => `${letters[k]}: ${t.name}`),
      `${values.sessions} sessions (seed ${values.seed}), the median of ${values.runs} runs, in ms; ` +
        `${Math.round((Date.now() - started) / 1000)} s`,
      "",
      "".padEnd(24) + letters.map((l) => l.padStart(10)).join(""),
      ...(Object.keys(TIMED) as (keyof Timed)[]).map(
        (key) => TIMED[key].padEnd(24) + runs.map((rs) => cell(median(rs.map((r) => r[key])))).join(""),
      ),
    ].join("\n"),
  );
} finally {
  trees.remove();
}
