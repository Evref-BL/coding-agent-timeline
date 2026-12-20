// The build's turns and calls: each prompt with what its turn's requests
// used and cost and what the agent said in it; each call, flattened, with
// its subagent, failure and plugins' kinds; the compactions and API errors;
// and each subagent's own turns.
import { clipEnds, kindOf } from "../calls.ts";
import type { CallReader } from "../calls.ts";
import { costOf, costParts, priced } from "../cost.ts";
import { CALL, FLAG, RECORD_ID } from "../data-rules.ts";
import type {
  AgentPrompt as OutAgentPrompt,
  Depth as InDepth,
  PageData,
  PluginData as OutPlugin,
  Prompt as OutPrompt,
  Request as OutRequest,
  AgentRequest as OutAgentRequest,
} from "../data.ts";
import { BuildError } from "../errors.ts";
import { FAIL_CLASSES } from "../failures.ts";
import { SHELLS, TOUCHES, shownPath } from "../files.ts";
import { inWork } from "../checks.ts";
import { AGAIN, editedBy, repeatsOf, workFlags } from "../outcomes.ts";
import { bisect, roundEven, roundTo, sorted } from "../text.ts";
import type { SubPrompt, Transcripts } from "../transcripts.ts";
import type { Plugin, PluginCall, Prompt, PromptKind, Usage } from "../types.ts";
import { ESTIMATED } from "../sources.ts";
import type { Placed } from "./sessions.ts";

/** The model a turn used most, the first of them on a tie. */
function mostUsed(models: Map<string, number>): string {
  let best = "",
    n = 0;
  for (const [m, k] of models) if (k > n) [best, n] = [m, k];
  return best;
}

/** A prompt's or a subagent's prompt's record as the page holds it, with
 * its record id: none for a record the transcript gave no id. */
const withId = <T extends object>(p: { id: string | null }, out: T): T =>
  p.id !== null && RECORD_ID.test(p.id) ? { id: p.id, ...out } : out;

/** Messages as [seconds after t, text], those in the window. */
const textsAt = (win: Placed["win"], list: [number, string][], t: number) =>
  list
    .filter(([x]) => !win || (x >= win[0] && x <= win[1]))
    .map(([x, text]): [number, string] => [Math.trunc(x - t) || 0, text]);

const KIND: Record<PromptKind, number> = { human: 0, command: 1, shell: 2, peer: 3, notification: 4 };
const PERSON: ReadonlySet<PromptKind> = new Set(["human", "command", "shell"]);

/** The turns placed: every prompt of the sessions placed, by session and
 * time, and the turn a session was in at a time, as an index into them;
 * the page's prompts, those whose turn is in the window, and the page's
 * prompt a session was in at a time, -1 for none or one the window leaves
 * out, and the page's prompt whose turn's figures hold a request, by its
 * id in the usage read; what each turn cost, and the models no price is known of, with how
 * many requests each made. */
export interface Turns {
  plist: Prompt[];
  promptAt: (sid: string, t: number) => number;
  prompts: OutPrompt[];
  /** The prompt shown whose turn holds a record at `t`, by its index in
   * prompts, or -1: for a subagent's, `turn`, the turn its reader gives it. */
  shownAt: (sid: string, t: number, turn?: string | null) => number;
  heldBy: (mid: string) => number;
  costs: number[];
  unpriced: Map<string, number>;
}

/** The turns of the sessions placed, with what their requests used and
 * cost, and what the agent said. It sets each placed session's prompts'
 * count and cost, in `placed.out`: call it once. */
