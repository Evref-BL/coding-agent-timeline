import { env } from "./environment.ts";
// Markers and saved views.

import { signal, type ReadonlySignal } from "@preact/signals";
import { opens } from "./open.ts";
import type { Anchor } from "../lib/data.ts";
import { HOST_NAME } from "../lib/data-rules.ts";
import { D, T0 } from "./data.ts";
import { EXPORT_ID, MARKS_KEY, init, state, view } from "./state.ts";
import { refilter, setFilter } from "./controls.ts";
import { HIDDEN_KEY } from "./lanes.ts";
import { draw, flagW, xOf } from "./draw.ts";
import { setView } from "./pointer.ts";
import { folds, setFold } from "./history.ts";
import {
  anchorOf,
  anchorText,
  parseRef,
  resolveAnchor,
  sameTarget,
  targetName,
  targetTime,
  type Target,
} from "./refs.ts";

// ---- Markers and saved views ------------------------------------------------
// Markers keep their time, not their place in the data, so that a page built
// again keeps them, and a comment, the reader's own words. A marker anchored
// to an element keeps the ids its source gives it, never its place in the
// data: on a page that holds the element, the marker is at its time and
// opens it; on one that does not, it is a time marker, its anchor kept. A
// view keeps the range, the lanes hidden and soloed, the groups open and
// shut, the marks the legend hides, the project and the folds. The page keeps
// both; an export starts from the markers in its range.
const MARKERS_KEY = D.span ? "usage-timeline.export.markers." + EXPORT_ID : "usage-timeline.markers";
const VIEWS_KEY = D.span ? "usage-timeline.export.views." + EXPORT_ID : "usage-timeline.views";
const loadList = (key, none) => {
  try {
    const v = JSON.parse(env.storage.getItem(key) || "null");
    return Array.isArray(v) ? v : none;
  } catch {
    return none;
  }
};
/** A marker: its time, in seconds since the epoch, its name, its comment,
 * and the element it is about, which a marker an older page kept lacks. */
export interface Marker {
  t: number;
  n: string;
  c?: string;
  at?: Anchor;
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
  filter?: string;
  folds?: { panel?: boolean; top?: boolean };
}
// An anchor's fields, each of its type: what storage or a page someone sent
// holds of another shape is left out.
const ANCHOR_FIELDS = {
  s: "string",
  host: "string",
  g: "string",
  p: "string",
  c: "string",
  r: "string",
  h: "string",
  pr: "number",
  tag: "string",
  i: "string",
};
function cleanAnchor(a: unknown): Anchor | null {
  if (!a || typeof a !== "object") return null;
  const out = Object.fromEntries(
    Object.entries(ANCHOR_FIELDS)
      .filter(([k, type]) => typeof a[k] === type && (type !== "string" || a[k]))
      .filter(([k]) => k !== "host" || HOST_NAME.test(a[k]))
      .map(([k]) => [k, a[k]]),
  );
  return Object.keys(out).length ? out : null;
}
/** A marker as storage or a page holds it, its anchored element's time once
 * the anchor is found on this page; null for what is no marker. */
