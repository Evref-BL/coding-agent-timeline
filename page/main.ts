// The data sits in its own element, packed (JSON, gzip, base64), read once and
// emptied: the page as it was served, data aside, is what an export clones
// (see Export).
async function unpack(text) {
  const bin = atob(text.trim()), bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"))).text();
}
async function pack(text) {
  const bytes = new Uint8Array(await new Response(new Blob([text]).stream().pipeThrough(new CompressionStream("gzip"))).arrayBuffer());
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}
const dataEl = document.getElementById("data");
const D = JSON.parse(await unpack(dataEl.textContent));
dataEl.textContent = "";
const SKELETON = document.documentElement.cloneNode(true);
const T0 = D.t0;
const PROMPT_KINDS = ["Prompt", "Command", "Shell", "From another session", "Notification"];
const cap = s => s ? s[0].toUpperCase() + s.slice(1) : "";
const NUMS = ["no", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve"];
const numWord = n => NUMS[n] ?? String(n);
// A count's noun, and the count with it: "1 call", "2 calls".
const noun = (n, one, many = one + "s") => n === 1 ? one : many;
const counted = (n, one, many) => { n = +n || 0; return `${n.toLocaleString()} ${noun(n, one, many)}`; };
const times = n => n === 1 ? "once" : counted(n, "time");
// A colour named by the data is one of the page's tokens.
const token = c => /^[\w-]+$/.test(c || "") ? c : "ink-2";

// ---- Decoding -------------------------------------------------------------
// A call is 8 integers: start, duration in tenths, the base's kind, session,
// flags (1 subagent, 2 error, 4 no result, 8 waits for the user's answer),
// tool, detail, prompt.
const N = (D.calls.length / 8) | 0;
const cS = new Int32Array(N), cD = new Float32Array(N), cK = new Uint8Array(N), cSe = new Int32Array(N),
  cF = new Uint8Array(N), cT = new Int32Array(N), cDe = new Int32Array(N), cP = new Int32Array(N);
let maxDur = 0;
for (let i = 0, j = 0; i < N; i++, j += 8) {
  const a = D.calls;
  cS[i] = a[j]; cD[i] = a[j + 1] / 10; cK[i] = a[j + 2]; cSe[i] = a[j + 3]; cF[i] = a[j + 4];
  cT[i] = a[j + 5]; cDe[i] = a[j + 6]; cP[i] = a[j + 7];
  if (cD[i] > maxDur) maxDur = cD[i];
}
// Plugins: a context's data under its own name, drawn by the base. Their
// kinds come first, in the plugins' order, then the base's; a call's kind is
// the last plugin's that takes it, else the base's.
const PLUGINS = Object.entries(D.plugins || {});
const KINDS = [...PLUGINS.flatMap(([, p]) => p.kinds || []), ...D.kinds].map(k => ({ ...k, c: token(k.c) }));
const kindMark = KINDS.map(k => "kind:" + k.n);
const PK = KINDS.length - D.kinds.length;
for (let i = 0; i < N; i++) cK[i] += PK;
{ let k = 0; for (const [, p] of PLUGINS) for (const kind of p.kinds || []) { for (const i of kind.calls) cK[i] = k; k++; } }
// Resources: what the agents create, run and send calls to, by type, drawn in
// the colour of their plugin's first kind. Each item's calls in time order,
// and each call's item and how it was tied to it.
// A resource key names lanes, storage keys and markup. The build makes each
// a word of its own (checkResources); a sent page whose key is not gets one.
const PAGE_KEYS = ["repos", "sessions", "groups", "sort", "prompts", "commits", "prs", "rels", "calls", "kinds", "tools"], resKeys = new Set();
const resourceKey = k => {
  let key = typeof k === "string" && /^[A-Za-z][\w-]*$/.test(k) && !PAGE_KEYS.includes(k) && !resKeys.has(k) ? k : null;
  for (let n = 0; key == null; n++) if (!resKeys.has("res" + n) && !PAGE_KEYS.includes("res" + n)) key = "res" + n;
  resKeys.add(key);
  return key;
};
const RT = PLUGINS.flatMap(([plugin, p]) => (p.resources || []).map(r => {
  const t = { key: resourceKey(r.key), name: r.name, one: r.one, many: r.many, how: r.how || [], items: r.items, tied: r.calls, plugin,
    color: token(p.kinds?.[0]?.c), itemCalls: r.items.map(() => []), callItem: new Int32Array(N).fill(-1), callHow: new Uint8Array(N), running: [] };
  for (let j = 0; j < t.tied.length; j += 3) { const i = t.tied[j], m = t.tied[j + 1]; t.itemCalls[m].push(i); t.callItem[i] = m; t.callHow[i] = t.tied[j + 2]; }
  return t;
}));
const S = D.sessions, P = D.prompts;
const sessCalls = S.map(() => []);
for (let i = 0; i < N; i++) sessCalls[cSe[i]].push(i);
const sessPrompts = S.map(() => []);
P.forEach((p, i) => sessPrompts[p.s].push(i));
// Subagents: which made each call (-1 the main agent), each one's session and
// the call that started it (-1 for none known), its calls and when they end.
const AG = Array.isArray(D.agents) ? D.agents : [], cA = new Int32Array(N).fill(-1);
if (Array.isArray(D.callAgents) && D.callAgents.length === N) for (let i = 0; i < N; i++) cA[i] = D.callAgents[i] - 1;
const agentCalls = AG.map(() => []), agentEnd = new Float64Array(AG.length).fill(-Infinity);
for (let i = 0; i < N; i++) { const a = cA[i]; if (a >= 0) { agentCalls[a].push(i); agentEnd[a] = Math.max(agentEnd[a], cS[i] + cD[i]); } }
const sessAgents = S.map(() => []);
AG.forEach(([s], a) => { if (agentCalls[a].length) sessAgents[s].push(a); });
const agentName = a => { const c = AG[a][1]; return (c >= 0 && D.details[cDe[c]]) || "Subagent"; };
// What subagents were told: the prompt that started each and those sent to
// it after, in time order, with its answer and the times of its messages.
// Each subagent's prompts, and each prompt's calls and end. Their mark takes
// the colour of the calls that start subagents.
const AP = Array.isArray(D.agentPrompts) ? D.agentPrompts.filter(p => p.g >= 0 && p.g < AG.length) : [];
const agentPromptsOf = AG.map(() => []), apCalls = AP.map(() => []), apEnd = AP.map(p => p.t + Math.max(0, ...(p.am || []), ...(p.aa || [])));
AP.forEach((p, j) => agentPromptsOf[p.g].push(j));
agentPromptsOf.forEach((js, g) => {
  let q = 0;
  for (const i of agentCalls[g]) {
    while (q + 1 < js.length && AP[js[q + 1]].t <= cS[i] + 1) q++;
    const j = js[q]; if (j == null || AP[j].t > cS[i] + 1) continue;
    apCalls[j].push(i); apEnd[j] = Math.max(apEnd[j], cS[i] + cD[i]);
  }
});
const apKind = (a => a ? cK[a[1]] : -1)(AG.find(([, c]) => c >= 0));

// Per prompt: its calls, by kind, errors, when its turn ends.
const pCalls = P.map(() => []), pKinds = P.map(() => new Array(KINDS.length).fill(0)), pErr = new Int32Array(P.length),
  pEnd = P.map(p => p.e ?? p.t), pSide = new Int32Array(P.length);
for (let i = 0; i < N; i++) {
  const k = cP[i]; if (k < 0) continue;
  pCalls[k].push(i); pKinds[k][cK[i]]++;
  if (cF[i] & 2) pErr[k]++;
  if (cF[i] & 1) pSide[k]++;
  const e = cS[i] + cD[i]; if (e > pEnd[k]) pEnd[k] = e;
}
// Where the main agent's work in each turn ends: its last message or the end
// of its last call, whichever is later, and never past the session's next
// prompt. A subagent's calls do not stretch it: one working in the
// foreground is in the call that started it.
const wEnd = P.map(p => p.e ?? p.t);
for (let i = 0; i < N; i++) { const k = cP[i]; if (k >= 0 && !(cF[i] & 1)) wEnd[k] = Math.max(wEnd[k], cS[i] + cD[i]); }
sessPrompts.forEach(ps => ps.forEach((k, j) => { if (j + 1 < ps.length) wEnd[k] = Math.min(wEnd[k], Math.max(P[k].t, P[ps[j + 1]].t)); }));
// The main agent's context compactions, [time, session, asked for, tokens
// before], and the API's errors, [time, session, attempt, retries allowed,
// reason], in time order; and the turn each came in.
const COMPACTIONS = D.compactions || [], API_ERRORS = D.apiErrors || [];
const turnAt = (s, t) => { const ps = sessPrompts[s], j = lowerBound(ps, t + .5, k => P[k].t) - 1; return j >= 0 ? ps[j] : -1; };
// A turn lasts until the subagents it sent prompts to have answered them.
// Each turn's subagent prompts, and the subagent each call started.
const turnAP = P.map(() => []), spawnOf = new Int32Array(N).fill(-1);
AP.forEach((p, j) => { const k = turnAt(AG[p.g][0], p.t); if (k >= 0) { pEnd[k] = Math.max(pEnd[k], apEnd[j]); turnAP[k].push(j); } });
AG.forEach(([, c], g) => { if (c >= 0) spawnOf[c] = g; });
const eTurn = list => list.map(e => turnAt(e[1], e[0]));
const COMPACTION_TURN = eTurn(COMPACTIONS), API_ERROR_TURN = eTurn(API_ERRORS);
const sessCompactions = S.map(() => []), sessApiErrors = S.map(() => []);
COMPACTIONS.forEach((e, j) => sessCompactions[e[1]].push(j));
API_ERRORS.forEach((e, j) => sessApiErrors[e[1]].push(j));
// The agents' work between a and b, in the sessions shown, or in one turn:
// the turns, to wEnd, less the calls that wait for the user's answer, and
// the main agent's other calls in them, those that ran at once counted once;
// the model
// requests by model, the largest context sent, the compactions and the
// API's errors.
function work(a, b, shown, turn = -1) {
  const w = { span: 0, turns: 0, asked: 0, tools: 0, context: 0, models: new Map(), compactions: [], errors: [] };
  P.forEach((p, k) => {
    if (turn >= 0 ? k !== turn : !shown(p.s)) return;
    const lo = Math.max(p.t, a), hi = Math.min(wEnd[k], b);
    // A turn that only touches the range is not in it.
    if (hi < lo || (hi === lo && wEnd[k] > p.t)) return;
    w.turns += hi - lo;
    w.context = Math.max(w.context, p.cx || 0);
    for (const [m, n] of p.mr ? Object.entries(p.mr) : p.m ? [[p.m, p.tk ? p.tk[4] : 0]] : [])
      w.models.set(m, (w.models.get(m) || 0) + (+n || 0));
  });
  const run = new Map();
  for (let i = lowerBound(cS, a - maxDur, v => v); i < N && cS[i] <= b; i++) {
    const k = cP[i];
    if ((cF[i] & 1) || k < 0 || (turn >= 0 ? k !== turn : !shown(cSe[i]))) continue;
    const x = Math.max(cS[i], a, P[k].t), y = Math.min(cS[i] + cD[i], b, wEnd[k]); if (y <= x) continue;
    if (cF[i] & 8) { w.asked += y - x; continue; }
    const r = run.get(cSe[i]);
    if (r && x <= r[1]) r[1] = Math.max(r[1], y);
    else { if (r) w.tools += r[1] - r[0]; run.set(cSe[i], [x, y]); }
  }
  for (const r of run.values()) w.tools += r[1] - r[0];
  w.turns = Math.max(0, w.turns - w.asked);
  if (turn < 0) S.forEach((s, i) => { if (shown(i)) w.span += Math.max(0, Math.min(s.b, b) - Math.max(s.a, a)); });
  const pickE = (list, at) => list.filter((e, j) => turn >= 0 ? at[j] === turn : e[0] >= a && e[0] <= b && shown(e[1]));
  w.compactions = pickE(COMPACTIONS, COMPACTION_TURN);
  w.errors = pickE(API_ERRORS, API_ERROR_TURN);
  return w;
}
// Failed calls: why (a class), the error message shared with others (a pattern),
// and what the call answered. The next call the main agent made in the same
// turn says how it went on.
const FC = D.failClasses || [], FPAT = D.failPats || [], FMSG = D.failMsgs || [];
const cFail = new Int32Array(N).fill(-1), fCls = [], fPat = [], fMsg = [];
for (let j = 0, a = D.fails || []; j < a.length; j += 4) {
  cFail[a[j]] = fCls.length; fCls.push(a[j + 1]); fPat.push(a[j + 2]); fMsg.push(a[j + 3]);
}
const FAIL_TIPS = {
  exception: "The tool raised an error while it ran: an exception, an internal error",
  compilation: "The code it was sent did not compile",
  "input schema": "The arguments did not fit the tool's input schema",
  domain: "The tool refused what was asked: nothing found, already there, not possible",
  timeout: "The call ran out of time",
  unreachable: "The server behind the tool did not answer: not running, connection refused or closed",
  "refused by the host": "Claude Code refused the call: a permission check, a hook, a file not read first",
  declined: "The user declined or interrupted the call",
  "exit code": "A shell command ended with an exit code other than 0",
  other: "None of the above",
};
const NEXT = ["same call again", "same tool, other arguments", "fell back to running code", "went to the shell",
  "looked for a tool", "another tool", "ended the turn"];
const cNext = new Int32Array(N).fill(-1);
pCalls.forEach(cs => { let prev = -1; for (const i of cs) { if (cF[i] & 1) continue; if (prev >= 0) cNext[prev] = i; prev = i; } });
function nextMove(i) {
  const j = cNext[i]; if (j < 0) return 6;
  const a = D.tools[cT[i]], b = D.tools[cT[j]];
  if (a === b) return cDe[i] === cDe[j] ? 0 : 1;
  if (/(?:evaluate|eval|run_code|execute_code)$/.test(b)) return 2;
  if (b === "Bash") return 3;
  if (/(?:tool_search|tool_get|ToolSearch)$/.test(b)) return 4;
  return 5;
}
function failMatch(i) {
  const f = cFail[i], q = state.fsel; if (f < 0 || !q) return false;
  return q.c != null ? fCls[f] === q.c : q.p != null ? fPat[f] === q.p : q.t != null ? cT[i] === q.t : nextMove(i) === q.n && !(cF[i] & 1);
}
// Repositories: local ones, and those only GitHub names.
const repoNames = [], repoIdx = new Map();
const repoOf = name => { const k = name.toLowerCase(); if (!repoIdx.has(k)) { repoIdx.set(k, repoNames.length); repoNames.push(name); } return repoIdx.get(k); };
D.repos.forEach(repoOf);
const commitsBy = [], prsBy = [], relBy = [];
const ensure = (arr, i) => (arr[i] ||= []);
D.commits.forEach((c, i) => ensure(commitsBy, c[1]).push(i));
D.prs.forEach((p, i) => ensure(prsBy, repoOf(p.r)).push(i));
D.releases.forEach((r, i) => ensure(relBy, repoOf(r.r)).push(i));
const pCommits = P.map(() => []), pPrs = P.map(() => []);
// A repository's projects: those of the sessions that worked in it, and of
// those that committed to it or opened its pull requests.
const prRepo = D.prs.map(p => repoOf(p.r));
const repoProj = repoNames.map(() => new Set());
(D.repoProjects || []).forEach((ps, i) => ps.forEach(p => repoProj[repoOf(D.repos[i])].add(p)));
D.commits.forEach(c => { if (c[4] >= 0) repoProj[c[1]].add(S[c[4]].p); });
D.prs.forEach((p, i) => { if (p.s >= 0) repoProj[prRepo[i]].add(S[p.s].p); });
const repoInProject = r => state.project < 0 || repoProj[r].has(state.project);
D.commits.forEach((c, i) => { if (c[5] >= 0) pCommits[c[5]].push(i); });
D.prs.forEach((p, i) => { if (p.k >= 0) pPrs[p.k].push(i); });

let dataEnd = 0, dataStart = Infinity;
S.forEach(s => { dataStart = Math.min(dataStart, s.a); dataEnd = Math.max(dataEnd, s.b); });
D.commits.forEach(c => { dataEnd = Math.max(dataEnd, c[0]); });
D.prs.forEach(p => { dataEnd = Math.max(dataEnd, p.m ?? p.c ?? p.a); });
D.releases.forEach(r => { dataEnd = Math.max(dataEnd, r.t); });
if (D.span) [dataStart, dataEnd] = D.span;
const nowRel = D.span ? D.span[1] : Math.max(dataEnd, Math.floor(Date.now() / 1000) - T0);
const leftOut = what => (D.left || []).includes(what);
// What an export may leave out (see Export).
const EXPORT_KEEP = { prompts: "Prompt text", answers: "Agent answers", titles: "Session titles", branches: "Branch names",
  subjects: "Commit messages and pull request titles", details: "Call details: commands, paths, arguments", fails: "Failure messages", search: "Search text",
  depth: "Each call's arguments and answer", logs: "Logs from this machine" };
// A session's report, which the report command builds: sent privately to the
// maintainers who ask for it, its export starts with only what holds nothing
// private.
const REPORT = Boolean(D.report);
// What a report found on the machine: its own facts, then what the tools
// that ran say of it, each section under its tool's name.
const EVIDENCE = D.evidence || [];
const isLog = x => typeof x.text === "string";

// ---- Formatting -----------------------------------------------------------
const dfFull = new Intl.DateTimeFormat(undefined, { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
const dfFullSec = new Intl.DateTimeFormat(undefined, { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", second: "2-digit" });
const dfDay = new Intl.DateTimeFormat(undefined, { weekday: "short", day: "numeric", month: "short" });
const dfTime = new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit" });
const dfSec = new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit", second: "2-digit" });
const dateOf = t => new Date((T0 + t) * 1000);
const fmt = t => dfFull.format(dateOf(t));
// In an export, a time at the edge of its range was clipped to it.
const fmtIn = t => D.span && t <= D.span[0] ? "before this view" : D.span && t >= D.span[1] ? "after this view" : fmt(t);
const fmtDur = s => {
  if (s < 1) return s.toFixed(1) + " s";
  if (s < 60) return Math.round(s) + " s";
  if (s < 3600) { const m = Math.floor(s / 60), r = Math.round(s % 60); return r ? `${m} min ${r} s` : `${m} min`; }
  const h = Math.floor(s / 3600), m = Math.round((s % 3600) / 60);
  return m ? `${h} h ${m} min` : `${h} h`;
};
const fmtWork = s => s > 0 ? fmtDur(s) : "0 s";
const fmtUsd = c => "$" + ((c = +c || 0) >= 100 ? Math.round(c).toLocaleString() : c.toFixed(c >= 10 ? 1 : 2));
// What a cost at API prices rests on: the list prices of the models named,
// and where they come from.
const WORK_TIP = "less the time the agent waited for your answers, summed over the sessions";
const COST_TIP = "would cost at API list prices (subagents included), estimated from their token counts";
function priceTip(models) {
  const ms = [...models], rows = (D.prices?.rows || []).filter(([prefix]) => ms.some(m => m.startsWith(prefix)));
  if (!rows.length) return "";
  const usd = v => "$" + (Number.isInteger(v) ? v : v.toFixed(2));
  return `\n\nList prices, $ per million tokens of input / output / cache read:\n` +
    rows.map(([m, i, o, r, long, times]) => `${m}: ${usd(i)} / ${usd(o)} / ${usd(r)}${long ? `, ${times}× for a prompt over ${fmtN(long)} tokens` : ""}`).join("\n") +
    `\nWriting to the cache costs 1.25× input for five minutes, 2× for an hour; fast mode doubles it all; a web search costs $0.01.` +
    (D.prices.ref ? `\nFrom ${D.prices.ref}` : "");
}
const fmtN = n => (n = +n || 0) >= 1e6 ? (n / 1e6).toFixed(n >= 1e7 ? 0 : 1) + "M" : n >= 1e4 ? Math.round(n / 1e3) + "k" : n.toLocaleString();
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
// A link from the data opens only a web page.
const webUrl = u => /^https?:\/\//i.test(u || "") ? u : "";
// GitHub numbers pull requests #n, GitLab merge requests !n.
const prNum = p => (p.gl ? "!" : "#") + p.n;

// ---- Search ---------------------------------------------------------------
// One query finds sessions (name, project or id), prompts, repositories
// (name), commits (message or hash), pull requests (title or number),
// releases, resources (name) and calls (tool or detail). Worked out once per
// query and filter, then read by the drawing and the panel.
// The scope says which kinds it looks in: all of them, or any few.
const SCOPES = { sessions: ["Sessions", "name, project or id"], prompts: ["Prompts", "text"], answers: ["Agent answers", "text"], repos: ["Repositories", "name"],
  commits: ["Commits", "message or hash"], prs: ["Pull requests", "title or number"],
  rels: ["Releases", "repository or tag"], ...Object.fromEntries(RT.map(t => [t.key, [cap(t.many), "name"]])), calls: ["Tool calls", "tool or detail"] };
const allScopes = () => Object.keys(SCOPES).every(k => state.scope.has(k));
const scopeLabel = () => allScopes() ? "Everything" : state.scope.size ? Object.keys(SCOPES).filter(k => state.scope.has(k)).map(k => SCOPES[k][0]).join(" + ") : "Nothing";
let QM = null;
function search() {
  if (!state.q) return null;
  const key = state.q + "|" + state.project + "|" + state.side + "|" + [...state.scope].sort();
  if (QM && QM.key === key) return QM;
  const q = state.q, has = v => v != null && String(v).toLowerCase().includes(q), hex = /^[0-9a-f]{4,}$/.test(q), in_ = k => state.scope.has(k);
  const m = QM = { key, sessions: [], repos: [], prompts: [], answers: [], commits: [], prs: [], rels: [], res: RT.map(() => []), calls: [],
    session: new Uint8Array(S.length), repo: new Uint8Array(repoNames.length), prompt: new Uint8Array(P.length),
    commit: new Uint8Array(D.commits.length), pr: new Uint8Array(D.prs.length), rel: new Uint8Array(D.releases.length),
    item: RT.map(t => new Uint8Array(t.items.length)), call: new Uint8Array(N) };
  if (in_("sessions")) {
    S.forEach((x, i) => { if (visibleProject(x.p) && (has(sessionName(i)) || has(D.projects[x.p]) || has(x.id))) { m.session[i] = 1; m.sessions.push(i); } });
    m.sessions.sort((a, b) => S[a].a - S[b].a);
  }
  if (in_("repos")) repoNames.forEach((n, r) => { if (repoInProject(r) && has(n)) { m.repo[r] = 1; m.repos.push(r); } });
  if (in_("prompts")) {
    P.forEach((p, i) => { if (p.k < 4 && visibleProject(S[p.s].p) && has(p.x)) { m.prompt[i] = 1; m.prompts.push(i); } });
    m.prompts.sort((a, b) => P[a].t - P[b].t);
  }
  if (in_("answers")) P.forEach((p, i) => { if (p.a && visibleProject(S[p.s].p) && has(p.a)) { m.prompt[i] = 1; m.answers.push(i); } });
  if (in_("commits")) D.commits.forEach((c, i) => { if (!repoInProject(c[1])) return; if (has(c[3]) || (hex && c[2].startsWith(q))) { m.commit[i] = 1; m.commits.push(i); } });
  if (in_("prs")) {
    D.prs.forEach((p, i) => { if (!repoInProject(prRepo[i])) return; if (has(p.x) || has(p.r.split("/")[1] + prNum(p)) || prNum(p) === q) { m.pr[i] = 1; m.prs.push(i); } });
    m.prs.sort((a, b) => D.prs[a].a - D.prs[b].a);
  }
  if (in_("rels")) {
    D.releases.forEach((r, i) => { if (!repoInProject(repoOf(r.r))) return; if (has(r.r + " " + r.g)) { m.rel[i] = 1; m.rels.push(i); } });
    m.rels.sort((a, b) => D.releases[a].t - D.releases[b].t);
  }
  RT.forEach((t, rt) => {
    if (!in_(t.key)) return;
    t.items.forEach((it, i) => { if (it.c != null && visibleProject(it.p) && has(it.n)) { m.item[rt][i] = 1; m.res[rt].push(i); } });
    m.res[rt].sort((a, b) => t.items[a].c - t.items[b].c);
  });
  if (in_("calls")) {
    const tm = D.tools.map(has), dm = D.details.map(has);
    for (let i = 0; i < N; i++)
      if ((tm[cT[i]] || dm[cDe[i]]) && (state.side || !(cF[i] & 1)) && visibleProject(S[cSe[i]].p)) { m.call[i] = 1; m.calls.push(i); }
  }
  return m;
}
const sessionName = s => (S[s].title || "Untitled session") ;

// ---- State ----------------------------------------------------------------
const view = D.span ? { a: D.span[0], b: D.span[1] } : { a: Math.max(dataStart, nowRel - 7 * 86400), b: nowRel + 1800 };
const init = D.init || {};
const state = { project: -1, side: init.side ?? true, notes: init.notes ?? false, q: init.q ?? "", sel: init.sel ?? -1, pick: init.pick ?? null,
  hover: null, gut: -1, copied: -1, open: init.open ?? { repos: false, ...Object.fromEntries(RT.map(t => [t.key, false])), sessions: true }, shut: new Set(init.shut ?? []), scope: new Set(Object.keys(SCOPES)),
  // The sessions whose subagents have rows of their own, by id.
  subs: new Set(Array.isArray(init.subs) ? init.subs : []) };
// Marks the legend hides on the timeline, by key: prompt, msg, kind:<name>,
// commit, run:<resource type>... An export keeps its own, starting from those
// hidden when it was made.
const MARKS_KEY = D.span ? "usage-timeline.export.marks." + (D.id || D.span.join("-")) : "usage-timeline.marks";
let hiddenMarks = new Set(Array.isArray(init.marks) ? init.marks : []);
try { const v = JSON.parse(localStorage.getItem(MARKS_KEY) || "null"); if (Array.isArray(v)) hiddenMarks = new Set(v); } catch {}
// A mark is on unless the legend hides it; one whose key starts with "+" is
// off until the legend shows it, kept in the same set.
const markOn = k => k[0] === "+" ? hiddenMarks.has(k) : !hiddenMarks.has(k);
const setMark = (k, on) => { if ((k[0] === "+") === on) hiddenMarks.add(k); else hiddenMarks.delete(k); };
const prMark = i => { const p = D.prs[i]; return p.m != null ? "pr" : p.c != null ? "prClosed" : "prOpen"; };
// The scope is remembered by what it leaves out, so that a kind of search
// added later is in it; an export remembers its own.
const SCOPE_KEY = D.span ? "usage-timeline.export.scopeOff." + (D.id || D.span.join("-")) : "usage-timeline.scopeOff";
try {
  if (Array.isArray(init.scope)) state.scope = new Set(init.scope.filter(k => k in SCOPES));
  const off = JSON.parse(localStorage.getItem(SCOPE_KEY) || "null");
  if (Array.isArray(off)) state.scope = new Set(Object.keys(SCOPES).filter(k => !off.includes(k)));
} catch {}
// How many items of each resource type ran at once, as steps [t, count], for
// the projects shown.
function buildRunning() {
  RT.forEach(t => {
    const ev = [];
    t.items.forEach((it, i) => { if (it.c != null && shownItem(t, i)) it.r.forEach(r => { ev.push([r[0], 1]); ev.push([r[1], -1]); }); });
    ev.sort((x, y) => x[0] - y[0] || x[1] - y[1]);
    let n = 0; t.running = ev.map(([at, d]) => [at, (n += d)]);
  });
}
let colors = {};
function readColors() {
  const cs = getComputedStyle(document.documentElement);
  for (const k of ["pr", "surface", "surface-2", "ink", "ink-2", "ink-3", "grid", "axis", "border", "critical", "accent", "marker", "band", "hover",
    ...KINDS.map(k => k.c), ...RT.map(t => t.color)])
    colors[k] = cs.getPropertyValue("--" + k).trim();
  colors.kinds = KINDS.map(k => colors[k.c] || colors["ink-2"]);
}
readColors();
matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => { readColors(); drawAll(); });

// ---- Controls -------------------------------------------------------------
const $ = id => document.getElementById(id);
// A pop-up opens leftwards from its button, rightwards where that would leave the screen.
function placePop(pop) {
  pop.style.left = pop.style.right = "";
  if (!pop.hidden && pop.getBoundingClientRect().left < 8) { pop.style.left = "0"; pop.style.right = "auto"; }
}
// All the data holds, its agents' work in the same terms as the counts of
// the view.
{
  const w = work(-Infinity, Infinity, () => true), out = P.reduce((sum, p) => sum + (p.tk ? p.tk[1] : 0), 0);
  const cost = P.reduce((sum, p) => sum + (p.c || 0), 0), part = (text, tip) => `<span title="${esc(tip)}">${esc(text)}</span>`;
  $("sub").innerHTML = [counted(S.length, "session"), counted(P.filter(p => p.k < 3).length, "prompt"),
    part(fmtWork(w.turns) + " agent worktime", "The turns, " + WORK_TIP), counted(N, "tool call"),
    counted(D.commits.length, "commit"), counted(D.prs.length, "PR"), counted(D.releases.length, "release"),
    fmtN(out) + " " + noun(out, "output token"), part(fmtUsd(cost) + " at API prices", "What the turns " + COST_TIP + priceTip(w.models.keys()))]
    .map(x => x.startsWith("<span") ? x : esc(x)).join(" · ") + esc(

  (D.built ? ` · built ${new Date(D.built).toLocaleString([], { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}` : "") +
  (D.span ? ` · ${REPORT ? "a session's report" : "an exported view"}${D.left?.length ? ", without " + D.left.map(k => EXPORT_KEEP[k].split(":")[0].toLowerCase()).join(", ") : ""}` : ""));
}
$("side").checked = state.side; $("notes").checked = state.notes; $("q").value = state.q;
const projSel = $("project");
projSel.innerHTML = `<option value="-1">All projects</option>` +
  D.projects.map((p, i) => [p, i]).sort((x, y) => x[0].localeCompare(y[0])).map(([p, i]) => `<option value="${i}">${esc(p)}</option>`).join("");
projSel.onchange = () => { state.project = +projSel.value; refilter(); };
function refilter() { buildRunning(); buildPrSteps(); buildOverview(); relayout(); renderPanel(); }
// Subagents' rows and their buttons come and go with their calls.
$("side").onchange = e => { state.side = e.target.checked; relayout(); renderPanel(); };
$("notes").onchange = e => { state.notes = e.target.checked; drawAll(); };
let qTimer;
function renderScope() {
  const label = scopeLabel();
  $("scopeBtn").textContent = label; $("scopeBtn").title = "Search in: " + label.toLowerCase();
  $("q").placeholder = allScopes() ? "Search everything" : state.scope.size ? "Search " + label.toLowerCase().replace(/ \+ /g, ", ") : "Search nothing";
  $("scopePop").innerHTML = `<ul class="list"><li><label><input type="checkbox" data-scope="*"${allScopes() ? " checked" : ""}> <b>Everything</b></label></li>` +
    Object.entries(SCOPES).map(([k, [name, what]]) => `<li><label><input type="checkbox" data-scope="${esc(k)}"${state.scope.has(k) ? " checked" : ""}> <span>${esc(name)}</span> <span class="what">${esc(what)}</span></label>` +
      `<button class="btn only" data-only="${esc(k)}" title="Search ${esc(name.toLowerCase())} only">Only</button></li>`).join("") + `</ul>`;
  $("scopePop").querySelectorAll("[data-scope]").forEach(b => b.onchange = () => {
    const k = b.dataset.scope;
    if (k === "*") state.scope = new Set(b.checked ? Object.keys(SCOPES) : []);
    else if (b.checked) state.scope.add(k); else state.scope.delete(k);
    setScope();
  });
  $("scopePop").querySelectorAll("[data-only]").forEach(b => b.onclick = () => { state.scope = new Set([b.dataset.only]); setScope(); });
}
function setScope() {
  try { localStorage.setItem(SCOPE_KEY, JSON.stringify(Object.keys(SCOPES).filter(k => !state.scope.has(k)))); } catch {}
  renderScope();
  if (state.q) { drawAll(); renderPanel(); }
}
$("scopeBtn").onclick = () => {
  const open = $("scopePop").hidden; $("scopePop").hidden = !open; placePop($("scopePop")); $("scopeBtn").setAttribute("aria-expanded", String(open));
};
renderScope();
$("q").oninput = e => { clearTimeout(qTimer); qTimer = setTimeout(() => { state.q = e.target.value.trim().toLowerCase(); drawAll(); renderPanel(); }, 150); };
document.querySelectorAll("#presets button").forEach(b => b.onclick = () => {
  if (b.dataset.span === "all") setView(dataStart - 3600, nowRel + 3600);
  else { const w = +b.dataset.span, c = Math.min((view.a + view.b) / 2, nowRel - w / 2 + 1800); setView(c - w / 2, c + w / 2); }
  b.setAttribute("aria-pressed", "true");
});
$("zin").onclick = () => zoomAt((view.a + view.b) / 2, 0.5);
$("vin").onclick = () => vzoom(1.35, 0);
$("vout").onclick = () => vzoom(1 / 1.35, 0);
$("zout").onclick = () => zoomAt((view.a + view.b) / 2, 2);

// Legend: the row order of a session's lane, top to bottom.
const sw = c => `<i style="background:${c}"></i>`;
const tri = `<svg width="10" height="10" viewBox="0 0 10 10"><path d="M1 1h8L5 8z" fill="var(--ink)"/></svg>`;
const dia = `<svg width="10" height="10" viewBox="0 0 10 10"><path d="M5 0l5 5-5 5-5-5z" fill="var(--ink)"/></svg>`;
const tick = `<svg width="6" height="10" viewBox="0 0 6 10"><rect x="2" y="0" width="2" height="10" fill="var(--ink)"/></svg>`;
const prBar = `<svg width="22" height="10" viewBox="0 0 22 10"><rect x="0" y="2" width="22" height="6" rx="2" fill="var(--pr)"/><rect x="20" y="2" width="2" height="6" fill="var(--ink-2)"/></svg>`;
const prOpen = `<svg width="22" height="10" viewBox="0 0 22 10"><rect x=".5" y="2.5" width="21" height="5" rx="2" fill="none" stroke="var(--ink-3)" stroke-dasharray="3 2"/></svg>`;
const life = `<svg width="18" height="10" viewBox="0 0 18 10"><line x1="0" y1="5.5" x2="16" y2="5.5" stroke="var(--axis)"/><rect x="15.5" y="1.5" width="2" height="8" fill="var(--ink-2)"/></svg>`;
const run = c => `<svg width="18" height="10" viewBox="0 0 18 10"><rect x="0" y="2" width="18" height="6" rx="2" fill="var(--${c})" opacity=".55"/></svg>`;
const forkMark = `<svg width="10" height="12" viewBox="0 0 10 12"><path d="M5 0v4" stroke="var(--ink-2)" stroke-dasharray="2 2"/><circle cx="5" cy="7.5" r="3.2" fill="none" stroke="var(--ink-2)"/></svg>`;
const prClosed = `<svg width="22" height="10" viewBox="0 0 22 10"><rect x=".5" y="2.5" width="21" height="5" rx="2" fill="none" stroke="var(--ink-3)"/></svg>`;
const faded = `<i style="background:var(--ink-2);opacity:.42"></i>`;
const msgMark = `<svg width="6" height="10" viewBox="0 0 6 10"><rect x="2.25" y="4" width="1.5" height="4" fill="var(--ink-2)"/></svg>`;
const answerMark = `<svg width="6" height="10" viewBox="0 0 6 10"><rect x="2" y="1" width="2" height="7" fill="var(--ink)"/></svg>`;
const subTri = `<svg width="10" height="10" viewBox="0 0 10 10"><path d="M1 1h8L5 8z" fill="${apKind >= 0 ? `var(--${KINDS[apKind].c})` : "var(--ink-2)"}"/></svg>`;
const errDot = `<svg width="8" height="10" viewBox="0 0 8 10"><rect x="1" y="6" width="6" height="3" rx="1" fill="var(--critical)"/></svg>`;
const compactMark = `<svg width="10" height="12" viewBox="0 0 10 12"><path d="M5 0v12" stroke="var(--ink-2)" stroke-dasharray="2 2"/><path d="M1.5 3.5L5 6l3.5-2.5" fill="none" stroke="var(--ink-2)"/></svg>`;
const ctxMark = `<svg width="14" height="10" viewBox="0 0 14 10"><path d="M1 8V6h4V3h3v5h5" fill="none" stroke="var(--ink-2)" stroke-width="1.3"/></svg>`;
// The largest context of any turn: the scale of every session's context row.
const CTX_MAX = P.reduce((m, p) => Math.max(m, p.cx || 0), 0);
const apiMark = `<svg width="10" height="10" viewBox="0 0 10 10"><circle cx="5" cy="5" r="3" fill="none" stroke="var(--critical)" stroke-width="1.4"/></svg>`;
// Its marks by what they belong to: a session's lane, its calls, the
// repositories, each plugin's resources. A click on a mark hides it on the
// timeline, or shows it again; on a group's name, all of the group's.
const LEGEND = [
  ["Sessions", [["prompt", tri, "Prompt", "A prompt: yours, a command, a peer's message or a notification"],
    ...(AP.length ? [["aprompt", subTri, "Subagent prompt", "What a subagent was told, in its own row: the prompt that started it, and each sent to it after"]] : []),
    ["msg", msgMark, "Agent message", "A message the agent wrote, a short tick under the prompt row: point at it to read it"],
    ["answer", answerMark, "Answer", "What the agent wrote after its last call in the turn, a taller tick under the prompt row: point at it to read it"],
    ["error", errDot, "Error", "A call that failed"],
    ["compaction", compactMark, "Compaction", "Where the agent's context was compacted: Claude Code summarised the conversation so far, and the agent went on from the summary"],
    ["branch", forkMark, "Branch", "Where a session branched from the one above it: a fork or a resume"],
    ["apiError", apiMark, "API error", "A request to the model's API that failed, then was retried"],
    ...(CTX_MAX ? [["+context", ctxMark, "Context", "A row under each session's calls: the size of its context turn by turn, each turn's largest request, on one scale for every session. It drops where the context was compacted. Off until clicked, as it makes every session's lane taller"]] : [])]],
  ["Calls", [...KINDS.map((k, i) => [kindMark[i], sw(`var(--${k.c})`), esc(k.n), `Tool calls of this kind. A session's ${numWord(KINDS.length)} thin rows follow this order, top to bottom`]),
    ["subagent", faded, "Subagent", "A call made by a subagent: faded in its session's rows, at full strength in a row of its own, which its session's card opens"]]],
  ["Repositories", [["commit", tick, "Commit"], ["pr", prBar, "PR", "A pull or merge request, from opened to merged"], ["prOpen", prOpen, "Open", "A PR still open"],
    ["prClosed", prClosed, "Closed", "A PR closed without merging"], ["release", dia, "Release"]]],
  ...RT.map(t => [cap(t.many), [["life:" + t.key, life, esc(cap(t.one)), `When the ${t.one} existed: from its making, or its first call, to its deletion, marked by a bar, or to its last call`],
    ["run:" + t.key, run(t.color), "Running", `When the ${t.one} was running`]]])];
function renderLegend() {
  $("legend").innerHTML = LEGEND.map(([group, marks], g) => {
    const all = marks.every(([key]) => !markOn(key));
    return `<span class="grp"><b data-grp="${g}" title="${all ? "Show" : "Hide"} all of these on the timeline">${esc(group)}</b>` +
      marks.map(([key, icon, text, tip]) => { const off = !markOn(key);
        return `<span data-mark="${esc(key)}"${off ? ` class="off"` : ""} title="${tip ? esc(tip) + "\n" : ""}${off ? "Hidden on the timeline: click to show" : "Click to hide on the timeline"}">${icon}${text}</span>`; }).join("") + `</span>`;
  }).join("");
}
$("legend").addEventListener("click", e => {
  const m = e.target.closest("[data-mark]"), g = e.target.closest("[data-grp]");
  if (m) setMark(m.dataset.mark, !markOn(m.dataset.mark));
  else if (g) { const keys = LEGEND[+g.dataset.grp][1].map(([key]) => key), off = keys.every(k => !markOn(k)); keys.forEach(k => setMark(k, off)); }
  else return;
  try { localStorage.setItem(MARKS_KEY, JSON.stringify([...hiddenMarks])); } catch {}
  state.hover = null; hideTip(); renderLegend(); buildPrSteps(); relayout();
});
renderLegend();

// ---- Layout ---------------------------------------------------------------
let GUTTER = 210; const AXIS = 28, GROUP = 22, FOLD_W = 32;
let ITEM = 16, PROW = 11, KROW = 5, SESSION = 50, AGENT = 38, PRH = 6, CROW = 18, RUN = 34;
// The kinds of call shown, a row each: the rows of those the legend hides go
// to the others, which share the room all the kinds' rows take. kRow[k] is
// kind k's row, -1 where hidden; RH a row's height, CALLH all of them.
let VK = [], kRow = new Int32Array(KINDS.length), RH = 5, CALLH = 0;
try { state.vz = Math.min(4, Math.max(0.6, +localStorage.getItem("usage-timeline.vz") || 1)); } catch { state.vz = 1; }
function applySizes() {
  const v = state.vz;
  KROW = Math.max(3, Math.round(5 * v));
  PROW = Math.round(Math.min(18, Math.max(11, 11 + 2.5 * (v - 1))));
  VK = KINDS.map((k, i) => i).filter(i => markOn(kindMark[i])); kRow.fill(-1); VK.forEach((k, r) => { kRow[k] = r; });
  RH = VK.length ? Math.floor(KINDS.length * KROW / VK.length) : 0; CALLH = RH * VK.length;
  // Room for its card's two lines, whatever rows it keeps.
  SESSION = Math.max(32, PROW + CALLH + (VK.length ? 9 : 5));
  AGENT = AP.length ? SESSION : Math.max(14, CALLH + 8);
  PRH = Math.max(5, Math.round(6 * v));
  CROW = Math.round(Math.min(28, Math.max(16, 18 * v)));
  ITEM = Math.max(12, Math.round(16 * v));
  RUN = Math.max(28, Math.round(34 * v));
  CTXH = markOn("+context") ? Math.max(12, Math.round(14 * v)) : 0;
}
// A session lane's call rows can have a height of their own, by its key,
// as a factor of the others'; its lane takes the room they need and its
// context row.
let CTXH = 0;
const HEIGHTS_KEY = D.span ? "usage-timeline.export.heights." + (D.id || D.span.join("-")) : "usage-timeline.heights";
const laneScale = (() => { try { const v = JSON.parse(localStorage.getItem(HEIGHTS_KEY) || "null"); return v && typeof v === "object" ? v : init.heights || {}; } catch { return init.heights || {}; } })();
const keepHeights = () => { try { localStorage.setItem(HEIGHTS_KEY, JSON.stringify(laneScale)); } catch {} };
const laneRH = key => { const f = laneScale[key]; return f > 0 && VK.length ? Math.max(2, Math.round(RH * f)) : RH; };
const rhOf = L => L.rh ?? RH;
const sessionH = rh => Math.max(32, PROW + rh * VK.length + (VK.length ? 9 : 5)) + CTXH;
function vzoom(f, anchorY) {
  const before = (wrap.scrollTop + anchorY) / Math.max(1, totalH);
  state.vz = Math.min(4, Math.max(0.6, state.vz * f));
  try { localStorage.setItem("usage-timeline.vz", state.vz); } catch {}
  relayout();
  wrap.scrollTop = Math.max(0, before * totalH - anchorY);
}
// Pull requests in view, each on the first row free when it opens; past
// MAXPR rows, they are counted, not drawn.
const MAXPR = 10;
function packPrs(list) {
  const w = (wrap.clientWidth || 800) - GUTTER - 10, gap = 3 / Math.max(1, w) * (view.b - view.a);
  const items = list.filter(i => { const p = D.prs[i]; return p.a <= view.b && (p.m ?? p.c ?? nowRel) >= view.a; })
    .sort((x, y) => D.prs[x].a - D.prs[y].a);
  const ends = [], row = new Map(); let hidden = 0;
  for (const i of items) {
    const p = D.prs[i], e = Math.max(p.m ?? p.c ?? nowRel, p.a + gap);
    let r = ends.findIndex(end => end + gap <= p.a);
    if (r < 0) { if (ends.length >= MAXPR) { hidden++; continue; } r = ends.length; ends.push(0); }
    ends[r] = e; row.set(i, r);
  }
  return { items: items.filter(i => row.has(i)), row, n: ends.length, hidden };
}
const repoHeight = pack => CROW + pack.n * PRH + (pack.n ? 4 : 0);
// How many pull requests of the shown repositories were open at once, as
// steps [t, count].
// The pull requests of the repositories shown, which the counts count; of
// those, the ones whose mark the legend shows, which the open ones' chart
// draws.
let prSteps = [], shownPrs = [], markedPrs = [];
function buildPrSteps() {
  shownPrs = D.prs.filter((p, i) => shownRepo(prRepo[i]));
  markedPrs = D.prs.filter((p, i) => shownRepo(prRepo[i]) && markOn(prMark(i)));
  const ev = [];
  markedPrs.forEach(p => { ev.push([p.a, 1]); ev.push([p.m ?? p.c ?? nowRel, -1]); });
  ev.sort((x, y) => x[0] - y[0] || x[1] - y[1]);
  let n = 0; prSteps = ev.map(([t, d]) => [t, (n += d)]);
}
const stepsIn = (steps, a, b) => { if (stepAt(steps, a) > 0) return true; for (let k = lowerBound(steps, a, r => r[0]); k < steps.length && steps[k][0] <= b; k++) if (steps[k][1] > 0) return true; return false; };
const stepAt = (steps, t) => { const k = lowerBound(steps, t + 1e-9, r => r[0]) - 1; return k >= 0 ? steps[k][1] : 0; };
const wrap = $("wrap"), tl = $("tl"), spacer = $("spacer"), ctx = tl.getContext("2d");
// Where a lane's call rows start: under its prompt row, which a subagent's
// row has only when the data holds what subagents were told.
const callTop = L => L.type === "agent" && !AP.length ? 4 : PROW + 3;
let W = 0, H = 0, dpr = 1, lanes = [], sessionLane = new Int32Array(S.length), agentLane = new Int32Array(AG.length), totalH = 0;

const visibleProject = p => state.project < 0 || p === state.project;
// Lanes hidden by hand, by a key that survives a rebuild: s:<session id>,
// r:<repository>, x:<resource type>/<project>/<item>, g:<group>.
// An export keeps its own, under the id it was made with, and only those
// naming one of its lanes.
const EXPORT_ID = D.span ? D.id || D.span.join("-") : "";
// ---- Markers and saved views ------------------------------------------------
// Markers keep their time, not their place in the data, so that a page built
// again keeps them; a view keeps the range, the lanes hidden and soloed, the
// groups open and shut, the marks the legend hides, the project and the folds.
// The page keeps both; an export starts from the markers in its range.
const MARKERS_KEY = D.span ? "usage-timeline.export.markers." + EXPORT_ID : "usage-timeline.markers";
const VIEWS_KEY = D.span ? "usage-timeline.export.views." + EXPORT_ID : "usage-timeline.views";
const loadList = (key, none) => { try { const v = JSON.parse(localStorage.getItem(key) || "null"); return Array.isArray(v) ? v : none; } catch { return none; } };
let markers = loadList(MARKERS_KEY, Array.isArray(init.markers) ? init.markers : []).filter(m => m && isFinite(m.t) && typeof m.n === "string").sort((a, b) => a.t - b.t);
let views = loadList(VIEWS_KEY, []).filter(v => v && isFinite(v.a) && isFinite(v.b) && typeof v.n === "string");
const keepMarkers = () => { markers.sort((a, b) => a.t - b.t); try { localStorage.setItem(MARKERS_KEY, JSON.stringify(markers)); } catch {} };
const keepViews = () => { try { localStorage.setItem(VIEWS_KEY, JSON.stringify(views)); } catch {} };
const markerX = m => xOf(m.t - T0);
function markerAt(x) {
  let best = -1;
  markers.forEach((m, i) => { const mx = markerX(m); if (x >= mx - 4 && x <= mx + flagW(i) + 2) best = i; });
  return best;
}
function addMarker(t) {
  markers.push({ t: t + T0, n: `Marker ${markers.length + 1}` }); keepMarkers();
  draw(); renderLocations();
}
const centreOn = t => { const span = view.b - view.a; setView(t - span / 2, t + span / 2); };
function stepMarker(d) {
  const c = (view.a + view.b) / 2 + T0, eps = 1e-3 * (view.b - view.a);
  const m = d < 0 ? markers.findLast(m => m.t < c - eps) : markers.find(m => m.t > c + eps);
  if (m) centreOn(m.t - T0);
}
const captureView = n => ({ n, a: view.a + T0, b: view.b + T0, hidden: [...hiddenLanes],
  solo: Object.fromEntries(Object.entries(solo).filter(([, set]) => set.size).map(([g, set]) => [g, [...set]])),
  open: { ...state.open }, shut: [...state.shut], marks: [...hiddenMarks], project: state.project >= 0 ? D.projects[state.project] : null, folds: { ...folds } });
function viewSummary(v) {
  const soloed = Object.values(v.solo || {}).reduce((n, ks) => n + ks.length, 0), hid = (v.hidden || []).length;
  return [`${dfDay.format(dateOf(v.a - T0))} – ${dfDay.format(dateOf(v.b - T0))}`, v.project, hid && `${hid} hidden`, soloed && `${soloed} soloed`].filter(Boolean).join(" · ");
}
function recallView(v) {
  hiddenLanes = new Set(v.hidden || []); try { localStorage.setItem(HIDDEN_KEY, JSON.stringify([...hiddenLanes])); } catch {}
  for (const g of Object.keys(solo)) delete solo[g];
  for (const [g, ks] of Object.entries(v.solo || {})) solo[g] = new Set(ks);
  Object.assign(state.open, v.open || {}); state.shut = new Set(v.shut || []);
  hiddenMarks = new Set(v.marks || []); try { localStorage.setItem(MARKS_KEY, JSON.stringify([...hiddenMarks])); } catch {}
  const p = v.project == null ? -1 : D.projects.indexOf(v.project); state.project = p; projSel.value = String(p);
  if (v.folds) { setFold("panel", !!v.folds.panel); setFold("top", !!v.folds.top); }
  renderLegend(); setView(v.a - T0, v.b - T0); refilter(); renderHidden();
}
function renderLocations() {
  const btn = $("locBtn"), n = markers.length + views.length;
  btn.textContent = n ? `Locations · ${n}` : "Locations";
  btn.title = "Markers and saved views: M drops a marker where the pointer is, 1 to 9 bring a view back";
  const pop = $("locPop"); if (pop.hidden) return;
  const x = `<button class="btn" data-del aria-label="Delete it" title="Delete it">×</button>`;
  pop.innerHTML = `<h4>Markers</h4>` + (markers.length ? `<ul class="list">${markers.map((m, i) => `<li data-mk="${i}"><span class="num">${i + 1}</span>` +
      `<input class="name" value="${esc(m.n)}" aria-label="Marker ${i + 1}'s name"><span class="at">${esc(dfFull.format(dateOf(m.t - T0)))}</span>` +
      `<button class="btn" data-go title="Centre the view on it">Go</button>${x}</li>`).join("")}</ul>`
      : `<p class="note">None yet: M drops one where the pointer is on the timeline.</p>`) +
    `<h4>Views</h4>` + (views.length ? `<ul class="list">${views.map((v, i) => `<li data-vw="${i}"><span class="num view">${i < 9 ? i + 1 : ""}</span>` +
      `<input class="name" value="${esc(v.n)}" aria-label="View ${i + 1}'s name"><button class="btn" data-go title="${esc(`Bring it back${i < 9 ? ` (${i + 1})` : ""}: ${viewSummary(v)}`)}">Recall</button>` +
      `<button class="btn" data-set title="Keep the view as it is now under this name">Update</button>${x}</li>`).join("")}</ul>`
      : `<p class="note">None yet: a view keeps the range, the lanes hidden and soloed, the groups open, the legend, the project and the folds.</p>`) +
    `<div class="row"><button class="btn" id="vsave">Save this view</button></div>`;
  pop.querySelectorAll("[data-mk]").forEach(li => {
    const i = +li.dataset.mk;
    li.querySelector("input").onchange = e => { markers[i].n = e.target.value.trim() || `Marker ${i + 1}`; keepMarkers(); draw(); };
    li.querySelector("[data-go]").onclick = () => centreOn(markers[i].t - T0);
    li.querySelector("[data-del]").onclick = () => { markers.splice(i, 1); keepMarkers(); draw(); renderLocations(); };
  });
  pop.querySelectorAll("[data-vw]").forEach(li => {
    const i = +li.dataset.vw;
    li.querySelector("input").onchange = e => { views[i].n = e.target.value.trim() || `View ${i + 1}`; keepViews(); };
    li.querySelector("[data-go]").onclick = () => recallView(views[i]);
    li.querySelector("[data-set]").onclick = () => { views[i] = captureView(views[i].n); keepViews(); renderLocations(); };
    li.querySelector("[data-del]").onclick = () => { views.splice(i, 1); keepViews(); renderLocations(); };
  });
  $("vsave").onclick = () => { views.push(captureView(`View ${views.length + 1}`)); keepViews(); renderLocations(); };
}
$("locBtn").onclick = () => {
  const open = $("locPop").hidden; $("locPop").hidden = !open; placePop($("locPop")); $("locBtn").setAttribute("aria-expanded", String(open));
  renderLocations();
};
// ---- Cursor ------------------------------------------------------------------
// A line down every lane where the pointer is, its time on the axis: to the
// second over hours or less, with the day over days. Drawn over the canvas.
let cursorX = null;
function placeCursor() {
  const c = $("cursor"), on = cursorX != null && cursorX > GUTTER && cursorX < W;
  c.hidden = !on; if (!on) return;
  const span = view.b - view.a, d = dateOf(tOf(cursorX));
  c.style.left = (wrap.clientLeft + cursorX) + "px"; c.style.top = wrap.clientTop + "px"; c.style.height = wrap.clientHeight + "px";
  c.classList.toggle("flip", cursorX > W - 130);
  $("cursorAt").textContent = (span <= 6 * 3600 ? dfSec : dfFull).format(d);
}
// ---- Playback -----------------------------------------------------------------
// Space plays: the playhead sweeps the view in PLAY_SWEEP seconds, whatever
// its span, and the view follows it past three quarters, up to the data's
// end. A click on the axis puts it where to play from.
const PLAY_SWEEP = 20;
let play = null, playT = null;
function placePlayhead() {
  const ph = $("playhead"), on = playT != null && playT >= view.a && playT <= view.b;
  ph.hidden = !on; if (!on) return;
  const x = xOf(playT);
  ph.style.left = (wrap.clientLeft + x) + "px"; ph.style.top = wrap.clientTop + "px"; ph.style.height = wrap.clientHeight + "px";
  ph.classList.toggle("flip", x > W - 130);
  $("playAt").textContent = (view.b - view.a <= 6 * 3600 ? dfSec : dfFull).format(dateOf(playT));
}
function togglePlay() {
  if (play) return stopPlay();
  if (playT == null || playT < view.a || playT >= view.b || playT >= nowRel) playT = Math.max(view.a, dataStart);
  if (playT >= nowRel) return;
  let last = performance.now(), laid = last;
  play = { raf: 0 }; $("play").textContent = "❚❚"; $("play").setAttribute("aria-pressed", "true");
  const step = now => {
    const span = view.b - view.a, dt = Math.min(.1, (now - last) / 1000); last = now;
    playT = Math.min(nowRel, playT + span / PLAY_SWEEP * dt);
    const follow = view.a + span * .75;
    if (playT > follow) {
      view.a += playT - follow; view.b += playT - follow;
      document.querySelectorAll("#presets button").forEach(b => b.setAttribute("aria-pressed", "false"));
      if (now - laid > 250) { laid = now; relayout(); } else draw();
    }
    placePlayhead();
    if (playT >= nowRel) return stopPlay();
    play.raf = requestAnimationFrame(step);
  };
  play.raf = requestAnimationFrame(step);
}
function stopPlay() {
  if (!play) return;
  cancelAnimationFrame(play.raf); play = null;
  $("play").textContent = "▶"; $("play").setAttribute("aria-pressed", "false");
  relayout();
}
$("play").onclick = togglePlay;
// ---- Align at start -------------------------------------------------------------
// What is in view, each from its own start, on a ruler of time elapsed: the
// sessions, the turns, the repositories or each kind of resource, a row each.
// A view of its own over the timeline's place, with its own zoom and scroll,
// so that the timeline's range, counts and export stay as they were.
const alignC = $("align"), actx = alignC.getContext("2d");
const ALIGN_KEY = "usage-timeline.align";
let align = null, alignPref = (() => { try { return JSON.parse(localStorage.getItem(ALIGN_KEY) || "null") || {}; } catch { return {}; } })();
const AH_STEPS = [1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600, 7200, 3 * 3600, 6 * 3600, 12 * 3600, 86400, 2 * 86400, 7 * 86400, 14 * 86400, 30 * 86400];
const prEnd = p => p.m ?? p.c ?? nowRel;
// Calls as a thin row per kind, from t0, between rows y0 and y0 + 4 * kinds.
function alignCalls(c, list, t0, y0, w) {
  for (const i of list) {
    if ((cF[i] & 1) && !state.side) continue;
    const r = kRow[cK[i]]; if (r < 0) continue;
    const x1 = Math.max(GUTTER, axOf(cS[i] - t0)), x2 = axOf(cS[i] + cD[i] - t0); if (x2 < GUTTER || x1 > w) continue;
    c.fillStyle = colors.kinds[cK[i]]; c.globalAlpha = cF[i] & 1 ? .45 : 1;
    c.fillRect(x1, y0 + r * 4, Math.max(1, x2 - x1), 3);
    if (cF[i] & 2) { c.fillStyle = colors.critical; c.fillRect(x1, y0 + r * 4 + 3, Math.max(1, x2 - x1), 1); }
  }
  c.globalAlpha = 1;
}
function callAt(list, t0, el, tol, kr) {
  for (const i of list) {
    if (kRow[cK[i]] !== kr || ((cF[i] & 1) && !state.side)) continue;
    if (cS[i] - t0 - tol <= el && cS[i] + cD[i] - t0 + tol >= el) return i;
  }
  return -1;
}
const callTip = (i, t0) => `<b>${esc(D.tools[cT[i]])}</b> <span class="k">· ${fmtDur(cD[i])}</span>${D.details[cDe[i]] ? `<div class="mono">${esc(D.details[cDe[i]].slice(0, 100))}</div>` : ""}<div class="k">+${fmtDur(cS[i] - t0)} from its start${cF[i] & 2 ? " · failed" : ""}</div>`;
const triangle = (c, x, y) => { c.beginPath(); c.moveTo(x - 4, y); c.lineTo(x + 4, y); c.lineTo(x, y + 7); c.closePath(); c.fill(); };
// Each unit: what is in view, a row each, with its start, end, drawing, what
// the pointer is on, and what a click opens.
const ALIGN_UNITS = {
  sessions: { name: "Sessions", h: () => 30 + VK.length * 4, rows() {
    const out = []; S.forEach((x, i) => { if (shownSession(i) && x.a <= view.b && x.b >= view.a) out.push(i); });
    return out.map(s => ({ s, key: "s:" + S[s].id, a: S[s].a, b: S[s].b, name: sessionName(s), meta: `${fmtDur(S[s].b - S[s].a)} · ${dfDay.format(dateOf(S[s].a))}`,
      lane: sessionLane[s] >= 0 ? sessionLane[s] : 1e9 }));
  },
  draw(c, R, y, w) {
    c.fillStyle = colors["ink-3"];
    for (const k of sessPrompts[R.s]) { const x1 = axOf(P[k].t - R.a), x2 = axOf(wEnd[k] - R.a); if (x2 >= GUTTER && x1 <= w) c.fillRect(Math.max(GUTTER, x1), y + 12, Math.max(1, Math.min(w, x2) - Math.max(GUTTER, x1)), 2); }
    alignCalls(c, sessCalls[R.s], R.a, y + 16, w);
    c.fillStyle = colors.ink;
    for (const k of sessPrompts[R.s]) { if (P[k].k === 4 && !state.notes) continue; const xx = axOf(P[k].t - R.a); if (xx > GUTTER - 4 && xx < w + 4) triangle(c, xx, y + 3); }
  },
  hit(R, el, dy, tol) {
    if (dy < 12) { let best = -1, d0 = tol; for (const k of sessPrompts[R.s]) { const d = Math.abs(P[k].t - R.a - el); if (d <= d0) { d0 = d; best = k; } } if (best >= 0) return { kind: "prompt", k: best }; }
    const i = callAt(sessCalls[R.s], R.a, el, tol, Math.floor((dy - 16) / 4)); return i >= 0 ? { kind: "call", i } : null;
  },
  tip: R => `<b>${esc(R.name)}</b><div class="k">${fmtDur(R.b - R.a)} long, ${fmtWork(sessionWork(R.s, R.a, R.b).work)} of worktime · started ${fmt(R.a)}</div>`,
  open: R => pick("session", R.s) },
  turns: { name: "Turns", h: () => 30 + VK.length * 4, rows() {
    const out = [];
    P.forEach((p, k) => { if (p.t >= view.a && p.t <= view.b && shownSession(p.s) && !(p.k === 4 && !state.notes)) out.push(k); });
    return out.map(k => ({ k, key: "s:" + S[P[k].s].id, a: P[k].t, b: Math.max(pEnd[k], wEnd[k]), name: P[k].x ? P[k].x.split("\n")[0] : PROMPT_KINDS[P[k].k],
      meta: `${fmtDur(Math.max(pEnd[k], wEnd[k]) - P[k].t)} · ${sessionName(P[k].s)}`, lane: k }));
  },
  draw(c, R, y, w) {
    const k = R.k, x1 = Math.max(GUTTER, axOf(0)), x2 = axOf(wEnd[k] - R.a);
    c.fillStyle = colors["ink-3"]; if (x2 > x1) c.fillRect(x1, y + 12, Math.min(w, x2) - x1, 2);
    alignCalls(c, pCalls[k], R.a, y + 16, w);
    c.fillStyle = colors.ink; const xx = axOf(0); if (xx > GUTTER - 4) triangle(c, xx, y + 3);
    // The agent's messages, ticks along the top.
    c.fillStyle = colors["ink-2"];
    for (const off of P[k].am || []) { const mx = axOf(off); if (mx >= GUTTER && mx <= w) c.fillRect(mx, y + 4, 1, 5); }
    for (const off of P[k].aa || []) { const mx = axOf(off); if (mx >= GUTTER && mx <= w) c.fillRect(mx - .5, y + 1, 2, 9); }
  },
  hit(R, el, dy, tol) { const i = callAt(pCalls[R.k], R.a, el, tol, Math.floor((dy - 16) / 4)); return i >= 0 ? { kind: "call", i } : null; },
  tip: R => `<b>${esc(R.name.slice(0, 160))}</b><div class="k">${PROMPT_KINDS[P[R.k].k]} · ${fmtDur(R.b - R.a)} · ${counted(pCalls[R.k].length, "tool call")} · ${fmt(R.a)}</div><div class="k">${esc(sessionName(P[R.k].s))}</div>`,
  open: R => select(R.k) },
  repos: { name: "Repositories", h: () => 34, rows() {
    const out = []; repoNames.forEach((n, r) => { if (shownRepo(r) && repoBusy(r) && isFinite(repoFirst[r])) out.push(r); });
    return out.map(r => ({ r, key: repoKey(r), a: repoFirst[r], b: Math.max(repoLast[r], ...(prsBy[r] || []).map(i => prEnd(D.prs[i]))), name: repoNames[r],
      meta: `since ${dfDay.format(dateOf(repoFirst[r]))}`, lane: repoFirst[r] }));
  },
  draw(c, R, y, w) {
    const r = R.r;
    (prsBy[r] || []).forEach((i, n) => { const p = D.prs[i], x1 = Math.max(GUTTER, axOf(p.a - R.a)), x2 = Math.min(w, axOf(prEnd(p) - R.a)); if (x2 < GUTTER || x1 > w) return;
      c.fillStyle = p.m != null ? colors.pr : colors.surface; c.strokeStyle = colors.pr; c.fillRect(x1, y + 20 + (n % 2) * 5, Math.max(1, x2 - x1), 4); if (p.m == null) c.strokeRect(x1 + .5, y + 20.5 + (n % 2) * 5, Math.max(1, x2 - x1), 3); });
    c.fillStyle = colors.ink;
    for (const i of commitsBy[r] || []) { const x = axOf(D.commits[i][0] - R.a); if (x >= GUTTER && x <= w) c.fillRect(x - .5, y + 6, 1.5, 11); }
    for (const i of relBy[r] || []) { const x = axOf(D.releases[i].t - R.a); if (x < GUTTER || x > w) continue; c.beginPath(); c.moveTo(x, y + 4); c.lineTo(x + 5, y + 10); c.lineTo(x, y + 16); c.lineTo(x - 5, y + 10); c.closePath(); c.fill(); }
  },
  hit(R, el, dy, tol) {
    const r = R.r, near = (list, at) => { let best = -1, d0 = tol; for (const i of list) { const d = Math.abs(at(i) - R.a - el); if (d <= d0) { d0 = d; best = i; } } return best; };
    if (dy < 19) { const l = near(relBy[R.r] || [], i => D.releases[i].t); if (l >= 0) return { kind: "release", i: l }; const cm = near(commitsBy[r] || [], i => D.commits[i][0]); if (cm >= 0) return { kind: "commit", i: cm }; return null; }
    const pr = (prsBy[r] || []).find((i, n) => dy >= 19 + (n % 2) * 5 && dy < 25 + (n % 2) * 5 && D.prs[i].a - R.a - tol <= el && prEnd(D.prs[i]) - R.a + tol >= el);
    return pr != null ? { kind: "pr", i: pr } : null;
  },
  tip: R => `<b>${esc(R.name)}</b><div class="k">First seen ${fmt(R.a)} · ${counted((commitsBy[R.r] || []).length, "commit")} · ${counted((prsBy[R.r] || []).length, "pull request")} · ${counted((relBy[R.r] || []).length, "release")}</div>`,
  open: R => revealRepo(R.r) },
};
RT.forEach((t, rt) => {
  ALIGN_UNITS["rt:" + t.key] = { name: cap(t.many), h: () => 34, rows() {
    const out = []; t.items.forEach((it, i) => { if (it.c != null && shownItem(t, i) && it.c <= view.b && (it.d ?? it.l ?? it.c) >= view.a) out.push(i); });
    return out.map(i => { const it = t.items[i], b = it.d ?? Math.max(it.l ?? it.c, ...it.r.map(r => r[1])); return { i, key: itemKey(t, i), a: it.c, b, name: it.n, meta: `${fmtDur(b - it.c)} · ${dfDay.format(dateOf(it.c))}`, lane: it.c }; });
  },
  draw(c, R, y, w) {
    const it = t.items[R.i], x1 = Math.max(GUTTER, axOf(0)), x2 = Math.min(w, axOf(R.b - R.a));
    c.fillStyle = colors["ink-3"]; if (x2 > x1) c.fillRect(x1, y + 10, x2 - x1, 1);
    c.fillStyle = t.color || colors.accent; c.globalAlpha = .55;
    for (const r of it.r) { const a = Math.max(GUTTER, axOf(r[0] - R.a)), b = Math.min(w, axOf(r[1] - R.a)); if (b > a || (b >= GUTTER && a <= w)) c.fillRect(a, y + 6, Math.max(1, b - a), 9); }
    c.globalAlpha = 1;
    for (const i of t.itemCalls[R.i]) { const x = axOf(cS[i] - R.a); if (x < GUTTER || x > w) continue; c.fillStyle = cF[i] & 2 ? colors.critical : colors.kinds[cK[i]]; c.fillRect(x - .5, y + 19, 1.5, 9); }
  },
  hit(R, el, dy, tol) {
    if (dy >= 17) { let best = -1, d0 = tol; for (const i of t.itemCalls[R.i]) { const d = Math.abs(cS[i] - R.a - el); if (d <= d0) { d0 = d; best = i; } } return best >= 0 ? { kind: "call", i: best } : null; }
    const r = t.items[R.i].r.find(r => r[0] - R.a - tol <= el && r[1] - R.a + tol >= el);
    return r ? { kind: "run", r } : null;
  },
  tip: R => `<b>${esc(R.name)}</b><div class="k">${esc(cap(t.one))} · made ${fmt(R.a)} · ran ${times(t.items[R.i].r.length)} · ${counted(t.itemCalls[R.i].length, "call")}</div>`,
  open: R => pick("item", R.i, false, rt) };
});
function openAlign(by = alignPref.by) {
  if (!ALIGN_UNITS[by]) by = "sessions";
  const U = ALIGN_UNITS[by], rows = U.rows();
  const sort = alignPref.sort === "length" ? (x, y) => (y.b - y.a) - (x.b - x.a) : (x, y) => x.lane - y.lane || x.a - y.a;
  rows.sort(sort);
  // A little room before the start, for what happens at once.
  const span = Math.max(60, ...rows.map(R => R.b - R.a)) * 1.04;
  align = { by, U, rows, span, x0: -span * .015, top: 0, hover: null };
  alignPref.by = by; try { localStorage.setItem(ALIGN_KEY, JSON.stringify(alignPref)); } catch {}
  alignC.hidden = false; $("alignBar").hidden = false; $("alignBtn").setAttribute("aria-pressed", "true");
  $("alignBy").innerHTML = Object.entries(ALIGN_UNITS).map(([k, u]) => `<option value="${esc(k)}"${k === by ? " selected" : ""}>${esc(u.name)} · ${(k === by ? rows.length : u.rows().length).toLocaleString()}</option>`).join("");
  $("alignSort").value = alignPref.sort === "length" ? "length" : "start";
  sizeAlign();
}
function closeAlign() { align = null; alignC.hidden = true; $("alignBar").hidden = true; hideTip(); $("alignBtn").setAttribute("aria-pressed", "false"); }
$("alignBtn").onclick = () => align ? closeAlign() : openAlign();
$("alignBy").onchange = e => openAlign(e.target.value);
$("alignSort").onchange = e => { alignPref.sort = e.target.value; openAlign(align.by); };
function sizeAlign() {
  if (!align) return;
  alignC.width = Math.round(alignC.clientWidth * dpr); alignC.height = Math.round(alignC.clientHeight * dpr);
  drawAlign();
}
new ResizeObserver(sizeAlign).observe(alignC);
const aW = () => alignC.clientWidth, aH = () => alignC.clientHeight;
const axOf = e => GUTTER + (e - align.x0) / align.span * (aW() - GUTTER - 10);
const aeOf = x => align.x0 + (x - GUTTER) / (aW() - GUTTER - 10) * align.span;
const aMaxTop = () => Math.max(0, align.rows.length * align.U.h() - (aH() - AXIS));
function drawAlign() {
  if (!align) return;
  const c = actx, w = aW(), h = aH(), row = align.U.h();
  c.setTransform(dpr, 0, 0, dpr, 0, 0);
  c.fillStyle = colors.surface; c.fillRect(0, 0, w, h);
  const px = w - GUTTER - 10, step = AH_STEPS.find(s => px * s / align.span >= 80) || 60 * 86400;
  c.textBaseline = "middle";
  if (!align.rows.length) { c.fillStyle = colors["ink-3"]; c.font = "12px system-ui, -apple-system, sans-serif"; c.fillText(`No ${align.U.name.toLowerCase()} in view.`, GUTTER, AXIS + 20); }
  for (let r = Math.floor(align.top / row); r < align.rows.length; r++) {
    const R = align.rows[r], y = AXIS + r * row - align.top; if (y > h) break;
    if (align.hover && align.hover.r === r) { c.fillStyle = colors.hover; c.fillRect(0, y, w, row); }
    const lc = PALETTE[laneColors[R.key]]; if (lc) { c.fillStyle = lc; c.fillRect(0, y + 1, 4, row - 2); }
    c.textAlign = "left"; c.fillStyle = colors.ink; c.font = "12px system-ui, -apple-system, sans-serif";
    c.fillText(fitText(c, R.name, GUTTER - 20), 10, y + 10);
    c.fillStyle = colors["ink-3"]; c.font = "11px system-ui, -apple-system, sans-serif";
    c.fillText(fitText(c, R.meta, GUTTER - 20), 10, y + 24);
    c.save(); c.beginPath(); c.rect(GUTTER, y, w - GUTTER, row); c.clip();
    const a0 = Math.max(GUTTER, axOf(0)), b0 = Math.min(w, axOf(R.b - R.a));
    c.fillStyle = colors["surface-2"]; if (b0 > a0) c.fillRect(a0, y + 2, b0 - a0, row - 5);
    align.U.draw(c, R, y, w);
    c.restore();
    c.fillStyle = colors.grid; c.fillRect(0, y + row - 1, w, 1);
  }
  // The ruler.
  c.fillStyle = colors.surface; c.fillRect(0, 0, w, AXIS);
  c.fillStyle = colors.axis; c.fillRect(0, AXIS - 1, w, 1);
  c.textAlign = "left"; c.font = "11px system-ui, -apple-system, sans-serif";
  for (let t = Math.ceil(align.x0 / step) * step; t <= align.x0 + align.span; t += step) {
    const x = axOf(t); if (x < GUTTER) continue;
    c.fillStyle = colors.grid; c.fillRect(Math.round(x), AXIS, 1, h - AXIS);
    c.fillStyle = colors["ink-2"]; c.fillText(t ? "+" + fmtDur(t) : "start", x + 4, AXIS / 2);
  }
}
// What the pointer is on: a row, and in it what the unit says.
function alignHit(e) {
  const row = align.U.h(), r = Math.floor((e.offsetY - AXIS + align.top) / row);
  if (e.offsetY < AXIS || r < 0 || r >= align.rows.length) return null;
  const R = align.rows[r], dy = e.offsetY - AXIS + align.top - r * row;
  if (e.offsetX < GUTTER) return { r, R, kind: "row" };
  const el = aeOf(e.offsetX), tol = 4 / (aW() - GUTTER - 10) * align.span;
  return { r, R, el, kind: "row", ...align.U.hit(R, el, dy, tol) };
}
function alignTip(h) {
  const R = h.R, from = t => `<div class="k">+${fmtDur(t - R.a)} from its start · ${fmt(t)}</div>`;
  if (h.kind === "prompt") return `<b>${PROMPT_KINDS[P[h.k].k]}</b><div>${esc(P[h.k].x.slice(0, 160))}</div>${from(P[h.k].t)}`;
  if (h.kind === "call") return callTip(h.i, R.a);
  if (h.kind === "commit") { const cm = D.commits[h.i]; return `<b class="mono">${esc(String(cm[2]).slice(0, 8))}</b> ${esc(cm[3])}${from(cm[0])}`; }
  if (h.kind === "pr") { const p = D.prs[h.i]; return `<b>${esc(p.x)}</b><div class="k">${p.m != null ? `merged after ${fmtDur(p.m - p.a)}` : p.c != null ? "closed" : "open"}</div>${from(p.a)}`; }
  if (h.kind === "release") return `<b>${esc(D.releases[h.i].g)}</b>${from(D.releases[h.i].t)}`;
  if (h.kind === "run") return `<b>Ran ${fmtDur(h.r[1] - h.r[0])}</b>${h.r[2] ? `<div class="k">Still open</div>` : ""}${from(h.r[0])}`;
  return align.U.tip(R) + (h.el != null && h.el >= 0 && h.el <= R.b - R.a ? `<div class="k">+${fmtDur(h.el)} from its start</div>` : "");
}
let aDrag = null;
alignC.addEventListener("pointerdown", e => { if (e.button !== 0) return; aDrag = { x: e.clientX, y: e.clientY, x0: align.x0, top: align.top, moved: false }; alignC.setPointerCapture(e.pointerId); });
alignC.addEventListener("pointermove", e => {
  if (aDrag) {
    const dx = e.clientX - aDrag.x, dy = e.clientY - aDrag.y;
    if (Math.abs(dx) + Math.abs(dy) > 3) aDrag.moved = true;
    if (aDrag.moved) { align.x0 = aDrag.x0 - dx / (aW() - GUTTER - 10) * align.span; align.top = Math.max(0, Math.min(aMaxTop(), aDrag.top - dy)); hideTip(); drawAlign(); return; }
  }
  const h = alignHit(e); align.hover = h; drawAlign();
  alignC.style.cursor = h ? "pointer" : "grab";
  if (h) showTip(alignTip(h), e); else hideTip();
});
alignC.addEventListener("pointerup", e => {
  const d = aDrag; aDrag = null; if (!d || d.moved) return;
  const h = alignHit(e); if (!h) return;
  if (h.kind === "prompt") select(h.k); else if (h.kind === "call") pick("call", h.i);
  else if (h.kind === "commit" || h.kind === "pr" || h.kind === "release") pick(h.kind, h.i);
  else align.U.open(h.R);
});
alignC.addEventListener("pointerleave", () => { if (align) { align.hover = null; hideTip(); drawAlign(); } });
alignC.addEventListener("wheel", e => {
  e.preventDefault();
  if (e.ctrlKey || e.metaKey) {
    const at = aeOf(e.offsetX), f = Math.exp(e.deltaY * 0.01);
    align.span = Math.max(5, Math.min(90 * 86400, align.span * f)); align.x0 = at - (e.offsetX - GUTTER) / (aW() - GUTTER - 10) * align.span;
  } else if (e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) align.x0 += (e.deltaX || e.deltaY) / (aW() - GUTTER - 10) * align.span;
  else align.top = Math.max(0, Math.min(aMaxTop(), align.top + e.deltaY));
  hideTip(); drawAlign();
}, { passive: false });
// ---- Zoom history ------------------------------------------------------------
// Each range the view settles on, half a second after the last zoom or move:
// a drag or a scroll is one entry. ↶ ↷, or Z and ⇧Z, go through them.
const zoomHist = []; let zoomAt_ = -1, zoomTimer = 0;
function noteRange() { clearTimeout(zoomTimer); zoomTimer = setTimeout(keepRange, 500); }
function keepRange() {
  zoomTimer = 0;
  const cur = zoomHist[zoomAt_];
  if (!cur || Math.abs(cur[0] - view.a) > 0.5 || Math.abs(cur[1] - view.b) > 0.5) {
    zoomHist.length = zoomAt_ + 1; zoomHist.push([view.a, view.b]);
    if (zoomHist.length > 100) zoomHist.shift();
    zoomAt_ = zoomHist.length - 1;
  }
  updateZoom();
}
function stepZoom(d) {
  if (zoomTimer) { clearTimeout(zoomTimer); keepRange(); }
  const j = zoomAt_ + d; if (j < 0 || j >= zoomHist.length) return;
  zoomAt_ = j; setView(zoomHist[j][0], zoomHist[j][1]);
  clearTimeout(zoomTimer); zoomTimer = 0; updateZoom();
}
const rangeName = ([a, b]) => `${dfFull.format(dateOf(a))} – ${dfFull.format(dateOf(b))}`;
function updateZoom() {
  const back = $("zback"), fwd = $("zfwd");
  back.disabled = zoomAt_ <= 0; fwd.disabled = zoomAt_ >= zoomHist.length - 1;
  back.title = back.disabled ? "Zoom back: no range before" : `Back to ${rangeName(zoomHist[zoomAt_ - 1])} (Z)`;
  fwd.title = fwd.disabled ? "Zoom forward: no range after" : `Forward to ${rangeName(zoomHist[zoomAt_ + 1])} (⇧Z)`;
}
// ---- Keys and gestures --------------------------------------------------------
// Every key and gesture the page has, in the platform's keys. ? opens it.
function openKeys() {
  const k = (...ks) => ks.map(x => `<kbd>${esc(x)}</kbd>`).join(" "), mod = MAC ? "⌘" : "Ctrl", alt = MAC ? "⌥" : "Alt";
  const part = (title, rows) => `<section><h3>${title}</h3><dl>${rows.map(([a, b]) => `<dt>${a}</dt><dd>${b}</dd>`).join("")}</dl></section>`;
  $("keys").innerHTML = `<h2 id="keysTitle">Keys and gestures</h2><p class="meta">Esc closes this.</p><div class="cols">` +
    part("Moving", [["Drag, or scroll sideways", "Move in time"], [`${k("⇧")}-scroll`, "Move in time"], [`${k(mod)}-scroll, pinch, ${k("+")} ${k("−")}`, "Zoom"],
      ["Double-click", "Zoom in there"], [`${k("Z")} ${k("⇧Z")}, ↶ ↷`, "Back and forth through the ranges looked at"],
      [`${k(alt)}-scroll, ↕ − ↕ +`, "Shorter or taller rows"], ["Drag across the strip above", "Pick a range"],
      [`${k("Space")}, ▶`, "Play: the playhead sweeps the view, which follows it"], ["Click the time axis", "Put the playhead there"]]) +
    part("Selecting", [["Click", "Open it in the panel"], [`${k("←")} ${k("→")}`, "The one before and after"], [`${k("⇧←")} ${k("⇧→")}`, "Your prompt before and after"],
      [`${MAC ? k("⌘[") + " " + k("⌘]") : k("Alt+←") + " " + k("Alt+→")}, ‹ ›`, "Back and forth through what was selected"],
      [`${k("Esc")}, Clear`, "Clear the selection, the search and the outlines"]]) +
    part("Lanes", [["Drag a card", "Move the lane"], ["S on a card", "Show it alone in its group (solo)"], [`${k(mod)}-click, ${k("⇧")}-click S`, "Add one, add a range"],
      [`${k(alt)}-click S`, "Solo safe: no solo hides it"], [`${k(mod)}- or ${k("⇧")}-scroll over the cards`, "Scroll the lanes"], ["× on a card", "Hide it (mute)"],
      [`Drag a session card's lower edge, ${k(alt)}-scroll over it`, "Its rows taller or shorter; double-click the edge to reset"],
      ["Right-click a card", "Give the lane a colour"], ["A legend item", "Hide or show its marks"], ["Align", `Sessions, turns, repositories or resources from their own start; ${k("Esc")} leaves`]]) +
    part("Markers and views", [[k("M"), "Drop a marker where the pointer is"], [`${k(",")} ${k(".")}`, "Go to the marker before, after"],
      [`${k("1")} … ${k("9")}`, "Bring back a saved view"], ["Locations", "Name markers, save and update views"]]) +
    part("Page", [[k("?"), "This sheet"], ["» on the axis", "Fold the panel"], ["⌃ beside the title", "Fold the header"]]) + `</div>`;
  $("keys").showModal();
}
$("keysBtn").onclick = openKeys;
$("keys").addEventListener("click", e => { if (e.target === $("keys")) $("keys").close(); });
$("zback").onclick = () => stepZoom(-1);
$("zfwd").onclick = () => stepZoom(1);
const HIDDEN_KEY = D.span ? "usage-timeline.export.hidden." + EXPORT_ID : "usage-timeline.hidden";
let hiddenLanes = new Set();
try { hiddenLanes = new Set(JSON.parse(localStorage.getItem(HIDDEN_KEY) || "[]")); } catch {}
const itemKey = (t, i) => "x:" + t.key + "/" + D.projects[t.items[i].p] + "/" + t.items[i].n;
const repoKey = r => "r:" + repoNames[r].toLowerCase();
// Lanes soloed, by group ("repos", a resource type's key, "sessions"): a
// group with some soloed shows only those, and counts only those, as if the
// others were hidden. The page keeps them while it is open only.
const solo = {}, soloAnchor = {};
const soloed = g => !!(solo[g] && solo[g].size);
// A lane solo safe shows whatever its group soloes, as a DAW's track solo
// safe keeps playing; the page keeps them.
const SAFE_KEY = D.span ? "usage-timeline.export.soloSafe." + (D.id || D.span.join("-")) : "usage-timeline.soloSafe";
const soloSafe = new Set((() => { try { const v = JSON.parse(localStorage.getItem(SAFE_KEY) || "null"); return Array.isArray(v) ? v : init.soloSafe || []; } catch { return init.soloSafe || []; } })());
const keepSafe = () => { try { localStorage.setItem(SAFE_KEY, JSON.stringify([...soloSafe])); } catch {} };
const soloOn = (g, key) => !soloed(g) || solo[g].has(key) || soloSafe.has(key);
// While ⌘ (ctrl off a Mac) or ⇧ is held, a soloed group lays out its other
// lanes again, dimmed, for more to be picked.
const MAC = /Mac|iP/.test(navigator.platform);
// The buttons that have a gesture say it, in the platform's own keys.
$("zin").title = `Zoom in (${MAC ? "⌘" : "Ctrl"}-scroll or pinch, or double-click the timeline)`;
$("zout").title = `Zoom out (${MAC ? "⌘" : "Ctrl"}-scroll or pinch)`;
$("vout").title = `Shorter rows (${MAC ? "⌥" : "Alt"}-scroll)`;
$("vin").title = `Taller rows (${MAC ? "⌥" : "Alt"}-scroll)`;
const multiKey = e => MAC ? e.metaKey : e.ctrlKey;
let soloPick = false;
const shownSession0 = i => visibleProject(S[i].p) && !hiddenLanes.has("g:sessions") && !hiddenLanes.has("s:" + S[i].id);
const shownRepo0 = r => repoInProject(r) && !hiddenLanes.has("g:repos") && !hiddenLanes.has(repoKey(r));
const shownItem0 = (t, i) => visibleProject(t.items[i].p) && !hiddenLanes.has("g:" + t.key) && !hiddenLanes.has(itemKey(t, i));
const shownSession = i => shownSession0(i) && soloOn("sessions", "s:" + S[i].id);
const shownRepo = r => shownRepo0(r) && soloOn("repos", repoKey(r));
const shownItem = (t, i) => shownItem0(t, i) && soloOn(t.key, itemKey(t, i));
hiddenLanes = new Set([...hiddenLanes].filter(k => /^[srxg]:/.test(k)));
if (D.span) {
  const known = new Set([...S.map(s => "s:" + s.id), ...repoNames.map((r, i) => repoKey(i)), ...RT.flatMap(t => t.items.map((it, i) => itemKey(t, i))),
    "g:repos", ...RT.map(t => "g:" + t.key), "g:sessions"]);
  hiddenLanes = new Set([...hiddenLanes].filter(k => known.has(k)));
}
// Lanes keep the order they were dragged into, by the same keys. A lane never
// placed keeps its default place among the others. An export starts from the
// order it was made with and keeps its own.
const ORDER_KEY = D.span ? "usage-timeline.export.order." + EXPORT_ID : "usage-timeline.order";
let order = {};
try { order = JSON.parse(localStorage.getItem(ORDER_KEY) || "null") || init.order || {}; } catch { order = init.order || {}; }
for (const [k, v] of Object.entries(order)) if (Array.isArray(v)) order[k] = v.filter(x => /^[srxg]:/.test(x));
// Each group's lanes in an order picked from these, the first being the
// default; lanes moved by hand keep their place on top of it. Ties keep the
// default order.
const callsIn = list => {
  let n = 0;
  for (let j = lowerBound(list, view.a - maxDur, i => cS[i]); j < list.length && cS[list[j]] <= view.b; j++) if (cS[list[j]] + cD[list[j]] >= view.a) n++;
  return n;
};
const repoFirst = repoNames.map(() => Infinity), repoLast = repoNames.map(() => -Infinity);
const seenAt = (r, a, b = a) => { repoFirst[r] = Math.min(repoFirst[r], a); repoLast[r] = Math.max(repoLast[r], b); };
D.commits.forEach(c => seenAt(c[1], c[0]));
D.prs.forEach((p, i) => seenAt(prRepo[i], p.a, p.m ?? p.c ?? p.a));
D.releases.forEach(r => seenAt(repoOf(r.r), r.t));
const repoBusy = r => (commitsBy[r] || []).filter(i => D.commits[i][0] >= view.a && D.commits[i][0] <= view.b).length +
  (prsBy[r] || []).filter(i => { const p = D.prs[i]; return p.a <= view.b && (p.m ?? p.c ?? nowRel) >= view.a; }).length +
  (relBy[r] || []).filter(i => D.releases[i].t >= view.a && D.releases[i].t <= view.b).length;
const SORTS = {
  repos: { name: "Repositories", by: {
    first: ["First active", r => repoFirst[r]], last: ["Last active", r => -repoLast[r]],
    busy: ["Most activity in view", r => -repoBusy(r)], name: ["Name", r => repoNames[r].toLowerCase()] } },
  ...Object.fromEntries(RT.map(t => [t.key, { name: t.name, by: {
    created: ["Created", i => t.items[i].c], newest: ["Created, newest first", i => -t.items[i].c],
    used: ["Last used", i => -(t.items[i].l ?? t.items[i].d ?? t.items[i].c)], calls: ["Most calls in view", i => -callsIn(t.itemCalls[i])],
    name: ["Name", i => t.items[i].n.toLowerCase()] } }])),
  sessions: { name: "Sessions", by: {
    start: ["Started", i => S[i].a], newest: ["Started, newest first", i => -S[i].a], active: ["Last active", i => -S[i].b],
    calls: ["Most calls in view", i => -callsIn(sessCalls[i])], cost: ["Cost", i => -(S[i].cost || 0)],
    project: ["Project", i => D.projects[S[i].p].toLowerCase()], title: ["Title", i => sessionName(i).toLowerCase()] } },
};
const sortOf = kind => { const k = order.sort?.[kind]; return k in SORTS[kind].by ? k : Object.keys(SORTS[kind].by)[0]; };
function sortLanes(kind, list) {
  const f = SORTS[kind].by[sortOf(kind)][1];
  return list.map((x, j) => [f(x), j, x]).sort((a, b) => a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[1] - b[1]).map(e => e[2]);
}
function ordered(list, keyOf, saved) {
  if (!saved || !saved.length) return list;
  const pos = new Map(saved.map((k, i) => [k, i])), slots = [];
  list.forEach((x, i) => { if (pos.has(keyOf(x))) slots.push(i); });
  const moved = slots.map(i => list[i]).sort((x, y) => pos.get(keyOf(x)) - pos.get(keyOf(y)));
  const out = list.slice(); slots.forEach((slot, j) => { out[slot] = moved[j]; });
  return out;
}
function saveOrder(kind, keys) {
  const set = new Set(keys);
  order = { ...order, [kind]: [...keys, ...(order[kind] || []).filter(k => !set.has(k))] };
  storeOrder();
}
function storeOrder() {
  try { localStorage.setItem(ORDER_KEY, JSON.stringify(order)); } catch {}
  const custom = ["groups", ...Object.keys(SORTS)].some(k => order[k]?.length) || Object.keys(SORTS).some(k => sortOf(k) !== Object.keys(SORTS[k].by)[0]);
  $("ordBtn").setAttribute("aria-pressed", String(custom));
  if (!$("ordPop").hidden) renderOrder();
}
function renderOrder() {
  const moved = kind => order[kind]?.length ? `<div class="moved"><span>Lanes moved by hand keep their place</span><button class="btn" data-clear="${esc(kind)}">Put back</button></div>` : "";
  const groups = ordered(Object.keys(SORTS), k => "g:" + k, order.groups).map(k => SORTS[k].name).join(", ");
  $("ordPop").innerHTML = `<p class="note">Each group's lanes follow the order picked here. A lane dragged by its name keeps its place on top of it.</p>` +
    `<ul class="list"><li><div><span>Groups</span><span class="moved">${esc(groups)}</span></div>${order.groups?.length ? `<div class="moved"><span>Moved by hand</span><button class="btn" data-clear="groups">Put back</button></div>` : ""}</li>` +
    Object.entries(SORTS).map(([kind, { name, by }]) => `<li><div><span>${esc(name)}</span><select data-sort="${esc(kind)}" aria-label="Order of the ${esc(name.toLowerCase())}">` +
      Object.entries(by).map(([k, [label]], j) => `<option value="${k}"${sortOf(kind) === k ? " selected" : ""}>${label}${j ? "" : " (default)"}</option>`).join("") +
      `</select></div>${moved(kind)}</li>`).join("") + `</ul>` +
    `<div class="row"><button class="btn" id="ordReset">Default order</button></div>`;
  $("ordPop").querySelectorAll("[data-sort]").forEach(sel => sel.onchange = () => {
    // Picking an order is asking for it: the lanes moved by hand in that group go back.
    order = { ...order, sort: { ...order.sort, [sel.dataset.sort]: sel.value }, [sel.dataset.sort]: [] };
    storeOrder(); relayout();
  });
  $("ordPop").querySelectorAll("[data-clear]").forEach(b => b.onclick = () => { order = { ...order, [b.dataset.clear]: [] }; storeOrder(); relayout(); });
  $("ordReset").onclick = () => { order = {}; storeOrder(); relayout(); };
}
$("ordBtn").onclick = () => {
  const open = $("ordPop").hidden; $("ordPop").hidden = !open; placePop($("ordPop")); $("ordBtn").setAttribute("aria-expanded", String(open));
  if (open) renderOrder();
};
storeOrder();
const laneKey = L => L.type === "session" ? "s:" + S[L.s].id : L.type === "repo" ? repoKey(L.r) : L.type === "item" ? itemKey(RT[L.rt], L.i)
  : L.type === "group" ? "g:" + L.key : L.type === "repoAll" ? "g:repos" : L.type === "itemAll" ? "g:" + RT[L.rt].key
  : L.type === "sessionAll" ? "g:sessions" : null;
function lowerBound(arr, x, key) {
  let lo = 0, hi = arr.length;
  while (lo < hi) { const m = (lo + hi) >> 1; if (key(arr[m]) < x) lo = m + 1; else hi = m; }
  return lo;
}
function relayout() {
  if (!play) noteRange();
  const a = view.a, b = view.b;
  applySizes();
  lanes = []; let y = 0;
  const add = (type, h, extra) => { lanes.push({ type, y, h, ...extra }); y += h; };
  // Repositories with something shown in view, the marks the legend hides
  // left out.
  const repos = [], prIn = i => { const p = D.prs[i]; return markOn(prMark(i)) && p.a <= b && (p.m ?? p.c ?? nowRel) >= a; };
  repoNames.forEach((name, r) => {
    const cm = commitsBy[r] || [], pr = prsBy[r] || [], rl = relBy[r] || [];
    const has = (markOn("commit") && cm.some(i => D.commits[i][0] >= a && D.commits[i][0] <= b)) || pr.some(prIn) ||
      (markOn("release") && rl.some(i => D.releases[i].t >= a && D.releases[i].t <= b));
    if (has && shownRepo0(r)) repos.push(r);
  });
  // A group shows its header only, one lane for all, or a lane each. Of n
  // lanes in view, those soloed; a lane each lays out the others too while
  // they are picked, dimmed.
  const split = (g, list, key) => { const on = list.filter(x => soloOn(g, key(x))); return { on, each: soloPick && soloed(g) ? list : on }; };
  const group = (key, name, n, of = n) => {
    const shut = state.shut.has(key), sol = soloed(key);
    add("group", GROUP, { key, label: `${shut ? "▸" : "▾"} ${name} · ${sol ? `${n} of ${of}` : n}`, n, more: shut || !state.open[key], less: !shut, solo: sol });
    return !shut;
  };
  const items = RT.map(t => {
    const list = [];
    t.items.forEach((it, i) => { if (it.c != null && shownItem0(t, i) && it.c <= b && (it.d ?? it.l ?? it.c) >= a) list.push(i); });
    return list.sort((x, y2) => t.items[x].c - t.items[y2].c);
  });
  sessionLane.fill(-1); agentLane.fill(-1);
  const ss = [];
  S.forEach((s, i) => {
    if (!shownSession0(i) || s.a > b || s.b < a) return;
    const cs = sessCalls[i], ps = sessPrompts[i];
    const k = lowerBound(cs, a - maxDur, j => cS[j]);
    let any = false;
    for (let j = k; j < cs.length && cS[cs[j]] <= b; j++) if (cS[cs[j]] + cD[cs[j]] >= a) { any = true; break; }
    if (!any) { const q = lowerBound(ps, a, j => P[j].t); any = q < ps.length && P[ps[q]].t <= b; }
    if (any) ss.push(i);
  });
  const blocks = {
    repos() {
      if (!repos.length) return;
      const { on, each } = split("repos", repos, repoKey);
      if (!group("repos", "Repositories", on.length, repos.length) || !on.length && !each.length) return;
      if (state.open.repos) ordered(sortLanes("repos", each), repoKey, order.repos).forEach(r => { const pack = packPrs((prsBy[r] || []).filter(i => markOn(prMark(i)))); add("repo", repoHeight(pack), { r, pack, dim: !soloOn("repos", repoKey(r)) }); });
      // Its row of pull requests open only where one shows in view.
      else if (on.length) { const prRow = on.some(r => (prsBy[r] || []).some(prIn)); add("repoAll", CROW + (prRow ? Math.max(18, Math.round(22 * state.vz)) : 0), { repos: on, prRow }); }
    },
    ...Object.fromEntries(RT.map((t, rt) => [t.key, () => {
      const list = items[rt];
      if (!list.length) return;
      const { on, each } = split(t.key, list, i => itemKey(t, i));
      if (!group(t.key, t.name, on.length, list.length)) return;
      if (state.open[t.key]) ordered(sortLanes(t.key, each), i => itemKey(t, i), order[t.key]).forEach(i => add("item", ITEM, { rt, i, dim: !soloOn(t.key, itemKey(t, i)) }));
      // How many ran at once, where the legend shows runs and one ran in view.
      else if (on.length && markOn("run:" + t.key) && stepsIn(t.running, a, b)) add("itemAll", RUN, { rt });
    }])),
    sessions() {
      if (!ss.length) return;
      const key = i => "s:" + S[i].id, { on, each } = split("sessions", ss, key);
      if (!group("sessions", "Sessions", on.length, ss.length)) return;
      const G = lanes[lanes.length - 1];
      // All of them in one lane, their calls and prompts over each other's.
      if (!state.open.sessions) { if (on.length) { on.forEach(i => { sessionLane[i] = lanes.length; }); add("sessionAll", sessionH(RH), { ss: on }); } return; }
      // Each session under the nearest one it branched from that is in view.
      const vis = new Set(each), kids = new Map([[-1, []]]);
      const up = i => { let f = S[i].f; while (f != null && !vis.has(f)) f = S[f].f; return f ?? -1; };
      each.forEach(i => { const pv = up(i); if (!kids.has(pv)) kids.set(pv, []); kids.get(pv).push(i); });
      // Its subagents with calls in view, each in a row of its own under it
      // while it is open.
      const inView = i => !state.side ? [] : sessAgents[i].filter(g => cS[agentCalls[g][0]] <= b && agentEnd[g] >= a)
        .sort((x, z) => cS[agentCalls[x][0]] - cS[agentCalls[z][0]]);
      const emit = (i, pv) => {
        const at = lanes.length, agents = inView(i), open = agents.length > 0 && state.subs.has(S[i].id);
        const dim = !soloOn("sessions", key(i));
        const rh = laneRH(key(i));
        sessionLane[i] = at; add("session", sessionH(rh), { s: i, pv, agents, open, dim, rh });
        if (agents.length && !open) G.more = true;
        if (open) { G.open = true; agents.forEach(g => { agentLane[g] = lanes.length; add("agent", AGENT, { a: g, s: i, dim }); }); }
        ordered(sortLanes("sessions", kids.get(i) || []), key, order.sessions).forEach(c => emit(c, i));
        lanes[at].end = lanes.length;
      };
      ordered(sortLanes("sessions", kids.get(-1)), key, order.sessions).forEach(i => emit(i, -1));
    },
  };
  ordered(Object.keys(blocks), k => "g:" + k, order.groups).forEach(k => blocks[k]());
  const most = {};
  for (const L of lanes) {
    L.busy = L.type === "session" ? callsIn(sessCalls[L.s]) : L.type === "item" ? callsIn(RT[L.rt].itemCalls[L.i]) : L.type === "repo" ? repoBusy(L.r) : null;
    if (L.busy != null) most[L.type] = Math.max(most[L.type] || 0, L.busy);
  }
  for (const L of lanes) if (L.busy != null) L.meter = most[L.type] ? L.busy / most[L.type] : 0;
  totalH = y + AXIS + 8;
  resize();
  syncRange();
}
function resize() {
  dpr = window.devicePixelRatio || 1;
  W = wrap.clientWidth; H = wrap.clientHeight; GUTTER = W < 600 ? 128 : 210;
  tl.width = Math.round(W * dpr); tl.height = Math.round(H * dpr);
  tl.style.height = H + "px";
  spacer.style.height = Math.max(0, totalH - H) + "px";
  placeFold();
  drawAll();
}
new ResizeObserver(() => { resize(); drawOverview(); }).observe(wrap);
wrap.addEventListener("scroll", () => draw(), { passive: true });

const xOf = t => GUTTER + (t - view.a) / (view.b - view.a) * (W - GUTTER - 10);
const tOf = x => view.a + (x - GUTTER) / (W - GUTTER - 10) * (view.b - view.a);

// ---- Drawing --------------------------------------------------------------
const STEPS = [60, 300, 900, 1800, 3600, 3 * 3600, 6 * 3600, 12 * 3600, 86400, 2 * 86400, 7 * 86400];
function ellipsize(text, max) { return fitText(ctx, text, max); }
function fitText(ctx, text, max) {
  if (ctx.measureText(text).width <= max) return text;
  let lo = 0, hi = text.length;
  while (lo < hi) { const m = (lo + hi + 1) >> 1; if (ctx.measureText(text.slice(0, m) + "…").width <= max) lo = m; else hi = m - 1; }
  return text.slice(0, lo) + "…";
}
function localMidnight(t) { const d = dateOf(t); d.setHours(0, 0, 0, 0); return d.getTime() / 1000 - T0; }
function ticks() {
  const span = view.b - view.a, px = W - GUTTER - 10;
  const step = STEPS.find(s => px * s / span >= 92) || 14 * 86400;
  const out = [];
  let t;
  if (step >= 86400) { t = localMidnight(view.a); while (t < view.a) t += 86400; }
  else { const off = -dateOf(view.a).getTimezoneOffset() * 60; t = Math.ceil((view.a + T0 + off) / step) * step - T0 - off; }
  for (; t <= view.b; t += step) {
    if (step >= 86400) { t = localMidnight(t + 7200); if (t < view.a) continue; }
    out.push(t);
  }
  return { step, out };
}
function drawAll() { draw(); drawOverview(); updateStats(); updateClear(); }
// What the page highlights, each left on by a click or a search until it is
// cleared: the search's matches, the failed calls picked in the panel, and
// what is open in it with its turn and message.
function highlights() {
  const h = [];
  if (state.q) h.push(`the search “${state.q}”`);
  if (state.fsel) h.push("the failed calls outlined");
  if (state.pick || state.sel >= 0 || state.msgSel) h.push(state.pick ? "what is picked" : "the turn picked");
  return h;
}
function clearHighlights() {
  state.q = ""; $("q").value = ""; state.fsel = null; state.sel = -1; state.pick = null; state.msgSel = null;
  drawAll(); renderPanel();
}
let clearTip = null;
function updateClear() {
  const h = highlights(), tip = h.length ? `Clear ${h.length > 1 ? h.slice(0, -1).join(", ") + " and " + h.at(-1) : h[0]} (Esc)` : "Nothing is highlighted";
  if (tip === clearTip) return;
  clearTip = tip; const b = $("clearBtn"); b.disabled = !h.length; b.title = tip;
}
$("clearBtn").onclick = clearHighlights;
let frames = 0;
function draw() {
  frames++;
  if (!W) return;
  const top = wrap.scrollTop;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, W, H);
  ctx.fillStyle = colors.surface; ctx.fillRect(0, 0, W, H);
  const { step, out } = ticks();
  // Day bands and grid.
  ctx.save(); ctx.beginPath(); ctx.rect(GUTTER, AXIS, W - GUTTER, H - AXIS); ctx.clip();
  if (step <= 12 * 3600) {
    let d = localMidnight(view.a);
    for (; d < view.b; d += 86400) {
      const day = dateOf(d + 7200).getDay(), m = localMidnight(d + 7200);
      if (day === 0 || day === 6) { ctx.fillStyle = colors["surface-2"]; ctx.fillRect(xOf(m), AXIS, xOf(m + 86400) - xOf(m), H); }
      d = m;
    }
  }
  ctx.strokeStyle = colors.grid; ctx.lineWidth = 1; ctx.beginPath();
  out.forEach(t => { const x = Math.round(xOf(t)) + .5; ctx.moveTo(x, AXIS); ctx.lineTo(x, H); });
  ctx.stroke();
  ctx.restore();

  // Lanes, their colours first.
  const first = lowerBound(lanes, top - 60, l => l.y + l.h);
  drawColors(top, first);
  ctx.save(); ctx.beginPath(); ctx.rect(0, AXIS, W, H - AXIS); ctx.clip();
  for (let li = first; li < lanes.length; li++) {
    const L = lanes[li], y = L.y - top + AXIS;
    if (y > H) break;
    if (L.type === "group") drawGroup(L, y);
    else if (L.type === "repo") drawRepo(L, y);
    else if (L.type === "repoAll") drawRepo(L, y);
    else if (L.type === "item") drawItem(L, y);
    else if (L.type === "itemAll") { drawRunning(L, y); drawUsedItem(L, y); }
  }
  drawCalls(top);
  drawMeters(top, first);
  for (let li = first; li < lanes.length; li++) {
    const L = lanes[li], y = L.y - top + AXIS;
    if (y > H) break;
    if (L.type === "session") drawSessionOverlay(L, y);
    else if (L.type === "sessionAll") L.ss.forEach(i => drawSessionOverlay(L, y, i));
    else if (L.type === "agent") drawAgentOverlay(L, y);
  }
  drawPicked(top);
  drawHover(top);
  drawDimmed(top);
  drawSoloButtons(top);
  drawReportButton(top);
  drawHideButton(top);
  drawLaneDrag(top);
  ctx.restore();

  // Markers: a dashed line down the lanes.
  if (markers.length) {
    ctx.save(); ctx.strokeStyle = colors.marker; ctx.setLineDash([4, 3]); ctx.globalAlpha = .75; ctx.beginPath();
    for (const m of markers) { const x = Math.round(markerX(m)) + .5; if (x > GUTTER && x < W) { ctx.moveTo(x, AXIS); ctx.lineTo(x, H); } }
    ctx.stroke(); ctx.restore();
  }
  // Axis on top.
  ctx.fillStyle = colors.surface; ctx.fillRect(0, 0, W, AXIS);
  ctx.strokeStyle = colors.axis; ctx.beginPath(); ctx.moveTo(0, AXIS - .5); ctx.lineTo(W, AXIS - .5); ctx.stroke();
  ctx.font = "11px system-ui, -apple-system, sans-serif"; ctx.textBaseline = "middle";
  out.forEach(t => {
    const x = xOf(t), d = dateOf(t), midnight = d.getHours() === 0 && d.getMinutes() === 0;
    ctx.fillStyle = midnight ? colors.ink : colors["ink-2"];
    ctx.font = (midnight ? "600 " : "") + "11px system-ui, -apple-system, sans-serif";
    const label = step >= 86400 || midnight ? dfDay.format(d) : dfTime.format(d);
    if (x > GUTTER - 4) ctx.fillText(label, x + 4, AXIS / 2);
  });
  ctx.fillStyle = colors.surface; ctx.fillRect(0, 0, GUTTER - 6, AXIS - 1); if (folds.panel) ctx.fillRect(W - FOLD_W, 0, FOLD_W, AXIS - 1);
  ctx.fillStyle = colors["ink-2"]; ctx.font = "11px system-ui, -apple-system, sans-serif";
  ctx.fillText(ellipsize(`${dfDay.format(dateOf(view.a))} – ${dfDay.format(dateOf(view.b))} · ${fmtDur(view.b - view.a)}`, GUTTER - 16), 10, AXIS / 2);
  // A marker's flag, numbered in time order, on the axis.
  ctx.font = "600 11px system-ui, -apple-system, sans-serif";
  markers.forEach((m, i) => {
    const x = Math.round(markerX(m)); if (x < GUTTER || x > W - (folds.panel ? FOLD_W : 12)) return;
    const w = flagW(i); ctx.fillStyle = colors.marker; ctx.fillRect(x, 5, w, AXIS - 11);
    ctx.fillStyle = colors.surface; ctx.fillText(String(i + 1), x + 4, AXIS / 2 - 0.5);
  });
  placeCursor(); placePlayhead();
}
const flagW = i => ctx.measureText(String(i + 1)).width + 8;
// While the pointer is on a lane's label, a × at the gutter's edge hides it.
const HIDE = 16;
const hideBox = (L, y) => [L.type === "group" ? Math.max(GUTTER - HIDE - 6, stepBox(L, y, 1)[0] + STEP + 6 + (L.solo ? HIDE + 4 : 0)) : GUTTER - HIDE - 6,
  y + (L.type === "group" ? (L.h - HIDE) / 2 : 3)];
// Solo: on a repository's, a resource's or a session's card, left of the ×;
// on a soloed group's header, between its + and its ×, to show them all again.
const laneGroup = L => L.type === "repo" ? "repos" : L.type === "item" ? RT[L.rt].key : L.type === "session" ? "sessions" : null;
const soloBox = (L, y) => L.type === "group" ? [stepBox(L, y, 1)[0] + STEP + 4, y + (L.h - HIDE) / 2] : [GUTTER - 2 * HIDE - 10, y + 3];
function drawSoloButtons(top) {
  const h = state.hover;
  lanes.forEach((L, li) => {
    const y = L.y - top + AXIS; if (y + L.h < AXIS || y > H) return;
    const g = L.type === "group" ? (L.solo ? L.key : null) : laneGroup(L); if (!g) return;
    const safe = L.type !== "group" && soloSafe.has(laneKey(L)), lit = L.type === "group" || (soloed(g) && !L.dim && !(safe && !solo[g].has(laneKey(L))));
    if (!lit && !safe && !(L.dim && soloPick) && state.gut !== li) return;
    const [x, by] = soloBox(L, y), on = h && h.kind === "solo" && h.g === g && h.key === (L.type === "group" ? null : laneKey(L));
    if (L.type !== "group") { ctx.fillStyle = colors.surface; ctx.fillRect(x - 6, by - 1, GUTTER - x + 5, HIDE + 2); }
    ctx.fillStyle = lit ? colors.accent : on ? colors.hover : colors.surface; ctx.strokeStyle = lit || safe ? colors.accent : colors.border;
    ctx.beginPath(); ctx.roundRect(x + .5, by + .5, HIDE, HIDE, 4); ctx.fill(); if (safe && !lit) ctx.setLineDash([2, 2]); ctx.stroke(); ctx.setLineDash([]);
    ctx.fillStyle = lit ? colors.surface : safe ? colors.accent : on ? colors.ink : colors["ink-2"]; ctx.font = "700 10px system-ui, -apple-system, sans-serif";
    ctx.textAlign = "center"; ctx.textBaseline = "middle"; ctx.fillText("S", x + HIDE / 2 + .5, by + HIDE / 2 + 1.5); ctx.textAlign = "left";
  });
}
// A session's context, turn by turn: each turn's largest request, held to the
// next turn, on the scale of the page's largest.
function drawContext(s, top, h) {
  const ps = sessPrompts[s]; if (!ps.length || h < 4) return;
  let j = Math.max(0, lowerBound(ps, view.a, k => P[k].t) - 1);
  const line = new Path2D(), area = new Path2D(); let started = false, lastX = 0, lastY = 0;
  for (; j < ps.length && P[ps[j]].t <= view.b; j++) {
    const p = P[ps[j]]; if (!p.cx) continue;
    const x1 = Math.max(GUTTER, xOf(p.t)), next = ps[j + 1] != null ? P[ps[j + 1]].t : S[s].b, x2 = Math.min(W, xOf(Math.max(next, wEnd[ps[j]])));
    const yy = top + h - Math.max(1, p.cx / CTX_MAX * h);
    if (!started) { line.moveTo(x1, yy); area.moveTo(x1, top + h); area.lineTo(x1, yy); started = true; }
    else { line.lineTo(x1, lastY); line.lineTo(x1, yy); area.lineTo(x1, lastY); area.lineTo(x1, yy); }
    line.lineTo(x2, yy); area.lineTo(x2, yy); lastX = x2; lastY = yy;
  }
  if (!started) return;
  area.lineTo(lastX, top + h); area.closePath();
  ctx.fillStyle = colors["ink-3"]; ctx.globalAlpha = .18; ctx.fill(area); ctx.globalAlpha = 1;
  ctx.strokeStyle = colors["ink-2"]; ctx.lineWidth = 1.2; ctx.stroke(line); ctx.lineWidth = 1;
}
// The turn whose context is drawn at t: the last one started by then.
function contextAt(s, t) {
  const ps = sessPrompts[s]; let j = lowerBound(ps, t, k => P[k].t);
  if (j >= ps.length || P[ps[j]].t > t) j--;
  while (j >= 0 && !P[ps[j]].cx) j--;
  return j >= 0 ? ps[j] : -1;
}
// A lane's colour, picked by hand: a strip along its card's edge, a faint
// band across its lane. The page keeps them; an export starts from them.
const PALETTE = { red: "#e5484d", orange: "#f76b15", yellow: "#e2a336", green: "#46a758", teal: "#12a594", blue: "#0090ff", purple: "#8e4ec6", pink: "#d6409f" };
const COLORS_KEY = D.span ? "usage-timeline.export.colors." + (D.id || D.span.join("-")) : "usage-timeline.colors";
const laneColors = (() => { try { const v = JSON.parse(localStorage.getItem(COLORS_KEY) || "null"); return v && typeof v === "object" ? v : init.colors || {}; } catch { return init.colors || {}; } })();
const keepColors = () => { try { localStorage.setItem(COLORS_KEY, JSON.stringify(laneColors)); } catch {} };
function drawColors(top, first) {
  for (let li = first; li < lanes.length; li++) {
    const L = lanes[li], y = L.y - top + AXIS; if (y > H) break;
    const c = PALETTE[laneColors[laneKey(L)]]; if (!c || y + L.h < AXIS) continue;
    ctx.fillStyle = c; ctx.globalAlpha = .07; ctx.fillRect(GUTTER, y, W - GUTTER, L.h);
    ctx.globalAlpha = 1; ctx.fillRect(0, y + 1, 4, L.h - 2);
  }
}
function openColors(e, key) {
  const pop = $("colorPop");
  pop.innerHTML = Object.entries(PALETTE).map(([n, c]) => `<button class="sw${laneColors[key] === n ? " on" : ""}" data-c="${n}" title="${cap(n)}" aria-label="${cap(n)}" style="background:${c}"></button>`).join("") +
    `<button class="btn" data-c="" title="No colour">None</button>`;
  pop.hidden = false;
  pop.style.left = Math.min(innerWidth - pop.offsetWidth - 8, e.clientX) + "px"; pop.style.top = Math.min(innerHeight - pop.offsetHeight - 8, e.clientY) + "px";
  pop.querySelectorAll("[data-c]").forEach(b => b.onclick = () => {
    if (b.dataset.c) laneColors[key] = b.dataset.c; else delete laneColors[key];
    keepColors(); pop.hidden = true; draw();
  });
}
tl.addEventListener("contextmenu", e => {
  const got = e.offsetX < GUTTER ? laneAt(e.offsetY) : null, key = got && laneKey(got.L);
  if (!key) return;
  e.preventDefault(); openColors(e, key);
});
// A lane's activity in view, a bar along its card's foot against its group's
// busiest.
function drawMeters(top, first) {
  ctx.fillStyle = colors["ink-3"]; ctx.globalAlpha = .55;
  for (let li = first; li < lanes.length; li++) {
    const L = lanes[li], y = L.y - top + AXIS; if (y > H) break;
    if (L.meter > 0 && y + L.h >= AXIS) ctx.fillRect(10, y + L.h - 3, Math.max(2, (GUTTER - 28) * L.meter), 2);
  }
  ctx.globalAlpha = 1;
}
const meterLine = (L, what) => L && L.busy != null ? `<div class="k">${counted(L.busy, what)} in view${L.meter < 1 ? `, against ${Math.round(L.busy / L.meter).toLocaleString()} for the busiest` : ", the busiest of its group"}</div>` : "";
// The lanes not soloed, laid out while more are picked: dimmed.
function drawDimmed(top) {
  ctx.fillStyle = colors.surface; ctx.globalAlpha = .62;
  for (const L of lanes) if (L.dim) { const y = L.y - top + AXIS; if (y + L.h >= AXIS && y <= H) ctx.fillRect(0, y, W, L.h); }
  ctx.globalAlpha = 1;
}
const groupNames = g => g === "repos" ? ["repository", "repositories"] : g === "sessions" ? ["session", "sessions"] : (t => [t.one, t.many])(RT.find(t => t.key === g));
function soloHtml(h) {
  const [one, many] = groupNames(h.g), add = `${MAC ? "⌘" : "Ctrl"}-click`;
  if (h.key == null) return `<b>Show all the ${esc(many)} again</b><div class="k">Only the ones soloed show now.</div>`;
  const set = solo[h.g], mine = soloed(h.g) && set.has(h.key), alt = MAC ? "⌥" : "Alt";
  const safeLine = soloSafe.has(h.key) ? `<div class="k">Solo safe: no solo hides it. ${alt}-click to undo.</div>` : `<div class="k">${alt}-click: solo safe, no solo in its group hides it.</div>`;
  return soloLines(h, set, mine) + safeLine;
}
function soloLines(h, set, mine) {
  const [one, many] = groupNames(h.g), add = `${MAC ? "⌘" : "Ctrl"}-click`;
  if (mine && set.size === 1) return `<b>Show all the ${esc(many)} again</b><div class="k">${add} another to add it.</div>`;
  if (mine) return `<b>Solo</b> <span class="k">· only this ${esc(one)}</span><div class="k">${add} to take it out.</div>`;
  return `<b>Solo</b> <span class="k">· only this ${esc(one)} among the ${esc(many)}</span><div class="k">${add} to add one, ⇧-click for the ones from the last clicked; hold the key to see the others.</div>`;
}
function soloClick(h, e) {
  if (e.altKey && h.key != null) { if (!soloSafe.delete(h.key)) soloSafe.add(h.key); keepSafe(); state.hover = null; hideTip(); refilter(); return; }
  const g = h.g, set = solo[g] ??= new Set();
  if (h.key == null) set.clear();
  else if (e.shiftKey && soloAnchor[g] != null) {
    // The lanes from the last one clicked to this one, in their order here.
    const keys = lanes.filter(L => laneGroup(L) === g).map(laneKey), i = keys.indexOf(soloAnchor[g]), j = keys.indexOf(h.key);
    (i >= 0 && j >= 0 ? keys.slice(Math.min(i, j), Math.max(i, j) + 1) : [h.key]).forEach(k => set.add(k));
  } else if (multiKey(e) || e.shiftKey) { if (!set.delete(h.key)) set.add(h.key); soloAnchor[g] = h.key; }
  else { const only = set.size === 1 && set.has(h.key); set.clear(); if (!only) set.add(h.key); soloAnchor[g] = h.key; }
  if (!set.size) delete soloAnchor[g];
  // A key still held keeps the others in view, to pick more.
  soloPick = (multiKey(e) || e.shiftKey) && Object.keys(solo).some(soloed);
  state.hover = null; hideTip(); refilter();
}
function setSoloPick(on) {
  if (on === soloPick || (on && !Object.keys(solo).some(soloed))) return;
  soloPick = on; relayout();
}
addEventListener("keydown", e => { if (!e.target.closest?.("input, textarea, select") && (e.key === "Shift" || e.key === (MAC ? "Meta" : "Control"))) setSoloPick(true); });
addEventListener("keyup", e => { if (!multiKey(e) && !e.shiftKey) setSoloPick(false); });
addEventListener("blur", () => setSoloPick(false));
const reportBtnBox = (L, y) => [GUTTER - 3 * HIDE - 14, y + 3];
function drawReportButton(top) {
  const L = lanes[state.gut]; if (!REPORTS || !L || L.type !== "session" || !reportCommand(L.s)) return;
  const [x, y] = reportBtnBox(L, L.y - top + AXIS), on = state.hover && state.hover.kind === "report";
  ctx.fillStyle = colors.surface; ctx.fillRect(x - 6, y - 1, 6, HIDE + 2);
  ctx.fillStyle = on ? colors.hover : colors.surface; ctx.strokeStyle = colors.border;
  ctx.beginPath(); ctx.roundRect(x + .5, y + .5, HIDE, HIDE, 4); ctx.fill(); ctx.stroke();
  // Two sheets, one over the other: copy.
  ctx.strokeStyle = on ? colors.ink : colors["ink-2"]; ctx.lineWidth = 1.2;
  ctx.beginPath(); ctx.roundRect(x + 4.5, y + 6.5, 6.5, 6.5, 1); ctx.stroke();
  ctx.beginPath(); ctx.moveTo(x + 6.5, y + 4.5); ctx.lineTo(x + 12, y + 4.5); ctx.quadraticCurveTo(x + 13, y + 4.5, x + 13, y + 5.5); ctx.lineTo(x + 13, y + 11); ctx.stroke();
  ctx.lineWidth = 1;
}
function drawHideButton(top) {
  const L = lanes[state.gut]; if (!L) return;
  const [x, y] = hideBox(L, L.y - top + AXIS), on = state.hover && state.hover.kind === "hide";
  ctx.fillStyle = on ? colors.hover : colors.surface; ctx.strokeStyle = colors.border;
  ctx.beginPath(); ctx.roundRect(x + .5, y + .5, HIDE, HIDE, 4); ctx.fill(); ctx.stroke();
  ctx.strokeStyle = on ? colors.ink : colors["ink-2"]; ctx.lineWidth = 1.3; ctx.beginPath();
  ctx.moveTo(x + 5.5, y + 5.5); ctx.lineTo(x + HIDE - 4.5, y + HIDE - 4.5);
  ctx.moveTo(x + HIDE - 4.5, y + 5.5); ctx.lineTo(x + 5.5, y + HIDE - 4.5); ctx.stroke(); ctx.lineWidth = 1;
}
function label(text, y, h, color = colors.ink, sub, room = GUTTER - 18) {
  ctx.fillStyle = color; ctx.font = "12px system-ui, -apple-system, sans-serif"; ctx.textBaseline = "middle";
  if (sub) {
    ctx.fillText(ellipsize(text, room), 10, y + 10);
    ctx.fillStyle = colors["ink-2"]; ctx.font = "11px system-ui, -apple-system, sans-serif";
    ctx.fillText(ellipsize(sub, room), 10, y + 24);
  } else ctx.fillText(ellipsize(text, room), 10, y + Math.min(h, CROW) / 2);
}
function drawGroup(L, y) {
  ctx.fillStyle = colors["surface-2"]; ctx.fillRect(0, y, W, L.h);
  ctx.fillStyle = colors["ink-2"]; ctx.font = "600 10.5px system-ui, -apple-system, sans-serif"; ctx.textBaseline = "middle";
  ctx.fillText(L.label.toUpperCase(), 10, y + L.h / 2 + 1);
  for (const d of [-1, 1]) {
    const [x, by] = stepBox(L, y, d), can = d > 0 ? L.more : L.less, h = state.hover;
    const on = can && h && h.kind === "step" && h.key === L.key && h.d === d;
    ctx.globalAlpha = can ? 1 : .4;
    ctx.fillStyle = on ? colors.hover : colors.surface; ctx.strokeStyle = colors.border;
    ctx.beginPath(); ctx.roundRect(x + .5, by + .5, STEP, STEP, 4); ctx.fill(); ctx.stroke();
    ctx.strokeStyle = on ? colors.ink : colors["ink-2"]; ctx.lineWidth = 1.4; ctx.beginPath();
    const c = STEP / 2 + .5;
    ctx.moveTo(x + 4.5, by + c); ctx.lineTo(x + STEP - 3.5, by + c);
    if (d > 0) { ctx.moveTo(x + c, by + 4.5); ctx.lineTo(x + c, by + STEP - 3.5); }
    ctx.stroke(); ctx.lineWidth = 1; ctx.globalAlpha = 1;
  }
}
// A group's card holds a − and a +, which collapse and expand it a step:
// at the card's edge, left of the × that hides it, or past its name where
// the name leaves no room, the × after them.
const STEP = 16;
function stepBox(L, y, d) {
  ctx.font = "600 10.5px system-ui, -apple-system, sans-serif";
  const minus = Math.max(Math.ceil(10 + ctx.measureText(L.label.toUpperCase()).width + 8), GUTTER - HIDE - 16 - 2 * STEP - (L.solo ? HIDE + 4 : 0));
  return [d < 0 ? minus : minus + STEP + 4, y + (L.h - STEP) / 2];
}
// What a group's step does: its header only, one lane for all, a lane each;
// for sessions, then their subagents' rows.
function stepGroup(key, d) {
  const G = lanes.find(L => L.type === "group" && L.key === key); if (!G || !(d > 0 ? G.more : G.less)) return;
  const shown = lanes.filter(L => L.type === "session" && L.agents.length);
  if (d > 0) {
    if (state.shut.has(key)) { state.shut.delete(key); state.open[key] = false; }
    else if (!state.open[key]) state.open[key] = true;
    else shown.forEach(L => state.subs.add(S[L.s].id));
  } else if (key === "sessions" && G.open) shown.forEach(L => state.subs.delete(S[L.s].id));
  else if (state.open[key]) state.open[key] = false;
  else state.shut.add(key);
  relayout();
}
// A group's header shows or hides all it holds, keeping how it held them.
const toggleGroup = key => { if (!state.shut.delete(key)) state.shut.add(key); relayout(); };
const openGroup = key => { state.shut.delete(key); state.open[key] = true; };
const stepOk = h => { const G = lanes.find(L => L.type === "group" && L.key === h.key); return Boolean(G && (h.d > 0 ? G.more : G.less)); };
function stepHtml(h) {
  const G = lanes.find(L => L.type === "group" && L.key === h.key), t = RT.find(t => t.key === h.key);
  const many = h.key === "repos" ? ["repositories", "repository"] : t ? [t.many, t.one] : ["sessions", "session"];
  if (!G || !(h.d > 0 ? G.more : G.less)) return `<span class="k">${h.d > 0 ? "Fully expanded" : "Fully collapsed"}</span>`;
  const shut = state.shut.has(h.key), each = !shut && state.open[h.key];
  const what = h.d > 0 ? shut ? `one lane for all the ${many[0]}` : !each ? `a lane for each ${many[1]}` : "each session's subagents in rows of their own"
    : G.open ? "the sessions without their subagents' rows" : each ? `one lane for all the ${many[0]}` : `no lane for the ${many[0]}, only this header`;
  return `<b>${h.d > 0 ? "Expand" : "Collapse"}</b> <span class="k">· ${esc(what)}</span>`;
}
function hline(y) { ctx.strokeStyle = colors.grid; ctx.beginPath(); ctx.moveTo(0, Math.round(y) + .5); ctx.lineTo(W, Math.round(y) + .5); ctx.stroke(); }
const repoPrs = L => L.repos ? L.repos.flatMap(r => prsBy[r] || []) : prsBy[L.r] || [];
const repoCommits = L => L.repos ? L.repos.flatMap(r => commitsBy[r] || []).sort((x, y) => D.commits[x][0] - D.commits[y][0]) : commitsBy[L.r] || [];
const repoRels = L => L.repos ? L.repos.flatMap(r => relBy[r] || []) : relBy[L.r] || [];
function drawSteps(steps, top, bottom, color, alpha, what) {
  const k0 = Math.max(0, lowerBound(steps, view.a, r => r[0]) - 1);
  let max = stepAt(steps, view.a);
  for (let k = k0; k < steps.length && steps[k][0] <= view.b; k++) max = Math.max(max, steps[k][1]);
  const scale = (bottom - top - 4) / Math.max(1, max);
  ctx.beginPath(); ctx.moveTo(GUTTER, bottom);
  let n = stepAt(steps, view.a); ctx.lineTo(GUTTER, bottom - n * scale);
  for (let k = k0; k < steps.length && steps[k][0] <= view.b; k++) {
    const x = Math.max(GUTTER, xOf(steps[k][0]));
    ctx.lineTo(x, bottom - n * scale); n = steps[k][1]; ctx.lineTo(x, bottom - n * scale);
  }
  ctx.lineTo(W, bottom - n * scale); ctx.lineTo(W, bottom); ctx.closePath();
  ctx.fillStyle = color; ctx.globalAlpha = alpha; ctx.fill(); ctx.globalAlpha = 1;
  ctx.fillStyle = colors["ink-2"]; ctx.font = "10.5px system-ui, sans-serif"; ctx.textBaseline = "top";
  ctx.textAlign = "right"; ctx.fillText(max ? `max ${max}` : `no ${what}`, W - 8, top + 1); ctx.textAlign = "left";
}
function drawRunning(L, y) {
  const t = RT[L.rt];
  label("Running at once", y, L.h, colors["ink-2"]);
  hline(y + L.h);
  if (markOn("run:" + t.key)) drawSteps(t.running, y + 2, y + L.h - 3, colors[t.color], .45, t.many + " running");
}
function drawRepo(L, y) {
  if (L.repos) { label("All repositories", y, CROW, colors["ink-2"]); if (L.prRow) label("Pull requests", y + CROW - 2, L.h - CROW, colors["ink-3"]); }
  else if (L.pack.hidden) label(repoNames[L.r], y, L.h, search()?.repo[L.r] ? colors.accent : colors.ink, `${counted(L.pack.hidden, "more pull request")}: zoom in`);
  else label(repoNames[L.r], y, L.h, search()?.repo[L.r] ? colors.accent : colors.ink);
  hline(y + L.h);
  const a = view.a, b = view.b, qm = search(), rl = relLinks();
  if (L.repos && L.prRow) {
    drawSteps(prSteps, y + CROW, y + L.h - 3, colors["ink-3"], .55, "pull requests open");
    // Merges, and the selected prompt's pull requests.
    ctx.fillStyle = colors["ink-2"];
    let lastM = -9;
    for (const p of markedPrs) if (p.m != null && p.m >= a && p.m <= b) { const x = Math.round(xOf(p.m)); if (x !== lastM) { ctx.fillRect(x - .5, y + L.h - 6, 1.5, 4); lastM = x; } }
    if (state.sel >= 0) for (const i of pPrs[state.sel]) {
      const p = D.prs[i], x1 = Math.max(GUTTER, xOf(p.a)), x2 = Math.max(x1 + 3, xOf(p.m ?? p.c ?? nowRel));
      ctx.fillStyle = colors.accent; ctx.fillRect(x1, y + L.h - 7, x2 - x1, 4);
    }
    if (rl) for (const i of rl.prs) {
      if (!L.repos.includes(prRepo[i])) continue;
      const p = D.prs[i], x1 = Math.max(GUTTER, xOf(p.a)), x2 = Math.max(x1 + 3, xOf(p.m));
      ctx.fillStyle = colors.accent; ctx.fillRect(x1, y + L.h - 7, x2 - x1, 4);
    }
  }
  // Pull requests, one per row: opened to merged (filled, a mark where it
  // merged), still open (dashed) or closed unmerged (outline).
  const pk = L.pack || { items: [] }, h = PRH - 2;
  ctx.textBaseline = "middle";
  for (const i of pk.items) {
    const p = D.prs[i], end = p.m ?? p.c ?? nowRel, r = pk.row.get(i);
    const x1 = Math.max(GUTTER, xOf(p.a)), x2 = Math.min(W + 4, Math.max(x1 + 3, xOf(end))), yy = y + CROW + r * PRH;
    ctx.beginPath(); ctx.roundRect(x1, yy, x2 - x1, h, Math.min(2, h / 2));
    if (p.m != null) {
      ctx.fillStyle = colors.pr; ctx.fill();
      if (p.m <= b) { ctx.fillStyle = colors["ink-2"]; ctx.fillRect(x2 - 2, yy, 2, h); }
    } else { ctx.strokeStyle = colors["ink-3"]; ctx.setLineDash(p.st === "OPEN" ? [3, 2] : []); ctx.stroke(); ctx.setLineDash([]); }
    if (h >= 9 && x2 - x1 > 40) {
      ctx.font = `${Math.min(11, h - 1)}px system-ui, -apple-system, sans-serif`; ctx.fillStyle = colors.ink;
      const name = (L.repos ? p.r.split("/")[1] : "") + prNum(p) + " " + p.x;
      ctx.fillText(ellipsize(name, x2 - x1 - 10), x1 + 4, yy + h / 2 + .5);
    }
    if ((state.sel >= 0 && p.k === state.sel) || (qm && qm.pr[i]) || (rl && rl.prs.has(i))) { ctx.strokeStyle = colors.accent; ctx.lineWidth = 2; ctx.strokeRect(x1 - 2, yy - 2, x2 - x1 + 4, h + 4); ctx.lineWidth = 1; }
    if (picked("pr", i)) { ctx.strokeStyle = colors.ink; ctx.lineWidth = 2; ctx.strokeRect(x1 - 3.5, yy - 3.5, x2 - x1 + 7, h + 7); ctx.lineWidth = 1; }
    if (state.hover && state.hover.kind === "pr" && state.hover.i === i) { ctx.strokeStyle = colors.ink; ctx.lineWidth = 1.5; ctx.strokeRect(x1 - 1.5, yy - 1.5, x2 - x1 + 3, h + 3); ctx.lineWidth = 1; }
  }
  // Commits.
  let last = -9;
  for (const i of repoCommits(L)) {
    const c = D.commits[i];
    if (c[0] < a || c[0] > b) continue;
    const x = Math.round(xOf(c[0]));
    const selected = (state.sel >= 0 && c[5] === state.sel) || (qm && qm.commit[i]) || (rl && rl.commits.has(i)), mine = picked("commit", i);
    if (!mine && !markOn("commit")) continue;
    if (x === last && !selected && !mine) continue; last = x;
    ctx.fillStyle = selected ? colors.accent : c[4] >= 0 ? colors.ink : colors["ink-3"];
    ctx.fillRect(x - (selected ? 1 : 0.5), y + 4, selected ? 3 : 1.5, CROW - 8);
    if (mine) { ctx.strokeStyle = colors.ink; ctx.lineWidth = 1.5; ctx.strokeRect(x - 3.5, y + 1.5, 8, CROW - 3); ctx.lineWidth = 1; }
  }
  // Releases.
  for (const i of repoRels(L)) {
    const r = D.releases[i];
    if (r.t < a || r.t > b || (!markOn("release") && !picked("release", i))) continue;
    const x = xOf(r.t), yy = y + CROW / 2;
    ctx.fillStyle = (qm && qm.rel[i]) || (rl && rl.rels.has(i)) ? colors.accent : colors.ink; ctx.beginPath(); ctx.moveTo(x, yy - 5); ctx.lineTo(x + 5, yy); ctx.lineTo(x, yy + 5); ctx.lineTo(x - 5, yy); ctx.closePath(); ctx.fill();
    ctx.strokeStyle = colors.surface; ctx.lineWidth = 1.5; ctx.stroke(); ctx.lineWidth = 1;
    if (picked("release", i)) { ctx.strokeStyle = colors.ink; ctx.lineWidth = 1.5; ctx.beginPath(); ctx.moveTo(x, yy - 8); ctx.lineTo(x + 8, yy); ctx.lineTo(x, yy + 8); ctx.lineTo(x - 8, yy); ctx.closePath(); ctx.stroke(); ctx.lineWidth = 1; }
  }
}
// A repository's releases in time order; what a release holds, the commits
// written and the pull requests merged since the one before it; and the
// release a commit or a merge went out in, the repository's next.
const relSorted = r => (relBy[r] || []).slice().sort((x, y) => D.releases[x].t - D.releases[y].t);
function releaseParts(i) {
  const r = D.releases[i], ri = repoOf(r.r), list = relSorted(ri), j = list.indexOf(i), prev = j > 0 ? list[j - 1] : -1;
  const from = prev >= 0 ? D.releases[prev].t : -Infinity;
  return { prev, from, commits: (commitsBy[ri] || []).filter(k => D.commits[k][0] > from && D.commits[k][0] <= r.t),
    prs: (prsBy[ri] || []).filter(k => D.prs[k].m != null && D.prs[k].m > from && D.prs[k].m <= r.t) };
}
const releaseAt = (ri, t) => relSorted(ri).find(k => D.releases[k].t >= t) ?? -1;
const releaseOf = q => q.k === "commit" ? releaseAt(D.commits[q.i][1], D.commits[q.i][0]) : q.k === "pr" && D.prs[q.i].m != null ? releaseAt(prRepo[q.i], D.prs[q.i].m) : -1;
// What the release open in the panel holds, or the release of the commit or
// pull request open: lit on the timeline.
let relCache = { q: undefined, v: null };
function relLinks() {
  const q = state.pick; if (relCache.q === q) return relCache.v;
  let v = null;
  if (q && q.k === "release") { const p = releaseParts(q.i); v = { commits: new Set(p.commits), prs: new Set(p.prs), rels: new Set() }; }
  else if (q && (q.k === "commit" || q.k === "pr")) { const k = releaseOf(q); if (k >= 0) v = { commits: new Set(), prs: new Set(), rels: new Set([k]) }; }
  relCache = { q, v }; return v;
}
// The calls open in the panel or pointed at.
const litCalls = () => [state.pick && state.pick.k === "call" ? state.pick.i : -1, state.hover && state.hover.kind === "call" ? state.hover.i : -1].filter(i => i >= 0);
function drawItem(L, y) {
  const t = RT[L.rt], im = t.items[L.i], qm = search(), on = picked("item", L.i, L.rt) || litCalls().some(i => t.callItem[i] === L.i);
  if (on) { ctx.fillStyle = colors.band; ctx.fillRect(0, y + 1, W, L.h - 2); }
  label(im.n, y, L.h, qm && qm.item[L.rt][L.i] ? colors.accent : on ? colors.ink : colors["ink-2"]);
  const end = im.d ?? im.l;
  const x1 = Math.max(GUTTER, xOf(im.c)), x2 = Math.min(W, xOf(end));
  const lifeOn = markOn("life:" + t.key);
  if (lifeOn) { ctx.strokeStyle = colors.axis; ctx.beginPath(); ctx.moveTo(x1, y + L.h / 2 + .5); ctx.lineTo(x2, y + L.h / 2 + .5); ctx.stroke(); }
  ctx.fillStyle = colors[t.color]; ctx.globalAlpha = .55;
  if (markOn("run:" + t.key)) for (const r of im.r) {
    if (r[0] > view.b || r[1] < view.a) continue;
    const a = Math.max(GUTTER, xOf(r[0])), b = Math.max(a + 2, xOf(r[1]));
    ctx.beginPath(); ctx.roundRect(a, y + 4, b - a, L.h - 8, 2); ctx.fill();
  }
  ctx.globalAlpha = 1;
  if (lifeOn && im.d != null && im.d >= view.a && im.d <= view.b) { ctx.fillStyle = colors["ink-2"]; ctx.fillRect(xOf(im.d) - 1, y + 3, 2, L.h - 6); }
  // Its calls, a tick each: failed ones red, the selected turn's and the ones
  // found blue.
  const cs = t.itemCalls[L.i];
  let lastX = -9;
  for (let j = lowerBound(cs, view.a, k => cS[k]); j < cs.length && cS[cs[j]] <= view.b; j++) {
    const i = cs[j]; if (((cF[i] & 1) && !state.side) || !markOn(kindMark[cK[i]])) continue;
    const x = Math.round(xOf(cS[i])), hot = (state.sel >= 0 && cP[i] === state.sel) || (qm && qm.call[i]), bad = (cF[i] & 2) && markOn("error");
    if (x === lastX && !hot && !bad) continue; lastX = x;
    ctx.fillStyle = hot ? colors.accent : bad ? colors.critical : colors.ink; ctx.globalAlpha = hot || bad ? 1 : .55;
    ctx.fillRect(x - .5, y + 2, 1.5, L.h - 4);
  }
  ctx.globalAlpha = 1;
}
// Where all the resources share a lane, the one a lit call used, named at
// the call.
function drawUsedItem(L, y) {
  const t = RT[L.rt];
  for (const i of new Set(litCalls())) {
    const m = t.callItem[i]; if (m < 0 || cS[i] < view.a || cS[i] > view.b) continue;
    const x = Math.round(xOf(cS[i])); if (x < GUTTER) continue;
    ctx.fillStyle = colors.ink; ctx.fillRect(x - .5, y + 2, 1.5, L.h - 4);
    ctx.font = "11px system-ui, -apple-system, sans-serif"; ctx.textBaseline = "top";
    const w = ctx.measureText(t.items[m].n).width, tx = x + 5 + w > W - 4 ? x - 5 - w : x + 5;
    ctx.fillStyle = colors.surface; ctx.fillRect(tx - 2, y + 3, w + 4, 14);
    ctx.fillStyle = colors.ink; ctx.fillText(t.items[m].n, tx, y + 5);
  }
}
// A fork sits under its parent, indented one step per generation; its
// subagents' rows one step more.
const indOf = s => S[s].d ? Math.min(S[s].d - 1, 3) * (GUTTER > 150 ? 10 : 4) : 0;
const kindNames = (top, rh = RH) => {
  if (rh < 10) return;
  ctx.font = "10px system-ui, -apple-system, sans-serif"; ctx.fillStyle = colors["ink-3"]; ctx.textAlign = "right";
  VK.forEach((k, r) => ctx.fillText(KINDS[k].n, GUTTER - 8, top + r * rh + rh / 2));
  ctx.textAlign = "left";
};
// A session with subagents in view: the button on its card that opens their
// rows, under its name where the lane has room, else beside its project.
function subsBox(L, y) {
  ctx.font = "10.5px system-ui, -apple-system, sans-serif";
  const text = `${L.open ? "▾" : "▸"} ${counted(L.agents.length, "subagent")}`, w = Math.ceil(ctx.measureText(text).width) + 12, below = L.h >= 46;
  return { text, w, h: 14, x: below ? 10 + indOf(L.s) : GUTTER - 8 - w, y: below ? y + 31 : y + 17, below };
}
function drawSubsButton(L, y) {
  const b = subsBox(L, y), h = state.hover, on = h && h.kind === "subs" && h.s === L.s;
  ctx.fillStyle = on ? colors.hover : L.open ? colors["surface-2"] : colors.surface; ctx.strokeStyle = colors.border;
  ctx.beginPath(); ctx.roundRect(b.x + .5, b.y + .5, b.w, b.h, 7); ctx.fill(); ctx.stroke();
  ctx.fillStyle = on || L.open ? colors.ink : colors["ink-2"]; ctx.textBaseline = "middle";
  ctx.fillText(b.text, b.x + 6, b.y + b.h / 2 + 1);
  return b;
}
function drawCalls(top) {
  // Session backgrounds first, and their subagents'.
  const named = RH >= 10 && GUTTER > 150;
  for (let li = 0; li < lanes.length; li++) {
    const L = lanes[li]; if (L.type !== "session" && L.type !== "agent" && L.type !== "sessionAll") continue;
    const y = L.y - top + AXIS; if (y + L.h < AXIS || y > H) continue;
    if (L.type === "sessionAll") {
      label("All sessions", y, L.h, colors.ink, counted(L.ss.length, "session"), named ? GUTTER - 70 : GUTTER - 18);
      if (named) kindNames(y + PROW + 3);
      ctx.fillStyle = colors["surface-2"];
      for (const i of L.ss) { const a = Math.max(GUTTER, xOf(S[i].a)), b = Math.min(W, xOf(S[i].b)); if (b > a && CALLH) ctx.fillRect(a, y + PROW + 2, b - a, CALLH + 2); }
      hline(y + L.h);
      if (state.sel >= 0 && L.ss.includes(P[state.sel].s)) {
        const p = P[state.sel], x1 = Math.max(GUTTER, xOf(p.t)), x2 = Math.max(x1 + 2, xOf(pEnd[state.sel]));
        ctx.fillStyle = colors.band; ctx.fillRect(x1, y + 1, x2 - x1, L.h - 2);
      }
      continue;
    }
    if (L.type === "agent") {
      const g = L.a, cs = agentCalls[g], ind = indOf(L.s) + (GUTTER > 150 ? 12 : 6), room = (named ? GUTTER - 70 : GUTTER - 18) - ind;
      const known = AG[g][1] >= 0;
      ctx.save(); ctx.translate(ind, 0);
      label("↳ " + agentName(g), y, L.h, colors.ink,
        L.h >= 34 ? `${known ? "Subagent · " : ""}${counted(cs.length, "call")} · ${fmtDur(agentEnd[g] - cS[cs[0]])}` : null, room);
      ctx.restore();
      if (named) kindNames(y + callTop(L));
      const a = Math.max(GUTTER, xOf(cS[cs[0]])), b = Math.min(W, xOf(agentEnd[g]));
      ctx.fillStyle = colors["surface-2"]; if (CALLH) ctx.fillRect(a, y + callTop(L) - 1, Math.max(1, b - a), CALLH + 2);
      hline(y + L.h);
      // The selected turn, where it holds the subagent's calls.
      if (state.sel >= 0 && P[state.sel].s === L.s && cs.some(i => cP[i] === state.sel)) {
        const p = P[state.sel], x1 = Math.max(GUTTER, xOf(p.t)), x2 = Math.max(x1 + 2, xOf(Math.max(pEnd[state.sel], agentEnd[g])));
        ctx.fillStyle = colors.band; ctx.fillRect(x1, y + 1, x2 - x1, L.h - 2);
      }
      // The subagent's turn open in the panel.
      if (state.pick && state.pick.k === "aprompt" && AP[state.pick.i].g === g) {
        const j = state.pick.i, x1 = Math.max(GUTTER, xOf(AP[j].t)), x2 = Math.max(x1 + 2, xOf(apEnd[j]));
        ctx.fillStyle = colors.band; ctx.fillRect(x1, y + 1, x2 - x1, L.h - 2);
      }
      continue;
    }
    const s = S[L.s];
    const ind = indOf(L.s), subs = L.agents.length ? subsBox(L, y) : null;
    const room = (named ? GUTTER - 70 : GUTTER - 18) - ind - (subs && !subs.below ? subs.w + 6 : 0);
    ctx.save(); ctx.translate(ind, 0);
    label((s.d ? "↳ " : "") + sessionName(L.s), y, L.h, search()?.session[L.s] ? colors.accent : colors.ink, `${D.projects[s.p]} · ${s.id}`, room);
    ctx.restore();
    if (subs) drawSubsButton(L, y);
    const rh = rhOf(L), callh = rh * VK.length;
    if (GUTTER > 150) kindNames(y + PROW + 3, rh);
    const a = Math.max(GUTTER, xOf(s.a)), b = Math.min(W, xOf(s.b));
    ctx.fillStyle = colors["surface-2"]; if (callh) ctx.fillRect(a, y + PROW + 2, Math.max(1, b - a), callh + 2);
    if (CTXH) drawContext(L.s, y + PROW + 3 + callh + 2, CTXH - 3);
    hline(y + L.h);
    // Where it forked from its parent.
    if (s.f != null && s.ft >= view.a && s.ft <= view.b && markOn("branch")) {
      const x = Math.round(xOf(s.ft)) + .5, r = Math.min(4, PROW * .32);
      ctx.strokeStyle = colors["ink-2"]; ctx.lineWidth = 1;
      ctx.setLineDash([2, 2]); ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x, y + PROW / 2 - r); ctx.stroke(); ctx.setLineDash([]);
      ctx.beginPath(); ctx.arc(x, y + PROW / 2, r, 0, 2 * Math.PI); ctx.stroke();
    }
    // The session open in the panel, and the selected prompt's turn.
    if (picked("session", L.s)) { ctx.fillStyle = colors.band; ctx.fillRect(a, y + 1, Math.max(1, b - a), L.h - 2); }
    if (state.sel >= 0 && P[state.sel].s === L.s) {
      const p = P[state.sel], x1 = Math.max(GUTTER, xOf(p.t)), x2 = Math.max(x1 + 2, xOf(pEnd[state.sel]));
      ctx.fillStyle = colors.band; ctx.fillRect(x1, y + 1, x2 - x1, L.h - 2);
    }
  }
  const lo = lowerBound(cS, view.a - maxDur, v => v);
  const paths = [[], []].map(() => colors.kinds.map(() => new Path2D()));
  const errs = new Path2D(), failsPicked = new Path2D(), found = new Path2D(), qm = search();
  const lastX = new Map();
  for (let i = lo; i < N && cS[i] <= view.b; i++) {
    // A subagent's call in its own row where it has one, at full strength.
    const gl = cA[i] >= 0 ? agentLane[cA[i]] : -1, ln = gl >= 0 ? gl : sessionLane[cSe[i]]; if (ln < 0) continue;
    const e = cS[i] + cD[i]; if (e < view.a) continue;
    if ((cF[i] & 1) && !state.side) continue;
    const side = gl >= 0 ? 0 : cF[i] & 1;
    if (!markOn(kindMark[cK[i]]) || (side && !markOn("subagent"))) continue;
    const L = lanes[ln], y = L.y - top + AXIS; if (y + L.h < AXIS || y > H) continue;
    const k = cK[i], x1 = Math.max(GUTTER, xOf(cS[i])), w = Math.max(1, xOf(e) - x1), RH = rhOf(L);
    const ry = y + callTop(L) + kRow[k] * RH;
    const key = (ln * KINDS.length + k) * 2 + side, px = Math.floor(x1);
    if (RH < 1) continue;
    if ((cF[i] & 2) && markOn("error")) {
      errs.rect(px, ry + RH - 1.5, Math.max(2, w), 2);
      if (state.fsel && failMatch(i)) failsPicked.rect(px - 2.5, ry - 2.5, Math.max(2, w) + 5, RH + 4);
    }
    if (qm && qm.call[i]) found.rect(px - 2.5, ry - 2.5, Math.max(2, w) + 5, RH + 4);
    if (w < 1.5 && lastX.get(key) === px) continue;
    lastX.set(key, px);
    paths[side][k].rect(x1, ry, w, RH - 1);
  }
  for (let side = 0; side < 2; side++) {
    ctx.globalAlpha = side ? .42 : 1;
    paths[side].forEach((p, k) => { ctx.fillStyle = colors.kinds[k]; ctx.fill(p); });
  }
  ctx.globalAlpha = 1;
  ctx.fillStyle = colors.critical; ctx.fill(errs);
  if (state.fsel) { ctx.strokeStyle = colors.critical; ctx.lineWidth = 1.5; ctx.stroke(failsPicked); ctx.lineWidth = 1; }
  if (qm) { ctx.strokeStyle = colors.accent; ctx.lineWidth = 1.5; ctx.stroke(found); ctx.lineWidth = 1; }
}
// Where a call is drawn, [x, y, w, h] each: in its session's or its
// subagent's lane, and a tick in the lane of each resource it was tied to.
function callPlaces(i, top) {
  const out = [], gl = cA[i] >= 0 ? agentLane[cA[i]] : -1, L = lanes[gl >= 0 ? gl : sessionLane[cSe[i]]];
  if (cS[i] > view.b || cS[i] + cD[i] < view.a) return out;
  const x1 = Math.max(GUTTER, xOf(cS[i])), w = Math.max(2, xOf(cS[i] + cD[i]) - x1);
  if (L && kRow[cK[i]] >= 0 && (gl >= 0 || !(cF[i] & 1) || state.side)) out.push([x1, L.y - top + AXIS + callTop(L) + kRow[cK[i]] * rhOf(L), w, rhOf(L) - 1]);
  if (!(cF[i] & 1) || state.side) for (const t of RT) {
    const m = t.callItem[i]; if (m < 0) continue;
    const IL = lanes.find(L => L.type === "item" && RT[L.rt] === t && L.i === m);
    if (IL && cS[i] >= view.a) out.push([Math.round(xOf(cS[i])) - .5, IL.y - top + AXIS + 2, 1.5, IL.h - 4]);
  }
  return out;
}
// The call open in the panel, in every lane that shows it; the message
// selected.
function drawPicked(top) {
  ctx.lineWidth = 2;
  if (state.pick && state.pick.k === "call") {
    ctx.strokeStyle = colors.ink;
    for (const [x, y, w, h] of callPlaces(state.pick.i, top)) ctx.strokeRect(x - 3.5, y - 3.5, w + 7, h + 7);
  }
  const m = state.msgSel;
  if (m && (m.kind === "msg" ? !state.pick && state.sel === m.k : picked("aprompt", m.k))) {
    const p = m.kind === "msg" ? P[m.k] : AP[m.k], L = lanes[m.kind === "msg" ? sessionLane[p.s] : agentLane[p.g]];
    if (L) { const x = Math.round(xOf(p.t + m.off)), th = m.ans ? 7 : 4; ctx.strokeStyle = colors.accent; ctx.strokeRect(x - 4, L.y - top + AXIS + PROW - th - 2.5, 8, th + 6); }
  }
  ctx.lineWidth = 1;
}
function drawSessionOverlay(L, y, s = L.s) {
  const ps = sessPrompts[s], qm = search();
  // Where its context was compacted: a dashed line across the lane, a
  // chevron on the prompt row. Where the API failed: a red ring.
  ctx.strokeStyle = colors["ink-2"]; ctx.lineWidth = 1;
  if (markOn("compaction")) for (const j of sessCompactions[s]) {
    const t = COMPACTIONS[j][0]; if (t < view.a || t > view.b) continue;
    const x = Math.round(xOf(t)) + .5; if (x < GUTTER) continue;
    ctx.setLineDash([2, 2]); ctx.beginPath(); ctx.moveTo(x, y + PROW * .55); ctx.lineTo(x, y + L.h - 2); ctx.stroke(); ctx.setLineDash([]);
    ctx.beginPath(); ctx.moveTo(x - 3.5, y + PROW * .2); ctx.lineTo(x, y + PROW * .5); ctx.lineTo(x + 3.5, y + PROW * .2); ctx.stroke();
  }
  ctx.strokeStyle = colors.critical; ctx.lineWidth = 1.4;
  if (markOn("apiError")) for (const j of sessApiErrors[s]) {
    const t = API_ERRORS[j][0]; if (t < view.a || t > view.b) continue;
    const x = xOf(t); if (x < GUTTER) continue;
    ctx.beginPath(); ctx.arc(x, y + PROW / 2, 3, 0, 7); ctx.stroke();
  }
  ctx.lineWidth = 1;
  const k0 = lowerBound(ps, view.a, j => P[j].t);
  drawMessages(ps.length, q => P[ps[q]], k0, y);
  let lastX = -9;
  for (let q = k0; q < ps.length; q++) {
    const i = ps[q], p = P[i]; if (p.t > view.b) break;
    if ((p.k === 4 && !state.notes) || (!markOn("prompt") && i !== state.sel)) continue;
    const x = xOf(p.t), selected = i === state.sel;
    const match = qm && qm.prompt[i];
    if (Math.abs(x - lastX) < 1 && !selected && !match) continue; lastX = x;
    if (p.k <= 2) {
      ctx.strokeStyle = colors.ink; ctx.globalAlpha = selected ? .9 : .22; ctx.beginPath(); ctx.moveTo(Math.round(x) + .5, y + PROW); ctx.lineTo(Math.round(x) + .5, y + L.h - 2); ctx.stroke(); ctx.globalAlpha = 1;
      const hw = Math.min(7, PROW * 0.42);
      ctx.beginPath(); ctx.moveTo(x - hw, y + 1); ctx.lineTo(x + hw, y + 1); ctx.lineTo(x, y + PROW - 1); ctx.closePath();
      if (p.k === 0) { ctx.fillStyle = selected ? colors.accent : colors.ink; ctx.fill(); }
      else { ctx.strokeStyle = selected ? colors.accent : colors.ink; ctx.lineWidth = 1.2; ctx.stroke(); ctx.lineWidth = 1; }
    } else {
      ctx.strokeStyle = p.k === 3 ? colors.ink : colors["ink-3"]; ctx.beginPath(); ctx.arc(x, y + PROW / 2, 2.6, 0, 7); ctx.stroke();
    }
    if (match) { ctx.strokeStyle = colors.accent; ctx.lineWidth = 2; ctx.beginPath(); ctx.arc(x, y + PROW / 2, 7, 0, 7); ctx.stroke(); ctx.lineWidth = 1; }
  }
}
// The agent's messages, under the prompts: a short tick each, a taller one
// where it answered. The lane's n prompts in time order, at(q) the q-th,
// from k0 the first in view.
function drawMessages(n, at, k0, y) {
  for (const [key, h, color, mark] of [["am", 4, colors["ink-2"], "msg"], ["aa", 7, colors.ink, "answer"]]) {
    if (!markOn(mark)) continue;
    ctx.fillStyle = color; let lastM = -9;
    for (let q = Math.max(0, k0 - 1); q < n && at(q).t <= view.b; q++) {
      const p = at(q); if (!p[key]) continue;
      for (const off of p[key]) {
        const x = Math.round(xOf(p.t + off)); if (x === lastM || x < GUTTER || x > W) continue; lastM = x;
        ctx.fillRect(x - (h > 4 ? 1 : .75), y + PROW + 1 - h, h > 4 ? 2 : 1.5, h);
      }
    }
  }
}
// A subagent's prompts: a ▼ in the colour of the calls that start
// subagents, its messages under it.
function drawAgentOverlay(L, y) {
  if (!AP.length) return;
  const js = agentPromptsOf[L.a], k0 = lowerBound(js, view.a, j => AP[j].t);
  drawMessages(js.length, q => AP[js[q]], k0, y);
  const fill = apKind >= 0 ? colors.kinds[apKind] : colors["ink-2"], hw = Math.min(7, PROW * 0.42);
  let lastX = -9;
  for (let q = k0; q < js.length && AP[js[q]].t <= view.b; q++) {
    const x = xOf(AP[js[q]].t), on = picked("aprompt", js[q]);
    if ((Math.abs(x - lastX) < 1 || !markOn("aprompt")) && !on) continue; lastX = x;
    ctx.strokeStyle = colors.ink; ctx.globalAlpha = on ? .9 : .22; ctx.beginPath(); ctx.moveTo(Math.round(x) + .5, y + PROW); ctx.lineTo(Math.round(x) + .5, y + L.h - 2); ctx.stroke(); ctx.globalAlpha = 1;
    ctx.beginPath(); ctx.moveTo(x - hw, y + 1); ctx.lineTo(x + hw, y + 1); ctx.lineTo(x, y + PROW - 1); ctx.closePath();
    ctx.fillStyle = on ? colors.accent : fill; ctx.fill();
  }
}
function drawHover(top) {
  const h = state.hover; if (!h) return;
  ctx.strokeStyle = colors.ink; ctx.lineWidth = 1.5;
  // A message's tick.
  if (h.kind === "msg" || h.kind === "amsg") {
    const p = h.kind === "msg" ? P[h.k] : AP[h.k], L = lanes[h.kind === "msg" ? sessionLane[p.s] : agentLane[p.g]];
    if (L) { const x = Math.round(xOf(p.t + h.off)), th = h.ans ? 7 : 4; ctx.strokeRect(x - 3, L.y - top + AXIS + PROW - th - 1.5, 6, th + 4); }
  }
  // A call, in every lane that shows it.
  if (h.kind === "call") for (const [x, y, w, hh] of callPlaces(h.i, top)) ctx.strokeRect(x - 1.5, y - 1.5, w + 3, hh + 3);
  ctx.lineWidth = 1;
}

// ---- Overview -------------------------------------------------------------
const ov = $("ov"), octx = ov.getContext("2d");
let ovBins = null, ovA = 0, ovB = 1;
function buildOverview() {
  ovA = dataStart - 3600; ovB = nowRel + 3600;
  const n = Math.ceil((ovB - ovA) / 3600); ovBins = new Float32Array(n);
  for (let i = 0; i < N; i++) if (shownSession(cSe[i])) ovBins[((cS[i] - ovA) / 3600) | 0]++;
  drawOverview();
}
function drawOverview() {
  if (!ovBins) return;
  const w = ov.clientWidth, h = ov.clientHeight, r = window.devicePixelRatio || 1;
  ov.width = Math.round(w * r); ov.height = Math.round(h * r);
  octx.setTransform(r, 0, 0, r, 0, 0); octx.clearRect(0, 0, w, h);
  const x = t => (t - ovA) / (ovB - ovA) * w;
  // Day marks.
  octx.fillStyle = colors["surface-2"];
  for (let d = localMidnight(ovA); d < ovB; d += 86400) { const m = localMidnight(d + 7200), day = dateOf(m + 7200).getDay(); if (day === 0 || day === 6) octx.fillRect(x(m), 0, x(m + 86400) - x(m), h); d = m; }
  // Calls per pixel column.
  const cols = new Float32Array(Math.ceil(w));
  ovBins.forEach((v, i) => { const c = Math.floor(x(ovA + i * 3600)); if (c >= 0 && c < cols.length) cols[c] += v; });
  const max = Math.max(1, ...cols);
  octx.fillStyle = colors["ink-3"];
  cols.forEach((v, c) => { if (v) { const bh = Math.max(1, Math.sqrt(v / max) * (h - 8)); octx.fillRect(c, h - 3 - bh, 1, bh); } });
  // Months.
  octx.fillStyle = colors["ink-2"]; octx.font = "10px system-ui, sans-serif"; octx.textBaseline = "top";
  for (let d = localMidnight(ovA); d < ovB; d += 86400) { const dd = dateOf(d + 7200); if (dd.getDate() === 1 || d === localMidnight(ovA)) octx.fillText(dfDay.format(dd), x(d) + 3, 3); }
  // Window.
  const a = Math.max(0, x(view.a)), b = Math.min(w, Math.max(a + 2, x(view.b)));
  octx.fillStyle = colors.band; octx.fillRect(a, 0, b - a, h);
  octx.strokeStyle = colors.accent; octx.lineWidth = 1.5; octx.strokeRect(a + .75, .75, b - a - 1.5, h - 1.5);
}
let ovDown = null;
ov.addEventListener("pointerdown", e => { ov.setPointerCapture(e.pointerId); ovDown = e.offsetX; });
ov.addEventListener("pointerup", e => {
  if (ovDown == null) return;
  const w = ov.clientWidth, t = x => ovA + x / w * (ovB - ovA);
  if (Math.abs(e.offsetX - ovDown) < 4) { const c = t(e.offsetX), half = (view.b - view.a) / 2; setView(c - half, c + half); }
  else setView(t(Math.min(ovDown, e.offsetX)), t(Math.max(ovDown, e.offsetX)));
  ovDown = null;
});

// ---- Navigation -----------------------------------------------------------
function setView(a, b) {
  const minSpan = 60, maxSpan = (nowRel - dataStart) + 4 * 86400;
  let span = Math.min(maxSpan, Math.max(minSpan, b - a));
  const c = (a + b) / 2; view.a = c - span / 2; view.b = c + span / 2;
  document.querySelectorAll("#presets button").forEach(btn => btn.setAttribute("aria-pressed", "false"));
  relayout();
}
function zoomAt(t, f) { setView(t - (t - view.a) * f, t + (view.b - t) * f); }
tl.addEventListener("wheel", e => {
  // Over the cards, the keys that pick lanes to solo scroll through them.
  if (e.offsetX < GUTTER && (multiKey(e) || e.shiftKey)) { e.preventDefault(); wrap.scrollTop += e.deltaY || e.deltaX; return; }
  if (e.altKey) {
    e.preventDefault();
    // Over a session's card, its rows only.
    const got = e.offsetX < GUTTER ? laneAt(e.offsetY) : null;
    if (got && got.L.type === "session" && VK.length) {
      const key = laneKey(got.L), rh = Math.max(2, Math.min(60, rhOf(got.L) * Math.exp(-(e.deltaY || e.deltaX) * 0.004)));
      laneScale[key] = rh / Math.max(1, RH); keepHeights(); relayout(); return;
    }
    vzoom(Math.exp(-(e.deltaY || e.deltaX) * 0.004), e.offsetY - AXIS); return;
  }
  if (e.ctrlKey || e.metaKey) { e.preventDefault(); zoomAt(tOf(e.offsetX), Math.exp(e.deltaY * 0.01)); }
  else if (e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) {
    e.preventDefault(); const d = (e.deltaX || e.deltaY) / (W - GUTTER) * (view.b - view.a); setView(view.a + d, view.b + d);
  }
}, { passive: false });
let drag = null;
// ---- Rearranging lanes ------------------------------------------------------
// A lane's label drags it among its siblings: a group among the groups, a
// repository or an item within its group, a session, its branches with it,
// among the sessions branching from the same one.
let laneDrag = null;
const blockEnd = k => {
  const L = lanes[k];
  if (L.type !== "group") return L.end ?? k + 1;
  let j = k + 1; while (j < lanes.length && lanes[j].type !== "group") j++; return j;
};
const blockBottom = k => { const e = lanes[blockEnd(k) - 1]; return e.y + e.h; };
function siblingsOf(k) {
  const L = lanes[k], same = M => M.type === L.type && (L.type !== "session" || M.pv === L.pv) && (L.type !== "item" || M.rt === L.rt);
  if (!L || !["group", "repo", "item", "session"].includes(L.type)) return null;
  const sibs = []; lanes.forEach((M, j) => { if (same(M)) sibs.push(j); });
  return sibs.length > 1 ? sibs : null;
}
function dropAt(d, yy) {
  const others = d.sibs.filter(j => j !== d.k);
  let at = 0; for (const j of others) if (yy > (lanes[j].y + blockBottom(j)) / 2) at++;
  return { at, y: at ? blockBottom(others[at - 1]) : lanes[others[0]].y, others };
}
function dropLane(d) {
  const { at, others } = d.drop, keys = others.map(j => laneKey(lanes[j]));
  keys.splice(at, 0, laneKey(lanes[d.k]));
  const L = lanes[d.k];
  saveOrder(L.type === "item" ? RT[L.rt].key : { group: "groups", repo: "repos", session: "sessions" }[L.type], keys);
  relayout();
}
function drawLaneDrag(top) {
  const d = laneDrag; if (!d || !d.drop) return;
  const L = lanes[d.k];
  ctx.fillStyle = colors.accent; ctx.globalAlpha = .12; ctx.fillRect(0, L.y - top + AXIS, W, blockBottom(d.k) - L.y); ctx.globalAlpha = 1;
  const y = Math.round(d.drop.y - top + AXIS);
  ctx.fillStyle = colors.accent; ctx.fillRect(0, y - 1, W, 3);
}
let sizing = null;
tl.addEventListener("pointerdown", e => {
  if (e.button !== 0) return;
  const eh = e.offsetX < GUTTER ? hit(e) : null;
  if (eh && eh.kind === "edge") { sizing = { key: eh.key, y0: e.clientY, rh0: rhOf(eh.L) }; tl.setPointerCapture(e.pointerId); return; }
  if (e.offsetX > GUTTER) { drag = { x: e.clientX, a: view.a, b: view.b, moved: false }; tl.setPointerCapture(e.pointerId); return; }
  const got = laneAt(e.offsetY), h = hit(e); if (!got || (h && ["hide", "solo", "report"].includes(h.kind))) return;
  const k = lanes.indexOf(got.L), sibs = siblingsOf(k);
  if (sibs) { laneDrag = { k, sibs, y0: e.clientY, drop: null }; tl.setPointerCapture(e.pointerId); }
});
tl.addEventListener("pointermove", e => {
  if (sizing) { const rh = Math.max(2, Math.min(60, sizing.rh0 + (e.clientY - sizing.y0) / Math.max(1, VK.length))); laneScale[sizing.key] = rh / Math.max(1, RH); relayout(); return; }
  cursorX = laneDrag ? null : e.offsetX; placeCursor();
  if (laneDrag && (laneDrag.drop || Math.abs(e.clientY - laneDrag.y0) > 4)) {
    if (e.offsetY < AXIS + 24) wrap.scrollTop -= 12; else if (e.offsetY > H - 24) wrap.scrollTop += 12;
    laneDrag.drop = dropAt(laneDrag, e.offsetY - AXIS + wrap.scrollTop); laneDrag.moved = true;
    tl.classList.add("drag"); state.hover = null; state.gut = -1; hideTip(); draw(); return;
  }
  if (drag) {
    const dx = e.clientX - drag.x; if (Math.abs(dx) > 3) { drag.moved = true; tl.classList.add("drag"); }
    if (drag.moved) { const d = -dx / (W - GUTTER - 10) * (drag.b - drag.a); view.a = drag.a + d; view.b = drag.b + d; draw(); drawOverview(); hideTip(); return; }
  }
  hover(e);
});
tl.addEventListener("pointerup", e => {
  if (sizing) { sizing = null; keepHeights(); return; }
  const moving = laneDrag; laneDrag = null;
  // A lane dragged opens nothing, even where it could not be dropped.
  if (moving && moving.moved) { tl.classList.remove("drag"); if (moving.drop) dropLane(moving); else draw(); return; }
  const was = drag; drag = null; tl.classList.remove("drag");
  if (was && was.moved) { relayout(); return; }
  // Only the main button picks: the right one opens a lane's colours.
  if (e.button !== 0) return;
  click(e);
  // What the pointer is on may have changed under it: a group stepped, a
  // lane moved. Read again once the page has drawn it, from where the
  // pointer is: the event's own offsets may be stale by then.
  const cx = e.clientX, cy = e.clientY;
  requestAnimationFrame(() => { if (drag || laneDrag) return; const r = tl.getBoundingClientRect(); hover({ clientX: cx, clientY: cy, offsetX: cx - r.left, offsetY: cy - r.top }); });
});
// A pointer the browser takes back ends a drag where it is.
tl.addEventListener("pointercancel", () => {
  if (laneDrag) { laneDrag = null; tl.classList.remove("drag"); draw(); }
  if (drag) { drag = null; tl.classList.remove("drag"); relayout(); }
});
tl.addEventListener("pointerleave", () => { cursorX = null; placeCursor(); if (!drag && !laneDrag) { state.hover = null; state.gut = -1; hideTip(); draw(); } });
// A double click zooms on the time it points at; on a card or a group's
// header, it is two clicks on what is there.
tl.addEventListener("dblclick", e => {
  const eh = hit(e); if (eh && eh.kind === "edge") { delete laneScale[eh.key]; keepHeights(); relayout(); return; }
  const got = laneAt(e.offsetY);
  if (!got || e.offsetX < cardEnd(got.L) || got.L.type === "group") return;
  zoomAt(tOf(e.offsetX), 0.4);
});
document.addEventListener("keydown", e => {
  if (e.target.tagName === "INPUT" || e.target.tagName === "SELECT" || document.querySelector(".expView") || $("keys").open) return;
  const plain = !e.altKey && !e.metaKey && !e.ctrlKey;
  if (plain && e.key === "?") { e.preventDefault(); return openKeys(); }
  if (plain && (e.key === "z" || e.key === "Z")) return stepZoom(e.shiftKey ? 1 : -1);
  if (plain && (e.key === "m" || e.key === "M")) return addMarker(cursorX != null && cursorX > GUTTER ? tOf(cursorX) : (view.a + view.b) / 2);
  if (plain && (e.key === "," || e.key === ".")) return stepMarker(e.key === "," ? -1 : 1);
  if (plain && /^[1-9]$/.test(e.key) && views[+e.key - 1]) return recallView(views[+e.key - 1]);
  if (plain && e.key === " ") { e.preventDefault(); if (document.activeElement?.tagName === "BUTTON") document.activeElement.blur(); return togglePlay(); }
  if (e.key === "Escape" && align) return closeAlign();
  if (e.key === "Escape") clearHighlights();
  if ((state.pick || state.sel >= 0) && (e.key === "ArrowLeft" || e.key === "ArrowRight") && !e.altKey && !e.metaKey && !e.ctrlKey) {
    if (state.pick) stepPick(e.key === "ArrowLeft" ? -1 : 1); else stepPrompt(e.key === "ArrowLeft" ? -1 : 1, e.shiftKey);
    e.preventDefault();
  }
});

// ---- Hit testing ----------------------------------------------------------
function laneAt(y) {
  const yy = y - AXIS + wrap.scrollTop; if (y < AXIS) return null;
  const k = lowerBound(lanes, yy + 0.001, l => l.y + l.h);
  const L = lanes[k]; return L && yy >= L.y ? { L, dy: yy - L.y } : null;
}
// Where a lane's card ends: the gutter, or a group's buttons past it.
const cardEnd = L => L.type === "group" ? Math.max(GUTTER, hideBox(L, 0)[0] + HIDE + 4) : GUTTER;
// The agent's message or answer nearest t, within tol, among the turns
// cands of a lane, prompt(k) giving each: {k, off, ans, d}.
function nearMsg(cands, prompt, t, tol) {
  let best = null;
  for (const k of cands) {
    const p = prompt(k); if (!p) continue;
    for (const ans of [false, true]) if (markOn(ans ? "answer" : "msg")) for (const off of p[ans ? "aa" : "am"] || []) {
      const d = Math.abs(p.t + off - t); if (d <= tol && (!best || d < best.d)) best = { k, off, ans, d };
    }
  }
  return best;
}
// The turns whose messages may be near t: the one t is in, and the one before.
const turnsNear = (list, t, at) => { const q = lowerBound(list, t + .5, at); return [list[q - 1], list[q - 2]].filter(x => x != null); };
function hit(e) {
  if (e.offsetY < AXIS) { const m = markerAt(e.offsetX); return m >= 0 ? { kind: "marker", m } : e.offsetX > GUTTER && e.offsetX < W - FOLD_W ? { kind: "axis", t: tOf(e.offsetX) } : null; }
  const x = e.offsetX, got = laneAt(e.offsetY); if (!got) return null;
  const { L, dy } = got, t = tOf(x), tol = 5 / (W - GUTTER - 10) * (view.b - view.a);
  if (laneKey(L) && x < cardEnd(L)) {
    const [bx, by] = hideBox(L, L.y + AXIS), yy = dy + L.y + AXIS;
    if (x >= bx - 2 && x <= bx + HIDE + 2 && yy >= by - 2 && yy <= by + HIDE + 2) return { kind: "hide", key: laneKey(L) };
    if (REPORTS && L.type === "session" && reportCommand(L.s)) { const [rx, ry] = reportBtnBox(L, L.y + AXIS); if (x >= rx - 2 && x <= rx + HIDE + 2 && yy >= ry - 2 && yy <= ry + HIDE + 2) return { kind: "report", s: L.s }; }
    const g = L.type === "group" ? (L.solo ? L.key : null) : laneGroup(L);
    if (g) { const [sx, sy] = soloBox(L, L.y + AXIS); if (x >= sx - 2 && x <= sx + HIDE + 2 && yy >= sy - 2 && yy <= sy + HIDE + 2) return { kind: "solo", g, key: L.type === "group" ? null : laneKey(L) }; }
  }
  const yy = dy + L.y + AXIS, inBox = (bx, by, w, h) => x >= bx - 1 && x <= bx + w + 1 && yy >= by - 2 && yy <= by + h + 2;
  if (L.type === "group") {
    if (x < cardEnd(L)) for (const d of [-1, 1]) if (inBox(...stepBox(L, L.y + AXIS, d), STEP, STEP)) return { kind: "step", key: L.key, d };
    return { kind: "group", key: L.key };
  }
  if (x < GUTTER) {
    if (L.type === "session" && dy >= L.h - 4 && VK.length) return { kind: "edge", key: laneKey(L), L };
    if (L.type === "session" && L.agents.length) { const b = subsBox(L, L.y + AXIS); if (inBox(b.x, b.y, b.w, b.h)) return { kind: "subs", s: L.s }; }
    return L.type === "session" ? { kind: "session", s: L.s } : L.type === "agent" ? { kind: "agent", a: L.a }
      : L.type === "sessionAll" ? { kind: "sessionAll", n: L.ss.length }
      : L.type === "item" ? { kind: "item", rt: L.rt, i: L.i } : null;
  }
  if (L.type === "agent") {
    if (AP.length && dy < PROW + 1) {
      let best = -1, bd = tol * 1.6;
      if (markOn("aprompt")) for (const j of agentPromptsOf[L.a]) { const d = Math.abs(AP[j].t - t); if (d < bd) { bd = d; best = j; } }
      const msg = nearMsg(turnsNear(agentPromptsOf[L.a], t + tol, j => AP[j].t), j => AP[j], t, tol);
      if (msg && (dy >= PROW * .5 || best < 0)) return { kind: "amsg", ...msg };
      return best >= 0 ? { kind: "aprompt", i: best } : null;
    }
    const r = Math.floor((dy - callTop(L)) / RH); if (!(r >= 0 && r < VK.length)) return null;
    const k = VK[r];
    const cs = agentCalls[L.a]; let best = null, bd = Infinity;
    for (let j = lowerBound(cs, t - maxDur - tol, j => cS[j]); j < cs.length && cS[cs[j]] <= t + tol; j++) {
      const i = cs[j]; if (cK[i] !== k) continue;
      const d = t < cS[i] ? cS[i] - t : t > cS[i] + cD[i] ? t - cS[i] - cD[i] : 0;
      if (d <= tol && d < bd) { bd = d; best = i; }
    }
    return best != null ? { kind: "call", i: best } : null;
  }
  if (L.type === "itemAll") return { kind: "running", rt: L.rt, t };
  if (L.type === "session" || L.type === "sessionAll") {
    const sl = L.ss ?? [L.s];
    if (dy < PROW + 1) {
      let best = null, bd = tol * 1.6;
      for (const s of sl) {
        const ps = sessPrompts[s];
        for (let j = lowerBound(ps, t - bd, j => P[j].t); j < ps.length && P[ps[j]].t <= t + bd; j++) {
          const p = P[ps[j]]; if ((p.k === 4 && !state.notes) || !markOn("prompt")) continue;
          const d = Math.abs(p.t - t); if (d < bd) { bd = d; best = ps[j]; }
        }
      }
      // A compaction or an API error, where no prompt's mark covers it.
      const px = (view.b - view.a) / Math.max(1, W - GUTTER);
      let ev = null;
      for (const s of sl) for (const [kind, list, of] of [["compaction", COMPACTIONS, sessCompactions[s]], ["apiError", API_ERRORS, sessApiErrors[s]]].filter(([kind]) => markOn(kind)))
        for (const j of of) {
          const d = Math.abs(list[j][0] - t);
          if (d < bd && (best == null || Math.abs(list[j][0] - P[best].t) > 6 * px)) { bd = d; ev = { kind, i: j }; }
        }
      // A message's tick, under the prompts' marks.
      const msg = sl.map(s => nearMsg(turnsNear(sessPrompts[s], t + tol, j => P[j].t), j => P[j], t, tol)).filter(Boolean).sort((x, z) => x.d - z.d)[0];
      if (msg && (dy >= PROW * .5 || best == null) && !ev) return { kind: "msg", ...msg };
      return ev ?? (best != null ? { kind: "prompt", i: best } : null);
    }
    const rh = rhOf(L), ctxTop = PROW + 3 + rh * VK.length + 2;
    if (CTXH && L.type === "session" && dy >= ctxTop && dy < ctxTop + CTXH) { const k = contextAt(L.s, t); return k >= 0 ? { kind: "ctx", k } : null; }
    const r = Math.floor((dy - PROW - 3) / rh); if (!(r >= 0 && r < VK.length)) return null;
    const k = VK[r];
    let best = null, bd = Infinity;
    for (const s of sl) {
      const cs = sessCalls[s];
      for (let j = lowerBound(cs, t - maxDur - tol, j => cS[j]); j < cs.length && cS[cs[j]] <= t + tol; j++) {
        const i = cs[j]; if (cK[i] !== k || ((cF[i] & 1) && (!state.side || !markOn("subagent"))) || (cA[i] >= 0 && agentLane[cA[i]] >= 0)) continue;
        const s0 = cS[i], s1 = s0 + cD[i];
        const d = t < s0 ? s0 - t : t > s1 ? t - s1 : 0;
        if (d <= tol && d < bd) { bd = d; best = i; }
      }
    }
    return best != null ? { kind: "call", i: best } : null;
  }
  if (L.type === "repo" || L.type === "repoAll") {
    let best = null, bd = tol;
    if (dy < CROW) {
      if (markOn("commit")) for (const i of repoCommits(L)) { const d = Math.abs(D.commits[i][0] - t); if (d < bd) { bd = d; best = { kind: "commit", i }; } }
      // A release's diamond is bigger than a commit's tick: it wins a little farther.
      let rel = -1, rd = Infinity;
      if (dy < 15 && markOn("release")) for (const i of repoRels(L)) { const d = Math.abs(D.releases[i].t - t); if (d < rd) { rd = d; rel = i; } }
      if (rel >= 0 && rd < bd * 1.5) return { kind: "release", i: rel };
      if (best) return best;
    }
    if (L.repos && L.prRow && state.sel >= 0 && dy >= L.h - 9) {
      const list = pPrs[state.sel].filter(i => { const p = D.prs[i]; return t >= p.a - tol && t <= (p.m ?? p.c ?? nowRel) + tol; });
      if (list.length) return { kind: "selPr", list };
    }
    if (L.repos) return L.prRow ? { kind: "prOpen", t } : null;
    const r = Math.floor((dy - CROW) / PRH);
    for (const i of L.pack.items) {
      if (L.pack.row.get(i) !== r) continue;
      const p = D.prs[i], e = p.m ?? p.c ?? nowRel;
      if (t >= p.a - tol && t <= e + tol) return { kind: "pr", i };
    }
    return null;
  }
  if (L.type === "item") {
    const cs = RT[L.rt].itemCalls[L.i]; let best = -1, bd = tol;
    for (let j = lowerBound(cs, t - tol, k => cS[k]); j < cs.length && cS[cs[j]] <= t + tol; j++) {
      const i = cs[j]; if (((cF[i] & 1) && !state.side) || !markOn(kindMark[cK[i]])) continue;
      const d = Math.abs(cS[i] - t); if (d <= bd) { bd = d; best = i; }
    }
    return best >= 0 ? { kind: "call", i: best } : { kind: "item", rt: L.rt, i: L.i };
  }
  return null;
}
const tip = $("tip");
function hideTip() { tip.hidden = true; }
// The tooltip's size is read once per content; following the pointer only
// moves it.
let tipW = 0, tipH = 0;
function showTip(html, e) {
  tip.innerHTML = html; tip.hidden = false;
  const r = tip.getBoundingClientRect(); tipW = r.width; tipH = r.height;
  placeTip(e);
}
function placeTip(e) {
  let x = e.clientX + 14, y = e.clientY + 14;
  if (x + tipW > innerWidth - 8) x = e.clientX - tipW - 14;
  if (y + tipH > innerHeight - 8) y = e.clientY - tipH - 14;
  tip.style.left = Math.max(8, x) + "px"; tip.style.top = Math.max(8, y) + "px";
}
function callHtml(i) {
  const f = cF[i], items = RT.map(t => { const m = t.callItem[i], how = t.how[t.callHow[i]];
    return m < 0 ? "" : ` · ${esc(t.one)} ${esc(t.items[m].n)}${how ? ` (${esc(how)})` : ""}`; }).join("");
  return `<b>${esc(D.tools[cT[i]])}</b> <span class="k">· ${esc(KINDS[cK[i]].n)}${f & 1 ? " · subagent" : ""}</span>` +
    (D.details[cDe[i]] ? `<div class="mono">${esc(D.details[cDe[i]])}</div>` : "") +
    `<div class="k">${dfFullSec.format(dateOf(cS[i]))} · ${f & 4 ? "no result" : fmtDur(cD[i])}${items}</div>` +
    (f & 2 ? `<div style="color:var(--critical)">✕ ${cFail[i] >= 0 ? esc(FC[fCls[cFail[i]]]) : "Error"}</div>` +
      (cFail[i] >= 0 ? `<div class="mono">${esc(FMSG[fMsg[cFail[i]]].replace(/^<tool_use_error>/, ""))}</div>` : "") : "") +
    `<div class="k">${esc(sessionName(cSe[i]))}</div>`;
}
function compactionHtml(j) {
  const [t, s, asked, before] = COMPACTIONS[j];
  return `<b>Context compacted</b> <span class="k">· ${asked ? "asked for" : "automatic"} · ${dfFullSec.format(dateOf(t))}</span>` +
    (before ? `<div class="k">${fmtN(before)} tokens before it</div>` : "") + `<div class="k">${esc(sessionName(s))}</div>`;
}
function apiErrorHtml(j) {
  const [t, s, attempt, retries, reason] = API_ERRORS[j];
  return `<b>API error</b> <span class="k">· ${esc(apiReason(reason))} · ${dfFullSec.format(dateOf(t))}</span>` +
    (attempt ? `<div class="k">attempt ${esc(attempt)}${retries ? ` of ${esc(retries)} retries` : ""}</div>` : "") + `<div class="k">${esc(sessionName(s))}</div>`;
}
// What the agent wrote at a message's tick: its answer, or its messages of
// that second.
const saidAt = (p, h) => h.ans ? p.a || "" : (p.mx || []).filter(m => m[0] === h.off).map(m => m[1]).join("\n\n");
// An API error's reason: its HTTP status, or the connection's error code.
const apiReason = r => /^\d{3}$/.test(r) ? "HTTP " + r : r === "error" ? "no reason given" : r;
// What the pointer was on when the timeline was last drawn for it: a move
// that stays on the same thing, with nothing drawn since, draws nothing and
// only moves the tooltip.
let hoverWas = { key: null, frame: -1 };
// A message's distance to the pointer changes at each move; its message does
// not.
const hoverKey = h => state.gut + "|" + state.copied + "|" + (h ? JSON.stringify(h.kind === "msg" || h.kind === "amsg" ? { ...h, d: 0 } : h, (k, v) => k === "L" ? undefined : v) : "");
function hover(e) {
  const at = laneAt(e.offsetY), got = at && e.offsetX < cardEnd(at.L) ? at : null;
  state.gut = got && laneKey(got.L) ? lanes.indexOf(got.L) : -1;
  const h = hit(e), key = hoverKey(h);
  state.hover = h;
  if (key === hoverWas.key && frames === hoverWas.frame) { if (!tip.hidden) placeTip(e); return; }
  draw(); hoverWas = { key, frame: frames };
  if (!(h && h.kind === "report")) state.copied = -1;
  const grab = state.gut >= 0 && !(h && ["hide", "solo", "report", "step", "subs", "edge"].includes(h.kind)) && siblingsOf(state.gut);
  if (!h) { hideTip(); tl.style.cursor = grab ? "grab" : ""; return; }
  tl.style.cursor = h.kind === "edge" ? "ns-resize" : grab ? "grab" : h.kind === "step" && !stepOk(h) ? "" : "pointer";
  let html = "";
  if (h.kind === "ctx") { const p = P[h.k]; html = `<b>${esc(p.cx.toLocaleString())} tokens of context</b> <span class="k">· ${fmt(p.t)}</span><div class="k">This turn's largest request; the page's largest is ${CTX_MAX.toLocaleString()}.</div><div class="k">${esc(sessionName(p.s))}</div>`; }
  else if (h.kind === "axis") html = `<b>Put the playhead here</b><div class="k">Space plays from it.</div>`;
  else if (h.kind === "edge") html = `<b>Drag for taller or shorter rows</b><div class="k">This session's only; double-click to give it the size of the others.</div>`;
  else if (h.kind === "marker") { const m = markers[h.m]; html = `<b>${esc(m.n)}</b> <span class="k">· marker ${h.m + 1}</span><div class="k">${esc(dfFullSec.format(dateOf(m.t - T0)))}</div><div class="k">Click to centre the view on it; “,” and “.” go from one to the next. Locations, at the top, renames or deletes it.</div>`; }
  else if (h.kind === "call") html = callHtml(h.i);
  else if (h.kind === "compaction") html = compactionHtml(h.i);
  else if (h.kind === "apiError") html = apiErrorHtml(h.i);
  else if (h.kind === "prompt") {
    const p = P[h.i], n = pCalls[h.i].length;
    html = `<b>${PROMPT_KINDS[p.k]}</b> <span class="k">· ${fmt(p.t)}</span><div>${p.x ? esc(p.x.slice(0, 280)) + (p.x.length > 280 ? "…" : "") : leftOut("prompts") ? `<span class="k">Text left out of this export</span>` : ""}</div>` +
      (p.a ? `<div class="k" style="margin-top:4px">Answer</div><div>${esc(p.a.slice(0, 200)) + (p.a.length > 200 ? "…" : "")}</div>` : "") +
      `<div class="k">${counted(n, "tool call")} · ${fmtDur(pEnd[h.i] - p.t)}${pErr[h.i] ? ` · ${counted(pErr[h.i], "error")}` : ""} · click for the turn</div>`;
  } else if (h.kind === "msg" || h.kind === "amsg") {
    const sub = h.kind === "amsg", p = sub ? AP[h.k] : P[h.k], said = saidAt(p, h);
    html = `<b>${h.ans ? sub ? "Subagent's answer" : "Answer" : sub ? "Subagent message" : "Agent message"}</b> <span class="k">· ${dfFullSec.format(dateOf(p.t + h.off))}</span>` +
      `<div>${said ? esc(said.slice(0, 280)) + (said.length > 280 ? "…" : "") : `<span class="k">${leftOut("answers") ? "Text left out of this export" : "No text in this data: build it again"}</span>`}</div>` +
      `<div class="k">click for its turn</div>`;
  } else if (h.kind === "aprompt") {
    const p = AP[h.i], n = apCalls[h.i].length;
    html = `<b>Subagent prompt</b> <span class="k">· ${esc(agentName(p.g))} · ${fmt(p.t)}</span><div>${p.x ? esc(p.x.slice(0, 280)) + (p.x.length > 280 ? "…" : "") : leftOut("prompts") ? `<span class="k">Text left out of this export</span>` : ""}</div>` +
      (p.a ? `<div class="k" style="margin-top:4px">Answer</div><div>${esc(p.a.slice(0, 200)) + (p.a.length > 200 ? "…" : "")}</div>` : "") +
      `<div class="k">${counted(n, "tool call")} · ${fmtDur(apEnd[h.i] - p.t)} · click for its turn</div>`;
  } else if (h.kind === "commit") {
    const c = D.commits[h.i];
    html = `<b>${esc(c[3])}</b><div class="k mono">${esc(repoNames[c[1]])} ${esc(String(c[2]).slice(0, 8))}</div><div class="k">${fmt(c[0])}${c[6] != null ? " · rewritten " + fmt(c[6]) : ""}${c[4] >= 0 ? " · " + esc(sessionName(c[4])) : " · no session found"}</div>`;
  } else if (h.kind === "pr") {
    const p = D.prs[h.i];
    html = `<b>${esc(p.r)}${esc(prNum(p))}</b> ${esc(p.x)}<div class="k">opened ${fmt(p.a)}${p.m != null ? " · merged " + fmt(p.m) : p.c != null ? " · closed " + fmt(p.c) : " · open"}${p.gl ? "" : ` · +${esc(p.ad)} −${esc(p.de)}`}</div>` +
      (p.s >= 0 ? `<div class="k">${esc(sessionName(p.s))}</div>` : "");
  } else if (h.kind === "release") {
    const r = D.releases[h.i]; html = `<b>${esc(r.r)} ${esc(r.g)}</b><div class="k">${fmt(r.t)}${r.by ? " · " + esc(r.by) : ""}</div>`;
  } else if (h.kind === "item") {
    const t = RT[h.rt], im = t.items[h.i];
    html = `<b>${esc(im.n)}</b> <span class="k">· ${esc(D.projects[im.p])}</span><div class="k">first ${fmtIn(im.c)}${im.d != null ? " · deleted " + fmt(im.d) : " · last call " + fmtIn(im.l)}</div>` +
      `<div class="k">${counted(t.itemCalls[h.i].length, "call")} · ran ${times(im.r.length)}, ${fmtDur(im.r.reduce((s, r) => s + r[1] - r[0], 0))} in all${im.r.some(r => r[2]) ? " (last run still open)" : ""}</div>` +
      meterLine(lanes.find(L => L.type === "item" && L.rt === h.rt && L.i === h.i), "call");
  } else if (h.kind === "selPr") {
    html = `<b>The selected turn's pull requests</b>` + h.list.map(i => { const p = D.prs[i];
      return `<div class="k">${esc(p.r.split("/")[1])}${esc(prNum(p))} ${esc(p.x.slice(0, 60))} · ${p.m != null ? "merged " + fmt(p.m) : p.c != null ? "closed " + fmt(p.c) : "open"}</div>`; }).join("");
  } else if (h.kind === "prOpen") {
    const open = markedPrs.filter(p => p.a <= h.t && (p.m ?? p.c ?? nowRel) > h.t);
    html = `<b>${counted(open.length, "pull request")} open</b> <span class="k">· ${fmt(h.t)}</span>` +
      open.slice(0, 6).map(p => `<div class="k">${esc(p.r.split("/")[1])}${esc(prNum(p))} ${esc(p.x.slice(0, 60))}</div>`).join("") +
      (open.length > 6 ? `<div class="k">and ${open.length - 6} more; open the group to see each</div>` : "");
  } else if (h.kind === "running") {
    const t = RT[h.rt], n = stepAt(t.running, h.t);
    html = `<b>${n} ${esc(n === 1 ? t.one : t.many)} running</b><div class="k">${fmt(h.t)}</div><div class="k">Open the group to see each ${esc(t.one)}.</div>`;
  } else if (h.kind === "solo") {
    html = soloHtml(h);
  } else if (h.kind === "report") {
    html = state.copied === h.s ? `<b>Copied</b><div class="mono">${esc(reportCommand(h.s))}</div><div class="k">Run it in this page's folder: it makes the session's report and opens it.</div>`
      : `<b>Copy the command for its report</b><div class="k">The session with each call's arguments and answer, which this page leaves out.</div>`;
  } else if (h.kind === "hide") {
    html = `<b>Hide this lane</b><div class="k">It leaves the counts too. Bring it back from “Hidden” at the top.</div>`;
  } else if (h.kind === "group") {
    html = `<b>${state.shut.has(h.key) ? "Expand" : "Collapse"}</b> <span class="k">this group${state.shut.has(h.key) ? "" : " to its header"}</span>`;
  } else if (h.kind === "step") {
    html = stepHtml(h);
  } else if (h.kind === "subs") {
    const L = lanes[sessionLane[h.s]];
    html = `<b>${L.open ? "Close" : "Open"} its subagents' rows</b><div class="k">${counted(L.agents.length, "subagent")} in view` +
      `${L.open ? "" : ", each in a row of its own, their calls out of the session's rows"}</div>`;
  } else if (h.kind === "agent") {
    const g = h.a, cs = agentCalls[g];
    html = `<b>${esc(agentName(g))}</b> <span class="k">· subagent of ${esc(sessionName(AG[g][0]))}</span>` +
      `<div class="k">${fmt(cS[cs[0]])} – ${fmt(agentEnd[g])} · ${counted(cs.length, "call")}</div>` +
      (AG[g][1] >= 0 ? `<div class="k">click for the call that started it</div>` : "");
  } else if (h.kind === "sessionAll") {
    html = `<b>All sessions</b> <span class="k">· ${counted(h.n, "session")} in view</span><div class="k">Their prompts and calls over each other's. The group's + gives each a lane.</div>`;
  } else if (h.kind === "session") {
    const s = S[h.s];
    html = `<b>${esc(sessionName(h.s))}</b><div class="k">${esc(D.projects[s.p])} · ${esc(s.entry)} · ${esc(s.id)}</div><div class="k">${fmt(s.a)} – ${fmt(s.b)}</div>` +
      (s.f != null ? `<div class="k">Branched from ${esc(sessionName(s.f))} · ${fmtIn(s.ft)}</div>` : "") +
      `<div class="k">${counted(sessPrompts[h.s].filter(i => P[i].k < 3).length, "prompt")} · ${counted(sessCalls[h.s].length, "tool call")}</div>` +
      `<div class="k">${fmtUsd(sessPrompts[h.s].reduce((sum, i) => sum + (P[i].c || 0), 0))} at API prices</div>` + meterLine(lanes[sessionLane[h.s]], "call") +
      `<div class="k">Drag its lower edge, or ${MAC ? "⌥" : "Alt"}-scroll here, for taller rows; right-click for a colour.</div>`;
  }
  showTip(html, e);
}
function click(e) {
  const h = hit(e); if (!h) return;
  if (h.kind === "axis") { playT = h.t; placePlayhead(); return; }
  if (h.kind === "hide") { setHidden(h.key, true); return; }
  if (h.kind === "solo") { soloClick(h, e); return; }
  if (h.kind === "report") { state.copied = h.s; copyText(reportCommand(h.s)).then(ok => { if (!ok) { state.copied = -1; pick("session", h.s); } }); return; }
  if (h.kind === "group") { toggleGroup(h.key); return; }
  if (h.kind === "step") { stepGroup(h.key, h.d); return; }
  if (h.kind === "subs") { const id = S[h.s].id; if (!state.subs.delete(id)) state.subs.add(id); relayout(); return; }
  if (h.kind === "agent") { if (AG[h.a][1] >= 0) pick("call", AG[h.a][1]); return; }
  if (h.kind === "msg" || h.kind === "amsg") {
    state.msgSel = { kind: h.kind, k: h.k, off: h.off, ans: h.ans }; state.msgScroll = true;
    if (h.kind === "msg") select(h.k); else pick("aprompt", h.k);
    return;
  }
  if (h.kind === "prompt") select(h.i);
  else if (h.kind === "compaction" || h.kind === "apiError") {
    const k = (h.kind === "compaction" ? COMPACTION_TURN : API_ERROR_TURN)[h.i]; if (k >= 0) select(k);
  } else if (["call", "commit", "pr", "release", "aprompt"].includes(h.kind)) pick(h.kind, h.i);
  else if (h.kind === "session") pick("session", h.s);
  else if (h.kind === "item") pick("item", h.i, false, h.rt);
}
function select(k, zoom) {
  if (!(state.msgSel && state.msgSel.kind === "msg" && state.msgSel.k === k)) state.msgSel = null;
  state.sel = k; state.pick = null;
  if (zoom) {
    const p = P[k];
    setView(p.t, pEnd[k]);
    const ln = sessionLane[p.s]; if (ln >= 0) wrap.scrollTop = Math.max(0, lanes[ln].y - 80);
  } else drawAll();
  renderPanel();
}
// A session's turns, whatever started them, and those your prompts started.
function turnSteps(k) {
  const all = sessPrompts[P[k].s], mine = all.filter(i => P[i].k < 3 || i === k);
  return { all, mine, at: all.indexOf(k), mi: mine.indexOf(k) };
}
function stepPrompt(d, mine) {
  const st = turnSteps(state.sel), ps = mine ? st.mine : st.all, j = (mine ? st.mi : st.at) + d;
  if (j >= 0 && j < ps.length) select(ps[j], !(P[ps[j]].t >= view.a && P[ps[j]].t <= view.b));
}

// ---- Panel ----------------------------------------------------------------
const panel = $("panel");
const shutSecs = new Set((() => { try { const v = JSON.parse(localStorage.getItem("usage-timeline.shut") || "[]"); return Array.isArray(v) ? v : []; } catch { return []; } })());
// Some text on either side of where a search found it.
function around(text, q, n = 70) {
  const at = text.toLowerCase().indexOf(q), a = Math.max(0, at - n), b = Math.min(text.length, at + q.length + n);
  return (a ? "…" : "") + text.slice(a, b).replace(/\s+/g, " ") + (b < text.length ? "…" : "");
}
// A search result: a prompt opens its turn, anything else its own view.
function goTo(kind, i) {
  if (kind === "p") return select(i, true);
  if (kind === "c") return pick("commit", i, true);
  if (kind === "r") return pick("pr", i, true);
  if (kind === "l") return pick("release", i, true);
  if (kind[0] === "m") { const rt = +kind.slice(1); openGroup(RT[rt].key); return pick("item", i, true, rt); }
  if (kind === "x") return pick("call", i, true);
  if (kind === "s") return pick("session", i, true);
  if (kind === "g") return revealRepo(i);
}
// A repository's last work, if any.
const repoLastAt = r => isFinite(repoLast[r]) ? repoLast[r] : null;
// A repository's lane, in its group opened: the view moves to its last work
// when none of it is in view.
function revealRepo(r) {
  openGroup("repos");
  const find = () => lanes.find(L => L.type === "repo" && L.r === r);
  relayout();
  if (!find()) { const t = repoLastAt(r); if (t != null) { const span = view.b - view.a; setView(t - span * 0.8, t + span * 0.2); } }
  const L = find(); if (L) wrap.scrollTop = Math.max(0, L.y - 80);
  drawAll();
}
// Lanes the panel offers to show alone in their group, as their S would, or
// to hide, as their × would: those of what was found or picked. Lanes hidden
// already are left out; none left, no buttons.
let laneSets = [];
const laneShown = g => k => !hiddenLanes.has(k) && !hiddenLanes.has("g:" + g);
function laneSetHtml(g, keys, whose) {
  const ks = [...new Set(keys)].filter(laneShown(g));
  if (!ks.length) return "";
  const [one, many] = groupNames(g), n = ks.length, set = laneSets.push({ [g]: ks }) - 1;
  const what = whose === "theirs" ? (n === 1 ? `its ${one}` : `their ${n} ${many}`) : whose === "own" ? (n === 1 ? `this ${one}` : `these ${n}`) : whose;
  const solo = `Solo: the ${many} show only ${what}, until the S of their group's header shows all again`;
  const mute = `Mute: ${what} leave${n === 1 ? "s" : ""} the timeline and the counts, as with their ×, until “Hidden” at the top brings ${n === 1 ? "it" : "them"} back`;
  return laneButtons(set, `Show only ${what}`, `Hide ${what}`, solo, mute);
}
const laneButtons = (set, only, hide, soloTip, muteTip) => `<div class="row lanes"><button class="btn" data-ls="${set}" data-act="only" title="${esc(soloTip)}">${esc(only)}</button>` +
  `<button class="btn" data-ls="${set}" data-act="hide" title="${esc(muteTip)}">${esc(hide)}</button></div>`;
// The lanes of all that a search found, each group's: those found and those
// holding what was found.
function laneSetAllHtml(parts) {
  const by = {};
  for (const [g, keys] of parts) for (const k of keys) if (laneShown(g)(k)) (by[g] ??= new Set()).add(k);
  const gs = Object.keys(by); if (!gs.length) return "";
  const set = laneSets.push(Object.fromEntries(gs.map(g => [g, [...by[g]]]))) - 1;
  const what = gs.map(g => { const n = by[g].size, [one, many] = groupNames(g); return `${n} ${n === 1 ? one : many}`; }).join(", ");
  return laneButtons(set, "Show only all found", "Hide all found",
    `Solo in each group the lanes found or holding what was found: ${what}; the S of a group's header shows its lanes all again`,
    `Mute the lanes found or holding what was found: ${what}; “Hidden” at the top brings them back`);
}
function wireLaneSets() {
  panel.querySelectorAll("[data-ls]").forEach(b => b.onclick = () => {
    const by = laneSets[+b.dataset.ls];
    if (b.dataset.act === "hide") return setHiddenMany(Object.values(by).flat(), true);
    for (const [g, keys] of Object.entries(by)) { solo[g] = new Set(keys); delete soloAnchor[g]; openGroup(g); }
    soloPick = false;
    state.hover = null; hideTip(); refilter();
  });
}
// A call's arguments, one per line: a text as it is, indented under its
// name when it runs over several lines, anything else as JSON.
function argsText(args) {
  if (args === null || typeof args !== "object" || Array.isArray(args)) return JSON.stringify(args, null, 1);
  return Object.entries(args).map(([k, v]) => typeof v !== "string" ? `${k}: ${JSON.stringify(v)}`
    : v.includes("\n") ? `${k}:\n${v.replace(/^/gm, "  ")}` : `${k}: ${v}`).join("\n");
}
function sec(id, title, body, tip) {
  return `<section class="sec${shutSecs.has(id) ? " shut" : ""}" data-sec="${esc(id)}"><h3 class="tog"${tip ? ` title="${esc(tip)}"` : ""}>${title}</h3><div class="body">${body}</div></section>`;
}
function wireSections() {
  panel.querySelectorAll("section.sec > h3.tog").forEach(h => h.onclick = () => {
    const box = h.parentElement, id = box.dataset.sec;
    if (box.classList.toggle("shut")) shutSecs.add(id); else shutSecs.delete(id);
    try { localStorage.setItem("usage-timeline.shut", JSON.stringify([...shutSecs])); } catch {}
  });
}
function kindBars(counts) {
  const max = Math.max(1, ...counts);
  return `<div class="bars">` + KINDS.map((k, i) => `<span>${esc(k.n)}</span><div class="track"><div class="fill" style="width:${counts[i] / max * 100}%;background:${colors.kinds[i]}"></div></div><span class="n">${counts[i].toLocaleString()}</span>`).join("") + `</div>`;
}
function renderPanel() {
  updateClear(); renderPanelBody();
  foldTip(); placeFold();
  syncHistory();
}
// The panel's title, as the fold's tooltip and the history's buttons name it.
function panelName() {
  const h = panel.querySelector("h2"), t = h ? h.textContent.replace(/\s+/g, " ").trim() : "";
  return t.length > 60 ? t.slice(0, 59) + "…" : t;
}
function renderPanelBody() {
  if (state.pick) return renderPick();
  if (state.sel >= 0) return renderPrompt(state.sel);
  const qm = search();
  if (qm) {
    const MAX = 60, short = r => r.split("/").pop();
    const row = (go, i, t, what) => `<li class="click" data-go="${go}" data-i="${i}"><span class="when">${t != null ? dfDay.format(dateOf(t)) : ""}</span><span class="what">${what}</span></li>`;
    // lanes: the group and the lane of each found, theirs or their own.
    laneSets = []; const found = [];
    const part = (id, title, list, html, lanes) => (lanes && list.length && found.push([lanes[0], list.map(lanes[1])]), list.length) ? sec("q-" + id, `${title} · ${list.length.toLocaleString()}`,
      (lanes ? laneSetHtml(lanes[0], list.map(lanes[1]), lanes[2]) : "") +
      `<ul class="list">${list.slice(-MAX).reverse().map(html).join("")}</ul>` + (list.length > MAX ? `<p class="meta">The latest ${MAX} are listed.</p>` : "")) : "";
    const ofSession = s => "s:" + S[s].id, theirs = (g, key) => [g, key, "theirs"], own = (g, key) => [g, key, "own"];
    const n = qm.sessions.length + qm.repos.length + qm.prompts.length + qm.answers.length + qm.commits.length + qm.prs.length + qm.rels.length + qm.res.reduce((s, l) => s + l.length, 0) + qm.calls.length;
    const parts = [
      part("sessions", "Sessions", qm.sessions, i => row("s", i, S[i].a, `${esc(sessionName(i))} <span class="meta">· ${esc(D.projects[S[i].p])}</span>`), own("sessions", ofSession)) +
      part("prompts", "Prompts", qm.prompts, i => row("p", i, P[i].t, esc(P[i].x.slice(0, 140))), theirs("sessions", i => ofSession(P[i].s))) +
      part("answers", "Agent answers", qm.answers, i => row("p", i, P[i].t, esc(around(P[i].a, state.q))), theirs("sessions", i => ofSession(P[i].s))) +
      part("repos", "Repositories", qm.repos, r => row("g", r, repoLastAt(r), `${esc(repoNames[r])} <span class="meta">· ${counted((commitsBy[r] || []).length, "commit")}</span>`), own("repos", repoKey)) +
      part("commits", "Commits", qm.commits, i => { const c = D.commits[i]; return row("c", i, c[0], `<span class="mono">${esc(String(c[2]).slice(0, 8))}</span> ${esc(c[3])} <span class="meta">· ${esc(short(repoNames[c[1]]))}</span>`); }, theirs("repos", i => repoKey(D.commits[i][1]))) +
      part("prs", "Pull requests", qm.prs, i => { const p = D.prs[i]; return row("r", i, p.a, `${esc(short(p.r))}${esc(prNum(p))} ${esc(p.x)}`); }, theirs("repos", i => repoKey(prRepo[i]))) +
      part("rels", "Releases", qm.rels, i => { const r = D.releases[i]; return row("l", i, r.t, `${esc(short(r.r))} ${esc(r.g)}`); }, theirs("repos", i => repoKey(repoOf(D.releases[i].r)))) +
      RT.map((t, rt) => part(t.key, esc(cap(t.many)), qm.res[rt], i => row("m" + rt, i, t.items[i].c, `${esc(t.items[i].n)} <span class="meta">· ${counted(t.itemCalls[i].length, "call")}</span>`), own(t.key, i => itemKey(t, i)))).join("") +
      part("calls", "Tool calls", qm.calls, i => row("x", i, cS[i], `${esc(D.tools[cT[i]])}${D.details[cDe[i]] ? ` <span class="mono">${esc(D.details[cDe[i]].slice(0, 100))}</span>` : ""}`), theirs("sessions", i => ofSession(cSe[i])))].join("");
    panel.innerHTML = `<h2>${n ? n.toLocaleString() + " found" : "Nothing found"}</h2>` +
      `<p class="meta">“${esc(state.q)}” in ${state.scope.size ? Object.keys(SCOPES).filter(k => state.scope.has(k)).map(k => esc(`${SCOPES[k][0].toLowerCase()} (${SCOPES[k][1]})`)).join(", ") : "nothing: choose what to search in beside the box"}. Blue on the timeline. Click one to go to it.</p>` +
      laneSetAllHtml(found) + parts;
    panel.querySelectorAll("[data-go]").forEach(li => li.onclick = () => goTo(li.dataset.go, +li.dataset.i));
    wireSections(); wireLaneSets();
    return;
  }
  // The window: what happened in it.
  const counts = KINDS.map(() => 0), tools = new Map(), toolTime = new Map(), failed = [];
  const lo = lowerBound(cS, view.a, v => v);
  for (let i = lo; i < N && cS[i] <= view.b; i++) {
    if (!shownSession(cSe[i])) continue;
    counts[cK[i]]++;
    tools.set(cT[i], (tools.get(cT[i]) || 0) + 1);
    toolTime.set(cT[i], (toolTime.get(cT[i]) || 0) + Math.min(cD[i], view.b - cS[i]));
    if (cF[i] & 2) failed.push(i);
  }
  const calls = counts.reduce((a, b) => a + b, 0);
  const top = [...tools].sort((a, b) => b[1] - a[1]).slice(0, 12);
  panel.innerHTML = `<h2>In view</h2><p class="meta">${fmt(view.a)} – ${fmt(view.b)}</p>` +
    sec("work", "Agent work", (w => w.span || w.turns || w.errors.length ? `<div class="facts">${workFacts(w).join("")}</div>`
      : `<p class="meta">None in view.</p>`)(work(view.a, view.b, shownSession))) +
    sec("kinds", "Tool calls by kind", kindBars(counts)) +
    sec("tools", "Most used tools", `<ul class="list">${top.map(([t, n]) => `<li><span class="what">${esc(D.tools[t])}</span><span class="when" style="margin-left:auto">${n.toLocaleString()} · ${fmtWork(toolTime.get(t))}</span></li>`).join("")}</ul>`,
      "Each tool's calls, and the time they took, subagents' included") +
    mixerHtml() + failuresHtml(failed, calls, tools) + evidenceHtml() +
    sec("howto", "How to read it", `<p class="meta">Each session is a lane: ▼ marks a prompt, a tick under it each message the agent wrote (taller for its answer), and the ${numWord(KINDS.length)} thin rows below it are the tool calls it led to, one row per kind, as wide as the call took; a red line under a call marks a failure, a dashed line across the lane a compaction of the agent's context, and a red ring on the prompt row an error of the model's API. ` +
    `Click a prompt to open its turn, or a call, a commit, a pull request, a release, a session's name or ${(one => (/^[aeiou]/i.test(one) ? "an " : "a ") + esc(one))(RT.length ? RT[0].one : "resource")}'s to open it here. Drag or scroll sideways to move, ⌘-scroll or pinch to zoom, ⌥-scroll or ↕ for taller rows, drag across the strip above or type dates at the top to pick a range. Drag a lane by its name to move it: ${["groups", "repositories", ...RT.map(t => esc(t.many)), "and sessions with their branches"].join(", ")}; “Order” at the top sorts each group and puts lanes back. Point at a lane's name and click × to hide it; “Hidden” at the top brings it back.</p>`);
  wireSections(); wireMixer();
  panel.querySelectorAll("[data-fs]").forEach(el => el.onclick = () => {
    const [k, v] = el.dataset.fs.split(":"), q = { [k]: +v };
    const same = state.fsel && state.fsel[k] === +v;
    state.fsel = same ? null : q; drawAll(); renderPanel();
    const h = $("fpicked"); if (h) h.scrollIntoView({ block: "start", behavior: "smooth" });
  });
  panel.querySelectorAll("[data-fc]").forEach(li => li.onclick = () => pick("call", +li.dataset.fc, true));
  const clear = $("fclear"); if (clear) clear.onclick = () => { state.fsel = null; drawAll(); renderPanel(); };
}
// The lanes in view side by side, as a mixer's channels: each group's lanes
// shown, busiest first, with their figures in view, a meter, their S and ×.
const MIX_MAX = 10;
function sessionWork(s, a, b) {
  let turns = 0, asked = 0, cost = 0, failed = 0;
  for (const k of sessPrompts[s]) {
    const p = P[k], lo = Math.max(p.t, a), hi = Math.min(wEnd[k], b);
    if (p.t >= a && p.t <= b) cost += p.c || 0;
    if (hi > lo) turns += hi - lo;
  }
  const cs = sessCalls[s];
  for (let j = lowerBound(cs, a - maxDur, i => cS[i]); j < cs.length && cS[cs[j]] <= b; j++) {
    const i = cs[j]; if (cS[i] + cD[i] < a) continue;
    if (cF[i] & 2) failed++;
    const k = cP[i]; if (!(cF[i] & 8) || (cF[i] & 1) || k < 0) continue;
    asked += Math.max(0, Math.min(cS[i] + cD[i], b, wEnd[k]) - Math.max(cS[i], a, P[k].t));
  }
  return { work: Math.max(0, turns - asked), cost, failed };
}
function mixerHtml() {
  const a = view.a, b = view.b, groups = [];
  // A lane a solo leaves out stays, dimmed, for its S to bring back.
  const ss = []; S.forEach((x, i) => { if (shownSession0(i) && x.a <= b && x.b >= a) ss.push(i); });
  groups.push(["sessions", "Sessions", ss.map(i => {
    const w = sessionWork(i, a, b), n = callsIn(sessCalls[i]);
    return { key: "s:" + S[i].id, go: "s", i, name: sessionName(i), level: w.work, figs: [fmtWork(w.work), counted(n, "call"), ...(w.failed ? [`<span class="bad">${w.failed.toLocaleString()} failed</span>`] : []), ...(w.cost ? [fmtUsd(w.cost)] : [])] };
  }), "worktime"]);
  const rs = []; repoNames.forEach((x, r) => { if (shownRepo0(r) && repoBusy(r)) rs.push(r); });
  groups.push(["repos", "Repositories", rs.map(r => {
    const c = (commitsBy[r] || []).filter(i => D.commits[i][0] >= a && D.commits[i][0] <= b).length;
    const prs = (prsBy[r] || []).filter(i => { const x = D.prs[i]; return x.a <= b && (x.m ?? x.c ?? nowRel) >= a; });
    const m = prs.filter(i => D.prs[i].m != null && D.prs[i].m >= a && D.prs[i].m <= b).length;
    const l = (relBy[r] || []).filter(i => D.releases[i].t >= a && D.releases[i].t <= b).length;
    const figs = [...(c ? [counted(c, "commit")] : []), ...(prs.length ? [counted(prs.length, "pull request") + (m ? ` (${m.toLocaleString()} merged)` : "")] : []), ...(l ? [counted(l, "release")] : [])];
    return { key: repoKey(r), go: "g", i: r, name: repoNames[r], level: repoBusy(r), figs };
  }), "activity"]);
  RT.forEach((t, rt) => {
    const its = []; t.items.forEach((it, i) => { if (it.c != null && shownItem0(t, i) && it.c <= b && (it.d ?? it.l ?? it.c) >= a) its.push(i); });
    groups.push([t.key, cap(t.many), its.map(i => {
      const list = t.itemCalls[i], n = callsIn(list);
      let failed = 0; for (let j = lowerBound(list, a - maxDur, x => cS[x]); j < list.length && cS[list[j]] <= b; j++) if ((cF[list[j]] & 2) && cS[list[j]] + cD[list[j]] >= a) failed++;
      return { key: itemKey(t, i), go: "m" + rt, i, name: t.items[i].n, level: n, figs: [counted(n, "call"), ...(failed ? [`<span class="bad">${failed.toLocaleString()} failed</span>`] : [])] };
    }), "calls"]);
  });
  const body = groups.filter(g => g[2].length).map(([g, title, rows, by]) => {
    rows.sort((x, y) => y.level - x.level);
    const top = rows[0].level || 1, [one] = groupNames(g), alt = MAC ? "⌥" : "Alt";
    return `<div class="mixg"><div class="mixh">${esc(title)} · ${rows.length.toLocaleString()} <span class="meta">by ${by}</span></div>` + rows.slice(0, MIX_MAX).map(r => {
      const on = soloed(g) && solo[g].has(r.key), safe = soloSafe.has(r.key);
      return `<div class="mix${soloOn(g, r.key) ? "" : " off"}"><span class="nm click" data-mgo="${r.go}" data-i="${r.i}" title="Open this ${esc(one)}">${esc(r.name)}</span>` +
        `<button class="mb${on ? " on" : ""}${safe ? " safe" : ""}" data-mg="${esc(g)}" data-mk="${esc(r.key)}" title="Solo: show only this ${esc(one)} among the ${esc(groupNames(g)[1])}; ${MAC ? "⌘" : "Ctrl"}-click to add it, ${alt}-click for solo safe">S</button>` +
        `<button class="mb" data-mh="${esc(r.key)}" title="Mute: hide this ${esc(one)}, as its ×; “Hidden” at the top brings it back">×</button>` +
        `<span class="lv"><i style="width:${Math.max(r.level ? 2 : 0, r.level / top * 100)}%"></i></span><span class="fg">${r.figs.join(" · ")}</span></div>`;
    }).join("") + (rows.length > MIX_MAX ? `<p class="meta">And ${(rows.length - MIX_MAX).toLocaleString()} quieter.</p>` : "") + `</div>`;
  }).join("");
  return sec("mixer", "Lanes", body || `<p class="meta">None in view.</p>`, "Each lane in view, as a mixer's channels: its figures in view and a meter against its group's busiest, with its S and ×");
}
function wireMixer() {
  panel.querySelectorAll("[data-mgo]").forEach(el => el.onclick = () => {
    const kind = el.dataset.mgo, i = +el.dataset.i;
    if (kind === "s") pick("session", i); else if (kind[0] === "m") pick("item", i, false, +kind.slice(1)); else goTo(kind, i);
  });
  panel.querySelectorAll("[data-mg]").forEach(el => el.onclick = e => { openGroup(el.dataset.mg); soloClick({ g: el.dataset.mg, key: el.dataset.mk }, e); });
  panel.querySelectorAll("[data-mh]").forEach(el => el.onclick = () => setHiddenMany([el.dataset.mh], true));
}
// What a report found on the machine, each section its own: facts, or a log.
function evidenceHtml() {
  return EVIDENCE.map((x, i) => sec(`ev-${i}`, (x.source ? esc(x.source) + " · " : "") + esc(x.title),
    isLog(x) ? `<div class="text mono">${esc(x.text)}</div>` : `<div class="facts">${x.facts.map(([l, v]) => fact(esc(l), esc(v))).join("")}</div>`)).join("") +
    (leftOut("logs") ? sec("ev-logs", "Logs", `<p class="meta">The logs from the machine are left out of this report.</p>`) : "");
}
// The failed calls in view: how many, why, what came next, which tools, and
// the error messages that repeat. Each can be picked: its calls are outlined on
// the timeline and listed, each opening its turn.
function failuresHtml(failed, calls, tools) {
  if (!failed.length) return sec("failed", "Failed calls", `<p class="meta">None in view.</p>`);
  const byCls = new Map(), byPat = new Map(), byTool = new Map(), moves = NEXT.map(() => [0, 0]);
  let main = 0;
  for (const i of failed) {
    const f = cFail[i];
    if (f >= 0) { byCls.set(fCls[f], (byCls.get(fCls[f]) || 0) + 1); byPat.set(fPat[f], (byPat.get(fPat[f]) || 0) + 1); }
    byTool.set(cT[i], (byTool.get(cT[i]) || 0) + 1);
    if (!(cF[i] & 1)) {
      main++;
      const m = nextMove(i); moves[m][0]++;
      if (m !== 6 && !(cF[cNext[i]] & 2)) moves[m][1]++;
    }
  }
  const q = state.fsel || {};
  const bar = (key, v, label, n, max, tip, color) =>
    `<span class="lbl pick${q[key] === v ? " on" : ""}" data-fs="${esc(key)}:${esc(v)}"${tip ? ` title="${esc(tip)}"` : ""}>${esc(label)}</span>` +
    `<div class="track"><div class="fill" style="width:${n / max * 100}%;background:${color}"></div></div><span class="n">${n.toLocaleString()}</span>`;
  const cls = [...byCls].sort((a, b) => b[1] - a[1]), cmax = Math.max(1, ...cls.map(x => x[1]));
  const mmax = Math.max(1, ...moves.map(x => x[0]));
  const tl = [...byTool].sort((a, b) => b[1] - a[1]).slice(0, 6);
  const pats = [...byPat].sort((a, b) => b[1] - a[1]).slice(0, 8);
  const patTool = p => { const t = new Map(); for (const i of failed) if (cFail[i] >= 0 && fPat[cFail[i]] === p) t.set(cT[i], (t.get(cT[i]) || 0) + 1); return [...t].sort((a, b) => b[1] - a[1])[0][0]; };
  const rescued = moves.reduce((s, [, ok]) => s + ok, 0);
  let html = sec("failed", "Failed calls", `<div class="failhead"><b>${failed.length.toLocaleString()}</b><span class="meta">of ${counted(calls, "call")} · ${(failed.length / Math.max(1, calls) * 100).toFixed(1)}%</span></div>` +
    `<div class="bars wide" style="margin-top:6px">${cls.map(([c, n]) => bar("c", c, FC[c], n, cmax, FAIL_TIPS[FC[c]], colors.critical)).join("")}</div>`) +
    sec("next", "After a failure", `<div class="bars wide">${moves.map(([n, ok], m) => n ? bar("n", m, NEXT[m], n, mmax, m === 6 ? "No further call in the turn" : `${ok} of ${n} then succeeded`, "var(--ink-3)") : "").join("")}</div>` +
    `<p class="meta">${counted(main, "failure")} of the main agent; ${rescued.toLocaleString()} ${noun(rescued, "was", "were")} followed by a call that succeeded.</p>`,
      "What the main agent's next call in the same turn was, after each of its failed calls") +
    sec("failtools", "Failing most", `<ul class="list">${tl.map(([t, n]) => `<li class="click${q.t === t ? " on" : ""}" data-fs="t:${esc(t)}"><span class="what">${esc(D.tools[t])}</span><span class="when" style="margin-left:auto" title="${n} of ${counted(tools.get(t), "call")} failed">${n.toLocaleString()} · ${Math.round(n / tools.get(t) * 100)}%</span></li>`).join("")}</ul>`) +
    sec("coming", "Repeated failures", `<ul class="list">${pats.map(([p, n]) => `<li class="click stack${q.p === p ? " on" : ""}" data-fs="p:${esc(p)}"><div><span class="when">${n.toLocaleString()}×</span><span class="what">${esc(D.tools[patTool(p)])}</span><span class="chip" style="margin-left:auto">${esc(FC[fCls[failed.map(i => cFail[i]).find(f => f >= 0 && fPat[f] === p)]])}</span></div><span class="msg mono">${esc(FPAT[p])}</span></li>`).join("")}</ul>`, "Failed calls that gave the same error message, once names, paths and numbers are taken out of it");
  if (state.fsel) {
    const picked = failed.filter(failMatch), shown = picked.slice(-60).reverse();
    const what = q.c != null ? `: ${esc(FC[q.c])}` : q.p != null ? " with the same message" : q.t != null ? ` of ${esc(D.tools[q.t])}` : `, then: ${esc(NEXT[q.n])}`;
    html += `<h3 id="fpicked">${counted(picked.length, "failed call")}${what} <button class="btn link" id="fclear">clear</button></h3>` +
      `<p class="meta">Outlined on the timeline. Click one to open it.${picked.length > shown.length ? ` The latest ${shown.length} are listed.` : ""}</p>` +
      `<ul class="list">${shown.map(i => `<li class="click stack" data-fc="${i}"><div><span class="when">${fmt(cS[i])}</span><span class="what">${esc(D.tools[cT[i]])} <span class="meta">${esc(sessionName(cSe[i]))}</span></span></div>` +
        (cFail[i] >= 0 ? `<span class="msg mono">${esc(FMSG[fMsg[cFail[i]]].replace(/^<tool_use_error>/, ""))}</span>` : "") + `</li>`).join("")}</ul>`;
  }
  return html;
}
// A turn's messages before its answer, each with its time; a click selects
// one.
const msgsSec = (id, p, tip) => p.mx && p.mx.length ? sec(id, `Messages · ${p.mx.length}`, `<ul class="list">${p.mx.slice(0, 200).map(([off, text]) =>
  `<li class="stack click" data-msg="${esc(off)}" title="Select it on the timeline"><span class="when">${dfSec.format(dateOf(p.t + off))}</span><span class="said">${esc(text)}</span></li>`).join("")}</ul>` +
  (p.mx.length > 200 ? `<p class="meta">The first 200 are listed.</p>` : ""), tip) : "";
// The answer, which a click selects; the subagents a turn told, each opening
// its turn.
const answerText = p => `<div class="text answer go" data-msg="${esc(p.aa?.[0] ?? 0)}" data-ans="1" title="Select it on the timeline">${esc(p.a)}</div>`;
const subsSec = (id, js) => listSec(id, "Subagents", js, j => `<li class="click" data-pk="aprompt:${j}"><span class="when">${dfSec.format(dateOf(AP[j].t))}</span>` +
  `<span class="what">↳ ${esc(agentName(AP[j].g))}${AP[j].x ? ` <span class="meta">${esc(AP[j].x.slice(0, 120))}</span>` : ""}</span></li>`);
// The message selected, on the timeline and in the panel: kind "msg" for
// a turn's, "amsg" for a subagent's.
function wireMsgs(kind, k) {
  panel.querySelectorAll("[data-msg]").forEach(el => el.onclick = () => {
    state.msgSel = { kind, k, off: +el.dataset.msg, ans: el.dataset.ans === "1" };
    markMsg(false);
    const t = (kind === "msg" ? P[k] : AP[k]).t + state.msgSel.off, span = view.b - view.a;
    if (t < view.a || t > view.b) setView(t - span / 2, t + span / 2); else drawAll();
    syncHistory();
  });
  markMsg(state.msgScroll); state.msgScroll = false;
}
function markMsg(scroll) {
  panel.querySelectorAll("[data-msg].on").forEach(el => el.classList.remove("on"));
  const h = state.msgSel; if (!h) return;
  const el = panel.querySelector(h.ans ? '[data-ans="1"]' : `li[data-msg="${h.off}"]`);
  if (el) { el.classList.add("on"); if (scroll) el.scrollIntoView({ block: "nearest" }); }
}
// A turn's calls, the first 80, each opening its call.
function callsSec(id, calls, max = 80) {
  const shown = calls.slice(0, max);
  return shown.length ? sec(id, `Calls${calls.length > shown.length ? ` (first ${shown.length})` : ""}`, `<ul class="list">${shown.map(i =>
    `<li class="click${cFail[i] >= 0 ? " stack" : ""}" data-pk="call:${i}" data-z="1"><div><span class="when">${dfSec.format(dateOf(cS[i]))}</span><span class="what"><i style="display:inline-block;width:8px;height:8px;border-radius:2px;background:${colors.kinds[cK[i]]};opacity:${cF[i] & 1 ? .45 : 1}"></i> ${esc(D.tools[cT[i]])} <span class="meta mono">${esc(D.details[cDe[i]])}</span></span>${cF[i] & 2 ? `<span class="err" style="margin-left:auto">✕</span>` : ""}</div>` +
    (cFail[i] >= 0 ? `<span class="msg mono">${esc(FC[fCls[cFail[i]]])}: ${esc(FMSG[fMsg[cFail[i]]].replace(/^<tool_use_error>/, ""))}</span>` : "") + `</li>`).join("")}</ul>`) : "";
}
function renderPrompt(k) {
  const p = P[k], s = S[p.s], calls = pCalls[k];
  const tools = new Map(), items = RT.map(() => new Map());
  calls.forEach(i => {
    tools.set(cT[i], (tools.get(cT[i]) || 0) + 1);
    RT.forEach((t, rt) => { const m = t.callItem[i]; if (m >= 0) items[rt].set(m, (items[rt].get(m) || 0) + 1); });
  });
  const top = [...tools].sort((a, b) => b[1] - a[1]).slice(0, 10);
  const tk = p.tk || [0, 0, 0, 0, 0];
  const commits = pCommits[k], prs = pPrs[k], turns = turnSteps(k);
  panel.innerHTML =
    `<h2><span class="go" data-pk="session:${esc(p.s)}">${esc(sessionName(p.s))}</span></h2><p class="meta">${esc(D.projects[s.p])}${p.br ? " · " + esc(p.br) : ""} · ${PROMPT_KINDS[p.k]} · ${fmt(p.t)}</p>` +
    `<div class="row"><button class="btn" id="pv" title="The turn before, whatever started it: your prompt, a notification, another session's message (←)"${turns.at <= 0 ? " disabled" : ""}>← Previous</button>` +
    `<button class="btn" id="nx" title="The turn after, whatever started it (→)"${turns.at >= turns.all.length - 1 ? " disabled" : ""}>Next →</button>` +
    `<button class="btn" id="pp" title="Your prompt before, past the notifications and other sessions' messages (⇧←)"${turns.mi <= 0 ? " disabled" : ""}>← Prompt</button>` +
    `<button class="btn" id="np" title="Your prompt after (⇧→)"${turns.mi >= turns.mine.length - 1 ? " disabled" : ""}>Prompt →</button>` +
    `<button class="btn" id="zt">Zoom to turn</button><button class="btn" id="cl" title="Close it (Esc, which clears the other highlights too)">Close</button></div>` +
    `<div class="text">${p.x ? esc(p.x) : leftOut("prompts") ? `<span class="meta">Text left out of this export</span>` : ""}</div>` +
    msgsSec("t-msgs", p, "What the agent wrote before its last call in the turn") +
    sec("t-answer", "Answer", p.a ? answerText(p)
      : `<p class="meta">${leftOut("answers") ? "Left out of this export." : "None: the agent wrote nothing after its last call."}</p>`,
      "What the agent wrote after its last call in the turn") +
    `<div class="facts"><div><span>Turn</span><b>${fmtDur(pEnd[k] - p.t)}</b></div><div><span>Tool calls</span><b>${calls.length.toLocaleString()}</b>${pSide[k] ? ` <span class="meta">(${pSide[k]} by subagents)</span>` : ""}</div>` +
    `<div><span>Failed calls</span><b>${pErr[k]}</b></div><div><span>Model requests</span><b>${esc(tk[4].toLocaleString())}</b></div>` +
    `<div><span>Output tokens</span><b>${fmtN(tk[1])}</b></div><div><span>Input tokens</span><b>${fmtN(tk[0] + tk[3])}</b> <span class="meta">+ ${fmtN(tk[2])} from cache</span></div>` +
    (p.mr && Object.keys(p.mr).length > 1 ? "" : `<div><span>Model</span><b>${esc(p.m || "—")}</b></div>`) + `<div><span>At API prices</span><b>${fmtUsd(p.c || 0)}</b></div>` +
    workFacts(work(p.t, pEnd[k], null, k), pEnd[k] - p.t).join("") + `</div>` +
    sec("t-kinds", "Calls by kind", kindBars(pKinds[k])) +
    (top.length ? sec("t-tools", "Tools", `<ul class="list">${top.map(([t, n]) => `<li><span class="what">${esc(D.tools[t])}</span><span class="when" style="margin-left:auto">${n}</span></li>`).join("")}</ul>`) : "") +
    RT.map((t, rt) => items[rt].size ? sec("t-" + t.key, esc(t.name), `<ul class="list">${[...items[rt]].map(([i, n]) => `<li class="click" data-pk="item:${esc(rt)}:${i}"><span class="what">${esc(t.items[i].n)}</span><span class="when" style="margin-left:auto">${n}</span></li>`).join("")}</ul>`) : "").join("") +
    (commits.length ? sec("t-commits", "Commits", `<ul class="list">${commits.map(i => { const c = D.commits[i]; return `<li class="click" data-pk="commit:${i}"><span class="when mono">${esc(String(c[2]).slice(0, 7))}</span><span class="what" title="${esc(c[3])}">${esc(repoNames[c[1]])}: ${esc(c[3])}</span></li>`; }).join("")}</ul>`) : "") +
    subsSec("t-subs", turnAP[k]) +
    (prs.length ? sec("t-prs", "Pull requests", `<ul class="list">${prs.map(i => { const q = D.prs[i]; return `<li class="click" data-pk="pr:${i}"><span class="what">${webUrl(q.u) ? `<a href="${esc(q.u)}" target="_blank" rel="noopener">${esc(q.r)}${esc(prNum(q))}</a>` : esc(q.r + prNum(q))} ${esc(q.x)}</span></li>`; }).join("")}</ul>`) : "") +
    callsSec("t-calls", calls);
  wireSections();
  $("pv").onclick = () => stepPrompt(-1); $("nx").onclick = () => stepPrompt(1);
  $("pp").onclick = () => stepPrompt(-1, true); $("np").onclick = () => stepPrompt(1, true);
  $("zt").onclick = () => select(k, true); $("cl").onclick = () => { state.sel = -1; drawAll(); renderPanel(); };
  wirePicks(); wireMsgs("msg", k);
}

// ---- Open in the panel ----------------------------------------------------
// A commit, pull request, release, call, session or resource clicked opens a
// view of its own: what the timeline knows of it, a link to it on its forge,
// its turn, and the one before and after it. Its turn stays lit.
const picked = (k, i, rt) => !!state.pick && state.pick.k === k && state.pick.i === i && (rt == null || state.pick.rt === rt);
const forgeOf = u => /^https:\/\/github\.com\//.test(u) ? "GitHub" : "GitLab";
function pickTurn(q) {
  return q.k === "commit" ? D.commits[q.i][5] : q.k === "pr" ? D.prs[q.i].k : q.k === "call" ? cP[q.i]
    : q.k === "aprompt" ? turnAt(AG[AP[q.i].g][0], AP[q.i].t) : -1;
}
function pickExtent(q) {
  if (q.k === "commit") return [D.commits[q.i][0], D.commits[q.i][0]];
  if (q.k === "release") return [D.releases[q.i].t, D.releases[q.i].t];
  if (q.k === "pr") { const p = D.prs[q.i]; return [p.a, p.m ?? p.c ?? nowRel]; }
  if (q.k === "call") return [cS[q.i], cS[q.i] + cD[q.i]];
  if (q.k === "session") return [S[q.i].a, S[q.i].b];
  if (q.k === "aprompt") return [AP[q.i].t, apEnd[q.i]];
  const im = RT[q.rt].items[q.i]; return im.c == null ? [null, null] : [im.c, im.d ?? im.l ?? im.c];
}
// zoom: true brings it to the middle of the view, "out" only when it is out
// of view.
function pick(k, i, zoom, rt) {
  // A subagent's prompt is drawn in its row: its session's rows open.
  const g = k === "aprompt" ? AP[i].g : -1;
  if (g >= 0 && !state.subs.has(S[AG[g][0]].id)) { state.subs.add(S[AG[g][0]].id); relayout(); }
  if (!(k === "aprompt" && state.msgSel && state.msgSel.kind === "amsg" && state.msgSel.k === i)) state.msgSel = null;
  state.pick = rt != null ? { k, rt, i } : { k, i };
  state.sel = pickTurn(state.pick);
  const [a, b] = pickExtent(state.pick);
  if (a != null && (zoom === true || (zoom === "out" && (b < view.a || a > view.b)))) {
    // Its group opens, so that its lane is there to scroll to.
    const group = k === "commit" || k === "pr" || k === "release" ? "repos" : k === "item" ? RT[rt].key : "sessions";
    if (state.shut.has(group) || !state.open[group]) openGroup(group);
    // To the thing exactly, a minute at least.
    setView(a, b);
    const q = state.pick, r = k === "commit" ? D.commits[i][1] : k === "pr" ? prRepo[i] : k === "release" ? repoOf(D.releases[i].r) : -1;
    const s = k === "call" ? cSe[i] : k === "session" ? i : g >= 0 ? AG[g][0] : -1;
    const L = g >= 0 && agentLane[g] >= 0 ? lanes[agentLane[g]] : s >= 0 ? lanes[sessionLane[s]] : lanes.find(L => r >= 0 ? L.type === "repo" && L.r === r : L.type === "item" && L.rt === q.rt && L.i === q.i);
    if (L) wrap.scrollTop = Math.max(0, L.y - 80);
  } else drawAll();
  renderPanel();
}
// The ones Previous and Next go through.
function pickSiblings(q) {
  if (q.k === "commit") return commitsBy[D.commits[q.i][1]] || [];
  if (q.k === "pr") return (prsBy[prRepo[q.i]] || []).slice().sort((x, y) => D.prs[x].a - D.prs[y].a);
  if (q.k === "release") return (relBy[repoOf(D.releases[q.i].r)] || []).slice().sort((x, y) => D.releases[x].t - D.releases[y].t);
  if (q.k === "call") return (cP[q.i] >= 0 ? pCalls[cP[q.i]] : sessCalls[cSe[q.i]]).filter(i => state.side || !(cF[i] & 1) || i === q.i);
  if (q.k === "session") return S.map((_, i) => i).filter(i => shownSession(i) || i === q.i).sort((x, y) => S[x].a - S[y].a);
  if (q.k === "aprompt") return agentPromptsOf[AP[q.i].g];
  const t = RT[q.rt], p = t.items[q.i].p;
  return t.items.map((_, i) => i).filter(i => t.items[i].p === p && t.items[i].c != null).sort((x, y) => t.items[x].c - t.items[y].c);
}
const PICK_STEPS = { commit: "this repository's commits", pr: "this repository's pull requests", release: "this repository's releases",
  call: "this turn's calls", session: "the sessions shown, by start", aprompt: "this subagent's prompts" };
function stepPick(d) {
  const q = state.pick, list = pickSiblings(q), at = list.indexOf(q.i), j = at + d;
  if (at >= 0 && j >= 0 && j < list.length) pick(q.k, list[j], "out", q.rt);
}
const goSession = s => `<span class="go" data-pk="session:${esc(s)}">${esc(sessionName(s))}</span>`;
// The release a commit or a merge went out in.
const relFact = q => { const k = releaseOf(q); return fact("Released in", k >= 0 ? `<span class="go" data-pk="release:${k}">${esc(D.releases[k].g)}</span> <span class="meta">· ${fmtIn(D.releases[k].t)}</span>` : "no release since"); };
// A subagent by the first prompt it was told.
const goAgent = g => agentPromptsOf[g].length ? `<span class="go" data-pk="aprompt:${agentPromptsOf[g][0]}">${esc(agentName(g))}</span>` : esc(agentName(g));
const fact = (label, html) => `<div><span>${label}</span><b>${html}</b></div>`;
const tfact = (label, html, tip) => `<div title="${esc(tip)}"><span>${label}</span><b>${html}</b></div>`;
// What work() found, as facts. A turn's, given its length, leave out what
// its own facts say: its worktime when it is that length, its model when it
// used one.
function workFacts(w, length = null) {
  const turn = length != null;
  const n = w.compactions.length, asked = w.compactions.filter(e => e[2]).length, reasons = new Map();
  w.errors.forEach(e => { const r = apiReason(e[4]); reasons.set(r, (reasons.get(r) || 0) + 1); });
  const models = [...w.models].sort((x, y) => y[1] - x[1]);
  return [
    w.span > 0 && tfact("Session length", fmtWork(w.span), "From each session's first activity to its last, summed over the sessions"),
    (!turn || Math.abs(w.turns - length) >= 1) && tfact("Agent worktime", fmtWork(w.turns), "The turns, each from its prompt to the main agent's last message or the end of its last call, never past the next prompt, less the time it waited for your answers. A wait on a permission prompt is not told apart: it stays in"),
    tfact("In tool calls", fmtWork(w.tools) + (w.turns > 0 ? ` <span class="meta">· ${Math.round(Math.min(1, w.tools / w.turns) * 100)}% of it</span>` : ""),
      "The main agent's calls, less those that wait for your answer: calls that ran at once count once, and a subagent's work is in the call that started it"),
    w.asked > 0 && tfact("Waiting for your answers", fmtWork(w.asked), "The agent's questions to you, and the plans it asked you to approve"),
    (!turn || models.length > 1) && tfact("Models", models.length ? models.map(([m, k]) => `${esc(m)} <span class="meta">· ${counted(k, "request")}</span>`).join("<br>") : "—",
      "The model requests, subagents' included"),
    tfact("Largest context", w.context ? fmtN(w.context) + " tokens" : "—",
      "The most the main agent sent the model at once: its input, with what it read from the cache and wrote to it"),
    tfact("Compactions", n ? `${n.toLocaleString()} <span class="meta">· ${!asked ? "automatic" : asked === n ? "asked for" : `${n - asked} automatic, ${asked} asked for`}</span>` : "None",
      "Claude Code summarised the conversation to free the agent's context, and the agent went on from the summary"),
    tfact("API errors", w.errors.length ? `${w.errors.length.toLocaleString()} <span class="meta">· ${[...reasons].sort((x, y) => y[1] - x[1]).map(([r, k]) => `${esc(r)}${k > 1 ? " ×" + k : ""}`).join(", ")}</span>` : "None",
      "Requests to the model's API that failed, then were retried: the HTTP status, or the connection's error"),
  ].filter(Boolean);
}
// A turn, by its prompt: a click opens it.
function turnCard(k, title = "Its turn") {
  const p = P[k];
  return sec("v-turn", title, `<p class="meta">${PROMPT_KINDS[p.k]} · ${fmt(p.t)} · ${counted(pCalls[k].length, "call")} · ${fmtDur(pEnd[k] - p.t)}</p>` +
    `<div class="text go" data-pk="turn:${k}" title="Open the turn">${p.x ? esc(p.x.slice(0, 600)) + (p.x.length > 600 ? "…" : "") : `<span class="meta">${leftOut("prompts") ? "Text left out of this export" : "No text"}</span>`}</div>`);
}
const commitRow = i => { const c = D.commits[i]; return `<li class="click" data-pk="commit:${i}"><span class="when mono">${esc(String(c[2]).slice(0, 7))}</span><span class="what" title="${esc(c[3])}">${esc(c[3])}</span></li>`; };
const prRow = i => { const p = D.prs[i]; return `<li class="click" data-pk="pr:${i}"><span class="when">${p.m != null ? "merged" : p.c != null ? "closed" : "open"}</span><span class="what">${esc(p.r.split("/").pop())}${esc(prNum(p))} ${esc(p.x)}</span></li>`; };
const listSec = (id, title, list, row, max = 60) => list.length ? sec(id, `${title} · ${list.length.toLocaleString()}`,
  `<ul class="list">${list.slice(0, max).map(row).join("")}</ul>` + (list.length > max ? `<p class="meta">The first ${max} are listed.</p>` : "")) : "";
function renderPick() {
  const q = state.pick, list = pickSiblings(q), j = list.indexOf(q.i), turn = pickTurn(q);
  let title = "", meta = "", link = "", facts = [], body = "";
  if (q.k === "commit") {
    const c = D.commits[q.i], repo = repoNames[c[1]], at = D.commitUrls && Object.prototype.hasOwnProperty.call(D.commitUrls, repo) ? D.commitUrls[repo] : "";
    link = at ? at + c[2] : "";
    title = c[3] ? esc(c[3]) : leftOut("subjects") ? "Message left out of this export" : "No message"; meta = `Commit · ${esc(repo)} · <span class="mono">${esc(c[2])}</span>`;
    facts = [fact("Written", fmtIn(c[0])), c[6] != null && fact("Rewritten", fmtIn(c[6])), fact("Session", c[4] >= 0 ? goSession(c[4]) : "none found"), relFact(q)];
    body = turn >= 0 ? turnCard(turn) : "";
  } else if (q.k === "pr") {
    const p = D.prs[q.i], end = p.m ?? p.c;
    link = p.u;
    title = p.x ? esc(p.x) : leftOut("subjects") ? "Title left out of this export" : "No title"; meta = `${p.gl ? "Merge request" : "Pull request"} · ${esc(p.r)}${esc(prNum(p))}`;
    facts = [fact("Opened", fmtIn(p.a)), fact(p.m != null ? "Merged" : p.c != null ? "Closed" : p.dr ? "Draft" : "Open", end != null ? fmtIn(end) : "still open"),
      fact(end != null ? "Open for" : "Open so far", fmtDur((end ?? nowRel) - p.a)), !p.gl && fact("Lines", `+${esc(p.ad.toLocaleString())} −${esc(p.de.toLocaleString())}`),
      fact("Session", p.s >= 0 ? goSession(p.s) : "none found"), p.m != null && relFact(q)];
    body = turn >= 0 ? turnCard(turn, "The turn that opened it") : "";
  } else if (q.k === "release") {
    const r = D.releases[q.i], { prev, from, commits: held, prs: merged } = releaseParts(q.i);
    link = r.u;
    title = `${esc(r.r.split("/").pop())} ${esc(r.g)}`; meta = `Release · ${esc(r.r)}`;
    facts = [fact("Released", fmtIn(r.t)), r.by && fact("By", esc(r.by)),
      fact("Previous", prev >= 0 ? `<span class="go" data-pk="release:${prev}">${esc(D.releases[prev].g)}</span>` : "none in the data"),
      prev >= 0 && fact("Since then", fmtDur(r.t - from))];
    const since = prev >= 0 ? "since " + esc(D.releases[prev].g) : "before it";
    body = listSec("v-rcommits", "Commits " + since, held.slice().reverse(), commitRow) +
      listSec("v-rprs", "Merged " + since, merged.slice().sort((x, y) => D.prs[y].m - D.prs[x].m), prRow);
  } else if (q.k === "call") {
    const i = q.i, f = cF[i], d = D.details[cDe[i]];
    title = esc(D.tools[cT[i]]); meta = `Tool call · ${esc(KINDS[cK[i]].n)}${f & 1 ? " · by a subagent" : ""}`;
    facts = [fact("Started", dfFullSec.format(dateOf(cS[i]))), fact("Took", f & 4 ? "no result" : fmtDur(cD[i])),
      fact("Session", goSession(cSe[i])), spawnOf[i] >= 0 && fact("Subagent", goAgent(spawnOf[i])),
      ...RT.map((t, rt) => { const m = t.callItem[i], how = t.how[t.callHow[i]];
        return m >= 0 && fact(esc(cap(t.one)), `<span class="go" data-pk="item:${esc(rt)}:${esc(m)}">${esc(t.items[m].n)}</span>${how ? ` <span class="meta">(${esc(how)})</span>` : ""}`); })];
    body = (d ? `<div class="text mono">${esc(d)}</div>` : leftOut("details") ? `<p class="meta">Its details are left out of this export.</p>` : "") +
      (leftOut("depth") ? `<p class="meta">Its arguments and answer are left out of this report.</p>` : "") +
      // The page of all sessions holds no call's arguments: its session's report does.
      (REPORTS ? sec("v-report", "Its arguments and answer", `<p class="meta">Not on this page, which keeps a summary of each call: a command's first line, a file's name, with … where it is cut. Its session's report holds them.</p>` + reportBox(cSe[i])) : "");
    if (D.depth) {
      const args = D.depth.args[i], ans = D.depth.answers[i];
      body += sec("v-args", "Arguments", args == null ? `<p class="meta">None</p>` : `<div class="text mono">${esc(argsText(args))}</div>`) +
        sec("v-answer", "Answer", ans == null ? `<p class="meta">${f & 4 ? "No answer came" : "None"}</p>` :
          ans ? `<div class="text mono">${esc(ans)}</div>` : `<p class="meta">Empty</p>`);
    }
    if (f & 2) {
      const fi = cFail[i], same = fi >= 0 ? fPat.filter(p => p === fPat[fi]).length : 0, m = f & 1 ? -1 : nextMove(i), nx = cNext[i];
      body += sec("v-fail", "Failed", `<p><b style="color:var(--critical)">✕ ${fi >= 0 ? esc(FC[fCls[fi]]) : "Error"}</b>${same > 1 ? ` <span class="meta">· the same error ${same.toLocaleString()} times in the data</span>` : ""}</p>` +
        (fi >= 0 ? `<div class="text mono">${esc(FMSG[fMsg[fi]].replace(/^<tool_use_error>/, "")) || `<span class="meta">Left out of this export</span>`}</div>` : "") +
        (m >= 0 ? `<p class="meta">Then: ${esc(NEXT[m])}${nx >= 0 ? `, <span class="go" data-pk="call:${nx}">${esc(D.tools[cT[nx]])}</span>${cF[nx] & 2 ? ", which failed too" : ""}` : ""}.</p>` : ""));
    }
    body += turn >= 0 ? turnCard(turn) : "";
  } else if (q.k === "aprompt") {
    const p = AP[q.i], g = p.g, c = AG[g][1], calls = apCalls[q.i];
    title = "↳ " + esc(agentName(g)); meta = `Subagent prompt · ${fmt(p.t)}`;
    facts = [fact("Session", goSession(AG[g][0])),
      c >= 0 && fact("Started by", `<span class="go" data-pk="call:${c}">${esc(D.tools[cT[c]])}</span> <span class="meta">· ${fmtIn(cS[c])}</span>`),
      fact("Turn", fmtDur(apEnd[q.i] - p.t)), fact("Tool calls", calls.length.toLocaleString()), fact("Failed calls", calls.filter(i => cF[i] & 2).length.toLocaleString())];
    body = sec("v-aprompt", "Prompt", p.x ? `<div class="text">${esc(p.x)}</div>` : `<p class="meta">${leftOut("prompts") ? "Text left out of this export" : "No text"}</p>`,
      "What the subagent was told: the prompt that started it, or one sent to it after") +
      msgsSec("v-amsgs", p, "What the subagent wrote before its last call in the turn") +
      sec("v-aanswer", "Answer", p.a ? answerText(p)
        : `<p class="meta">${leftOut("answers") ? "Left out of this export." : "None: it wrote nothing after its last call."}</p>`,
        "What the subagent wrote after its last call in the turn") +
      callsSec("v-acalls", calls) + (turn >= 0 ? turnCard(turn, "The session's turn") : "");
  } else if (q.k === "session") {
    const s = S[q.i], ps = sessPrompts[q.i].filter(k => P[k].k < 3), cs = sessCalls[q.i], counts = KINDS.map(() => 0);
    cs.forEach(i => counts[cK[i]]++);
    title = esc(sessionName(q.i)); meta = `Session · ${esc(D.projects[s.p])} · ${esc(s.entry)} · <span class="mono">${esc(s.id)}</span>`;
    facts = [fact("Started", fmtIn(s.a)), fact("Last activity", fmtIn(s.b)), fact("Prompts", ps.length.toLocaleString()), fact("Tool calls", cs.length.toLocaleString()),
      fact("Failed calls", cs.filter(i => cF[i] & 2).length.toLocaleString()), fact("At API prices", fmtUsd(sessPrompts[q.i].reduce((sum, k) => sum + (P[k].c || 0), 0))),
      s.f != null && fact("Branched from", `${goSession(s.f)} <span class="meta">· ${fmtIn(s.ft)}</span>`),
      ...workFacts(work(-Infinity, Infinity, i => i === q.i))];
    const kids = S.map((_, i) => i).filter(i => S[i].f === q.i);
    body = (REPORTS ? sec("v-sreport", "Its report", `<p class="meta">This page keeps a summary of each call. The session's report holds each call's arguments and answer.</p>` + reportBox(q.i)) : "") +
      sec("v-kinds", "Calls by kind", kindBars(counts)) +
      subsSec("v-ssubs", sessAgents[q.i].filter(g => agentPromptsOf[g].length).map(g => agentPromptsOf[g][0])) +
      listSec("v-branches", "Branches", kids, i => `<li class="click" data-pk="session:${i}"><span class="when">${dfDay.format(dateOf(S[i].a))}</span><span class="what">${esc(sessionName(i))}</span></li>`) +
      listSec("v-scommits", "Commits", D.commits.map((c, i) => c[4] === q.i ? i : -1).filter(i => i >= 0), commitRow) +
      listSec("v-sprs", "Pull requests opened", D.prs.map((p, i) => p.s === q.i ? i : -1).filter(i => i >= 0), prRow) +
      listSec("v-prompts", "Prompts", ps, k => `<li class="click" data-pk="turn:${k}"><span class="when">${dfFull.format(dateOf(P[k].t))}</span><span class="what">${P[k].x ? esc(P[k].x.slice(0, 140)) : `<span class="meta">${PROMPT_KINDS[P[k].k]}</span>`}</span></li>`, 80);
  } else {
    const t = RT[q.rt], im = t.items[q.i], cs = t.itemCalls[q.i], hows = t.how.map(() => 0), turns = new Map();
    cs.forEach(i => { hows[t.callHow[i]]++; if (cP[i] >= 0) turns.set(cP[i], (turns.get(cP[i]) || 0) + 1); });
    title = esc(im.n); meta = `${esc(cap(t.one))} · ${esc(D.projects[im.p])}`;
    facts = [im.c == null ? fact("First seen", "named only, never seen to run") : fact("First seen", fmtIn(im.c)),
      im.d != null ? fact("Deleted", fmtIn(im.d)) : im.l != null && fact("Last call", fmtIn(im.l)),
      fact("Calls", cs.length.toLocaleString()), fact("Ran", `${times(im.r.length)}, ${fmtDur(im.r.reduce((s, r) => s + r[1] - r[0], 0))}${im.r.some(r => r[2]) ? " <span class=\"meta\">(last still open)</span>" : ""}`)];
    body = sec("v-how", "How its calls were tied", `<ul class="list">${hows.map((n, h) => n ? `<li><span class="what">${h ? "naming none, " + esc(t.how[h]) : "naming it"}</span><span class="when" style="margin-left:auto">${n.toLocaleString()}</span></li>` : "").join("")}</ul>`) +
      listSec("v-turns", "Turns that called it", [...turns.keys()].sort((x, y) => P[x].t - P[y].t), k => `<li class="click" data-pk="turn:${k}"><span class="when">${dfDay.format(dateOf(P[k].t))}</span><span class="what">${P[k].x ? esc(P[k].x.slice(0, 120)) : esc(sessionName(P[k].s))}</span><span class="when" style="margin-left:auto">${turns.get(k)}</span></li>`) +
      listSec("v-runs", "Runs", im.r.slice().reverse(), r => `<li><span class="when">${dfFull.format(dateOf(r[0]))}</span><span class="what">${fmtDur(r[1] - r[0])}${r[2] ? " · still running" : ""}</span></li>`, 30);
  }
  const step = PICK_STEPS[q.k] || `this project's ${esc(RT[q.rt].many)}`;
  laneSets = [];
  const lanesOf = q.k === "session" ? laneSetHtml("sessions", ["s:" + S[q.i].id], "own")
    : q.k === "item" ? laneSetHtml(RT[q.rt].key, [itemKey(RT[q.rt], q.i)], "own")
    : q.k === "call" ? laneSetHtml("sessions", ["s:" + S[cSe[q.i]].id], "theirs")
    : q.k === "aprompt" ? laneSetHtml("sessions", ["s:" + S[AG[AP[q.i].g][0]].id], "theirs")
    : q.k === "commit" ? laneSetHtml("repos", [repoKey(D.commits[q.i][1])], "theirs")
    : q.k === "pr" ? laneSetHtml("repos", [repoKey(prRepo[q.i])], "theirs")
    : q.k === "release" ? laneSetHtml("repos", [repoKey(repoOf(D.releases[q.i].r))], "theirs") : "";
  panel.innerHTML = `<h2>${title}</h2><p class="meta">${meta}</p>` +
    `<div class="row"><button class="btn" id="pv" title="The one before, among ${step} (←)"${j <= 0 ? " disabled" : ""}>← Previous</button>` +
    `<button class="btn" id="nx" title="The one after, among ${step} (→)"${j < 0 || j >= list.length - 1 ? " disabled" : ""}>Next →</button>` +
    (webUrl(link) ? `<a class="btn" href="${esc(link)}" target="_blank" rel="noopener">${forgeOf(link)} ↗</a>` : "") +
    (turn >= 0 ? `<button class="btn" data-pk="turn:${turn}">Its turn</button>` : "") +
    `<button class="btn" id="zt">Zoom to it</button><button class="btn" id="cl" title="Close it (Esc, which clears the other highlights too)">Close</button></div>` +
    lanesOf + `<div class="facts">${facts.filter(Boolean).join("")}</div>` + body;
  wireSections(); wirePicks(); wireLaneSets(); if (q.k === "aprompt") wireMsgs("amsg", q.i);
  $("pv").onclick = () => stepPick(-1); $("nx").onclick = () => stepPick(1);
  $("zt").onclick = () => pick(q.k, q.i, true, q.rt);
  $("cl").onclick = () => { state.pick = null; state.sel = -1; drawAll(); renderPanel(); };
}
// Anything marked data-pk="kind:i" (or "item:rt:i", "turn:k") opens its view.
// The page of all sessions keeps a summary of each call; its session's
// report, which the command line makes from the transcripts, holds its
// arguments and answer. A report or an export has no command to give.
const REPORTS = !D.depth && !D.span;
// A session id goes into a command the user pastes into a shell: only one
// shaped as the agents write them.
const reportCommand = s => /^[\w-]+$/.test(S[s].id) ? `coding-agent-timeline report --session ${S[s].id} --open` : "";
const reportBox = s => !reportCommand(s) ? "" : `<div class="cmd"><div class="text mono">${esc(reportCommand(s))}</div><button class="btn" data-copy="${esc(reportCommand(s))}">Copy</button></div>` +
  `<p class="meta">Run it in this page's folder: it writes report-${esc(S[s].id)}.html, the session with each call's arguments and answer, and opens it.</p>`;
async function copyText(t) {
  try { await navigator.clipboard.writeText(t); return true; } catch {}
  const ta = document.createElement("textarea"); ta.value = t; ta.style.position = "fixed"; ta.style.opacity = "0";
  document.body.appendChild(ta); ta.select(); let ok = false; try { ok = document.execCommand("copy"); } catch {} ta.remove(); return ok;
}
function wireCopies() {
  panel.querySelectorAll("[data-copy]").forEach(b => b.onclick = async () => {
    const ok = await copyText(b.dataset.copy);
    b.textContent = ok ? "Copied" : "Select it to copy"; setTimeout(() => { b.textContent = "Copy"; }, 1800);
  });
}
function wirePicks() {
  wireCopies();
  panel.querySelectorAll("[data-pk]").forEach(el => el.onclick = e => {
    if (e.target.closest("a")) return;
    const [k, a, b] = el.dataset.pk.split(":"), zoom = el.dataset.z ? true : "out";
    if (k === "turn") return select(+a, pEnd[+a] < view.a || P[+a].t > view.b);
    if (k === "item") return pick("item", +b, zoom, +a);
    pick(k, +a, zoom);
  });
}

// ---- Stats ----------------------------------------------------------------
let statTimer;
function updateStats() {
  clearTimeout(statTimer);
  statTimer = setTimeout(() => {
    let prompts = 0, calls = 0, errs = 0, commits = 0, merged = 0, rel = 0, out = 0, cost = 0;
    const byKind = new Array(PK).fill(0);
    for (const p of P) if (p.t >= view.a && p.t <= view.b && shownSession(p.s)) { if (p.k < 3) prompts++; out += p.tk ? p.tk[1] : 0; cost += p.c || 0; }
    for (let i = lowerBound(cS, view.a, v => v); i < N && cS[i] <= view.b; i++) {
      if (!shownSession(cSe[i])) continue; calls++; if (cK[i] < PK) byKind[cK[i]]++; if (cF[i] & 2) errs++;
    }
    D.commits.forEach(c => { if (c[0] >= view.a && c[0] <= view.b && shownRepo(c[1])) commits++; });
    shownPrs.forEach(p => { if (p.m != null && p.m >= view.a && p.m <= view.b) merged++; });
    D.releases.forEach(r => { if (r.t >= view.a && r.t <= view.b && shownRepo(repoOf(r.r))) rel++; });
    const w = work(view.a, view.b, shownSession);
    $("stats").innerHTML = [[prompts, noun(prompts, "prompt")], [fmtWork(w.turns), "agent worktime", "The turns in view, " + WORK_TIP], [calls, noun(calls, "tool call")], ...KINDS.slice(0, PK).map((k, j) => [byKind[j], esc(k.n) + " " + noun(byKind[j], "call")]), [errs, "failed"], [commits, noun(commits, "commit")], [merged, noun(merged, "PR merged", "PRs merged")], [rel, noun(rel, "release")], [fmtN(out), noun(out, "output token")], [fmtUsd(cost), "at API prices", "What the turns started in view " + COST_TIP + priceTip(w.models.keys())]]
      .map(([v, l, tip]) => `<div class="stat"${tip ? ` title="${esc(tip)}"` : ""}><b>${typeof v === "number" ? v.toLocaleString() : v}</b><span>${l}</span></div>`).join("");
    if (state.sel < 0 && !state.q && !state.pick) renderPanel();
  }, 60);
}

// ---- Hidden lanes ---------------------------------------------------------
const GROUPS = { repos: "Repositories", ...Object.fromEntries(RT.map(t => [t.key, t.name])), sessions: "Sessions" };
const setHidden = (key, hide) => setHiddenMany([key], hide);
function setHiddenMany(keys, hide) {
  for (const key of keys) if (hide) hiddenLanes.add(key); else hiddenLanes.delete(key);
  try { localStorage.setItem(HIDDEN_KEY, JSON.stringify([...hiddenLanes])); } catch {}
  state.gut = -1; state.hover = null; hideTip();
  refilter(); renderHidden();
}
function hiddenName(key) {
  const [kind, rest] = [key[0], key.slice(2)];
  if (kind === "s") { const i = S.findIndex(s => s.id === rest); return ["Session", i >= 0 ? `${sessionName(i)} · ${rest}` : rest]; }
  if (kind === "r") { const r = repoIdx.get(rest); return ["Repository", r != null ? repoNames[r] : rest]; }
  if (kind === "x") { const at = rest.indexOf("/"), t = RT.find(t => t.key === rest.slice(0, at)); return [t ? cap(t.one) : "Item", rest.slice(at + 1)]; }
  return ["Group", GROUPS[rest] || rest];
}
function renderHidden() {
  const n = hiddenLanes.size;
  $("hid").hidden = !n;
  $("hidBtn").textContent = `Hidden · ${n}`;
  if (!n) { $("hidPop").hidden = true; $("hidBtn").setAttribute("aria-expanded", "false"); }
  const keys = [...hiddenLanes].sort();
  $("hidPop").innerHTML = `<ul class="list">${keys.map(k => { const [kind, name] = hiddenName(k);
    return `<li><span class="kind">${esc(kind)}</span><span class="what" title="${esc(name)}">${esc(name)}</span><button class="btn" data-k="${esc(k)}">Show</button></li>`; }).join("")}</ul>` +
    `<div class="row"><button class="btn" id="showAll">Show all</button></div>`;
  $("hidPop").querySelectorAll("[data-k]").forEach(b => b.onclick = () => setHidden(b.dataset.k, false));
  $("showAll").onclick = () => { hiddenLanes.clear(); setHidden("", false); };
}
$("hidBtn").onclick = () => {
  const open = $("hidPop").hidden; $("hidPop").hidden = !open; placePop($("hidPop")); $("hidBtn").setAttribute("aria-expanded", String(open));
};
document.addEventListener("pointerdown", e => {
  if (!$("hidPop").hidden && !$("hid").contains(e.target)) { $("hidPop").hidden = true; $("hidBtn").setAttribute("aria-expanded", "false"); }
  if (!$("expPop").hidden && !$("exp").contains(e.target)) { $("expPop").hidden = true; $("expBtn").setAttribute("aria-expanded", "false"); }
  if (!$("scopePop").hidden && !$("find").contains(e.target)) { $("scopePop").hidden = true; $("scopeBtn").setAttribute("aria-expanded", "false"); }
  if (!$("ordPop").hidden && !$("ord").contains(e.target)) { $("ordPop").hidden = true; $("ordBtn").setAttribute("aria-expanded", "false"); }
  if (!$("locPop").hidden && !$("loc").contains(e.target)) { $("locPop").hidden = true; $("locBtn").setAttribute("aria-expanded", "false"); }
  if (!$("colorPop").hidden && !$("colorPop").contains(e.target)) $("colorPop").hidden = true;
});

// ---- Export ---------------------------------------------------------------
// The view as a page of its own: this page, cloned as it was served, holding
// only the data in range on the lanes shown, re-indexed. Other projects,
// hidden lanes and anything before or after the range are not in the file, so
// they cannot be read from it: what crosses the range's edges is cut at them,
// and times count from its start. Folded groups are kept: they are in view,
// folded; so are subagent calls and notifications, which their toggles only
// draw or not, and the export opens with the same toggles. A plugin left out
// takes its kinds and resources out of the file: its kinds' calls go back to
// the base's kinds, and its resources go with the lane keys, sorts and search
// scopes naming them. The calls' details and failure messages, the base's
// text, stay under the options above.
// A report keeps the calls, their details and failures, and leaves out
// what was written: the prompts, the answers, the titles and branches, and
// each call's arguments and answer.
const exportKeep = REPORT
  ? { prompts: false, answers: false, titles: false, branches: false, subjects: false, details: true, fails: true, search: false, depth: false, logs: false }
  : { prompts: true, answers: true, titles: true, branches: true, subjects: true, details: true, fails: true, search: true, logs: true };
// What there is to keep: a search only with a search, a call's arguments
// and answer only in a report, which holds no commits or pull requests, and
// nothing the data left out already.
const keepable = k => (k !== "search" || state.q) && (k !== "depth" || D.depth) && (k !== "subjects" || !REPORT) &&
  (k !== "logs" || EVIDENCE.some(isLog)) && !leftOut(k);
const keptEvidence = list => exportKeep.logs ? list : list.filter(x => !isLog(x));
let exportCounts = {};
const exportPlugins = Object.fromEntries(PLUGINS.map(([name]) => [name, true]));
function exportData() {
  const A = Math.floor(view.a), B = Math.ceil(view.b), keep = exportKeep;
  const T = t => Math.min(Math.max(t, A), B) - A;
  // A turn's messages in range, in seconds after t.
  const textsIn = (p, t) => p.mx && p.mx.map(([d, x]) => [p.t + d, x]).filter(([x]) => x >= A && x <= B).map(([x, text]) => [x - t, text]);
  const index = (map, list, key, value) => { if (!map.has(key)) { map.set(key, list.length); list.push(value); } return map.get(key); };
  const calls = [];
  for (let i = lowerBound(cS, A - maxDur, v => v); i < N && cS[i] <= B; i++)
    if (cS[i] + cD[i] >= A && shownSession(cSe[i])) calls.push(i);
  const kept = [];
  P.forEach((p, k) => { if (p.t <= B && pEnd[k] >= A && shownSession(p.s)) kept.push(k); });
  const used = new Uint8Array(S.length), turnCost = new Float64Array(S.length);
  calls.forEach(i => { used[cSe[i]] = 1; });
  kept.forEach(k => { used[P[k].s] = 1; turnCost[P[k].s] += P[k].c || 0; });

  const projects = [], projIdx = new Map(), proj = p => index(projIdx, projects, p, D.projects[p]);
  // Sessions keep their order, a branch after the session it came from.
  const sMap = new Int32Array(S.length).fill(-1), sessions = [];
  S.forEach((s, i) => {
    if (!used[i]) return;
    sMap[i] = sessions.length;
    const whole = s.a >= A && s.b <= B;
    const o = { id: s.id, title: keep.titles ? s.title : "Session " + s.id, p: proj(s.p), entry: s.entry,
      a: T(s.a), b: T(s.b), cost: whole ? s.cost : Math.round(turnCost[i] * 100) / 100 };
    if (s.f != null && sMap[s.f] >= 0) { o.f = sMap[s.f]; o.ft = T(s.ft); o.d = (sessions[o.f].d || 0) + 1; }
    sessions.push(o);
  });
  const pMap = new Int32Array(P.length).fill(-1);
  exportCounts = { answers: kept.filter(k => P[k].a).length, branches: new Set(kept.map(k => P[k].br).filter(Boolean)).size,
    depth: D.depth ? calls.filter(i => D.depth.args[i] != null || D.depth.answers[i] != null).length : 0,
    logs: EVIDENCE.filter(isLog).length };
  const prompts = kept.map((k, n) => {
    pMap[k] = n; const p = P[k], t = Math.max(p.t, A);
    // The agent's messages, in seconds after the prompt, those in range.
    const at = list => list && list.map(d => p.t + d).filter(x => x >= A && x <= B).map(x => x - t);
    return { s: sMap[p.s], t: T(p.t), e: T(p.e ?? p.t), k: p.k, x: keep.prompts ? p.x : "", a: keep.answers ? p.a : undefined, am: at(p.am), aa: at(p.aa),
      mx: keep.answers ? textsIn(p, t) : undefined,
      br: keep.branches ? p.br : "", tk: p.tk, m: p.m, c: p.c, mr: p.mr, cx: p.cx };
  });
  const cMap = new Int32Array(N).fill(-1);
  calls.forEach((i, n) => { cMap[i] = n; });
  // Calls; dropped texts keep their distinct indices, so that the same call
  // made again still reads as the same.
  const tools = [], tIdx = new Map(), details = [""], dIdx = new Map([[0, 0]]);
  const flat = [], fails = [], pats = [], patIdx = new Map(), msgs = [], msgIdx = new Map();
  calls.forEach((i, n) => {
    flat.push(T(cS[i]), Math.round((Math.min(cS[i] + cD[i], B) - Math.max(cS[i], A)) * 10), D.calls[i * 8 + 2], sMap[cSe[i]], cF[i], index(tIdx, tools, cT[i], D.tools[cT[i]]),
      index(dIdx, details, cDe[i], keep.details ? D.details[cDe[i]] : ""), cP[i] >= 0 ? pMap[cP[i]] : -1);
    const f = cFail[i];
    if (f >= 0) fails.push(n, fCls[f], index(patIdx, pats, fPat[f], keep.fails ? FPAT[fPat[f]] : ""),
      index(msgIdx, msgs, fMsg[f], keep.fails ? FMSG[fMsg[f]] : ""));
  });
  const events = list => list.filter(e => e[0] >= A && e[0] <= B && sMap[e[1]] >= 0).map(([t, s, ...rest]) => [T(t), sMap[s], ...rest]);
  // The subagents of the calls kept, and the call that started each, if kept.
  const gMap = new Int32Array(AG.length).fill(-1), agents = [];
  const callAgents = calls.map(i => {
    const g = cA[i]; if (g < 0) return 0;
    if (gMap[g] < 0) { gMap[g] = agents.length; agents.push([sMap[AG[g][0]], AG[g][1] >= 0 ? cMap[AG[g][1]] : -1]); }
    return gMap[g] + 1;
  });
  // Their prompts in range, the texts as kept.
  const apMap = new Int32Array(AP.length).fill(-1), agentPrompts = [];
  AP.forEach((p, j) => {
    if (gMap[p.g] < 0 || p.t > B || apEnd[j] < A) return;
    const t = Math.max(p.t, A), at = list => list && list.map(d => p.t + d).filter(x => x >= A && x <= B).map(x => x - t);
    apMap[j] = agentPrompts.length;
    agentPrompts.push({ g: gMap[p.g], t: T(p.t), x: keep.prompts ? p.x : "", a: keep.answers ? p.a : undefined, am: at(p.am), aa: at(p.aa),
      mx: keep.answers ? textsIn(p, t) : undefined });
  });
  const repos = [], rIdx = new Map(), commits = [], kMap = new Map();
  D.commits.forEach((c, i) => {
    if (c[0] < A || c[0] > B || !shownRepo(c[1])) return;
    kMap.set(i, commits.length);
    commits.push([T(c[0]), index(rIdx, repos, c[1], repoNames[c[1]]), c[2], keep.subjects ? c[3] : "", c[4] >= 0 ? sMap[c[4]] : -1, c[5] >= 0 ? pMap[c[5]] : -1,
      ...(c[6] != null && c[6] >= A && c[6] <= B ? [T(c[6])] : [])]);
  });
  const prs = [], qMap = new Map();
  D.prs.forEach((p, i) => {
    if (p.a > B || (p.m ?? p.c ?? nowRel) < A || !shownRepo(prRepo[i])) return;
    qMap.set(i, prs.length);
    // As it stood at the range's end.
    const m = p.m != null && p.m <= B ? T(p.m) : null, c = p.c != null && p.c <= B ? T(p.c) : null;
    prs.push({ ...p, x: keep.subjects ? p.x : "", a: T(p.a), m, c, st: m != null ? "MERGED" : c != null ? "CLOSED" : "OPEN",
      s: p.s >= 0 ? sMap[p.s] : -1, k: p.k >= 0 ? pMap[p.k] : -1 });
  });
  const releases = [], lMap = new Map();
  D.releases.forEach((r, i) => { if (r.t >= A && r.t <= B && shownRepo(repoOf(r.r))) { lMap.set(i, releases.length); releases.push({ ...r, t: T(r.t) }); } });
  // The plugins kept: their kinds' calls and their resources in range on the
  // lanes shown, re-indexed.
  const plugins = {}, dropped = new Set(RT.filter(t => !exportPlugins[t.plugin]).map(t => t.key));
  const q = state.pick;
  let pickOut = !q ? null : q.k === "item" ? null : { k: q.k, i: (q.k === "commit" ? kMap.get(q.i) : q.k === "pr" ? qMap.get(q.i)
    : q.k === "release" ? lMap.get(q.i) : q.k === "call" ? cMap[q.i] : q.k === "aprompt" ? apMap[q.i] : sMap[q.i]) ?? -1 };
  if (pickOut && pickOut.i < 0) pickOut = null;
  let rtOut = 0;
  PLUGINS.forEach(([name, p]) => {
    if (!exportPlugins[name]) return;
    plugins[name] = { label: p.label,
      kinds: (p.kinds || []).map(k => ({ n: k.n, c: k.c, calls: k.calls.map(i => cMap[i]).filter(n => n >= 0) })),
      resources: RT.filter(t => t.plugin === name).map(t => {
        const iMap = new Int32Array(t.items.length).fill(-1), items = [], tied = [];
        t.items.forEach((it, i) => {
          if (it.c == null || !shownItem(t, i) || it.c > B || (it.d ?? it.l ?? it.c) < A) return;
          iMap[i] = items.length;
          // Its dates, like its runs, go no further than the range.
          items.push({ n: it.n, p: proj(it.p), c: T(it.c), d: it.d != null && it.d <= B ? T(it.d) : null,
            l: it.l != null && it.l >= A ? T(it.l) : null,
            r: it.r.filter(r => r[0] <= B && r[1] >= A).map(r => [T(r[0]), T(r[1]), ...r.slice(2)]) });
        });
        if (q && q.k === "item" && RT[q.rt] === t && iMap[q.i] >= 0) pickOut = { k: "item", rt: rtOut, i: iMap[q.i] };
        rtOut++;
        for (let j = 0; j < t.tied.length; j += 3) {
          const c = cMap[t.tied[j]], m = iMap[t.tied[j + 1]];
          if (c >= 0 && m >= 0) tied.push(c, m, t.tied[j + 2]);
        }
        return { key: t.key, name: t.name, one: t.one, many: t.many, how: t.how, items, calls: tied };
      }) };
  });
  return { v: 2, t0: D.t0 + A, kinds: D.kinds, projects, sessions, prompts, tools, details, calls: flat, agents, callAgents, agentPrompts,
    failClasses: D.failClasses, fails, failPats: pats, failMsgs: msgs, compactions: events(COMPACTIONS), apiErrors: events(API_ERRORS),
    repos, commits, prs, releases, plugins,
    repoProjects: repos.map(n => [...repoProj[repoOf(n)]].filter(p => projIdx.has(p)).map(p => projIdx.get(p))),
    commitUrls: Object.fromEntries(repos.filter(n => D.commitUrls?.[n]).map(n => [n, D.commitUrls[n]])),
    ...(REPORT && { report: 1 }), ...(D.evidence && { evidence: keptEvidence(D.evidence) }), ...(D.prices && { prices: D.prices }),
    ...(D.depth && keep.depth && { depth: { args: calls.map(i => D.depth.args[i]), answers: calls.map(i => D.depth.answers[i]) } }),
    span: [0, B - A], id: Math.random().toString(36).slice(2, 10),
    left: Object.keys(EXPORT_KEEP).filter(k => leftOut(k) || (keepable(k) && !keep[k])),
    init: { side: state.side, notes: state.notes, q: keep.search ? state.q : "", scope: exportScope(dropped),
      order: exportOrder(projects, sessions, repos, prs, releases, plugins, dropped), sel: state.sel >= 0 ? pMap[state.sel] : -1, pick: pickOut,
      open: Object.fromEntries(Object.entries(state.open).filter(([k]) => !dropped.has(k))), shut: [...state.shut].filter(k => !dropped.has(k)),
      subs: sessions.map(o => o.id).filter(id => state.subs.has(id)), marks: [...hiddenMarks],
      markers: markers.filter(m => m.t >= A + T0 && m.t <= B + T0), heights: laneScale, colors: laneColors, soloSafe: [...soloSafe] } };
}
// The search scope without the resources left out; everything when it held
// only those.
function exportScope(dropped) {
  const kept = [...state.scope].filter(k => !dropped.has(k));
  return kept.length || !state.scope.size ? kept : Object.keys(SCOPES).filter(k => !dropped.has(k));
}
// The lane order, for the export's lanes only: the others' keys would name
// them, and so would the sorts of the resources left out.
function exportOrder(projects, sessions, repos, prs, releases, plugins, dropped) {
  const types = Object.values(plugins).flatMap(p => p.resources);
  const keep = new Set(["g:repos", "g:sessions", ...sessions.map(s => "s:" + s.id),
    ...[...repos, ...prs.map(p => p.r), ...releases.map(r => r.r)].map(r => "r:" + r.toLowerCase()),
    ...types.flatMap(t => ["g:" + t.key, ...t.items.map(it => "x:" + t.key + "/" + projects[it.p] + "/" + it.n)])]);
  const kinds = new Set(Object.keys(SORTS).filter(k => !dropped.has(k)));
  return Object.fromEntries(Object.entries(order).filter(([kind]) => kind === "groups" || kind === "sort" || kinds.has(kind)).map(([kind, v]) =>
    [kind, Array.isArray(v) ? v.filter(k => keep.has(k)) : Object.fromEntries(Object.entries(v).filter(([k]) => kinds.has(k)))]));
}
async function exportHtml(data) {
  const doc = SKELETON.cloneNode(true);
  doc.querySelector("#data").textContent = await pack(JSON.stringify(data));
  return "<!doctype html>\n" + doc.outerHTML;
}
const fmtSize = n => n < 1e6 ? `${Math.max(1, Math.round(n / 1e3)).toLocaleString()} KB` : `${(n / 1e6).toFixed(n < 1e7 ? 1 : 0)} MB`;
// The file the dialog's choices make, packed while the dialog shows; the
// latest choices win.
let exportFile = null;
const exportName = () => { const st = t => toInput(t).replace(/[-:]/g, "").replace("T", "-");
  return `${REPORT ? "report-" + S[0].id : "timeline"}-${st(view.a)}-${st(view.b)}.html`; };
// The marks the report command leaves where it blanked a string, as
// lib/redact.ts's BLANKED.
const BLANKED = /\[redacted (?:secret|email|user|host)\]/g;
function renderExport() {
  const d = exportData(), n = d.calls.length / 8, file = exportFile = exportHtml(d).then(html => ({ html, name: exportName() }));
  const count = (v, w) => `<li><span class="what">${esc(w)}</span><span class="when" style="margin-left:auto">${v.toLocaleString()}</span></li>`;
  const texts = { prompts: d.prompts.filter(p => p.k < 3).length, answers: exportCounts.answers, titles: d.sessions.length,
    branches: exportCounts.branches, subjects: d.commits.length + d.prs.length, details: d.details.length - 1, fails: d.failMsgs.length,
    search: "“" + state.q + "”", depth: exportCounts.depth, logs: exportCounts.logs };
  const blanked = REPORT ? (JSON.stringify(d).match(BLANKED) || []).length : 0;
  $("expPop").innerHTML = (REPORT
    ? `<p class="note">The report to send: this session from ${esc(fmt(view.a))} to ${esc(fmt(view.b))}, its calls, their tools, times and failures, and what you tick below. Anything else is not in the file.</p>` +
      `<p class="note warn">A report is for the maintainers you send it to, never for a public issue, a gist or a paste service. Tick a part only if you would let them read it. The home folder reads ~, and ${blanked ? blanked.toLocaleString() + " string" + (blanked === 1 ? " shaped like a secret, an email or a name is" : "s shaped like secrets, emails or names are") : "strings shaped like secrets, emails or names are"} blanked: a best effort, so preview it before you send it.</p>`
    : `<p class="note">A page of its own, the same timeline holding only what this view shows: ${esc(fmt(view.a))} – ${esc(fmt(view.b))}, the lanes shown${state.project >= 0 ? ", " + esc(D.projects[state.project]) : ""}. Anything else is not in the file. The names of projects, repositories and resources, release tags and commit hashes are always in it.</p>`) +
    // A report holds one session, and no commits, pull requests or releases.
    `<ul class="list">${REPORT ? "" : count(d.sessions.length, "Sessions")}${count(d.prompts.length, "Prompts")}${count(n, "Tool calls")}` +
    `${REPORT ? "" : count(d.commits.length, "Commits") + count(d.prs.length, "Pull requests") + count(d.releases.length, "Releases")}` +
    `${Object.values(d.plugins).flatMap(p => p.resources).map(t => count(t.items.length, t.name)).join("")}</ul>` +
    `<p class="note">Projects: ${d.projects.map(esc).join(", ") || "none"}${d.repos.length || d.prs.length ? ` · Repositories: ${[...new Set([...d.repos, ...d.prs.map(p => p.r), ...d.releases.map(r => r.r)])].map(r => esc(r.split("/").pop())).join(", ")}` : ""}</p>` +
    `<fieldset><legend>Keep</legend>${Object.entries(EXPORT_KEEP).filter(([k]) => keepable(k) && (!REPORT || texts[k])).map(([k, label]) =>
      `<label><input type="checkbox" data-keep="${k}"${exportKeep[k] ? " checked" : ""}> ${esc(label)} <span class="note">· ${esc(texts[k].toLocaleString())}</span></label>`).join("")}</fieldset>` +
    (PLUGINS.length ? `<fieldset><legend title="A plugin left out takes its kinds and resources out of the file. Its calls stay, under the base's kinds, with their details and failure messages unless left out above.">Plugins</legend>${PLUGINS.map(([name, p]) =>
      `<label><input type="checkbox" data-plugin="${esc(name)}"${exportPlugins[name] ? " checked" : ""}> ${esc(p.label || name)} <span class="note">· ${
        esc([...(p.kinds || []).map(k => k.n + " calls"), ...(p.resources || []).map(t => t.name)].join(", "))}</span></label>`).join("")}</fieldset>` : "") +
    `<div class="row"><button class="btn" id="expPreview">Preview</button><button class="btn" id="expSave">Save…</button>` +
    `<span class="note" id="expSize" style="margin-left:auto;align-self:center">…</span></div>`;
  file.then(f => { if (file === exportFile && $("expSize")) $("expSize").textContent = fmtSize(f.html.length); });
  $("expPop").querySelectorAll("[data-keep]").forEach(b => b.onchange = () => { exportKeep[b.dataset.keep] = b.checked; renderExport(); });
  $("expPop").querySelectorAll("[data-plugin]").forEach(b => b.onchange = () => { exportPlugins[b.dataset.plugin] = b.checked; renderExport(); });
  $("expPreview").onclick = previewExport;
  $("expSave").onclick = () => file.then(f => saveExport(f.html, f.name));
}
// The export in a frame over the page, as someone opening the file sees it.
async function previewExport() {
  const data = exportData(), name = exportName(), html = await exportHtml(data);
  $("expPop").hidden = true; $("expBtn").setAttribute("aria-expanded", "false");
  const box = document.createElement("div"); box.className = "expView";
  box.innerHTML = `<div class="bar"><b>Preview of the export</b><span class="note">${esc(name)} · ${fmtSize(html.length)}</span>` +
    `<button class="btn" data-a="save">Save…</button><button class="btn" data-a="close">Close</button></div>`;
  const frame = document.createElement("iframe"); frame.title = "Preview of the export"; frame.srcdoc = html;
  box.append(frame); document.body.append(box);
  box.querySelector('[data-a="save"]').onclick = () => saveExport(html, name);
  // The frame shares this page's storage: what it kept goes with it.
  box.querySelector('[data-a="close"]').onclick = () => {
    box.remove();
    try { for (const k of ["order", "hidden", "scopeOff"]) localStorage.removeItem(`usage-timeline.export.${k}.${data.id}`); } catch {}
  };
}
async function saveExport(html, name) {
  if (window.showSaveFilePicker) {
    try {
      const h = await showSaveFilePicker({ suggestedName: name, types: [{ description: "Web page", accept: { "text/html": [".html"] } }] });
      const w = await h.createWritable(); await w.write(html); await w.close(); return;
    } catch (e) { if (e.name === "AbortError") return; }
  }
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([html], { type: "text/html" })); a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 60000);
}
$("expBtn").onclick = () => {
  const open = $("expPop").hidden; $("expPop").hidden = !open; placePop($("expPop")); $("expBtn").setAttribute("aria-expanded", String(open));
  if (open) renderExport();
};

