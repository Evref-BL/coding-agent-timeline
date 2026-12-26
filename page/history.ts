import { env, keep, kept } from "./environment.ts";
// The exact range, the selection history and the folds.

import { signal } from "@preact/signals";
import { D, P, T0 } from "./data.ts";
import { dateOf } from "./format.ts";
import { state, view } from "./state.ts";
import { $, panel, wrap } from "./dom.ts";
import { MAC } from "./dom.ts";
import { drawAll } from "./draw.ts";
import { opens } from "./open.ts";
import { clipped, setView } from "./pointer.ts";
import { select } from "./hover.ts";
import { panelName, renderPanel } from "./panel.ts";
import { pick } from "./picks.ts";

// ---- Exact range ----------------------------------------------------------
const pad2 = (n) => String(n).padStart(2, "0");
export const toInput = (t) => {
  const d = dateOf(t);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}T${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
};
/** The time a field says. As the clock is set back, it shows an hour twice,
 * and a field does not say which: the time is then the nearest to `near`, the
 * one the range had, so that a field left as it was says the same time. */
const fromInput = (v, near) => {
  const ms = v ? new Date(v).getTime() : NaN;
  if (isNaN(ms)) return null;
  const offset = (days) => new Date(ms + days * 86400e3).getTimezoneOffset(),
    t = ms / 1000 - T0,
    again = t + (offset(1) - offset(-1)) * 60;
  return toInput(again) === toInput(t) && Math.abs(again - near) < Math.abs(t - near) ? again : t;
};
// What the fields said as a range far wider than what the page holds was
// applied, and the range shown for it: they go on saying it, since nothing is
// past the range shown, and the end typed next goes with them.
let far: { a: number; b: number; from: string; to: string } | null = null;
/** What the fields say of a range far wider than what the page holds, for the
 * core that new data brings: it holds more, and says it again. */
export const carryRange = () => far && { from: far.from, to: far.to };
export function resumeRange(said: { from: string; to: string }) {
  $("from").value = said.from;
  $("to").value = said.to;
  applyRange();
}
export function syncRange() {
  if (far && (far.a !== view.a || far.b !== view.b)) far = null;
  for (const [id, t] of [
    ["from", view.a],
    ["to", view.b],
  ] as const) {
    const el = $(id);
    if (env.active() !== el) {
      el.value = far?.[id] ?? toInput(t);
      el.removeAttribute("aria-invalid");
    }
  }
}
/** The range the fields say, in seconds from T0, marking both where they say
 * none. */
function readRange(): [a: number, b: number] | null {
  const a = fromInput($("from").value, view.a),
    b = fromInput($("to").value, view.b),
    bad = a == null || b == null || b - a < 60;
  $("from").setAttribute("aria-invalid", String(bad));
  $("to").setAttribute("aria-invalid", String(bad));
  return bad ? null : [a, b];
}
// The range is what the fields say, to the second: they show no seconds, so a
// range near the one in view is another one.
function applyRange() {
  const said = readRange();
  if (!said) return;
  const [a, b] = clipped(...said);
  far = a === said[0] && b === said[1] ? null : { a, b, from: $("from").value, to: $("to").value };
  if (a !== view.a || b !== view.b) setView(a, b);
}
// Whether a field is being filled: a key or a press went to it, and it is
// neither left nor applied. New data would take the place of what is typed.
const filling = signal(false);
opens(filling);
let filled: ReturnType<typeof setTimeout> | undefined;
function fill(on: boolean) {
  env.clearTimeout(filled);
  if (on) filling.value = true;
  // New data comes once the focus is where it goes, as Tab takes it to To.
  else filled = env.setTimeout(() => (filling.value = false));
}
for (const id of ["from", "to"]) {
  // A browser says that a field changed at each digit typed, a month half
  // typed being another month: what keys change is applied as the field is
  // left, or on Enter, and what the calendar sets at once.
  let key = false,
    typed = false;
  const apply = () => {
    typed = false;
    applyRange();
    fill(false);
  };
  env.listen($(id), "pointerdown", () => fill(true));
  env.listen($(id), "change", () => {
    if (!key) return apply();
    typed = true;
    readRange();
  });
  env.listen($(id), "keydown", (e) => {
    if (e.key === "Enter") {
      apply();
      (e.target as HTMLElement).blur();
    } else {
      key = true;
      fill(true);
    }
  });
  env.listen($(id), "keyup", () => (key = false));
  env.listen($(id), "blur", () => {
    key = false;
    if (typed) apply();
    else fill(false);
    syncRange();
  });
}

