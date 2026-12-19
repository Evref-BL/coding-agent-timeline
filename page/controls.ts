import { env } from "./environment.ts";
// The header's controls: the project, the filter, the search and its scope,
// and the legend.

import { signal, type ReadonlySignal } from "@preact/signals";
import { dataStart, nowRel } from "./data.ts";
import { MARKS_KEY, SCOPES, SCOPE_KEY, setMark, state, toggled, view } from "./state.ts";
import { $ } from "./dom.ts";
import { buildPrSteps, fitLanes, fitted, relayout, restoreLayout, setCompact, vzoom } from "./layout.ts";
import { buildRunning } from "./lanes.ts";
import { drawAll, plusLocalDays } from "./draw.ts";
import { buildOverview } from "./overview.ts";
import { setView, zoomAt } from "./pointer.ts";
import { hideTip } from "./ui/tip.tsx";
import { renderPanel } from "./panel.ts";
import { looksLikeRef, parseRef } from "./refs.ts";
import { openTarget } from "./hover.ts";
import { closePick } from "./picks.ts";
import { readFilter } from "./filter.ts";

// ---- Controls -------------------------------------------------------------
/** Shows the project `p` only, or all of them with -1. */
export function pickProject(p: number) {
  state.project = p;
  refilter();
}
// What is typed in the filter field, read a moment after the last key, or
// at once on Enter.
const typedFilterSignal = signal<string>(state.filter);
/** What the filter field holds. */
export const typedFilter: ReadonlySignal<string> = typedFilterSignal;
let fTimer: ReturnType<typeof setTimeout> | undefined;
/** Sets the filter to `text`, without laying the lanes out again: see
 * typeFilter for a filter typed. */
export function setFilter(text: string) {
  env.clearTimeout(fTimer);
  fTimer = undefined;
  typedFilterSignal.value = text;
  readFilter(text.trim());
  state.filter = text.trim();
}
/** Takes what is typed in the filter field, and filters by it a moment
 * after the last key, or `now`. */
export function typeFilter(text: string, now = false) {
  typedFilterSignal.value = text;
  env.clearTimeout(fTimer);
  const run = () => {
    fTimer = undefined;
    if (text.trim() === state.filter) return;
    setFilter(text);
    refilter();
  };
  if (now) run();
  else fTimer = env.setTimeout(run, 250);
}
export function refilter() {
  buildRunning();
  buildPrSteps();
  buildOverview();
  relayout();
  renderPanel();
}
// What is typed in the search field: the search reads it a moment after the
// last key, trimmed and in lower case, as state.q.
const typedSignal = signal<string>(state.q);
/** What the search field holds. */
export const typed: ReadonlySignal<string> = typedSignal;
// The search waiting for its moment, if one is.
let qTimer: ReturnType<typeof setTimeout> | undefined;
function runSearch() {
  qTimer = undefined;
  state.q = typed.value.trim().toLowerCase();
  drawAll();
  renderPanel();
}
/** Takes what is typed in the search field, and searches for it a moment
 * after the last key: not while it is `composing`, typed with an input
 * method, which leaves it unfinished until the composition ends. */
export function typeSearch(text: string, composing = false) {
  typedSignal.value = text;
  env.clearTimeout(qTimer);
  qTimer = composing ? undefined : env.setTimeout(runSearch, 150);
}
/** Runs now the search a key typed a moment ago, if it is still waiting. */
export function searchNow() {
  if (qTimer === undefined) return;
  env.clearTimeout(qTimer);
  runSearch();
}
/** Searches for `text`, as a file in the panel asks: the calls too, where the
 * scope left them out, and the panel shows what it found. */
export function searchCalls(text: string) {
  state.pick = null;
  state.sel = -1;
  if (!state.scope.has("calls")) setScope(toggled(state.scope, ["calls"], true));
  typeSearch(text);
  searchNow();
}
/** Empties the search field and the search. */
export function clearSearch() {
  typedSignal.value = "";
  state.q = "";
}
/** Opens what the reference `text` names, as pasted in the search field or
 * given in the page's address, in the middle of the view, and empties the
 * search: false, the search left as it is, where it names nothing on this
 * page or is no reference. */
export function openRef(text: string): boolean {
  const t = looksLikeRef(text) ? parseRef(text) : null;
  if (!t) return false;
  env.clearTimeout(qTimer);
  qTimer = undefined;
  clearSearch();
  openTarget(t, true);
  return true;
}
/** Opens what the reference `text` names, as Enter in the search field or
 * the page's address asks: where it names nothing on this page, it is
 * searched for, and the panel shows what was found, which says so. */
export function goToRef(text: string) {
  if (openRef(text)) return;
  typeSearch(text);
  searchNow();
  closePick();
}
/** Searches in the kinds `scope` names, and keeps them. */
export function setScope(scope: ReadonlySet<string>) {
  state.scope = scope;
  try {
    env.storage.setItem(SCOPE_KEY, JSON.stringify(Object.keys(SCOPES).filter((k) => !state.scope.has(k))));
  } catch {}
  if (state.q) {
    drawAll();
    renderPanel();
  }
}
env.queryAll<HTMLElement>("#presets button").forEach(
  (b) =>
    (b.onclick = () => {
      if (b.dataset.span === "all") setView(dataStart - 3600, nowRel + 3600);
      else {
        const w = +b.dataset.span,
          latest = (view.a + view.b) / 2 >= nowRel - w / 2 + 1800,
          c = latest ? nowRel - w / 2 + 1800 : (view.a + view.b) / 2,
          days = Math.floor(w / 86400);
        // Week and Day count local days, which a clock change makes 23 or 25
        // hours long; the latest ends where it would, after now.
        if (!days) setView(c - w / 2, c + w / 2);
        else if (latest) setView(plusLocalDays(c + w / 2, -days), c + w / 2);
        else setView(c - w / 2, plusLocalDays(c - w / 2, days));
      }
      b.setAttribute("aria-pressed", "true");
    }),
);
$("zin").onclick = () => zoomAt((view.a + view.b) / 2, 0.5);
$("vin").onclick = () => vzoom(1.35, 0);
$("vout").onclick = () => vzoom(1 / 1.35, 0);
$("fitBtn").onclick = () => (fitted() ? restoreLayout() : fitLanes());
$("compact").checked = !!state.compact;
$("compact").onchange = (e) => setCompact(e.target.checked);
$("zout").onclick = () => zoomAt((view.a + view.b) / 2, 2);

// ---- Legend ---------------------------------------------------------------
// The legend's marks, in ui/legend.tsx, hide what they stand for on the
// timeline, or show it again.
/** Shows the marks `keys` on the timeline, or hides them, and keeps the
 * marks hidden. */
export function setMarks(keys: string[], on: boolean) {
  for (const k of keys) setMark(k, on);
  try {
    env.storage.setItem(MARKS_KEY, JSON.stringify([...state.hiddenMarks]));
  } catch {}
  state.hover = null;
  hideTip();
  buildPrSteps();
  relayout();
  // Subagents' rows and their buttons come and go with their calls, which
  // the panel counts.
  if (keys.includes("subagent")) renderPanel();
}
