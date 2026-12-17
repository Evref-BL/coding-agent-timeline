import { env } from "./environment.ts";
// Drawing the timeline: its lanes, calls, marks, and lane and group headers.

import {
  AG,
  AP,
  API_ERRORS,
  AREQ,
  COMPACTIONS,
  CTX_MAX,
  D,
  KINDS,
  N,
  P,
  REQ,
  REQ_TOP,
  RT,
  S,
  T0,
  agentCalls,
  agentEnd,
  agentName,
  agentPromptsOf,
  agentReqs,
  apEnd,
  apKind,
  cA,
  cD,
  cF,
  cK,
  cP,
  cS,
  cSe,
  commitsBy,
  counted,
  kindMark,
  maxDur,
  nowRel,
  pEnd,
  pPrs,
  prRepo,
  prsBy,
  relBy,
  repoNames,
  repoOf,
  reqValue,
  sessApiErrors,
  sessCompactions,
  sessPrompts,
  sessReqs,
  wEnd,
} from "./data.ts";
import { signal, type ReadonlySignal } from "@preact/signals";
import { dateOf, dfDay, dfDayYear, dfTime, fmtDur, lowerBound, prNum } from "./format.ts";
import { colors, failMatch, init, markOn, state, toggled, view } from "./state.ts";
import { search, sessionName } from "./search.ts";
import { $, ctx, wrap } from "./dom.ts";
import { clearSearch } from "./controls.ts";
import {
  AXIS,
  CROW,
  FOLD_W,
  GUTTER,
  H,
  PRH,
  PROW,
  RH,
  VK,
  W,
  SHOWN,
  agentMeasures,
  agentMeasureH,
  measureRows,
  agentLane,
  callTop,
  dpr,
  kRow,
  lanes,
  markedPrs,
  prSteps,
  relayout,
  rhOf,
  rowOf,
  rowsOf,
  sessionLane,
  stepAt,
} from "./layout.ts";
import { markerX, markers, targetOf } from "./markers.ts";
import type { Target } from "./refs.ts";
import { placeCursor, placeTime } from "./cursor.ts";
import { laneKey, soloPick, soloed } from "./lanes.ts";
import { drawOverview } from "./overview.ts";
import { drawLaneDrag } from "./pointer.ts";
import { renderPanel } from "./panel.ts";
import { picked } from "./picks.ts";
import { updateStats } from "./stats.ts";
import { folds } from "./history.ts";
import { filterCount } from "./filter.ts";

// The range the draw draws, read from the view once as it starts: the draw
// places each call, and a read through the view's signal costs more than a
// plain field's. What the pointer is on is read against it too, as drawn.
const drawn = { a: 0, b: 1 };
export const xOf = (t) => GUTTER + ((t - drawn.a) / (drawn.b - drawn.a)) * (W - GUTTER - 10);
export const tOf = (x) => drawn.a + ((x - GUTTER) / (W - GUTTER - 10)) * (drawn.b - drawn.a);

// ---- Drawing --------------------------------------------------------------
const STEPS = [60, 300, 900, 1800, 3600, 3 * 3600, 6 * 3600, 12 * 3600, 86400, 2 * 86400, 7 * 86400];
function ellipsize(text, max) {
  return fitText(ctx, text, max);
}
export function fitText(ctx, text, max) {
  if (ctx.measureText(text).width <= max) return text;
  let lo = 0,
    hi = text.length;
  while (lo < hi) {
    const m = (lo + hi + 1) >> 1;
    if (ctx.measureText(text.slice(0, m) + "…").width <= max) lo = m;
    else hi = m - 1;
  }
  return text.slice(0, lo) + "…";
}
export function localMidnight(t) {
  const d = dateOf(t);
  d.setHours(0, 0, 0, 0);
  return d.getTime() / 1000 - T0;
}
/** The time `n` local days after `t`, at the same clock time: a day across a
 * clock change is 23 or 25 hours long. */
export function plusLocalDays(t: number, n: number) {
  const d = dateOf(t);
  d.setDate(d.getDate() + n);
  return d.getTime() / 1000 - T0;
}
/** The local midnight, whole hour or whole minute nearest `t`, for a unit of
 * 86400, 3600 or 60 seconds. */
export function nearestLocal(t: number, unit: number) {
  if (unit >= 86400) return localMidnight(t + 43200);
  const d = dateOf(t + unit / 2);
  if (unit >= 3600) d.setMinutes(0, 0, 0);
  else d.setSeconds(0, 0);
  return d.getTime() / 1000 - T0;
}
function ticks() {
  const span = drawn.b - drawn.a,
    px = W - GUTTER - 10;
  // Past the steps, two weeks or as many as keep the ticks 92 pixels apart.
  const step = STEPS.find((s) => (px * s) / span >= 92) || Math.ceil((92 * span) / px / (14 * 86400)) * 14 * 86400;
  const out = [];
  let t;
  if (step >= 86400) {
    t = localMidnight(drawn.a);
    while (t < drawn.a) t += 86400;
  } else {
    const off = -dateOf(drawn.a).getTimezoneOffset() * 60;
    t = Math.ceil((drawn.a + T0 + off) / step) * step - T0 - off;
  }
  for (; t <= drawn.b; t += step) {
    if (step >= 86400) {
      t = localMidnight(t + 7200);
      if (t < drawn.a) continue;
    }
    out.push(t);
  }
  return { step, out };
}
export function drawAll() {
  draw();
  drawOverview();
  updateStats();
  updateClear();
}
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
export function clearHighlights() {
  clearSearch();
  state.fsel = null;
  state.sel = -1;
  state.pick = null;
  state.msgSel = null;
  drawAll();
  renderPanel();
}
let clearTip = null;
export function updateClear() {
  const h = highlights(),
    tip = h.length
      ? `Clear ${h.length > 1 ? h.slice(0, -1).join(", ") + " and " + h.at(-1) : h[0]} (Esc)`
      : "Nothing is highlighted";
  if (tip === clearTip) return;
  clearTip = tip;
  const b = $("clearBtn");
  b.disabled = !h.length;
  b.title = tip;
}
$("clearBtn").onclick = clearHighlights;
export let frames = 0;
export function draw() {
  frames++;
  drawn.a = view.a;
  drawn.b = view.b;
  if (!W) return;
  const top = wrap.scrollTop;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, W, H);
  ctx.fillStyle = colors.surface;
  ctx.fillRect(0, 0, W, H);
  const { step, out } = ticks();
  // Day bands and grid.
  ctx.save();
  ctx.beginPath();
  ctx.rect(GUTTER, AXIS, W - GUTTER, H - AXIS);
  ctx.clip();
  if (step <= 12 * 3600) {
    let d = localMidnight(drawn.a);
    for (; d < drawn.b; d += 86400) {
      const day = dateOf(d + 7200).getDay(),
        m = localMidnight(d + 7200);
      if (day === 0 || day === 6) {
        ctx.fillStyle = colors["surface-2"];
        ctx.fillRect(xOf(m), AXIS, xOf(m + 86400) - xOf(m), H);
      }
      d = m;
    }
  }
  ctx.strokeStyle = colors.grid;
  ctx.lineWidth = 1;
  ctx.beginPath();
  out.forEach((t) => {
    const x = Math.round(xOf(t)) + 0.5;
    ctx.moveTo(x, AXIS);
    ctx.lineTo(x, H);
  });
  ctx.stroke();
  ctx.restore();

  // Lanes, their colours first.
  const first = lowerBound(lanes, top - 60, (l) => l.y + l.h);
  drawColors(top, first);
  ctx.save();
  ctx.beginPath();
  ctx.rect(0, AXIS, W, H - AXIS);
  ctx.clip();
  for (let li = first; li < lanes.length; li++) {
    const L = lanes[li],
      y = L.y - top + AXIS;
    if (y > H) break;
    if (L.type === "group") drawGroup(L, y);
    else if (L.type === "repo") drawRepo(L, y);
    else if (L.type === "repoAll") drawRepo(L, y);
    else if (L.type === "item") drawItem(L, y);
    else if (L.type === "itemAll") {
      drawRunning(L, y);
      drawUsedItem(L, y);
    }
  }
  drawCalls(top);
  drawMeters(top, first);
  for (let li = first; li < lanes.length; li++) {
    const L = lanes[li],
      y = L.y - top + AXIS;
    if (y > H) break;
    if (L.type === "session") drawSessionOverlay(L, y);
    else if (L.type === "sessionAll") L.ss.forEach((i) => drawSessionOverlay(L, y, i));
    else if (L.type === "agent") drawAgentOverlay(L, y);
  }
  drawPicked(top);
  drawHover(top);
  drawMarked(top);
  drawDimmed(top);
  drawSoloButtons(top);
  drawCopyButton(top);
  drawHideButton(top);
  drawKindsButton(top);
  drawLaneDrag(top);
  if (filterCount.value?.kept === 0) {
    ctx.save();
    ctx.fillStyle = colors["ink-2"];
    ctx.font = "13px system-ui, -apple-system, sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText("No session matches the filter", (GUTTER + W) / 2, AXIS + (H - AXIS) / 2);
    ctx.restore();
  }
  ctx.restore();

  // Markers: a dashed line down the lanes.
  if (markers.value.length) {
    ctx.save();
    ctx.strokeStyle = colors.marker;
    ctx.setLineDash([4, 3]);
    ctx.globalAlpha = 0.75;
    ctx.beginPath();
    for (const m of markers.value) {
      const x = Math.round(markerX(m)) + 0.5;
      if (x > GUTTER && x < W) {
        ctx.moveTo(x, AXIS);
        ctx.lineTo(x, H);
      }
    }
    ctx.stroke();
    ctx.restore();
  }
  // Axis on top.
  ctx.fillStyle = colors.surface;
  ctx.fillRect(0, 0, W, AXIS);
  ctx.strokeStyle = colors.axis;
  ctx.beginPath();
  ctx.moveTo(0, AXIS - 0.5);
  ctx.lineTo(W, AXIS - 0.5);
  ctx.stroke();
  // The markers' flags on the axis, numbered in time order: a time's label
  // steps past one rather than hide under it.
  ctx.font = "600 11px system-ui, -apple-system, sans-serif";
  const flags = markers.value.flatMap((m, i) => {
    const x = Math.round(markerX(m));
    return x < GUTTER || x > W - (folds.panel ? FOLD_W : 12) ? [] : [{ x, w: flagW(i), n: String(i + 1) }];
  });
  ctx.font = "11px system-ui, -apple-system, sans-serif";
  ctx.textBaseline = "middle";
  out.forEach((t) => {
    const x = xOf(t),
      d = dateOf(t),
      midnight = d.getHours() === 0 && d.getMinutes() === 0;
    ctx.fillStyle = midnight ? colors.ink : colors["ink-2"];
    ctx.font = (midnight ? "600 " : "") + "11px system-ui, -apple-system, sans-serif";
    // A year's first day says the year.
    const label =
        step >= 86400 || midnight
          ? (d.getMonth() === 0 && d.getDate() === 1 ? dfDayYear : dfDay).format(d)
          : dfTime.format(d),
      width = ctx.measureText(label).width;
    let at = x + 4;
    for (const f of flags) if (at < f.x + f.w && at + width > f.x) at = f.x + f.w + 3;
    if (x > GUTTER - 4) ctx.fillText(label, at, AXIS / 2);
  });
  ctx.fillStyle = colors.surface;
  ctx.fillRect(0, 0, GUTTER - 6, AXIS - 1);
  if (folds.panel) ctx.fillRect(W - FOLD_W, 0, FOLD_W, AXIS - 1);
  ctx.fillStyle = colors["ink-2"];
  ctx.font = "11px system-ui, -apple-system, sans-serif";
  ctx.fillText(
    ellipsize(`${dfDayYear.formatRange(dateOf(drawn.a), dateOf(drawn.b))} · ${fmtDur(drawn.b - drawn.a)}`, GUTTER - 16),
    10,
    AXIS / 2,
  );
  ctx.font = "600 11px system-ui, -apple-system, sans-serif";
  for (const { x, w, n } of flags) {
    ctx.fillStyle = colors.marker;
    ctx.fillRect(x, 5, w, AXIS - 11);
    ctx.fillStyle = colors.surface;
    ctx.fillText(n, x + 4, AXIS / 2 - 0.5);
  }
  placeCursor();
  placeTime();
}
export const flagW = (i) => ctx.measureText(String(i + 1)).width + 8;
// While the pointer is on a lane header, a × at its edge hides it.
export const HIDE = 16;
// A lane header's buttons: at its top, centred on a header of one line.
const btnY = (L, y) => (L.type === "group" || L.h < HIDE + 6 ? y + (L.h - HIDE) / 2 : y + 3);
export const hideBox = (L, y) => [
  L.type === "group"
    ? Math.max(GUTTER - HIDE - 6, stepBox(L, y, 1)[0] + STEP + 6 + (L.solo ? HIDE + 4 : 0))
    : GUTTER - HIDE - 6,
  btnY(L, y),
];
// Solo: on a repository's, a resource's or a session's lane header, left of
// the ×; on a soloed group header, between its + and its ×, to show them all
// again.
export const laneGroup = (L) =>
  L.type === "repo" ? "repos" : L.type === "item" ? RT[L.rt].key : L.type === "session" ? "sessions" : null;
