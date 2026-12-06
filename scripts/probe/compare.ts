// What a change does to what the page shows: the page of two trees, each
// with its own template, brought to the same named states (states.ts), and
// for each the visible text and the pixels compared. Writes a short report,
// and for each state that differs the two screenshots, their difference and
// the text's.
//   npm run compare:page -- [base] [head] [--only regex] [--out dir] [--sessions 500] [--seed 1] [--keep] [--list]
// base is by default the merge base with the branch the current one was made
// from, and head the working tree, which "." names too.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import { chromium, type Browser } from "@playwright/test";
import { STEADY, diffImages, openPage, settle } from "./browser.ts";
import { generate } from "./generate.ts";
import { STATES, type State } from "./states.ts";
import { ROOT, Trees, WORKING, defaultBase, writePages, type Pages } from "./trees.ts";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    only: { type: "string" },
    out: { type: "string" },
    sessions: { type: "string", default: "500" },
    seed: { type: "string", default: "1" },
    keep: { type: "boolean", default: false },
    list: { type: "boolean", default: false },
  },
});
if (values.list) {
  for (const s of STATES) console.log(`${s.name.padEnd(24)} ${s.page}`);
  process.exit(0);
}
const only = values.only ? new RegExp(values.only) : null,
  states = STATES.filter((s) => !only || only.test(s.name));
if (!states.length) throw new Error(`no state's name matches ${values.only}`);
const OUT = path.resolve(values.out ?? path.join(ROOT, "probe-results", "compare"));
// The folder that is the default is the probe's own, emptied each run.
if (!values.out) fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });

/** What a state shows: its text, with the range, the search and the focus,
 * and its screenshot; or why it could not be brought to it. */
interface Shown {
  text?: string;
  png?: Buffer;
  failed?: string;
  errors: string[];
}

/** The text the page shows, and what a field holds and where the focus is,
 * which the text does not say. */
const textOf = (opened: Awaited<ReturnType<typeof openPage>>) =>
  opened.page.evaluate(() => {
    const text = document.body.innerText;
    const value = (sel: string) => document.querySelector<HTMLInputElement>(sel)?.value ?? "",
      a = document.activeElement;
    const focus =
      !a || a === document.body
        ? "the page"
        : a.id
          ? "#" + a.id
          : `${a.tagName.toLowerCase()} “${(a.textContent ?? "").trim().slice(0, 40)}”`;
    return `${text}\n\nrange: ${value("#from")} – ${value("#to")}\nsearch: ${value("#q")}\nfocus: ${focus}\n`;
  });

/** Brings a page of `pages` to `state`, and reads what it shows. */
async function show(browser: Browser, pages: Pages, state: State): Promise<Shown> {
  const opened = await openPage(browser, pages[state.page], state);
  opened.context.setDefaultTimeout(5000);
  try {
    await state.go?.(opened.page);
    await opened.page.mouse.move(0, 0);
    await settle(opened.page);
    // What is masked reads the same on both sides, and takes the same room.
    await opened.page.evaluate((mask) => {
      for (const sel of mask) for (const el of document.querySelectorAll(sel)) el.textContent = "▒";
    }, state.mask ?? []);
    const text = await textOf(opened);
    const png = await opened.page.screenshot({ animations: "disabled", caret: "hide" });
    return { text, png, errors: opened.errors };
  } catch (e) {
    return { failed: (e as Error).message.split("\n")[0], errors: opened.errors };
  } finally {
    await opened.context.close();
  }
}

/** The lines that differ between two texts, with `context` lines around,
 * each marked - for a's, + for b's; and how many differ. */
function lineDiff(a: string, b: string, context = 2): { lines: string[]; changed: number } {
  const x = a.split("\n"),
    y = b.split("\n");
  let head = 0,
    tail = 0;
  while (head < x.length && head < y.length && x[head] === y[head]) head++;
  while (tail < x.length - head && tail < y.length - head && x[x.length - 1 - tail] === y[y.length - 1 - tail]) tail++;
  const xs = x.slice(head, x.length - tail),
    ys = y.slice(head, y.length - tail),
    n = xs.length,
    m = ys.length;
  const ops: [mark: string, line: string][] = x.slice(0, head).map((l) => [" ", l]);
  if (n * m <= 4e6) {
    // The longest common subsequence of what lies between, from the end.
    const L = new Uint32Array((n + 1) * (m + 1)),
      at = (i: number, j: number) => i * (m + 1) + j;
    for (let i = n - 1; i >= 0; i--)
      for (let j = m - 1; j >= 0; j--)
        L[at(i, j)] = xs[i] === ys[j] ? L[at(i + 1, j + 1)] + 1 : Math.max(L[at(i + 1, j)], L[at(i, j + 1)]);
    let i = 0,
      j = 0;
    while (i < n || j < m)
      if (i < n && j < m && xs[i] === ys[j]) {
        ops.push([" ", xs[i++]]);
        j++;
      } else if (j >= m || (i < n && L[at(i + 1, j)] >= L[at(i, j + 1)])) ops.push(["-", xs[i++]]);
      else ops.push(["+", ys[j++]]);
  } else ops.push(...xs.map((l): [string, string] => ["-", l]), ...ys.map((l): [string, string] => ["+", l]));
  ops.push(...x.slice(x.length - tail).map((l): [string, string] => [" ", l]));
  const near = ops.map((_, k) => ops.slice(Math.max(0, k - context), k + context + 1).some(([mark]) => mark !== " "));
  const lines: string[] = [];
  ops.forEach(([mark, line], k) => {
    if (near[k]) lines.push(`${mark} ${line}`);
    else if (near[k - 1]) lines.push("…");
  });
  return { lines, changed: ops.filter(([mark]) => mark !== " ").length };
}

