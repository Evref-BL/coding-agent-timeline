// The lines across the timeline at one time: the cursor's, and the host's.

import { dateOf, dfFullYear, dfSec } from "./format.ts";
import { view } from "./state.ts";
import { $, alignC, ov } from "./dom.ts";
import { GUTTER, H, W, edge } from "./layout.ts";
import { tOf, xOf } from "./draw.ts";
import { cursorX } from "./pointer.ts";
import { ovA, ovB } from "./overview.ts";

/** Puts a line down every lane at `x`, its time on the time axis: to the
 * second over hours or less, with the day over days. Drawn over the canvas,
 * where the layout last measured it: a move reads no layout. Hidden where `x`
 * is not over the lanes. */
function placeLine(line: HTMLElement, label: HTMLElement, x: number | null, t: number) {
  const on = x != null && x >= GUTTER && x < W;
  line.hidden = !on;
  if (!on) return;
  line.style.left = edge.left + x + "px";
  line.style.top = edge.top + "px";
  line.style.height = H + "px";
  line.classList.toggle("flip", x > W - 160);
  label.textContent = (view.b - view.a <= 6 * 3600 ? dfSec : dfFullYear).format(dateOf(t));
}

// The cursor line, where the pointer is.
export function placeCursor() {
  if (!alignC.hidden) return;
  const x = cursorX === GUTTER ? null : cursorX;
  placeLine($("cursor"), $("cursorAt"), x, x == null ? 0 : tOf(x));
}

// ---- The host's time --------------------------------------------------------
// A time the host shows on an embedded timeline, in seconds from T0: a line
// down the lanes while it is in view, and one on the range strip.
let time: number | null = null;
export function showTime(t: number | null) {
  time = t;
  placeTime();
  placeStripTime();
}
// Seconds since 1970 lose a fraction of a microsecond, which would put the
// time at an end of the range just out of it.
const steady = (x: number) => Math.round(x * 1000) / 1000;
/** Puts the host's line where its time now is on the lanes. Align's view,
 * which has no such time, covers it. */
export function placeTime() {
  placeLine($("time"), $("timeAt"), time == null ? null : steady(xOf(time)), time ?? 0);
}
export function placeStripTime() {
  const line = $("stripTime"),
    w = ov.clientWidth,
    x = time == null ? -1 : steady(((time - ovA) / (ovB - ovA)) * w);
  line.hidden = x < 0 || x > w;
  line.style.left = ov.offsetLeft + ov.clientLeft + x + "px";
}
