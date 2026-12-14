import { env } from "./environment.ts";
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
  AREQ,
  CTX_MAX,
  REQ,
  agentHasContext,
  agentReqs,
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
import { init, markOn, prMark, state, toggled, view } from "./state.ts";
import { $, keepInView, spacer, tl, wrap } from "./dom.ts";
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
import { draw, drawAll, openGroup } from "./draw.ts";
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
const VZ_KEY = "usage-timeline.vz",
  COMPACT_KEY = "usage-timeline.compact";
const VZ_MIN = 0.6,
  VZ_MAX = 4;
try {
  state.vz = Math.min(VZ_MAX, Math.max(VZ_MIN, +env.storage.getItem(VZ_KEY) || 1));
  state.compact = env.storage.getItem(COMPACT_KEY) === "1";
} catch {
  state.vz = 1;
}
// Compact: each session and subagent a band of calls of all kinds under its
// prompts, its header one line; those named in `byKind` keep a row per kind.
// BAND is the band's height.
export let BAND = 4;
const byKind = new Set<string>();
/** A session's or a subagent's lane's key, which Compact keeps by kind. */
export const actorKey = (L) => (L.type === "agent" ? `a:${S[L.s].id}/${AG[L.a][2]}` : `s:${S[L.s].id}`);
/** Whether the session's or subagent's lane `L` keeps a row per kind while
 * the page is compact. */
export const keptByKind = (L) => byKind.has(actorKey(L));
/** Gives the lane `L` a row per kind while the page is compact, or its band
 * again. */
export function keepByKind(L, on: boolean) {
  if (on) byKind.add(actorKey(L));
  else byKind.delete(actorKey(L));
  relayout();
}
/** Makes the page compact, or gives each lane its rows by kind again. */
export function setCompact(on: boolean) {
  keepCompact(on);
  relayout();
  note("");
}
function keepCompact(on: boolean) {
  state.compact = on;
  $("compact").checked = on;
  try {
    if (on) env.storage.setItem(COMPACT_KEY, "1");
    else env.storage.removeItem(COMPACT_KEY);
  } catch {}
}
/** The call row of kind `k` in the lane `L`: its band where it has one, -1
 * for a kind hidden. */
export const rowOf = (L, k: number) => (kRow[k] < 0 ? -1 : L.one ? 0 : kRow[k]);
function applySizes() {
  const v = state.vz;
  KROW = Math.max(3, Math.round(5 * v));
  PROW = state.compact
    ? Math.round(Math.min(14, Math.max(8, 9 + 2 * (v - 1))))
    : Math.round(Math.min(18, Math.max(11, 11 + 2.5 * (v - 1))));
  BAND = Math.max(4, Math.round(5 * v));
  VK = KINDS.map((k, i) => i).filter((i) => markOn(kindMark[i]));
  kRow.fill(-1);
  VK.forEach((k, r) => {
    kRow[k] = r;
  });
  RH = VK.length ? Math.floor((KINDS.length * KROW) / VK.length) : 0;
  CALLH = RH * VK.length;
  // Room for its lane header's two lines, whatever rows it keeps.
  SESSION = Math.max(32, PROW + CALLH + (VK.length ? 9 : 5));
  AGENT = AP.length ? SESSION : Math.max(14, CALLH + 8);
  PRH = Math.max(5, Math.round(6 * v));
  CROW = Math.round(Math.min(28, Math.max(16, 18 * v)));
  ITEM = Math.max(12, Math.round(16 * v));
  RUN = Math.max(28, Math.round(34 * v));
  SHOWN = MEASURES.filter((m) => markOn("+" + m) && measureHeld(m));
  // A request's stem needs more room than a turn's step.
  MH = Object.fromEntries(
    SHOWN.map((m) => [m, m === "context" ? Math.max(12, Math.round(14 * v)) : Math.max(16, Math.round(22 * v))]),
  );
  CTXH = SHOWN.reduce((h, m) => h + MH[m], 0);
}
// The measures each lane's measure rows draw, a row each, in the order of
// MEASURES; and each row's height.
export let SHOWN: string[] = [],
  MH: Record<string, number> = {};
