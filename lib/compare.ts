// compare: two ways of working side by side, by what one unit of their work
// took. The groups are the sessions two filters keep, or the work either
// side of a time; the units, a person's turns and the merged pull requests.
// See comparison.ts, which the page runs too.
import { currentOf, inWindow, scopeAnswer, scoped, stamp } from "./access.ts";
import type { Found, InScope, Scope, ScopeAnswer } from "./access.ts";
import { sessionsData } from "./build/sessions-data.ts";
import { TURN_SHARES, compare as compareData } from "./comparison.ts";
import { priced } from "./cost.ts";
import { priceRowOf } from "./data-rules.ts";
import type { Both, Comparison, GroupFacts, Keeps, Lasting, Middle } from "./comparison.ts";
import type { PageData } from "./data.ts";
import { NotFound, readAll } from "./discovery.ts";
import type { Missing } from "./discovery.ts";
import type { FilterData } from "./filter.ts";
import { ArgumentError } from "./errors.ts";
import { FilterError, facetsOf, parseFilter, passes } from "./filter.ts";
import { githubUser } from "./forges.ts";
import { authorPattern } from "./git.ts";
import { quietly } from "./log.ts";
import { shortId } from "./sources.ts";
import { readPage } from "./page-source.ts";
import { roundTo } from "./text.ts";
import type { Plugin } from "./types.ts";

/** What compare takes: where to look, as the other commands, and the two
 * groups: `group` and `against`, two filters, the second the sessions the
 * first leaves by default; or `split`, a time, the work before it and the
 * work after. */
export interface CompareOptions extends Scope {
  group?: string;
  against?: string;
  split?: number;
  plugins?: Plugin[];
}

/** A measure of a group: how many units it counts, their median or the
 * share that have it, and its 95% interval from 6 units on; null for none. */
type Figure = ({ n: number; interval?: [low: number, high: number] } & ({ median: number } | { share: number })) | null;

/** One measure of both groups, and whether their intervals share no value. */
type Pair = { a: Figure; b: Figure; apart?: true };

/** A group as the answer names it: what keeps it, its sessions, person's
 * turns and merged pull requests, the hosts, models and projects of its
 * turns with their shares, and of its pull requests how many have run their
 * 14 days and lasted. */
interface Group extends Omit<GroupFacts, "hosts" | "models" | "projects" | "lasting"> {
  keeps: string;
  hosts: Record<string, number>;
  models: Record<string, number>;
  projects: Record<string, number>;
  lasted?: Lasting;
}

/** What compare answers: where it looked, its two groups, and each measure
 * of a person's turn and of a merged pull request, in both. */
export interface CompareAnswer {
  scope: ScopeAnswer;
  window: { since?: string; until?: string };
  groups: [Group, Group];
  turn: Record<string, Pair>;
  pr?: Record<string, Pair>;
}

/** A filter given for a group, read. */
function groupFilter(text: string, arg: string) {
  if (!text.trim()) throw new ArgumentError("takes a filter, such as host:codex or subagents:>0", arg);
  try {
    return parseFilter(text);
  } catch (e) {
    if (e instanceof FilterError) throw new ArgumentError(e.message, arg);
    throw e;
  }
}

// How each measure is rounded: dollars to the tenth of a cent, shares to
// the hundredth, tokens whole, the others to a tenth.
const DECIMALS: Record<string, number> = { cost: 3, size: 3, cached: 2, tokens: 0, context: 0 };
const figureOf = (m: Middle | null, k: string): Figure => {
  if (!m) return null;
  const share = k in TURN_SHARES,
    r = (x: number) => roundTo(x, share ? 2 : (DECIMALS[k] ?? 1));
  return {
    n: m.n,
    ...(share ? { share: r(m.mid) } : { median: r(m.mid) }),
    ...(m.low !== null && m.high !== null && { interval: [r(m.low), r(m.high)] as [number, number] }),
  };
};
const pairs = (of: Record<string, Both>): Record<string, Pair> =>
  Object.fromEntries(
    Object.entries(of).map(([k, b]) => [
      k,
      { a: figureOf(b.a, k), b: figureOf(b.b, k), ...(b.apart && { apart: true as const }) },
    ]),
  );

/** The work of a scope, as compare and summary read it: its sessions read,
 * those active in its time, and their data, whole, with the person's commits
 * and pull requests in their repositories, a page's own with `--page`;
 * `effort` adds what each pull request took; `whole` reads git in every
 * folder of the scope's sessions and keeps every pull request of the
 * person, in a repository with no checkout too, as summary counts them.
 * Then the time the figures were taken, in the data's time; whether a
 * session's work at a time is in scope; the asking session, and whether a
 * session's work at a time is in its current turn; the models with a price;
 * and the time asked for, as an answer says it. The data's `unread` says
 * what of git and GitHub this machine did not read whole. */
