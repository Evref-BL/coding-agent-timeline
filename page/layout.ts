// Where each lane goes and how tall it is: the rows, the vertical zoom and
// the canvas's size.

import {
  AG,
  AP,
  D,
  KINDS,
  P,
  RT,
  S,
  agentCalls,
  agentEnd,
  cD,
  cS,
  commitsBy,
  kindMark,
  maxDur,
  nowRel,
  prRepo,
  prsBy,
  relBy,
  repoNames,
  sessAgents,
  sessCalls,
  sessPrompts,
} from "./data.ts";
import { lowerBound } from "./format.ts";
import { signal, type ReadonlySignal } from "@preact/signals";
import { init, markOn, prMark, state, view } from "./state.ts";
import { spacer, tl, wrap } from "./dom.ts";
import { play } from "./playback.ts";
import { noteRange } from "./zoom.ts";
import {
  callsIn,
  itemKey,
  order,
  ordered,
  repoBusy,
  repoKey,
  shownItem0,
  shownRepo,
  shownRepo0,
  shownSession0,
  soloOn,
  soloPick,
  soloed,
  sortLanes,
} from "./lanes.ts";
import { draw, drawAll } from "./draw.ts";
import { drawOverview } from "./overview.ts";
import { placeFold, syncRange } from "./history.ts";

// ---- Layout ---------------------------------------------------------------
export let GUTTER = 210;
export const AXIS = 28,
  GROUP = 22,
  FOLD_W = 32;
export let ITEM = 16,
  PROW = 11,
  KROW = 5,
  SESSION = 50,
  AGENT = 38,
  PRH = 6,
  CROW = 18,
  RUN = 34;
// The kinds of call shown, a row each: the rows of those the legend hides go
// to the others, which share the room all the kinds' rows take. kRow[k] is
// kind k's row, -1 where hidden; RH a row's height, CALLH all of them.
export let VK = [],
  kRow = new Int32Array(KINDS.length),
  RH = 5,
  CALLH = 0;
