// What the pull request sheet reads: what each pull request on the page
// took, as `prs` gives it, the cost of a merged one by week, and two groups
// the session filter makes. The page's whole data, whatever its view.

import { MIN_UNITS, interval, median } from "../lib/stats.ts";
import { D, T0 } from "./data.ts";
import { dateOf } from "./format.ts";
import type { PullRequest } from "../lib/data.ts";

/** The days after its merge in which a pull request can be followed up. */
export const FOLLOW_UP = 14 * 86400;

/** The pull requests that hold placed work: requests ran on them. */
export const WORKED = D.prs.flatMap((p, i) => (p.rq ? [i] : []));

/** What the requests prs read for the page cost: on its pull requests, on
 * others, and on none, which add up to prs' total, and from when it read
 * them; only the first where the page does not hold the rest, as an
 * export. */
export function spend(): { these: number; others: number | null; none: number | null; from: number } {
  let these = 0;
  for (const i of WORKED) these += D.prs[i].co ?? 0;
  const s = D.prSpend;
  return { these, others: s ? s[0] : null, none: s ? s[1] : null, from: s ? s[2] : 0 };
}

/** The person's time on a pull request: its waits and replies. */
export const personTime = (p: PullRequest) => (p.pw ? p.pw[0] + p.pw[1] : 0);

/** What followed a pull request after its merge, in words. */
export function outcome(p: PullRequest): string {
  if (p.m == null) return p.c != null ? "Closed" : "Open";
  if (p.rv != null) return "Reverted";
  if (p.fu?.length) return "Followed up";
  if (p.lt === 1) return "Lasted";
  // Its days have run, but what came after it is not all known.
  return BUILT !== null && BUILT - p.m >= FOLLOW_UP ? "Not known" : "Waiting";
}

/** When the page was built, in its time; null for an export. */
const BUILT = D.built ? Date.parse(D.built) / 1000 - D.t0 : null;

/** When the page's figures were taken: its build, or for an export, which
 * keeps no build time, the last time a pull request it holds was opened,
 * merged or closed. */
const NOW = BUILT ?? Math.max(0, ...D.prs.map((p) => p.m ?? p.c ?? p.a));

/** Whether a merged pull request's days for a follow-up have run. */
const ran = (p: PullRequest) => p.lt === 1 || (p.m != null && NOW - p.m >= FOLLOW_UP);

/** A pull request's cost per 100 lines it changes. */
export const perSize = (p: PullRequest) => (100 * (p.co ?? 0)) / Math.max(1, p.ad + p.de);

/** What followed a merged pull request: who reverted it, who followed it
 * up, both where both came. */
export function after(p: PullRequest): [what: string, by: number[]][] {
  return [
    ["Reverted", p.rv != null ? [p.rv] : []],
    ["followed up", p.fu ?? []],
  ].filter(([, by]) => by.length) as [string, number[]][];
}

/** A median and its 95% interval, the interval null for fewer than
 * MIN_UNITS units. */
export type Middle = { n: number; mid: number; low: number | null; high: number | null; enough: boolean };
export function middle(xs: number[], seed = 1): Middle | null {
  if (!xs.length) return null;
  const enough = xs.length >= MIN_UNITS,
    [low, high] = enough ? interval(xs, median, seed) : [null, null];
  return { n: xs.length, mid: median(xs), low, high, enough };
}

/** The share of merged pull requests that lasted, among those whose 14
 * days have run; and how many are still in their days. A follow-up can come
 * the day after a merge, but a pull request lasts only once its days have
 * run: counting those still in their days would count the followed up
 * first. */
export type Lasting = { settled: number; lasted: number; waiting: number };
function lasting(list: number[]): Lasting {
  let settled = 0,
    lasted = 0,
    waiting = 0;
  for (const i of list) {
    const p = D.prs[i];
    if (!ran(p)) waiting++;
    else if (p.lt != null) {
      settled++;
      if (p.lt === 1) lasted++;
    }
  }
  return { settled, lasted, waiting };
}

/** The Monday a time falls in, at midnight where the page is read, as a
 * time of the data. */
function weekOf(t: number): number {
  const d = dateOf(t);
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
  return d.getTime() / 1000 - T0;
}

/** What every request of the page cost, by week: on a pull request's
 * branch or not, the subagents' included. Read once. */
let spent: Map<number, number> | null = null;
function spentByWeek(): Map<number, number> {
  if (spent) return spent;
  spent = new Map();
  for (const r of [...(D.requests ?? []), ...(D.agentRequests ?? [])]) {
    if (r[7] == null) continue;
    const w = weekOf(r[0]);
    spent.set(w, (spent.get(w) ?? 0) + r[7]);
  }
  return spent;
}

export type Week = {
  at: number;
  merged: number[];
  cost: Middle | null;
  size: Middle | null;
  /** What every request of the week cost, by pull request merged in it
   * that the page's sessions worked on or opened; null for too few. */
  all: number | null;
} & Lasting;
/** Each week from the first merge on the page to the last, with the
 * pull requests merged in it, their cost and how many lasted. */
export function byWeek(): Week[] {
  const merged = WORKED.filter((i) => D.prs[i].m != null);
  if (!merged.length) return [];
  const ours = D.prs.filter((p) => p.m != null && p.ws?.length).map((p) => weekOf(p.m!));
  const at = merged.map((i) => weekOf(D.prs[i].m!)),
    first = Math.min(...at),
    last = Math.max(...at);
  const weeks: Week[] = [];
  // From one Monday to the next by the calendar: a week can be an hour
  // short or long where the clocks change.
  for (let w = first; w <= last; w = weekOf(w + 8 * 86400)) {
    const list = merged.filter((_, j) => at[j] === w);
    weeks.push({
      at: w,
      merged: list,
      cost: middle(
        list.map((i) => D.prs[i].co ?? 0),
        w,
      ),
      size: middle(
        list.map((i) => perSize(D.prs[i])),
        w + 1,
      ),
      all: madeIn(w, ours),
      ...lasting(list),
    });
  }
  return weeks;
}

/** The week's spend by pull request merged in it, among `ours`' weeks;
 * null for fewer than MIN_UNITS, which one costly week would swamp. */
function madeIn(w: number, ours: number[]): number | null {
  const n = ours.filter((at) => at === w).length;
  return n >= MIN_UNITS ? (spentByWeek().get(w) ?? 0) / n : null;
}

export type Group = {
  name: string;
  merged: number[];
  cost: Middle | null;
  size: Middle | null;
  agent: Middle | null;
  person: Middle | null;
} & Lasting;
/** The merged pull requests in two groups: those a session the filter
 * keeps worked on, and the others. */
export function groups(kept: (s: number) => boolean): [Group, Group] {
  const merged = WORKED.filter((i) => D.prs[i].m != null);
  const inKept = merged.filter((i) => (D.prs[i].ws ?? []).some(kept)),
    others = merged.filter((i) => !(D.prs[i].ws ?? []).some(kept));
  const group = (name: string, list: number[], seed: number): Group => ({
    name,
    merged: list,
    cost: middle(
      list.map((i) => D.prs[i].co ?? 0),
      seed,
    ),
    size: middle(
      list.map((i) => perSize(D.prs[i])),
      seed + 3,
    ),
    agent: middle(
      list.map((i) => D.prs[i].aw ?? 0),
      seed + 1,
    ),
    person: middle(
      list.map((i) => personTime(D.prs[i])),
      seed + 2,
    ),
    ...lasting(list),
  });
  return [group("Kept by the filter", inKept, 1), group("The others", others, 5)];
}
