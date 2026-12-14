// The statistics prs summarises pull requests with: Kaplan–Meier for the
// time to merge, medians, and bootstrap intervals that are the same each time.
import assert from "node:assert/strict";
import { test } from "node:test";
import { MIN_UNITS, interval, median, medianInterval, shareInterval, timeTo } from "../lib/stats.ts";
import type { Observed } from "../lib/stats.ts";
import { summaryOf } from "../lib/work.ts";
import type { PrLine } from "../lib/work.ts";

test("Kaplan–Meier counts those still waiting, which a median of those done leaves out", () => {
  // Done at 1, 3 and 4; still waiting at 2 and 5.
  const seen: Observed[] = [
    [1, true],
    [2, false],
    [3, true],
    [4, true],
    [5, false],
  ];
  // 4/5 left after 1, 4/5 · 2/3 after 3, then · 1/2 after 4: never a quarter.
  assert.equal(timeTo(seen, 0.25), 3);
  assert.equal(timeTo(seen, 0.5), 4);
  assert.equal(timeTo(seen, 0.75), null);
  assert.equal(median([1, 3, 4]), 3);
  // Those still waiting longer than any done raise it.
  const slow: Observed[] = [[1, true], [2, true], [3, true], ...Array.from({ length: 4 }, (): Observed => [10, false])];
  assert.equal(median([1, 2, 3]), 2);
  assert.equal(timeTo(slow, 0.5), null);
  // One censored at an event's time is still waiting then: 2/3 left after
  // 2, none after 3. Taken out first, it would make half left after 2.
  const tied: Observed[] = [
    [2, false],
    [2, true],
    [3, true],
  ];
  assert.equal(timeTo(tied, 0.5), 3);
});

test("a median is the middle one, or the mean of the middle two", () => {
  assert.equal(median([3, 1, 2]), 2);
  assert.equal(median([4, 1, 3, 2]), 2.5);
});

test("a median's interval is two ranked values, the binomial tables' ranks, from six on", () => {
  const ranked = (n: number) => Array.from({ length: n }, (_, i) => n - i);
  // Under six, no two ranks hold the median 95% of the time.
  assert.equal(MIN_UNITS, 6);
  assert.equal(medianInterval(ranked(5)), null);
  assert.deepEqual(medianInterval(ranked(6)), [1, 6]);
  // The tables' ranks: 2 and 9 of 10, 6 and 15 of 20, 40 and 61 of 100.
  assert.deepEqual(medianInterval(ranked(10)), [2, 9]);
  assert.deepEqual(medianInterval(ranked(20)), [6, 15]);
  assert.deepEqual(medianInterval(ranked(100)), [40, 61]);
  // Thousands take a sort.
  const many = ranked(100_000),
    [low, high] = medianInterval(many)!;
  assert.ok(low < median(many) && median(many) < high && high - low < 700, `${low} ${high}`);
});

test("a share's interval is Wilson's: in 0 to 1, from six on", () => {
  const round = (iv: [number, number] | null) => iv && iv.map((x) => Math.round(x * 1e4) / 1e4);
  assert.equal(shareInterval(0, 5), null);
  assert.deepEqual(round(shareInterval(0, 10)), [0, 0.2775]);
  assert.deepEqual(round(shareInterval(5, 10)), [0.2366, 0.7634]);
  assert.deepEqual(round(shareInterval(10, 10)), [0.7225, 1]);
});

test("a bootstrap interval is the same each time, holds the median, and is open where it is not reached", () => {
  const xs = [1, 2, 2, 3, 5, 8, 13, 21, 34, 55, 89, 144];
  const a = interval(xs, median);
  assert.deepEqual(interval(xs, median), a);
  assert.ok(a[0]! <= median(xs) && median(xs) <= a[1]!, JSON.stringify(a));
  // Most still waiting: the median time is seldom reached.
  const seen: Observed[] = [[1, true], [2, true], ...Array.from({ length: 8 }, (): Observed => [50, false])];
  assert.equal(interval(seen, (s) => timeTo(s, 0.5))[1], null);
});

