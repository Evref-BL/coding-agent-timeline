// Two ways of working compared: the sessions two filters keep, by what one
// unit of their work took. The units are a person's turns, from their
// prompt to their next one, and the merged pull requests the sessions
// worked on. Each measure is a median with its 95% interval: costs are
// skewed, and few units make a wide interval. The groups chose themselves,
// so a difference says where to look, not what caused it.
//
// The page runs this too: nothing here may need Node.
import { MIN_UNITS, median, medianInterval, shareInterval } from "./stats.ts";
import type { PageData, PullRequest } from "./data.ts";
import { USAGE_COST, USAGE_TOKENS } from "./data-rules.ts";
import { AGAIN, declinedOf, editedBy, outcomeOf, repeatsOf, waitsOf, wallOf, type Outcome } from "./outcomes.ts";

/** A median and its 95% interval, the interval null for fewer than
 * MIN_UNITS units. */
export type Middle = { n: number; mid: number; low: number | null; high: number | null; enough: boolean };

/** The share of `xs` that hold, and its interval; null for none. */
export function shareOf(xs: readonly boolean[]): Middle | null {
  if (!xs.length) return null;
  const k = xs.filter(Boolean).length,
    iv = shareInterval(k, xs.length);
  return { n: xs.length, mid: k / xs.length, low: iv?.[0] ?? null, high: iv?.[1] ?? null, enough: iv !== null };
}

/** The median of `xs` and its interval; null for none. */
export function middle(xs: readonly number[]): Middle | null {
  if (!xs.length) return null;
  const iv = medianInterval(xs);
  return { n: xs.length, mid: median(xs), low: iv?.[0] ?? null, high: iv?.[1] ?? null, enough: xs.length >= MIN_UNITS };
}

/** The days after its merge in which a pull request can be followed up. */
export const FOLLOW_UP = 14 * 86400;

/** A pull request's cost per 100 lines it changes. */
export const perSize = (p: PullRequest) => (100 * (p.co ?? 0)) / Math.max(1, p.ad + p.de);

/** A pull request's cost, unknown where its requests cost nothing: their
 * models have no price. */
const costOfPr = (p: PullRequest) => (p.rq && !p.co ? null : (p.co ?? 0));

/** The person's time on a pull request: its waits and replies. */
export const personTime = (p: PullRequest) => (p.pw ? p.pw[0] + p.pw[1] : 0);

/** The share of merged pull requests that lasted, among those whose 14
 * days have run by `now`; and how many are still in their days. A
 * follow-up can come the day after a merge, but a pull request lasts only
 * once its days have run: counting those still in their days would count
 * the followed up first. */
export type Lasting = { settled: number; lasted: number; waiting: number };
export function lasting(prs: readonly PullRequest[], now: number): Lasting {
  let settled = 0,
    lasted = 0,
    waiting = 0;
  for (const p of prs) {
    if (!(p.lt === 1 || (p.m != null && now - p.m >= FOLLOW_UP))) waiting++;
    else if (p.lt != null) {
      settled++;
      if (p.lt === 1) lasted++;
    }
  }
  return { settled, lasted, waiting };
}

/** What comparing reads of a page's data. */
export type CompareData = Pick<PageData, "sessions" | "projects" | "prompts" | "calls"> &
  Partial<Pick<PageData, "prs" | "kinds" | "callAgents" | "fails" | "failClasses" | "checkKinds">>;

// A call's numbers, eight a call: its start, its duration in tenths of a
// second, its session, its flags and its prompt.
const CALL_START = 0,
  CALL_TENTHS = 1,
  CALL_KIND = 2,
  CALL_SESSION = 3,
  CALL_FLAGS = 4,
  CALL_TOOL = 5,
  CALL_DETAIL = 6,
  CALL_PROMPT = 7,
  CALL_SIZE = 8;