export function placeTurns(read: Transcripts, placed: Placed): Turns {
  const { sidx, t0, win, clamp, inWin, out: sessions } = placed;
  // Prompts, by session and time; every call and token count belongs to the
  // last prompt of its session before it, but a subagent's calls and
  // requests, which belong to the prompt before their turn started.
  const plist = [...read.prompts.values()]
    .filter((p) => sidx.has(p.sid))
    .sort((a, b) => sidx.get(a.sid)! - sidx.get(b.sid)! || a.t - b.t);
  const bySession = new Map<string, { ts: number[]; idx: number[] }>(),
    position: number[] = [];
  plist.forEach((p, i) => {
    if (!bySession.has(p.sid)) bySession.set(p.sid, { ts: [], idx: [] });
    const g = bySession.get(p.sid)!;
    position.push(g.ts.length);
    g.ts.push(p.t);
    g.idx.push(i);
  });
  // Each prompt a person sent, numbered in its session's whole transcript,
  // whatever window the page shows of it, as a source that holds part of it
  // numbers it; and how many each session holds.
  const numbers = new Map<number, number>(),
    sent = new Map<string, number>();
  plist.forEach((p, i) => {
    if (!PERSON.has(p.kind)) return;
    // Never one a prompt before it has.
    const n = Math.max(p.n ?? 0, (sent.get(p.sid) ?? 0) + 1);
    sent.set(p.sid, n);
    numbers.set(i, n);
  });
  for (const [sid, n] of sent) sessions[sidx.get(sid)!].np = n;
  const promptAt = (sid: string, t: number) => {
    const g = bySession.get(sid);
    if (!g) return -1;
    const k = bisect(g.ts, t, true) - 1;
    return k >= 0 ? g.idx[k] : -1;
  };
  // Each session's turns' starts, in order.
  const turnStarts = new Map<string, number[]>();
  for (const [key, { t }] of read.turnStarts) {
    const sid = key.slice(0, key.indexOf("\0"));
    if (!bySession.has(sid)) continue;
    const l = turnStarts.get(sid);
    if (l) l.push(t);
    else turnStarts.set(sid, [t]);
  }
  for (const l of turnStarts.values()) l.sort((a, b) => a - b);
  // A subagent's call or request is in the turn its reader gives it, which
  // may have started before the prompt before it: one that still works when
  // the next prompt comes works for the turn that started it. That turn's
  // prompt comes at its start or after, before the next turn starts, as
  // Codex starts a turn just before its prompt; of two at once, the
  // person's. A turn with none, as one its host opened, is in the prompt
  // before its start; one that started before the session's first prompt,
  // as in a session this one continues, in the prompt before the record.
  const heldAt = (sid: string, t: number, turn: string | null) => {
    const started = turn ? read.turnStarts.get(`${sid}\0${turn}`)?.t : undefined,
      g = bySession.get(sid);
    if (started === undefined || started > t || !g) return promptAt(sid, t);
    const starts = turnStarts.get(sid)!,
      next = starts[bisect(starts, started, true)] ?? Infinity;
    const k = bisect(g.ts, started, false);
    if (k < g.ts.length && g.ts[k] < next && g.ts[k] <= t) {
      for (let j = k; j < g.ts.length && g.ts[j] === g.ts[k]; j++)
        if (PERSON.has(plist[g.idx[j]].kind)) return g.idx[j];
      return g.idx[k];
    }
    const before = promptAt(sid, started);
    return before >= 0 ? before : promptAt(sid, t);
  };

  const tokens = plist.map((): OutPrompt["tk"] => [0, 0, 0, 0, 0]),
    costs = plist.map(() => 0),
    // What each kind of token cost, input, cache writes, reads and output;
    // and what the subagents' requests cost of it.
    kindCosts = plist.map((): [number, number, number, number] => [0, 0, 0, 0]),
    subCosts = plist.map(() => 0),
    // The requests the timeline estimated, and what they cost.
    estimates = plist.map((): [number, number] => [0, 0]),
    models = plist.map(() => new Map<string, number>());
  // The largest context the main agent sent in each turn: its input, read
  // from the cache or written to it.
  const context = plist.map(() => 0);
  const unpriced = new Map<string, number>();
  // The turn whose figures hold each request.
  const holder = new Map<string, number>();
  for (const [mid, [sid, t, i, o, cr, cw, cw1h, web, model, fast, reasoning]] of read.usage) {
    if (model && !model.startsWith("<") && !priced(model)) unpriced.set(model, (unpriced.get(model) ?? 0) + 1);
    if (sidx.has(sid)) sessions[sidx.get(sid)!].cost += costOf(model, i, o, cr, cw, cw1h, web, fast);
    const agent = read.usageAgent.get(mid);
    const k = heldAt(sid, t, agent ? (read.usageTurn.get(mid) ?? null) : null);
    holder.set(mid, k);
    if (k >= 0) {
      const tk = tokens[k];
      tk[0] += i;
      tk[1] += o;
      tk[2] += cr;
      tk[3] += cw;
      tk[4] += 1;
      if (reasoning) tk[5] = (tk[5] ?? 0) + reasoning;
      const c = costOf(model, i, o, cr, cw, cw1h, web, fast),
        parts = costParts(model, i, o, cr, cw, cw1h, web, fast);
      costs[k] += c;
      if (parts) {
        const ck = kindCosts[k];
        ck[0] += parts.input;
        ck[1] += parts.cacheWrite + parts.cacheWrite1h;
        ck[2] += parts.cacheRead;
        ck[3] += parts.output;
      }
      if (agent) subCosts[k] += c;
      if (mid.startsWith(ESTIMATED)) [estimates[k][0], estimates[k][1]] = [estimates[k][0] + 1, estimates[k][1] + c];
      if (model && !model.startsWith("<")) models[k].set(model, (models[k].get(model) ?? 0) + 1);
      if (!agent) context[k] = Math.max(context[k], i + cr + cw);
    }
  }

  // A turn ends with the main agent's last message before the next prompt,
  // which comes after its last call when it closes with some text.
  const said = new Map(
    [...bySession.keys()].map((sid) => [sid, [...(read.said.get(sid) ?? [])].sort((a, b) => a - b)]),
  );
  const pEnd = plist.map((p, i) => {
    const g = bySession.get(p.sid)!,
      k = position[i];
    const next = k + 1 < g.ts.length ? g.ts[k + 1] : Infinity;
    const ts = said.get(p.sid)!;
    const j = bisect(ts, next, false) - 1;
    return j >= 0 && ts[j] > p.t ? ts[j] : p.t;
  });

  // The main agent's messages in each turn, and its answer: what it wrote
  // after its last call, none when the turn ended on a call.
  const lastCall = plist.map(() => 0);
  for (const c of read.calls.values()) {
    const k = !c.side && sidx.has(c.sid) ? promptAt(c.sid, c.t) : -1;
    if (k >= 0) lastCall[k] = Math.max(lastCall[k], c.seq);
  }
  const messages = plist.map((): [order: number, t: number, text: string][] => []);
  for (const [sid, t, order, text] of read.texts.values()) {
    const k = promptAt(sid, t);
    if (k >= 0) messages[k].push([order, t, text]);
  }
  // A turn's answer, the times of its messages and of its answer's, and its
  // messages before the answer with their text.
  const answer = (k: number): [reply: string, before: number[], after: number[], said: [number, string][]] => {
    const msgs = sorted(messages[k]);
    const ans = msgs.filter((m) => m[0] > lastCall[k]),
      before = msgs.filter((m) => m[0] <= lastCall[k]);
    const at = (ms: typeof msgs) =>
      [...new Set(ms.map((m) => Math.trunc(m[1] - plist[k].t) || 0))].sort((a, b) => a - b);
    return [ans.map((m) => m[2]).join("\n\n"), at(before), at(ans), before.map((m): [number, string] => [m[1], m[2]])];
  };

  // The prompts whose turn is in the window, by their index in plist.
  const pmap = plist.map(() => -1),
    prompts: OutPrompt[] = [];
  const shownAt = (sid: string, t: number, turn: string | null = null) => {
    const at = heldAt(sid, t, turn);
    return at >= 0 ? pmap[at] : -1;
  };
  plist.forEach((p, i) => {
    if (!inWin(p.t, pEnd[i])) return;
    pmap[i] = prompts.length;
    const t = win ? clamp(p.t) : p.t;
    const out: OutPrompt = withId(p, {
      s: sidx.get(p.sid)!,
      t: Math.trunc(t - t0),
      e: Math.trunc((win ? clamp(pEnd[i]) : pEnd[i]) - t0),
      k: KIND[p.kind],
      x: p.text,
      ...(numbers.has(i) && { n: numbers.get(i) }),
      br: p.branch,
      tk: tokens[i],
      m: mostUsed(models[i]),
      c: roundTo(costs[i], 3),
      ...(costs[i] && { ck: kindCosts[i].map((x) => roundTo(x, 3)) as OutPrompt["ck"] }),
      ...(subCosts[i] && { sc: roundTo(subCosts[i], 3) }),
    });
    if (models[i].size) out.mr = Object.fromEntries(models[i]);
    if (estimates[i][0]) out.es = [estimates[i][0], roundTo(estimates[i][1], 3)];
    if (context[i]) out.cx = context[i];
    let [reply, am, aa, msgs] = answer(i);
    // The agent's messages in the window, in seconds after the prompt as it is cut.
    if (win)
      [am, aa] = [am, aa].map((list) =>
        list
          .map((d) => p.t + d)
          .filter((x) => x >= win[0] && x <= win[1])
          .map((x) => Math.trunc(x - t)),
      );
    if (reply) out.a = reply;
    if (am.length) out.am = am;
    if (aa.length) out.aa = aa;
    const mx = textsAt(win, msgs, t);
    if (mx.length) out.mx = mx;
    prompts.push(out);
  });
  // Cut to a window, a session costs what its turns in it cost.
  if (win) {
    for (const o of sessions) o.cost = 0;
    plist.forEach((p, i) => {
      if (pmap[i] >= 0) sessions[sidx.get(p.sid)!].cost += costs[i];
    });
  }
  for (const o of sessions) o.cost = roundTo(o.cost, 2);
  const heldBy = (mid: string) => {
    const k = holder.get(mid) ?? -1;
    return k >= 0 ? pmap[k] : -1;
  };
  return { plist, promptAt, prompts, shownAt, heldBy, costs, unpriced };
}