const started = Date.now();
const base = positionals[0] ? { ref: positionals[0], name: undefined } : defaultBase(),
  head = positionals[1] ?? WORKING;
const trees = new Trees(fs.mkdtempSync(path.join(os.tmpdir(), "coding-agent-timeline-compare-")));
process.on("SIGINT", () => {
  trees.remove();
  process.exit(130);
});
let browser: Browser | undefined;
try {
  const sides = [trees.checkout(base.ref, base.name), trees.checkout(head)];
  const data = generate({ sessions: +values.sessions, seed: +values.seed });
  const pages = await Promise.all(sides.map((t, k) => writePages(t, path.join(trees.tmp, `pages-${k}`), data)));
  browser = await chromium.launch({ args: STEADY });
  const differ = await browser.newPage();
  const same: string[] = [],
    lines: string[] = [];
  const say = (what: string, text: string) => lines.push(`${what.padEnd(9)} ${text}`);
  const file = (name: string, data: string | Uint8Array) => fs.writeFileSync(path.join(OUT, name), data);
  for (const state of states) {
    const [a, b] = await Promise.all(pages.map((p) => show(browser!, p, state)));
    const failed = [a, b].flatMap((s, k) => (s.failed ? [`on ${sides[k].name}: ${s.failed}`] : []));
    [a, b].forEach((s, k) => {
      if (s.errors.length) say("errors", `${state.name} on ${sides[k].name}: ${s.errors.join("; ")}`);
    });
    if (failed.length) {
      say("failed", `${state.name} ${failed.join("; ")}`);
      continue;
    }
    const found: string[] = [];
    if (a.text !== b.text) {
      const diff = lineDiff(a.text!, b.text!);
      found.push(`text ${diff.changed} line${diff.changed === 1 ? "" : "s"}`);
      file(`${state.name}.text.diff`, `--- ${sides[0].name}\n+++ ${sides[1].name}\n${diff.lines.join("\n")}\n`);
    }
    if (!a.png!.equals(b.png!)) {
      const d = await diffImages(differ, a.png!, b.png!);
      if (d.size) found.push(`size ${d.size[0]}×${d.size[1]} to ${d.size[2]}×${d.size[3]}`);
      else if (d.pixels)
        found.push(
          `pixels ${d.pixels.toLocaleString("en-US")} in ${d.box![2]}×${d.box![3]} at ${d.box![0]},${d.box![1]}`,
        );
      if (d.image) file(`${state.name}.diff.png`, d.image);
    }
    if (found.length || values.keep) {
      [a, b].forEach((s, k) => {
        file(`${state.name}.${k ? "head" : "base"}.png`, s.png!);
        file(`${state.name}.${k ? "head" : "base"}.txt`, s.text!);
      });
    }
    if (found.length) say("differs", `${state.name}: ${found.join(", ")}`);
    else same.push(state.name);
  }
  const seconds = Math.round((Date.now() - started) / 1000);
  const report = [
    `${sides[0].name} against ${sides[1].name}`,
    `${states.length} states, on the fixture's page, a generated page of ${values.sessions} sessions (seed ${values.seed}) and a report; ${seconds} s`,
    "",
    ...(same.length ? [`${"same".padEnd(9)} ${same.join(", ")}`] : []),
    ...lines,
    "",
    `In ${OUT}: for each state that differs, its screenshots and texts (<state>.base.png, <state>.head.png, .txt),`,
    "the screenshots' difference (<state>.diff.png: base, head, and in red what differs) and the text's (<state>.text.diff).",
  ].join("\n");
  file("report.txt", report + "\n");
  console.log(report);
} finally {
  await browser?.close();
  trees.remove();
}
