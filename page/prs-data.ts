// What the pull request sheet reads: what each pull request on the page
// took, as `prs` gives it, the cost of a merged one by week, and two groups
// the session filter makes. The page's whole data, whatever its view.

import { MIN_UNITS } from "../lib/stats.ts";
import { FOLLOW_UP, PR_MEASURES, lasting as lastingOf, middle, perSize, personTime } from "../lib/comparison.ts";
import type { Lasting, Middle } from "../lib/comparison.ts";
import { D, T0, nowRel } from "./data.ts";
import { dateOf } from "./format.ts";
import type { PullRequest } from "../lib/data.ts";

export { FOLLOW_UP, perSize, personTime };
export type { Lasting, Middle };

/** The pull requests that hold placed work: requests ran on them. */
export const WORKED = D.prs.flatMap((p, i) => (p.rq ? [i] : []));
const merged = WORKED.filter((i) => D.prs[i].m != null);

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
 * keeps no build time, the end of its span, by which it says what lasted. */
export const NOW = BUILT ?? nowRel;

/** What followed a merged pull request: who reverted it, who followed it
 * up, both where both came. */
export function after(p: PullRequest): [what: string, by: number[]][] {
  return [
    ["Reverted", p.rv != null ? [p.rv] : []],
    ["followed up", p.fu ?? []],
  ].filter(([, by]) => by.length) as [string, number[]][];
}

/** The middle of a figure of the pull requests listed. */
const midOf = (list: number[], f: (p: PullRequest) => number | null) =>
    middle(list.map((i) => f(D.prs[i])).filter((v): v is number => v !== null)),
  { cost, size } = PR_MEASURES;

/** Of the pull requests listed, how many lasted, as of the page's figures. */
const lasting = (list: number[]): Lasting =>
  lastingOf(
    list.map((i) => D.prs[i]),
    NOW,
  );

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
  /** What every request of the week cost, by pull request merged in it;
   * null for fewer than MIN_UNITS, which one costly week would swamp. */
  all: number | null;
} & Lasting;
/** Each week from the first merge on the page to the last, with the
 * pull requests merged in it, their cost and how many lasted. */
export function byWeek(): Week[] {
  if (!merged.length) return [];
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
      cost: midOf(list, cost),
      size: midOf(list, size),
      all: list.length < MIN_UNITS ? null : (spentByWeek().get(w) ?? 0) / list.length,
      ...lasting(list),
    });
  }
  return weeks;
}

export type Group = {
  name: string;
  merged: number[];
  cost: Middle | null;
  size: Middle | null;
  agent: Middle | null;
  person: Middle | null;
} & Lasting;
/** The merged pull requests in two groups, as compare makes them: those a
 * session the filter keeps worked on, and those another session worked on.
 * One both worked on is in both. */
export function groups(kept: (s: number) => boolean): [Group, Group] {
  const inKept = merged.filter((i) => (D.prs[i].ws ?? []).some(kept)),
    others = merged.filter((i) => (D.prs[i].ws ?? []).some((s) => !kept(s)));
  const group = (name: string, list: number[]): Group => ({
    name,
    merged: list,
    cost: midOf(list, cost),
    size: midOf(list, size),
    agent: midOf(list, (p) => p.aw ?? 0),
    person: midOf(list, personTime),
    ...lasting(list),
  });
  return [group("Kept by the filter", inKept), group("The others", others)];
}
