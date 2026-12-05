// The page: its modules, run once each in this order as it opens, then its
// first draw. A module's `let` is set only in that module, by a setter of its
// own when another module needs to.

import { AG, AP, API_ERRORS, COMPACTIONS, D, EVIDENCE, EXPORT_KEEP, FAIL_TIPS, FC, FMSG, FPAT, KINDS, N, NEXT, P, PK, PLUGINS, PROMPT_KINDS, REPORT, RT, S, SKELETON, T0, agentName, agentPromptsOf, apCalls, apEnd, apKind, cA, cD, cDe, cF, cFail, cK, cNext, cP, cS, cSe, cT, cap, commitsBy, counted, dataStart, fCls, fMsg, fPat, isLog, kindMark, leftOut, maxDur, nextMove, noun, nowRel, numWord, pCalls, pCommits, pEnd, pErr, pKinds, pPrs, pSide, pack, prRepo, prsBy, relBy, repoIdx, repoNames, repoOf, repoProj, sessAgents, sessCalls, sessPrompts, spawnOf, times, turnAP, turnAt, wEnd, work } from "./data.ts";
import { COST_TIP, WORK_TIP, dateOf, dfDay, dfFull, dfFullSec, dfSec, esc, fmt, fmtDur, fmtIn, fmtN, fmtUsd, fmtWork, lowerBound, prNum, priceTip, webUrl } from "./format.ts";
import { MARKS_KEY, SCOPES, SCOPE_KEY, colors, failMatch, hiddenMarks, markOn, setMark, state, view } from "./state.ts";
import { allScopes, scopeLabel, search, sessionName } from "./search.ts";
import { $, panel, projSel, wrap } from "./dom.ts";
import { agentLane, buildPrSteps, laneScale, lanes, relayout, sessionLane, shownPrs, vzoom } from "./layout.ts";
import { markers, renderLocations } from "./markers.ts";
import "./playback.ts";
import "./align.ts";
import { keepRange } from "./zoom.ts";
import "./keys.ts";
import { HIDDEN_KEY, MAC, SORTS, buildRunning, callsIn, hiddenLanes, itemKey, order, repoBusy, repoKey, repoLast, resetSoloPick, shownItem, shownItem0, shownRepo, shownRepo0, shownSession, shownSession0, solo, soloAnchor, soloClick, soloOn, soloSafe, soloed } from "./lanes.ts";
import { drawAll, groupNames, laneColors, openGroup, releaseOf, releaseParts, updateClear } from "./draw.ts";
import { buildOverview } from "./overview.ts";
import { setView, zoomAt } from "./pointer.ts";
import "./hit.ts";
import { apiReason, hideTip, select, stepPrompt, turnSteps } from "./hover.ts";

// ---- Controls -------------------------------------------------------------
// A pop-up opens leftwards from its button, rightwards where that would leave the screen.
export function placePop(pop) {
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
$("side").checked = state.side;
$("notes").checked = state.notes;
$("q").value = state.q;
projSel.innerHTML = `<option value="-1">All projects</option>` +
  D.projects.map((p, i) => [p, i]).sort((x, y) => x[0].localeCompare(y[0])).map(([p, i]) => `<option value="${i}">${esc(p)}</option>`).join("");
projSel.onchange = () => { state.project = +projSel.value; refilter(); };
export function refilter() { buildRunning(); buildPrSteps(); buildOverview(); relayout(); renderPanel(); }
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
export const CTX_MAX = P.reduce((m, p) => Math.max(m, p.cx || 0), 0);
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
export function renderLegend() {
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

// ---- Panel ----------------------------------------------------------------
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
export function revealRepo(r) {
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
export let laneSets = [];
export function clearLaneSets() {
  laneSets = [];
}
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
    resetSoloPick();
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
export function renderPanel() {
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
export function sessionWork(s, a, b) {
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
export const picked = (k, i, rt) => !!state.pick && state.pick.k === k && state.pick.i === i && (rt == null || state.pick.rt === rt);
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
export function pick(k, i, zoom, rt) {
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
export function stepPick(d) {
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
  clearLaneSets();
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
export const REPORTS = !D.depth && !D.span;
// A session id goes into a command the user pastes into a shell: only one
// shaped as the agents write them.
export const reportCommand = s => /^[\w-]+$/.test(S[s].id) ? `coding-agent-timeline report --session ${S[s].id} --open` : "";
const reportBox = s => !reportCommand(s) ? "" : `<div class="cmd"><div class="text mono">${esc(reportCommand(s))}</div><button class="btn" data-copy="${esc(reportCommand(s))}">Copy</button></div>` +
  `<p class="meta">Run it in this page's folder: it writes report-${esc(S[s].id)}.html, the session with each call's arguments and answer, and opens it.</p>`;
export async function copyText(t) {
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
export function updateStats() {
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
export const setHidden = (key, hide) => setHiddenMany([key], hide);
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
export function renderHidden() {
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
export function syncRange() {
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
export let restoring = false;
export function setRestoring(on) {
  restoring = on;
}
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
export const folds = (() => { try { const v = JSON.parse(localStorage.getItem("usage-timeline.folds") || "{}"); return { panel: v.panel === true, top: v.top === true }; } catch { return { panel: false, top: false }; } })();
function foldTip() {
  const b = $("foldPanel"), name = panelName();
  b.title = folds.panel ? `Unfold the panel${name ? `, open on “${name}”` : ""}` : "Fold the panel, giving its room to the timeline";
}
// The panel's fold sits in its corner while it is open, at the end of the
// timeline's axis while it is folded, clear of a scrollbar that takes room.
export function placeFold() {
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
export function setFold(k, v) {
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
setRestoring(reloaded);
renderPanel();
setRestoring(false);
document.querySelector(`#presets button[data-span="${D.span ? "all" : "604800"}"]`).setAttribute("aria-pressed", "true");
if (reloaded) restoreSel(history.state);
keepRange();
renderLocations();