// The measures a lane's measure rows draw, by their marks' keys; the page
// offers those it holds.
export const MEASURES = ["context", "cost", "input", "output"];
export const measureHeld = (m) => (m === "context" ? CTX_MAX > 0 : REQ.length + AREQ.length > 0);
/** The measures shown that subagent `g` has data for: its measure rows. */
export const agentMeasures = (g) =>
  SHOWN.filter((m) => (m === "context" ? agentHasContext[g] : agentReqs[g].length > 0));
/** The height of subagent `g`'s measure rows. */
export const agentMeasureH = (g) => agentMeasures(g).reduce((h, m) => h + MH[m], 0);
/** The measure rows `ms` from `top` down: each measure, its row's top and
 * its height. */
export function measureRows(ms: string[], top: number): [m: string, top: number, h: number][] {
  let y = top;
  return ms.map((m) => {
    const row: [string, number, number] = [m, y, MH[m]];
    y += MH[m];
    return row;
  });
}
// A session lane's call rows can have a height of their own, by its key,
// as a factor of the others'; its lane takes the room they need and its
// measure rows.
export let CTXH = 0;
const HEIGHTS_KEY = D.span
  ? "usage-timeline.export.heights." + (D.id || `${D.span[0]}-${D.span[1]}`)
  : "usage-timeline.heights";
