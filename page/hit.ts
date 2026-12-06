// What is under a point of the timeline.

import {
  AP,
  API_ERRORS,
  COMPACTIONS,
  D,
  P,
  RT,
  agentCalls,
  agentPromptsOf,
  cA,
  cD,
  cF,
  cK,
  cS,
  kindMark,
  maxDur,
  nowRel,
  pPrs,
  sessApiErrors,
  sessCalls,
  sessCompactions,
  sessPrompts,
} from "./data.ts";
import { lowerBound } from "./format.ts";
import { markOn, state, view } from "./state.ts";
import { wrap } from "./dom.ts";
import { AXIS, CROW, CTXH, FOLD_W, GUTTER, PRH, PROW, RH, VK, W, agentLane, callTop, lanes, rhOf } from "./layout.ts";
import { markerAt } from "./markers.ts";
import { laneKey } from "./lanes.ts";
import {
  HIDE,
  STEP,
  contextAt,
  hideBox,
  laneGroup,
  repoCommits,
  repoRels,
  reportBtnBox,
  soloBox,
  stepBox,
  subsBox,
  tOf,
} from "./draw.ts";
import { REPORTS, reportCommand } from "./picks.ts";

// ---- Hit testing ----------------------------------------------------------
export function laneAt(y) {
  const yy = y - AXIS + wrap.scrollTop;
  if (y < AXIS) return null;
  const k = lowerBound(lanes, yy + 0.001, (l) => l.y + l.h);
  const L = lanes[k];
  return L && yy >= L.y ? { L, dy: yy - L.y } : null;
}
// Where a lane's card ends: the gutter, or a group's buttons past it.
export const cardEnd = (L) => (L.type === "group" ? Math.max(GUTTER, hideBox(L, 0)[0] + HIDE + 4) : GUTTER);
// The agent's message or answer nearest t, within tol, among the turns
// cands of a lane, prompt(k) giving each: {k, off, ans, d}.
function nearMsg(cands, prompt, t, tol) {
  let best = null;
  for (const k of cands) {
    const p = prompt(k);
    if (!p) continue;
    for (const ans of [false, true])
      if (markOn(ans ? "answer" : "msg"))
        for (const off of p[ans ? "aa" : "am"] || []) {
          const d = Math.abs(p.t + off - t);
          if (d <= tol && (!best || d < best.d)) best = { k, off, ans, d };
        }
  }
  return best;
}
// The turns whose messages may be near t: the one t is in, and the one before.
const turnsNear = (list, t, at) => {
  const q = lowerBound(list, t + 0.5, at);
  return [list[q - 1], list[q - 2]].filter((x) => x != null);
};
export function hit(e) {
  if (e.offsetY < AXIS) {
    const m = markerAt(e.offsetX);
    return m >= 0
      ? { kind: "marker", m }
      : e.offsetX > GUTTER && e.offsetX < W - FOLD_W
        ? { kind: "axis", t: tOf(e.offsetX) }
        : null;
  }
  const x = e.offsetX,
    got = laneAt(e.offsetY);
  if (!got) return null;
  const { L, dy } = got,
    t = tOf(x),
    tol = (5 / (W - GUTTER - 10)) * (view.b - view.a);
  if (laneKey(L) && x < cardEnd(L)) {
    const [bx, by] = hideBox(L, L.y + AXIS),
      yy = dy + L.y + AXIS;
    if (x >= bx - 2 && x <= bx + HIDE + 2 && yy >= by - 2 && yy <= by + HIDE + 2)
      return { kind: "hide", key: laneKey(L) };
    if (REPORTS && L.type === "session" && reportCommand(L.s)) {
      const [rx, ry] = reportBtnBox(L, L.y + AXIS);
      if (x >= rx - 2 && x <= rx + HIDE + 2 && yy >= ry - 2 && yy <= ry + HIDE + 2) return { kind: "report", s: L.s };
    }
    const g = L.type === "group" ? (L.solo ? L.key : null) : laneGroup(L);
    if (g) {
      const [sx, sy] = soloBox(L, L.y + AXIS);
      if (x >= sx - 2 && x <= sx + HIDE + 2 && yy >= sy - 2 && yy <= sy + HIDE + 2)
        return { kind: "solo", g, key: L.type === "group" ? null : laneKey(L) };
    }
  }
  const yy = dy + L.y + AXIS,
    inBox = (bx, by, w, h) => x >= bx - 1 && x <= bx + w + 1 && yy >= by - 2 && yy <= by + h + 2;
  if (L.type === "group") {
    if (x < cardEnd(L))
      for (const d of [-1, 1])
        if (inBox(...stepBox(L, L.y + AXIS, d), STEP, STEP)) return { kind: "step", key: L.key, d };
    return { kind: "group", key: L.key };
  }
  if (x < GUTTER) {
    if (L.type === "session" && dy >= L.h - 4 && VK.length) return { kind: "edge", key: laneKey(L), L };
    if (L.type === "session" && L.agents.length) {
      const b = subsBox(L, L.y + AXIS);
      if (inBox(b.x, b.y, b.w, b.h)) return { kind: "subs", s: L.s };
    }
    return L.type === "session"
      ? { kind: "session", s: L.s }
      : L.type === "agent"
        ? { kind: "agent", a: L.a }
        : L.type === "sessionAll"
          ? { kind: "sessionAll", n: L.ss.length }
          : L.type === "item"
            ? { kind: "item", rt: L.rt, i: L.i }
            : null;
  }
  if (L.type === "agent") {
    if (AP.length && dy < PROW + 1) {
      let best = -1,
        bd = tol * 1.6;
      if (markOn("aprompt"))
        for (const j of agentPromptsOf[L.a]) {
          const d = Math.abs(AP[j].t - t);
          if (d < bd) {
            bd = d;
            best = j;
          }
        }
      const msg = nearMsg(
        turnsNear(agentPromptsOf[L.a], t + tol, (j) => AP[j].t),
        (j) => AP[j],
        t,
        tol,
      );
      if (msg && (dy >= PROW * 0.5 || best < 0)) return { kind: "amsg", ...msg };
      return best >= 0 ? { kind: "aprompt", i: best } : null;
    }
    const r = Math.floor((dy - callTop(L)) / RH);
    if (!(r >= 0 && r < VK.length)) return null;
    const k = VK[r];
    const cs = agentCalls[L.a];
    let best = null,
      bd = Infinity;
    for (let j = lowerBound(cs, t - maxDur - tol, (j) => cS[j]); j < cs.length && cS[cs[j]] <= t + tol; j++) {
      const i = cs[j];
      if (cK[i] !== k) continue;
      const d = t < cS[i] ? cS[i] - t : t > cS[i] + cD[i] ? t - cS[i] - cD[i] : 0;
      if (d <= tol && d < bd) {
        bd = d;
        best = i;
      }
    }
    return best != null ? { kind: "call", i: best } : null;
  }
  if (L.type === "itemAll") return { kind: "running", rt: L.rt, t };
  if (L.type === "session" || L.type === "sessionAll") {
    const sl = L.ss ?? [L.s];
    if (dy < PROW + 1) {
      let best = null,
        bd = tol * 1.6;
      for (const s of sl) {
        const ps = sessPrompts[s];
        for (let j = lowerBound(ps, t - bd, (j) => P[j].t); j < ps.length && P[ps[j]].t <= t + bd; j++) {
          const p = P[ps[j]];
          if ((p.k === 4 && !state.notes) || !markOn("prompt")) continue;
          const d = Math.abs(p.t - t);
          if (d < bd) {
            bd = d;
            best = ps[j];
          }
        }
      }
      // A compaction or an API error, where no prompt's mark covers it.
      const px = (view.b - view.a) / Math.max(1, W - GUTTER);
      let ev = null;
      for (const s of sl)
        for (const [kind, list, of] of [
          ["compaction", COMPACTIONS, sessCompactions[s]],
          ["apiError", API_ERRORS, sessApiErrors[s]],
        ].filter(([kind]) => markOn(kind)))
          for (const j of of) {
            const d = Math.abs(list[j][0] - t);
            if (d < bd && (best == null || Math.abs(list[j][0] - P[best].t) > 6 * px)) {
              bd = d;
              ev = { kind, i: j };
            }
          }
      // A message's tick, under the prompts' marks.
      const msg = sl
        .map((s) =>
          nearMsg(
            turnsNear(sessPrompts[s], t + tol, (j) => P[j].t),
            (j) => P[j],
            t,
            tol,
          ),
        )
        .filter(Boolean)
        .sort((x, z) => x.d - z.d)[0];
      if (msg && (dy >= PROW * 0.5 || best == null) && !ev) return { kind: "msg", ...msg };
      return ev ?? (best != null ? { kind: "prompt", i: best } : null);
    }
    const rh = rhOf(L),
      ctxTop = PROW + 3 + rh * VK.length + 2;
    if (CTXH && L.type === "session" && dy >= ctxTop && dy < ctxTop + CTXH) {
      const k = contextAt(L.s, t);
      return k >= 0 ? { kind: "ctx", k } : null;
    }
    const r = Math.floor((dy - PROW - 3) / rh);
    if (!(r >= 0 && r < VK.length)) return null;
    const k = VK[r];
    let best = null,
      bd = Infinity;
    for (const s of sl) {
      const cs = sessCalls[s];
      for (let j = lowerBound(cs, t - maxDur - tol, (j) => cS[j]); j < cs.length && cS[cs[j]] <= t + tol; j++) {
        const i = cs[j];
        if (cK[i] !== k || (cF[i] & 1 && (!state.side || !markOn("subagent"))) || (cA[i] >= 0 && agentLane[cA[i]] >= 0))
          continue;
        const s0 = cS[i],
          s1 = s0 + cD[i];
        const d = t < s0 ? s0 - t : t > s1 ? t - s1 : 0;
        if (d <= tol && d < bd) {
          bd = d;
          best = i;
        }
      }
    }
    return best != null ? { kind: "call", i: best } : null;
  }
  if (L.type === "repo" || L.type === "repoAll") {
    let best = null,
      bd = tol;
    if (dy < CROW) {
      if (markOn("commit"))
        for (const i of repoCommits(L)) {
          const d = Math.abs(D.commits[i][0] - t);
          if (d < bd) {
            bd = d;
            best = { kind: "commit", i };
          }
        }
      // A release's diamond is bigger than a commit's tick: it wins a little farther.
      let rel = -1,
        rd = Infinity;
      if (dy < 15 && markOn("release"))
        for (const i of repoRels(L)) {
          const d = Math.abs(D.releases[i].t - t);
          if (d < rd) {
            rd = d;
            rel = i;
          }
        }
      if (rel >= 0 && rd < bd * 1.5) return { kind: "release", i: rel };
      if (best) return best;
    }
    if (L.repos && L.prRow && state.sel >= 0 && dy >= L.h - 9) {
      const list = pPrs[state.sel].filter((i) => {
        const p = D.prs[i];
        return t >= p.a - tol && t <= (p.m ?? p.c ?? nowRel) + tol;
      });
      if (list.length) return { kind: "selPr", list };
    }
    if (L.repos) return L.prRow ? { kind: "prOpen", t } : null;
    const r = Math.floor((dy - CROW) / PRH);
    for (const i of L.pack.items) {
      if (L.pack.row.get(i) !== r) continue;
      const p = D.prs[i],
        e = p.m ?? p.c ?? nowRel;
      if (t >= p.a - tol && t <= e + tol) return { kind: "pr", i };
    }
    return null;
  }
  if (L.type === "item") {
    const cs = RT[L.rt].itemCalls[L.i];
    let best = -1,
      bd = tol;
    for (let j = lowerBound(cs, t - tol, (k) => cS[k]); j < cs.length && cS[cs[j]] <= t + tol; j++) {
      const i = cs[j];
      if ((cF[i] & 1 && !state.side) || !markOn(kindMark[cK[i]])) continue;
      const d = Math.abs(cS[i] - t);
      if (d <= bd) {
        bd = d;
        best = i;
      }
    }
    return best >= 0 ? { kind: "call", i: best } : { kind: "item", rt: L.rt, i: L.i };
  }
  return null;
}
