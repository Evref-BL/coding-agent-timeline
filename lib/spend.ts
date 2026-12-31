// cost: what the model requests in a scope would cost at API list prices,
// by the kind of token they were billed for, and by who made them, where,
// when and on what model, or one by one, so that an agent can say why some
// work cost what it did, and check it.
import {
  currentTurn,
  Firsts,
  isPrompt,
  inTimeOf,
  inWindow,
  isMissing,
  orMissing,
  parseRef,
  partOf,
  readingOf,
  resolve,
  scopeAnswer,
  scopeOf,
  scoped,
  stamp,
  unreadableOf,
} from "./access.ts";
import type { InScope, Scope, ScopeAnswer } from "./access.ts";
import { discover, readAll, refOf } from "./discovery.ts";
import type { Missing, Place } from "./discovery.ts";
import { AGENTS } from "./calls.ts";
import { costParts, priced } from "./cost.ts";
import { priceRowOf } from "./data-rules.ts";
import { ArgumentError, BuildError, listArg, oneOf } from "./errors.ts";
import { agentIdsOf, promptTurn, readPage } from "./page-source.ts";
import type { PageRead } from "./page-source.ts";
import type { AgentRequest, Request } from "./data.ts";
import { madeUp, responseName } from "./sources.ts";
import type { HostName, MessageKind, SourceRecord, UsageRecord } from "./sources.ts";
import { secretsRedactor } from "./redact.ts";
import { cut, oneLine, roundTo } from "./text.ts";
import { isoWeek, localDay, localHour, localZone } from "./time.ts";
import { rowsOf } from "./rows.ts";
import type { Rows } from "./rows.ts";

/** What cost takes: whose requests; which a window holds, `basis`, one of
 * COST_BASES; how to count them, `by` one or two of COST_DIMS, and in what
 * order, one of COST_ORDERS; a session's, a subagent's or a turn's
 * requests alone, `of`; a time to answer either side of; how many rows at
 * most; and where. */
export interface CostOptions extends Scope {
  who?: string;
  /** The requests that read these first, of TRIGGERS, alone. */
  triggers?: readonly string[];
  basis?: string;
  prefix?: number;
  by?: readonly string[];
  order?: string;
  of?: string;
  split?: number;
  limit?: number;
}

/** What requests are counted by: one or two of these; `request` alone,
 * which lists them one by one. */
export const COST_DIMS = [
  "who",
  "agent",
  "session",
  "turn",
  "prompt",
  "model",
  "effort",
  "project",
  "day",
  "week",
  "hour",
  "trigger",
  "request",
] as const;

/** What a request read since its agent's previous one, in its transcript:
 * of all it read, the first kind of this list. A person's prompt, another
 * session's message, a notification of background work, a subagent's first
 * instruction or a later one, a compaction's summary, a call's result about
 * a subagent or another's, what the host gave alone; or nothing. */
export const TRIGGERS = [
  "prompt",
  "peer",
  "notification",
  "task",
  "follow-up",
  "compaction",
  "subagent",
  "tool",
  "context",
  "none",
] as const;
type Trigger = (typeof TRIGGERS)[number];

/** The trigger a message reads as; a task's is task or follow-up. */
const MESSAGE_TRIGGERS: Partial<Record<MessageKind, Trigger>> = {
  human: "prompt",
  command: "prompt",
  shell: "prompt",
  output: "prompt",
  peer: "peer",
  notification: "notification",
  task: "task",
  summary: "compaction",
  context: "context",
  interruption: "context",
};

/** The tools whose calls are about a subagent: start it, send it a
 * message, wait for it or close it. These are the agents' tools but
 * TaskStop and TaskOutput, which act on any background task, a shell's too. */
const ABOUT_SUBAGENTS = new Set([...AGENTS].filter((n) => n !== "TaskStop" && n !== "TaskOutput"));

/** The hosts that write a request's usage after its response, as Codex
 * does: a call's result written before it is part of that response, as a
 * web search the model ran. */
export const USAGE_AFTER: ReadonlySet<HostName> = new Set(["codex"]);
export type CostDim = (typeof COST_DIMS)[number];
const TIMES = new Set<CostDim>(["day", "week", "hour"]);

/** Which requests a window holds: those made in it, at the first time each
 * was recorded; or those of the turns started in it, wherever they fall. */
export const COST_BASES = ["requests", "turns"] as const;
type Basis = (typeof COST_BASES)[number];

/** What rows are ranked by, the most first: what they cost, how many
 * requests, their tokens of all kinds or of one, the largest context; or
 * the earliest first. Times counted by keep their order. */
export const COST_ORDERS = [
  "cost",
  "time",
  "requests",
  "tokens",
  "input",
  "cacheRead",
  "cacheWrite",
  "cacheWrite1h",
  "output",
  "context",
] as const;
type Order = (typeof COST_ORDERS)[number];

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
 * among them; of the output, the reasoning, where the hosts say how much;
 * and how many were made on a model with no price, whose tokens count and
 * whose cost is not known. Kinds with no tokens are left out. Of a page's
 * turns: no mean context, nor agents, nor fresh starts, but what the
 * subagents' requests cost of it; of a page's requests: no costs by kind,
 * nor reasoning, nor fresh starts. */
export interface CostTotals {
  requests: number;
  cost: number;
  costs?: Partial<Record<Kind | "webSearch", number>>;
  tokens: Partial<Record<Kind, number>>;
  reasoning?: number;
  context: { mean?: number; max: number };
  agents?: number;
  fresh?: number;
  subagents?: number;
  noPrice?: number;
  /** Of them, those the timeline estimated, compactions' requests that their
   * transcripts do not count, and what those cost. */
  estimated?: { requests: number; cost: number };
}