/** What placing the calls takes beside the turns: the plugins, how calls
 * read and fail, and whether the page holds each call's id, and each one's
 * arguments and answer. */
export interface CallsTaken {
  plugins: Plugin[];
  reader: CallReader;
  failClass: (message: string) => string;
  failPattern: (message: string) => string;
  ids: boolean;
  depth: boolean;
}

/** The calls placed, as the page holds them: see PageData. `agents` and
 * their calls' times and order, by `aidx` of session and agent, are what
 * subagentTurns takes; `pkinds` and `pcalls`, by plugin, its kinds' calls
 * and the calls it kept fields of. */
export interface Calls {
  tools: string[];
  details: string[];
  flat: number[];
  touches: number[];
  callAgents: number[];
  agents: [s: number, agent: string][];
  aidx: Map<string, number>;
  cidx: Map<string, number>;
  agentSeqs: [t: number, seq: number][][];
  callIds: string[] | null;
  inDepth: InDepth | null;
  fails: number[];
  failPats: string[];
  failMsgs: string[];
  pkinds: Map<string, number[][]>;
  pcalls: Map<string, PluginCall[]>;
}

/** The calls of the sessions placed in the window, flattened: start,
 * duration in tenths of a second, the base's kind, session, flags (1
 * subagent, 2 error, 4 no result, 8 waits for the user's answer, and the
 * work's, see workFlags), tool, detail, prompt. */
