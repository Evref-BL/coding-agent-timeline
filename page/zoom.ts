import { env } from "./environment.ts";
// Zoom history: each range the view settles on, to step back and forth.

import { dateOf, dfFull } from "./format.ts";
import { view } from "./state.ts";
import { $ } from "./dom.ts";
import { setView } from "./pointer.ts";

// ---- Zoom history ------------------------------------------------------------
// Each range the view settles on, half a second after the last zoom or move:
// a drag or a scroll is one entry. ↶ ↷, or Z and ⇧Z, go through them.
const zoomHist = [];
let zoomAt_ = -1,
  zoomTimer = 0;
export function noteRange() {
  env.clearTimeout(zoomTimer);
  zoomTimer = env.setTimeout(keepRange, 500);
}
export function keepRange() {
  zoomTimer = 0;
  const cur = zoomHist[zoomAt_];
  if (!cur || Math.abs(cur[0] - view.a) > 0.5 || Math.abs(cur[1] - view.b) > 0.5) {
    zoomHist.length = zoomAt_ + 1;
    zoomHist.push([view.a, view.b]);
    if (zoomHist.length > 100) zoomHist.shift();
    zoomAt_ = zoomHist.length - 1;
  }
  updateZoom();
}
export function stepZoom(d) {
  if (zoomTimer) {
    env.clearTimeout(zoomTimer);
    keepRange();
  }
  const j = zoomAt_ + d;
  if (j < 0 || j >= zoomHist.length) return;
  zoomAt_ = j;
  setView(zoomHist[j][0], zoomHist[j][1]);
  env.clearTimeout(zoomTimer);
  zoomTimer = 0;
  updateZoom();
}
const rangeName = ([a, b]) => `${dfFull.format(dateOf(a))} – ${dfFull.format(dateOf(b))}`;
function updateZoom() {
  const back = $("zback"),
    fwd = $("zfwd");
  back.disabled = zoomAt_ <= 0;
  fwd.disabled = zoomAt_ >= zoomHist.length - 1;
  back.title = back.disabled ? "Zoom back: no range before" : `Back to ${rangeName(zoomHist[zoomAt_ - 1])} (Z)`;
  fwd.title = fwd.disabled ? "Zoom forward: no range after" : `Forward to ${rangeName(zoomHist[zoomAt_ + 1])} (⇧Z)`;
}
$("zback").onclick = () => stepZoom(-1);
$("zfwd").onclick = () => stepZoom(1);