// A call's flags: a subagent's, failed, no result, asked the person.
const SUBAGENT = 1,
  FAILED = 2,
  NO_RESULT = 4,
  ASKS = 8;

/** A person's turn: their prompt and all the agent did up to their next
 * one, the notifications and other sessions' messages between included,
 * with its subagents' work. Its session, its prompts, and what it took:
 * cost, unknown where a model it used has no price; tokens, requests, its
 * largest context, of its input tokens the share read from the cache,
 * whether subagents worked in it, the agent's time, the person's waits for
 * the agent's questions, the person's reply before it where a turn came
 * before it, and its failed calls. What its session's source does not tell
 * is null. */
export interface Turn {
  s: number;
  prompts: number[];
  cost: number | null;
  tokens: number | null;
  requests: number | null;
  context: number | null;
  cached: number | null;
  subagents: boolean | null;
  agent: number;
  waits: number | null;
  reply: number | null;
  failed: number | null;
  /** What came of its work; whether an agent made a failed call again with
   * nothing edited between; and its seconds in slow calls and slow answers. */
  outcome: Outcome | null;
  /** Whether a call of it edited the work. */
  edited: boolean | null;
  loop: boolean | null;
  slow: number | null;
}

/** The kinds of prompt a person sends: typed, a command, a shell line. */
const byPerson = (k: number) => k <= 2;

/** Each session's person's turns that made a model request or a call, in
 * order. A turn that made neither, as a command that only clears, took
 * nothing to compare; one whose requests were not recorded, or whose
 * session's source does not tell of them, is kept where the agent worked in
 * it, what its requests took unknown. `priced` tells the models whose prices the costs rest on. */