export function placeCalls(read: Transcripts, placed: Placed, turns: Turns, o: CallsTaken): Calls {
  const { info, sidx, t0, win, clamp, inWin, out: sessions } = placed;
  const { plugins, reader, failClass, failPattern } = o;
  const tools: string[] = [],
    tidx = new Map<string, number>(),
    details = [""],
    didx = new Map([["", 0]]);
  const detailOf = (d: string) => {
    if (!didx.has(d)) {
      didx.set(d, details.length);
      details.push(d);
    }
    return didx.get(d)!;
  };
  const flat: number[] = [];
  // The files each call touched: call, file (a detail), touch.
  const touches: number[] = [];
  // Which subagent made each call, 0 for the main agent, k + 1 for the k-th
  // of agents: [session, the call that started it, or -1].
  const callAgents: number[] = [],
    agents: [s: number, agent: string][] = [],
    aidx = new Map<string, number>();
  const cidx = new Map<string, number>(),
    agentSeqs: [t: number, seq: number][][] = [];
  // Each call's id, which its reference spells.
  const callIds: string[] | null = o.ids ? [] : null;
  // Each call's arguments and answer, by call.
  const inDepth: InDepth | null = o.depth ? { args: [], answers: [] } : null;
  // Failed calls: call, class, pattern and message, the last two by index.
  const fails: number[] = [],
    failPats: string[] = [],
    fpidx = new Map<string, number>(),
    failMsgs: string[] = [];
  const fmidx = new Map<string, number>();
  const ordered = [...read.calls].filter(([, c]) => sidx.has(c.sid)).sort((a, b) => a[1].t - b[1].t);
  // What tells a call made again: its arguments' key, or a page's flag.
  const stepOf: { args?: string; again: boolean }[] = [];
  // By plugin: the calls each of its kinds takes, and the calls it kept
  // fields of, which its resources are made from.
  const pkinds = new Map<string, number[][]>(plugins.map((p) => [p.NAME, (p.KINDS ?? []).map(() => [])]));
  const pcalls = new Map<string, PluginCall[]>(plugins.map((p) => [p.NAME, []]));
  for (const [cid, c] of ordered) {
    const res = read.results.get(cid);
    const dur = res ? Math.max(0, res[0] - c.t) : 0;
    if (!inWin(c.t, c.t + dur)) continue;
    const [start, end] = win ? [clamp(c.t), clamp(c.t + dur)] : [c.t, c.t + dur];
    const cwd = info(c.sid).cwd ?? null;
    const flags =
      (c.side ? 1 : 0) |
      (res && res[1] ? 2 : 0) |
      (res ? 0 : 4) |
      (c.asks ? 8 : 0) |
      (c.work !== null
        ? c.work & ~AGAIN
        : workFlags(
            c.edits || c.files.some((t) => t.touch === "edit" && inWork(t.path, cwd)),
            c.check?.kind ?? null,
            c.check && res ? (c.checked ?? "unclear") : null,
          ));
    const label = reader.toolLabel(c.name);
    if (!tidx.has(label)) {
      tidx.set(label, tools.length);
      tools.push(label);
    }
    const d = detailOf(c.detail);
    const i = flat.length / CALL.size;
    for (const p of plugins) {
      const k = p.kindOf?.(c.name);
      if (k != null) {
        const ks = pkinds.get(p.NAME)!;
        if (!(Number.isInteger(k) && k >= 0 && k < ks.length))
          throw new BuildError(`plugin ${p.NAME}: kindOf gave ${JSON.stringify(k)}, and it has ${ks.length} kinds`);
        ks[k].push(i);
      }
      const f = (c.plugins ?? {})[p.NAME];
      if (f != null) {
        pcalls.get(p.NAME)!.push({
          i,
          t: start,
          end,
          name: c.name,
          ok: Boolean(res && !res[1]),
          project: sessions[sidx.get(c.sid)!].p,
          cwd: info(c.sid).cwd ?? "",
          fields: f,
        });
      }
    }
    const k = turns.shownAt(c.sid, c.t, c.side ? c.turn : null);
    if (res && res[1]) {
      const msg = res[2]!,
        pat = failPattern(msg);
      if (!fpidx.has(pat)) {
        fpidx.set(pat, failPats.length);
        failPats.push(pat);
      }
      if (!fmidx.has(msg)) {
        fmidx.set(msg, failMsgs.length);
        failMsgs.push(msg);
      }
      fails.push(i, FAIL_CLASSES.indexOf(failClass(msg)), fpidx.get(pat)!, fmidx.get(msg)!);
    }
    flat.push(
      Math.trunc(start - t0),
      roundEven((win ? end - start : dur) * 10),
      kindOf(c.name),
      sidx.get(c.sid)!,
      flags,
      tidx.get(label)!,
      d,
      k,
    );
    // Each by its path as files shows it, from the session's folder.
    if (!(res && res[1]) || SHELLS.has(c.name))
      for (const f of c.files)
        touches.push(i, detailOf(shownPath(f.path, info(c.sid).cwd ?? null)), TOUCHES.indexOf(f.touch));
    cidx.set(cid, i);
    stepOf.push({ args: c.args || undefined, again: c.work !== null && (c.work & AGAIN) !== 0 });
    if (c.side && c.agent) {
      const key = `${c.sid}\0${c.agent}`;
      if (!aidx.has(key)) {
        aidx.set(key, agents.length);
        agents.push([sidx.get(c.sid)!, c.agent]);
        agentSeqs.push([]);
      }
      agentSeqs[aidx.get(key)!].push([c.t, c.seq]);
      callAgents.push(aidx.get(key)! + 1);
    } else callAgents.push(0);
    callIds?.push(RECORD_ID.test(c.id) ? c.id : "");
    if (inDepth) {
      inDepth.args.push(c.inp);
      inDepth.answers.push(read.answers.has(cid) ? clipEnds(read.answers.get(cid)!) : null);
    }
  }
  // A failed call made again with the same arguments, as the page finds
  // repeats: by prompt, among each agent's calls.
  const byPrompt = new Map<number, number[]>();
  const cell = (i: number, k: keyof typeof CALL) => i * CALL.size + CALL[k];
  for (let i = 0; i < flat.length / CALL.size; i++) {
    const k = flat[cell(i, "prompt")];
    if (k < 0) continue;
    const list = byPrompt.get(k);
    if (list) list.push(i);
    else byPrompt.set(k, [i]);
  }
  for (const [k, cs] of byPrompt)
    repeatsOf(
      cs.map((i) => ({
        agent: callAgents[i],
        turn: k,
        tool: flat[cell(i, "tool")],
        detail: flat[cell(i, "detail")],
        failed: (flat[cell(i, "flags")] & FLAG.failed) !== 0,
        edits: editedBy(flat[cell(i, "flags")]),
        ...stepOf[i],
      })),
    ).forEach((r, n) => {
      if (r) flat[cell(cs[n], "flags")] |= AGAIN;
    });
  // A subagent that made requests in the window and no call is among the
  // agents too, with no call to draw.
  for (const [mid, [sid, at]] of read.usage) {
    const agent = read.usageAgent.get(mid);
    if (!agent || !sidx.has(sid) || !inWin(at, at)) continue;
    const key = `${sid}\0${agent}`;
    if (aidx.has(key)) continue;
    aidx.set(key, agents.length);
    agents.push([sidx.get(sid)!, agent]);
    agentSeqs.push([]);
  }
  return {
    tools,
    details,
    flat,
    touches,
    callAgents,
    agents,
    aidx,
    cidx,
    agentSeqs,
    callIds,
    inDepth,
    fails,
    failPats,
    failMsgs,
    pkinds,
    pcalls,
  };
}