const line = (o: Partial<PrLine>): PrLine => ({
  pr: "example/shop#1",
  url: "",
  sessions: [],
  turns: 0,
  calls: 0,
  failed: 0,
  secs: 0,
  ...o,
});
const H = 3600,
  T = Date.parse("2026-12-01T00:00:00Z") / 1000;
const iso = (s: number) => new Date(s * 1000).toISOString();

test("prs' summary counts every pull request, and says what each figure rests on", () => {
  const lines = [
    ...[1, 2, 3, 5, 8].map((h) =>
      line({ state: "merged", opened: iso(T), merged: iso(T + h * H), calls: h * 10, turns: h, failed: 1, secs: h }),
    ),
    line({ state: "open", opened: iso(T), calls: 4, turns: 1, checks: { runs: 3, failed: 1 } }),
    line({ state: "closed", opened: iso(T), closed: iso(T + H), calls: 2, checks: { runs: 2, failed: 0 } }),
    line({}),
  ];
  const s = summaryOf(lines, () => T + 100 * H);
  assert.equal(s.prs, 8);
  assert.deepEqual([s.open, s.merged, s.closed], [1, 5, 1]);
  // The closed one is left out; the open one waits 100 hours.
  assert.deepEqual([s.merge!.n, s.merge!.merged, s.merge!.open], [6, 5, 1]);
  assert.equal(s.merge!.hours!.median, 3);
  assert.ok(s.merge!.hours!.interval);
  assert.equal(s.work!.n, 7);
  assert.equal(s.work!.calls.median, 20);
  assert.deepEqual(s.checks, { n: 2, failed: 1 });
  // Fewer than MIN_UNITS: the figures and their count, no interval.
  const few = summaryOf(lines.slice(0, MIN_UNITS - 1), () => T + 100 * H);
  assert.equal(few.work!.n, MIN_UNITS - 1);
  assert.equal(few.work!.calls.interval, undefined);
  assert.equal(few.merge!.hours!.interval, undefined);
});

test("prs' summary is as of its end: a merge after it is still waiting, a pull request opened after it is left out", () => {
  const lines = [
    line({ pr: "a#1", state: "merged", opened: iso(T), merged: iso(T + 50 * H) }),
    line({ pr: "a#2", state: "open", opened: iso(T) }),
    // Closed after the end: open then. Closed before it: never merges.
    line({ pr: "a#3", state: "closed", opened: iso(T), closed: iso(T + 20 * H) }),
    line({ pr: "a#4", state: "closed", opened: iso(T), closed: iso(T + 5 * H) }),
    line({ pr: "a#5", state: "open", opened: iso(T + 11 * H) }),
    // GitHub never gives a merge without its time: left out.
    line({ pr: "a#6", state: "merged", opened: iso(T) }),
  ];
  const s = summaryOf(lines, () => T + 10 * H);
  assert.deepEqual(s.merge, { n: 3, merged: 0, open: 3 });
  // Each as of the forge's answer, where it came before the end: by 30
  // hours #3 had closed, and #5 had opened.
  const kept = summaryOf(lines, (l) => (l.pr === "a#1" ? T + 60 * H : T + 30 * H));
  assert.deepEqual([kept.merge!.n, kept.merge!.merged, kept.merge!.open], [3, 1, 2]);
});

test("prs' summary leaves out what the curve does not reach, and keeps a fast merge more than none", () => {
  // All still open: no quartile, no interval, no hours.
  const open = Array.from({ length: 6 }, (_, i) => line({ pr: `a#${i}`, state: "open", opened: iso(T) }));
  assert.deepEqual(summaryOf(open, () => T + H).merge, { n: 6, merged: 0, open: 6 });
  // Merged in three minutes.
  const fast = [line({ state: "merged", opened: iso(T), merged: iso(T + 180) })];
  assert.equal(summaryOf(fast, () => T + H).merge!.hours!.median, 0.05);
});
