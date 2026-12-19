// summary: what the work of a time came to, in one answer. A person's turn
// counts where it started, whole, its subagents' work included, as compare
// counts it; the commits, pull requests and releases by their own times.
import { scopeAnswer, stamp } from "./access.ts";
import type { Scope, ScopeAnswer } from "./access.ts";
import { scopeWork } from "./compare.ts";
import { personTurns } from "./comparison.ts";
import type { Turn } from "./comparison.ts";
import { priced } from "./cost.ts";
import { priceRowOf } from "./data-rules.ts";
import { CALL } from "./data.ts";
import type { PageData } from "./data.ts";
import type { Missing } from "./discovery.ts";
import { ArgumentError } from "./errors.ts";
import { localDay } from "./time.ts";
import type { Plugin } from "./types.ts";
import { byName, isoWeek } from "./work.ts";

/** What rows can count by. */
export const SUMMARY_DIMS = ["project", "host", "day", "week"] as const;
type Dim = (typeof SUMMARY_DIMS)[number];

/** What summary takes: where to look, as the other commands; `by`, a
 * dimension to count rows by; `split`, a time to count each side of apart. */
export interface SummaryOptions extends Scope {
  by?: readonly string[];
  split?: number;
  plugins?: Plugin[];
}

/** What the work of a time came to: times in seconds, to the tenth, and
 * costs in US dollars at API list prices, to the hundredth of a cent, so
 * that rows and sides add up to their total. `unknown` counts the turns
 * whose cost, tokens or requests are not known, which count as 0: a model
 * with no price, or a source that does not tell them. */
export interface Figures {
  projects?: number;
  sessions: number;
  prompts: number;
  subagents: number;
  calls: number;
  failed: number;
  worktime: number;
  waiting: number;
  requests: number;
  tokens: number;
  cost: number;
  unknown?: number;
  commits?: number;
  prs?: number;
  merged?: number;
  releases?: number;
}

/** A row: its value of the dimension, null by project or host for what no
 * session in scope made, and its figures. */
export type SummaryRow = Partial<Record<Dim, string | null>> & Figures;

/** A side of the time: its figures, and its rows where asked. */
export type Side = Figures & { rows?: SummaryRow[] };

/** What summary answers: where it looked, its time, and its figures; with
 * `split`, the time it splits at, and each side's. */
export interface SummaryAnswer {
  scope: ScopeAnswer;
  window: { since?: string; until?: string };
  total?: Figures;
  rows?: SummaryRow[];
  split?: string;
  before?: Side;
  after?: Side;
}

// A failed call's flag.
const FAILED = 2;

/** What a unit of work counts: a turn, a prompt, a call, a subagent, a
 * commit, a pull request opened or merged, a release. */
type What = "turn" | "prompt" | "call" | "failed" | "subagent" | "commit" | "opened" | "merged" | "release";

/** A unit of work: what it is, its session or -1 for none in scope, its
 * time in the data's, and for a turn, the turn. */
interface Unit {
  what: What;
  s: number;
  t: number;
  turn?: Turn;
}

/** A time given as rounded units: tenths of a second, hundredths of a cent. */
const TENTHS = 10,
  BASIS = 10_000;

/** What the work of a scope came to, in total, or by a dimension, or either
 * side of a time. */
