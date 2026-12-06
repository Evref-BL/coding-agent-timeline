// Markers and saved views.

import { D, T0 } from "./data.ts";
import { dateOf, dfDay, dfFull, esc } from "./format.ts";
import { EXPORT_ID, MARKS_KEY, hiddenMarks, init, setHiddenMarks, state, view } from "./state.ts";
import { $, projSel } from "./dom.ts";
import { placePop, refilter, renderLegend } from "./controls.ts";
import { HIDDEN_KEY, hiddenLanes, setHiddenLanes, solo } from "./lanes.ts";
import { draw, flagW, xOf } from "./draw.ts";
import { setView } from "./pointer.ts";
import { renderHidden } from "./stats.ts";
import { folds, setFold } from "./history.ts";

// ---- Markers and saved views ------------------------------------------------
// Markers keep their time, not their place in the data, so that a page built
// again keeps them; a view keeps the range, the lanes hidden and soloed, the
// groups open and shut, the marks the legend hides, the project and the folds.
// The page keeps both; an export starts from the markers in its range.
const MARKERS_KEY = D.span ? "usage-timeline.export.markers." + EXPORT_ID : "usage-timeline.markers";
const VIEWS_KEY = D.span ? "usage-timeline.export.views." + EXPORT_ID : "usage-timeline.views";
const loadList = (key, none) => {
  try {
    const v = JSON.parse(localStorage.getItem(key) || "null");
    return Array.isArray(v) ? v : none;
  } catch {
    return none;
  }
};
export let markers = loadList(MARKERS_KEY, Array.isArray(init.markers) ? init.markers : [])
  .filter((m) => m && isFinite(m.t) && typeof m.n === "string")
  .sort((a, b) => a.t - b.t);
