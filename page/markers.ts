// Markers and saved views.

import { signal, type ReadonlySignal } from "@preact/signals";
import { D, T0 } from "./data.ts";
import { EXPORT_ID, MARKS_KEY, hiddenMarks, init, setHiddenMarks, state, view } from "./state.ts";
import { projSel } from "./dom.ts";
import { refilter, renderLegend } from "./controls.ts";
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
/** A marker: its time, in seconds since the epoch, and its name. */
export interface Marker {
  t: number;
  n: string;
}
/** A saved view: its name, its range, and what it brings back, which a view
 * an older page saved may lack. */
export interface SavedView {
  n: string;
  a: number;
  b: number;
  hidden?: string[];
  solo?: Record<string, string[]>;
  open?: Record<string, boolean>;
  shut?: string[];
  marks?: string[];
  project?: string | null;
  folds?: { panel?: boolean; top?: boolean };
}
const markerList = signal<readonly Marker[]>(
  loadList(MARKERS_KEY, Array.isArray(init.markers) ? init.markers : [])
    .filter((m) => m && isFinite(m.t) && typeof m.n === "string")
    .sort((a, b) => a.t - b.t),
);
const viewList = signal<readonly SavedView[]>(
  loadList(VIEWS_KEY, []).filter((v) => v && isFinite(v.a) && isFinite(v.b) && typeof v.n === "string"),
);
/** The markers, in time order. */
export const markers: ReadonlySignal<readonly Marker[]> = markerList;
/** The views saved, in the order they were saved. */
export const views: ReadonlySignal<readonly SavedView[]> = viewList;
// Each marker and view has a key while the page is open, which names it to
// a list and its buttons through renames, inserts and deletes. It is kept
// beside the item, which storage and exports keep as it is; an item that
// takes another's place takes its key. The functions below that change an
// item take its key, and find the item as they run: a button rendered before
// a rename finds the renamed item, and one rendered before a delete finds
// none.
const keys = new WeakMap<object, number>();
let lastKey = 0;
export function keyOf(item: Marker | SavedView): number {
  if (!keys.has(item)) keys.set(item, ++lastKey);
  return keys.get(item);
}
const inPlaceOf = <T extends Marker | SavedView>(item: T, next: T): T => {
  keys.set(next, keyOf(item));
  return next;
};
function keepMarkers(next: Marker[]) {
  markerList.value = next.sort((a, b) => a.t - b.t);
  try {
    localStorage.setItem(MARKERS_KEY, JSON.stringify(next));
  } catch {}
  draw();
}
function keepViews(next: SavedView[]) {
  viewList.value = next;
  try {
    localStorage.setItem(VIEWS_KEY, JSON.stringify(next));
  } catch {}
}
export const markerX = (m) => xOf(m.t - T0);
export function markerAt(x) {
  let best = -1;
  markers.value.forEach((m, i) => {
    const mx = markerX(m);
    if (x >= mx - 4 && x <= mx + flagW(i) + 2) best = i;
  });
  return best;
}
export function addMarker(t) {
  const list = markers.value;
  keepMarkers([...list, { t: t + T0, n: `Marker ${list.length + 1}` }]);
}
/** Names a marker; a name left empty is its number's. */
export function renameMarker(key: number, name: string) {
  const list = markers.value,
    i = list.findIndex((m) => keyOf(m) === key);
  if (i < 0) return;
  const n = name.trim() || `Marker ${i + 1}`;
  keepMarkers(list.map((m, j) => (j === i ? inPlaceOf(m, { ...m, n }) : m)));
}
export function deleteMarker(key: number) {
  keepMarkers(markers.value.filter((m) => keyOf(m) !== key));
}
const centreOn = (t) => {
  const span = view.b - view.a;
  setView(t - span / 2, t + span / 2);
};
export function centreOnMarker(key: number) {
  const m = markers.value.find((m) => keyOf(m) === key);
  if (m) centreOn(m.t - T0);
}
export function stepMarker(d) {
  const c = (view.a + view.b) / 2 + T0,
    eps = 1e-3 * (view.b - view.a);
  const m = d < 0 ? markers.value.findLast((m) => m.t < c - eps) : markers.value.find((m) => m.t > c + eps);
  if (m) centreOn(m.t - T0);
}
const captureView = (n: string): SavedView => ({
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
/** Saves the view as it is now, after the others. */
export function saveView() {
  const list = views.value;
  keepViews([...list, captureView(`View ${list.length + 1}`)]);
}
/** Names a view; a name left empty is its number's. */
export function renameView(key: number, name: string) {
  const list = views.value,
    i = list.findIndex((v) => keyOf(v) === key);
  if (i < 0) return;
  const n = name.trim() || `View ${i + 1}`;
  keepViews(list.map((v, j) => (j === i ? inPlaceOf(v, { ...v, n }) : v)));
}
/** Keeps the view as it is now under a saved view's name, in its place. */
export function updateView(key: number) {
  keepViews(views.value.map((v) => (keyOf(v) === key ? inPlaceOf(v, captureView(v.n)) : v)));
}
export function deleteView(key: number) {
  keepViews(views.value.filter((v) => keyOf(v) !== key));
}
/** Brings back a saved view. */
export function recallSavedView(key: number) {
  const v = views.value.find((v) => keyOf(v) === key);
  if (v) recallView(v);
}
export function recallView(v) {
  setHiddenLanes(new Set(v.hidden || []));
  try {
    localStorage.setItem(HIDDEN_KEY, JSON.stringify([...hiddenLanes]));
  } catch {}
  for (const g of Object.keys(solo)) delete solo[g];
  for (const [g, ks] of Object.entries<string[]>(v.solo || {})) solo[g] = new Set(ks);
  state.open = { ...state.open, ...v.open };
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