export const soloBox = (L, y) =>
  L.type === "group" ? [stepBox(L, y, 1)[0] + STEP + 4, btnY(L, y)] : [GUTTER - 2 * HIDE - 10, btnY(L, y)];
function drawSoloButtons(top) {
  const h = state.hover;
  lanes.forEach((L, li) => {
    const y = L.y - top + AXIS;
    if (y + L.h < AXIS || y > H) return;
    const g = L.type === "group" ? (L.solo ? L.key : null) : laneGroup(L);
    if (!g) return;
    const safe = L.type !== "group" && state.soloSafe.has(laneKey(L)),
      lit = L.type === "group" || (soloed(g) && !L.dim && !(safe && !state.solo[g].has(laneKey(L))));
    if (!lit && !safe && !(L.dim && soloPick) && state.gut !== li) return;
    const [x, by] = soloBox(L, y),
      on = h && h.kind === "solo" && h.g === g && h.key === (L.type === "group" ? null : laneKey(L));
    if (L.type !== "group") {
      ctx.fillStyle = colors.surface;
      ctx.fillRect(x - 6, by - 1, GUTTER - x + 5, HIDE + 2);
    }
    buttonFace(x + 0.5, by + 0.5, HIDE, HIDE, !lit && on, lit ? colors.accent : colors.surface);
    ctx.strokeStyle = lit || safe ? colors.accent : colors.border;
    if (safe && !lit) ctx.setLineDash([2, 2]);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = lit ? colors.surface : safe ? colors.accent : on ? colors.ink : colors["ink-2"];
    ctx.font = "700 10px system-ui, -apple-system, sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText("S", x + HIDE / 2 + 0.5, by + HIDE / 2 + 1.5);
    ctx.textAlign = "left";
  });
}
// A session's context, turn by turn: each turn's largest request, held to the
// next turn, on the scale of the page's largest.
function drawContext(s, top, h) {
  const ps = sessPrompts[s];
  drawContextSteps(
    ps,
    (k) => P[k],
    (j) => Math.max(ps[j + 1] != null ? P[ps[j + 1]].t : S[s].b, wEnd[ps[j]]),
    top,
    h,
  );
}
// A subagent's context, prompt by prompt, on the same scale.
function drawAgentContext(g, top, h) {
  const js = agentPromptsOf[g];
  drawContextSteps(
    js,
    (j) => AP[j],
    (q) => (js[q + 1] != null ? AP[js[q + 1]].t : Math.max(apEnd[js[q]], agentEnd[g])),
    top,
    h,
  );
}
// Steps of the context of `ks`, each held from its time to `endOf` its
// place in `ks`.
function drawContextSteps(ks, at, endOf, top, h) {
  if (!ks.length || h < 4) return;
  let j = Math.max(0, lowerBound(ks, drawn.a, (k) => at(k).t) - 1);
  const line = new Path2D(),
    area = new Path2D();
  let started = false,
    lastX = 0,
    lastY = 0;
  for (; j < ks.length && at(ks[j]).t <= drawn.b; j++) {
    const p = at(ks[j]);
    if (!p.cx) continue;
    const x1 = Math.max(GUTTER, xOf(p.t)),
      x2 = Math.min(W, xOf(endOf(j)));
    const yy = top + h - Math.max(1, (p.cx / CTX_MAX) * h);
    if (!started) {
      line.moveTo(x1, yy);
      area.moveTo(x1, top + h);
      area.lineTo(x1, yy);
      started = true;
    } else {
      line.lineTo(x1, lastY);
      line.lineTo(x1, yy);
      area.lineTo(x1, lastY);
      area.lineTo(x1, yy);
    }
    line.lineTo(x2, yy);
    area.lineTo(x2, yy);
    lastX = x2;
    lastY = yy;
  }
  if (!started) return;
  area.lineTo(lastX, top + h);
  area.closePath();
  ctx.fillStyle = colors["ink-3"];
  ctx.globalAlpha = 0.18;
  ctx.fill(area);
  ctx.globalAlpha = 1;
  ctx.strokeStyle = colors["ink-2"];
  ctx.lineWidth = 1.2;
  ctx.stroke(line);
  ctx.lineWidth = 1;
}
// The requests `js` of `list`, each a stem as tall as what it measures, on
// the page's one scale: a column of pixels draws its tallest. One taller
// than the row reaches its top, capped in ink. Input stems in three parts,
// bottom to top: read from the cache, written to it, new. A request whose
// cost is unknown is a dotted stem as tall as the row.
function drawRequests(js, list, top, h, m) {
  if (!js.length || h < 4) return;
  const max = REQ_TOP[m];
  const tallest = new Map(),
    unknown = new Set<number>();
  for (let q = lowerBound(js, drawn.a, (j) => list[j][0]); q < js.length && list[js[q]][0] <= drawn.b; q++) {
    const r = list[js[q]],
      x = Math.round(xOf(r[0]));
    if (x < GUTTER || x > W) continue;
    if (m === "cost" && r[7] === null) unknown.add(x);
    else if (!tallest.has(x) || reqValue(tallest.get(x), m) < reqValue(r, m)) tallest.set(x, r);
  }
  const scale = (v) => (max ? (v / max) * h : 0),
    bottom = top + h;
  for (const [x, r] of tallest) {
    if (m !== "input") {
      ctx.fillStyle = colors["ink-2"];
      const hh = Math.min(h, Math.max(1, scale(reqValue(r, m))));
      ctx.fillRect(x - 0.5, bottom - hh, 1, hh);
    } else {
      let y = bottom;
      // A small input still shows, as read from the cache.
      if (scale(r[3] + r[5] + r[6]) < 1) {
        ctx.fillStyle = colors["ink-3"];
        ctx.fillRect(x - 0.5, bottom - 1, 1, 1);
        continue;
      }
      for (const [v, c] of [
        [r[5], "ink-3"],
        [r[6], "ink-2"],
        [r[3], "ink"],
      ] as const) {
        const hh = Math.min(scale(v), y - top);
        if (hh <= 0) continue;
        ctx.fillStyle = colors[c];
        ctx.fillRect(x - 0.5, y - hh, 1, hh);
        y -= hh;
      }
    }
    if (reqValue(r, m) > max) {
      ctx.fillStyle = colors.ink;
      ctx.fillRect(x - 1.5, top, 3, 2);
    }
  }
  ctx.fillStyle = colors["ink-3"];
  for (const x of unknown) if (!tallest.has(x)) for (let y = top; y < bottom; y += 3) ctx.fillRect(x - 0.5, y, 1, 1.5);
}
// The turn whose context is drawn at t: the last one started by then.
export function contextAt(s, t) {
  return lastWith(sessPrompts[s], t, (k) => P[k]);
}
// The subagent's prompt whose context is drawn at t.
export function agentContextAt(g, t) {
  return lastWith(agentPromptsOf[g], t, (j) => AP[j]);
}
const lastWith = (ks, t, at) => {
  let j = lowerBound(ks, t, (k) => at(k).t);
  if (j >= ks.length || at(ks[j]).t > t) j--;
  while (j >= 0 && !at(ks[j]).cx) j--;
  return j >= 0 ? ks[j] : -1;
};
// A lane's colour, picked by hand: a strip along its lane header's edge, a
// faint band across its lane. The page keeps them; an export starts from them.
export const PALETTE = {
  red: "#e5484d",
  orange: "#f76b15",
  yellow: "#e2a336",
  green: "#46a758",
  teal: "#12a594",
  blue: "#0090ff",
  purple: "#8e4ec6",
  pink: "#d6409f",
};
const COLORS_KEY = D.span
  ? "usage-timeline.export.colors." + (D.id || `${D.span[0]}-${D.span[1]}`)
  : "usage-timeline.colors";