/** The requests of one value of each dimension counted by. */
export type CostRow = { [d in Exclude<CostDim, "request">]?: string } & CostTotals & {
    title?: string;
    ref?: string;
  };

/** One request: a reference that `show` opens, its response's id as its
 * host wrote it, its turn, and its subagent where a subagent made it; when
 * it was made, what it read before, with the reference of the last record
 * of its trigger, the seconds since its agent's previous request and the
 * failed requests between; on what model; what it cost, by kind, its
 * tokens and the context it sent; whether its model has no price, whether
 * it was its agent's first, and whether the timeline estimated it. */
export interface RequestRow {
  request: string;
  response?: string;
  turn: string;
  agent?: string;
  t: string;
  trigger?: Trigger;
  after?: string;
  gap?: number;
  retries?: number;
  model?: string;
  /** How hard its model was asked to reason, where the host says. */
  effort?: string;
  cost: number;
  costs?: Partial<Record<Kind | "webSearch", number>>;
  tokens: Partial<Record<Kind, number>>;
  reasoning?: number;
  context: number;
  noPrice?: true;
  fresh?: true;
  estimated?: true;
}

/** What the rows a limit leaves out hold in all: their requests, their
 * cost, and their tokens of every kind. */
export interface CostRest {
  requests: number;
  cost: number;
  tokens: number;
}

/** One side of a split: its sessions, totals and rows: CostRow, or
 * RequestRow by request. */
export interface CostSide<R = CostRow> extends CostTotals {
  sessions: number;
  rows: R[];
  more?: number;
  rest?: CostRest;
}

/** The window an answer counts: which requests it holds, the time zone of
 * its days and hours, and its ends, the end left out. */
export interface CostWindow {
  basis: Basis;
  zone: string;
  since?: string;
  until?: string;
}

/** What cost answers: where it looked and in what window, its sessions and
 * totals, and the rows counted, the costliest first, with what the rows
 * left out hold; or, split, each side's; the models with no price, by how
 * many requests they made, which count no cost; and the transcripts that
 * could not be read. */
export interface CostAnswer<R = CostRow> {
  scope: ScopeAnswer;
  window: CostWindow;
  total?: CostTotals & { sessions: number };
  rows?: R[];
  more?: number;
  rest?: CostRest;
  split?: string;
  before?: CostSide<R>;
  after?: CostSide<R>;
  unpriced?: Record<string, number>;
  unreadable?: number;
}

/** A model request, its counts the largest of its parts': its response's
 * id and the first message of it, when its turn started, and what it read
 * before: its trigger, the reference of the trigger's last record, the
 * seconds since its agent's previous request, and the failed requests. A
 * page's request has no model, nor trigger: what it cost is the page's,
 * null where its model had no price, and its message is the record its
 * reference opens. */
export interface Req {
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
  /** How hard its model was asked to reason, where the host says. */
  effort?: string;
  fast: boolean;
  response: string | null;
  msg: string | null;
  start: number | null;
  trigger: Trigger | null;
  after: string | null;
  gap: number | null;
  retries: number;
  price?: number | null;
  /** Whether the timeline estimated it. */
  estimated?: boolean;
}

/** What an agent's records held since its previous request: the triggers
 * read, the reference of each one's last record, the failed requests, the
 * calls made; when its previous request was made, and how many it made;
 * and whether they are copies, which a session's own records do not go on
 * from. */
interface Since {
  read: Map<Trigger, string | null>;
  retries: number;
  calls: Set<string>;
  prev: number | null;
  made: number;
  copied: boolean;
  /** The response id of the request that makes the last compaction's
   * summary, until it is made. */
  compacting?: string | null;
}

/** What `--of` names, found: a session, and its subagent or its turn, by
 * the ids its records give them. */
interface Of {
  host: HostName;
  session: string;
  agent?: string;
  turn?: string;
}

/** What a reference `--of` takes names, as `resolve` finds it in the chosen
 * source; why it cannot be found; or an ArgumentError for what is no
 * session, subagent or turn. A turn may be named by its prompt. */
function ofRef(given: string, place: Place): Of | Missing {
  const takes = "takes a session's, a subagent's or a turn's reference, such as claude:<session id>/<turn id>";
  let r;
  try {
    r = resolve(given, place);
  } catch (e) {
    if (e instanceof BuildError) throw new ArgumentError(`${takes}, not ${JSON.stringify(given)}`, "of");
    throw e;
  }
  if (isMissing(r)) return r;
  const ref = parseRef(r.ref);
  if (r.type === "session") return { host: ref.host, session: ref.session };
  if (r.type === "subagent") return { host: ref.host, session: ref.session, agent: ref.rest[0] };
  if (r.type === "turn") return { host: ref.host, session: ref.session, turn: parseRef(r.turn ?? r.ref).rest.at(-1) };
  throw new ArgumentError(`${takes}, not a ${r.type}'s${r.turn ? `: its turn is ${r.turn}` : ""}`, "of");
}

/** Whether a model is one with no price: a model's name no price matches,
 * not a host's mark such as <synthetic>. */
const noPriceOf = (model: string) => !!model && !model.startsWith("<") && !priced(model);

/** A request's reference: its response's first message, which `show`
 * opens; else its turn, else its agent. */
const requestRef = (q: Req) => refOf(q.host, q.session, q.agent, partOf(q.msg, q.turn));

/** A request's turn, its session's, subagents' requests included, as `show`
 * takes it; its agent's, where it is in none. */
const turnRef = (q: Req) =>
  q.turn === null ? refOf(q.host, q.session, q.agent) : refOf(q.host, q.session, "", q.turn);

