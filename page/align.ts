import { env } from "./environment.ts";
// Align at start: what is in view, each from its own start.

import {
  D,
  AG,
  AREQ,
  P,
  PROMPT_KINDS,
  REQ,
  turnName,
  RT,
  S,
  cD,
  cF,
  cK,
  cS,
  cP,
  cSe,
  cap,
  commitsBy,
  counted,
  nowRel,
  pCalls,
  pCommits,
  pPrs,
  prRepo,
  sessReqs,
  pEnd,
  prsBy,
  relBy,
  repoNames,
  sessCalls,
  sessPrompts,
  times,
  wEnd,
} from "./data.ts";
import { signal, type ReadonlySignal } from "@preact/signals";
import { dateOf, dfDay, fmt, fmtAmount, fmtDur, fmtN, fmtUsd, fmtWork } from "./format.ts";
import { colors, markOn, settleView, state, view, type Range } from "./state.ts";
import { sessionName } from "./search.ts";
import { $, actx, alignC, tip } from "./dom.ts";
import { opens } from "./open.ts";
import { AXIS, GUTTER, VK, dpr, kRow, sessionLane } from "./layout.ts";
import { itemKey, repoBusy, repoFirst, repoKey, repoLast, shownItem, shownRepo, shownSession } from "./lanes.ts";
import { PALETTE, fitText, laneColors } from "./draw.ts";
import { select } from "./hover.ts";
import { hideTip, placeTip, showTip } from "./ui/tip.tsx";
import { alignTip } from "./ui/align.tsx";
import { revealRepo, sessionWork } from "./panel.ts";
import { pick } from "./picks.ts";
import { closeMoment } from "./moment.ts";

// ---- Align at start -------------------------------------------------------------
// What is in view, each from its own start, on a ruler of time elapsed: the
// sessions, the turns, the repositories or each kind of resource, a row each.
// A view of its own over the timeline's place, with its own zoom and scroll,
// so that the timeline's range, counts and export stay as they were.
const ALIGN_KEY = "usage-timeline.align";
export let align = null,
  alignPref = (() => {
    try {
      return JSON.parse(env.storage.getItem(ALIGN_KEY) || "null") || {};
    } catch {
      return {};
    }
  })();