type Colours = Readonly<Record<string, keyof typeof PALETTE>>;
/** Whether `c` is the name of a colour of `PALETTE`. */
export const isColour = (c: unknown): c is keyof typeof PALETTE => typeof c === "string" && Object.hasOwn(PALETTE, c);
/** The colours `v` gives the lanes, the names of `PALETTE` only: what the
 * storage or a page's data holds may be anything. */
const ofPalette = (v: unknown): Colours =>
  Object.freeze(Object.fromEntries(Object.entries(v && typeof v === "object" ? v : {}).filter(([, c]) => isColour(c))));
const colours = signal<Colours>(
  (() => {
    try {
      const v: unknown = JSON.parse(env.storage.getItem(COLORS_KEY) || "null");
      return ofPalette(v && typeof v === "object" ? v : init.colors);
    } catch {
      return ofPalette(init.colors);
    }
  })(),
);
/** Each lane's colour, a name of `PALETTE`, by the lane's key. An export
 * holds them. */
export const laneColors: ReadonlySignal<Colours> = colours;
/** Gives the lane `key` the colour `c`, or none where `c` is no name of
 * `PALETTE`, and keeps the colours in storage: the colours, in
 * ui/colors.tsx, do as a right-click on its lane header asks. */
export function setColour(key: string, c: string) {
  const next = { ...colours.peek() };
  if (isColour(c)) next[key] = c;
  else delete next[key];
  colours.value = Object.freeze(next);
  try {
    env.storage.setItem(COLORS_KEY, JSON.stringify(next));
  } catch {}
}
function drawColors(top, first) {
  const lc = laneColors.value;
  for (let li = first; li < lanes.length; li++) {
    const L = lanes[li],
      y = L.y - top + AXIS;
    if (y > H) break;
    const c = PALETTE[lc[laneKey(L)]];
    if (!c || y + L.h < AXIS) continue;
    ctx.fillStyle = c;
    ctx.globalAlpha = 0.07;
    ctx.fillRect(GUTTER, y, W - GUTTER, L.h);
    ctx.globalAlpha = 1;
    ctx.fillRect(0, y + 1, 4, L.h - 2);
  }
}
// A lane's activity in view, a bar along its lane header's foot against its
// group's busiest.
function drawMeters(top, first) {
  ctx.fillStyle = colors["ink-3"];
  ctx.globalAlpha = 0.55;
  for (let li = first; li < lanes.length; li++) {
    const L = lanes[li],
      y = L.y - top + AXIS;
    if (y > H) break;
    if (L.meter > 0 && y + L.h >= AXIS) ctx.fillRect(10, y + L.h - 3, Math.max(2, (GUTTER - 28) * L.meter), 2);
  }
  ctx.globalAlpha = 1;
}
// The lanes not soloed, laid out while more are picked: dimmed.
function drawDimmed(top) {
  ctx.fillStyle = colors.surface;
  ctx.globalAlpha = 0.62;
  for (const L of lanes)
    if (L.dim) {
      const y = L.y - top + AXIS;
      if (y + L.h >= AXIS && y <= H) ctx.fillRect(0, y, W, L.h);
    }
  ctx.globalAlpha = 1;
}
export const groupNames = (g) =>
  g === "repos"
    ? ["repository", "repositories"]
    : g === "sessions"
      ? ["session", "sessions"]
      : ((t) => [t.one, t.many])(RT.find((t) => t.key === g));
export const copyBtnBox = (L, y) => [GUTTER - 3 * HIDE - 14, btnY(L, y)];
// While the page is compact, a session's or a subagent's lane header gives
// it a row per kind, or its band again: left of a session's other buttons.
export const kindsBox = (L, y) => [L.type === "agent" ? GUTTER - HIDE - 6 : GUTTER - 4 * HIDE - 18, btnY(L, y)];
function drawKindsButton(top) {
  const L = lanes[state.head ?? -1];
  if (!state.compact || !L || (L.type !== "session" && L.type !== "agent")) return;
  const [x, y] = kindsBox(L, L.y - top + AXIS),
    on = state.hover && state.hover.kind === "kinds";
  ctx.fillStyle = colors.surface;
  ctx.fillRect(x - 6, y - 1, 6, HIDE + 2);
  ctx.fillStyle = on ? colors.hover : L.one ? colors.surface : colors["surface-2"];
  ctx.strokeStyle = L.one ? colors.border : colors.accent;
  ctx.beginPath();
  ctx.roundRect(x + 0.5, y + 0.5, HIDE, HIDE, 4);
  ctx.fill();
  ctx.stroke();
  // Three rows, or one band.
  ctx.fillStyle = on ? colors.ink : colors["ink-2"];
  if (L.one) for (let r = 0; r < 3; r++) ctx.fillRect(x + 4, y + 4.5 + r * 3, HIDE - 7, 1.5);
  else ctx.fillRect(x + 4, y + 6, HIDE - 7, 5);
}
/** A button's face, opaque over what the lane header shows beneath: its
 * fill, darker while the pointer is on it; its path left for its border. */
