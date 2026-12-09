// cost: what the model requests in a scope would cost at API list prices,
// by the kind of token they were billed for, and by who made them, where,
// when and on what model, so that an agent can say why some work cost what
// it did, and check it.
import { currentOf, inWindow, scopeAnswer, scoped, stamp } from "./access.ts";
import type { Scope, ScopeAnswer } from "./access.ts";
import { NotFound, discover, readAll, refOf } from "./discovery.ts";
import type { Missing } from "./discovery.ts";
import { costParts } from "./cost.ts";
import { ArgumentError } from "./errors.ts";
import { promptTurn, readPage } from "./page-source.ts";
import type { HostName, SourceRecord } from "./sources.ts";
import { localDay } from "./time.ts";
import { byName, currentTurn, holders, isoWeek, originals, pad } from "./work.ts";

/** What cost takes: whose requests; how to count them, `by` one or two of
 * COST_DIMS; a time to answer either side of; how many rows at most; and
 * where. */
export interface CostOptions extends Scope {
  who?: string;
  by?: readonly string[];
  split?: number;
  limit?: number;
}

/** What requests are counted by. */
export const COST_DIMS = ["who", "agent", "session", "turn", "model", "project", "day", "week", "hour"] as const;
export type CostDim = (typeof COST_DIMS)[number];
const TIMES = new Set<CostDim>(["day", "week", "hour"]);

/** The kinds of token a request is billed for: input neither read from the
 * cache nor written to it, written to it for five minutes or for an hour,
 * read from it, and output. */
const KINDS = ["input", "cacheWrite", "cacheWrite1h", "cacheRead", "output"] as const;
type Kind = (typeof KINDS)[number];

/** What some requests cost: how many; their cost, in US dollars at API list
 * prices, and each kind's, with their web searches'; their tokens of each
 * kind; the mean and the largest context they sent, in tokens; how many
 * agents made them, the sessions' own and their subagents; and what the
 * first request of each of those agents cost, its fresh start, where it is
 * among them; and of the output, the reasoning, where the hosts say how
 * much. Kinds with no tokens are left out. Of a page, which holds
 * each turn's figures and no single request: no mean context, nor agents,
 * nor fresh starts, but what the subagents' requests cost of it. */
export interface CostTotals {
  requests: number;
  cost: number;
  costs: Partial<Record<Kind | "webSearch", number>>;
  tokens: Partial<Record<Kind, number>>;
  reasoning?: number;
  context: { mean?: number; max: number };
  agents?: number;
  fresh?: number;
  subagents?: number;
}

/** The requests of one value of each dimension counted by. */
export type CostRow = { [d in CostDim]?: string } & CostTotals;

/** One side of a split: its sessions, totals and rows. */
export interface CostSide extends CostTotals {
  sessions: number;
  rows: CostRow[];
  more?: number;
}

/** What cost answers: where it looked, its sessions and totals, and the rows
 * counted, the costliest first; or, split, each side's; the models with no
 * price, by how many requests they made, which count no cost. */
export interface CostAnswer {
  scope: ScopeAnswer;
  total?: CostTotals & { sessions: number };
  rows?: CostRow[];
  more?: number;
  split?: string;
  before?: CostSide;
  after?: CostSide;
  unpriced?: Record<string, number>;
  unreadable?: number;
}

/** A model request, its counts the largest of its parts'. */
interface Req {
  host: HostName;
  session: string;
  holder: string;
  agent: string;
  turn: string | null;
  t: number;
  model: string;
  i: number;
  o: number;
  cr: number;
  cw: number;
  cw1h: number;
  web: number;
  re: number;
  fast: boolean;
}

/** The requests in a scope, priced by kind, and counted by who made them,
 * by default, or by the dimensions asked for, the costliest first; either
 * side of `split`. */