/** The prompt that opened each turn, including work its subagents did
 * later. Keep the same title and message reference as sessions and search.
 * Redact the whole prompt before taking even its first few characters. */
class Prompts {
  private firsts = new Firsts();
  private sessions = new Map<string, { ref: string; prompt: string }>();
  private turns = new Map<string, { ref: string; prompt: string; prefix: string }>();
  private redact = secretsRedactor();
  private width: number;
  private byTurn: boolean;

  constructor(dims: CostDim[], width = 40) {
    this.width = dims.includes("prompt") ? width : 0;
    this.byTurn = dims.includes("turn") || this.width > 0;
  }

  prefix(turn: string) {
    return this.turns.get(turn)?.prefix ?? "";
  }

  add(r: SourceRecord, host: HostName) {
    if (r.type !== "message" || r.agent || !isPrompt(r)) return;
    this.firsts.add(r);
    if (r.queued) return;
    const session = refOf(host, r.session);
    const turn = this.byTurn && r.turn !== null ? refOf(host, r.session, "", r.turn) : null;
    if (this.sessions.has(session) && (!turn || this.turns.has(turn))) return;
    const text = oneLine(this.redact(r.text));
    const start = {
      ref: refOf(host, r.session, "", partOf(r.id, r.turn)),
      prompt: cut(text, 120),
      prefix: cut(text, this.width),
    };
    if (!this.sessions.has(session)) this.sessions.set(session, start);
    if (turn && !this.turns.has(turn)) this.turns.set(turn, start);
  }

  describe(known: InScope["known"]) {
    return (row: CostRow) => {
      const key = row.turn ?? row.session;
      if (!key) return;
      const id = key.slice(key.indexOf(":") + 1).split("/")[0];
      row.title = this.firsts.title(known.get(id), id, this.redact);
      // A request outside any turn uses its agent's reference. For the
      // main agent that is also the session's, never its first prompt.
      const start = row.turn ? this.turns.get(key) : this.sessions.get(key);
      if (!start || (row.prompt !== undefined && !row.turn)) return;
      row.ref = start.ref;
      row.prompt ??= start.prompt;
    };
  }
}

const promptsFor = (dims: CostDim[], width?: number) =>
  dims.some((d) => d === "session" || d === "turn" || d === "prompt") ? new Prompts(dims, width) : null;

/** The requests in a scope, priced by kind, and counted by who made them,
 * by default, or by the dimensions asked for, the costliest first, or one
 * by one; either side of `split`. */