// ---- Exact range ----------------------------------------------------------
const pad2 = n => String(n).padStart(2, "0");
const toInput = t => { const d = dateOf(t); return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}T${pad2(d.getHours())}:${pad2(d.getMinutes())}`; };
const fromInput = v => { const ms = v ? new Date(v).getTime() : NaN; return isNaN(ms) ? null : ms / 1000 - T0; };
function syncRange() {
  for (const [id, t] of [["from", view.a], ["to", view.b]]) {
    const el = $(id); if (document.activeElement !== el) { el.value = toInput(t); el.removeAttribute("aria-invalid"); }
  }
}
function applyRange() {
  const a = fromInput($("from").value), b = fromInput($("to").value), bad = a == null || b == null || b - a < 60;
  $("from").setAttribute("aria-invalid", String(bad)); $("to").setAttribute("aria-invalid", String(bad));
  if (!bad && (Math.abs(a - view.a) > 30 || Math.abs(b - view.b) > 30)) setView(a, b);
}
for (const id of ["from", "to"]) {
  $(id).addEventListener("change", applyRange);
  $(id).addEventListener("keydown", e => { if (e.key === "Enter") { applyRange(); e.target.blur(); } });
  $(id).addEventListener("blur", syncRange);
}

// ---- Selection history ------------------------------------------------------
// Each selection is an entry of the browser's history, the page's address
// unchanged: its back and forward, and ‹ › beside the title, go through them,
// bringing what they go to into view when it is out of it. An entry names the
// build it was made in: after a reload, one of another build is left alone,
// its numbers pointing at other things. An export's preview, in a frame of
// the page, keeps none, its entries would mix with the page's.
const HIST = window.parent === window, BUILD = `${D.built || ""}|${D.id || ""}`;
// What each entry selected, by number, and the last one: the tab keeps them
// through a reload, for the buttons' tooltips and for forward.
let { trail, histTop } = (() => { try { const v = JSON.parse(sessionStorage.getItem("usage-timeline.trail") || "{}"); if (v.b === BUILD && Array.isArray(v.trail)) return { trail: v.trail, histTop: +v.top || 0 }; } catch {} return { trail: [], histTop: 0 }; })();
let restoring = false;
const keepTrail = () => { try { sessionStorage.setItem("usage-timeline.trail", JSON.stringify({ b: BUILD, top: histTop, trail })); } catch {} };
const selNow = () => ({ sel: state.sel, pick: state.pick, msg: state.msgSel && { kind: state.msgSel.kind, k: state.msgSel.k, off: state.msgSel.off, ans: !!state.msgSel.ans } });
const selKey = s => JSON.stringify([s.sel ?? -1, s.pick ?? null, s.msg ? [s.msg.kind, s.msg.k, s.msg.off, !!s.msg.ans] : null]);
const ours = s => !!s && s.tl === 1 && s.b === BUILD;
const selName = () => state.msgSel ? `a message of “${panelName()}”` : state.pick || state.sel >= 0 ? `“${panelName()}”` : "nothing selected";
function syncHistory() {
  if (!HIST || restoring) return;
  const cur = history.state, now = selNow();
  if (ours(cur) && selKey(cur) === selKey(now)) { if (trail[cur.n] == null) { trail[cur.n] = selName(); keepTrail(); } return updateHistory(); }
  const n = ours(cur) ? cur.n + 1 : 0, entry = { tl: 1, b: BUILD, n, ...now };
  try { if (n) history.pushState(entry, ""); else history.replaceState(entry, ""); } catch { return; }
  histTop = n; trail.length = n; trail[n] = selName(); keepTrail();
  updateHistory();
}
const BACK_KEYS = MAC ? ["⌘[", "⌘]"] : ["Alt+←", "Alt+→"];
function updateHistory() {
  const n = HIST && ours(history.state) ? history.state.n : 0, back = $("back"), fwd = $("fwd");
  back.disabled = n <= 0; fwd.disabled = !HIST || n >= histTop;
  back.title = n > 0 ? `Back to ${trail[n - 1] ?? "what was selected before"} (${BACK_KEYS[0]})` : "Back: nothing was selected before";
  fwd.title = !fwd.disabled ? `Forward to ${trail[n + 1] ?? "what was selected next"} (${BACK_KEYS[1]})` : "Forward: nothing to go forward to";
}
function restoreSel(s) {
  restoring = true;
  try {
    state.msgSel = s.msg; state.msgScroll = !!s.msg;
    if (s.pick) pick(s.pick.k, s.pick.i, "out", s.pick.rt);
    else if (s.sel >= 0 && P[s.sel]) select(s.sel, !(P[s.sel].t >= view.a && P[s.sel].t <= view.b));
    else { state.sel = -1; state.pick = null; state.msgSel = null; drawAll(); renderPanel(); }
  } finally { restoring = false; }
  histTop = Math.max(histTop, s.n); trail[s.n] ??= selName(); keepTrail();
  updateHistory();
}
addEventListener("popstate", e => { if (HIST && ours(e.state)) restoreSel(e.state); else updateHistory(); });
$("back").onclick = () => history.back();
$("fwd").onclick = () => history.forward();

// ---- Folds -------------------------------------------------------------------
// The panel folds away, its button left on the timeline's right edge, naming
// what is open in it; the header folds into its title. The page keeps both.
const folds = (() => { try { const v = JSON.parse(localStorage.getItem("usage-timeline.folds") || "{}"); return { panel: v.panel === true, top: v.top === true }; } catch { return { panel: false, top: false }; } })();
function foldTip() {
  const b = $("foldPanel"), name = panelName();
  b.title = folds.panel ? `Unfold the panel${name ? `, open on “${name}”` : ""}` : "Fold the panel, giving its room to the timeline";
}
// The panel's fold sits in its corner while it is open, at the end of the
// timeline's axis while it is folded, clear of a scrollbar that takes room.
function placeFold() {
  const b = $("foldPanel"), home = folds.panel ? document.querySelector(".tl-box") : $("panelBox");
  if (b.parentNode !== home) home.appendChild(b);
  const box = folds.panel ? wrap : panel;
  b.style.right = (box.offsetWidth - box.clientWidth - box.clientLeft + (folds.panel ? 4 : 8)) + "px";
  b.style.top = folds.panel ? "3px" : "8px";
}
function applyFolds() {
  document.querySelector("main").classList.toggle("panel-folded", folds.panel);
  const b = $("foldPanel"); placeFold(); b.textContent = folds.panel ? "«" : "»";
  b.setAttribute("aria-expanded", String(!folds.panel)); b.setAttribute("aria-label", folds.panel ? "Unfold the panel" : "Fold the panel"); foldTip();
  document.body.classList.toggle("top-folded", folds.top);
  const t = $("foldTop"), tip = folds.top ? "Unfold the header: the controls, the counts, the legend and the overview" : "Fold the header: the controls, the counts, the legend and the overview";
  t.setAttribute("aria-expanded", String(!folds.top)); t.title = tip; t.setAttribute("aria-label", folds.top ? "Unfold the header" : "Fold the header");
}
function setFold(k, v) {
  folds[k] = v; applyFolds();
  try { localStorage.setItem("usage-timeline.folds", JSON.stringify(folds)); } catch {}
}
$("foldPanel").onclick = () => setFold("panel", !folds.panel);
$("foldTop").onclick = () => setFold("top", !folds.top);
applyFolds();

buildRunning();
buildPrSteps();
buildOverview();
relayout();
renderHidden();
// A reload goes back to the entry it was on, after the default view is set.
const reloaded = HIST && ours(history.state);
restoring = reloaded; renderPanel(); restoring = false;
document.querySelector(`#presets button[data-span="${D.span ? "all" : "604800"}"]`).setAttribute("aria-pressed", "true");
if (reloaded) restoreSel(history.state);
keepRange(); renderLocations();