export function cost(o: CostOptions): CostAnswer | Missing {
  const who = o.who === undefined ? null : o.who.trim().toLowerCase();
  if (who !== null && who !== "agent" && who !== "subagent")
    throw new ArgumentError(`takes agent or subagent, not ${JSON.stringify(o.who)}`, "who");
  const by = (o.by ?? [])
    .flatMap((b) => b.split(","))
    .map((b) => b.trim().toLowerCase())
    .filter(Boolean);
  for (const b of by)
    if (!(COST_DIMS as readonly string[]).includes(b))
      throw new ArgumentError(`takes ${COST_DIMS.join(", ")}, not ${JSON.stringify(b)}`, "by");
  if (by.length > 2) throw new ArgumentError("takes one or two of them", "by");
  const limit = o.limit ?? 20;
  const inTime = (t: number) => (o.since === undefined || t >= o.since) && (o.until === undefined || t < o.until);
  if (o.page) {
    // A page holds each turn's usage, not each request's.
    const perRequest = by.find((b) => !(PAGE_DIMS as readonly string[]).includes(b));
    if (perRequest || who !== null)
      throw new ArgumentError(
        perRequest
          ? `takes ${PAGE_DIMS.join(", ")} with a page, which holds each turn's usage, not each request's`
          : "is not taken with a page, which holds each turn's usage, not each request's",
        perRequest ? "by" : "who",
      );
    return pageCost(o, (by.length ? by : ["turn"]) as CostDim[], limit, inTime);
  }
  const dims = (by.length ? by : ["who"]) as CostDim[];

  const found = discover(o);
  const present = new Set(found.map((s) => s.id));
  const hostOf = new Map(found.map((s) => [s.id, s.host]));
  const original = originals(present, holders(found));
  const asking = currentTurn(o);
  const reqs = new Map<string, Req>();
  const onRecord = (r: SourceRecord) => {
    const holder = original(r);
    if (holder === null) return;
    asking.see(r);
    if (r.type !== "usage" || r.t === null) return;
    const host = hostOf.get(holder) ?? "claude";
    // A response written in parts counts the largest of each.
    const id = `${host}\0${r.response ?? `${r.locator}:${r.line}`}`;
    const old = reqs.get(id);
    if (old) {
      old.i = Math.max(old.i, r.input);
      old.o = Math.max(old.o, r.output);
      old.cr = Math.max(old.cr, r.cacheRead);
      old.cw = Math.max(old.cw, r.cacheWrite);
      old.cw1h = Math.max(old.cw1h, r.cacheWrite1h);
      old.web = Math.max(old.web, r.webSearches);
      old.re = Math.max(old.re, r.reasoning);
      old.fast ||= r.fast;
      return;
    }
    reqs.set(id, {
      host,
      session: r.session,
      holder,
      agent: r.agent,
      turn: r.turn,
      t: r.t,
      model: r.model ?? "",
      i: r.input,
      o: r.output,
      cr: r.cacheRead,
      cw: r.cacheWrite,
      cw1h: r.cacheWrite1h,
      web: r.webSearches,
      re: r.reasoning,
      fast: r.fast,
    });
  };
  try {
    const got = scoped(o, (sources, want) => readAll(sources, onRecord, () => want), found);
    const ids = new Set(got.sessions.map((s) => s.id));
    // Each agent's first request, wherever the scope's window starts: a
    // request is a fresh start only if it is the first its agent made.
    const agentOf = (q: Req) => refOf(q.host, q.session, q.agent);
    const first = new Map<string, Req>();
    for (const q of reqs.values()) {
      const k = agentOf(q),
        f = first.get(k);
      if (!f || q.t < f.t) first.set(k, q);
    }
    const kept = [...reqs.values()].filter(
      (q) =>
        ids.has(q.holder) &&
        inTime(q.t) &&
        !asking.asks(q.holder, q.t) &&
        (who === null || (who === "agent") === (q.agent === "")),
    );
    const unpriced: Record<string, number> = {};
    for (const q of kept)
      if (q.model && !q.model.startsWith("<") && !costParts(q.model, 0, 0, 0, 0, 0, 0, false))
        unpriced[q.model] = (unpriced[q.model] ?? 0) + 1;
    const project = (sid: string) => got.known.get(sid)?.project ?? "";
    const keyOf = (d: CostDim, q: Req): string => {
      switch (d) {
        case "who":
          return q.agent === "" ? "agent" : "subagent";
        case "agent":
          return agentOf(q);
        case "session":
          return refOf(q.host, q.holder);
        case "turn":
          return refOf(q.host, q.session, q.agent, q.turn ?? "");
        case "model":
          return q.model;
        case "project":
          return project(q.holder);
        case "day":
          return localDay(q.t);
        case "hour":
          return `${localDay(q.t)}T${pad(new Date(q.t * 1000).getHours())}`;
        case "week":
          return isoWeek(q.t);
      }
    };
    const isFirst = (q: Req) => first.get(agentOf(q)) === q;
    const current = currentOf(o, got.sessions);
    const unreadable = new Set(got.failed.map((f) => f.source.id)).size;
    const base = {
      scope: scopeAnswer(got, got.sessions.filter((s) => inWindow(s, o)).length, current),
      ...(Object.keys(unpriced).length && { unpriced }),
      ...(unreadable && { unreadable }),
    };
    const side = (list: Req[]) => {
      const { rows, more } = rowsOf(list, dims, limit, keyOf, (l) => totalsOf(l, agentOf, isFirst));
      return {
        sessions: new Set(list.map((q) => q.holder)).size,
        ...totalsOf(list, agentOf, isFirst),
        rows,
        ...(more && { more }),
      };
    };
    if (o.split !== undefined) {
      const at = o.split;
      return {
        ...base,
        split: stamp(at),
        before: side(kept.filter((q) => q.t < at)),
        after: side(kept.filter((q) => q.t >= at)),
      };
    }
    const { sessions, rows, more, ...total } = side(kept);
    return { ...base, total: { sessions, ...total }, rows, ...(more && { more }) };
  } catch (e) {
    if (e instanceof NotFound) return e.missing;
    throw e;
  }
}