export function personTurns(d: CompareData, priced: (model: string) => boolean = () => true): Turn[] {
  // A model named by its host's mark, such as <synthetic>, costs nothing.
  const known = (m: string) => m.startsWith("<") || priced(m);
  const bySession = new Map<number, number[]>();
  d.prompts.forEach((p, i) => {
    const l = bySession.get(p.s);
    if (l) l.push(i);
    else bySession.set(p.s, [i]);
  });
  // Each prompt's calls' last end, and the time they waited for the person.
  const callEnd = new Map<number, number>(),
    asked = new Map<number, number>(),
    failed = new Map<number, number>(),
    delegated = new Set<number>(),
    called = new Set<number>();
  const c = d.calls;
  for (let i = 0; i < c.length; i += CALL_SIZE) {
    const k = c[i + CALL_PROMPT];
    if (k < 0) continue;
    called.add(k);
    const end = c[i + CALL_START] + c[i + CALL_TENTHS] / 10,
      flags = c[i + CALL_FLAGS];
    if (flags & FAILED) failed.set(k, (failed.get(k) ?? 0) + 1);
    if (flags & SUBAGENT) {
      delegated.add(k);
      continue;
    }
    callEnd.set(k, Math.max(callEnd.get(k) ?? 0, end));
    if (flags & ASKS && c[i + CALL_SESSION] === d.prompts[k].s)
      asked.set(k, (asked.get(k) ?? 0) + Math.max(0, end - Math.max(c[i + CALL_START], d.prompts[k].t)));
  }
  // Each prompt's calls, its subagents' included, in time order.
  const byPrompt = new Map<number, number[]>();
  for (let i = 0; i < c.length; i += CALL_SIZE) {
    const k = c[i + CALL_PROMPT];
    if (k < 0) continue;
    const l = byPrompt.get(k);
    if (l) l.push(i / CALL_SIZE);
    else byPrompt.set(k, [i / CALL_SIZE]);
  }
  const declined = declinedOf(d);
  const agentsKind = d.kinds?.findIndex((x) => x.n === "Agents") ?? -1;
  const flagsOf = (j: number) => c[j * CALL_SIZE + CALL_FLAGS];
  const agentOf = (j: number) => d.callAgents?.[j] ?? (flagsOf(j) & SUBAGENT ? -1 : 0);
  /** What came of a turn's calls, by its prompts. */
  const workOf = (prompts: number[]) => {
    const list = prompts
      .flatMap((k) => byPrompt.get(k) ?? [])
      .sort((x, y) => c[x * CALL_SIZE] - c[y * CALL_SIZE] || x - y);
    const at = (j: number, o: number) => c[j * CALL_SIZE + o];
    const repeats = repeatsOf(
      list.map((j) => ({
        agent: agentOf(j),
        turn: at(j, CALL_PROMPT),
        tool: at(j, CALL_TOOL),
        detail: at(j, CALL_DETAIL),
        failed: !!(flagsOf(j) & FAILED),
        edits: editedBy(flagsOf(j)),
        again: !!(flagsOf(j) & AGAIN),
      })),
    );
    const waited = waitsOf(
      list.map((j) => ({
        agent: agentOf(j),
        turn: at(j, CALL_PROMPT),
        start: at(j, CALL_START),
        end: flagsOf(j) & NO_RESULT ? null : at(j, CALL_START) + at(j, CALL_TENTHS) / 10,
        waits: !!(flagsOf(j) & ASKS) || at(j, CALL_KIND) === agentsKind || declined.has(j),
      })),
      // A subagent's task is not on the page's calls: its first answer is unknown.
      (agent, k) => (agent === 0 ? d.prompts[k as number].t : null),
    );
    const spans: [number, number][] = [];
    waited.forEach((w, n) => {
      const t = at(list[n], CALL_START);
      if (w.call) spans.push([t, t + w.call]);
      if (w.answer) spans.push([t - w.answer, t]);
    });
    return {
      outcome: outcomeOf(list.map((j) => ({ flags: flagsOf(j), declined: declined.has(j) }))),
      edited: list.some((j) => editedBy(flagsOf(j))),
      loop: repeats.some((r) => r !== null && !r.edited),
      slow: wallOf(spans),
    };
  };
  const turns: Turn[] = [];
  for (const [s, list] of bySession) {
    list.sort((a, b) => d.prompts[a].t - d.prompts[b].t);
    let before: number | null = null;
    const lacks = d.sessions[s].lacks ?? [],
      tells = (...what: readonly string[]) => !what.some((k) => lacks.includes(k)),
      told = tells("usage");
    for (let j = 0; j < list.length;) {
      const first = list[j];
      let k = j + 1;
      while (k < list.length && !byPerson(d.prompts[list[k]].k)) k++;
      const prompts = list.slice(j, k);
      const next = k < list.length ? d.prompts[list[k]].t : Infinity;
      let cost: number | null = 0,
        subagents = false,
        tokens = 0,
        input = 0,
        read = 0,
        requests = 0,
        context = 0,
        agent = 0,
        waits = 0,
        fails = 0,
        end = d.prompts[first].t;
      prompts.forEach((i, at) => {
        const p = d.prompts[i],
          tk = p.tk;
        const models = p.mr ? Object.keys(p.mr) : p.m ? [p.m] : [];
        cost = cost !== null && models.every(known) ? cost + (p.c ?? 0) : null;
        subagents ||= !!p.sc || delegated.has(i);
        if (tk) {
          tokens += tk[0] + tk[1] + tk[2] + tk[3];
          input += tk[0] + tk[2] + tk[3];
          read += tk[2];
          requests += tk[4];
        }
        context = Math.max(context, p.cx ?? 0);
        // A prompt's work ends at its last message or call, before the next.
        const until = at + 1 < prompts.length ? d.prompts[prompts[at + 1]].t : next,
          stop = Math.min(Math.max(p.e ?? p.t, callEnd.get(i) ?? 0), until);
        const wait = Math.min(asked.get(i) ?? 0, Math.max(0, stop - p.t));
        agent += Math.max(0, stop - p.t - wait);
        waits += wait;
        fails += failed.get(i) ?? 0;
        end = Math.max(end, stop);
      });
      const work = workOf(prompts);
      const results = tells("call", "result", "result.outcome");
      // A page built before the work's flags holds none.
      const works = results && d.checkKinds !== undefined;
      // A turn that made calls made requests: where none was recorded,
      // its usage is not known.
      const unrecorded = told && requests === 0 && prompts.some((i) => called.has(i)),
        usage = told && !unrecorded;
      if ((told ? requests > 0 || unrecorded : agent > 0) && byPerson(d.prompts[first].k))
        turns.push({
          s,
          prompts,
          cost: usage && tells(...USAGE_COST) ? cost : null,
          tokens: usage && tells(...USAGE_TOKENS) ? tokens : null,
          requests: usage ? requests : null,
          context: usage && tells("usage.input") ? context : null,
          cached: input && tells("usage.input", "usage.cacheRead") ? read / input : null,
          subagents: tells("call") || subagents ? subagents : null,
          agent,
          waits: tells("call", "result") ? waits : null,
          reply: before === null ? null : Math.max(0, d.prompts[first].t - before),
          failed: results ? fails : null,
          outcome: works ? work.outcome : null,
          edited: works ? work.edited : null,
          loop: works ? work.loop : null,
          slow: tells("call", "result") ? work.slow : null,
        });
      before = end;
      j = k;
    }
  }
  return turns;
}