const AH_STEPS = [
  1,
  2,
  5,
  10,
  15,
  30,
  60,
  120,
  300,
  600,
  900,
  1800,
  3600,
  7200,
  3 * 3600,
  6 * 3600,
  12 * 3600,
  86400,
  2 * 86400,
  7 * 86400,
  14 * 86400,
  30 * 86400,
];
const prEnd = (p) => p.m ?? p.c ?? nowRel;
// Calls as a thin row per kind, along the row R, between rows y0 and
// y0 + 4 * kinds.
function alignCalls(c, list, R, y0, w) {
  for (const i of list) {
    if (cF[i] & 1 && !markOn("subagent")) continue;
    const r = kRow[cK[i]];
    if (r < 0) continue;
    const x1 = Math.max(GUTTER, axOf(R.at(cS[i]))),
      x2 = axOf(R.at(cS[i] + cD[i]));
    if (x2 < GUTTER || x1 > w) continue;
    c.fillStyle = colors.kinds[cK[i]];
    c.globalAlpha = cF[i] & 1 ? 0.45 : 1;
    c.fillRect(x1, y0 + r * 4, Math.max(1, x2 - x1), 3);
    if (cF[i] & 2) {
      c.fillStyle = colors.critical;
      c.fillRect(x1, y0 + r * 4 + 3, Math.max(1, x2 - x1), 1);
    }
  }
  c.globalAlpha = 1;
}
function callAt(list, R, el, tol, kr) {
  for (const i of list) {
    if (kRow[cK[i]] !== kr || (cF[i] & 1 && !markOn("subagent"))) continue;
    if (R.at(cS[i]) - tol <= el && R.at(cS[i] + cD[i]) + tol >= el) return i;
  }
  return -1;
}
const triangle = (c, x, y) => {
  c.beginPath();
  c.moveTo(x - 4, y);
  c.lineTo(x + 4, y);
  c.lineTo(x, y + 7);
  c.closePath();
  c.fill();
};
// Each unit: what is in a range, a row each, with its start, end, drawing,
// what the pointer is on, what the tooltip says of a row, its name and the
// lines under it, and what a click opens.
const ALIGN_UNITS = {
  sessions: {
    name: "Sessions",
    h: () => 30 + VK.length * 4,
    rows({ a, b }) {
      const out = [];
      S.forEach((x, i) => {
        if (shownSession(i) && x.a <= b && x.b >= a) out.push(i);
      });
      return out.map((s) => ({
        s,
        key: "s:" + S[s].id,
        a: S[s].a,
        b: S[s].b,
        name: sessionName(s),
        meta: `${fmtDur(S[s].b - S[s].a)} · ${dfDay.format(dateOf(S[s].a))}`,
        lane: sessionLane[s] >= 0 ? sessionLane[s] : 1e9,
      }));
    },
    draw(c, R, y, w) {
      c.fillStyle = colors["ink-3"];
      for (const k of R.prompts || sessPrompts[R.s]) {
        const x1 = axOf(R.at(P[k].t)),
          x2 = axOf(R.at(wEnd[k]));
        if (x2 >= GUTTER && x1 <= w)
          c.fillRect(Math.max(GUTTER, x1), y + 12, Math.max(1, Math.min(w, x2) - Math.max(GUTTER, x1)), 2);
      }
      alignCalls(c, R.calls || sessCalls[R.s], R, y + 16, w);
      c.fillStyle = colors.ink;
      for (const k of R.prompts || sessPrompts[R.s]) {
        if (P[k].k === 4 && !markOn("+notification")) continue;
        const xx = axOf(R.at(P[k].t));
        if (xx > GUTTER - 4 && xx < w + 4) triangle(c, xx, y + 3);
      }
    },
    hit(R, el, dy, tol) {
      if (dy < 12) {
        let best = -1,
          d0 = tol;
        for (const k of R.prompts || sessPrompts[R.s]) {
          const d = Math.abs(R.at(P[k].t) - el);
          if (d <= d0) {
            d0 = d;
            best = k;
          }
        }
        if (best >= 0) return { kind: "prompt", k: best };
      }
      const i = callAt(R.calls || sessCalls[R.s], R, el, tol, Math.floor((dy - 16) / 4));
      return i >= 0 ? { kind: "call", i } : null;
    },
    tip: (R) => [
      R.name,
      `${fmtDur(R.b - R.a)} long, ${fmtWork(sessionWork(R.s, R.a, R.b).work)} of worktime · started ${fmt(R.a)}`,
    ],
    open: (R) => pick("session", R.s),
  },
  turns: {
    name: "Turns",
    h: () => 30 + VK.length * 4,
    rows({ a, b }) {
      const out = [];
      P.forEach((p, k) => {
        if (p.t >= a && p.t <= b && shownSession(p.s) && !(p.k === 4 && !markOn("+notification"))) out.push(k);
      });
      return out.map((k) => ({
        k,
        key: "s:" + S[P[k].s].id,
        a: P[k].t,
        b: Math.max(pEnd[k], wEnd[k]),
        name: P[k].x ? P[k].x.split("\n")[0] : PROMPT_KINDS[P[k].k],
        meta: `${fmtDur(Math.max(pEnd[k], wEnd[k]) - P[k].t)} · ${sessionName(P[k].s)}`,
        lane: k,
      }));
    },
    draw(c, R, y, w) {
      const k = R.k,
        x1 = Math.max(GUTTER, axOf(R.at(R.a))),
        x2 = axOf(R.at(wEnd[k]));
      c.fillStyle = colors["ink-3"];
      if (x2 > x1) c.fillRect(x1, y + 12, Math.min(w, x2) - x1, 2);
      alignCalls(c, pCalls[k], R, y + 16, w);
      c.fillStyle = colors.ink;
      const xx = axOf(R.at(R.a));
      if (xx > GUTTER - 4) triangle(c, xx, y + 3);
      // The agent's messages, ticks along the top.
      c.fillStyle = colors["ink-2"];
      for (const off of P[k].am || []) {
        const mx = axOf(R.at(R.a + off));
        if (mx >= GUTTER && mx <= w) c.fillRect(mx, y + 4, 1, 5);
      }
      for (const off of P[k].aa || []) {
        const mx = axOf(R.at(R.a + off));
        if (mx >= GUTTER && mx <= w) c.fillRect(mx - 0.5, y + 1, 2, 9);
      }
    },
    hit(R, el, dy, tol) {
      const i = callAt(pCalls[R.k], R, el, tol, Math.floor((dy - 16) / 4));
      return i >= 0 ? { kind: "call", i } : null;
    },
    tip: (R) => [
      R.name.slice(0, 160),
      `${turnName(P[R.k])} · ${fmtDur(R.b - R.a)} · ${counted(pCalls[R.k].length, "tool call")} · ${fmt(R.a)}`,
      sessionName(P[R.k].s),
    ],
    open: (R) => select(R.k),
  },
  repos: {
    name: "Repositories",
    h: () => 34,
    rows({ a, b }) {
      const out = [];
      repoNames.forEach((n, r) => {
        if (shownRepo(r) && repoBusy(r, a, b) && isFinite(repoFirst[r])) out.push(r);
      });
      return out.map((r) => ({
        r,
        key: repoKey(r),
        a: repoFirst[r],
        b: Math.max(repoLast[r], ...(prsBy[r] || []).map((i) => prEnd(D.prs[i]))),
        name: repoNames[r],
        meta: `since ${dfDay.format(dateOf(repoFirst[r]))}`,
        lane: repoFirst[r],
      }));
    },
    draw(c, R, y, w) {
      const r = R.r;
      (R.prs || prsBy[r] || []).forEach((i, n) => {
        const p = D.prs[i],
          x1 = Math.max(GUTTER, axOf(R.at(p.a))),
          x2 = Math.min(w, axOf(R.at(prEnd(p))));
        if (x2 < GUTTER || x1 > w) return;
        c.fillStyle = p.m != null ? colors.pr : colors.surface;
        c.strokeStyle = colors.pr;
        c.fillRect(x1, y + 20 + (n % 2) * 5, Math.max(1, x2 - x1), 4);
        if (p.m == null) c.strokeRect(x1 + 0.5, y + 20.5 + (n % 2) * 5, Math.max(1, x2 - x1), 3);
      });
      c.fillStyle = colors.ink;
      for (const i of R.commits || commitsBy[r] || []) {
        const x = axOf(R.at(D.commits[i][0]));
        if (x >= GUTTER && x <= w) c.fillRect(x - 0.5, y + 6, 1.5, 11);
      }
      for (const i of (R.related ? [] : relBy[r]) || []) {
        const x = axOf(R.at(D.releases[i].t));
        if (x < GUTTER || x > w) continue;
        c.beginPath();
        c.moveTo(x, y + 4);
        c.lineTo(x + 5, y + 10);
        c.lineTo(x, y + 16);
        c.lineTo(x - 5, y + 10);
        c.closePath();
        c.fill();
      }
    },
    hit(R, el, dy, tol) {
      const r = R.r,
        near = (list, at) => {
          let best = -1,
            d0 = tol;
          for (const i of list) {
            const d = Math.abs(R.at(at(i)) - el);
            if (d <= d0) {
              d0 = d;
              best = i;
            }
          }
          return best;
        };
      if (dy < 19) {
        const l = near(R.related ? [] : relBy[R.r] || [], (i) => D.releases[i].t);
        if (l >= 0) return { kind: "release", i: l };
        const cm = near(R.commits || commitsBy[r] || [], (i) => D.commits[i][0]);
        if (cm >= 0) return { kind: "commit", i: cm };
        return null;
      }
      const pr = (R.prs || prsBy[r] || []).find(
        (i, n) =>
          dy >= 19 + (n % 2) * 5 &&
          dy < 25 + (n % 2) * 5 &&
          R.at(D.prs[i].a) - tol <= el &&
          R.at(prEnd(D.prs[i])) + tol >= el,
      );
      return pr != null ? { kind: "pr", i: pr } : null;
    },
    tip: (R) => [
      R.name,
      `First seen ${fmt(R.a)} · ${counted((commitsBy[R.r] || []).length, "commit")} · ${counted((prsBy[R.r] || []).length, "pull request")} · ${counted((relBy[R.r] || []).length, "release")}`,
    ],
    open: (R) => revealRepo(R.r),
  },
};
RT.forEach((t, rt) => {
  ALIGN_UNITS["rt:" + t.key] = {
    name: cap(t.many),
    h: () => 34,
    rows({ a, b }) {
      const out = [];
      t.items.forEach((it, i) => {
        if (it.c != null && shownItem(t, i) && it.c <= b && (it.d ?? it.l ?? it.c) >= a) out.push(i);
      });
      return out.map((i) => {
        const it = t.items[i],
          b = it.d ?? Math.max(it.l ?? it.c, ...it.r.map((r) => r[1]));
        return {
          i,
          key: itemKey(t, i),
          a: it.c,
          b,
          name: it.n,
          meta: `${fmtDur(b - it.c)} · ${dfDay.format(dateOf(it.c))}`,
          lane: it.c,
        };
      });
    },
    draw(c, R, y, w) {
      const it = t.items[R.i],
        x1 = Math.max(GUTTER, axOf(R.at(R.a))),
        x2 = Math.min(w, axOf(R.at(R.b)));
      c.fillStyle = colors["ink-3"];
      if (!R.related && x2 > x1) c.fillRect(x1, y + 10, x2 - x1, 1);
      c.fillStyle = t.color || colors.accent;
      c.globalAlpha = 0.55;
      for (const r of R.related ? [] : it.r) {
        const a = Math.max(GUTTER, axOf(R.at(r[0]))),
          b = Math.min(w, axOf(R.at(r[1])));
        if (b > a || (b >= GUTTER && a <= w)) c.fillRect(a, y + 6, Math.max(1, b - a), 9);
      }
      c.globalAlpha = 1;
      for (const i of R.calls || t.itemCalls[R.i]) {
        const x = axOf(R.at(cS[i]));
        if (x < GUTTER || x > w) continue;
        c.fillStyle = cF[i] & 2 ? colors.critical : colors.kinds[cK[i]];
        c.fillRect(x - 0.5, y + 19, 1.5, 9);
      }
    },
    hit(R, el, dy, tol) {
      if (dy >= 17) {
        let best = -1,
          d0 = tol;
        for (const i of R.calls || t.itemCalls[R.i]) {
          const d = Math.abs(R.at(cS[i]) - el);
          if (d <= d0) {
            d0 = d;
            best = i;
          }
        }
        return best >= 0 ? { kind: "call", i: best } : null;
      }
      const r = R.related ? null : t.items[R.i].r.find((r) => R.at(r[0]) - tol <= el && R.at(r[1]) + tol >= el);
      return r ? { kind: "run", r } : null;
    },
    tip: (R) => [
      R.name,
      `${cap(t.one)} · made ${fmt(R.a)} · ran ${times(t.items[R.i].r.length)} · ${counted(t.itemCalls[R.i].length, "call")}`,
    ],
    open: (R) => pick("item", R.i, false, rt),
  };
});
// ---- Along time or usage ------------------------------------------------------
// What the rows are laid along: the time from each row's start, or the
// tokens or the cost of its model requests, from 0. A row's place for a time
// is the sum of its requests made by then: between two requests it does not
// move. A session's sum holds its subagents' requests, and a turn's the
// requests of the subagents it started.
export type Along = "time" | "tokens" | "cost";
const AXES: Record<Along, { least: number; min: number; max: number }> = {
  time: { least: 60, min: 5, max: 90 * 86400 },
  tokens: { least: 1000, min: 100, max: 1e13 },
  cost: { least: 0.01, min: 0.001, max: 1e7 },
};
export const HAS_REQUESTS = REQ.length + AREQ.length > 0;
/** Whether the unit `by` has rows of model requests to lay along. */
export const usageUnit = (by: string) => HAS_REQUESTS && (by === "sessions" || by === "turns");
const alongOf = (by: string): Along =>
  usageUnit(by) && (alignPref.along === "tokens" || alignPref.along === "cost") ? alignPref.along : "time";