const cents = (x: number) => Math.round(x * 100) / 100;

/** What some requests cost, by kind, and who made them. */
function totalsOf(list: Req[], agentOf: (q: Req) => string, isFirst: (q: Req) => boolean): CostTotals {
  const tokens: Record<Kind, number> = { input: 0, cacheWrite: 0, cacheWrite1h: 0, cacheRead: 0, output: 0 };
  const costs: Record<Kind | "webSearch", number> = { ...tokens, webSearch: 0 };
  let ctx = 0,
    max = 0,
    fresh = 0,
    firsts = 0,
    webs = 0,
    reasoning = 0;
  const agents = new Set<string>();
  for (const q of list) {
    tokens.input += q.i;
    tokens.cacheWrite += q.cw - q.cw1h;
    tokens.cacheWrite1h += q.cw1h;
    tokens.cacheRead += q.cr;
    tokens.output += q.o;
    webs += q.web;
    reasoning += q.re;
    const sent = q.i + q.cr + q.cw;
    ctx += sent;
    if (sent > max) max = sent;
    agents.add(agentOf(q));
    const c = costParts(q.model, q.i, q.o, q.cr, q.cw, q.cw1h, q.web, q.fast);
    if (c) for (const k of [...KINDS, "webSearch"] as const) costs[k] += c[k];
    if (isFirst(q)) {
      firsts++;
      if (c) fresh += c.input + c.cacheWrite + c.cacheWrite1h + c.cacheRead + c.output + c.webSearch;
    }
  }
  const total = KINDS.reduce((n, k) => n + costs[k], costs.webSearch);
  const kept = <T extends string>(o: Record<T, number>, has: (k: T) => boolean) =>
    Object.fromEntries(Object.entries<number>(o).filter(([k]) => has(k as T))) as Partial<Record<T, number>>;
  return {
    requests: list.length,
    cost: cents(total),
    costs: kept(
      Object.fromEntries(Object.entries(costs).map(([k, v]) => [k, cents(v)])) as Record<Kind | "webSearch", number>,
      (k) => (k === "webSearch" ? webs > 0 : tokens[k] > 0),
    ),
    tokens: kept(tokens, (k) => tokens[k] > 0),
    ...(reasoning && { reasoning }),
    context: { mean: list.length ? Math.round(ctx / list.length) : 0, max },
    agents: agents.size,
    ...(firsts && { fresh: cents(fresh) }),
  };
}

/** The requests, or a page's turns, counted by each value of `dims`: times
 * in order, the others by what each cost, the most first. */
function rowsOf<T>(
  list: T[],
  dims: CostDim[],
  limit: number,
  keyOf: (d: CostDim, q: T) => string,
  totals: (list: T[]) => CostTotals,
): { rows: CostRow[]; more: number } {
  const groups = new Map<string, { keys: string[]; list: T[] }>();
  for (const q of list) {
    const keys = dims.map((d) => keyOf(d, q));
    const k = keys.join("\0");
    let g = groups.get(k);
    if (!g) groups.set(k, (g = { keys, list: [] }));
    g.list.push(q);
  }
  const rows = [...groups.values()].map(({ keys, list }) => {
    const row: CostRow = { ...totals(list) };
    return { keys, row: Object.assign(Object.fromEntries(dims.map((d, i) => [d, keys[i]])), row) as CostRow };
  });
  // What each value of each dimension cost in all, to order by.
  const sizes = dims.map(() => new Map<string, number>());
  for (const r of rows) r.keys.forEach((k, i) => sizes[i].set(k, (sizes[i].get(k) ?? 0) + r.row.cost));
  rows.sort((a, b) => {
    for (const [i, d] of dims.entries()) {
      const x = a.keys[i],
        y = b.keys[i];
      if (x === y) continue;
      if (TIMES.has(d)) return x < y ? -1 : 1;
      return sizes[i].get(y)! - sizes[i].get(x)! || byName(x, y);
    }
    return 0;
  });
  return { rows: rows.slice(0, limit).map((r) => r.row), more: Math.max(0, rows.length - limit) };
}

