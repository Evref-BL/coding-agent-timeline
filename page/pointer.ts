import { env } from "./environment.ts";
// The pointer on the timeline: its cursor line, moving and zooming the
// view, and dragging lanes.

import { RT, T0, dataStart, nowRel } from "./data.ts";
import { colors, placeView, state, view } from "./state.ts";
import { $, ctx, ov, tl, wrap } from "./dom.ts";
import { AXIS, GUTTER, H, RH, VK, W, keepHeights, lanes, relayout, rhOf, setLaneScale, vzoom } from "./layout.ts";
import { addMarker, markTarget, recallView, stepMarker, views } from "./markers.ts";
import { targetOfHit } from "./refs.ts";
import { placeCursor } from "./cursor.ts";
import { align, closeAlign } from "./align.ts";
import { replayShown } from "./replay.ts";
import { leaveReplay, toggleReplay } from "./ui/replay.tsx";
import { stepZoom } from "./zoom.ts";
import { openKeys } from "./ui/keys.tsx";
import { keyKeepsFocus } from "./ui/parts.tsx";
import { laneKey, multiKey, saveOrder } from "./lanes.ts";
import { clearHighlights, draw, nearestLocal, plusLocalDays, tOf } from "./draw.ts";
import { clearOverviewPreview, drawOverview, ovA, ovB, previewOverview } from "./overview.ts";
import { headerEnd, hit, laneAt } from "./hit.ts";
import { click, hover, stepPrompt } from "./hover.ts";
import { hideTip } from "./ui/tip.tsx";
import { stepPick } from "./picks.ts";

export let cursorX = null;
// Where the pointer last was on the page, which M reads again: the view may
// have scrolled or zoomed under it since.
let pointerAt: { cx: number; cy: number } | null = null;
type OverviewMode = "move" | "start" | "end" | "jump" | "new";
let ovDown: { x: number; a: number; b: number; mode: OverviewMode; jumped: boolean } | null = null;
const overviewTime = (x: number) => ovA + (x / ov.clientWidth) * (ovB - ovA);
// A press moves the range, or the edge it is on; beside the range, it jumps
// the range there first. Shift draws a new range.
function overviewMode(x: number, draw: boolean): OverviewMode {
  if (draw) return "new";
  const width = ov.clientWidth,
    ax = Math.max(0, ((view.a - ovA) / (ovB - ovA)) * width),
    bx = Math.min(width, Math.max(ax + 2, ((view.b - ovA) / (ovB - ovA)) * width)),
    edge = 8,
    wide = bx - ax > edge * 4;
  // A narrow range, a day among months, may be a pixel wide: the room around
  // it moves it as it is.
  if (!wide) return x >= ax - edge && x <= bx + edge ? "move" : "jump";
  if (Math.abs(x - ax) <= edge) return "start";
  if (Math.abs(x - bx) <= edge) return "end";
  return x > ax && x < bx ? "move" : "jump";
}
const overviewCursor = (mode: OverviewMode) =>
  mode === "move" ? "grab" : mode === "new" ? "crosshair" : mode === "jump" ? "pointer" : "ew-resize";
/** The range kept whole within the strip, from a start and its width. */
const keptIn = (a: number, width: number): [number, number] => [
  Math.max(ovA, Math.min(ovB - width, a)),
  Math.max(ovA + width, Math.min(ovB, a + width)),
];
/** The unit a range of this width falls on: local days from two days or for
 * about a whole number of them (a day across a clock change is 23 or 25
 * hours), hours alike, else minutes. */
function unitOf(width: number) {
  for (const [unit, slack] of [
    [86400, 3660],
    [3600, 60],
  ]) {
    const n = Math.round(width / unit);
    if (width >= 2 * unit || (n >= 1 && Math.abs(width - n * unit) <= slack)) return unit;
  }
  return 60;
}
const plusUnits = (t: number, n: number, unit: number) => (unit === 86400 ? plusLocalDays(t, n) : t + n * unit);
/** A range set on the strip, on whole units of its width: a move keeps their
 * count, a resize rounds only the edge it moves. */