// ---- Selection history ------------------------------------------------------
// Each selection is an entry of the browser's history, the page's address
// unchanged: its back and forward, and ‹ › beside the title, go through them,
// bringing what they go to into view when it is out of it. An entry names the
// build it was made in: after a reload, one of another build is left alone,
// its numbers pointing at other things. An export's preview, in a frame of
// the page, keeps none, its entries would mix with the page's.
export const HIST = env.standalone && env.window.parent === window,
  BUILD = `${D.built || ""}|${D.id || ""}`;
// What each entry selected, by number, and the last one: the tab keeps them
// through a reload, for the buttons' tooltips and for forward.
let { trail, histTop } = (() => {
  try {
    const v = JSON.parse(env.session.getItem("usage-timeline.trail") || "{}");
    if (v.b === BUILD && Array.isArray(v.trail)) return { trail: v.trail, histTop: +v.top || 0 };
  } catch {}
  return { trail: [], histTop: 0 };
})();
// The number of the page's entry the tab was last on, -1 before any: a new
// address, #ref=REF, adds an entry of the browser's own after it, which the
// page then numbers as the next.
let at = -1;
export let restoring = false;
export function setRestoring(on) {
  restoring = on;
}
const keepTrail = () => {
  try {
    env.session.setItem("usage-timeline.trail", JSON.stringify({ b: BUILD, top: histTop, trail }));
  } catch {}
};
const selNow = () => ({
  sel: state.sel,
  pick: state.pick,
  msg: state.msgSel && { kind: state.msgSel.kind, k: state.msgSel.k, off: state.msgSel.off, ans: !!state.msgSel.ans },
});
const selKey = (s) =>
  JSON.stringify([s.sel ?? -1, s.pick ?? null, s.msg ? [s.msg.kind, s.msg.k, s.msg.off, !!s.msg.ans] : null]);
export const ours = (s) => !!s && s.tl === 1 && s.b === BUILD;
const selName = () =>
  state.msgSel
    ? `a message of “${panelName()}”`
    : state.pick || state.sel >= 0
      ? `“${panelName()}”`
      : "nothing selected";
export function syncHistory() {
  if (!HIST || restoring) return;
  const cur = history.state,
    now = selNow();
  if (ours(cur) && selKey(cur) === selKey(now)) {
    if (trail[cur.n] == null) {
      trail[cur.n] = selName();
      keepTrail();
    }
    return updateHistory();
  }
  const n = ours(cur) ? cur.n + 1 : at + 1,
    entry = { tl: 1, b: BUILD, n, ...now };
  try {
    if (ours(cur)) history.pushState(entry, "");
    else history.replaceState(entry, "");
  } catch {
    return;
  }
  at = histTop = n;
  trail.length = n;
  trail[n] = selName();
  keepTrail();
  updateHistory();
}
const BACK_KEYS = MAC ? ["⌘[", "⌘]"] : ["Alt+←", "Alt+→"];
function updateHistory() {
  // An entry of the browser's own, a new address's, comes after the one the
  // tab was on, and ends the history there.
  const own = HIST && ours(history.state),
    n = own ? history.state.n : at + 1,
    back = $("back"),
    fwd = $("fwd");
  back.disabled = n <= 0;
  fwd.disabled = !own || n >= histTop;
  back.title =
    n > 0
      ? `Back to ${trail[n - 1] ?? "what was selected before"} (${BACK_KEYS[0]})`
      : "Back: nothing was selected before";
  fwd.title = !fwd.disabled
    ? `Forward to ${trail[n + 1] ?? "what was selected next"} (${BACK_KEYS[1]})`
    : "Forward: nothing to go forward to";
}
export function restoreSel(s) {
  restoring = true;
  try {
    state.msgSel = s.msg;
    state.msgScroll = !!s.msg;
    if (s.pick) pick(s.pick.k, s.pick.i, "out", s.pick.rt);
    else if (s.sel >= 0 && P[s.sel]) select(s.sel, !(P[s.sel].t >= view.a && P[s.sel].t <= view.b));
    else {
      state.sel = -1;
      state.pick = null;
      state.msgSel = null;
      drawAll();
      renderPanel();
    }
  } finally {
    restoring = false;
  }
  at = s.n;
  histTop = Math.max(histTop, s.n);
  trail[s.n] ??= selName();
  keepTrail();
  updateHistory();
}
env.listenGlobal("popstate", (e) => {
  if (HIST && ours(e.state)) restoreSel(e.state);
  else updateHistory();
});
$("back").onclick = () => history.back();
$("fwd").onclick = () => history.forward();