/** The measures of a person's turn, by name: a median of each figure, and
 * where most turns have none, as subagents, the share of turns that have
 * some. */
export const TURN_MEDIANS = {
  cost: (t: Turn) => t.cost,
  tokens: (t: Turn) => t.tokens,
  requests: (t: Turn) => t.requests,
  context: (t: Turn) => t.context,
  cached: (t: Turn) => t.cached,
  agent: (t: Turn) => t.agent,
  reply: (t: Turn) => t.reply,
  slow: (t: Turn) => t.slow,
} as const;
export const TURN_SHARES = {
  subagents: (t: Turn) => t.subagents,
  asked: (t: Turn) => (t.waits === null ? null : t.waits > 0),
  failed: (t: Turn) => (t.failed === null ? null : t.failed > 0),
  // Of the turns that edited the work.
  verified: (t: Turn) => (t.edited ? t.outcome === "verified" : null),
  loop: (t: Turn) => t.loop,
} as const;
export type TurnMeasure = keyof typeof TURN_MEDIANS | keyof typeof TURN_SHARES;

/** The measures of a merged pull request, by name. */
export const PR_MEASURES = {
  cost: costOfPr,
  size: (p: PullRequest) => (costOfPr(p) === null ? null : perSize(p)),
  agent: (p: PullRequest) => p.aw ?? 0,
  person: personTime,
} as const;
export type PrMeasure = keyof typeof PR_MEASURES;

/** Which work a group holds: a session's, at a time, as the time a person's
 * turn started or a pull request merged. */
export type Keeps = (s: number, t: number) => boolean;

/** What a group holds: the sessions of its person's turns, those turns, and
 * the merged pull requests worked on; the hosts, models and projects of its turns, the
 * most first, with their shares; and of its pull requests, how many lasted. */
export interface GroupFacts {
  sessions: number;
  turns: number;
  prs: number;
  hosts: [string, number][];
  models: [string, number][];
  projects: [string, number][];
  lasting: Lasting;
}

/** One measure of both groups, and whether their intervals are apart. */
export type Both = { a: Middle | null; b: Middle | null; apart: boolean };

/** Two groups compared: what each holds, and each measure of both. */
export interface Comparison {
  groups: [GroupFacts, GroupFacts];
  turn: Record<TurnMeasure, Both>;
  pr: Record<PrMeasure, Both>;
}

/** The values most of `xs` take, with their shares, the first `n`. */
function shares(xs: string[], n = 3): [string, number][] {
  const count = new Map<string, number>();
  for (const x of xs) count.set(x, (count.get(x) ?? 0) + 1);
  return [...count]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, n)
    .map(([x, k]) => [x, Math.round((k / xs.length) * 100) / 100]);
}