function buttonFace(x, y, w, h, on, fill = colors.surface) {
  ctx.fillStyle = fill;
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, 4);
  ctx.fill();
  if (!on) return;
  ctx.fillStyle = colors.hover;
  ctx.fill();
}
function drawCopyButton(top) {
  const L = lanes[state.gut];
  if (!L || L.type !== "session") return;
  const [x, y] = copyBtnBox(L, L.y - top + AXIS),
    on = state.hover && state.hover.kind === "copyRef";
  ctx.fillStyle = colors.surface;
  ctx.fillRect(x - 6, y - 1, 6, HIDE + 2);
  buttonFace(x + 0.5, y + 0.5, HIDE, HIDE, on);
  ctx.strokeStyle = colors.border;
  ctx.stroke();
  // Two sheets, one over the other: copy.
  ctx.strokeStyle = on ? colors.ink : colors["ink-2"];
  ctx.lineWidth = 1.2;
  ctx.beginPath();
  ctx.roundRect(x + 4.5, y + 6.5, 6.5, 6.5, 1);
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(x + 6.5, y + 4.5);
  ctx.lineTo(x + 12, y + 4.5);
  ctx.quadraticCurveTo(x + 13, y + 4.5, x + 13, y + 5.5);
  ctx.lineTo(x + 13, y + 11);
  ctx.stroke();
  ctx.lineWidth = 1;
}
function drawHideButton(top) {
  const L = lanes[state.gut];
  if (!L) return;
  const [x, y] = hideBox(L, L.y - top + AXIS),
    on = state.hover && state.hover.kind === "hide";
  buttonFace(x + 0.5, y + 0.5, HIDE, HIDE, on);
  ctx.strokeStyle = colors.border;
  ctx.stroke();
  ctx.strokeStyle = on ? colors.ink : colors["ink-2"];
  ctx.lineWidth = 1.3;
  ctx.beginPath();
  ctx.moveTo(x + 5.5, y + 5.5);
  ctx.lineTo(x + HIDE - 4.5, y + HIDE - 4.5);
  ctx.moveTo(x + HIDE - 4.5, y + 5.5);
  ctx.lineTo(x + 5.5, y + HIDE - 4.5);
  ctx.stroke();
  ctx.lineWidth = 1;
}
function label(text, y, h, color = colors.ink, sub?, room = GUTTER - 18) {
  ctx.fillStyle = color;
  ctx.font = "12px system-ui, -apple-system, sans-serif";
  ctx.textBaseline = "middle";
  if (sub) {
    ctx.fillText(ellipsize(text, room), 10, y + 10);
    ctx.fillStyle = colors["ink-2"];
    ctx.font = "11px system-ui, -apple-system, sans-serif";
    ctx.fillText(ellipsize(sub, room), 10, y + 24);
  } else ctx.fillText(ellipsize(text, room), 10, y + Math.min(h, CROW) / 2);
}
function drawGroup(L, y) {
  ctx.fillStyle = colors["surface-2"];
  ctx.fillRect(0, y, W, L.h);
  ctx.fillStyle = colors["ink-2"];
  ctx.font = "600 10.5px system-ui, -apple-system, sans-serif";
  ctx.textBaseline = "middle";
  ctx.fillText(L.label.toUpperCase(), 10, y + L.h / 2 + 1);
  for (const d of [-1, 1]) {
    const [x, by] = stepBox(L, y, d),
      can = d > 0 ? L.more : L.less,
      h = state.hover;
    const on = can && h && h.kind === "step" && h.key === L.key && h.d === d;
    ctx.globalAlpha = can ? 1 : 0.4;
    buttonFace(x + 0.5, by + 0.5, STEP, STEP, on);
    ctx.strokeStyle = colors.border;
    ctx.stroke();
    ctx.strokeStyle = on ? colors.ink : colors["ink-2"];
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    const c = STEP / 2 + 0.5;
    ctx.moveTo(x + 4.5, by + c);
    ctx.lineTo(x + STEP - 3.5, by + c);
    if (d > 0) {
      ctx.moveTo(x + c, by + 4.5);
      ctx.lineTo(x + c, by + STEP - 3.5);
    }
    ctx.stroke();
    ctx.lineWidth = 1;
    ctx.globalAlpha = 1;
  }
}
// A group header holds a − and a +, which collapse and expand it a step:
// at the header's edge, left of the × that hides it, or past its name where
// the name leaves no room, the × after them.
export const STEP = 16;
export function stepBox(L, y, d): [number, number] {
  ctx.font = "600 10.5px system-ui, -apple-system, sans-serif";
  const minus = Math.max(
    Math.ceil(10 + ctx.measureText(L.label.toUpperCase()).width + 8),
    GUTTER - HIDE - 16 - 2 * STEP - (L.solo ? HIDE + 4 : 0),
  );
  return [d < 0 ? minus : minus + STEP + 4, y + (L.h - STEP) / 2];
}
// What a group's step does: its header only, one lane for all, a lane each;
// for sessions, then their subagents' rows.
export function stepGroup(key, d) {
  const G = lanes.find((L) => L.type === "group" && L.key === key);
  if (!G || !(d > 0 ? G.more : G.less)) return;
  // The sessions shown that have subagents, by id.
  const ids = lanes.filter((L) => L.type === "session" && L.agents.length).map((L) => S[L.s].id);
  if (d > 0) {
    if (state.shut.has(key)) {
      state.shut = toggled(state.shut, [key], false);
      state.open = { ...state.open, [key]: false };
    } else if (!state.open[key]) state.open = { ...state.open, [key]: true };
    else state.subs = toggled(state.subs, ids, true);
  } else if (key === "sessions" && G.open) state.subs = toggled(state.subs, ids, false);
  else if (state.open[key]) state.open = { ...state.open, [key]: false };
  else state.shut = toggled(state.shut, [key], true);
  relayout();
}
// A group header shows or hides all it holds, keeping how it held them.
export const toggleGroup = (key) => {
  state.shut = toggled(state.shut, [key], !state.shut.has(key));
  relayout();
};
export const openGroup = (key) => {
  state.shut = toggled(state.shut, [key], false);
  state.open = { ...state.open, [key]: true };
};
export const stepOk = (h) => {
  const G = lanes.find((L) => L.type === "group" && L.key === h.key);
  return Boolean(G && (h.d > 0 ? G.more : G.less));
};
function hline(y) {
  ctx.strokeStyle = colors.grid;
  ctx.beginPath();
  ctx.moveTo(0, Math.round(y) + 0.5);
  ctx.lineTo(W, Math.round(y) + 0.5);
  ctx.stroke();
}
export const repoCommits = (L) =>
  L.repos
    ? L.repos.flatMap((r) => commitsBy[r] || []).sort((x, y) => D.commits[x][0] - D.commits[y][0])
    : commitsBy[L.r] || [];
