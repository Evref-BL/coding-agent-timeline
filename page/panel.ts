import { env } from "./environment.ts";
// The panel beside the timeline: what its controls do, and when it renders.
// Its views are the surface of ui/panel.tsx, with the mixer of ui/mixer.tsx
// and a pick's view of ui/picks.tsx.

import { AP, P, RT, cD, cF, cP, cS, maxDur, sessCalls, sessPrompts, wEnd } from "./data.ts";
import { lowerBound } from "./format.ts";
import { settleView, state, view } from "./state.ts";
import { $, panel, wrap } from "./dom.ts";
import { refilter } from "./controls.ts";
import { lanes, relayout } from "./layout.ts";
import { repoLast, resetSoloPick, soloAnchor } from "./lanes.ts";
import { drawAll, openGroup, updateClear } from "./draw.ts";
import { setView } from "./pointer.ts";
import { select } from "./hover.ts";
import { hideTip } from "./ui/tip.tsx";
import { pick } from "./picks.ts";
import { setHiddenMany } from "./stats.ts";
import { foldTip, placeFold, syncHistory } from "./history.ts";
import { flushRenders } from "./ui/flush.ts";

/** Renders the panel as the state says, at once: what names it after, the
 * history's buttons and the fold's tooltip, reads its title. Its views
 * render again on the signals they read; this renders those waiting now. */
export function renderPanel() {
  updateClear();
  settleView();
  flushRenders();
  scrollToMessage();
  foldTip();
  placeFold();
  syncHistory();
  env.selectionChanged();
}
/** Scrolls the panel to the message selected, once, where `state.msgScroll`
 * asks it, as a click on its mark on the timeline does: after the render,
 * which reads no flag it would have to clear. */
function scrollToMessage() {
  if (!state.msgScroll) return;
  state.msgScroll = false;
  panel.querySelector("[data-msg].on")?.scrollIntoView({ block: "nearest" });
}
// The panel's title, as the fold's tooltip and the history's buttons name it.
export function panelName() {
  const h = panel.querySelector("h2"),
    t = h ? h.textContent.replace(/\s+/g, " ").trim() : "";
  return t.length > 60 ? t.slice(0, 59) + "…" : t;
}

// Some text on either side of where a search found it.
export function around(text: string, q: string, n = 70) {
  const at = text.toLowerCase().indexOf(q),
    a = Math.max(0, at - n),
    b = Math.min(text.length, at + q.length + n);
  return (a ? "…" : "") + text.slice(a, b).replace(/\s+/g, " ") + (b < text.length ? "…" : "");
}
// A search result: a prompt opens its turn, anything else its own view.
export function goTo(kind: string, i: number) {
  if (kind === "p") return select(i, true);
  if (kind === "c") return pick("commit", i, true);
  if (kind === "r") return pick("pr", i, true);
  if (kind === "l") return pick("release", i, true);
  if (kind[0] === "m") {
    const rt = +kind.slice(1);
    openGroup(RT[rt].key);
    return pick("item", i, true, rt);
  }
  if (kind === "x") return pick("call", i, true);
  if (kind === "s") return pick("session", i, true);
  if (kind === "g") return revealRepo(i);
}
// A repository's last work, if any.
export const repoLastAt = (r: number) => (isFinite(repoLast[r]) ? repoLast[r] : null);
// A repository's lane, in its group opened: the view moves to its last work
// when none of it is in view.
export function revealRepo(r: number) {
  openGroup("repos");
  const find = () => lanes.find((L) => L.type === "repo" && L.r === r);
  relayout();
  if (!find()) {
    const t = repoLastAt(r);
    if (t != null) {
      const span = view.b - view.a;
      setView(t - span * 0.8, t + span * 0.2);
    }
  }
  const L = find();
  if (L) wrap.scrollTop = Math.max(0, L.y - 80);
  drawAll();
}
// A session's worktime, cost and failed calls in the range `a`–`b`.
export function sessionWork(s: number, a: number, b: number) {
  let turns = 0,
    asked = 0,
    cost = 0,
    failed = 0;
  for (const k of sessPrompts[s]) {
    const p = P[k],
      lo = Math.max(p.t, a),
      hi = Math.min(wEnd[k], b);
    if (p.t >= a && p.t <= b) cost += p.c || 0;
    if (hi > lo) turns += hi - lo;
  }
  const cs = sessCalls[s];
  for (let j = lowerBound(cs, a - maxDur, (i) => cS[i]); j < cs.length && cS[cs[j]] <= b; j++) {
    const i = cs[j];
    if (cS[i] + cD[i] < a) continue;
    if (cF[i] & 2) failed++;
    const k = cP[i];
    if (!(cF[i] & 8) || cF[i] & 1 || k < 0) continue;
    asked += Math.max(0, Math.min(cS[i] + cD[i], b, wEnd[k]) - Math.max(cS[i], a, P[k].t));
  }
  return { work: Math.max(0, turns - asked), cost, failed };
}

/** Shows only the lanes `by`, by group, in each group, as their S would. */
export function soloLanes(by: Record<string, string[]>) {
  for (const [g, keys] of Object.entries(by)) {
    state.solo = { ...state.solo, [g]: new Set(keys) };
    delete soloAnchor[g];
    openGroup(g);
  }
  resetSoloPick();
  state.hover = null;
  hideTip();
  refilter();
}
/** Hides the lanes `by`, by group, as their × would. */
export function hideLanes(by: Record<string, string[]>) {
  setHiddenMany(Object.values(by).flat(), true);
}
/** Selects a message on the timeline, and in the panel: of a session's turn
 * ("msg") or a subagent's ("amsg") at `k`, by its seconds after the prompt,
 * or the answer with `ans`. The view moves to it when it is out of it. */
export function selectMsg(kind: "msg" | "amsg", k: number, off: number, ans: boolean) {
  state.msgSel = { kind, k, off, ans };
  const t = (kind === "msg" ? P[k] : AP[k]).t + off,
    span = view.b - view.a;
  if (t < view.a || t > view.b) setView(t - span / 2, t + span / 2);
  else drawAll();
  syncHistory();
  env.selectionChanged();
}
/** Outlines the failed calls `q` picks, or none when they are those
 * outlined already, and lists them in the panel. */
export function pickFails(q: { c?: number; p?: number; t?: number; n?: number }) {
  const [k, v] = Object.entries(q)[0];
  state.fsel = state.fsel && state.fsel[k] === v ? null : q;
  drawAll();
  renderPanel();
  $("fpicked")?.scrollIntoView({ block: "start", behavior: "smooth" });
}
/** Outlines no failed call. */
export function clearFails() {
  state.fsel = null;
  drawAll();
  renderPanel();
}
/** Closes the turn the panel shows. */
export function closeTurn() {
  state.sel = -1;
  drawAll();
  renderPanel();
}
