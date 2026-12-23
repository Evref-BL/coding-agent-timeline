// Where the live page's picture puts its cards: how many sessions it fits,
// that they stay in their places, and that nothing covers anything.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, test } from "node:test";
import { layout, wire } from "../live/layout.ts";
import type { Box, Card, Detail, Layout } from "../live/layout.ts";

/** `n` sessions, four in a project, `subagents` for every second one. */
const cards = (n: number, subagents = 0, quiet = (_i: number) => false): Card[] =>
  Array.from({ length: n }, (_, i) => ({
    id: `s${i}`,
    project: `p${Math.floor(i / 4)}`,
    subagents: i % 2 ? [] : Array.from({ length: subagents }, (_, k) => `s${i}/a${k}`),
    quiet: quiet(i),
  }));
const DATABASES = ["r1", "r2", "r3", "r4", "r5"];

const meet = (a: Box, b: Box) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
function check(all: Layout, width: number, what: string): void {
  const boxes = [all.person, ...all.resources.values(), ...all.cards.values(), ...all.labels.map((l) => l.box)];
  boxes.forEach((a, i) => {
    assert.ok(a.x >= -0.5 && a.x + a.w <= width + 0.5 && a.y >= 0 && a.y + a.h <= all.height + 0.5, `${what}: inside`);
    for (const b of boxes.slice(i + 1)) assert.ok(!meet(a, b), `${what}: ${JSON.stringify([a, b])} meet`);
  });
}

/** The most sessions whose picture is no taller than the height given, every
 * second one with a subagent; with every detail, where asked. */
function most(width: number, height: number, detail?: Detail): number {
  for (let n = 1; ; n++) {
    const all = layout(cards(n, 1), DATABASES, width, height);
    if (all.height > height || (detail && all.detail !== detail)) return n - 1;
  }
}

describe("the live page's picture", () => {
  test("nothing covers anything, for any number of sessions in any window", () => {
    for (const width of [340, 700, 720, 1000, 1360, 1880, 2520])
      for (const n of [0, 1, 2, 3, 5, 9, 20, 45])
        for (const subagents of [0, 1, 12]) {
          const what = `${n} sessions, ${subagents} subagents, ${width} wide`;
          const all = layout(cards(n, subagents), DATABASES, width, 560);
          assert.equal(all.cards.size, n, what);
          check(all, width, what);
        }
  });

  test("it fits as many sessions as docs/live-page.md says", () => {
    const doc = fs.readFileSync(path.resolve(import.meta.dirname, "../docs/live-page.md"), "utf8");
    // The picture's room in each window: test/page/live.test.ts checks one.
    for (const [window, width, height] of [
      ["1440 × 900", 1400, 563],
      ["1920 × 1080", 1880, 686],
      ["390 × 800, a phone's", 366, 471],
    ] as const) {
      const all = most(width, height),
        full = most(width, height, "full");
      const row = doc.split("\n").find((l) => l.startsWith(`| ${window} `))!;
      assert.deepEqual(
        [...row.matchAll(/(\d+) sessions/g)].map((m) => Number(m[1])),
        [all, full],
        window,
      );
    }
    assert.ok(most(1400, 563, "full") >= 20);
    // Past that it grows, and all are still there.
    const more = layout(cards(80, 1), DATABASES, 1400, 563);
    assert.ok(more.height > 563);
    assert.equal(more.cards.size, 80);
  });

  test("resources not in use show while there is room, and are counted past it", () => {
    const some = (n: number) => Array.from({ length: n }, (_, i) => `r${i}`);
    const at = (n: number, used: number, width = 1400) => {
      const all = layout(cards(2), some(n), width, 563, null, used);
      check(all, width, `${n} resources, ${used} used`);
      return all;
    };
    for (const width of [1400, 366]) {
      const many = at(40, 2, width);
      assert.ok(many.height <= 563);
      assert.ok(many.resources.has("r0") && many.resources.has("r1"));
      assert.equal(many.resources.size + many.others!.count, 40);
      // All in use are there, however many.
      assert.equal(at(40, 40, width).resources.size, 40);
      assert.deepEqual([at(40, 30, width).resources.size, at(40, 30, width).others!.count], [30, 10]);
      assert.equal(at(5, 0, width).others, null);
    }
    // One place counts the rest: it never counts one, which it could show.
    for (let n = 1; n <= 40; n++) assert.notEqual(at(n, 1).others?.count, 1);
  });

  test("a card says less only when it has to", () => {
    const detail = (n: number) => layout(cards(n), DATABASES, 1400, 563).detail;
    const all = Array.from({ length: 48 }, (_, i) => detail(i + 1));
    assert.deepEqual([...new Set(all)], ["full", "short", "line"]);
    // Subagents past those there is room for are counted.
    const one = layout([{ ...cards(1)[0], subagents: Array.from({ length: 30 }, (_, k) => `a${k}`) }], [], 1400, 563);
    assert.deepEqual([one.subagents.size, one.more.get("s0")], [8, 22]);
  });

  test("the cards stay in their places while they fit there", () => {
    const [width, height] = [1400, 563];
    const at = (all: Layout) => new Map([...all.cards].map(([id, b]) => [id, b.x]));
    const first = layout(cards(14), DATABASES, width, height);
    // A subagent comes: its card grows, and none goes to another column.
    const grown = cards(14);
    grown[3].subagents = ["s3/a0"];
    const second = layout(grown, DATABASES, width, height, first.arrangement);
    assert.deepEqual(at(second), at(first));
    check(second, width, "grown");
    // Most leave: they still stay, and the page is told there is room.
    const few = cards(14).filter((_, i) => first.arrangement.starts.includes(`s${i}`));
    const third = layout(few, DATABASES, width, height, first.arrangement);
    assert.deepEqual(new Set(at(third).values()), new Set(at(first).values()));
    assert.equal(third.roomier, true);
    // More come than fit so: all are arranged anew.
    const fourth = layout(cards(40), DATABASES, width, height, first.arrangement);
    assert.ok(fourth.height <= height);
    check(fourth, width, "more");
  });

  test("a line passes between the cards on its way, not behind them", () => {
    const all = layout(cards(20, 1), DATABASES, 1400, 563);
    const columns = new Set([...all.cards.values()].map((b) => b.x));
    assert.ok(columns.size > 2, "some cards stand between others and the resources");
    for (const [id, box] of all.cards)
      for (const to of all.resources.values())
        for (const back of [false, true]) {
          const d = wire(all, box, to, back);
          const points = d
            .split(/[MLC]/)
            .filter(Boolean)
            .map((p) => p.trim().split(/\s+/).map(Number));
          // Its straight parts; the curve is past the last column.
          const line = (back ? points.slice(1) : points.slice(0, -1)).map((p) => p.slice(-2));
          for (let i = 1; i < line.length; i++) {
            const [[x1, y1], [x2, y2]] = [line[i - 1], line[i]];
            const part = {
              x: Math.min(x1, x2) + 0.5,
              y: Math.min(y1, y2) + 0.5,
              w: Math.max(0, Math.abs(x1 - x2) - 1),
              h: Math.max(0, Math.abs(y1 - y2) - 1),
            };
            for (const [other, b] of all.cards)
              if (other !== id) assert.ok(!meet(part, b), `${id} behind ${other}: ${d}`);
          }
        }
  });
});
