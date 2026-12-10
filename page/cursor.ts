// The cursor line.

import { dateOf, dfFull, dfSec } from "./format.ts";
import { view } from "./state.ts";
import { $, alignC, wrap } from "./dom.ts";
import { GUTTER, W } from "./layout.ts";
import { tOf } from "./draw.ts";
import { cursorX } from "./pointer.ts";

// A line down every lane where the pointer is, its time on the time axis: to the
// second over hours or less, with the day over days. Drawn over the canvas.
export function placeCursor() {
  if (!alignC.hidden) return;
  const c = $("cursor"),
    on = cursorX != null && cursorX > GUTTER && cursorX < W;
  c.hidden = !on;
  if (!on) return;
  const span = view.b - view.a,
    d = dateOf(tOf(cursorX));
  c.style.left = wrap.clientLeft + cursorX + "px";
  c.style.top = wrap.clientTop + "px";
  c.style.height = wrap.clientHeight + "px";
  c.classList.toggle("flip", cursorX > W - 130);
  $("cursorAt").textContent = (span <= 6 * 3600 ? dfSec : dfFull).format(d);
}
