// The counts over the timeline, and the list of hidden lanes.

import { D, KINDS, N, P, PK, RT, S, cF, cK, cS, cSe, cap, noun, repoIdx, repoNames, repoOf, work } from "./data.ts";
import { COST_TIP, WORK_TIP, esc, fmtN, fmtUsd, fmtWork, lowerBound, priceTip } from "./format.ts";
import { state, view } from "./state.ts";
import { sessionName } from "./search.ts";
import { $ } from "./dom.ts";
import { placePop, refilter } from "./controls.ts";
import { shownPrs } from "./layout.ts";
import { HIDDEN_KEY, hiddenLanes, shownRepo, shownSession } from "./lanes.ts";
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
const GROUPS = { repos: "Repositories", ...Object.fromEntries(RT.map((t) => [t.key, t.name])), sessions: "Sessions" };
export const setHidden = (key, hide) => setHiddenMany([key], hide);
export function setHiddenMany(keys, hide) {
  for (const key of keys)
    if (hide) hiddenLanes.add(key);
    else hiddenLanes.delete(key);
  try {
    localStorage.setItem(HIDDEN_KEY, JSON.stringify([...hiddenLanes]));
  } catch {}
  state.gut = -1;
  state.hover = null;
  hideTip();
  refilter();
  renderHidden();
}
function hiddenName(key) {
  const [kind, rest] = [key[0], key.slice(2)];
  if (kind === "s") {
    const i = S.findIndex((s) => s.id === rest);
    return ["Session", i >= 0 ? `${sessionName(i)} · ${rest}` : rest];
  }
  if (kind === "r") {
    const r = repoIdx.get(rest);
    return ["Repository", r != null ? repoNames[r] : rest];
  }
  if (kind === "x") {
    const at = rest.indexOf("/"),
      t = RT.find((t) => t.key === rest.slice(0, at));
    return [t ? cap(t.one) : "Item", rest.slice(at + 1)];
  }
  return ["Group", GROUPS[rest] || rest];
}
export function renderHidden() {
  const n = hiddenLanes.size;
  $("hid").hidden = !n;
  $("hidBtn").textContent = `Hidden · ${n}`;
  if (!n) {
    $("hidPop").hidden = true;
    $("hidBtn").setAttribute("aria-expanded", "false");
  }
  const keys = [...hiddenLanes].sort();
  $("hidPop").innerHTML =
    `<ul class="list">${keys
      .map((k) => {
        const [kind, name] = hiddenName(k);
        return `<li><span class="kind">${esc(kind)}</span><span class="what" title="${esc(name)}">${esc(name)}</span><button class="btn" data-k="${esc(k)}">Show</button></li>`;
      })
      .join("")}</ul>` + `<div class="row"><button class="btn" id="showAll">Show all</button></div>`;
  $("hidPop")
    .querySelectorAll("[data-k]")
    .forEach((b) => (b.onclick = () => setHidden(b.dataset.k, false)));
  $("showAll").onclick = () => {
    hiddenLanes.clear();
    setHidden("", false);
  };
}
$("hidBtn").onclick = () => {
  const open = $("hidPop").hidden;
  $("hidPop").hidden = !open;
  placePop($("hidPop"));
  $("hidBtn").setAttribute("aria-expanded", String(open));
};
document.addEventListener("pointerdown", (e) => {
  if (!$("hidPop").hidden && !$("hid").contains(e.target)) {
    $("hidPop").hidden = true;
    $("hidBtn").setAttribute("aria-expanded", "false");
  }
  if (!$("expPop").hidden && !$("exp").contains(e.target)) {
    $("expPop").hidden = true;
    $("expBtn").setAttribute("aria-expanded", "false");
  }
  if (!$("scopePop").hidden && !$("find").contains(e.target)) {
    $("scopePop").hidden = true;
    $("scopeBtn").setAttribute("aria-expanded", "false");
  }
  if (!$("ordPop").hidden && !$("ord").contains(e.target)) {
    $("ordPop").hidden = true;
    $("ordBtn").setAttribute("aria-expanded", "false");
  }
  if (!$("locPop").hidden && !$("loc").contains(e.target)) {
    $("locPop").hidden = true;
    $("locBtn").setAttribute("aria-expanded", "false");
  }
  if (!$("colorPop").hidden && !$("colorPop").contains(e.target)) $("colorPop").hidden = true;
});
