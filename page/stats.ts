// The counts over the timeline, and what hides lanes and shows them again.

import { D, KINDS, N, P, PK, cF, cK, cS, cSe, noun, repoOf, work } from "./data.ts";
import { COST_TIP, WORK_TIP, esc, fmtN, fmtUsd, fmtWork, lowerBound, priceTip } from "./format.ts";
import { state, toggled, view } from "./state.ts";
import { $ } from "./dom.ts";
import { refilter } from "./controls.ts";
import { shownPrs } from "./layout.ts";
import { HIDDEN_KEY, shownRepo, shownSession } from "./lanes.ts";
import { hideTip } from "./hover.ts";
import { renderPanel } from "./panel.ts";

// ---- Stats ----------------------------------------------------------------
let statTimer;
export function updateStats() {
  clearTimeout(statTimer);
  statTimer = setTimeout(() => {
    let prompts = 0,
      calls = 0,
      errs = 0,
      commits = 0,
      merged = 0,
      rel = 0,
      out = 0,
      cost = 0;
    const byKind = Array.from({ length: PK }, () => 0);
    for (const p of P)
      if (p.t >= view.a && p.t <= view.b && shownSession(p.s)) {
        if (p.k < 3) prompts++;
        out += p.tk ? p.tk[1] : 0;
        cost += p.c || 0;
      }
    for (let i = lowerBound(cS, view.a, (v) => v); i < N && cS[i] <= view.b; i++) {
      if (!shownSession(cSe[i])) continue;
      calls++;
      if (cK[i] < PK) byKind[cK[i]]++;
      if (cF[i] & 2) errs++;
    }
    D.commits.forEach((c) => {
      if (c[0] >= view.a && c[0] <= view.b && shownRepo(c[1])) commits++;
    });
    shownPrs.forEach((p) => {
      if (p.m != null && p.m >= view.a && p.m <= view.b) merged++;
    });
    D.releases.forEach((r) => {
      if (r.t >= view.a && r.t <= view.b && shownRepo(repoOf(r.r))) rel++;
    });
    const w = work(view.a, view.b, shownSession);
    $("stats").innerHTML = [
      [prompts, noun(prompts, "prompt")],
      [fmtWork(w.turns), "agent worktime", "The turns in view, " + WORK_TIP],
      [calls, noun(calls, "tool call")],
      ...KINDS.slice(0, PK).map((k, j) => [byKind[j], esc(k.n) + " " + noun(byKind[j], "call")]),
      [errs, "failed"],
      [commits, noun(commits, "commit")],
      [merged, noun(merged, "PR merged", "PRs merged")],
      [rel, noun(rel, "release")],
      [fmtN(out), noun(out, "output token")],
      [fmtUsd(cost), "at API prices", "What the turns started in view " + COST_TIP + priceTip(w.models.keys())],
    ]
      .map(
        ([v, l, tip]) =>
          `<div class="stat"${tip ? ` title="${esc(tip)}"` : ""}><b>${typeof v === "number" ? v.toLocaleString() : v}</b><span>${l}</span></div>`,
      )
      .join("");
    if (state.sel < 0 && !state.q && !state.pick) renderPanel();
  }, 60);
}

// ---- Hidden lanes ---------------------------------------------------------
export const setHidden = (key, hide) => setHiddenMany([key], hide);
export function setHiddenMany(keys, hide) {
  state.hiddenLanes = toggled(state.hiddenLanes, keys, hide);
  try {
    localStorage.setItem(HIDDEN_KEY, JSON.stringify([...state.hiddenLanes]));
  } catch {}
  state.gut = -1;
  state.hover = null;
  hideTip();
  refilter();
}
document.addEventListener("pointerdown", (e) => {
  if (!$("expPop").hidden && !$("exp").contains(e.target)) {
    $("expPop").hidden = true;
    $("expBtn").setAttribute("aria-expanded", "false");
  }
  if (!$("scopePop").hidden && !$("find").contains(e.target)) {
    $("scopePop").hidden = true;
    $("scopeBtn").setAttribute("aria-expanded", "false");
  }
  if (!$("colorPop").hidden && !$("colorPop").contains(e.target)) $("colorPop").hidden = true;
});