function readMarker(m): Marker | null {
  if (!m || !isFinite(m.t) || typeof m.n !== "string") return null;
  const out: Marker = { t: +m.t, n: m.n },
    at = cleanAnchor(m.at);
  if (typeof m.c === "string" && m.c.trim()) out.c = m.c;
  if (at) {
    out.at = at;
    const t = resolveAnchor(at);
    if (t) out.t = T0 + targetTime(t);
  }
  return out;
}
const markerList = signal<readonly Marker[]>(
  loadList(MARKERS_KEY, Array.isArray(init.markers) ? init.markers : [])
    .map(readMarker)
    .filter(Boolean)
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
// Markers are written to storage at once, but while a comment is typed: then
// once the typing pauses, and as the page is left.
let saveLater: ReturnType<typeof setTimeout> | null = null;
function saveMarkers() {
  if (saveLater !== null) env.clearTimeout(saveLater);
  saveLater = null;
  try {
    env.storage.setItem(MARKERS_KEY, JSON.stringify(markerList.value));
  } catch {}
}
const savePending = () => {
  if (saveLater !== null) saveMarkers();
};
env.listenGlobal("pagehide", savePending);
// An embedding's surface taken out, or its data replaced, is a page left.
env.onLeave(savePending);
/** Keeps the markers `next`; `redraw` false for a change the timeline does
 * not show, a comment's, which is saved once the typing pauses. */
function keepMarkers(next: Marker[], redraw = true) {
  markerList.value = next.sort((a, b) => a.t - b.t);
  if (redraw) {
    saveMarkers();
    draw();
  } else {
    if (saveLater !== null) env.clearTimeout(saveLater);
    saveLater = env.setTimeout(saveMarkers, 400);
  }
}
function keepViews(next: SavedView[]) {
  viewList.value = next;
  try {
    env.storage.setItem(VIEWS_KEY, JSON.stringify(next));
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
// The element each marker's anchor names on this page, found once: the data
// does not change.
const targets = new WeakMap<Marker, Target | null>();
/** The element `m` is anchored to on this page, or null: a time marker, or
 * one whose element this page does not hold. */
export function targetOf(m: Marker): Target | null {
  if (!m.at) return null;
  if (!targets.has(m)) targets.set(m, resolveAnchor(m.at));
  return targets.get(m);
}
/** Drops a marker on the element `t`, anchored to it where the data names
 * it, at its time: answers its key. */
export function markTarget(t: Target): number {
  const list = markers.value,
    at = anchorOf(t),
    m: Marker = { t: targetTime(t) + T0, n: `Marker ${list.length + 1}`, ...(at && { at }) };
  if (at) targets.set(m, t);
  keepMarkers([...list, m]);
  return keyOf(m);
}
/** The markers anchored to the element `t`. */
export const markersOn = (t: Target) => markers.value.filter((m) => sameTarget(targetOf(m), t));
/** Gives a marker its comment; one left empty takes it away. */
export function commentMarker(key: number, text: string) {
  const list = markers.value,
    i = list.findIndex((m) => keyOf(m) === key);
  if (i < 0 || (list[i].c ?? "") === (text.trim() ? text : "")) return;
  const { c: _, ...rest } = list[i],
    next: Marker = text.trim() ? { ...rest, c: text } : rest;
  if (targets.has(list[i])) targets.set(next, targets.get(list[i]));
  keepMarkers(
    list.map((m, j) => (j === i ? inPlaceOf(m, next) : m)),
    false,
  );
}
const pad = (n: number) => String(n).padStart(2, "0");
/** A time in seconds since the epoch, as the page's clock reads it, with
 * its offset from UTC. */
function localTime(t: number) {
  const d = new Date(t * 1000),
    off = -d.getTimezoneOffset();
  return (
    `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ` +
    `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())} ` +
    `${off < 0 ? "-" : "+"}${pad(Math.floor(Math.abs(off) / 60))}:${pad(Math.abs(off) % 60)}`
  );
}
/** A marker as text, to paste into a prompt, an issue or a chat: its number,
 * name and time, its anchor's reference, and its comment. */
export function markerText(m: Marker): string {
  const n = markers.value.indexOf(m) + 1,
    lines = [`${n}. ${m.n} · ${localTime(m.t)}`];
  if (m.at) lines.push(anchorText(m.at));
  if (m.c) lines.push(...m.c.trimEnd().split(/\r?\n/));
  const indent = " ".repeat(String(n).length + 2);
  return lines.map((l, j) => (j ? indent + l : l)).join("\n");
}
/** The markers between `a` and `b`, in seconds from T0. */
export const markersIn = (a: number, b: number) => markers.value.filter((m) => m.t - T0 >= a && m.t - T0 <= b);
/** The markers between `a` and `b` as text, one after the other. */
export const markersText = (a: number, b: number) => markersIn(a, b).map(markerText).join("\n\n");
/** Names a marker; a name left empty is its number's. */
/** Whether the page kept no markers yet: what its data marks, it marks as
 * it first opens. */
export const firstOpen = (() => {
  try {
    return env.storage.getItem(MARKERS_KEY) === null;
  } catch {
    return true;
  }
})();
/** Marks what the reference `ref` names, named as the panel names it,
 * unless a marker is on it already: false where this page holds nothing it
 * names. */
export function markRef(ref: string): boolean {
  const t = parseRef(ref);
  if (!t) return false;
  if (!markersOn(t).length) renameMarker(markTarget(t), targetName(t).replace(/^the /, ""));
  return true;
}
/** Names a marker; answers the name kept, the default for none. */
export function renameMarker(key: number, name: string): string {
  const list = markers.value,
    i = list.findIndex((m) => keyOf(m) === key);
  if (i < 0) return name;
  const n = name.trim() || `Marker ${i + 1}`,
    next = { ...list[i], n };
  if (targets.has(list[i])) targets.set(next, targets.get(list[i]));
  keepMarkers(list.map((m, j) => (j === i ? inPlaceOf(m, next) : m)));
  return n;
}
const deleted = signal<Marker | null>(null);
// New data would take the chance to bring it back.
opens(deleted);
export const deletedMarker: ReadonlySignal<Marker | null> = deleted;
// How long the marker deleted can be brought back, while the pointer and the
// focus are elsewhere.
const UNDO_FOR = 10_000;
let undoLater: ReturnType<typeof setTimeout> | undefined;
const holding = { pointer: false, focus: false };
/** Holds the undo while the pointer or the focus is on it, `by` saying which
 * came or went; once neither is, lets it go after a while. */
export function holdUndo(by: "pointer" | "focus", held: boolean) {
  holding[by] = held;
  env.clearTimeout(undoLater);
  if (!holding.pointer && !holding.focus && deleted.value) undoLater = env.setTimeout(dropUndo, UNDO_FOR);
}
/** Lets the marker deleted go: it can no longer be brought back. */
export function dropUndo() {
  env.clearTimeout(undoLater);
  deleted.value = null;
}
export function deleteMarker(key: number) {
  const m = markers.value.find((m) => keyOf(m) === key);
  if (!m) return;
  deleted.value = m;
  holdUndo("pointer", holding.pointer);
  keepMarkers(markers.value.filter((m) => keyOf(m) !== key));
}
export function undoMarker() {
  const m = deleted.value;
  if (!m) return;
  dropUndo();
  keepMarkers([...markers.value, m]);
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
export const captureView = (n: string): SavedView => ({
  n,
  a: view.a + T0,
  b: view.b + T0,
  hidden: [...state.hiddenLanes],
  solo: Object.fromEntries(
    Object.entries(state.solo)
      .filter(([, set]) => set.size)
      .map(([g, set]) => [g, [...set]]),
  ),
  open: { ...state.open },
  shut: [...state.shut],
  marks: [...state.hiddenMarks],
  project: state.project >= 0 ? D.projects[state.project] : null,
  ...(state.filter && { filter: state.filter }),
  folds: { ...folds },
});
/** Saves the view as it is now, after the others. */
export function saveView() {
  const list = views.value;
  keepViews([...list, captureView(`View ${list.length + 1}`)]);
}
/** Names a view; a name left empty is its number's. */
/** Names a saved view; answers the name kept, the default for none. */
export function renameView(key: number, name: string): string {
  const list = views.value,
    i = list.findIndex((v) => keyOf(v) === key);
  if (i < 0) return name;
  const n = name.trim() || `View ${i + 1}`;
  keepViews(list.map((v, j) => (j === i ? inPlaceOf(v, { ...v, n }) : v)));
  return n;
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
  state.hiddenLanes = new Set(v.hidden || []);
  try {
    env.storage.setItem(HIDDEN_KEY, JSON.stringify([...state.hiddenLanes]));
  } catch {}
  state.solo = Object.fromEntries(Object.entries<string[]>(v.solo || {}).map(([g, ks]) => [g, new Set(ks)]));
  state.open = { ...state.open, ...v.open };
  state.shut = new Set(v.shut || []);
  state.hiddenMarks = new Set(v.marks || []);
  try {
    env.storage.setItem(MARKS_KEY, JSON.stringify([...state.hiddenMarks]));
  } catch {}
  const p = v.project == null ? -1 : D.projects.indexOf(v.project);
  state.project = p;
  setFilter(typeof v.filter === "string" ? v.filter : "");
  if (v.folds) {
    setFold("panel", !!v.folds.panel);
    setFold("top", !!v.folds.top);
  }
  setView(v.a - T0, v.b - T0);
  refilter();
}