// Each session's subagents' requests, and each turn's own and its
// subagents'.
const sessAgentReqs = S.map(() => []),
  turnReqs = P.map(() => []),
  turnAgentReqs = P.map(() => []);
AREQ.forEach((r, j) => {
  sessAgentReqs[AG[r[1]][0]]?.push(j);
  if (r[8] >= 0) turnAgentReqs[r[8]]?.push(j);
});
REQ.forEach((r, j) => {
  if (r[2] >= 0) turnReqs[r[2]].push(j);
});
const reqAmount = (r, along: Along) => (along === "cost" ? r[7] || 0 : r[3] + r[4] + r[5] + r[6]);
/** A row's usage along `along`: its requests' times and running sums, its
 * total, the subagents' part of it, how many requests and how many have no
 * known price. */
function usageOf(main: number[], sub: number[], along: Along) {
  const list = [...main.map((j) => [REQ[j], 0] as const), ...sub.map((j) => [AREQ[j], 1] as const)].sort(
      (x, y) => x[0][0] - y[0][0],
    ),
    ts = new Float64Array(list.length),
    sums = new Float64Array(list.length);
  let total = 0,
    bySubagents = 0,
    unpriced = 0;
  list.forEach(([r, subagent], n) => {
    const v = reqAmount(r, along);
    total += v;
    if (subagent) bySubagents += v;
    if (r[7] == null) unpriced++;
    ts[n] = r[0];
    sums[n] = total;
  });
  return { along, ts, sums, total, bySubagents, n: list.length, subagents: sub.length, unpriced };
}
/** The axis of the row R: from a time to its place along it. */
function axisOf(R, along: Along) {
  if (along === "time") return (t: number) => t - R.a;
  const use = usageOf(
    R.s != null ? sessReqs[R.s] : turnReqs[R.k],
    R.s != null ? sessAgentReqs[R.s] : turnAgentReqs[R.k],
    along,
  );
  R.use = use;
  // Its axis ends at its last request, a subagent's maybe after its end.
  if (use.n) R.z = Math.max(R.b, use.ts[use.n - 1]);
  const { ts, sums } = use;
  return (t: number) => {
    if (t <= R.a) return 0;
    let lo = 0,
      hi = ts.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (ts[mid] <= t) lo = mid + 1;
      else hi = mid;
    }
    return lo ? sums[lo - 1] : 0;
  };
}
/** Where the row R's axis ends: its last request, or its own end. */
const endAt = (R) => R.at(R.z ?? R.b);
/** A place along the axis, as the ruler, the cursor and the tooltips write
 * it: as precise as `step`, a tenth of the ruler's by default. */