let wheelAt = -Infinity;
env.listen(
  panel,
  "wheel",
  (e) => {
    if (!HIST || !e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || !e.deltaY) return;
    if ((e.target as Element).closest("input, textarea, select, [contenteditable]")) return;
    e.preventDefault();
    const now = performance.now();
    if (now - wheelAt < 250) {
      wheelAt = now;
      return;
    }
    wheelAt = now;
    const button = $(e.deltaY < 0 ? "back" : "fwd");
    if (!button.disabled) button.click();
  },
  { passive: false },
);

// ---- Folds -------------------------------------------------------------------
// The panel folds away, its button left on the timeline's right edge, naming
// what is open in it; the header folds into its title. The page keeps both.
const foldsKept = kept("usage-timeline.folds") ?? {};
export const folds = { panel: foldsKept.panel === true, top: foldsKept.top === true };
export function foldTip() {
  const b = $("foldPanel"),
    name = panelName();
  b.title = folds.panel
    ? `Unfold the panel${name ? `, open on “${name}”` : ""}`
    : "Fold the panel, giving its room to the timeline";
}
// The panel's fold sits in its corner while it is open, at the end of the
// timeline's axis while it is folded, clear of a scrollbar that takes room.
export function placeFold() {
  const b = $("foldPanel"),
    home = folds.panel ? env.query(".tl-box") : $("panelBox");
  if (b.parentNode !== home) home.appendChild(b);
  const box = folds.panel ? wrap : panel;
  b.style.right = box.offsetWidth - box.clientWidth - box.clientLeft + (folds.panel ? 4 : 8) + "px";
  b.style.top = folds.panel ? "3px" : "8px";
}
// The panel's scrollbar comes and goes with what it shows, which In view
// renders on its own once the view settles: the fold follows the scrollbar.
new env.ResizeObserver(() => placeFold()).observe(panel);
export function applyFolds() {
  env.query("main").classList.toggle("panel-folded", folds.panel);
  const b = $("foldPanel");
  placeFold();
  b.textContent = folds.panel ? "«" : "»";
  b.setAttribute("aria-expanded", String(!folds.panel));
  b.setAttribute("aria-label", folds.panel ? "Unfold the panel" : "Fold the panel");
  foldTip();
  env.rootClass("top-folded", folds.top);
  const t = $("foldTop"),
    tip = folds.top
      ? "Unfold the header: the controls, the counts, the legend and the range strip"
      : "Fold the header: the controls, the counts, the legend and the range strip";
  t.setAttribute("aria-expanded", String(!folds.top));
  t.title = tip;
  t.setAttribute("aria-label", folds.top ? "Unfold the header" : "Fold the header");
}
export function setFold(k, v) {
  folds[k] = v;
  applyFolds();
  keep("usage-timeline.folds", folds);
}
