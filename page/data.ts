import { env } from "./environment.ts";
// The page's data: unpacked from its element, then decoded into the tables
// the page draws from.

import type { AgentRequest, LeftOut, PageData, PluginData, Request } from "../lib/data.ts";
import { COLOR_TOKEN, PAGE_KEYS, RESOURCE_KEY, USAGE_COST } from "../lib/data-rules.ts";
import { fmtUsd, lowerBound } from "./format.ts";
import { AGAIN, declinedOf, editedBy, outcomeOf, repeatsOf, waitsOf, type Outcome } from "../lib/outcomes.ts";

// The shell reads or validates the data before creating this instance.
export const D: PageData = env.data!;
export const T0 = D.t0;
export const PROMPT_KINDS = ["Prompt", "Command", "Shell", "From another session", "Notification"];
/** A turn's name, by its prompt: its number among those a person sent in
 * its session, and of how many with `of`, then its kind but a typed
 * prompt's; else its kind alone. */
export const turnName = (p: { k: number; n?: number }, of?: number) =>
  p.n ? `Prompt ${p.n}${of ? ` of ${of}` : ""}${p.k ? ` · ${PROMPT_KINDS[p.k]}` : ""}` : PROMPT_KINDS[p.k];
/** A subagent prompt's name: its number among its subagent's. */
export const agentPromptName = (p: { n?: number }) => (p.n ? `Subagent prompt ${p.n}` : "Subagent prompt");
export const cap = (s) => (s ? s[0].toUpperCase() + s.slice(1) : "");
const NUMS = ["no", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve"];
export const numWord = (n) => NUMS[n] ?? String(n);
// A count's noun, and the count with it: "1 call", "2 calls".
export const noun = (n, one, many = one + "s") => (n === 1 ? one : many);
export const counted = (n, one, many?) => {
  n = +n || 0;
  return `${n.toLocaleString()} ${noun(n, one, many)}`;
};
export const times = (n) => (n === 1 ? "once" : counted(n, "time"));
// A colour named by the data is one of the page's tokens.
const token = (c) => (COLOR_TOKEN.test(c || "") ? c : "ink-2");

// ---- Decoding -------------------------------------------------------------
// A call is 8 integers: start, duration in tenths, the base's kind, session,
// flags (1 subagent, 2 error, 4 no result, 8 waits for the user's answer),
// tool, detail, prompt.
export const N = (D.calls.length / 8) | 0;
export const cS = new Int32Array(N),
  cD = new Float32Array(N),
  cK = new Uint8Array(N),
  cSe = new Int32Array(N),
  cF = new Uint16Array(N),
  cT = new Int32Array(N),
  cDe = new Int32Array(N),
  cP = new Int32Array(N);
export let maxDur = 0;
for (let i = 0, j = 0; i < N; i++, j += 8) {
  const a = D.calls;
  cS[i] = a[j];
  cD[i] = a[j + 1] / 10;
  cK[i] = a[j + 2];
  cSe[i] = a[j + 3];
  cF[i] = a[j + 4];
  cT[i] = a[j + 5];
  cDe[i] = a[j + 6];
  cP[i] = a[j + 7];
  if (cD[i] > maxDur) maxDur = cD[i];
}
// Plugins: a context's data under its own name, drawn by the base. Their
// kinds come first, in the plugins' order, then the base's; a call's kind is
// the last plugin's that takes it, else the base's.
export const PLUGINS: [string, PluginData][] = Object.entries(D.plugins || {});
export const KINDS = [...PLUGINS.flatMap(([, p]) => p.kinds || []), ...D.kinds].map((k) => ({ ...k, c: token(k.c) }));
export const kindMark = KINDS.map((k) => "kind:" + k.n);
export const PK = KINDS.length - D.kinds.length;
for (let i = 0; i < N; i++) cK[i] += PK;
{
  let k = 0;
  for (const [, p] of PLUGINS)
    for (const kind of p.kinds || []) {
      for (const i of kind.calls) cK[i] = k;
      k++;
    }
}
// Resources: what the agents create, run and send calls to, by type, drawn in
// the colour of their plugin's first kind. Each item's calls in time order,
// and each call's item and how it was tied to it.
// A resource key names lanes, storage keys and markup. The build makes each
// a word of its own (checkResources); a sent page whose key is not gets one.
const resKeys = new Set();
const resourceKey = (k) => {
  let key = typeof k === "string" && RESOURCE_KEY.test(k) && !PAGE_KEYS.includes(k) && !resKeys.has(k) ? k : null;
  for (let n = 0; key == null; n++) if (!resKeys.has("res" + n) && !PAGE_KEYS.includes("res" + n)) key = "res" + n;
  resKeys.add(key);
  return key;
};
export const RT = PLUGINS.flatMap(([plugin, p]) =>
  (p.resources || []).map((r) => {
    const t = {
      key: resourceKey(r.key),
      name: r.name,
      one: r.one,
      many: r.many,
      how: r.how || [],
      items: r.items,
      tied: r.calls,
      plugin,
      color: token(p.kinds?.[0]?.c),
      itemCalls: r.items.map(() => []),
      callItem: new Int32Array(N).fill(-1),
      callHow: new Uint8Array(N),
      running: [],
    };
    for (let j = 0; j < t.tied.length; j += 3) {
      const i = t.tied[j],
        m = t.tied[j + 1];
      t.itemCalls[m].push(i);
      t.callItem[i] = m;
      t.callHow[i] = t.tied[j + 2];
    }
    return t;
  }),
);
export const S = D.sessions,
  P = D.prompts;
export const sessCalls = S.map(() => []);
for (let i = 0; i < N; i++) sessCalls[cSe[i]].push(i);
export const sessPrompts = S.map(() => []);
P.forEach((p, i) => sessPrompts[p.s].push(i));
// Subagents: which made each call (-1 the main agent), each one's session and
// the call that started it (-1 for none known), its calls and when they end.
export const AG = Array.isArray(D.agents) ? D.agents : [],
  cA = new Int32Array(N).fill(-1);
if (Array.isArray(D.callAgents) && D.callAgents.length === N) for (let i = 0; i < N; i++) cA[i] = D.callAgents[i] - 1;
export const agentCalls = AG.map(() => []),
  agentEnd = new Float64Array(AG.length).fill(-Infinity);
for (let i = 0; i < N; i++) {
  const a = cA[i];
  if (a >= 0) {
    agentCalls[a].push(i);
    agentEnd[a] = Math.max(agentEnd[a], cS[i] + cD[i]);
  }
}
export const sessAgents = S.map(() => []);
AG.forEach(([s], a) => {
  if (agentCalls[a].length) sessAgents[s].push(a);
});
export const agentName = (a) => {
  const c = AG[a][1];
  return (c >= 0 && D.details[cDe[c]]) || "Subagent";
};
// What subagents were told: the prompt that started each and those sent to
// it after, in time order, with its answer and the times of its messages.
// Each subagent's prompts, and each prompt's calls and end. Their mark takes
// the colour of the calls that start subagents.
export const AP = Array.isArray(D.agentPrompts) ? D.agentPrompts.filter((p) => p.g >= 0 && p.g < AG.length) : [];
export const agentPromptsOf = AG.map(() => []),
  apCalls = AP.map(() => []),
  apEnd = AP.map((p) => p.t + Math.max(0, ...(p.am || []), ...(p.aa || [])));
AP.forEach((p, j) => agentPromptsOf[p.g].push(j));
// Whether each subagent's requests sent a context the page holds.
export const agentHasContext = AG.map(() => false);
for (const p of AP) if (p.cx) agentHasContext[p.g] = true;
// The model requests: [time, lane, turn, input, output, read from the
// cache, written to it, cost or null when unknown, and 1 when estimated;
// a subagent's, the turn whose figures hold it before that]. A main agent's is on its
// session's lane, its turn an index into P; a subagent's on the subagent's
// lane, its turn an index into AP.
const apOf = new Int32Array((D.agentPrompts || []).length).fill(-1);
{
  let n = 0;
  (D.agentPrompts || []).forEach((p, k) => {
    if (p.g >= 0 && p.g < AG.length) apOf[k] = n++;
  });
}
export const REQ = (D.requests || [])
    .filter((r) => r[1] >= 0 && r[1] < S.length)
    .map(([t, s, k, ...rest]): Request => [t, s, k >= 0 && k < P.length ? k : -1, ...rest]),
  AREQ = (D.agentRequests || [])
    .filter((r) => r[1] >= 0 && r[1] < AG.length)
    .map(([t, g, j, ...rest]): AgentRequest => [t, g, j >= 0 ? (apOf[j] ?? -1) : -1, ...rest]);
// Each lane's requests, in time order: by session, and by subagent.
export const sessReqs = S.map(() => []),
  agentReqs = AG.map(() => []);
REQ.forEach((r, j) => sessReqs[r[1]].push(j));
AREQ.forEach((r, j) => agentReqs[r[1]].push(j));
/** Whether the timeline estimated a request: a main agent's, or a
 * subagent's, which holds one more. */
export const estimatedReq = (r: Request | AgentRequest, subagent: boolean) => r[subagent ? 9 : 8] === 1;
/** What the page says in place of a figure no source tells. */
export const UNTOLD = "not recorded";
/** Whether a session's source tells of each of `what`, types of record and
 * their fields: a page built from records files may hold sessions whose
 * model requests, or results, are unknown. */
export const tells = (s: number, ...what: string[]): boolean => !what.some((k) => S[s].lacks?.includes(k));
/** Whether a figure of the sessions shown is unknown: there are some, and the
 * source of none tells of all of `what`. */
export function allUntold(shown: (s: number) => boolean, ...what: string[]): boolean {
  let some = false;
  for (let s = 0; s < S.length; s++)
    if (shown(s)) {
      if (tells(s, ...what)) return false;
      some = true;
    }
  return some;
}
/** What the page says where the sessions shown have no record of type `what`:
 * there was none, as far as their sources tell. */
export const none = (shown: (s: number) => boolean, what: string): string =>
  allUntold(shown, what) ? UNTOLD : S.some((_, s) => shown(s) && !tells(s, what)) ? "None recorded" : "None";
/** How many calls a session made, or that its source does not tell. */
export const callCount = (s: number, n: number): string => (tells(s, "call") ? counted(n, "call") : `calls ${UNTOLD}`);
const priced = (s: number) => tells(s, ...USAGE_COST);
/** The sessions whose cost is unknown, said after a total cost. */
export const untold = (): string => {
  const n = S.filter((_, s) => !priced(s)).length;
  return n ? ` (${UNTOLD} for ${counted(n, "session")})` : "";
};
/** A cost, `cost`, of a session or of a part of it, as far as the session's
 * source lets it be told. */
export const costOf = (s: number, cost: number): string => {
  if (!priced(s)) return UNTOLD;
  return fmtUsd(cost) + (S[s].lacks?.some((k) => k.startsWith("usage.")) ? ", from the counts recorded" : "");
};
/** What a request measures: its cost, unknown as 0; its input, all of it;
 * or its output. */
export const reqValue = (r, m) => (m === "cost" ? r[7] || 0 : m === "input" ? r[3] + r[5] + r[6] : r[4]);
// The largest context of the page, a session's or a subagent's: the context
// rows' one scale.
export const CTX_MAX = [...P, ...AP].reduce((m, p) => Math.max(m, p.cx || 0), 0);
// The top of the request rows, by measure: the request that 1 in 100 of the
// page's pass, on a page of more than 100; else its largest. A few requests
// cost far more than the rest; a scale on the largest would flatten every
// other. And whether the top is the largest.
export const REQ_TOP: Record<string, number> = {},
  REQ_TOP_IS_MAX: Record<string, boolean> = {};
for (const m of ["cost", "input", "output"]) {
  const all = Float64Array.from([...REQ, ...AREQ], (r) => reqValue(r, m)).sort(),
    p99 = all.length > 100 ? all[Math.floor(all.length * 0.99)] : 0;
  REQ_TOP[m] = p99 || all[all.length - 1] || 0;
  REQ_TOP_IS_MAX[m] = !p99;
}
agentPromptsOf.forEach((js, g) => {
  let q = 0;
  for (const i of agentCalls[g]) {
    while (q + 1 < js.length && AP[js[q + 1]].t <= cS[i] + 1) q++;
    const j = js[q];
    if (j == null || AP[j].t > cS[i] + 1) continue;
    apCalls[j].push(i);
    apEnd[j] = Math.max(apEnd[j], cS[i] + cD[i]);
  }
});
export const apKind = ((a) => (a ? cK[a[1]] : -1))(AG.find(([, c]) => c >= 0));

// Per prompt: its calls, by kind, errors, when its turn ends.
export const pCalls = P.map(() => []),
  pKinds = P.map(() => Array.from({ length: KINDS.length }, () => 0)),
  pErr = new Int32Array(P.length),
  pEnd = P.map((p) => p.e ?? p.t),
  pSide = new Int32Array(P.length);
for (let i = 0; i < N; i++) {
  const k = cP[i];
  if (k < 0) continue;
  pCalls[k].push(i);
  pKinds[k][cK[i]]++;
  if (cF[i] & 2) pErr[k]++;
  if (cF[i] & 1) pSide[k]++;
  const e = cS[i] + cD[i];
  if (e > pEnd[k]) pEnd[k] = e;
}
// Where the main agent's work in each turn ends: its last message or the end
// of its last call, whichever is later, and never past the session's next
// prompt. A subagent's calls do not stretch it: one working in the
// foreground is in the call that started it.
export const wEnd = P.map((p) => p.e ?? p.t);
for (let i = 0; i < N; i++) {
  const k = cP[i];
  if (k >= 0 && !(cF[i] & 1)) wEnd[k] = Math.max(wEnd[k], cS[i] + cD[i]);
}
sessPrompts.forEach((ps) =>
  ps.forEach((k, j) => {
    if (j + 1 < ps.length) wEnd[k] = Math.min(wEnd[k], Math.max(P[k].t, P[ps[j + 1]].t));
  }),
);
// The main agent's context compactions, [time, session, asked for, tokens
// before], and the API's errors, [time, session, attempt, retries allowed,
// reason], in time order; and the turn each came in.
export const COMPACTIONS = D.compactions || [],
  API_ERRORS = D.apiErrors || [];
export const turnAt = (s, t) => {
  const ps = sessPrompts[s],
    j = lowerBound(ps, t + 0.5, (k) => P[k].t) - 1;
  return j >= 0 ? ps[j] : -1;
};
// A turn lasts until the subagents it sent prompts to have answered them.
// Each turn's subagent prompts, and the subagent each call started.
export const turnAP = P.map(() => []),
  spawnOf = new Int32Array(N).fill(-1);
AP.forEach((p, j) => {
  const k = turnAt(AG[p.g][0], p.t);
  if (k >= 0) {
    pEnd[k] = Math.max(pEnd[k], apEnd[j]);
    turnAP[k].push(j);
  }
});
AG.forEach(([, c], g) => {
  if (c >= 0) spawnOf[c] = g;
});
const eTurn = (list) => list.map((e) => turnAt(e[1], e[0]));
export const COMPACTION_TURN = eTurn(COMPACTIONS),
  API_ERROR_TURN = eTurn(API_ERRORS);
export const sessCompactions = S.map(() => []),
  sessApiErrors = S.map(() => []);
COMPACTIONS.forEach((e, j) => sessCompactions[e[1]].push(j));
API_ERRORS.forEach((e, j) => sessApiErrors[e[1]].push(j));
// The agents' work between a and b, in the sessions shown, or in one turn:
// the turns, to wEnd, less the calls that wait for the user's answer, and
// the main agent's other calls in them, those that ran at once counted once;
// the model
// requests by model, the largest context sent, the compactions and the
// API's errors.
export function work(a, b, shown, turn = -1) {
  const w = { span: 0, turns: 0, asked: 0, tools: 0, context: 0, models: new Map(), compactions: [], errors: [] };
  P.forEach((p, k) => {
    if (turn >= 0 ? k !== turn : !shown(p.s)) return;
    const lo = Math.max(p.t, a),
      hi = Math.min(wEnd[k], b);
    // A turn that only touches the range is not in it.
    if (hi < lo || (hi === lo && wEnd[k] > p.t)) return;
    w.turns += hi - lo;
    w.context = Math.max(w.context, p.cx || 0);
    for (const [m, n] of p.mr ? Object.entries(p.mr) : p.m ? [[p.m, p.tk ? p.tk[4] : 0]] : [])
      w.models.set(m, (w.models.get(m) || 0) + (+n || 0));
  });
  const run = new Map();
  for (let i = lowerBound(cS, a - maxDur, (v) => v); i < N && cS[i] <= b; i++) {
    const k = cP[i];
    if (cF[i] & 1 || k < 0 || (turn >= 0 ? k !== turn : !shown(cSe[i]))) continue;
    const x = Math.max(cS[i], a, P[k].t),
      y = Math.min(cS[i] + cD[i], b, wEnd[k]);
    if (y <= x) continue;
    if (cF[i] & 8) {
      w.asked += y - x;
      continue;
    }
    const r = run.get(cSe[i]);
    if (r && x <= r[1]) r[1] = Math.max(r[1], y);
    else {
      if (r) w.tools += r[1] - r[0];
      run.set(cSe[i], [x, y]);
    }
  }
  for (const r of run.values()) w.tools += r[1] - r[0];
  w.turns = Math.max(0, w.turns - w.asked);
  if (turn < 0)
    S.forEach((s, i) => {
      if (shown(i)) w.span += Math.max(0, Math.min(s.b, b) - Math.max(s.a, a));
    });
  const pickE = (list, at) =>
    list.filter((e, j) => (turn >= 0 ? at[j] === turn : e[0] >= a && e[0] <= b && shown(e[1])));
  w.compactions = pickE(COMPACTIONS, COMPACTION_TURN);
  w.errors = pickE(API_ERRORS, API_ERROR_TURN);
  return w;
}
// Failed calls: why (a class), the error message shared with others (a pattern),
// and what the call answered. The next call the main agent made in the same
// turn says how it went on.
export const FC = D.failClasses || [],
  FPAT = D.failPats || [],
  FMSG = D.failMsgs || [];
export const cFail = new Int32Array(N).fill(-1),
  fCls = [],
  fPat = [],
  fMsg = [];
for (let j = 0, a = D.fails || []; j < a.length; j += 4) {
  cFail[a[j]] = fCls.length;
  fCls.push(a[j + 1]);
  fPat.push(a[j + 2]);
  fMsg.push(a[j + 3]);
}
// What came of each turn's work: its outcome; each failed call made again,
// 1 after an edit, 2 with nothing edited between; each slow call's seconds,
// and the seconds of the slow answer before each call.
const declined = declinedOf(D);
const agentsKind = KINDS.findIndex((k) => k.n === "Agents");
// A page built before the work's flags holds none: no outcome, no loop.
export const WORKS = D.checkKinds !== undefined;
/** The kinds of checks, as the data names them: a call's flags give the
 * index of its check's. */
export const CHECKS: readonly string[] = D.checkKinds ?? [];
export const pOutcome = pCalls.map((cs) =>
    WORKS ? outcomeOf(cs.map((i) => ({ flags: cF[i], declined: declined.has(i) }))) : null,
  ),
  cRepeat = new Uint8Array(N),
  cSlow = new Float32Array(N),
  cAnswer = new Float32Array(N);
pCalls.forEach((cs, k) => {
  repeatsOf(
    cs.map((i) => ({
      agent: cA[i],
      turn: k,
      tool: cT[i],
      detail: cDe[i],
      failed: !!(cF[i] & 2),
      edits: editedBy(cF[i]),
      again: !!(cF[i] & AGAIN),
    })),
  ).forEach((r, n) => r && (cRepeat[cs[n]] = r.edited ? 1 : 2));
  waitsOf(
    cs.map((i) => ({
      agent: cA[i],
      turn: k,
      start: cS[i],
      end: cF[i] & 4 ? null : cS[i] + cD[i],
      waits: !!(cF[i] & 8) || cK[i] === agentsKind || declined.has(i),
    })),
    (agent) => (agent === -1 ? P[k].t : null),
  ).forEach((w, n) => ((cSlow[cs[n]] = w.call), (cAnswer[cs[n]] = w.answer)));
});
// A person's turn, as compare counts them: their prompt, and the
// notifications and messages that follow it in its session; its outcome by
// its first prompt.
export const tOutcome: (Outcome | null)[] = P.map(() => null);
if (WORKS) {
  const open = new Map<number, number>(),
    turnCalls = new Map<number, number[]>();
  P.forEach((p, k) => {
    if (p.k <= 2) open.set(p.s, k);
    const at = open.get(p.s);
    if (at === undefined) return;
    const list = turnCalls.get(at);
    if (list) list.push(...pCalls[k]);
    else turnCalls.set(at, pCalls[k].slice());
  });
  for (const [k, cs] of turnCalls)
    if (cs.length)
      tOutcome[k] = outcomeOf(
        cs.sort((x, y) => cS[x] - cS[y] || x - y).map((i) => ({ flags: cF[i], declined: declined.has(i) })),
      );
}
export const FAIL_TIPS = {
  exception: "The tool raised an error while it ran: an exception, an internal error",
  compilation: "The code it was sent did not compile",
  "input schema": "The arguments did not fit the tool's input schema",
  domain: "The tool refused what was asked: nothing found, already there, not possible",
  timeout: "The call ran out of time",
  unreachable: "The server behind the tool did not answer: not running, connection refused or closed",
  "refused by the host": "The agent's host refused the call: a permission check, a hook, a file not read first",
  declined: "The user declined or interrupted the call",
  "exit code": "A shell command ended with an exit code other than 0",
  other: "None of the above",
};
export const NEXT = [
  "same call again",
  "same tool, other arguments",
  "fell back to running code",
  "went to the shell",
  "looked for a tool",
  "another tool",
  "ended the turn",
];
export const cNext = new Int32Array(N).fill(-1);
pCalls.forEach((cs) => {
  let prev = -1;
  for (const i of cs) {
    if (cF[i] & 1) continue;
    if (prev >= 0) cNext[prev] = i;
    prev = i;
  }
});
export function nextMove(i) {
  const j = cNext[i];
  if (j < 0) return 6;
  const a = D.tools[cT[i]],
    b = D.tools[cT[j]];
  if (a === b) return cDe[i] === cDe[j] ? 0 : 1;
  if (/(?:evaluate|eval|run_code|execute_code)$/.test(b)) return 2;
  if (b === "Bash") return 3;
  if (/(?:tool_search|tool_get|ToolSearch)$/.test(b)) return 4;
  return 5;
}
// Repositories: local ones, and those only GitHub names.
export const repoNames = [],
  repoIdx = new Map();
export const repoOf = (name) => {
  const k = name.toLowerCase();
  if (!repoIdx.has(k)) {
    repoIdx.set(k, repoNames.length);
    repoNames.push(name);
  }
  return repoIdx.get(k);
};
D.repos.forEach(repoOf);
export const commitsBy = [],
  prsBy = [],
  relBy = [];
const ensure = (arr, i) => (arr[i] ||= []);
D.commits.forEach((c, i) => ensure(commitsBy, c[1]).push(i));
D.prs.forEach((p, i) => ensure(prsBy, repoOf(p.r)).push(i));
D.releases.forEach((r, i) => ensure(relBy, repoOf(r.r)).push(i));
export const pCommits = P.map(() => []),
  pPrs = P.map(() => []);
// A repository's projects: those of the sessions that worked in it, and of
// those that committed to it or opened its pull requests.
export const prRepo = D.prs.map((p) => repoOf(p.r));
export const repoProj = repoNames.map(() => new Set());
(D.repoProjects || []).forEach((ps, i) => ps.forEach((p) => repoProj[repoOf(D.repos[i])].add(p)));
D.commits.forEach((c) => {
  if (c[4] >= 0) repoProj[c[1]].add(S[c[4]].p);
});
D.prs.forEach((p, i) => {
  if (p.s >= 0) repoProj[prRepo[i]].add(S[p.s].p);
});
D.commits.forEach((c, i) => {
  if (c[5] >= 0) pCommits[c[5]].push(i);
});
D.prs.forEach((p, i) => {
  if (p.k >= 0) pPrs[p.k].push(i);
});

export let dataEnd = 0,
  dataStart = Infinity;
S.forEach((s) => {
  dataStart = Math.min(dataStart, s.a);
  dataEnd = Math.max(dataEnd, s.b);
});
D.commits.forEach((c) => {
  dataEnd = Math.max(dataEnd, c[0]);
});
D.prs.forEach((p) => {
  dataEnd = Math.max(dataEnd, p.m ?? p.c ?? p.a);
});
D.releases.forEach((r) => {
  dataEnd = Math.max(dataEnd, r.t);
});
if (D.span) [dataStart, dataEnd] = D.span;
export const nowRel = D.span ? D.span[1] : Math.max(dataEnd, Math.floor(Date.now() / 1000) - T0);
export const leftOut = (what) => (D.left || []).includes(what);
// What an export may leave out (see Export).
export const EXPORT_KEEP: Record<LeftOut, string> = {
  prompts: "Prompt text",
  answers: "Agent answers",
  titles: "Session titles",
  branches: "Branch names",
  subjects: "Commit messages and pull request titles",
  details: "Call details: commands, paths, arguments",
  fails: "Failure messages",
  search: "Search text",
  depth: "Each call's arguments and answer",
  logs: "Logs from this machine",
};
// A session's report, which the report command builds: sent privately to the
// maintainers who ask for it, its export starts with only what holds nothing
// private.
export const REPORT = Boolean(D.report);
// What a report found on the machine: its own facts, then what the tools
// that ran say of it, each section under its tool's name.
export const EVIDENCE = D.evidence || [];
export const isLog = (x) => typeof x.text === "string";