function rounded([a, b]: [number, number], mode: OverviewMode): [number, number] {
  const unit = unitOf(b - a);
  if (mode === "start") return [Math.min(nearestLocal(a, unit), b - 60), b];
  if (mode === "end") return [a, Math.max(nearestLocal(b, unit), a + 60)];
  const start = nearestLocal(a, unit);
  if (mode !== "new") return [start, plusUnits(start, Math.max(1, Math.round((b - a) / unit)), unit)];
  const end = nearestLocal(b, unit);
  return [start, end > start ? end : plusUnits(start, 1, unit)];
}
/** Where the range goes, as the pointer is: rounded, so that the preview is
 * what a release sets. */
const stripRange = (x: number) => rounded(overviewRange(x), ovDown!.mode);
/** Drops a drag on the strip, its preview with it: whether there was one. */
function dropOverviewDrag() {
  if (!ovDown) return false;
  ovDown = null;
  clearOverviewPreview();
  return true;
}
function overviewRange(x: number): [number, number] {
  const { a, b, mode } = ovDown!,
    t = overviewTime(x),
    width = b - a;
  if (mode === "move") return keptIn(a + t - overviewTime(ovDown!.x), width);
  if (mode === "start") return [Math.max(ovA, Math.min(t, b - 60)), b];
  if (mode === "end") return [a, Math.min(ovB, Math.max(t, a + 60))];
  return [Math.min(overviewTime(ovDown!.x), t), Math.max(overviewTime(ovDown!.x), t)];
}
env.listen(ov, "pointerdown", (e) => {
  if (e.button !== 0 || !ov.clientWidth) return;
  const mode = overviewMode(e.offsetX, e.shiftKey),
    width = view.b - view.a;
  // Beside the range, the range comes under the pointer, which then holds it.
  const [a, b] = mode === "jump" ? keptIn(overviewTime(e.offsetX) - width / 2, width) : [view.a, view.b];
  ovDown = { x: e.offsetX, a, b, mode: mode === "jump" ? "move" : mode, jumped: mode === "jump" };
  ov.setPointerCapture(e.pointerId);
  if (mode === "jump") previewOverview(...rounded([a, b], "move"));
  ov.style.cursor = mode === "jump" || mode === "move" ? "grabbing" : overviewCursor(mode);
});
env.listen(ov, "pointermove", (e) => {
  if (!ovDown) return void (ov.style.cursor = overviewCursor(overviewMode(e.offsetX, e.shiftKey)));
  previewOverview(...stripRange(e.offsetX));
});
env.listen(ov, "pointerup", (e) => {
  if (ovDown == null) return;
  const [a, b] = stripRange(e.offsetX),
    still = Math.abs(e.offsetX - ovDown.x) < 4;
  // A Shift-click draws no range: it moves the range there, as a click does.
  if (ovDown.mode === "new" && still) {
    const half = (view.b - view.a) / 2;
    setView(...rounded(keptIn(overviewTime(e.offsetX) - half, half * 2), "move"));
    // A click on the range or an edge leaves it as it is.
  } else if (!(still && !ovDown.jumped) && (a !== view.a || b !== view.b)) setView(a, b);
  dropOverviewDrag();
  ov.style.cursor = overviewCursor(overviewMode(e.offsetX, e.shiftKey));
});
env.listen(ov, "pointercancel", dropOverviewDrag);

// ---- Navigation -----------------------------------------------------------
// The widest range: all the page holds, and as much more on each side.
const AROUND = 2 * 86400;
/** The range `a`–`b` without what is far from all the page holds, where it is
 * wider than the widest: it keeps the end that is near. */