export function alongText(v: number, along: Along = align?.along ?? "time", step = (align?.step ?? 0) / 10) {
  if (along === "time") return v ? `${v < 0 ? "−" : "+"}${fmtDur(Math.abs(v))}` : "start";
  if (v <= 0) return along === "cost" ? "$0" : "0 tokens";
  return along === "cost" ? "$" + fmtAmount(v, step, false) : `${fmtAmount(v, step)} tokens`;
}
/** An amount of usage, as a row's line writes it. */
const amountText = (v: number, along: Along) => (along === "cost" ? fmtUsd(v) : `${fmtN(v)} tokens`);
/** A row's usage, in a line: its total, its subagents' part, and its
 * requests. */
export function usageLine(R) {
  const u = R.use;
  if (!u?.n) return "No model requests recorded";
  return [
    `${amountText(u.total, u.along)} in ${counted(u.n, "request")}`,
    u.subagents && `${amountText(u.bySubagents, u.along)} of it by subagents, in ${counted(u.subagents, "request")}`,
    u.along === "cost" && u.unpriced && `${counted(u.unpriced, "request")} without a known price, counted $0`,
  ]
    .filter(Boolean)
    .join(" · ");
}
/** Align while it is open: what it aligns, along what, and in what order. */
interface Aligned {
  by: string;
  along: Along;
  sort: "start" | "length";
  related: boolean;
}
const aligned = signal<Readonly<Aligned> | null>(null);
opens(aligned);
/** What Align aligns and in what order, which the bar over its view, in
 * ui/align.tsx, shows: null while it is closed. */
export const alignOpen: ReadonlySignal<Readonly<Aligned> | null> = aligned;
/** Each unit, by its key, with its name and how many it has in the range
 * `r`. */
export const alignUnits = (r: Range) =>
  Object.entries(ALIGN_UNITS).map(([k, u]) => [k, u.name, u.rows(r).length] as const);