export const repoRels = (L) => (L.repos ? L.repos.flatMap((r) => relBy[r] || []) : relBy[L.r] || []);
function drawSteps(steps, top, bottom, color, alpha, what) {
  const k0 = Math.max(0, lowerBound(steps, drawn.a, (r) => r[0]) - 1);
  let max = stepAt(steps, drawn.a);
  for (let k = k0; k < steps.length && steps[k][0] <= drawn.b; k++) max = Math.max(max, steps[k][1]);
  const scale = (bottom - top - 4) / Math.max(1, max);
  ctx.beginPath();
  ctx.moveTo(GUTTER, bottom);
  let n = stepAt(steps, drawn.a);
  ctx.lineTo(GUTTER, bottom - n * scale);
  for (let k = k0; k < steps.length && steps[k][0] <= drawn.b; k++) {
    const x = Math.max(GUTTER, xOf(steps[k][0]));
    ctx.lineTo(x, bottom - n * scale);
    n = steps[k][1];
    ctx.lineTo(x, bottom - n * scale);
  }
  ctx.lineTo(W, bottom - n * scale);
  ctx.lineTo(W, bottom);
  ctx.closePath();
  ctx.fillStyle = color;
  ctx.globalAlpha = alpha;
  ctx.fill();
  ctx.globalAlpha = 1;
  ctx.fillStyle = colors["ink-2"];
  ctx.font = "10.5px system-ui, sans-serif";
  ctx.textBaseline = "top";
  ctx.textAlign = "right";
  ctx.fillText(max ? `max ${max}` : `no ${what}`, W - 8, top + 1);
  ctx.textAlign = "left";
}
function drawRunning(L, y) {
  const t = RT[L.rt];
  label("Running at once", y, L.h, colors["ink-2"]);
  hline(y + L.h);
  if (markOn("run:" + t.key)) drawSteps(t.running, y + 2, y + L.h - 3, colors[t.color], 0.45, t.many + " running");
}
function drawRepo(L, y) {
  if (L.repos) {
    label("All repositories", y, CROW, colors["ink-2"]);
    if (L.prRow) label("Pull requests", y + CROW - 2, L.h - CROW, colors["ink-3"]);
  } else if (L.pack.hidden)
    label(
      repoNames[L.r],
      y,
      L.h,
      search()?.repo[L.r] ? colors.accent : colors.ink,
      `${counted(L.pack.hidden, "more pull request")}: zoom in`,
    );
  else label(repoNames[L.r], y, L.h, search()?.repo[L.r] ? colors.accent : colors.ink);
  hline(y + L.h);
  const a = drawn.a,
    b = drawn.b,
    qm = search(),
    rl = relLinks();
  if (L.repos && L.prRow) {
    drawSteps(prSteps, y + CROW, y + L.h - 3, colors["ink-3"], 0.55, "pull requests open");
    // Merges, and the selected prompt's pull requests.
    ctx.fillStyle = colors["ink-2"];
    let lastM = -9;
    for (const p of markedPrs)
      if (p.m != null && p.m >= a && p.m <= b) {
        const x = Math.round(xOf(p.m));
        if (x !== lastM) {
          ctx.fillRect(x - 0.5, y + L.h - 6, 1.5, 4);
          lastM = x;
        }
      }
    if (state.sel >= 0)
      for (const i of pPrs[state.sel]) {
        const p = D.prs[i],
          x1 = Math.max(GUTTER, xOf(p.a)),
          x2 = Math.max(x1 + 3, xOf(p.m ?? p.c ?? nowRel));
        ctx.fillStyle = colors.accent;
        ctx.fillRect(x1, y + L.h - 7, x2 - x1, 4);
      }
    if (rl)
      for (const i of rl.prs) {
        if (!L.repos.includes(prRepo[i])) continue;
        const p = D.prs[i],
          x1 = Math.max(GUTTER, xOf(p.a)),
          x2 = Math.max(x1 + 3, xOf(p.m));
        ctx.fillStyle = colors.accent;
        ctx.fillRect(x1, y + L.h - 7, x2 - x1, 4);
      }
  }
  // Pull requests, one per row: opened to merged (filled, a mark where it
  // merged), still open (dashed) or closed unmerged (outline).
  const pk = L.pack || { items: [] },
    h = PRH - 2;
  ctx.textBaseline = "middle";
  for (const i of pk.items) {
    const p = D.prs[i],
      end = p.m ?? p.c ?? nowRel,
      r = pk.row.get(i);
    const x1 = Math.max(GUTTER, xOf(p.a)),
      x2 = Math.min(W + 4, Math.max(x1 + 3, xOf(end))),
      yy = y + CROW + r * PRH;
    ctx.beginPath();
    ctx.roundRect(x1, yy, x2 - x1, h, Math.min(2, h / 2));
    if (p.m != null) {
      ctx.fillStyle = colors.pr;
      ctx.fill();
      if (p.m <= b) {
        ctx.fillStyle = colors["ink-2"];
        ctx.fillRect(x2 - 2, yy, 2, h);
      }
    } else {
      ctx.strokeStyle = colors["ink-3"];
      ctx.setLineDash(p.st === "OPEN" ? [3, 2] : []);
      ctx.stroke();
      ctx.setLineDash([]);
    }
    if (h >= 9 && x2 - x1 > 40) {
      ctx.font = `${Math.min(11, h - 1)}px system-ui, -apple-system, sans-serif`;
      ctx.fillStyle = colors.ink;
      const name = (L.repos ? p.r.split("/")[1] : "") + prNum(p) + " " + p.x;
      ctx.fillText(ellipsize(name, x2 - x1 - 10), x1 + 4, yy + h / 2 + 0.5);
    }
    if ((state.sel >= 0 && p.k === state.sel) || (qm && qm.pr[i]) || (rl && rl.prs.has(i))) {
      ctx.strokeStyle = colors.accent;
      ctx.lineWidth = 2;
      ctx.strokeRect(x1 - 2, yy - 2, x2 - x1 + 4, h + 4);
      ctx.lineWidth = 1;
    }
    if (picked("pr", i)) {
      ctx.strokeStyle = colors.ink;
      ctx.lineWidth = 2;
      ctx.strokeRect(x1 - 3.5, yy - 3.5, x2 - x1 + 7, h + 7);
      ctx.lineWidth = 1;
    }
    if (state.hover && state.hover.kind === "pr" && state.hover.i === i) {
      ctx.strokeStyle = colors.ink;
      ctx.lineWidth = 1.5;
      ctx.strokeRect(x1 - 1.5, yy - 1.5, x2 - x1 + 3, h + 3);
      ctx.lineWidth = 1;
    }
  }
  // Commits.
  let last = -9;
  for (const i of repoCommits(L)) {
    const c = D.commits[i];
    if (c[0] < a || c[0] > b) continue;
    const x = Math.round(xOf(c[0]));
    const selected = (state.sel >= 0 && c[5] === state.sel) || (qm && qm.commit[i]) || (rl && rl.commits.has(i)),
      mine = picked("commit", i);
    if (!mine && !markOn("commit")) continue;
    if (x === last && !selected && !mine) continue;
    last = x;
    ctx.fillStyle = selected ? colors.accent : c[4] >= 0 ? colors.ink : colors["ink-3"];
    ctx.fillRect(x - (selected ? 1 : 0.5), y + 4, selected ? 3 : 1.5, CROW - 8);
    if (mine) {
      ctx.strokeStyle = colors.ink;
      ctx.lineWidth = 1.5;
      ctx.strokeRect(x - 3.5, y + 1.5, 8, CROW - 3);
      ctx.lineWidth = 1;
    }
  }
  // Releases.
  for (const i of repoRels(L)) {
    const r = D.releases[i];
    if (r.t < a || r.t > b || (!markOn("release") && !picked("release", i))) continue;
    const x = xOf(r.t),
      yy = y + CROW / 2;
    ctx.fillStyle = (qm && qm.rel[i]) || (rl && rl.rels.has(i)) ? colors.accent : colors.ink;
    ctx.beginPath();
    ctx.moveTo(x, yy - 5);
    ctx.lineTo(x + 5, yy);
    ctx.lineTo(x, yy + 5);
    ctx.lineTo(x - 5, yy);
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = colors.surface;
    ctx.lineWidth = 1.5;
    ctx.stroke();
    ctx.lineWidth = 1;
    if (picked("release", i)) {
      ctx.strokeStyle = colors.ink;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(x, yy - 8);
      ctx.lineTo(x + 8, yy);
      ctx.lineTo(x, yy + 8);
      ctx.lineTo(x - 8, yy);
      ctx.closePath();
      ctx.stroke();
      ctx.lineWidth = 1;
    }
  }
}
// A repository's releases in time order; what a release holds, the commits
// written and the pull requests merged since the one before it; and the
// release a commit or a merge went out in, the repository's next.
const relSorted = (r) => (relBy[r] || []).slice().sort((x, y) => D.releases[x].t - D.releases[y].t);
export function releaseParts(i) {
  const r = D.releases[i],
    ri = repoOf(r.r),
    list = relSorted(ri),
    j = list.indexOf(i),
    prev = j > 0 ? list[j - 1] : -1;
  const from = prev >= 0 ? D.releases[prev].t : -Infinity;
  return {
    prev,
    from,
    commits: (commitsBy[ri] || []).filter((k) => D.commits[k][0] > from && D.commits[k][0] <= r.t),
    prs: (prsBy[ri] || []).filter((k) => D.prs[k].m != null && D.prs[k].m > from && D.prs[k].m <= r.t),
  };
}
const releaseAt = (ri, t) => relSorted(ri).find((k) => D.releases[k].t >= t) ?? -1;
export const releaseOf = (q) =>
  q.k === "commit"
    ? releaseAt(D.commits[q.i][1], D.commits[q.i][0])
    : q.k === "pr" && D.prs[q.i].m != null
      ? releaseAt(prRepo[q.i], D.prs[q.i].m)
      : -1;
// What the release open in the panel holds, or the release of the commit or
// pull request open: lit on the timeline.
let relCache = { q: undefined, v: null };
function relLinks() {
  const q = state.pick;
  if (relCache.q === q) return relCache.v;
  let v = null;
  if (q && q.k === "release") {
    const p = releaseParts(q.i);
    v = { commits: new Set(p.commits), prs: new Set(p.prs), rels: new Set() };
  } else if (q && (q.k === "commit" || q.k === "pr")) {
    const k = releaseOf(q);
    if (k >= 0) v = { commits: new Set(), prs: new Set(), rels: new Set([k]) };
  }
  relCache = { q, v };
  return v;
}
// The calls open in the panel or pointed at.
const litCalls = () =>
  [
    state.pick && state.pick.k === "call" ? state.pick.i : -1,
    state.hover && state.hover.kind === "call" ? state.hover.i : -1,
  ].filter((i) => i >= 0);