/** The subagents as the page holds them: each one's session, the call
 * that started it, or -1, and its own id where it has one. */
export const agentsOf = (read: Transcripts, calls: Calls): PageData["agents"] =>
  calls.agents.map(([s, agent]) => [
    s,
    calls.cidx.get(read.spawns.get(agent)!) ?? -1,
    // Subagents inline in the session's transcript, as older versions
    // wrote them, share one name, which names none of them.
    ...(agent !== "sidechain" && RECORD_ID.test(agent) ? [agent] : []),
  ]) as PageData["agents"];

/** What a request would cost at API list prices, in US dollars: null where
 * its model has no known price; 0 where it names none, as cost counts it. */
const requestCost = ([, , i, o, cr, cw, cw1h, web, model, fast]: Usage): number | null =>
  priced(model) ? roundTo(costOf(model, i, o, cr, cw, cw1h, web, fast), 4) : !model || model.startsWith("<") ? 0 : null;

/** The main agent's compactions placed in the window, as eventsOf places
 * them, each with what its request would cost where a request counts it,
 * and 1 where the timeline estimated that. */
export const compactionsOf = (placed: Placed, read: Transcripts): NonNullable<PageData["compactions"]> =>
  eventsOf(placed, read.compactions).map(([t, s, manual, before, request]) => {
    const u = request === null ? undefined : read.usage.get(request);
    if (u === undefined) return [t, s, manual, before];
    return request!.startsWith(ESTIMATED)
      ? [t, s, manual, before, requestCost(u), 1]
      : [t, s, manual, before, requestCost(u)];
  });

