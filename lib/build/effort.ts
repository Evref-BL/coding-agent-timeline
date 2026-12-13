// What each pull request on the page took, and whether it lasted: the
// figures prs gives, joined to the page's pull requests by their address,
// so that the page's views read the same figures as the agent commands.
import type { PullRequest as OutPr } from "../data.ts";
import { log } from "../log.ts";
import { prFigures } from "../work.ts";
import type { PageScope } from "./scope.ts";
import type { Placed } from "./sessions.ts";

/** How long before the first pull request on a page opened its work is
 * read: a branch is seldom worked on longer before its pull request. */
const BEFORE = 30 * 86400;

/** Gives the page's pull requests `prs` what prs says each took: the
 * requests placed on it and their cost by kind, the agent's time and the
 * person's, the files it changes, what followed it after its merge, the
 * sessions whose calls ran on it and when. The requests read are those in
 * the page's window, or from BEFORE the first pull request on the page
 * opened. Answers what they cost on the pull requests the page does not
 * hold and on none, and from when, in the page's time. */
export function addEffort(
  prs: OutPr[],
  placed: Placed,
  page: PageScope | null,
  refresh: boolean,
): [others: number, unplaced: number, from: number] | null {
  if (!prs.length) return null;
  const { t0, sidx, pageWin } = placed;
  const scope = page
    ? { since: pageWin[0], until: pageWin[1] }
    : { since: Math.max(t0, t0 + Math.min(...prs.map((p) => p.a)) - BEFORE) };
  const asked = prFigures({ all: true, ...scope, refresh });
  if (!asked) return null;
  const { figures, spend } = asked;
  let joined = 0;
  const on = new Set<string>();
  const rel = (t: number) => Math.trunc(t - t0);
  for (const p of prs) {
    if (p.gl) continue;
    const f = figures.get(`${p.r}#${p.n}`.toLowerCase());
    if (!f) continue;
    on.add(`${p.r}#${p.n}`.toLowerCase());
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
  for (const [k, f] of figures) if (!on.has(k)) others += f.line.cost ?? 0;
  return [Math.round(others * 100) / 100, spend.unplaced.cost, Math.max(0, rel(scope.since))];
}
