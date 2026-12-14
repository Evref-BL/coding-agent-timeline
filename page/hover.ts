// What the pointer is on over the timeline, the tooltip it shows, and what a
// click on it selects.

import { AG, API_ERROR_TURN, COMPACTION_TURN, P, S, pEnd, sessPrompts } from "./data.ts";
import { state, toggled, view } from "./state.ts";
import { tip, tl, wrap } from "./dom.ts";
import { keepByKind, lanes, relayout, sessionLane } from "./layout.ts";
import { laneKey, soloClick } from "./lanes.ts";
import { draw, drawAll, frames, stepGroup, stepOk, toggleGroup } from "./draw.ts";
import { setView, siblingsOf } from "./pointer.ts";
import { headerEnd, hit, laneAt } from "./hit.ts";
import { renderPanel } from "./panel.ts";
import { copyText, pick, showLaneOf } from "./picks.ts";
import { refOf } from "./refs.ts";
import { setHidden } from "./stats.ts";
import { centreOnMarker, deleteMarker, keyOf, markers, targetOf } from "./markers.ts";
import { targetOfHit, type Target } from "./refs.ts";
import { hideTip, placeTip, showTip, timelineTip } from "./ui/tip.tsx";

// What the pointer was on when the timeline was last drawn for it: a move
// that stays on the same thing, with nothing drawn since, draws nothing and
// only moves the tooltip.
let hoverWas = { key: null, frame: -1 };
// A message's distance to the pointer changes at each move; its message does
// not.
const hoverKey = (h) =>
  state.gut +
  "|" +
  state.head +
  "|" +
  state.copied +
  "|" +
  (h
    ? JSON.stringify(h.kind === "msg" || h.kind === "amsg" ? { ...h, d: 0 } : h, (k, v) => (k === "L" ? undefined : v))
    : "");
export function hover(e) {
  const at = laneAt(e.offsetY),
    got = at && e.offsetX < headerEnd(at.L) ? at : null;
  state.gut = got && laneKey(got.L) ? lanes.indexOf(got.L) : -1;
  state.head = got ? lanes.indexOf(got.L) : -1;
  const h = hit(e),
    key = hoverKey(h);
  state.hover = h;
  if (key === hoverWas.key && frames === hoverWas.frame) {
    if (!tip.hidden) placeTip(e);
    return;
  }
  draw();
  hoverWas = { key, frame: frames };
  if (!(h && h.kind === "copyRef")) state.copied = -1;
  const grab =
    state.gut >= 0 &&
    !(h && ["hide", "solo", "copyRef", "step", "subs", "edge", "kinds"].includes(h.kind)) &&
    siblingsOf(state.gut);
  if (!h) {
    hideTip();
    tl.style.cursor = grab ? "grab" : "";
    return;
  }
  tl.style.cursor = h.kind === "edge" ? "ns-resize" : grab ? "grab" : h.kind === "step" && !stepOk(h) ? "" : "pointer";
  showTip(timelineTip, h, e);
}
export function click(e, shifted = e.shiftKey) {
  const h = hit(e);
  if (!h) return;
  // A marker's flag centres the view on it, as its Go in Locations does,
  // and opens the element it is anchored to.
  if (h.kind === "marker") {
    const m = markers.value[h.m];
    if (!m) return;
    if (shifted) {
      hideTip();
      deleteMarker(keyOf(m));
      return;
    }
    centreOnMarker(keyOf(m));
    const t = targetOf(m);
    if (t) openTarget(t);
    return;
  }
  if (h.kind === "hide") {
    setHidden(h.key, true);
    return;
  }
  if (h.kind === "kinds") {
    keepByKind(lanes[h.li], h.one);
    return;
  }
  if (h.kind === "solo") {
    soloClick(h, e);
    return;
  }
  if (h.kind === "copyRef") {
    state.copied = h.s;
    void copyText(refOf({ k: "session", i: h.s })!.ref).then((ok) => {
      if (!ok) {
        state.copied = -1;
        pick("session", h.s);
      }
    });
    return;
  }
  if (h.kind === "group") {
    toggleGroup(h.key);
    return;
  }
  if (h.kind === "step") {
    stepGroup(h.key, h.d);
    return;
  }
  if (h.kind === "subs") {
    const id = S[h.s].id;
    state.subs = toggled(state.subs, [id], !state.subs.has(id));
    relayout();
    return;
  }
  if (h.kind === "agent") {
    if (AG[h.a][1] >= 0) pick("call", AG[h.a][1]);
    return;
  }
  if (h.kind === "msg" || h.kind === "amsg") {
    state.msgSel = { kind: h.kind, k: h.k, off: h.off, ans: h.ans };
    state.msgScroll = true;
    if (h.kind === "msg") select(h.k);
    else pick("aprompt", h.k);
    return;
  }
  if (h.kind === "prompt") select(h.i);
  else if (h.kind === "compaction" || h.kind === "apiError") {
    const k = (h.kind === "compaction" ? COMPACTION_TURN : API_ERROR_TURN)[h.i];
    if (k >= 0) select(k);
  } else if (["call", "commit", "pr", "release", "aprompt"].includes(h.kind)) pick(h.kind, h.i);
  else if (h.kind === "session") pick("session", h.s);
  else if (h.kind === "item") pick("item", h.i, false, h.rt);
  // A measure row's turn, or its request's.
  else if (["ctx", "actx", "req", "areq"].includes(h.kind)) {
    const t = targetOfHit(h);
    if (t) openTarget(t);
  }
}
/** Opens `t` in the panel. `zoom` brings it to the middle of the view;
 * without, the time range stays and its lane comes into sight. */
export function openTarget(t: Target, zoom?: boolean) {
  if (t.k === "turn") select(t.i, zoom);
  else pick(t.k, t.i, zoom, t.rt);
  if (!zoom) showLaneOf(t);
}
export function select(k, zoom?) {
  if (!(state.msgSel && state.msgSel.kind === "msg" && state.msgSel.k === k)) state.msgSel = null;
  state.sel = k;
  state.pick = null;
  if (zoom) {
    const p = P[k];
    setView(p.t, pEnd[k]);
    const ln = sessionLane[p.s];
    if (ln >= 0) wrap.scrollTop = Math.max(0, lanes[ln].y - 80);
  } else drawAll();
  renderPanel();
}
// A session's turns, whatever started them, and those your prompts started.
export function turnSteps(k) {
  const all = sessPrompts[P[k].s],
    mine = all.filter((i) => P[i].k < 3 || i === k);
  return { all, mine, at: all.indexOf(k), mi: mine.indexOf(k) };
}
export function stepPrompt(d, mine?) {
  const st = turnSteps(state.sel),
    ps = mine ? st.mine : st.all,
    j = (mine ? st.mi : st.at) + d;
  if (j >= 0 && j < ps.length) select(ps[j], !(P[ps[j]].t >= view.a && P[ps[j]].t <= view.b));
}