// The rows of the unit `by` in view, along their axis, in their order.
function rowsOf(by) {
  const along = alongOf(by),
    rows = ALIGN_UNITS[by].rows(view).map((R) => {
      R.at = axisOf(R, along);
      if (R.use) R.meta = `${R.use.n ? amountText(R.use.total, along) : "No requests"} · ${R.meta}`;
      return R;
    }),
    len = (R) => endAt(R) - R.at(R.a);
  rows.sort(alignPref.sort === "length" ? (x, y) => len(y) - len(x) : (x, y) => x.lane - y.lane || x.a - y.a);
  const subjects = rows.map((R) => ({ ...R, U: ALIGN_UNITS[by] }));
  return alignPref.related ? relatedRows(by, subjects) : subjects;
}
function relatedRows(by, subjects) {
  const out = [];
  function* callTimes(calls) {
    for (const c of calls) {
      yield cS[c];
      yield cS[c] + cD[c];
    }
  }
  const add = (subject, row, group, events, reason) => {
    if (!row) return;
    let first = subject.a,
      last = subject.a,
      outside = false;
    for (const t of events) {
      first = Math.min(first, t);
      last = Math.max(last, t);
      outside ||= t < view.a || t > view.b;
    }
    row.related = true;
    row.anchor = subject.a;
    row.at = subject.at;
    row.use = subject.use;
    row.a = subject.a;
    row.b = last;
    row.min = first;
    row.group = group;
    row.groupFolded = state.shut.has(group);
    row.subject = subject.name;
    row.reason = reason;
    row.outside = outside;
    out.push(row);
  };
  const resourcesBySession = new Map(),
    reposBySession = new Map(),
    sessionsByRepo = new Map();
  if (by === "sessions")
    for (const t of RT)
      t.itemCalls.forEach((calls, i) => {
        if (!shownItem(t, i)) return;
        for (const c of calls) {
          const s = cSe[c],
            key = `${t.key}:${i}`;
          if (!resourcesBySession.has(s)) resourcesBySession.set(s, new Map());
          const items = resourcesBySession.get(s);
          let item = items.get(key);
          if (!item) items.set(key, (item = { t, i, calls: [] }));
          item.calls.push(c);
        }
      });
  if (by === "sessions" || by === "repos") {
    D.commits.forEach((c, i) => {
      if (c[4] < 0 || !shownRepo(c[1])) return;
      if (!reposBySession.has(c[4])) reposBySession.set(c[4], new Map());
      const map = reposBySession.get(c[4]);
      if (!map.has(c[1])) map.set(c[1], { commits: [], prs: [], times: [] });
      map.get(c[1]).commits.push(i);
      map.get(c[1]).times.push(c[0]);
      if (!sessionsByRepo.has(c[1])) sessionsByRepo.set(c[1], new Map());
      sessionsByRepo.get(c[1]).set(c[4], true);
    });
    D.prs.forEach((p, i) => {
      const r = prRepo[i];
      if (p.s < 0 || !shownRepo(r)) return;
      if (!reposBySession.has(p.s)) reposBySession.set(p.s, new Map());
      const map = reposBySession.get(p.s);
      if (!map.has(r)) map.set(r, { commits: [], prs: [], times: [] });
      map.get(r).prs.push(i);
      map.get(r).times.push(p.a, prEnd(p));
      if (!sessionsByRepo.has(r)) sessionsByRepo.set(r, new Map());
      sessionsByRepo.get(r).set(p.s, true);
    });
  }
  for (const subject of subjects) {
    out.push(subject);
    if (by === "sessions") {
      for (const { t, i, calls } of resourcesBySession.get(subject.s)?.values() || [])
        add(
          subject,
          {
            i,
            key: itemKey(t, i),
            name: `${cap(t.one)} · ${t.items[i].n}`,
            meta: `${t.name} · related calls`,
            U: ALIGN_UNITS[`rt:${t.key}`],
            calls,
          },
          t.key,
          callTimes(calls),
          "Calls tied to this session",
        );
      for (const [r, group] of reposBySession.get(subject.s) || []) {
        const row = {
          r,
          key: repoKey(r),
          name: `Repository · ${repoNames[r]}`,
          meta: "Related commits and pull requests",
          U: ALIGN_UNITS.repos,
          commits: group.commits,
          prs: group.prs,
        };
        add(subject, row, "repos", group.times, "Commits and pull requests tied to this session");
      }
    } else if (by === "turns") {
      const byItem = new Map();
      for (const c of pCalls[subject.k])
        for (const t of RT) {
          const i = t.callItem[c];
          if (i < 0 || !shownItem(t, i)) continue;
          const key = `${t.key}:${i}`;
          if (!byItem.has(key)) byItem.set(key, { t, i, calls: [] });
          byItem.get(key).calls.push(c);
        }
      for (const { t, i, calls } of byItem.values())
        add(
          subject,
          {
            i,
            key: itemKey(t, i),
            name: `${cap(t.one)} · ${t.items[i].n}`,
            meta: `${t.name} · related calls`,
            U: ALIGN_UNITS[`rt:${t.key}`],
            calls,
          },
          t.key,
          callTimes(calls),
          "Calls tied to this turn",
        );
      const byRepo = new Map();
      for (const i of pCommits[subject.k]) {
        const c = D.commits[i],
          r = c[1];
        if (!shownRepo(r)) continue;
        if (!byRepo.has(r)) byRepo.set(r, { commits: [], prs: [], times: [] });
        byRepo.get(r).commits.push(i);
        byRepo.get(r).times.push(c[0]);
      }
      for (const i of pPrs[subject.k]) {
        const p = D.prs[i],
          r = prRepo[i];
        if (!shownRepo(r)) continue;
        if (!byRepo.has(r)) byRepo.set(r, { commits: [], prs: [], times: [] });
        byRepo.get(r).prs.push(i);
        byRepo.get(r).times.push(p.a, prEnd(p));
      }
      for (const [r, group] of byRepo)
        add(
          subject,
          {
            r,
            key: repoKey(r),
            name: `Repository · ${repoNames[r]}`,
            meta: "Related commits and pull requests",
            U: ALIGN_UNITS.repos,
            commits: group.commits,
            prs: group.prs,
          },
          "repos",
          group.times,
          "Commits and pull requests tied to this turn",
        );
    } else if (by.startsWith("rt:")) {
      const t = RT.find((x) => `rt:${x.key}` === by);
      const bySession = new Map();
      for (const c of t.itemCalls[subject.i]) {
        const s = cSe[c];
        if (!shownSession(s)) continue;
        if (!bySession.has(s)) bySession.set(s, []);
        bySession.get(s).push(c);
      }
      for (const [s, calls] of bySession) {
        const prompts = [...new Set(calls.map((i) => cP[i]).filter((k) => k >= 0))];
        add(
          subject,
          {
            s,
            key: `s:${S[s].id}`,
            name: `Session · ${sessionName(s)}`,
            meta: "Related turns and calls",
            U: ALIGN_UNITS.sessions,
            calls,
            prompts,
          },
          "sessions",
          callTimes(calls),
          "Calls tied to this resource",
        );
      }
    } else if (by === "repos") {
      for (const s of (sessionsByRepo.get(subject.r) || new Map()).keys()) {
        if (shownSession(s)) {
          const group = reposBySession.get(s).get(subject.r),
            turns = new Set(
              [...group.commits.map((i) => D.commits[i][5]), ...group.prs.map((i) => D.prs[i].k)].filter((k) => k >= 0),
            ),
            prompts = [...turns],
            calls = [...new Set(prompts.flatMap((k) => pCalls[k]))];
          add(
            subject,
            {
              s,
              key: `s:${S[s].id}`,
              name: `Session · ${sessionName(s)}`,
              meta: "Related turns and calls",
              U: ALIGN_UNITS.sessions,
              prompts,
              calls,
            },
            "sessions",
            turns.size ? [...prompts.flatMap((k) => [P[k].t, wEnd[k]]), ...callTimes(calls)] : group.times,
            "Commits or pull requests tied to this session",
          );
        }
      }
    }
  }
  return out;
}
// Lays `rows` out from their start, the longest in the width.
function layAlign(by, rows) {
  // A little room before the start, for what happens at once.
  const along = alongOf(by);
  let first = 0,
    last = AXES[along].least;
  for (const R of rows) {
    first = Math.min(first, R.at(R.min ?? R.a));
    last = Math.max(last, endAt(R));
  }
  // A little room after the end too: the two make 4% of the width.
  const span = (last - first) / 0.96;
  let total = 0,
    group = -1;
  const tops = rows.map((R) => {
    const y = total;
    total += rowHeight(R);
    // With related lanes, a subject and the rows under it share a band,
    // every other one shaded.
    if (!R.related) group++;
    R.shaded = alignPref.related && group % 2 === 1;
    return y;
  });
  align = {
    by,
    along,
    U: ALIGN_UNITS[by],
    rows,
    tops,
    total,
    span,
    first,
    last,
    x0: first - span * 0.015,
    top: 0,
    hover: null,
  };
  keepInRows();
  sizeAlign();
}
/** Keeps the view on the rows: from a little before the earliest thing they
 * show to a little after the last, or at their start while all of it fits. */