export function cost(o: CostOptions): CostAnswer<CostRow | RequestRow> | Missing {
  const who = o.who === undefined ? null : o.who.trim().toLowerCase();
  if (who !== null && who !== "agent" && who !== "subagent")
    throw new ArgumentError(`takes agent or subagent, not ${JSON.stringify(o.who)}`, "who");
  const by = listArg(COST_DIMS, o.by, "by", { max: 2 });
  if (by.includes("request") && by.length > 1)
    throw new ArgumentError("takes request alone: each request is a row of its own", "by");
  if (o.prefix !== undefined && !by.includes("prompt")) throw new ArgumentError("needs --by prompt", "prefix");
  const order = oneOf(COST_ORDERS, o.order, "order", "cost");
  const limit = o.limit ?? 20;
  const triggers = triggersOf(o.triggers);
  if (triggers && o.page)
    throw new ArgumentError("is not known on a page, which holds not what each request read before it", "trigger");
  let of: Of | null = null;
  if (o.of !== undefined) {
    // --all and --of agree: the session is looked for everywhere.
    for (const k of ["project", "session"] as const)
      if (o[k] !== undefined) throw new ArgumentError("each say where to look: give one", k, "of");
    const found = ofRef(o.of, { page: o.page, records: o.records });
    if (isMissing(found)) return found;
    of = found;
    o = { ...o, all: undefined, project: undefined, session: `${of.host}:${of.session}` };
  }
  const inTime = inTimeOf(o);
  const windowOf = (basis: Basis): CostWindow => ({
    basis,
    zone: localZone(),
    ...(o.since !== undefined && { since: stamp(o.since) }),
    ...(o.until !== undefined && { until: stamp(o.until) }),
  });
  if (o.page) {
    // A page holds each turn's figures, its costs by kind among them; and
    // each request's tokens and cost, which the questions of single requests
    // count.
    const basis = oneOf(COST_BASES, o.basis, "basis", "turns");
    const dims = (by.length ? by : ["turn"]) as CostDim[];
    const perRequest = by.find((b) => !(PAGE_DIMS as readonly string[]).includes(b));
    const asked = perRequest
      ? "by"
      : who !== null
        ? "who"
        : basis !== "turns"
          ? "basis"
          : of?.agent !== undefined
            ? "of"
            : null;
    if (!asked) return pageCost(o, dims, order, limit, inTime, of, windowOf("turns"));
    const unheld = by.find((b) => !(PAGE_REQUEST_DIMS as readonly string[]).includes(b));
    if (unheld)
      throw new ArgumentError(
        `takes ${PAGE_REQUEST_DIMS.join(", ")} with a page, which holds no request's model, effort nor what it read before`,
        "by",
      );
    if (!readPage(o.page).data.requests)
      throw new ArgumentError("needs a page that holds each request, as one built again does", asked);
    return pageRequestCost(o, who, dims, order, limit, inTime, of, basis, windowOf(basis));
  }
  const basis = oneOf(COST_BASES, o.basis, "basis", "requests");
  const dims = (by.length ? by : ["who"]) as CostDim[];

  const found = discover(o);
  const { hostOf, original } = readingOf(found);
  const asking = currentTurn(o);
  const prompts = promptsFor(dims, o.prefix);
  const reqs = new Map<string, Req>();
  // When each turn started, its session's own record of it first; and the
  // first message of each response.
  const starts = new Map<string, { t: number; own: boolean }>();
  const firstMessage = new Map<string, string>();
  // What each agent's transcript held since its previous request.
  // What each agent's records held since its previous request, by its
  // session and its id: a thread written in several files is one.
  const streams = new Map<string, Since>();
  const sinceOf = (r: SourceRecord, holder: string) => {
    const k = `${holder}\0${r.agent}`;
    let x = streams.get(k);
    if (!x || x.copied !== r.copied)
      streams.set(k, (x = { read: new Map(), retries: 0, calls: new Set(), prev: null, made: 0, copied: r.copied }));
    return x;
  };
  /** Notes what `r`, which is no request, gives the next request of its agent. */
  const note = (r: SourceRecord, host: HostName, holder: string) => {
    let trigger: Trigger | undefined,
      id: string | null = null;
    if (r.type === "message" && r.role === "user") {
      trigger = MESSAGE_TRIGGERS[r.kind];
      id = r.id;
    } else if (r.type === "call") {
      if (r.id !== null) sinceOf(r, holder).calls.add(r.id);
    } else if (r.type === "result") {
      if (USAGE_AFTER.has(host) && r.call !== null && sinceOf(r, holder).calls.has(r.call)) return;
      trigger = r.subagent || r.run || ABOUT_SUBAGENTS.has(r.tool ?? "") ? "subagent" : "tool";
      id = r.call;
    } else if (r.type === "compaction") {
      // A compaction's record opens in no answer; its summary does.
      trigger = "compaction";
      sinceOf(r, holder).compacting = r.request ?? null;
    } else if (r.type === "api-error") sinceOf(r, holder).retries += 1;
    if (!trigger) return;
    const x = sinceOf(r, holder);
    if (trigger === "task" && x.made > 0) trigger = "follow-up";
    // The last record of each trigger that a reference opens.
    const part = partOf(id);
    if (part) x.read.set(trigger, refOf(host, r.session, r.agent, part));
    else if (!x.read.has(trigger)) x.read.set(trigger, null);
  };
  /** What a new request `r` read since its agent's previous one, which it
   * then becomes. */
  const take = (r: SourceRecord & { t: number }, holder: string) => {
    const x = sinceOf(r, holder);
    // A compaction's own request makes its summary, whatever came before,
    // as the command that asked for it.
    const own = r.type === "usage" && r.response !== null && r.response === x.compacting;
    const trigger = own ? "compaction" : (TRIGGERS.find((k) => x.read.has(k)) ?? "none");
    if (own) x.compacting = null;
    const got = {
      trigger,
      after: own ? null : (x.read.get(trigger) ?? null),
      gap: x.prev === null ? null : r.t - x.prev,
      retries: x.retries,
    };
    x.read.clear();
    x.retries = 0;
    x.calls.clear();
    x.prev = r.t;
    x.made += 1;
    return got;
  };
  const onRecord = (r: SourceRecord) => {
    const holder = original(r);
    if (holder === null) return;
    asking.see(r);
    const host = hostOf.get(holder) ?? "claude";
    prompts?.add(r, host);
    if (r.type !== "usage") note(r, host, holder);
    if (r.type === "turn") {
      if (r.t === null) return;
      const k = `${host}\0${r.session}\0${r.id}`,
        old = starts.get(k),
        own = r.agent === "";
      if (!old || (own && !old.own) || (own === old.own && r.t < old.t)) starts.set(k, { t: r.t, own });
      return;
    }
    if (r.type === "message") {
      if (r.role === "agent" && r.response !== null && r.id !== null) {
        const k = `${host}\0${r.response}`;
        if (!firstMessage.has(k)) firstMessage.set(k, r.id);
      }
      return;
    }
    if (r.type !== "usage" || r.t === null) return;
    const q = takeUsage(reqs, { ...r, t: r.t }, host, holder);
    if (q) Object.assign(q, take({ ...r, t: r.t }, holder));
  };
  return orMissing(() => {
    const got = scoped(
      o,
      (sources, want) => readAll(sources, want ? onRecord : null, () => want, { lean: true }),
      found,
    );
    const ids = new Set(got.sessions.map((s) => s.id));
    for (const q of reqs.values()) {
      if (q.response !== null) q.msg = firstMessage.get(`${q.host}\0${q.response}`) ?? null;
      if (q.turn !== null) q.start = starts.get(`${q.host}\0${q.session}\0${q.turn}`)?.t ?? null;
    }
    // When a request counts: when it was made, or when its turn started.
    const when = (q: Req) => (basis === "turns" ? (q.start ?? q.t) : q.t);
    // Each agent's first request, wherever the scope's window starts: a
    // request is a fresh start only if it is the first its agent made.
    const first = new Map<string, Req>();
    for (const q of reqs.values()) {
      const k = agentRef(q),
        f = first.get(k);
      if (!f || q.t < f.t) first.set(k, q);
    }
    const kept = [...reqs.values()].filter(
      (q) =>
        ids.has(q.holder) &&
        inTime(when(q)) &&
        // The asking session's current turn is left out, its subagents'
        // requests with it, and no request of an earlier turn.
        !asking.asks(q.holder, q.start ?? q.t) &&
        keeps(q, who, of) &&
        (!triggers || (q.trigger !== undefined && q.trigger !== null && triggers.has(q.trigger))),
    );
    const unpriced: Record<string, number> = {};
    for (const q of kept) if (noPriceOf(q.model)) unpriced[q.model] = (unpriced[q.model] ?? 0) + 1;
    const base = {
      scope: scopeOf(got, o),
      window: windowOf(basis),
      ...(Object.keys(unpriced).length && { unpriced }),
      ...unreadableOf(got),
    };
    const counting: Counting = {
      dims,
      order,
      limit,
      split: o.split,
      when,
      isFirst: (q) => first.get(agentRef(q)) === q,
      project: (sid) => got.known.get(sid)?.project ?? "",
      prompts,
      describe: prompts?.describe(got.known),
      kinds: true,
    };
    return { ...base, ...countRequests(kept, counting) };
  });
}