/** Records of the sessions placed in the window, in time order, their time
 * from t0 and their session by index: the main agent's compactions, [time,
 * session, asked for, tokens before], or the API's errors, [time, session,
 * attempt, retries allowed, reason]. */
export const eventsOf = <R extends unknown[]>(placed: Placed, m: Map<string, [sid: string, t: number, ...rest: R]>) =>
  [...m.values()]
    .filter(([sid, t]) => placed.sidx.has(sid) && placed.inWin(t, t))
    .sort((a, b) => a[1] - b[1])
    .map(([sid, t, ...rest]): [number, number, ...R] => [Math.trunc(t - placed.t0), placed.sidx.get(sid)!, ...rest]);

/** What the plugins add: their kinds, with the calls each takes, and their
 * resources. */
export function pluginsOf(plugins: Plugin[], calls: Calls, t0: number): Record<string, OutPlugin> {
  const out: Record<string, OutPlugin> = {};
  for (const p of plugins) {
    out[p.NAME] = {
      label: p.LABEL,
      kinds: (p.KINDS ?? []).map((kd, j) => ({ ...kd, calls: calls.pkinds.get(p.NAME)![j] })),
      resources: p.resources ? p.resources(calls.pcalls.get(p.NAME)!, t0) : [],
    };
  }
  return out;
}