try {
  state.vz = Math.min(4, Math.max(0.6, +localStorage.getItem("usage-timeline.vz") || 1));
} catch {
  state.vz = 1;
}
function applySizes() {
  const v = state.vz;
  KROW = Math.max(3, Math.round(5 * v));
  PROW = Math.round(Math.min(18, Math.max(11, 11 + 2.5 * (v - 1))));
  VK = KINDS.map((k, i) => i).filter((i) => markOn(kindMark[i]));
  kRow.fill(-1);
  VK.forEach((k, r) => {
    kRow[k] = r;
  });
  RH = VK.length ? Math.floor((KINDS.length * KROW) / VK.length) : 0;
  CALLH = RH * VK.length;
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
export let CTXH = 0;
const HEIGHTS_KEY = D.span
  ? "usage-timeline.export.heights." + (D.id || `${D.span[0]}-${D.span[1]}`)
  : "usage-timeline.heights";
type Scales = Readonly<Record<string, number>>;
const scales = signal<Scales>(
  Object.freeze(
    (() => {
      try {
        const v = JSON.parse(localStorage.getItem(HEIGHTS_KEY) || "null");
        return v && typeof v === "object" ? v : init.heights || {};
      } catch {
        return init.heights || {};
      }
    })(),
  ),
);
/** Each session lane's call rows' height, as a factor of the others', by
 * the lane's key. An export holds them. */
export const laneScale: ReadonlySignal<Scales> = scales;
/** Gives the lane `key` rows `f` times the others' height, or, with `null`,
 * the others' height again. */
export function setLaneScale(key: string, f: number | null) {
  const next = { ...scales.peek() };
  if (f == null) delete next[key];
  else next[key] = f;
  scales.value = Object.freeze(next);
}
/** Keeps the heights in storage. */
export const keepHeights = () => {
  try {
    localStorage.setItem(HEIGHTS_KEY, JSON.stringify(scales.peek()));
  } catch {}
};
const laneRH = (key) => {
  const f = scales.value[key];
  return f > 0 && VK.length ? Math.max(2, Math.round(RH * f)) : RH;
};
export const rhOf = (L) => L.rh ?? RH;
const sessionH = (rh) => Math.max(32, PROW + rh * VK.length + (VK.length ? 9 : 5)) + CTXH;
export function vzoom(f, anchorY) {
  const before = (wrap.scrollTop + anchorY) / Math.max(1, totalH);
  state.vz = Math.min(4, Math.max(0.6, state.vz * f));
  try {
    localStorage.setItem("usage-timeline.vz", String(state.vz));
  } catch {}
  relayout();
  wrap.scrollTop = Math.max(0, before * totalH - anchorY);
}
// Pull requests in view, each on the first row free when it opens; past
// MAXPR rows, they are counted, not drawn.
const MAXPR = 10;
function packPrs(list) {
  const a = view.a,
    b = view.b,
    w = (wrap.clientWidth || 800) - GUTTER - 10,
    gap = (3 / Math.max(1, w)) * (b - a);
  const items = list
    .filter((i) => {
      const p = D.prs[i];
      return p.a <= b && (p.m ?? p.c ?? nowRel) >= a;
    })
    .sort((x, y) => D.prs[x].a - D.prs[y].a);
  const ends = [],
    row = new Map();
  let hidden = 0;
  for (const i of items) {
    const p = D.prs[i],
      e = Math.max(p.m ?? p.c ?? nowRel, p.a + gap);
    let r = ends.findIndex((end) => end + gap <= p.a);
    if (r < 0) {
      if (ends.length >= MAXPR) {
        hidden++;
        continue;
      }
      r = ends.length;
      ends.push(0);
    }
    ends[r] = e;
    row.set(i, r);
  }
  return { items: items.filter((i) => row.has(i)), row, n: ends.length, hidden };
}
const repoHeight = (pack) => CROW + pack.n * PRH + (pack.n ? 4 : 0);
// How many pull requests of the shown repositories were open at once, as
// steps [t, count].
// The pull requests of the repositories shown, which the counts count; of
// those, the ones whose mark the legend shows, which the open ones' chart
// draws.
export let prSteps = [],
  shownPrs = [],
  markedPrs = [];
export function buildPrSteps() {
  shownPrs = D.prs.filter((p, i) => shownRepo(prRepo[i]));
  markedPrs = D.prs.filter((p, i) => shownRepo(prRepo[i]) && markOn(prMark(i)));
  const ev = [];
  markedPrs.forEach((p) => {
    ev.push([p.a, 1]);
    ev.push([p.m ?? p.c ?? nowRel, -1]);
  });
  ev.sort((x, y) => x[0] - y[0] || x[1] - y[1]);
  let n = 0;
  prSteps = ev.map(([t, d]) => [t, (n += d)]);
}
const stepsIn = (steps, a, b) => {
  if (stepAt(steps, a) > 0) return true;
  for (let k = lowerBound(steps, a, (r) => r[0]); k < steps.length && steps[k][0] <= b; k++)
    if (steps[k][1] > 0) return true;
  return false;
};
export const stepAt = (steps, t) => {
  const k = lowerBound(steps, t + 1e-9, (r) => r[0]) - 1;
  return k >= 0 ? steps[k][1] : 0;
};
// Where a lane's call rows start: under its prompt row, which a subagent's
// row has only when the data holds what subagents were told.
export const callTop = (L) => (L.type === "agent" && !AP.length ? 4 : PROW + 3);
export let W = 0,
  H = 0,
  dpr = 1,
  lanes = [],
  sessionLane = new Int32Array(S.length),
  agentLane = new Int32Array(AG.length),
  totalH = 0;
export function relayout() {
  if (!play) noteRange();
  const a = view.a,
    b = view.b,
    moved = order.value;
  applySizes();
  lanes = [];
  let y = 0;
  const add = (type, h, extra) => {
    lanes.push({ type, y, h, ...extra });
    y += h;
  };
  // Repositories with something shown in view, the marks the legend hides
  // left out.
  const repos = [],
    prIn = (i) => {
      const p = D.prs[i];
      return markOn(prMark(i)) && p.a <= b && (p.m ?? p.c ?? nowRel) >= a;
    };
  repoNames.forEach((name, r) => {
    const cm = commitsBy[r] || [],
      pr = prsBy[r] || [],
      rl = relBy[r] || [];
    const has =
      (markOn("commit") && cm.some((i) => D.commits[i][0] >= a && D.commits[i][0] <= b)) ||
      pr.some(prIn) ||
      (markOn("release") && rl.some((i) => D.releases[i].t >= a && D.releases[i].t <= b));
    if (has && shownRepo0(r)) repos.push(r);
  });
  // A group shows its header only, one lane for all, or a lane each. Of n
  // lanes in view, those soloed; a lane each lays out the others too while
  // they are picked, dimmed.
  const split = (g, list, key) => {
    const on = list.filter((x) => soloOn(g, key(x)));
    return { on, each: soloPick && soloed(g) ? list : on };
  };
  const group = (key, name, n, of = n) => {
    const shut = state.shut.has(key),
      sol = soloed(key);
    add("group", GROUP, {
      key,
      label: `${shut ? "▸" : "▾"} ${name} · ${sol ? `${n} of ${of}` : n}`,
      n,
      more: shut || !state.open[key],
      less: !shut,
      solo: sol,
    });
    return !shut;
  };
  const items = RT.map((t) => {
    const list = [];
    t.items.forEach((it, i) => {
      if (it.c != null && shownItem0(t, i) && it.c <= b && (it.d ?? it.l ?? it.c) >= a) list.push(i);
    });
    return list.sort((x, y2) => t.items[x].c - t.items[y2].c);
  });
  sessionLane.fill(-1);
  agentLane.fill(-1);
  const ss = [];
  S.forEach((s, i) => {
    if (!shownSession0(i) || s.a > b || s.b < a) return;
    const cs = sessCalls[i],
      ps = sessPrompts[i];
    const k = lowerBound(cs, a - maxDur, (j) => cS[j]);
    let any = false;
    for (let j = k; j < cs.length && cS[cs[j]] <= b; j++)
      if (cS[cs[j]] + cD[cs[j]] >= a) {
        any = true;
        break;
      }
    if (!any) {
      const q = lowerBound(ps, a, (j) => P[j].t);
      any = q < ps.length && P[ps[q]].t <= b;
    }
    if (any) ss.push(i);
  });
  const blocks = {
    repos() {
      if (!repos.length) return;
      const { on, each } = split("repos", repos, repoKey);
      if (!group("repos", "Repositories", on.length, repos.length) || (!on.length && !each.length)) return;
      if (state.open.repos)
        ordered(sortLanes(moved, "repos", each), repoKey, moved.repos).forEach((r) => {
          const pack = packPrs((prsBy[r] || []).filter((i) => markOn(prMark(i))));
          add("repo", repoHeight(pack), { r, pack, dim: !soloOn("repos", repoKey(r)) });
        });
      // Its row of pull requests open only where one shows in view.
      else if (on.length) {
        const prRow = on.some((r) => (prsBy[r] || []).some(prIn));
        add("repoAll", CROW + (prRow ? Math.max(18, Math.round(22 * state.vz)) : 0), { repos: on, prRow });
      }
    },
    ...Object.fromEntries(
      RT.map((t, rt) => [
        t.key,
        () => {
          const list = items[rt];
          if (!list.length) return;
          const { on, each } = split(t.key, list, (i) => itemKey(t, i));
          if (!group(t.key, t.name, on.length, list.length)) return;
          if (state.open[t.key])
            ordered(sortLanes(moved, t.key, each), (i) => itemKey(t, i), moved[t.key]).forEach((i) =>
              add("item", ITEM, { rt, i, dim: !soloOn(t.key, itemKey(t, i)) }),
            );
          // How many ran at once, where the legend shows runs and one ran in view.
          else if (on.length && markOn("run:" + t.key) && stepsIn(t.running, a, b)) add("itemAll", RUN, { rt });
        },
      ]),
    ),
    sessions() {
      if (!ss.length) return;
      const key = (i) => "s:" + S[i].id,
        { on, each } = split("sessions", ss, key);
      if (!group("sessions", "Sessions", on.length, ss.length)) return;
      const G = lanes[lanes.length - 1];
      // All of them in one lane, their calls and prompts over each other's.
      if (!state.open.sessions) {
        if (on.length) {
          on.forEach((i) => {
            sessionLane[i] = lanes.length;
          });
          add("sessionAll", sessionH(RH), { ss: on });
        }
        return;
      }
      // Each session under the nearest one it branched from that is in view.
      const vis = new Set(each),
        kids = new Map([[-1, []]]);
      const up = (i) => {
        let f = S[i].f;
        while (f != null && !vis.has(f)) f = S[f].f;
        return f ?? -1;
      };
      each.forEach((i) => {
        const pv = up(i);
        if (!kids.has(pv)) kids.set(pv, []);
        kids.get(pv).push(i);
      });
      // Its subagents with calls in view, each in a row of its own under it
      // while it is open.
      const inView = (i) =>
        !state.side
          ? []
          : sessAgents[i]
              .filter((g) => cS[agentCalls[g][0]] <= b && agentEnd[g] >= a)
              .sort((x, z) => cS[agentCalls[x][0]] - cS[agentCalls[z][0]]);
      const emit = (i, pv) => {
        const at = lanes.length,
          agents = inView(i),
          open = agents.length > 0 && state.subs.has(S[i].id);
        const dim = !soloOn("sessions", key(i));
        const rh = laneRH(key(i));
        sessionLane[i] = at;
        add("session", sessionH(rh), { s: i, pv, agents, open, dim, rh });
        if (agents.length && !open) G.more = true;
        if (open) {
          G.open = true;
          agents.forEach((g) => {
            agentLane[g] = lanes.length;
            add("agent", AGENT, { a: g, s: i, dim });
          });
        }
        ordered(sortLanes(moved, "sessions", kids.get(i) || []), key, moved.sessions).forEach((c) => emit(c, i));
        lanes[at].end = lanes.length;
      };
      ordered(sortLanes(moved, "sessions", kids.get(-1)), key, moved.sessions).forEach((i) => emit(i, -1));
    },
  };
  ordered(Object.keys(blocks), (k) => "g:" + k, moved.groups).forEach((k) => blocks[k]());
  const most = {};
  for (const L of lanes) {
    L.busy =
      L.type === "session"
        ? callsIn(sessCalls[L.s])
        : L.type === "item"
          ? callsIn(RT[L.rt].itemCalls[L.i])
          : L.type === "repo"
            ? repoBusy(L.r)
            : null;
    if (L.busy != null) most[L.type] = Math.max(most[L.type] || 0, L.busy);
  }
  for (const L of lanes) if (L.busy != null) L.meter = most[L.type] ? L.busy / most[L.type] : 0;
  totalH = y + AXIS + 8;
  resize();
  syncRange();
}
function resize() {
  dpr = window.devicePixelRatio || 1;
  W = wrap.clientWidth;
  H = wrap.clientHeight;
  GUTTER = W < 600 ? 128 : 210;
  tl.width = Math.round(W * dpr);
  tl.height = Math.round(H * dpr);
  tl.style.height = H + "px";
  spacer.style.height = Math.max(0, totalH - H) + "px";
  placeFold();
  drawAll();
}
new ResizeObserver(() => {
  resize();
  drawOverview();
}).observe(wrap);
wrap.addEventListener("scroll", () => draw(), { passive: true });