function drawItem(L, y) {
  const t = RT[L.rt],
    im = t.items[L.i],
    qm = search(),
    on = picked("item", L.i, L.rt) || litCalls().some((i) => t.callItem[i] === L.i);
  if (on) {
    ctx.fillStyle = colors.band;
    ctx.fillRect(0, y + 1, W, L.h - 2);
  }
  label(im.n, y, L.h, qm && qm.item[L.rt][L.i] ? colors.accent : on ? colors.ink : colors["ink-2"]);
  const end = im.d ?? im.l;
  const x1 = Math.max(GUTTER, xOf(im.c)),
    x2 = Math.min(W, xOf(end));
  const lifeOn = markOn("life:" + t.key);
  if (lifeOn) {
    ctx.strokeStyle = colors.axis;
    ctx.beginPath();
    ctx.moveTo(x1, y + L.h / 2 + 0.5);
    ctx.lineTo(x2, y + L.h / 2 + 0.5);
    ctx.stroke();
  }
  ctx.fillStyle = colors[t.color];
  ctx.globalAlpha = 0.55;
  if (markOn("run:" + t.key))
    for (const r of im.r) {
      if (r[0] > drawn.b || r[1] < drawn.a) continue;
      const a = Math.max(GUTTER, xOf(r[0])),
        b = Math.max(a + 2, xOf(r[1]));
      ctx.beginPath();
      ctx.roundRect(a, y + 4, b - a, L.h - 8, 2);
      ctx.fill();
    }
  ctx.globalAlpha = 1;
  if (lifeOn && im.d != null && im.d >= drawn.a && im.d <= drawn.b) {
    ctx.fillStyle = colors["ink-2"];
    ctx.fillRect(xOf(im.d) - 1, y + 3, 2, L.h - 6);
  }
  // Its calls, a tick each: failed ones red, the selected turn's and the ones
  // found blue.
  const cs = t.itemCalls[L.i];
  let lastX = -9;
  for (let j = lowerBound(cs, drawn.a, (k) => cS[k]); j < cs.length && cS[cs[j]] <= drawn.b; j++) {
    const i = cs[j];
    if ((cF[i] & 1 && !markOn("subagent")) || !markOn(kindMark[cK[i]])) continue;
    const x = Math.round(xOf(cS[i])),
      hot = (state.sel >= 0 && cP[i] === state.sel) || (qm && qm.call[i]),
      bad = cF[i] & 2 && markOn("error");
    if (x === lastX && !hot && !bad) continue;
    lastX = x;
    ctx.fillStyle = hot ? colors.accent : bad ? colors.critical : colors.ink;
    ctx.globalAlpha = hot || bad ? 1 : 0.55;
    ctx.fillRect(x - 0.5, y + 2, 1.5, L.h - 4);
  }
  ctx.globalAlpha = 1;
}
// Where all the resources share a lane, the one a lit call used, named at
// the call.
function drawUsedItem(L, y) {
  const t = RT[L.rt];
  for (const i of new Set(litCalls())) {
    const m = t.callItem[i];
    if (m < 0 || cS[i] < drawn.a || cS[i] > drawn.b) continue;
    const x = Math.round(xOf(cS[i]));
    if (x < GUTTER) continue;
    ctx.fillStyle = colors.ink;
    ctx.fillRect(x - 0.5, y + 2, 1.5, L.h - 4);
    ctx.font = "11px system-ui, -apple-system, sans-serif";
    ctx.textBaseline = "top";
    const w = ctx.measureText(t.items[m].n).width,
      tx = x + 5 + w > W - 4 ? x - 5 - w : x + 5;
    ctx.fillStyle = colors.surface;
    ctx.fillRect(tx - 2, y + 3, w + 4, 14);
    ctx.fillStyle = colors.ink;
    ctx.fillText(t.items[m].n, tx, y + 5);
  }
}
// A fork sits under its parent, indented one step per generation; its
// subagents' rows one step more.
const indOf = (s) => (S[s].d ? Math.min(S[s].d - 1, 3) * (GUTTER > 150 ? 10 : 4) : 0);
// A lane's measure rows, named at the right of its header where it has
// room, as its call rows are.
const measureName = (m, top, h) => {
  if (GUTTER <= 150 || h < 12) return;
  ctx.font = "10px system-ui, -apple-system, sans-serif";
  ctx.fillStyle = colors["ink-3"];
  ctx.textAlign = "right";
  ctx.fillText(m[0].toUpperCase() + m.slice(1), GUTTER - 8, top + h / 2);
  ctx.textAlign = "left";
};
const kindNames = (top, rh = RH) => {
  if (rh < 10) return;
  ctx.font = "10px system-ui, -apple-system, sans-serif";
  ctx.fillStyle = colors["ink-3"];
  ctx.textAlign = "right";
  VK.forEach((k, r) => ctx.fillText(KINDS[k].n, GUTTER - 8, top + r * rh + rh / 2));
  ctx.textAlign = "left";
};
// A session with subagents in view: the button on its lane header that opens
// their rows, under its name where the lane has room, else beside its
// project; on a header of one line, left of the header's buttons.
export function subsBox(L, y) {
  ctx.font = "10.5px system-ui, -apple-system, sans-serif";
  const text = `${L.open ? "▾" : "▸"} ${counted(L.agents.length, "subagent")}`,
    w = Math.ceil(ctx.measureText(text).width) + 12,
    below = L.h >= 46;
  return {
    text,
    w,
    h: 14,
    x: below ? 10 + indOf(L.s) : L.h >= 30 ? GUTTER - 8 - w : kindsBox(L, y)[0] - 4 - w,
    y: below ? y + 31 : L.h >= 30 ? y + 17 : y + (L.h - 14) / 2,
    below,
  };
}
function drawSubsButton(L, y) {
  const b = subsBox(L, y),
    h = state.hover,
    on = h && h.kind === "subs" && h.s === L.s;
  ctx.fillStyle = on ? colors.hover : L.open ? colors["surface-2"] : colors.surface;
  ctx.strokeStyle = colors.border;
  ctx.beginPath();
  ctx.roundRect(b.x + 0.5, b.y + 0.5, b.w, b.h, 7);
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle = on || L.open ? colors.ink : colors["ink-2"];
  ctx.textBaseline = "middle";
  ctx.fillText(b.text, b.x + 6, b.y + b.h / 2 + 1);
  return b;
}
function drawCalls(top) {
  // Session backgrounds first, and their subagents'.
  const named = RH >= 10 && GUTTER > 150;
  for (let li = 0; li < lanes.length; li++) {
    const L = lanes[li];
    if (L.type !== "session" && L.type !== "agent" && L.type !== "sessionAll") continue;
    const y = L.y - top + AXIS;
    if (y + L.h < AXIS || y > H) continue;
    if (L.type === "sessionAll") {
      label(
        "All sessions",
        y,
        L.h,
        colors.ink,
        L.one ? null : counted(L.ss.length, "session"),
        named && !L.one ? GUTTER - 70 : GUTTER - 18,
      );
      if (named && !L.one) kindNames(y + PROW + 3);
      ctx.fillStyle = colors["surface-2"];
      const callh = rhOf(L) * rowsOf(L);
      for (const i of L.ss) {
        const a = Math.max(GUTTER, xOf(S[i].a)),
          b = Math.min(W, xOf(S[i].b));
        if (b > a && callh) ctx.fillRect(a, y + PROW + 2, b - a, callh + 2);
      }
      hline(y + L.h);
      if (state.sel >= 0 && L.ss.includes(P[state.sel].s)) {
        const p = P[state.sel],
          x1 = Math.max(GUTTER, xOf(p.t)),
          x2 = Math.max(x1 + 2, xOf(pEnd[state.sel]));
        ctx.fillStyle = colors.band;
        ctx.fillRect(x1, y + 1, x2 - x1, L.h - 2);
      }
      continue;
    }
    if (L.type === "agent") {
      const g = L.a,
        cs = agentCalls[g],
        ind = indOf(L.s) + (GUTTER > 150 ? 12 : 6),
        room = (named && !L.one ? GUTTER - 70 : GUTTER - 18) - ind;
      const known = AG[g][1] >= 0;
      ctx.save();
      ctx.translate(ind, 0);
      label(
        "↳ " + agentName(g),
        y,
        L.h,
        colors.ink,
        L.h >= 34
          ? `${known ? "Subagent · " : ""}${counted(cs.length, "call")} · ${fmtDur(agentEnd[g] - cS[cs[0]])}`
          : null,
        room,
      );
      ctx.restore();
      if (named && !L.one) kindNames(y + callTop(L));
      const a = Math.max(GUTTER, xOf(cS[cs[0]])),
        b = Math.min(W, xOf(agentEnd[g])),
        callh = rhOf(L) * rowsOf(L);
      ctx.fillStyle = colors["surface-2"];
      if (callh) ctx.fillRect(a, y + callTop(L) - 1, Math.max(1, b - a), callh + 2);
      const ams = agentMeasures(g);
      for (const [m, top, h] of measureRows(ams, y + L.h - agentMeasureH(g))) {
        if (m === "context") drawAgentContext(g, top, h - 3);
        else drawRequests(agentReqs[g], AREQ, top, h - 3, m);
        if (!L.one && (named || top + h / 2 >= y + 34)) measureName(m, top, h - 3);
      }
      hline(y + L.h);
      // The selected turn, where it holds the subagent's calls.
      if (state.sel >= 0 && P[state.sel].s === L.s && cs.some((i) => cP[i] === state.sel)) {
        const p = P[state.sel],
          x1 = Math.max(GUTTER, xOf(p.t)),
          x2 = Math.max(x1 + 2, xOf(Math.max(pEnd[state.sel], agentEnd[g])));
        ctx.fillStyle = colors.band;
        ctx.fillRect(x1, y + 1, x2 - x1, L.h - 2);
      }
      // The subagent's turn open in the panel.
      if (state.pick && state.pick.k === "aprompt" && AP[state.pick.i].g === g) {
        const j = state.pick.i,
          x1 = Math.max(GUTTER, xOf(AP[j].t)),
          x2 = Math.max(x1 + 2, xOf(apEnd[j]));
        ctx.fillStyle = colors.band;
        ctx.fillRect(x1, y + 1, x2 - x1, L.h - 2);
      }
      continue;
    }
    const s = S[L.s];
    const ind = indOf(L.s),
      subs = L.agents.length ? subsBox(L, y) : null;
    const room = (named && !L.one ? GUTTER - 70 : GUTTER - 18) - ind - (subs && !subs.below ? GUTTER - 2 - subs.x : 0);
    ctx.save();
    ctx.translate(ind, 0);
    label(
      (s.d ? "↳ " : "") + sessionName(L.s),
      y,
      L.h,
      search()?.session[L.s] ? colors.accent : colors.ink,
      L.h >= 30 ? `${D.projects[s.p]} · ${s.id}` : null,
      room,
    );
    ctx.restore();
    if (subs) drawSubsButton(L, y);
    const rh = rhOf(L),
      callh = rh * rowsOf(L);
    if (GUTTER > 150 && !L.one) kindNames(y + PROW + 3, rh);
    const a = Math.max(GUTTER, xOf(s.a)),
      b = Math.min(W, xOf(s.b));
    ctx.fillStyle = colors["surface-2"];
    if (callh) ctx.fillRect(a, y + PROW + 2, Math.max(1, b - a), callh + 2);
    for (const [m, top, h] of measureRows(SHOWN, y + PROW + 3 + callh + 2)) {
      if (m === "context") drawContext(L.s, top, h - 3);
      else drawRequests(sessReqs[L.s], REQ, top, h - 3, m);
      // Clear of the header's two lines and its subagents' button.
      if (!L.one && (named || top + h / 2 >= y + 34)) measureName(m, top, h - 3);
    }
    hline(y + L.h);
    // Where it forked from its parent.
    if (s.f != null && s.ft >= drawn.a && s.ft <= drawn.b && markOn("branch")) {
      const x = Math.round(xOf(s.ft)) + 0.5,
        r = Math.min(4, PROW * 0.32);
      ctx.strokeStyle = colors["ink-2"];
      ctx.lineWidth = 1;
      ctx.setLineDash([2, 2]);
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(x, y + PROW / 2 - r);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.beginPath();
      ctx.arc(x, y + PROW / 2, r, 0, 2 * Math.PI);
      ctx.stroke();
    }
    // The session open in the panel, and the selected prompt's turn.
    if (picked("session", L.s)) {
      ctx.fillStyle = colors.band;
      ctx.fillRect(a, y + 1, Math.max(1, b - a), L.h - 2);
    }
    if (state.sel >= 0 && P[state.sel].s === L.s) {
      const p = P[state.sel],
        x1 = Math.max(GUTTER, xOf(p.t)),
        x2 = Math.max(x1 + 2, xOf(pEnd[state.sel]));
      ctx.fillStyle = colors.band;
      ctx.fillRect(x1, y + 1, x2 - x1, L.h - 2);
    }
  }
  const va = drawn.a,
    vb = drawn.b,
    lo = lowerBound(cS, va - maxDur, (v) => v);
  const paths = [[], []].map(() => colors.kinds.map(() => new Path2D()));
  const errs = new Path2D(),
    failsPicked = new Path2D(),
    found = new Path2D(),
    qm = search();
  const lastX = new Map();
  // What the calls are drawn by, read once for them all.
  const fsel = state.fsel,
    kindOn = kindMark.map((m) => markOn(m)),
    subagentOn = markOn("subagent"),
    errorOn = markOn("error");
  for (let i = lo; i < N && cS[i] <= vb; i++) {
    // A subagent's call in its own row where it has one, at full strength.
    const gl = cA[i] >= 0 ? agentLane[cA[i]] : -1,
      ln = gl >= 0 ? gl : sessionLane[cSe[i]];
    if (ln < 0) continue;
    const e = cS[i] + cD[i];
    if (e < va) continue;
    if ((cF[i] & 1 && !subagentOn) || !kindOn[cK[i]]) continue;
    const side = gl >= 0 ? 0 : cF[i] & 1;
    const L = lanes[ln],
      y = L.y - top + AXIS;
    if (y + L.h < AXIS || y > H) continue;
    const k = cK[i],
      x1 = Math.max(GUTTER, xOf(cS[i])),
      w = Math.max(1, xOf(e) - x1),
      RH = rhOf(L),
      r = rowOf(L, k);
    if (r < 0) continue;
    const ry = y + callTop(L) + r * RH;
    const key = (ln * KINDS.length + k) * 2 + side,
      px = Math.floor(x1);
    if (RH < 1) continue;
    if (cF[i] & 2 && errorOn) {
      errs.rect(px, ry + RH - 1.5, Math.max(2, w), 2);
      if (fsel && failMatch(i)) failsPicked.rect(px - 2.5, ry - 2.5, Math.max(2, w) + 5, RH + 4);
    }
    if (qm && qm.call[i]) found.rect(px - 2.5, ry - 2.5, Math.max(2, w) + 5, RH + 4);
    if (w < 1.5 && lastX.get(key) === px) continue;
    lastX.set(key, px);
    paths[side][k].rect(x1, ry, w, RH - 1);
  }
  for (let side = 0; side < 2; side++) {
    ctx.globalAlpha = side ? 0.42 : 1;
    paths[side].forEach((p, k) => {
      ctx.fillStyle = colors.kinds[k];
      ctx.fill(p);
    });
  }
  ctx.globalAlpha = 1;
  ctx.fillStyle = colors.critical;
  ctx.fill(errs);
  if (state.fsel) {
    ctx.strokeStyle = colors.critical;
    ctx.lineWidth = 1.5;
    ctx.stroke(failsPicked);
    ctx.lineWidth = 1;
  }
  if (qm) {
    ctx.strokeStyle = colors.accent;
    ctx.lineWidth = 1.5;
    ctx.stroke(found);
    ctx.lineWidth = 1;
  }
}
// Where a call is drawn, [x, y, w, h] each: in its session's or its
// subagent's lane, and a tick in the lane of each resource it was tied to.
function callPlaces(i, top) {
  const out = [],
    gl = cA[i] >= 0 ? agentLane[cA[i]] : -1,
    L = lanes[gl >= 0 ? gl : sessionLane[cSe[i]]];
  if (cS[i] > drawn.b || cS[i] + cD[i] < drawn.a) return out;
  const x1 = Math.max(GUTTER, xOf(cS[i])),
    w = Math.max(2, xOf(cS[i] + cD[i]) - x1);
  if (L && kRow[cK[i]] >= 0 && (gl >= 0 || !(cF[i] & 1) || markOn("subagent")))
    out.push([x1, L.y - top + AXIS + callTop(L) + rowOf(L, cK[i]) * rhOf(L), w, rhOf(L) - 1]);
  if (!(cF[i] & 1) || markOn("subagent"))
    for (const t of RT) {
      const m = t.callItem[i];
      if (m < 0) continue;
      const IL = lanes.find((L) => L.type === "item" && RT[L.rt] === t && L.i === m);
      if (IL && cS[i] >= drawn.a) out.push([Math.round(xOf(cS[i])) - 0.5, IL.y - top + AXIS + 2, 1.5, IL.h - 4]);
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
    const p = m.kind === "msg" ? P[m.k] : AP[m.k],
      L = lanes[m.kind === "msg" ? sessionLane[P[m.k].s] : agentLane[AP[m.k].g]];
    if (L) {
      const x = Math.round(xOf(p.t + m.off)),
        th = m.ans ? 7 : 4;
      ctx.strokeStyle = colors.accent;
      ctx.strokeRect(x - 4, L.y - top + AXIS + PROW - th - 2.5, 8, th + 6);
    }
  }
  ctx.lineWidth = 1;
}
function drawSessionOverlay(L, y, s = L.s) {
  const ps = sessPrompts[s],
    qm = search();
  // Where its context was compacted: a dashed line across the lane, a
  // chevron on the prompt row. Where the API failed: a red ring.
  ctx.strokeStyle = colors["ink-2"];
  ctx.lineWidth = 1;
  if (markOn("compaction"))
    for (const j of sessCompactions[s]) {
      const t = COMPACTIONS[j][0];
      if (t < drawn.a || t > drawn.b) continue;
      const x = Math.round(xOf(t)) + 0.5;
      if (x < GUTTER) continue;
      ctx.setLineDash([2, 2]);
      ctx.beginPath();
      ctx.moveTo(x, y + PROW * 0.55);
      ctx.lineTo(x, y + L.h - 2);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.beginPath();
      ctx.moveTo(x - 3.5, y + PROW * 0.2);
      ctx.lineTo(x, y + PROW * 0.5);
      ctx.lineTo(x + 3.5, y + PROW * 0.2);
      ctx.stroke();
    }
  ctx.strokeStyle = colors.critical;
  ctx.lineWidth = 1.4;
  if (markOn("apiError"))
    for (const j of sessApiErrors[s]) {
      const t = API_ERRORS[j][0];
      if (t < drawn.a || t > drawn.b) continue;
      const x = xOf(t);
      if (x < GUTTER) continue;
      ctx.beginPath();
      ctx.arc(x, y + PROW / 2, 3, 0, 7);
      ctx.stroke();
    }
  ctx.lineWidth = 1;
  const k0 = lowerBound(ps, drawn.a, (j) => P[j].t);
  drawMessages(ps.length, (q) => P[ps[q]], k0, y);
  let lastX = -9;
  for (let q = k0; q < ps.length; q++) {
    const i = ps[q],
      p = P[i];
    if (p.t > drawn.b) break;
    if (!markOn(p.k === 4 ? "+notification" : "prompt") && i !== state.sel) continue;
    const x = xOf(p.t),
      selected = i === state.sel;
    const match = qm && qm.prompt[i];
    if (Math.abs(x - lastX) < 1 && !selected && !match) continue;
    lastX = x;
    if (p.k <= 2) {
      ctx.strokeStyle = colors.ink;
      ctx.globalAlpha = selected ? 0.9 : 0.22;
      ctx.beginPath();
      ctx.moveTo(Math.round(x) + 0.5, y + PROW);
      ctx.lineTo(Math.round(x) + 0.5, y + L.h - 2);
      ctx.stroke();
      ctx.globalAlpha = 1;
      const hw = Math.min(7, PROW * 0.42);
      ctx.beginPath();
      ctx.moveTo(x - hw, y + 1);
      ctx.lineTo(x + hw, y + 1);
      ctx.lineTo(x, y + PROW - 1);
      ctx.closePath();
      if (p.k === 0) {
        ctx.fillStyle = selected ? colors.accent : colors.ink;
        ctx.fill();
      } else {
        ctx.strokeStyle = selected ? colors.accent : colors.ink;
        ctx.lineWidth = 1.2;
        ctx.stroke();
        ctx.lineWidth = 1;
      }
    } else {
      ctx.strokeStyle = p.k === 3 ? colors.ink : colors["ink-3"];
      ctx.beginPath();
      ctx.arc(x, y + PROW / 2, 2.6, 0, 7);
      ctx.stroke();
    }
    if (match) {
      ctx.strokeStyle = colors.accent;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(x, y + PROW / 2, 7, 0, 7);
      ctx.stroke();
      ctx.lineWidth = 1;
    }
  }
}
// The agent's messages, on the prompts' row: a tick each, half the row's
// height, the row's whole height where it answered. The lane's n prompts in
// time order, at(q) the q-th, from k0 the first in view.
function drawMessages(n, at, k0, y) {
  for (const [key, h, color, mark] of [
    ["am", Math.round(PROW / 2), colors["ink-2"], "msg"],
    ["aa", PROW, colors.ink, "answer"],
  ]) {
    if (!markOn(mark)) continue;
    ctx.fillStyle = color;
    let lastM = -9;
    for (let q = Math.max(0, k0 - 1); q < n && at(q).t <= drawn.b; q++) {
      const p = at(q);
      if (!p[key]) continue;
      for (const off of p[key]) {
        const x = Math.round(xOf(p.t + off));
        if (x === lastM || x < GUTTER || x > W) continue;
        lastM = x;
        ctx.fillRect(x - (key === "aa" ? 1 : 0.75), y + PROW + 1 - h, key === "aa" ? 2 : 1.5, h);
      }
    }
  }
}
// A subagent's prompts: a ▼ in the colour of the calls that start
// subagents, its messages under it.
function drawAgentOverlay(L, y) {
  if (!AP.length) return;
  const js = agentPromptsOf[L.a],
    k0 = lowerBound(js, drawn.a, (j) => AP[j].t);
  drawMessages(js.length, (q) => AP[js[q]], k0, y);
  const fill = apKind >= 0 ? colors.kinds[apKind] : colors["ink-2"],
    hw = Math.min(7, PROW * 0.42);
  let lastX = -9;
  for (let q = k0; q < js.length && AP[js[q]].t <= drawn.b; q++) {
    const x = xOf(AP[js[q]].t),
      on = picked("aprompt", js[q]);
    if ((Math.abs(x - lastX) < 1 || !markOn("aprompt")) && !on) continue;
    lastX = x;
    ctx.strokeStyle = colors.ink;
    ctx.globalAlpha = on ? 0.9 : 0.22;
    ctx.beginPath();
    ctx.moveTo(Math.round(x) + 0.5, y + PROW);
    ctx.lineTo(Math.round(x) + 0.5, y + L.h - 2);
    ctx.stroke();
    ctx.globalAlpha = 1;
    ctx.beginPath();
    ctx.moveTo(x - hw, y + 1);
    ctx.lineTo(x + hw, y + 1);
    ctx.lineTo(x, y + PROW - 1);
    ctx.closePath();
    ctx.fillStyle = on ? colors.accent : fill;
    ctx.fill();
  }
}
// Where an element a marker is anchored to is drawn, [x, y] on the canvas,
// or null where it is not in view: a call's place, the middle of a prompt's
// or a release's mark, or a session's start on its prompt row.
function markedAt(t: Target, top: number): [number, number] | null {
  const at = (L, time: number, dy: number): [number, number] | null =>
    L && time >= drawn.a && time <= drawn.b ? [xOf(time), L.y - top + AXIS + dy] : null;
  const repoLane = (r: number) =>
    lanes.find((L) => L.type === "repo" && L.r === r) ?? lanes.find((L) => L.type === "repoAll" && L.repos.includes(r));
  switch (t.k) {
    case "session":
      return at(lanes[sessionLane[t.i]], Math.max(S[t.i].a, drawn.a), PROW / 2);
    case "turn":
      return at(lanes[sessionLane[P[t.i].s]], P[t.i].t, PROW / 2);
    case "aprompt": {
      const g = AP[t.i].g;
      return at(lanes[agentLane[g] >= 0 ? agentLane[g] : sessionLane[AG[g][0]]], AP[t.i].t, PROW / 2);
    }
    case "call": {
      const p = callPlaces(t.i, top)[0];
      return p ? [p[0], p[1] + p[3] / 2] : null;
    }
    case "commit":
      return at(repoLane(D.commits[t.i][1]), D.commits[t.i][0], CROW / 2);
    case "release":
      return at(repoLane(repoOf(D.releases[t.i].r)), D.releases[t.i].t, CROW / 2);
    case "pr": {
      const L = repoLane(prRepo[t.i]),
        row = L?.pack?.row.get(t.i);
      return at(L, Math.max(D.prs[t.i].a, drawn.a), row != null ? CROW + row * PRH + PRH / 2 : CROW / 2);
    }
    case "item": {
      const L = lanes.find((L) => L.type === "item" && L.rt === t.rt && L.i === t.i),
        c = RT[t.rt].items[t.i].c;
      return c == null ? null : at(L, Math.max(c, drawn.a), L ? L.h / 2 : 0);
    }
  }
}
// The elements markers are anchored to: a ring in the markers' colour.
function drawMarked(top) {
  if (!markers.value.length) return;
  ctx.strokeStyle = colors.marker;
  ctx.lineWidth = 2;
  for (const m of markers.value) {
    const t = targetOf(m),
      p = t && markedAt(t, top);
    if (!p || p[0] < GUTTER) continue;
    ctx.beginPath();
    ctx.arc(p[0], p[1], 6, 0, 7);
    ctx.stroke();
  }
  ctx.lineWidth = 1;
}
function drawHover(top) {
  const h = state.hover;
  if (!h) return;
  ctx.strokeStyle = colors.ink;
  ctx.lineWidth = 1.5;
  // A message's tick.
  if (h.kind === "msg" || h.kind === "amsg") {
    const p = h.kind === "msg" ? P[h.k] : AP[h.k],
      L = lanes[h.kind === "msg" ? sessionLane[P[h.k].s] : agentLane[AP[h.k].g]];
    if (L) {
      const x = Math.round(xOf(p.t + h.off)),
        th = h.ans ? 7 : 4;
      ctx.strokeRect(x - 3, L.y - top + AXIS + PROW - th - 1.5, 6, th + 4);
    }
  }
  // A call, in every lane that shows it.
  if (h.kind === "call")
    for (const [x, y, w, hh] of callPlaces(h.i, top)) ctx.strokeRect(x - 1.5, y - 1.5, w + 3, hh + 3);
  ctx.lineWidth = 1;
}