const cents = (x: number) => Math.round(x * 100) / 100;

/** A usage record taken into `reqs`, the requests by their host and
 * response: the request it starts, or null where it is a part of one
 * already there, which keeps the largest of each count. */
export function takeUsage(
  reqs: Map<string, Req>,
  r: UsageRecord & { t: number },
  host: HostName,
  holder: string,
): Req | null {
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
    old.effort ??= r.effort;
    old.fast ||= r.fast;
    return null;
  }
  const q: Req = {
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
    ...(r.effort && { effort: r.effort }),
    fast: r.fast,
    response: r.response,
    msg: null,
    start: null,
    trigger: null,
    after: null,
    gap: null,
    retries: 0,
    ...(r.estimated && { estimated: true }),
  };
  reqs.set(id, q);
  return q;
}

/** What some requests cost at API list prices: how many, their cost in
 * US dollars, and each kind's, as cost gives them; and how many were made
 * on a model with no price, whose cost is not known. */
export interface CostPart {
  requests: number;
  cost: number;
  costs?: Partial<Record<Kind | "webSearch", number>>;
  noPrice?: number;
}

/** What the requests `list` cost, as cost counts them. */
export function costPart(list: Req[]): CostPart {
  const t = totalsOf(list, () => false, true);
  return {
    requests: t.requests,
    cost: t.cost,
    ...(t.costs && Object.keys(t.costs).length && { costs: t.costs }),
    ...(t.noPrice && { noPrice: t.noPrice }),
  };
}

/** The triggers asked for, or null for every request. */
function triggersOf(asked: readonly string[] | undefined): Set<Trigger> | null {
  const list = listArg(TRIGGERS, asked, "trigger");
  return list.length ? new Set(list) : null;
}

/** A request's agent, by the reference `show` takes. */
const agentRef = (q: Req) => refOf(q.host, q.session, q.agent);

/** Whether a request is one `who` and `of` keep. */
const keeps = (q: Req, who: string | null, of: Of | null) =>
  (who === null || (who === "agent") === (q.agent === "")) &&
  (!of || (of.agent !== undefined ? q.agent === of.agent : of.turn === undefined || q.turn === of.turn));

/** How requests are counted: by `dims`, or one by one; ranked by `order`;
 * either side of `split`; each at the time `when` says; which is its
 * agent's first; each session's project; and whether their costs by kind
 * are known. */
interface Counting {
  prompts: Prompts | null;
  describe?: (row: CostRow) => void;
  dims: CostDim[];
  order: Order;
  limit: number;
  split: number | undefined;
  when: (q: Req) => number;
  isFirst: (q: Req) => boolean;
  project: (sid: string) => string;
  kinds: boolean;
}

/** The requests `kept`, counted as `c` says. */
function countRequests(
  kept: Req[],
  c: Counting,
): Pick<CostAnswer<CostRow | RequestRow>, "total" | "rows" | "more" | "rest" | "split" | "before" | "after"> {
  const { dims, order, limit, when, isFirst } = c;
  const keyOf = (d: CostDim, q: Req): string => {
    switch (d) {
      case "who":
        return q.agent === "" ? "agent" : "subagent";
      case "agent":
        return agentRef(q);
      case "session":
        return refOf(q.host, q.holder);
      case "turn":
        return turnRef(q);
      case "prompt":
        return q.turn === null ? "" : c.prompts!.prefix(turnRef(q));
      case "model":
        return q.model;
      case "project":
        return c.project(q.holder);
      case "day":
        return localDay(when(q));
      case "hour":
        return localHour(when(q));
      case "week":
        return isoWeek(when(q));
      case "trigger":
        return q.trigger ?? "";
      case "effort":
        return q.effort ?? "";
      case "request":
        return requestRef(q);
    }
  };
  const totals = (l: Req[]) => totalsOf(l, isFirst, c.kinds);
  const measure = measureOf(order, when);
  const side = (list: Req[]) => {
    const byRequest = dims[0] === "request";
    const { rows, more, left } = byRequest
      ? requestRows(list, limit, measure, isFirst)
      : costRows(list, dims, limit, { keyOf, totals, measure, when, describe: c.describe });
    // Requests one by one keep tenths of a cent and less; so does what
    // they leave out.
    const rest = more ? restOf(totals(left)) : undefined;
    if (rest && byRequest) rest.cost = roundTo(measureOf("cost", when)(left), 4);
    return {
      sessions: new Set(list.map((q) => q.holder)).size,
      ...totals(list),
      rows,
      ...(rest && { more, rest }),
    };
  };
  return sides<Req, CostRow | RequestRow>(kept, c.split, when, side);
}

/** What `side` counts of `list`, whole or either side of `split`, each item
 * at the time `when` gives it, as cost answers it. */