/** Whether two intervals are known and share no value. */
const apart = (a: Middle | null, b: Middle | null) =>
  !!a?.enough && !!b?.enough && a.low !== null && a.high !== null && b.low !== null && b.high !== null
    ? a.high < b.low || b.high < a.low
    : false;

/** The model of a turn: the one that made most of its requests. */
function modelOf(d: CompareData, t: Turn): string {
  const by = new Map<string, number>();
  for (const i of t.prompts) {
    const p = d.prompts[i];
    if (p.mr) for (const [m, n] of Object.entries(p.mr)) by.set(m, (by.get(m) ?? 0) + n);
    else if (p.m) by.set(p.m, (by.get(p.m) ?? 0) + (p.tk?.[4] ?? 1));
  }
  return [...by].sort((a, b) => b[1] - a[1])[0]?.[0] ?? "";
}

/**
 * Compares the work `inA` keeps with the work `inB` keeps: the person's
 * turns, each kept by its session and its start, and the merged pull
 * requests, each kept when one of the sessions that worked on it is at its
 * merge, so one may be in both. `now` is when the data's figures were
 * taken, in its time, which tells the pull requests whose 14 days have run;
 * `priced`, the models whose prices the costs rest on; `unfinished`, a
 * turn still running, by its session and start, which is left out.
 */
export function compare(
  d: CompareData,
  inA: Keeps,
  inB: Keeps,
  now: number,
  priced: (model: string) => boolean = () => true,
  unfinished: (s: number, t: number) => boolean = () => false,
): Comparison {
  const turns = personTurns(d, priced).filter((t) => !unfinished(t.s, d.prompts[t.prompts[0]].t));
  const merged = (d.prs ?? []).filter((p) => p.m != null && p.rq);
  const side = (keeps: Keeps) => {
    const ts = turns.filter((t) => keeps(t.s, d.prompts[t.prompts[0]].t)),
      prs = merged.filter((p) => (p.ws ?? []).some((s) => keeps(s, p.m!)));
    const facts: GroupFacts = {
      sessions: new Set(ts.map((t) => t.s)).size,
      turns: ts.length,
      prs: prs.length,
      hosts: shares(ts.map((t) => d.sessions[t.s].host ?? "claude")),
      models: shares(ts.map((t) => modelOf(d, t)).filter(Boolean)),
      projects: shares(ts.map((t) => d.projects[d.sessions[t.s].p] ?? "")),
      lasting: lasting(prs, now),
    };
    return { ts, prs, facts };
  };
  const a = side(inA),
    b = side(inB);
  const both = <U>(of: (u: U) => number | null, ua: U[], ub: U[]): Both => {
    const values = (us: U[]) => us.map(of).filter((v): v is number => v !== null);
    const ma = middle(values(ua)),
      mb = middle(values(ub));
    return { a: ma, b: mb, apart: apart(ma, mb) };
  };
  const ofTurns = (of: (t: Turn) => boolean | null): Both => {
    const share = (ts: Turn[]) => shareOf(ts.map(of).filter((v) => v !== null));
    const sa = share(a.ts),
      sb = share(b.ts);
    return { a: sa, b: sb, apart: apart(sa, sb) };
  };
  const turn = Object.fromEntries([
    ...Object.entries(TURN_MEDIANS).map(([k, f]) => [k, both(f, a.ts, b.ts)]),
    ...Object.entries(TURN_SHARES).map(([k, f]) => [k, ofTurns(f)]),
  ]) as Record<TurnMeasure, Both>;
  const pr = Object.fromEntries(Object.entries(PR_MEASURES).map(([k, f]) => [k, both(f, a.prs, b.prs)])) as Record<
    PrMeasure,
    Both
  >;
  return { groups: [a.facts, b.facts], turn, pr };
}