export let views = loadList(VIEWS_KEY, []).filter(
  (v) => v && isFinite(v.a) && isFinite(v.b) && typeof v.n === "string",
);
const keepMarkers = () => {
  markers.sort((a, b) => a.t - b.t);
  try {
    localStorage.setItem(MARKERS_KEY, JSON.stringify(markers));
  } catch {}
};
const keepViews = () => {
  try {
    localStorage.setItem(VIEWS_KEY, JSON.stringify(views));
  } catch {}
};
export const markerX = (m) => xOf(m.t - T0);
export function markerAt(x) {
  let best = -1;
  markers.forEach((m, i) => {
    const mx = markerX(m);
    if (x >= mx - 4 && x <= mx + flagW(i) + 2) best = i;
  });
  return best;
}
export function addMarker(t) {
  markers.push({ t: t + T0, n: `Marker ${markers.length + 1}` });
  keepMarkers();
  draw();
  renderLocations();
}
const centreOn = (t) => {
  const span = view.b - view.a;
  setView(t - span / 2, t + span / 2);
};
export function stepMarker(d) {
  const c = (view.a + view.b) / 2 + T0,
    eps = 1e-3 * (view.b - view.a);
  const m = d < 0 ? markers.findLast((m) => m.t < c - eps) : markers.find((m) => m.t > c + eps);
  if (m) centreOn(m.t - T0);
}
const captureView = (n) => ({
  n,
  a: view.a + T0,
  b: view.b + T0,
  hidden: [...hiddenLanes],
  solo: Object.fromEntries(
    Object.entries(solo)
      .filter(([, set]) => set.size)
      .map(([g, set]) => [g, [...set]]),
  ),
  open: { ...state.open },
  shut: [...state.shut],
  marks: [...hiddenMarks],
  project: state.project >= 0 ? D.projects[state.project] : null,
  folds: { ...folds },
});
function viewSummary(v) {
  const soloed = Object.values<string[]>(v.solo || {}).reduce((n, ks) => n + ks.length, 0),
    hid = (v.hidden || []).length;
  return [
    `${dfDay.format(dateOf(v.a - T0))} – ${dfDay.format(dateOf(v.b - T0))}`,
    v.project,
    hid && `${hid} hidden`,
    soloed && `${soloed} soloed`,
  ]
    .filter(Boolean)
    .join(" · ");
}
export function recallView(v) {
  setHiddenLanes(new Set(v.hidden || []));
  try {
    localStorage.setItem(HIDDEN_KEY, JSON.stringify([...hiddenLanes]));
  } catch {}
  for (const g of Object.keys(solo)) delete solo[g];
  for (const [g, ks] of Object.entries<string[]>(v.solo || {})) solo[g] = new Set(ks);
  Object.assign(state.open, v.open || {});
  state.shut = new Set(v.shut || []);
  setHiddenMarks(new Set(v.marks || []));
  try {
    localStorage.setItem(MARKS_KEY, JSON.stringify([...hiddenMarks]));
  } catch {}
  const p = v.project == null ? -1 : D.projects.indexOf(v.project);
  state.project = p;
  projSel.value = String(p);
  if (v.folds) {
    setFold("panel", !!v.folds.panel);
    setFold("top", !!v.folds.top);
  }
  renderLegend();
  setView(v.a - T0, v.b - T0);
  refilter();
  renderHidden();
}
export function renderLocations() {
  const btn = $("locBtn"),
    n = markers.length + views.length;
  btn.textContent = n ? `Locations · ${n}` : "Locations";
  btn.title = "Markers and saved views: M drops a marker where the pointer is, 1 to 9 bring a view back";
  const pop = $("locPop");
  if (pop.hidden) return;
  const x = `<button class="btn" data-del aria-label="Delete it" title="Delete it">×</button>`;
  pop.innerHTML =
    `<h4>Markers</h4>` +
    (markers.length
      ? `<ul class="list">${markers
          .map(
            (m, i) =>
              `<li data-mk="${i}"><span class="num">${i + 1}</span>` +
              `<input class="name" value="${esc(m.n)}" aria-label="Marker ${i + 1}'s name"><span class="at">${esc(dfFull.format(dateOf(m.t - T0)))}</span>` +
              `<button class="btn" data-go title="Centre the view on it">Go</button>${x}</li>`,
          )
          .join("")}</ul>`
      : `<p class="note">None yet: M drops one where the pointer is on the timeline.</p>`) +
    `<h4>Views</h4>` +
    (views.length
      ? `<ul class="list">${views
          .map(
            (v, i) =>
              `<li data-vw="${i}"><span class="num view">${i < 9 ? i + 1 : ""}</span>` +
              `<input class="name" value="${esc(v.n)}" aria-label="View ${i + 1}'s name"><button class="btn" data-go title="${esc(`Bring it back${i < 9 ? ` (${i + 1})` : ""}: ${viewSummary(v)}`)}">Recall</button>` +
              `<button class="btn" data-set title="Keep the view as it is now under this name">Update</button>${x}</li>`,
          )
          .join("")}</ul>`
      : `<p class="note">None yet: a view keeps the range, the lanes hidden and soloed, the groups open, the legend, the project and the folds.</p>`) +
    `<div class="row"><button class="btn" id="vsave">Save this view</button></div>`;
  pop.querySelectorAll("[data-mk]").forEach((li) => {
    const i = +li.dataset.mk;
    li.querySelector("input").onchange = (e) => {
      markers[i].n = e.target.value.trim() || `Marker ${i + 1}`;
      keepMarkers();
      draw();
    };
    li.querySelector("[data-go]").onclick = () => centreOn(markers[i].t - T0);
    li.querySelector("[data-del]").onclick = () => {
      markers.splice(i, 1);
      keepMarkers();
      draw();
      renderLocations();
    };
  });
  pop.querySelectorAll("[data-vw]").forEach((li) => {
    const i = +li.dataset.vw;
    li.querySelector("input").onchange = (e) => {
      views[i].n = e.target.value.trim() || `View ${i + 1}`;
      keepViews();
    };
    li.querySelector("[data-go]").onclick = () => recallView(views[i]);
    li.querySelector("[data-set]").onclick = () => {
      views[i] = captureView(views[i].n);
      keepViews();
      renderLocations();
    };
    li.querySelector("[data-del]").onclick = () => {
      views.splice(i, 1);
      keepViews();
      renderLocations();
    };
  });
  $("vsave").onclick = () => {
    views.push(captureView(`View ${views.length + 1}`));
    keepViews();
    renderLocations();
  };
}
$("locBtn").onclick = () => {
  const open = $("locPop").hidden;
  $("locPop").hidden = !open;
  placePop($("locPop"));
  $("locBtn").setAttribute("aria-expanded", String(open));
  renderLocations();
};