/** Each subagent's prompts, the one that started it and those sent to it
 * after, with the messages it wrote in each turn and its answer: what it
 * wrote after its last call in the turn; and the largest context its
 * requests sent until its next prompt. */
export function subagentTurns(read: Transcripts, placed: Placed, calls: Calls): OutAgentPrompt[] {
  const { t0, win, clamp, inWin } = placed;
  const { agents, aidx, agentSeqs } = calls;
  const subBy = agents.map((): { ps: SubPrompt[]; ms: [order: number, t: number, text: string][] } => ({
    ps: [],
    ms: [],
  }));
  for (const p of read.subPrompts.values()) subBy[aidx.get(`${p.sid}\0${p.agent}`) ?? -1]?.ps.push(p);
  for (const [sid, agent, t, order, text] of read.subTexts.values())
    subBy[aidx.get(`${sid}\0${agent}`) ?? -1]?.ms.push([order, t, text]);
  // Each subagent's requests: when, and the context each sent.
  const sent = agents.map((): [t: number, cx: number][] => []);
  for (const [mid, [sid, t, i, , cr, cw]] of read.usage) {
    const agent = read.usageAgent.get(mid);
    if (agent) sent[aidx.get(`${sid}\0${agent}`) ?? -1]?.push([t, i + cr + cw]);
  }
  const agentPrompts: OutAgentPrompt[] = [];
  subBy.forEach(({ ps, ms }, g) => {
    ps.sort((x, y) => x.t - y.t);
    ps.forEach((p, j) => {
      const next = j + 1 < ps.length ? ps[j + 1].t : Infinity,
        within = (t: number) => t >= p.t && t < next;
      const msgs = sorted(ms.filter((m) => within(m[1]))),
        seqs = agentSeqs[g].filter(([t]) => within(t));
      const end = Math.max(p.t, ...msgs.map((m) => m[1]), ...seqs.map(([t]) => t));
      if (!inWin(p.t, end)) return;
      const last = Math.max(0, ...seqs.map(([, seq]) => seq)),
        t = win ? clamp(p.t) : p.t;
      const offsets = (list: typeof msgs) =>
        [
          ...new Set(
            list
              .map((m) => m[1])
              .filter((x) => !win || (x >= win[0] && x <= win[1]))
              .map((x) => Math.trunc(x - t) || 0),
          ),
        ].sort((a, b) => a - b);
      const ans = msgs.filter((m) => m[0] > last),
        out: OutAgentPrompt = withId(p, { g, t: Math.trunc(t - t0), x: p.text, n: j + 1 });
      const reply = ans.map((m) => m[2]).join("\n\n"),
        am = offsets(msgs.filter((m) => m[0] <= last)),
        aa = offsets(ans);
      const mx = textsAt(
        win,
        msgs.filter((m) => m[0] <= last).map((m): [number, string] => [m[1], m[2]]),
        t,
      );
      if (reply) out.a = reply;
      if (am.length) out.am = am;
      if (aa.length) out.aa = aa;
      if (mx.length) out.mx = mx;
      // Its first prompt also holds the requests made before it was
      // recorded.
      const cx = sent[g].reduce((m, [at, c]) => ((j === 0 || at >= p.t) && at < next ? Math.max(m, c) : m), 0);
      if (cx) out.cx = cx;
      agentPrompts.push(out);
    });
  });
  return agentPrompts.sort((x, y) => x.t - y.t);
}