function keepInRows() {
  const pad = align.span * 0.015,
    end = align.last + align.span * 0.025 - align.span;
  align.x0 = Math.max(align.first - pad, Math.min(end, align.x0));
}
const rowHeight = (R) => (R.related ? 28 : R.U.h());
function openAlign(by = alignPref.by) {
  closeMoment();
  if (!align) hideAlignCursor();
  hideTip();
  if (!ALIGN_UNITS[by]) by = "sessions";
  alignPref.by = by;
  try {
    env.storage.setItem(ALIGN_KEY, JSON.stringify(alignPref));
  } catch {}
  alignC.hidden = false;
  $("alignBtn").setAttribute("aria-pressed", "true");
  // Its bar counts what is in view as it settled: the view as it opens.
  settleView();
  aligned.value = Object.freeze({
    by,
    along: alongOf(by),
    sort: alignPref.sort === "length" ? "length" : "start",
    related: !!alignPref.related,
  });
  layAlign(by, rowsOf(by));
}
// A row by what it is: a session, a turn, a repository or a resource.
const rowId = (R) => (R.related ? `${R.U.name}:${R.key}` : (R.s ?? R.k ?? R.r ?? R.i));
/** Lays Align's rows out again where what is in view changed them, the
 * range or what the filters show, while it is open; where they are the
 * same, it keeps its zoom and scroll. */
export function relayAlign() {
  if (!align) return;
  const rows = rowsOf(align.by);
  if (rows.length === align.rows.length && rows.every((R, i) => rowId(R) === rowId(align.rows[i]))) return;
  hideTip();
  layAlign(align.by, rows);
}
export function closeAlign() {
  hideAlignCursor();
  align = null;
  alignC.hidden = true;
  aligned.value = null;
  hideTip();
  $("alignBtn").setAttribute("aria-pressed", "false");
}
/** Aligns the unit `by`: sessions, turns, repositories or a kind of
 * resource. */