export function summary(o: SummaryOptions): SummaryAnswer | Missing {
  const by = (o.by ?? [])
    .flatMap((b) => b.split(","))
    .map((b) => b.trim().toLowerCase())
    .filter(Boolean);
  for (const b of by)
    if (!(SUMMARY_DIMS as readonly string[]).includes(b))
      throw new ArgumentError(`takes ${SUMMARY_DIMS.join(", ")}, not ${JSON.stringify(b)}`, "by");
  if (new Set(by).size > 1) throw new ArgumentError(`takes one of ${SUMMARY_DIMS.join(", ")}`, "by");
  const dim = by[0] as Dim | undefined;
  if (o.split !== undefined) {
    if (o.since !== undefined && o.split <= o.since) throw new ArgumentError("takes a time after --since", "split");
    if (o.until !== undefined && o.split >= o.until) throw new ArgumentError("takes a time before --until", "split");
  }
  const work = scopeWork(o, false);
  if ("missing" in work) return work.missing;
  const { got, active, data, inSessions, inScope, asking, asker, askedAt } = work;
  const t0 = data.t0;
  const prices = "prices" in data ? (data as PageData).prices : undefined;
  // A page's costs rest on the prices it was built with.
  const turns = personTurns(data, prices ? (m) => !!priceRowOf(prices.rows, m) : priced).filter((turn) => {
    const t = data.prompts[turn.prompts[0]].t;
    // The asking session's current turn has not ended.
    return inScope(turn.s, t) && !(turn.s === asker && t >= askedAt);
  });

  // Each unit of work, where it goes: by its turn, or by its own time.
  const units: Unit[] = [];
  const turnOf = new Map<number, Turn>();
  for (const turn of turns) {
    const t = data.prompts[turn.prompts[0]].t;
    units.push({ what: "turn", s: turn.s, t, turn });
    for (const k of turn.prompts) {
      turnOf.set(k, turn);
      if (data.prompts[k].k <= 2) units.push({ what: "prompt", s: turn.s, t });
    }
  }
  const startOf = (turn: Turn) => data.prompts[turn.prompts[0]].t;
  const callTurn: (Turn | undefined)[] = [];
  for (let i = 0; i < data.calls.length; i += CALL.size) {
    const turn = turnOf.get(data.calls[i + CALL.prompt]);
    callTurn.push(turn);
    if (!turn) continue;
    units.push({ what: "call", s: turn.s, t: startOf(turn) });
    if (data.calls[i + CALL.flags] & FAILED) units.push({ what: "failed", s: turn.s, t: startOf(turn) });
  }
  for (const [, call] of data.agents ?? []) {
    const turn = call >= 0 ? callTurn[call] : undefined;
    if (turn) units.push({ what: "subagent", s: turn.s, t: startOf(turn) });
  }
  // The person's commits and pull requests, and the releases, each by its
  // own time: from the time asked for, or else from the first session's
  // start, as the forges are read from then. Where the scope is every
  // session, all of them, under the session in scope that made one; else
  // those its sessions made, and the releases of the repositories where they
  // made a commit or opened a pull request. Not those of the asking
  // session's current turn, which has not ended.
  const every = (o.all || o.page !== undefined) && !o.project && !o.session && !o.filter;
  const first = Math.min(...data.sessions.flatMap((s, i) => (inSessions[i] ? [s.a] : [])));
  const lo = o.since === undefined ? first : o.since - t0,
    hi = o.until === undefined ? Infinity : o.until - t0;
  const inTime = (t: number | null | undefined): t is number => t !== null && t !== undefined && t >= lo && t < hi;
  const mine = (s: number) => s >= 0 && inSessions[s];
  const counts = (s: number, t: number | null | undefined): t is number =>
    inTime(t) && !(s >= 0 && s === asker && t >= askedAt) && (every || mine(s));
  const madeBy = (s: number) => (mine(s) ? s : -1);
  const worked = new Set([
    ...(data.commits ?? []).flatMap((c) => (mine(c[4]) ? [(data.repos?.[c[1]] ?? "").toLowerCase()] : [])),
    ...(data.prs ?? []).flatMap((p) => (mine(p.s) ? [p.r.toLowerCase()] : [])),
  ]);
  // What git or GitHub did not answer is not known.
  const unread = new Set(data.unread ?? []);
  if (!unread.has("git"))
    for (const c of data.commits ?? [])
      if (counts(c[4], c[0])) units.push({ what: "commit", s: madeBy(c[4]), t: c[0] });
  if (!unread.has("github")) {
    for (const p of data.prs ?? []) {
      if (counts(p.s, p.a)) units.push({ what: "opened", s: madeBy(p.s), t: p.a });
      if (counts(p.s, p.m)) units.push({ what: "merged", s: madeBy(p.s), t: p.m });
    }
    for (const r of data.releases ?? [])
      if (inTime(r.t) && (every || worked.has(r.r.toLowerCase()))) units.push({ what: "release", s: -1, t: r.t });
  }

  const projectOf = (s: number) => data.projects[data.sessions[s].p] ?? "";
  const keyOf = (u: Unit): string | null => {
    switch (dim!) {
      case "project":
        return u.s >= 0 ? projectOf(u.s) : null;
      case "host":
        return u.s >= 0 ? (data.sessions[u.s].host ?? "claude") : null;
      case "day":
        return localDay(t0 + u.t);
      case "week":
        return isoWeek(t0 + u.t);
    }
  };
  const keys = dim ? units.map(keyOf) : [];

  /** The figures of the units at these indexes. */
  const figures = (at: number[], total: boolean): Figures => {
    const n: Record<What, number> = {
      turn: 0,
      prompt: 0,
      call: 0,
      failed: 0,
      subagent: 0,
      commit: 0,
      opened: 0,
      merged: 0,
      release: 0,
    };
    const sessions = new Set<number>();
    let worktime = 0,
      waiting = 0,
      requests = 0,
      tokens = 0,
      cost = 0,
      unknown = 0;
    for (const i of at) {
      const u = units[i];
      n[u.what] += 1;
      const turn = u.turn;
      if (!turn) continue;
      sessions.add(turn.s);
      worktime += Math.round(turn.agent * TENTHS);
      waiting += Math.round((turn.waits ?? 0) * TENTHS);
      requests += turn.requests ?? 0;
      tokens += turn.tokens ?? 0;
      cost += Math.round((turn.cost ?? 0) * BASIS);
      if (turn.cost === null || turn.tokens === null || turn.requests === null) unknown += 1;
    }
    return {
      ...(total && { projects: new Set([...sessions].map(projectOf)).size }),
      sessions: sessions.size,
      prompts: n.prompt,
      subagents: n.subagent,
      calls: n.call,
      failed: n.failed,
      worktime: worktime / TENTHS,
      waiting: waiting / TENTHS,
      requests,
      tokens,
      cost: cost / BASIS,
      ...(unknown && { unknown }),
      ...(!unread.has("git") && { commits: n.commit }),
      ...(!unread.has("github") && { prs: n.opened, merged: n.merged, releases: n.release }),
    };
  };
  const side = (at: number[]): Side => {
    if (!dim) return figures(at, true);
    const groups = new Map<string | null, number[]>();
    for (const i of at) {
      const l = groups.get(keys[i]);
      if (l) l.push(i);
      else groups.set(keys[i], [i]);
    }
    const rows = [...groups].map(([key, list]): [string | null, SummaryRow] => [
      key,
      { [dim]: key, ...figures(list, false) },
    ]);
    // Times in order; the others the most worktime first, none last.
    rows.sort(([x, a], [y, b]) =>
      x === null || y === null
        ? +(x === null) - +(y === null)
        : dim === "day" || dim === "week"
          ? x < y
            ? -1
            : 1
          : b.worktime - a.worktime || byName(x, y),
    );
    return { ...figures(at, true), rows: rows.map(([, row]) => row) };
  };
  const all = units.map((_, i) => i);
  const answer: SummaryAnswer = {
    scope: scopeAnswer(got, active.length, asking),
    window: {
      ...(o.since !== undefined && { since: stamp(o.since) }),
      ...(o.until !== undefined && { until: stamp(o.until) }),
    },
  };
  if (o.split === undefined) {
    const { rows, ...total } = side(all);
    answer.total = total;
    if (rows) answer.rows = rows;
    return answer;
  }
  const at = o.split - t0;
  answer.split = stamp(o.split);
  answer.before = side(all.filter((i) => units[i].t < at));
  answer.after = side(all.filter((i) => units[i].t >= at));
  return answer;
}
