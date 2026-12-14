// The cursor line.

import { dateOf, dfFullYear, dfSec } from "./format.ts";
import { view } from "./state.ts";
import { $, alignC } from "./dom.ts";
import { GUTTER, H, W, edge } from "./layout.ts";
import { tOf } from "./draw.ts";
import { cursorX } from "./pointer.ts";

// A line down every lane where the pointer is, its time on the time axis: to the
// second over hours or less, with the day over days. Drawn over the canvas,
// where the layout last measured it: a move reads no layout.
export function placeCursor() {
  if (!alignC.hidden) return;
  const c = $("cursor"),
    on = cursorX != null && cursorX > GUTTER && cursorX < W;
  c.hidden = !on;
  if (!on) return;
  const span = view.b - view.a,
    d = dateOf(tOf(cursorX));
  c.style.left = edge.left + cursorX + "px";
  c.style.top = edge.top + "px";
  c.style.height = H + "px";
  c.classList.toggle("flip", cursorX > W - 160);
  $("cursorAt").textContent = (span <= 6 * 3600 ? dfSec : dfFullYear).format(d);
}