export function clipped(a: number, b: number): [number, number] {
  const from = Math.max(a, dataStart - AROUND),
    to = Math.min(b, nowRel + AROUND);
  return b - a > nowRel - dataStart + 2 * AROUND && to - from >= 60 ? [from, to] : [a, b];
}
export function setView(a, b) {
  const minSpan = 60,
    maxSpan = nowRel - dataStart + 2 * AROUND;
  let span = Math.min(maxSpan, Math.max(minSpan, b - a));
  const c = (a + b) / 2;
  placeView(c - span / 2, c + span / 2);
  env.queryAll("#presets button").forEach((btn) => btn.setAttribute("aria-pressed", "false"));
  relayout();
}
const moveOverview = (end: boolean) => {
  const width = view.b - view.a;
  setView(end ? ovB - width : ovA, end ? ovB : ovA + width);
};
export function zoomAt(t, f) {
  setView(t - (t - view.a) * f, t + (view.b - t) * f);
}
env.listen(
  tl,
  "wheel",
  (e) => {
    // Over the lane headers, the keys that pick lanes to solo scroll through them.
    if (e.offsetX < GUTTER && (multiKey(e) || e.shiftKey)) {
      e.preventDefault();
      wrap.scrollTop += e.deltaY || e.deltaX;
      return;
    }
    if (e.altKey) {
      e.preventDefault();
      // Over a session's lane header, its rows only.
      const got = e.offsetX < GUTTER ? laneAt(e.offsetY) : null;
      if (got && got.L.type === "session" && VK.length && !got.L.one) {
        const key = laneKey(got.L),
          rh = Math.max(2, Math.min(60, rhOf(got.L) * Math.exp(-(e.deltaY || e.deltaX) * 0.004)));
        setLaneScale(key, rh / Math.max(1, RH));
        keepHeights();
        relayout();
        return;
      }
      vzoom(Math.exp(-(e.deltaY || e.deltaX) * 0.004), e.offsetY - AXIS);
      return;
    }
    if (e.ctrlKey || e.metaKey) {
      e.preventDefault();
      zoomAt(tOf(e.offsetX), Math.exp(e.deltaY * 0.01));
    } else if (e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) {
      e.preventDefault();
      const d = ((e.deltaX || e.deltaY) / (W - GUTTER)) * (view.b - view.a);
      setView(view.a + d, view.b + d);
    }
  },
  { passive: false },
);
let drag = null;
/** Whether a drag is moving the view. */
export const panning = (): boolean => !!drag?.moved;
let downShift = false;
// ---- Rearranging lanes ------------------------------------------------------
// A lane's label drags it among its siblings: a group among the groups, a
// repository or an item within its group, a session, its branches with it,
// among the sessions branching from the same one.
let laneDrag = null;
const blockEnd = (k) => {
  const L = lanes[k];
  if (L.type !== "group") return L.end ?? k + 1;
  let j = k + 1;
  while (j < lanes.length && lanes[j].type !== "group") j++;
  return j;
};
const blockBottom = (k) => {
  const e = lanes[blockEnd(k) - 1];
  return e.y + e.h;
};
export function siblingsOf(k) {
  const L = lanes[k],
    same = (M) => M.type === L.type && (L.type !== "session" || M.pv === L.pv) && (L.type !== "item" || M.rt === L.rt);
  if (!L || !["group", "repo", "item", "session"].includes(L.type)) return null;
  const sibs = [];
  lanes.forEach((M, j) => {
    if (same(M)) sibs.push(j);
  });
  return sibs.length > 1 ? sibs : null;
}
function dropAt(d, yy) {
  const others = d.sibs.filter((j) => j !== d.k);
  let at = 0;
  for (const j of others) if (yy > (lanes[j].y + blockBottom(j)) / 2) at++;
  return { at, y: at ? blockBottom(others[at - 1]) : lanes[others[0]].y, others };
}
function dropLane(d) {
  const { at, others } = d.drop,
    keys = others.map((j) => laneKey(lanes[j]));
  keys.splice(at, 0, laneKey(lanes[d.k]));
  const L = lanes[d.k];
  saveOrder(L.type === "item" ? RT[L.rt].key : { group: "groups", repo: "repos", session: "sessions" }[L.type], keys);
  relayout();
}
export function drawLaneDrag(top) {
  const d = laneDrag;
  if (!d || !d.drop) return;
  const L = lanes[d.k];
  ctx.fillStyle = colors.accent;
  ctx.globalAlpha = 0.12;
  ctx.fillRect(0, L.y - top + AXIS, W, blockBottom(d.k) - L.y);
  ctx.globalAlpha = 1;
  const y = Math.round(d.drop.y - top + AXIS);
  ctx.fillStyle = colors.accent;
  ctx.fillRect(0, y - 1, W, 3);
}
let sizing = null;
// ---- The host's time --------------------------------------------------------
// Where the host takes a time, a press on the time axis gives it the one under
// the pointer, and each move until the release. The line is the host's: it
// moves as the host shows the time it was given. This is the press that asks,
// and the time it asked for last.
let timing: { id: number; at: number } | null = null;
const asksTime = (e) =>
  env.timeAsked !== null &&
  e.offsetY < AXIS &&
  e.offsetX >= GUTTER &&
  e.offsetX < W &&
  hit({ offsetX: e.offsetX, offsetY: e.offsetY })?.kind !== "marker";
