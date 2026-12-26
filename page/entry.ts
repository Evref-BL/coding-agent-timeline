import "./main.ts";
import type { TimelineTheme, TimelineView } from "../browser/contracts.ts";
import { chooseTheme } from "./theme.ts";
import { labelTheme } from "./main.ts";
import { T0 } from "./data.ts";
import { state, view, readColors } from "./state.ts";
import { refOf } from "./refs.ts";
import { openRef } from "./controls.ts";
import { setView as placeView } from "./pointer.ts";
export { rest } from "./pointer.ts";
import { drawAll, clearHighlights } from "./draw.ts";
import { showTime } from "./cursor.ts";
import { captureView, recallView, savePending, type SavedView } from "./markers.ts";
import { typed, typeSearch, searchNow } from "./controls.ts";
import { effect } from "@preact/signals";
import { env } from "./environment.ts";
import { carryRange, resumeRange } from "./history.ts";
import { anyOpen } from "./open.ts";
import { carryReplay, resumeReplay, type CarriedReplay } from "./ui/replay.tsx";

effect(() => env.busyChanged(anyOpen.value));
/** Whether the person has something open that new data would close. */
export const busy = () => anyOpen.value;

export function getView(): TimelineView {
  const target = state.pick ?? (state.sel >= 0 ? { k: "turn" as const, i: state.sel } : null);
  return { from: T0 + view.a, to: T0 + view.b, ref: target ? (refOf(target)?.ref ?? null) : null };
}
export const select = openRef;
export function setView(next: TimelineView) {
  if (
    !Number.isFinite(next.from) ||
    !Number.isFinite(next.to) ||
    !Number.isFinite(new Date(next.from * 1000).getTime()) ||
    !Number.isFinite(new Date(next.to * 1000).getTime()) ||
    next.to - next.from < 60
  )
    throw new Error("A timeline view needs a finite range of at least one minute");
  // What is selected stays as the person left it, their search with it: a host
  // moves the range many times.
  if ((next.ref || null) !== getView().ref && (!next.ref || !openRef(next.ref))) clearHighlights();
  placeView(next.from - T0, next.to - T0);
}
export function setTime(at: number | null) {
  if (at !== null && !Number.isFinite(new Date(at * 1000).getTime()))
    throw new Error("A timeline time is in seconds since 1970, or null for none");
  showTime(at === null ? null : at - T0);
}
/** What a person set up in this core that its preferences do not keep:
 * the filters, groups and folds a saved view holds, a range typed far past the
 * data, the search, and the replay where it shows. The markers a save waits for are saved first, for
 * the core that takes over to read. */
export function carry(): {
  view: SavedView;
  range: { from: string; to: string } | null;
  q: string;
  replay: CarriedReplay | null;
} {
  savePending();
  return { view: captureView(""), range: carryRange(), q: typed.value, replay: carryReplay() };
}
/** Sets up what `carry` took from the core this one replaces. */
export function resume(carried: {
  view: SavedView;
  range?: { from: string; to: string } | null;
  q: string;
  replay?: CarriedReplay | null;
}) {
  recallView(carried.view);
  if (carried.range) resumeRange(carried.range);
  if (carried.q) {
    typeSearch(carried.q);
    searchNow();
  }
  if (carried.replay) resumeReplay(carried.replay);
}
export function refreshTheme() {
  readColors();
  drawAll();
  labelTheme();
}
export function setTheme(next: TimelineTheme) {
  chooseTheme(next);
  refreshTheme();
}