export const alignBy = (by: string) => openAlign(by);
/** Lays the rows along `along`: time, or their requests' tokens or cost. */
export function alignAlong(along: Along) {
  alignPref.along = along;
  openAlign(align.by);
}
/** Aligns them in the order `sort`: by start, or the longest first. */
export function sortAlign(sort: string) {
  alignPref.sort = sort;
  openAlign(align.by);
}
export function showRelated(related: boolean) {
  if (!align || !aligned.value) return;
  alignPref.related = related;
  try {
    env.storage.setItem(ALIGN_KEY, JSON.stringify(alignPref));
  } catch {}
  aligned.value = Object.freeze({ ...aligned.value, related });
  layAlign(align.by, rowsOf(align.by));
}
$("alignBtn").onclick = () => (align ? closeAlign() : openAlign());
function sizeAlign() {
  if (!align) return;
  alignC.width = Math.round(alignC.clientWidth * dpr);
  alignC.height = Math.round(alignC.clientHeight * dpr);
  drawAlign();
  if (alignCursor) placeAlignCursor(alignCursor.clientX, alignCursor.clientY);
}
new env.ResizeObserver(sizeAlign).observe(alignC);
const aW = () => alignC.clientWidth,
  aH = () => alignC.clientHeight;
const axOf = (e) => GUTTER + ((e - align.x0) / align.span) * (aW() - GUTTER - 10);
const aeOf = (x) => align.x0 + ((x - GUTTER) / (aW() - GUTTER - 10)) * align.span;
const aMaxTop = () => Math.max(0, align.total - (aH() - AXIS));
function rowAt(y) {
  let lo = 0,
    hi = align.tops.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (align.tops[mid] + rowHeight(align.rows[mid]) <= y) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}
let alignCursor: { clientX: number; clientY: number } | null = null;
function placeAlignCursor(clientX: number, clientY: number) {
  const box = alignC.getBoundingClientRect(),
    x = clientX - box.left,
    y = clientY - box.top;
  const c = $("cursor");
  alignCursor = x > GUTTER && x < aW() && y >= AXIS && y < aH() ? { clientX, clientY } : null;
  c.classList.toggle("aligning", !!alignCursor);
  c.hidden = !alignCursor;
  if (!alignCursor || !align) return;
  const at = aeOf(x);
  c.style.left = x + "px";
  c.style.top = AXIS + "px";
  c.style.height = aH() - AXIS + "px";
  c.classList.toggle("flip", x > aW() - 130);
  $("cursorAt").textContent = alongText(at);
}
function hideAlignCursor() {
  alignCursor = null;
  const c = $("cursor");
  c.classList.remove("aligning");
  c.hidden = true;
}
function drawAlign() {
  if (!align) return;
  const c = actx,
    w = aW(),
    h = aH();
  c.setTransform(dpr, 0, 0, dpr, 0, 0);
  c.fillStyle = colors.surface;
  c.fillRect(0, 0, w, h);
  const px = w - GUTTER - 10,
    step = (align.step = rulerStep(align.span, px));
  c.textBaseline = "middle";
  if (!align.rows.length) {
    c.fillStyle = colors["ink-3"];
    c.font = "12px system-ui, -apple-system, sans-serif";
    c.fillText(`No ${align.U.name.toLowerCase()} in view.`, GUTTER, AXIS + 20);
  }
  const colours = laneColors.value;
  for (let r = rowAt(align.top); r < align.rows.length; r++) {
    const R = align.rows[r],
      h0 = rowHeight(R),
      y = AXIS + align.tops[r] - align.top;
    if (y > h) break;
    if (R.shaded) {
      c.fillStyle = colors.group;
      c.fillRect(0, y, w, h0);
    }
    if (align.hover && align.hover.r === r) {
      c.fillStyle = colors.hover;
      c.fillRect(0, y, w, h0);
    }
    const lc = PALETTE[colours[R.key]];
    if (lc) {
      c.fillStyle = lc;
      c.fillRect(0, y + 1, 4, h0 - 2);
    }
    c.textAlign = "left";
    c.fillStyle = colors.ink;
    c.font = "12px system-ui, -apple-system, sans-serif";
    c.fillText(fitText(c, R.name, GUTTER - 20), 10, y + 10);
    c.fillStyle = colors["ink-3"];
    c.font = "11px system-ui, -apple-system, sans-serif";
    c.fillText(fitText(c, R.meta, GUTTER - 20), 10, y + 24);
    c.save();
    c.beginPath();
    c.rect(GUTTER, y, w - GUTTER, h0);
    c.clip();
    if (align.along !== "time" && !R.use?.n) {
      // Nothing to lay along usage: no place for its marks.
      c.fillStyle = colors["ink-3"];
      c.font = "11px system-ui, -apple-system, sans-serif";
      c.fillText("No model requests recorded", Math.max(GUTTER, axOf(0)) + 6, y + h0 / 2);
    } else {
      const a0 = Math.max(GUTTER, axOf(R.at(R.a))),
        b0 = Math.min(w, axOf(endAt(R)));
      c.fillStyle = R.shaded ? colors["group-span"] : colors["surface-2"];
      if (b0 > a0) c.fillRect(a0, y + 2, b0 - a0, h0 - 5);
      R.U.draw(c, R, y, w);
    }
    c.restore();
    c.fillStyle = colors.grid;
    c.fillRect(0, y + h0 - 1, w, 1);
  }
  // The ruler.
  c.fillStyle = colors.surface;
  c.fillRect(0, 0, w, AXIS);
  c.fillStyle = colors.axis;
  c.fillRect(0, AXIS - 1, w, 1);
  c.textAlign = "left";
  c.font = "11px system-ui, -apple-system, sans-serif";
  for (let n = Math.ceil(align.x0 / step); n * step <= align.x0 + align.span; n++) {
    const t = n * step,
      x = axOf(t);
    if (x < GUTTER || (t < 0 && align.along !== "time")) continue;
    c.fillStyle = colors.grid;
    c.fillRect(Math.round(x), AXIS, 1, h - AXIS);
    c.fillStyle = colors["ink-2"];
    c.fillText(alongText(t, align.along, step).replace(" tokens", ""), x + 4, AXIS / 2);
  }
}
/** The ruler's step over `px` pixels: a step of time, else 1, 2 or 5 of a
 * power of ten, each 80 pixels at least. */