type Scales = Readonly<Record<string, number>>;
const scales = signal<Scales>(
  Object.freeze(
    (() => {
      try {
        const v = JSON.parse(env.storage.getItem(HEIGHTS_KEY) || "null");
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
    env.storage.setItem(HEIGHTS_KEY, JSON.stringify(scales.peek()));
  } catch {}
};
const laneRH = (key) => {
  const f = scales.value[key];
  return f > 0 && VK.length ? Math.max(2, Math.round(RH * f)) : RH;
};
export const rhOf = (L) => L.rh ?? RH;
/** How many call rows the lane `L` has: one where it is a band. */
export const rowsOf = (L) => (L.one ? 1 : VK.length);
// A session's lane: its prompts' row, its call rows and its context's; a
// band's, its header one line. The lane all the sessions share has no
// context row: one session's context drawn over another's says nothing.
const sessionH = (rh, one = false, ctx = CTXH) =>
  (one ? Math.max(14, PROW + rh + 4) : Math.max(32, PROW + rh * VK.length + (VK.length ? 9 : 5))) + ctx;
const keepVz = () => {
  try {
    env.storage.setItem(VZ_KEY, String(state.vz));
  } catch {}
};
/** Changes the row height by `f`, keeping the row at `anchorY` in place.
 * Asked for shorter rows down to the shortest, it says that Compact puts
 * more in view, where it is off. */
export function vzoom(f, anchorY) {
  const before = (wrap.scrollTop + anchorY) / Math.max(1, totalH),
    vz = Math.min(VZ_MAX, Math.max(VZ_MIN, state.vz * f));
  const shortest = f < 1 && vz === VZ_MIN && !state.compact;
  if (vz !== state.vz) {
    state.vz = vz;
    keepVz();
    relayout();
    wrap.scrollTop = Math.max(0, before * totalH - anchorY);
  }
  note(shortest ? "Shortest rows: Compact puts more in view" : "");
}
// What the row-height controls say, in a note under them, which goes after
// a few seconds or at the next thing they say.
const NOTE_MS = 5000;
let noteTimer: ReturnType<typeof setTimeout> | undefined;
/** Says `text` under the row-height controls, for a few seconds: what the
 * change of the rows did, or what the next one would take away. */
function note(text: string) {
  const el = $("fitNote");
  env.clearTimeout(noteTimer);
  el.textContent = text;
  if (!text) return;
  keepInView(el);
  noteTimer = env.setTimeout(() => (el.textContent = ""), NOTE_MS);
}
// Fit: the row height, and Compact where rows by kind cannot fit, that put
// the lanes shown, or a session's with its subagents', in the room the
// timeline has; and the layout before it, which Restore gives back.
interface Layout {
  vz: number;
  compact: boolean;
  scroll: number;
  /** The sessions whose subagents' rows Fit opened, by id, and whether it
   * gave the sessions a lane each: what Restore shuts again. */
  opened: string[];
  split: boolean;
}
let preFit: Layout | null = null;
// The layout Fit made, which Restore stays for: a change to the row height,
// to Compact, to the lanes' height or to the room forgets the layout before
// it, and the button says Fit again. Not while Fit lays the lanes out.
let fitLayout: { vz: number; compact: boolean; h: number; room: number } | null = null,
  fitting = false;
const laidOut = () => ({ vz: state.vz, compact: !!state.compact, h: totalH, room: H });
/** Forgets the layout before Fit where the lanes are no longer as Fit laid
 * them out. */
function keepFit() {
  if (!preFit || fitting || !fitLayout) return;
  const now = laidOut();
  if (
    now.vz === fitLayout.vz &&
    now.compact === fitLayout.compact &&
    now.h === fitLayout.h &&
    now.room === fitLayout.room
  )
    return;
  preFit = null;
  fitLayout = null;
  paintFitBtn();
}
/** Fits the lanes shown to the timeline's height, or, given `s`, the
 * session `s`'s lane with its subagents' and its forks', opened, and
 * scrolls to it. Rows by kind where they fit, else Compact, unless the page
 * is compact already; where even Compact's shortest rows cannot fit, they
 * stay so, and the page says how much room they lack. A row height that
 * changes nothing, as where no lane has rows, stays as it was. */
export function fitLanes(s = -1) {
  if (s >= 0 && sessionLane[s] < 0) return;
  const room = Math.max(0, wrap.clientHeight - AXIS - 8);
  const before: Layout = { vz: state.vz, compact: !!state.compact, scroll: wrap.scrollTop, opened: [], split: false };
  noteRange();
  if (s >= 0) {
    // In a lane of its own, not the one all the sessions share.
    if (!state.open.sessions) {
      openGroup("sessions");
      before.split = true;
      layOut();
    }
    if (sessAgents[s].length && !state.subs.has(S[s].id)) {
      state.subs = toggled(state.subs, [S[s].id], true);
      before.opened.push(S[s].id);
    }
  }
  const need = () => {
    layOut();
    if (s < 0) return totalH - AXIS - 8;
    const at = sessionLane[s],
      last = lanes[(lanes[at].end ?? at + 1) - 1];
    return last.y + last.h - lanes[at].y;
  };
  const fits = (vz: number) => {
    state.vz = vz;
    return need() <= room;
  };
  let short = 0,
    done = false;
  for (const compact of state.compact ? [true] : [false, true]) {
    state.compact = compact;
    if (!fits(VZ_MIN)) continue;
    const least = need();
    let lo = VZ_MIN,
      hi = VZ_MAX;
    if (fits(hi)) lo = need() > least ? hi : before.vz;
    else
      for (let n = 0; n < 14; n++) {
        const mid = (lo + hi) / 2;
        if (fits(mid)) lo = mid;
        else hi = mid;
      }
    state.vz = lo;
    done = true;
    break;
  }
  if (!done) {
    state.compact = true;
    state.vz = VZ_MIN;
    short = Math.ceil(need() - room);
  }
  if (preFit) {
    preFit.opened.push(...before.opened);
    preFit.split ||= before.split;
  } else if (state.vz !== before.vz || state.compact !== before.compact || before.opened.length || before.split)
    preFit = before;
  keepVz();
  keepCompact(state.compact);
  fitting = true;
  try {
    relayout();
  } finally {
    fitting = false;
  }
  fitLayout = preFit ? laidOut() : null;
  wrap.scrollTop = s >= 0 ? lanes[sessionLane[s]].y : 0;
  paintFit(short, s, !before.compact && state.compact);
}
/** Gives back the row height, the detail and the scroll from before Fit,
 * and shuts what it opened. */
export function restoreLayout() {
  if (!preFit) return;
  const { vz, compact, scroll, opened, split } = preFit;
  preFit = null;
  fitLayout = null;
  state.vz = vz;
  state.subs = toggled(state.subs, opened, false);
  if (split) state.open = { ...state.open, sessions: false };
  keepVz();
  setCompact(compact);
  wrap.scrollTop = scroll;
  paintFit(0, -1, false);
}
/** Whether Fit changed the layout, which Restore gives back. */
export const fitted = () => preFit !== null;
/** Fit's button: Restore while the lanes are as Fit laid them out. */
function paintFitBtn() {
  const b = $("fitBtn");
  b.textContent = preFit ? "Restore" : "Fit";
  b.title = preFit
    ? "Restore the row height and detail from before Fit"
    : "Fit the lanes shown to the timeline's height, in Compact where rows by kind cannot fit";
}
/** Fit's button, and what Fit says: the room the lanes lack, else whether
 * this Fit turned Compact on. */
function paintFit(short: number, s: number, turned: boolean) {
  paintFitBtn();
  note(
    short > 0
      ? `Even in Compact, ${s >= 0 ? "its" : "the"} lanes are ${short} px taller than the timeline: scroll to see them all`
      : turned
        ? `Compact on: ${s >= 0 ? "its" : "the"} rows by kind do not fit`
        : "",
  );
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
// The pull requests of the repositories shown whose mark the legend shows,
// which the open ones' chart draws.
export let prSteps = [],
  markedPrs = [];
export function buildPrSteps() {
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
  // The timeline's frame: its left and top borders' widths.
  edge = { left: 0, top: 0 },
  dpr = 1,
  lanes = [],
  sessionLane = new Int32Array(S.length),
  agentLane = new Int32Array(AG.length),
  totalH = 0;
export function relayout() {
  noteRange();
  layOut();
  resize();
  syncRange();
}
/** Where each lane goes and how tall it is, and how tall all of them are,
 * nothing drawn. */
function layOut() {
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
          const one = state.compact && VK.length > 0;
          add("sessionAll", sessionH(one ? BAND : RH, one, 0), { ss: on, one, ...(one && { rh: BAND }) });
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
        !markOn("subagent")
          ? []
          : sessAgents[i]
              .filter((g) => cS[agentCalls[g][0]] <= b && agentEnd[g] >= a)
              .sort((x, z) => cS[agentCalls[x][0]] - cS[agentCalls[z][0]]);
      const emit = (i, pv) => {
        const at = lanes.length,
          agents = inView(i),
          open = agents.length > 0 && state.subs.has(S[i].id);
        const dim = !soloOn("sessions", key(i));
        const one = state.compact && VK.length > 0 && !byKind.has(key(i));
        const rh = one ? BAND : laneRH(key(i));
        sessionLane[i] = at;
        add("session", sessionH(rh, one), { s: i, pv, agents, open, dim, rh, one });
        if (agents.length && !open) G.more = true;
        if (open) {
          G.open = true;
          agents.forEach((g) => {
            agentLane[g] = lanes.length;
            const one = state.compact && VK.length > 0 && !byKind.has(`a:${S[i].id}/${AG[g][2]}`);
            const ctx = agentMeasureH(g);
            if (!one) return add("agent", AGENT + ctx, { a: g, s: i, dim });
            add("agent", (AP.length ? Math.max(14, PROW + BAND + 4) : Math.max(12, BAND + 8)) + ctx, {
              a: g,
              s: i,
              dim,
              one,
              rh: BAND,
            });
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
        : L.type === "agent"
          ? callsIn(agentCalls[L.a])
          : L.type === "item"
            ? callsIn(RT[L.rt].itemCalls[L.i])
            : L.type === "repo"
              ? repoBusy(L.r)
              : null;
    if (L.busy != null) most[L.type] = Math.max(most[L.type] || 0, L.busy);
  }
  for (const L of lanes) if (L.busy != null) L.meter = most[L.type] ? L.busy / most[L.type] : 0;
  totalH = y + AXIS + 8;
}
function resize() {
  dpr = env.window.devicePixelRatio || 1;
  W = wrap.clientWidth;
  H = wrap.clientHeight;
  edge = { left: wrap.clientLeft, top: wrap.clientTop };
  GUTTER = W < 600 ? 128 : 210;
  tl.width = Math.round(W * dpr);
  tl.height = Math.round(H * dpr);
  tl.style.height = H + "px";
  spacer.style.height = Math.max(0, totalH - H) + "px";
  placeFold();
  keepFit();
  drawAll();
}
new env.ResizeObserver(() => {
  resize();
  drawOverview();
}).observe(wrap);
env.listen(wrap, "scroll", () => draw(), { passive: true });