export function scopeWork(
  o: Scope & { plugins?: Plugin[] },
  effort: boolean,
  whole = false,
):
  | { missing: Missing }
  | {
      got: InScope;
      active: Found[];
      data: FilterData & Partial<Pick<PageData, "built" | "span">>;
      now: number;
      inSessions: boolean[];
      inScope: (s: number, t: number) => boolean;
      asking: Found | undefined;
      current: (s: number, t: number) => boolean;
      priced: (model: string) => boolean;
      window: { since?: string; until?: string };
    } {
  let got;
  try {
    got = scoped(o, (sources) => readAll(sources, null, () => false, { lean: true }), undefined, o.plugins);
  } catch (e) {
    if (e instanceof NotFound) return { missing: e.missing };
    throw e;
  }
  const active = got.sessions.filter((s) => inWindow(s, o));
  // The sessions whole, so that a turn across an end of the time asked for
  // keeps all it took, and up to now, so that a pull request opened after
  // them is theirs too: the time asked for keeps turns by their start, and
  // pull requests by their merge, so none merged before it is read.
  const window = [null, Date.now() / 1000] as const;
  const dir = o.cwd ?? process.cwd();
  const data: FilterData & Partial<Pick<PageData, "built" | "span">> =
    o.page !== undefined
      ? readPage(o.page).data
      : quietly(() => {
          const github = githubUser();
          const page = { sessions: new Set(active.map((s) => s.id)), window, id: "", ...(github && { github }) };
          return sessionsData(
            page.sessions,
            [...window],
            o.plugins ?? [],
            {
              session: false,
              page,
              since: "",
              me: authorPattern({}, dir, true),
              plugins: o.plugins ?? [],
              ghUser: page.github,
              gitlabHost: undefined,
              github: true,
              refresh: false,
              dir,
              window: [o.since ?? null, null],
              ...(whole && { cwds: got.sessions.flatMap((s) => [...s.cwds]), allRepos: true }),
            },
            effort,
            o.records,
            o.reads?.checks,
          );
        });
  // When the figures were taken, in the data's time: what lasted is told
  // from it. A page's build, or for an export the end of its span; else now.
  const now = data.built
    ? Date.parse(data.built) / 1000 - data.t0
    : data.span
      ? data.span[1]
      : Date.now() / 1000 - data.t0;
  // The work in scope: its sessions', in its time. A page holds more.
  const ids = new Set(active.map((s) => `${s.host}:${s.id}`)),
    shortIds = new Set(active.map((s) => `${s.host}:${shortId(s.host, s.id)}`));
  const inSessions = data.sessions.map((s) => {
    const host = s.host ?? "claude";
    return ids.has(`${host}:${s.id}`) || (!!s.uid && ids.has(`${host}:${s.uid}`)) || shortIds.has(`${host}:${s.id}`);
  });
  const lo = o.since === undefined ? -Infinity : o.since - data.t0,
    hi = o.until === undefined ? Infinity : o.until - data.t0;
  const inScope = (s: number, t: number) => inSessions[s] && t >= lo && t < hi;
  // The asking session's current turn has not ended: from its last prompt
  // that a person sent.
  const asking = currentOf(o, got.sessions),
    asker = asking ? data.sessions.findIndex((s) => s.id === asking.id || s.uid === asking.id) : -1,
    askedAt = Math.max(-Infinity, ...data.prompts.filter((p) => p.s === asker && p.k <= 2).map((p) => p.t));
  const prices = "prices" in data ? (data as PageData).prices : undefined;
  return {
    got,
    active,
    data,
    now,
    inSessions,
    inScope,
    asking,
    current: (s, t) => s >= 0 && s === asker && t >= askedAt,
    // A page's costs rest on the prices it was built with.
    priced: prices ? (m) => !!priceRowOf(prices.rows, m) : priced,
    window: {
      ...(o.since !== undefined && { since: stamp(o.since) }),
      ...(o.until !== undefined && { until: stamp(o.until) }),
    },
  };
}

/** Two groups of work compared, by their person's turns and their merged
 * pull requests. */
export function compare(o: CompareOptions): CompareAnswer | Missing {
  if (o.against !== undefined && o.group === undefined)
    throw new ArgumentError("is compared with a first group: give --group too", "against");
  if (o.group !== undefined && o.split !== undefined)
    throw new ArgumentError("each make the groups: give one", "group", "split");
  if (o.group === undefined && o.split === undefined)
    throw new ArgumentError("makes the groups: give it a filter, such as host:codex, or give --split a time", "group");
  const fa = o.group !== undefined ? groupFilter(o.group, "group") : null,
    fb = o.against !== undefined ? groupFilter(o.against, "against") : null;
  const work = scopeWork(o, true);
  if ("missing" in work) return work.missing;
  const { got, active, data, now, inScope, asking, current, priced, window } = work;
  const facets = facetsOf(data);
  let a: Keeps, b: Keeps;
  if (fa) {
    const first = (s: number) => passes(fa, facets[s]);
    a = first;
    b = fb ? (s: number) => passes(fb, facets[s]) : (s: number) => !first(s);
  } else {
    const at = o.split! - data.t0;
    a = (_: number, t: number) => t < at;
    b = (_: number, t: number) => t >= at;
  }
  const c: Comparison = compareData(
    data,
    (s, t) => inScope(s, t) && a(s, t),
    (s, t) => inScope(s, t) && b(s, t),
    now,
    priced,
    current,
  );
  const named = (g: GroupFacts, keeps: string): Group => ({
    keeps,
    sessions: g.sessions,
    turns: g.turns,
    prs: g.prs,
    hosts: Object.fromEntries(g.hosts),
    models: Object.fromEntries(g.models),
    projects: Object.fromEntries(g.projects),
    ...(g.prs && { lasted: g.lasting }),
  });
  const keeps = fa
    ? [o.group!, o.against ?? `NOT (${o.group})`]
    : [`before ${stamp(o.split!)}`, `from ${stamp(o.split!)}`];
  const anyPr = c.groups.some((g) => g.prs > 0);
  return {
    scope: scopeAnswer(got, active.length, asking),
    window,
    groups: [named(c.groups[0], keeps[0]), named(c.groups[1], keeps[1])],
    turn: pairs(c.turn),
    ...(anyPr && { pr: pairs(c.pr) }),
  };
}