function rulerStep(span: number, px: number) {
  if (align.along === "time") return AH_STEPS.find((s) => (px * s) / span >= 80) || 60 * 86400;
  const least = (span * 80) / px,
    p = 10 ** Math.floor(Math.log10(least));
  return [1, 2, 5, 10].map((m) => m * p).find((s) => s >= least);
}
// What the pointer is on: a row, and in it what the unit says.
function alignHit(e) {
  const r = rowAt(e.offsetY - AXIS + align.top);
  if (e.offsetY < AXIS || r < 0 || r >= align.rows.length) return null;
  const R = align.rows[r],
    dy = e.offsetY - AXIS + align.top - align.tops[r];
  if (e.offsetX < GUTTER || (align.along !== "time" && !R.use?.n)) return { r, R, kind: "row" };
  const el = aeOf(e.offsetX),
    tol = (4 / (aW() - GUTTER - 10)) * align.span;
  return { r, R, el, kind: "row", ...R.U.hit(R, el, dy, tol) };
}
// How far into its row the pointer is, which the tooltip says on the row
// where it is in it.
export const along = (h) => (h.kind === "row" && h.el != null && h.el > 0 && h.el <= endAt(h.R) ? alongText(h.el) : "");
// What the tooltip was last rendered for: a move that stays on the same
// thing, at the same place along its row, only moves it.
let tipWas = null;
const sameTip = (h, was) =>
  was &&
  h.R === was.R &&
  h.kind === was.kind &&
  h.i === was.i &&
  h.k === was.k &&
  h.r === was.r &&
  along(h) === along(was);
let aDrag = null;
env.listen(alignC, "pointerdown", (e) => {
  if (e.button !== 0) return;
  aDrag = { x: e.clientX, y: e.clientY, x0: align.x0, top: align.top, moved: false };
  alignC.setPointerCapture(e.pointerId);
});
env.listen(alignC, "pointermove", (e) => {
  if (aDrag) {
    const dx = e.clientX - aDrag.x,
      dy = e.clientY - aDrag.y;
    if (Math.abs(dx) + Math.abs(dy) > 3) aDrag.moved = true;
    if (aDrag.moved) {
      align.x0 = aDrag.x0 - (dx / (aW() - GUTTER - 10)) * align.span;
      keepInRows();
      align.top = Math.max(0, Math.min(aMaxTop(), aDrag.top - dy));
      hideTip();
      drawAlign();
      placeAlignCursor(e.clientX, e.clientY);
      return;
    }
  }
  placeAlignCursor(e.clientX, e.clientY);
  const h = alignHit(e);
  align.hover = h;
  drawAlign();
  alignC.style.cursor = h ? "pointer" : "grab";
  if (!h) hideTip();
  else if (!tip.hidden && sameTip(h, tipWas)) placeTip(e);
  else showTip(alignTip, h, e);
  tipWas = h;
});
env.listen(alignC, "pointerup", (e) => {
  const d = aDrag;
  aDrag = null;
  if (!d || d.moved) return;
  const h = alignHit(e);
  if (!h) return;
  if (h.kind === "prompt") select(h.k);
  else if (h.kind === "call") pick("call", h.i);
  else if (h.kind === "commit" || h.kind === "pr" || h.kind === "release") pick(h.kind, h.i);
  else h.R.U.open(h.R);
});
env.listen(alignC, "pointerleave", () => {
  if (align) {
    hideAlignCursor();
    align.hover = null;
    hideTip();
    drawAlign();
  }
});
env.listen(
  alignC,
  "wheel",
  (e) => {
    e.preventDefault();
    if (e.ctrlKey || e.metaKey) {
      const at = aeOf(e.offsetX),
        f = Math.exp(e.deltaY * 0.01);
      align.span = Math.max(AXES[align.along].min, Math.min(AXES[align.along].max, align.span * f));
      align.x0 = at - ((e.offsetX - GUTTER) / (aW() - GUTTER - 10)) * align.span;
      keepInRows();
    } else if (e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) {
      align.x0 += ((e.deltaX || e.deltaY) / (aW() - GUTTER - 10)) * align.span;
      keepInRows();
    } else align.top = Math.max(0, Math.min(aMaxTop(), align.top + e.deltaY));
    hideTip();
    drawAlign();
    placeAlignCursor(e.clientX, e.clientY);
  },
  { passive: false },
);