function sides<T, R>(
  list: T[],
  split: number | undefined,
  when: (x: T) => number,
  side: (list: T[]) => CostSide<R>,
): Pick<CostAnswer<R>, "total" | "rows" | "more" | "rest" | "split" | "before" | "after"> {
  if (split !== undefined)
    return {
      split: stamp(split),
      before: side(list.filter((x) => when(x) < split)),
      after: side(list.filter((x) => when(x) >= split)),
    };
  const { sessions, rows, more, rest, ...total } = side(list);
  return { total: { sessions, ...total }, rows, ...(more && { more, rest }) };
}

/** What a request cost, by kind where its model is known, and in all; null
 * for a model with no price. */
function priceOf(q: Req): { parts: Record<Kind | "webSearch", number> | null; total: number } | null {
  if (q.price !== undefined) return q.price === null ? null : { parts: null, total: q.price };
  const c = costParts(q.model, q.i, q.o, q.cr, q.cw, q.cw1h, q.web, q.fast);
  return c && { parts: c, total: KINDS.reduce((n, k) => n + c[k], c.webSearch) };
}

/** Whether a request's model has no price. */
const unpricedReq = (q: Req) => (q.price !== undefined ? q.price === null : noPriceOf(q.model));

/** What rows are ranked by, for an order: a measure of some requests, the
 * larger first. */
function measureOf(order: Order, when: (q: Req) => number): (list: Req[]) => number {
  const sum = (f: (q: Req) => number) => (list: Req[]) => list.reduce((n, q) => n + f(q), 0);
  switch (order) {
    case "cost":
      return sum((q) => priceOf(q)?.total ?? 0);
    case "time":
      return (list) => -list.reduce((m, q) => Math.min(m, when(q)), Infinity);
    case "requests":
      return (list) => list.length;
    case "tokens":
      return sum((q) => q.i + q.o + q.cr + q.cw);
    case "input":
      return sum((q) => q.i);
    case "cacheRead":
      return sum((q) => q.cr);
    case "cacheWrite":
      return sum((q) => q.cw - q.cw1h);
    case "cacheWrite1h":
      return sum((q) => q.cw1h);
    case "output":
      return sum((q) => q.o);
    case "context":
      return (list) => list.reduce((m, q) => Math.max(m, q.i + q.cr + q.cw), 0);
  }
}

/** What some requests cost, by kind where `kinds`, and who made them. */
function totalsOf(list: Req[], isFirst: (q: Req) => boolean, kinds: boolean): CostTotals {
  const tokens: Record<Kind, number> = { input: 0, cacheWrite: 0, cacheWrite1h: 0, cacheRead: 0, output: 0 };
  const costs: Record<Kind | "webSearch", number> = { ...tokens, webSearch: 0 };
  let ctx = 0,
    max = 0,
    fresh = 0,
    firsts = 0,
    webs = 0,
    reasoning = 0,
    noPrice = 0,
    estimated = 0,
    guessed = 0;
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
    agents.add(agentRef(q));
    const c = priceOf(q);
    if (c) {
      if (c.parts) for (const k of [...KINDS, "webSearch"] as const) costs[k] += c.parts[k];
    } else if (unpricedReq(q)) noPrice++;
    if (isFirst(q)) {
      firsts++;
      if (c) fresh += c.total;
    }
    if (q.estimated) {
      estimated++;
      guessed += c?.total ?? 0;
    }
  }
  const total = kinds
    ? KINDS.reduce((n, k) => n + costs[k], costs.webSearch)
    : list.reduce((n, q) => n + (priceOf(q)?.total ?? 0), 0);
  return {
    requests: list.length,
    cost: cents(total),
    ...(kinds && { costs: keptKinds(costs, tokens, webs, cents) }),
    tokens: kept(tokens, (k) => tokens[k] > 0),
    ...(reasoning && { reasoning }),
    context: { mean: list.length ? Math.round(ctx / list.length) : 0, max },
    agents: agents.size,
    ...(firsts && { fresh: cents(fresh) }),
    ...(noPrice && { noPrice }),
    ...(estimated && { estimated: { requests: estimated, cost: cents(guessed) } }),
  };
}

const kept = <T extends string>(o: Record<T, number>, has: (k: T) => boolean) =>
  Object.fromEntries(Object.entries<number>(o).filter(([k]) => has(k as T))) as Partial<Record<T, number>>;

/** The costs of the kinds that have tokens, and of web searches where
 * there were some, rounded. */
const keptKinds = (
  costs: Record<Kind | "webSearch", number>,
  tokens: Record<Kind, number>,
  webs: number,
  round: (x: number) => number,
) =>
  kept(
    Object.fromEntries(Object.entries(costs).map(([k, v]) => [k, round(v)])) as Record<Kind | "webSearch", number>,
    (k) => (k === "webSearch" ? webs > 0 : tokens[k] > 0),
  );

/** What the rows a limit leaves out hold, from their totals. */
const restOf = (t: CostTotals): CostRest => ({
  requests: t.requests,
  cost: t.cost,
  tokens: Object.values(t.tokens).reduce((n, x) => n + (x ?? 0), 0),
});

/** The requests one by one, ranked by `measure`, the first `limit`; and
 * those left out. A request's cost keeps tenths of a cent and less, which
 * cents would round away. */
