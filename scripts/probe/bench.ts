// How long the page takes to do what a user does most, on a generated page:
// open, redraw as the pointer moves onto a call, a session's lane header or
// a marker, open a call clicked, zoom, go back to In view on Esc, and search.
// For one tree or several side by side, each the median of its runs, the
// trees' runs taking turns. --help says how to run it.
import path from "node:path";
import { parseArgs } from "node:util";
import { chromium, type Page } from "@playwright/test";
import { openPage } from "./browser.ts";
import { generate } from "./generate.ts";
import { ProbeError, Trees, WORKING, main, writePages } from "./trees.ts";

const USAGE = `npm run bench:page -- [ref ...] [options]

  ref              a commit to time: by default the working tree, which "." names;
                   several are timed side by side
  --runs <n>       how many runs each figure is the median of: 5
  --sessions <n>   the generated page's size: 500
  --seed <n>       its seed: 1`;

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    runs: { type: "string", default: "5" },
    sessions: { type: "string", default: "500" },
    seed: { type: "string", default: "1" },
    help: { type: "boolean", short: "h", default: false },
  },
});

/** What is timed, in milliseconds, by name. */
const TIMED = {
  open: "open, to the first draw",
  hoverCall: "hover onto a call",
  hoverLaneHeader: "hover onto a lane header",
  hoverMarker: "hover onto a marker",
  click: "click on a call",
  zoom: "zoom, and the counts",
  esc: "Esc back to In view",
  search: "search, and what it finds",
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
    const median = (xs: number[]) => {
      const got = [...xs].sort((a, b) => a - b),
        m = got.length >> 1;
      return got.length % 2 ? got[m] : (got[m - 1] + got[m]) / 2;
    };

    /** How long an action keeps the page busy: the action, the renders it
     * queues and the layout they need; then the same for each frame it asks
     * for and each timer of 250 ms or less it sets, and those they set in
     * turn, until none is left: as the counts that follow the view a moment
     * after it rests, or the search that waits for the typing to pause. The
     * waits are not counted, and longer timers, as the zoom history's, are
     * left out. */
    const after = (act: () => void) =>
      new Promise<number>((resolve) => {
        const set = window.setTimeout,
          clear = window.clearTimeout,
          raf = window.requestAnimationFrame,
          caf = window.cancelAnimationFrame,
          timers = new Set<number>(),
          frames = new Set<number>();
        let busy = 0,
          done = false;
        const end = (late = false) => {
          if (done || ((timers.size || frames.size) && !late)) return;
          done = true;
          Object.assign(window, {
            setTimeout: set,
            clearTimeout: clear,
            requestAnimationFrame: raf,
            cancelAnimationFrame: caf,
          });
          resolve(late ? NaN : busy);
        };
        // The renders a change queues run in microtasks: two on, and laid
        // out, they are done.
        const timed = (f: () => void) => {
          const t = performance.now();
          f();
          queueMicrotask(() =>
            queueMicrotask(() => {
              document.body.getBoundingClientRect();
              busy += performance.now() - t;
              end();
            }),
          );
        };
        window.setTimeout = ((fn: TimerHandler, delay = 0, ...args: unknown[]) => {
          if (typeof fn !== "function" || delay > 250) return set(fn, delay, ...args);
          const id = set(() => {
            timers.delete(id);
            timed(() => (fn as (...a: unknown[]) => void)(...args));
          }, delay);
          timers.add(id);
          return id;
        }) as typeof window.setTimeout;
        window.clearTimeout = ((id?: number) => {
          if (id != null) timers.delete(id);
          clear(id);
        }) as typeof window.clearTimeout;
        window.requestAnimationFrame = (fn) => {
          const id = raf((at) => {
            frames.delete(id);
            timed(() => fn(at));
          });
          frames.add(id);
          return id;
        };
        window.cancelAnimationFrame = (id) => {
          frames.delete(id);
          caf(id);
        };
        set(() => end(true), 3000);
        timed(act);
      });

    // Points on calls, sessions' lane headers and markers, each on a thing of its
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
    const laneHeaders = scan([box.left + 20, box.left + 200, 30], [box.top + 30, bottom, 4], (t) =>
        t.includes("right-click for a colour"),
      ),
      markers = scan([box.left + 210, box.right - 10, 2], [box.top + 14, box.top + 15, 1], (t) =>
        /· marker \d+\n/.test(t),
      ),
      // Right of the lane headers, in small steps: in view from the start of the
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
      hoverLaneHeader = hover(laneHeaders),
      hoverMarker = hover(markers);
    tl.dispatchEvent(new PointerEvent("pointerleave"));

    const clicks: number[] = [],
      escs: number[] = [];
    for (let i = 0; i < 10; i++) {
      clicks.push(await after(() => press(...calls[i % calls.length])));
      await frame();
      escs.push(
        await after(() => document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))),
      );
      const title = panel.querySelector("h2")?.textContent;
      if (title !== "In view") return `Esc went back to ${title}, not In view`;
      await frame();
    }
    const zooms: number[] = [];
    for (let i = 0; i < 10; i++)
      zooms.push(await after(() => document.querySelector<HTMLElement>(i % 2 ? "#zout" : "#zin")!.click()));
    const q = document.querySelector<HTMLInputElement>("#q")!,
      type = (text: string) => () => {
        q.value = text;
        q.dispatchEvent(new InputEvent("input", { bubbles: true }));
      };
    const searches: number[] = [];
    for (let i = 1; i <= 5; i++) {
      searches.push(await after(type(`Prompt ${i}`)));
      await after(type(""));
    }
    return {
      hoverCall,
      hoverLaneHeader,
      hoverMarker,
      click: median(clicks),
      zoom: median(zooms),
      esc: median(escs),
      search: median(searches),
    };
  }, kinds);