function askTime(e) {
  const at = T0 + Math.max(view.a, Math.min(view.b, tOf(e.offsetX)));
  if (at === timing.at) return;
  timing.at = at;
  env.timeAsked?.(at);
}
// A finger's drag on the axis is the host's, which the browser would scroll by.
env.listen(tl, "touchmove", (e) => timing && e.preventDefault(), { passive: false });
/** Where the pointer is: the cursor line's place, and what M marks. */
function pointAt(e) {
  tl.classList.toggle("times", !drag && !laneDrag && asksTime(e));
  cursorX = laneDrag ? null : e.offsetX;
  pointerAt = { cx: e.clientX, cy: e.clientY };
  placeCursor();
}
/** Shows the mouse resting at (`cx`, `cy`), in the page's pixels, as a move
 * there shows it: the cursor line, and what is under it. A core that new data
 * brings has seen no move. Where the lanes are under something else, as the
 * replay, a move there does not reach them, and neither does this. */
export function rest(cx: number, cy: number) {
  if (drag || laneDrag || timing) return;
  if ((tl.getRootNode() as Document | ShadowRoot).elementFromPoint(cx, cy) !== tl) return;
  const r = tl.getBoundingClientRect();
  const e = { clientX: cx, clientY: cy, offsetX: cx - r.left, offsetY: cy - r.top };
  pointAt(e);
  hover(e);
}
env.listen(tl, "pointerdown", (e) => {
  if (e.button !== 0) return;
  // A second finger waits for the one that asks for a time.
  if (timing && !e.isPrimary) return;
  timing = null;
  if (asksTime(e)) {
    timing = { id: e.pointerId, at: NaN };
    tl.setPointerCapture(e.pointerId);
    cursorX = null;
    placeCursor();
    askTime(e);
    return;
  }
  downShift = e.shiftKey;
  const eh = e.offsetX < GUTTER ? hit(e) : null;
  if (eh && eh.kind === "edge") {
    sizing = { key: eh.key, y0: e.clientY, rh0: rhOf(eh.L) };
    tl.setPointerCapture(e.pointerId);
    return;
  }
  if (e.offsetX > GUTTER) {
    drag = { x: e.clientX, y: e.clientY, a: view.a, b: view.b, moved: false };
    tl.setPointerCapture(e.pointerId);
    return;
  }
  const got = laneAt(e.offsetY),
    h = hit(e);
  if (!got || (h && ["hide", "solo", "copyRef", "kinds"].includes(h.kind))) return;
  const k = lanes.indexOf(got.L),
    sibs = siblingsOf(k);
  if (sibs) {
    laneDrag = { k, sibs, y0: e.clientY, drop: null };
    tl.setPointerCapture(e.pointerId);
  }
});
env.listen(tl, "pointermove", (e) => {
  if (sizing) {
    const rh = Math.max(2, Math.min(60, sizing.rh0 + (e.clientY - sizing.y0) / Math.max(1, VK.length)));
    setLaneScale(sizing.key, rh / Math.max(1, RH));
    relayout();
    return;
  }
  if (timing && e.pointerId !== timing.id) return;
  // The release went elsewhere where the host moved the timeline meanwhile.
  if (timing && !(e.buttons & 1)) timing = null;
  if (timing) {
    askTime(e);
    return;
  }
  pointAt(e);
  if (laneDrag && (laneDrag.drop || Math.abs(e.clientY - laneDrag.y0) > 4)) {
    if (e.offsetY < AXIS + 24) wrap.scrollTop -= 12;
    else if (e.offsetY > H - 24) wrap.scrollTop += 12;
    laneDrag.drop = dropAt(laneDrag, e.offsetY - AXIS + wrap.scrollTop);
    laneDrag.moved = true;
    tl.classList.add("drag");
    state.hover = null;
    state.gut = state.head = -1;
    hideTip();
    draw();
    return;
  }
  if (drag) {
    const dx = e.clientX - drag.x;
    if (Math.abs(dx) + Math.abs(e.clientY - drag.y) > 3) {
      drag.moved = true;
      tl.classList.add("drag");
    }
    if (drag.moved) {
      const d = (-dx / (W - GUTTER - 10)) * (drag.b - drag.a);
      placeView(drag.a + d, drag.b + d);
      draw();
      drawOverview();
      hideTip();
      return;
    }
  }
  hover(e);
});
env.listen(tl, "pointerup", (e) => {
  if (timing) {
    if (e.pointerId !== timing.id) return;
    timing = null;
    pointAt(e);
    return;
  }
  const shifted = downShift || e.shiftKey;
  downShift = false;
  if (sizing) {
    sizing = null;
    keepHeights();
    return;
  }
  const moving = laneDrag;
  laneDrag = null;
  // A lane dragged opens nothing, even where it could not be dropped.
  if (moving && moving.moved) {
    tl.classList.remove("drag");
    if (moving.drop) dropLane(moving);
    else draw();
    return;
  }
  const was = drag;
  drag = null;
  tl.classList.remove("drag");
  if (was && was.moved) {
    relayout();
    return;
  }
  // Only the main button picks: the right one opens a lane's colours.
  if (e.button !== 0) return;
  click(e, shifted);
  // What the pointer is on may have changed under it: a group stepped, a
  // lane moved. Read again once the page has drawn it, from where the
  // pointer is: the event's own offsets may be stale by then.
  env.requestAnimationFrame(() => {
    if (drag || laneDrag || cursorX == null || pointerAt === null) return;
    const r = tl.getBoundingClientRect();
    const { cx, cy } = pointerAt;
    hover({ clientX: cx, clientY: cy, offsetX: cx - r.left, offsetY: cy - r.top });
  });
});
// A pointer the browser takes back ends a drag where it is.
env.listen(tl, "pointercancel", () => {
  downShift = false;
  timing = null;
  if (laneDrag) {
    laneDrag = null;
    tl.classList.remove("drag");
    draw();
  }
  if (drag) {
    drag = null;
    tl.classList.remove("drag");
    relayout();
  }
});
env.listen(tl, "pointerleave", () => {
  cursorX = null;
  placeCursor();
  if (!drag && !laneDrag) {
    state.hover = null;
    state.gut = state.head = -1;
    hideTip();
    draw();
  }
});
// A double click zooms on the time it points at; on a lane header or a
// group header, it is two clicks on what is there.
env.listen(tl, "dblclick", (e) => {
  if (e.offsetY < AXIS && e.offsetX >= GUTTER && e.offsetX < W) {
    addMarker(tOf(e.offsetX));
    return;
  }
  const eh = hit(e);
  if (eh && eh.kind === "edge") {
    setLaneScale(eh.key, null);
    keepHeights();
    relayout();
    return;
  }
  const got = laneAt(e.offsetY);
  if (!got || e.offsetX < headerEnd(got.L) || got.L.type === "group") return;
  zoomAt(tOf(e.offsetX), 0.4);
});
// M anchors a marker to what the pointer is on now: an element, or a lane's
// header for its session, subagent or resource. Elsewhere, and on what is
// part of a turn but no element of its own, such as an agent's message, it
// drops a time marker where the pointer is; off the timeline, in the middle
// of the view.
const OWN_ELEMENT = new Set([
  "prompt",
  "aprompt",
  "call",
  "commit",
  "pr",
  "selPr",
  "release",
  "session",
  "agent",
  "item",
]);
function dropMarker() {
  if (cursorX == null || pointerAt === null) return addMarker((view.a + view.b) / 2);
  const r = tl.getBoundingClientRect(),
    at = { offsetX: pointerAt.cx - r.left, offsetY: pointerAt.cy - r.top },
    h = hit(at),
    t = h && OWN_ELEMENT.has(h.kind) && !(h.kind === "item" && at.offsetX > GUTTER) ? targetOfHit(h) : null;
  if (t) markTarget(t);
  else addMarker(at.offsetX > GUTTER ? tOf(at.offsetX) : (view.a + view.b) / 2);
}
// The page's keys wait while a field or a modal dialog has them. The DOM says
// a dialog closed by Esc is closed at once, before its close event.
env.listenRoot("keydown", (e) => {
  // Esc drops a drag on the range strip, and only that.
  if (e.key === "Escape" && dropOverviewDrag()) {
    e.preventDefault();
    e.stopImmediatePropagation();
    return;
  }
  // Esc and P leave the replay from its own controls too, which take no text.
  if (
    (e.key === "Escape" || (e.key.toLowerCase() === "p" && !e.altKey && !e.metaKey && !e.ctrlKey)) &&
    replayShown.value !== null &&
    $("replay").contains(e.target as Node)
  ) {
    e.preventDefault();
    return leaveReplay();
  }
  if (
    (e.target as HTMLElement).tagName === "INPUT" ||
    (e.target as HTMLElement).tagName === "SELECT" ||
    (e.target as HTMLElement).tagName === "TEXTAREA" ||
    env.modal()
  )
    return;
  const act = (action: () => void) => {
    if (!env.standalone) {
      e.preventDefault();
      e.stopPropagation();
    }
    return action();
  };
  const plain = !e.altKey && !e.metaKey && !e.ctrlKey;
  if (plain && e.key === "?") {
    e.preventDefault();
    return act(openKeys);
  }
  if (plain && (e.key === "z" || e.key === "Z")) return act(() => stepZoom(e.shiftKey ? 1 : -1));
  if (plain && (e.key === "m" || e.key === "M")) return act(dropMarker);
  if (plain && (e.key === "Home" || e.key === "End")) {
    e.preventDefault();
    return act(() => moveOverview(e.key === "End"));
  }
  if (plain && (e.key === "," || e.key === ".")) return act(() => stepMarker(e.key === "," ? -1 : 1));
  if (plain && /^[1-9]$/.test(e.key) && views.value[+e.key - 1]) return act(() => recallView(views.value[+e.key - 1]));
  if (e.key === "Escape" && align) return act(closeAlign);
  if (e.key === "Escape" && replayShown.value !== null) return act(leaveReplay);
  if (plain && (e.key === "p" || e.key === "P"))
    return act(() => toggleReplay(cursorX != null && cursorX >= GUTTER && cursorX < W ? tOf(cursorX) : undefined));
  // A key that changes what the panel shows leaves the focus in it. Esc
  // goes back from a search, a pick or a turn to what is in view.
  if (e.key === "Escape") {
    if (env.standalone || state.q || state.pick || state.sel >= 0 || state.fsel || state.msgSel)
      act(() => keyKeepsFocus(state.q || state.pick || state.sel >= 0 ? "other" : "same", clearHighlights));
    return;
  }
  if ((e.key === "ArrowLeft" || e.key === "ArrowRight") && !e.altKey && !e.metaKey && !e.ctrlKey) {
    const d = e.key === "ArrowLeft" ? -1 : 1;
    act(() => {
      if (state.pick || state.sel >= 0)
        keyKeepsFocus("same", () => (state.pick ? stepPick(d) : stepPrompt(d, e.shiftKey)));
      else {
        const shift = e.shiftKey ? 1 : 0.1,
          width = (view.b - view.a) * shift;
        setView(view.a + d * width, view.b + d * width);
      }
    });
    e.preventDefault();
  }
});
