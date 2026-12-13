// What each pull request on the page took, and whether it lasted: the
// figures prs gives, joined to the page's pull requests by their address,
// so that the page's views read the same figures as the agent commands.
import type { PullRequest as OutPr } from "../data.ts";
import { log } from "../log.ts";
import type { Session } from "../sources.ts";
import { prFigures } from "../work.ts";
import type { Figures, prsFeed } from "../work.ts";
import type { Placed } from "./sessions.ts";

/** How long before a build's first day its requests are read: a branch is
 * seldom worked on longer before its pull request. */
const BEFORE = 30 * 86400;

/** The time prs reads the requests of in a build of every session, known
 * before the read: from BEFORE its first day, else all of them. */
export const prsScope = (since: string | undefined): { since?: number } =>
  since ? { since: Date.parse(`${since}T00:00`) / 1000 - BEFORE } : {};

/** What prs answers, and from when it read, asked the size and what
 * followed of the pull requests `sized` keeps. */
type Asked = (sized: (key: string) => boolean) => (Figures & { since?: number }) | null;

/** What prs answers for a build of every session: from `feed`, which took
 * the build's own read of `sessions`. */
export const fed =
  (feed: ReturnType<typeof prsFeed>, sessions: Map<string, Session>): Asked =>
  (sized) =>
    feed.figures(sessions, sized);

/** What prs answers for a page, from its own read of every session in the
 * page's window: the page reads only its own sessions, and a pull request
 * may have been worked on from others too. */
export const ofPage =
  (placed: Placed, refresh: boolean): Asked =>
  (sized) => {
    const [since, until] = placed.pageWin;
    const f = prFigures({ all: true, since, until, refresh }, undefined, sized);
    return f && { ...f, since };
  };

/** Gives the page's pull requests `prs` what prs says each took: the
 * requests placed on it and their cost by kind, the agent's time and the
 * person's, the files it changes, what followed it after its merge, the
 * sessions whose calls ran on it and when, from what `feed` read of the
 * build's own read of `sessions`. Answers what the requests in its scope
 * cost on the pull requests the page does not hold and on none, and from
 * when, in the page's time. */
export function addEffort(
  prs: OutPr[],
  placed: Placed,
  asked: Asked,
): [others: number, unplaced: number, from: number] | null {
  if (!prs.length) return null;
  const { t0, sidx } = placed;
  // The size and what followed are asked of the page's pull requests alone.
  const on = new Set(prs.filter((p) => !p.gl).map((p) => `${p.r}#${p.n}`.toLowerCase()));
  const got = asked((k) => on.has(k));
  if (!got) return null;
  const { figures, spend, since } = got;
  let joined = 0;
  const joinedKeys = new Set<string>();
  const rel = (t: number) => Math.trunc(t - t0);
  for (const p of prs) {
    if (p.gl) continue;
    const f = figures.get(`${p.r}#${p.n}`.toLowerCase());
    if (!f) continue;
    joinedKeys.add(`${p.r}#${p.n}`.toLowerCase());
    const l = f.line;
    const ws = f.sessions.flatMap((s) => (sidx.has(s) ? [sidx.get(s)!] : [])).sort((a, b) => a - b);
    const c = l.costs ?? {};
    Object.assign(p, {
      ...(l.requests && {
        rq: l.requests,
        co: l.cost ?? 0,
        ck: [
          c.input ?? 0,
          (c.cacheWrite ?? 0) + (c.cacheWrite1h ?? 0),
          c.cacheRead ?? 0,
          c.output ?? 0,
          ...(c.webSearch ? [c.webSearch] : []),
        ],
        aw: l.worktime ?? 0,
        pw: [l.person?.waits ?? 0, l.person?.replies ?? 0],
      }),
      ...(l.files !== undefined && { nf: l.files }),
      ...(l.lasted !== undefined && { lt: l.lasted ? 1 : 0 }),
      ...(l.reverted && { rv: Number(l.reverted.slice(l.reverted.lastIndexOf("#") + 1)) }),
      ...(l.followedUp && { fu: l.followedUp.map((k) => Number(k.slice(k.lastIndexOf("#") + 1))) }),
      ...(ws.length && { ws }),
      ...(f.first !== null && f.last !== null && { w: [rel(f.first), rel(f.last)] }),
    });
    joined++;
  }
  log(`pull requests' work: ${joined} of ${prs.length} with figures`);
  // The others', as the sum of each one's cost, as the page sums its own.
  let others = 0;
  for (const [k, f] of figures) if (!joinedKeys.has(k)) others += f.line.cost ?? 0;
  return [Math.round(others * 100) / 100, spend.unplaced.cost, Math.max(0, rel(since ?? t0))];
}