function requestRows(
  list: Req[],
  limit: number,
  measure: (list: Req[]) => number,
  isFirst: (q: Req) => boolean,
): { rows: RequestRow[]; more: number; left: Req[] } {
  const ranked = list
    .map((q) => ({ q, m: measure([q]) }))
    .sort((a, b) => b.m - a.m || a.q.t - b.q.t)
    .map((x) => x.q);
  const rows = ranked.slice(0, limit).map((q): RequestRow => {
    const c = priceOf(q);
    const tokens: Record<Kind, number> = {
      input: q.i,
      cacheWrite: q.cw - q.cw1h,
      cacheWrite1h: q.cw1h,
      cacheRead: q.cr,
      output: q.o,
    };
    const costs = c?.parts ?? { input: 0, cacheWrite: 0, cacheWrite1h: 0, cacheRead: 0, output: 0, webSearch: 0 };
    const page = q.price !== undefined;
    return {
      request: requestRef(q),
      ...(q.response !== null && !madeUp(q.response) && { response: responseName(q.response) }),
      turn: turnRef(q),
      ...(q.agent && { agent: refOf(q.host, q.session, q.agent) }),
      t: stamp(q.t),
      ...(q.trigger !== null && { trigger: q.trigger }),
      ...(q.after && { after: q.after }),
      ...(q.gap !== null && { gap: Math.round(q.gap) }),
      ...(q.retries && { retries: q.retries }),
      ...(!page && { model: q.model }),
      ...(q.effort && { effort: q.effort }),
      cost: roundTo(c?.total ?? 0, 4),
      ...(!page && { costs: keptKinds(costs, tokens, q.web, (x) => roundTo(x, 4)) }),
      tokens: kept(tokens, (k) => tokens[k] > 0),
      ...(q.re && { reasoning: q.re }),
      context: q.i + q.cr + q.cw,
      ...(unpricedReq(q) && { noPrice: true as const }),
      ...(isFirst(q) && { fresh: true as const }),
      ...(q.estimated && { estimated: true as const }),
    };
  });
  return { rows, more: Math.max(0, ranked.length - limit), left: ranked.slice(limit) };
}

/** The requests, or a page's turns, counted by each value of `dims`, as
 * rowsOf ranks them, each row its values and then its totals. */
const costRows = <T>(
  list: T[],
  dims: CostDim[],
  limit: number,
  how: Pick<Counting, "describe"> &
    Omit<Rows<T, CostDim, CostRow>, "times" | "row"> & { totals: (list: T[]) => CostTotals },
) =>
  rowsOf(list, dims, limit, {
    ...how,
    times: TIMES,
    row: (keys, l) => {
      const row = Object.assign(Object.fromEntries(dims.map((d, i) => [d, keys[i]])), how.totals(l)) as CostRow;
      how.describe?.(row);
      return row;
    },
  });

/** What a page's turns are counted by: all but who made each request and
 * with which model, as a turn's usage is one, whoever made its requests. */
const PAGE_DIMS = COST_DIMS.filter(
  (d) => d !== "who" && d !== "agent" && d !== "model" && d !== "effort" && d !== "trigger" && d !== "request",
);
/** What a page's requests are counted by: neither their model nor what
 * they read before, which a page does not hold. */
const PAGE_REQUEST_DIMS = COST_DIMS.filter((d) => d !== "model" && d !== "effort" && d !== "trigger");

/** A page's requests in the sessions `inScope`, as cost counts them: each
 * with its session, its subagent, the turn whose figures hold it and when
 * that started, and what the page says it cost. A subagent's request is
 * opened by the prompt it worked for. */
function pageRequests(page: PageRead, inScope: Set<string>): Req[] {
  const d = page.data;
  const agentIds = agentIdsOf(d);
  const out: Req[] = [];
  const add = (
    s: number,
    agent: string,
    k: number,
    opens: string | null,
    r: Request | AgentRequest,
    estimated: boolean,
  ) => {
    const src = page.sources[s];
    if (!src || !inScope.has(src.id)) return;
    const [t, , , i, o, cr, cw, price] = r;
    const held = k >= 0 && k < d.prompts.length;
    out.push({
      host: src.host,
      session: src.id,
      holder: src.id,
      agent,
      turn: held ? promptTurn(d, k) : null,
      t: d.t0 + t,
      model: "",
      i,
      o,
      cr,
      cw,
      cw1h: 0,
      web: 0,
      re: 0,
      fast: false,
      response: null,
      msg: opens,
      start: held ? d.t0 + d.prompts[k].t : null,
      trigger: null,
      after: null,
      gap: null,
      retries: 0,
      price,
      ...(estimated && { estimated }),
    });
  };
  for (const r of d.requests ?? []) add(r[1], "", r[2], null, r, r[8] === 1);
  for (const r of d.agentRequests ?? [])
    add(d.agents?.[r[1]]?.[0] ?? -1, agentIds[r[1]], r[8], d.agentPrompts?.[r[2]]?.id ?? null, r, r[9] === 1);
  return out;
}

/** What a page's requests cost, counted as `cost` counts a machine's:
 * without their costs by kind, their models, what each read before, nor
 * which was its agent's first, which a page does not hold. */
function pageRequestCost(
  o: CostOptions,
  who: string | null,
  dims: CostDim[],
  order: Order,
  limit: number,
  inTime: (t: number) => boolean,
  of: Of | null,
  basis: Basis,
  window: CostWindow,
): CostAnswer<CostRow | RequestRow> | Missing {
  return orMissing(() => {
    const { page, inScope, scope, prompts, describe } = onPage(o, dims);
    const d = page.data;
    const when = (q: Req) => (basis === "turns" ? (q.start ?? q.t) : q.t);
    const kept = pageRequests(page, inScope).filter((q) => inTime(when(q)) && keeps(q, who, of));
    const projects = new Map(page.sources.map((src, i) => [src.id, d.projects[d.sessions[i].p] ?? ""]));
    const counting: Counting = {
      dims,
      order,
      limit,
      split: o.split,
      when,
      isFirst: () => false,
      project: (sid) => projects.get(sid) ?? "",
      prompts,
      describe,
      kinds: false,
    };
    return { scope, window, ...countRequests(kept, counting) };
  });
}