/** What a page's turns are counted by: all but who made each request and
 * with which model, as a turn's usage is one, whoever made its requests. */
const PAGE_DIMS = COST_DIMS.filter((d) => d !== "who" && d !== "agent" && d !== "model");

/** A page's turn, as cost counts it: its figures, as the page holds them. */
interface PageTurn {
  session: string;
  turn: string;
  project: string;
  t: number;
  model: string;
  requests: number;
  cost: number;
  sub: number;
  costs: [input: number, cacheWrite: number, cacheRead: number, output: number];
  tokens: [input: number, output: number, cacheRead: number, cacheWrite: number, reasoning: number];
  context: number;
}

/** What a page's turns cost, from each turn's figures, counted by `dims`,
 * the costliest first. */
function pageCost(
  o: CostOptions,
  dims: CostDim[],
  limit: number,
  inTime: (t: number) => boolean,
): CostAnswer | Missing {
  try {
    const page = readPage(o.page!);
    const got = scoped(o, (sources) =>
      readAll(
        sources,
        () => {},
        () => false,
      ),
    );
    const d = page.data;
    const inScope = new Set(got.sessions.map((s) => s.id));
    const turns: PageTurn[] = [];
    d.prompts.forEach((p, k) => {
      const src = page.sources[p.s];
      if (!inScope.has(src.id) || !inTime(d.t0 + p.t) || !p.tk[4]) return;
      turns.push({
        session: refOf(src.host, src.id),
        turn: refOf(src.host, src.id, "", promptTurn(page.data, k)),
        project: d.projects[d.sessions[p.s].p] ?? "",
        t: d.t0 + p.t,
        model: p.m,
        requests: p.tk[4],
        cost: p.c,
        sub: p.sc ?? 0,
        costs: p.ck ?? [0, 0, 0, 0],
        tokens: [p.tk[0], p.tk[1], p.tk[2], p.tk[3], p.tk[5] ?? 0],
        context: p.cx ?? 0,
      });
    });
    const keyOf = (dim: CostDim, x: PageTurn): string => {
      switch (dim) {
        case "session":
          return x.session;
        case "turn":
          return x.turn;
        case "model":
          return x.model;
        case "project":
          return x.project;
        case "day":
          return localDay(x.t);
        case "hour":
          return `${localDay(x.t)}T${pad(new Date(x.t * 1000).getHours())}`;
        case "week":
          return isoWeek(x.t);
        default:
          return "";
      }
    };
    const totals = (list: PageTurn[]): CostTotals => {
      const sum = (f: (x: PageTurn) => number) => list.reduce((n, x) => n + f(x), 0);
      const tokens: Partial<Record<Kind, number>> = {};
      const costs: Partial<Record<Kind | "webSearch", number>> = {};
      const kinds: [Kind, number, number][] = [
        ["input", 0, 0],
        ["cacheWrite", 3, 1],
        ["cacheRead", 2, 2],
        ["output", 1, 3],
      ];
      for (const [k, ti, ci] of kinds) {
        const n = sum((x) => x.tokens[ti]);
        if (n) [tokens[k], costs[k]] = [n, cents(sum((x) => x.costs[ci]))];
      }
      const sub = cents(sum((x) => x.sub));
      const cost = cents(sum((x) => x.cost));
      const reasoning = sum((x) => x.tokens[4]);
      // A turn's cost beyond its tokens' is its web searches'.
      const web = cents(cost - Object.values(costs).reduce((n, c) => n + c, 0));
      if (web > 0) costs.webSearch = web;
      return {
        requests: sum((x) => x.requests),
        cost,
        costs,
        tokens,
        ...(reasoning && { reasoning }),
        context: { max: Math.max(0, ...list.map((x) => x.context)) },
        ...(sub && { subagents: sub }),
      };
    };
    const side = (list: PageTurn[]) => {
      const { rows, more } = rowsOf(list, dims, limit, keyOf, totals);
      return {
        sessions: new Set(list.map((x) => x.session)).size,
        ...totals(list),
        rows,
        ...(more && { more }),
      };
    };
    const base = { scope: scopeAnswer(got, got.sessions.filter((s) => inWindow(s, o)).length, undefined) };
    if (o.split !== undefined) {
      const at = o.split;
      return {
        ...base,
        split: stamp(at),
        before: side(turns.filter((x) => x.t < at)),
        after: side(turns.filter((x) => x.t >= at)),
      };
    }
    const { sessions, rows, more, ...total } = side(turns);
    return { ...base, total: { sessions, ...total }, rows, ...(more && { more }) };
  } catch (e) {
    if (e instanceof NotFound) return e.missing;
    throw e;
  }
}