await main(async () => {
  if (values.help) {
    console.log(USAGE);
    return 0;
  }
  const runCount = +values.runs;
  if (!(runCount >= 1)) throw new ProbeError(`--runs ${values.runs}: expected a count of runs`);
  const refs = positionals.length ? positionals : [WORKING];
  // The refs are checked before anything is checked out.
  for (const ref of refs) Trees.resolve(ref);
  const trees = new Trees("bench");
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
      // A first run that warms the browser up, then the trees take turns
      // going first.
      for (let r = 0; r <= runCount; r++) {
        const order = [...files.keys()];
        for (let k = 0; k < r % order.length; k++) order.push(order.shift()!);
        for (const k of order) {
          const opened = await openPage(browser, files[k], { clock: false });
          try {
            const got = await measure(opened.page, kinds);
            const wrong = typeof got === "string" ? [got] : opened.errors;
            if (wrong.length) throw new ProbeError(`${sides[k].name}: ${wrong.join("; ")}`);
            if (r) runs[k].push({ open: opened.drawn, ...(got as Omit<Timed, "open">) });
          } finally {
            await opened.context.close();
          }
        }
      }
    } finally {
      await browser.close();
    }
    // A time that could not be taken, as a marker on a page with none, is NaN.
    const spread = (xs: number[]) => {
      const got = xs.filter((x) => !Number.isNaN(x)).sort((a, b) => a - b);
      const m = got.length >> 1;
      return got.length
        ? { median: got.length % 2 ? got[m] : (got[m - 1] + got[m]) / 2, min: got[0], max: got.at(-1)! }
        : null;
    };
    const ms = (x: number) => (x < 10 ? x.toFixed(2) : x.toFixed(0));
    const cell = (s: ReturnType<typeof spread>) =>
      (s ? `${ms(s.median)} (${ms(s.min)}–${ms(s.max)})` : "–").padStart(22);
    const letters = sides.map((_, k) => String.fromCharCode(97 + k));
    console.log(
      [
        ...sides.map((t, k) => `${letters[k]}: ${t.name}`),
        `${values.sessions} sessions (seed ${values.seed}), in ms: the median of ${runCount} runs after one to warm up, ` +
          `and in brackets the least and the most; ${Math.round((Date.now() - started) / 1000)} s`,
        "",
        "".padEnd(26) + letters.map((l) => l.padStart(22)).join(""),
        ...(Object.keys(TIMED) as (keyof Timed)[]).map(
          (key) => TIMED[key].padEnd(26) + runs.map((rs) => cell(spread(rs.map((r) => r[key])))).join(""),
        ),
      ].join("\n"),
    );
  } finally {
    trees.remove();
  }
});