/** What cost reads of a page: the page, the sessions of it in scope, by id,
 * and the scope as its answer names it. */
function onPage(o: CostOptions, dims: CostDim[]) {
  const page = readPage(o.page!);
  const prompts = promptsFor(dims, o.prefix);
  const hosts = new Map(page.sources.map((s) => [s.id, s.host]));
  const got = scoped(o, (sources) =>
    readAll(sources, prompts ? (r) => prompts.add(r, hosts.get(r.session)!) : null, () => false, { lean: true }),
  );
  return {
    page,
    prompts,
    describe: prompts?.describe(got.known),
    inScope: new Set(got.sessions.map((s) => s.id)),
    scope: scopeAnswer(got, got.sessions.filter((s) => inWindow(s, o)).length, undefined),
  };
}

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
  /** Its requests on a model with no price, by model. */
  unpriced: [model: string, requests: number][];
  /** Its requests the timeline estimated, and what they cost. */
  estimated: [requests: number, cost: number];
}

/** What a page's turns cost, from each turn's figures, counted by `dims`,
 * ranked by `order`; `of` a session's or a turn's alone. */
function pageCost(
  o: CostOptions,
  dims: CostDim[],
  order: Order,
  limit: number,
  inTime: (t: number) => boolean,
  of: Of | null,
  window: CostWindow,
): CostAnswer | Missing {
  return orMissing((): CostAnswer => {
    const { page, inScope, scope, prompts, describe } = onPage(o, dims);
    const d = page.data;
    // The prices the page was built with, which this machine's may have
    // changed since; this machine's for a page that holds none.
    const unpricedOnPage = (m: string) =>
      d.prices ? !!m && !m.startsWith("<") && !priceRowOf(d.prices.rows, m) : noPriceOf(m);
    const turns: PageTurn[] = [];
    d.prompts.forEach((p, k) => {
      const src = page.sources[p.s];
      if (!inScope.has(src.id) || !inTime(d.t0 + p.t) || !p.tk[4]) return;
      const turn = promptTurn(page.data, k);
      if (of?.turn !== undefined && of.turn !== turn) return;
      turns.push({
        session: refOf(src.host, src.id),
        turn: refOf(src.host, src.id, "", turn),
        project: d.projects[d.sessions[p.s].p] ?? "",
        t: d.t0 + p.t,
        model: p.m,
        requests: p.tk[4],
        cost: p.c,
        sub: p.sc ?? 0,
        costs: p.ck ?? [0, 0, 0, 0],
        tokens: [p.tk[0], p.tk[1], p.tk[2], p.tk[3], p.tk[5] ?? 0],
        context: p.cx ?? 0,
        unpriced: Object.entries(p.mr ?? {}).filter(([m]) => unpricedOnPage(m)),
        estimated: p.es ?? [0, 0],
      });
    });
    const keyOf = (dim: CostDim, x: PageTurn): string => {
      switch (dim) {
        case "session":
          return x.session;
        case "turn":
          return x.turn;
        case "prompt":
          return prompts!.prefix(x.turn);
        case "model":
          return x.model;
        case "project":
          return x.project;
        case "day":
          return localDay(x.t);
        case "hour":
          return localHour(x.t);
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
      const noPrice = sum((x) => x.unpriced.reduce((n, [, k]) => n + k, 0));
      const estimated = sum((x) => x.estimated[0]);
      // A turn's cost beyond its tokens' is its web searches'.
      const web = cents(cost - Object.values(costs).reduce((n, c) => n + c, 0));
      if (web > 0) costs.webSearch = web;
      return {
        requests: sum((x) => x.requests),
        cost,
        costs,
        tokens,
        ...(reasoning && { reasoning }),
        context: { max: list.reduce((m, x) => Math.max(m, x.context), 0) },
        ...(sub && { subagents: sub }),
        ...(noPrice && { noPrice }),
        ...(estimated && { estimated: { requests: estimated, cost: cents(sum((x) => x.estimated[1])) } }),
      };
    };
    const sum = (f: (x: PageTurn) => number) => (list: PageTurn[]) => list.reduce((n, x) => n + f(x), 0);
    const measure: (list: PageTurn[]) => number = {
      cost: sum((x) => x.cost),
      time: (list: PageTurn[]) => -list.reduce((m, x) => Math.min(m, x.t), Infinity),
      requests: sum((x) => x.requests),
      tokens: sum((x) => x.tokens[0] + x.tokens[1] + x.tokens[2] + x.tokens[3]),
      input: sum((x) => x.tokens[0]),
      cacheRead: sum((x) => x.tokens[2]),
      // A page counts an hour's cache writes with the rest.
      cacheWrite: sum((x) => x.tokens[3]),
      cacheWrite1h: sum((x) => x.tokens[3]),
      output: sum((x) => x.tokens[1]),
      context: (list: PageTurn[]) => list.reduce((m, x) => Math.max(m, x.context), 0),
    }[order];
    const side = (list: PageTurn[]) => {
      const { rows, more, left } = costRows(list, dims, limit, { keyOf, totals, measure, when: (x) => x.t, describe });
      return {
        sessions: new Set(list.map((x) => x.session)).size,
        ...totals(list),
        rows,
        ...(more && { more, rest: restOf(totals(left)) }),
      };
    };
    const unpriced: Record<string, number> = {};
    for (const x of turns) for (const [m, k] of x.unpriced) unpriced[m] = (unpriced[m] ?? 0) + k;
    return {
      scope,
      window,
      ...(Object.keys(unpriced).length && { unpriced }),
      ...sides(turns, o.split, (x) => x.t, side),
    };
  });
}