/** The model requests in the window, each on its own lane: a main agent's
 * with its turn, by the rule its turn's totals follow; a subagent's with the
 * prompt it worked for, the one before it, or its first, by the rule its
 * prompts' context follows, and the turn whose totals hold it. A request
 * whose model has no known price costs null; one that names none, 0, as
 * cost counts it. */
export function requestsOf(
  read: Transcripts,
  placed: Placed,
  turns: Turns,
  calls: Calls,
  agentPrompts: OutAgentPrompt[],
): { requests: OutRequest[]; agentRequests: OutAgentRequest[] } {
  const { sidx, t0, inWin } = placed;
  // Each subagent's prompts, when they were sent, as subagentTurns reads
  // them; and where each is in agentPrompts, by subagent and number.
  const times = calls.agents.map((): number[] => []);
  for (const p of read.subPrompts.values()) times[calls.aidx.get(`${p.sid}\0${p.agent}`) ?? -1]?.push(p.t);
  for (const ts of times) ts.sort((a, b) => a - b);
  const shown = new Map(agentPrompts.map((p, j) => [`${p.g}\0${p.n}`, j]));
  const requests: OutRequest[] = [],
    agentRequests: OutAgentRequest[] = [];
  for (const [mid, u] of read.usage) {
    const [sid, at, i, o, cr, cw] = u;
    if (!sidx.has(sid) || !inWin(at, at)) continue;
    const t = Math.trunc(at - t0),
      c = requestCost(u),
      estimated: [1] | [] = mid.startsWith(ESTIMATED) ? [1] : [];
    const agent = read.usageAgent.get(mid);
    if (!agent) {
      requests.push([t, sidx.get(sid)!, turns.shownAt(sid, at), i, o, cr, cw, c, ...estimated]);
      continue;
    }
    const g = calls.aidx.get(`${sid}\0${agent}`);
    if (g === undefined) continue;
    const n = Math.max(1, bisect(times[g], at, true));
    agentRequests.push([t, g, shown.get(`${g}\0${n}`) ?? -1, i, o, cr, cw, c, turns.heldBy(mid), ...estimated]);
  }
  const byTime = (a: OutRequest | OutAgentRequest, b: OutRequest | OutAgentRequest) => a[0] - b[0] || a[1] - b[1];
  return { requests: requests.sort(byTime), agentRequests: agentRequests.sort(byTime) };
}
