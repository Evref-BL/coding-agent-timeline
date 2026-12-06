// The cursor line, and the playhead's sweep over the view.

import { dataStart, nowRel } from "./data.ts";
import { dateOf, dfFull, dfSec } from "./format.ts";
import { changedView, view } from "./state.ts";
import { $, wrap } from "./dom.ts";
import { GUTTER, W, relayout } from "./layout.ts";
import { draw, tOf, xOf } from "./draw.ts";
import { cursorX } from "./pointer.ts";

// ---- Cursor ------------------------------------------------------------------
// A line down every lane where the pointer is, its time on the axis: to the
// second over hours or less, with the day over days. Drawn over the canvas.
export function placeCursor() {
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
// ---- Playback -----------------------------------------------------------------
// Space plays: the playhead sweeps the view in PLAY_SWEEP seconds, whatever
// its span, and the view follows it past three quarters, up to the data's
// end. A click on the axis puts it where to play from.
const PLAY_SWEEP = 20;
export let play = null,
  playT = null;
export function setPlayT(t) {
  playT = t;
}
export function placePlayhead() {
  const ph = $("playhead"),
    on = playT != null && playT >= view.a && playT <= view.b;
  ph.hidden = !on;
  if (!on) return;
  const x = xOf(playT);
  ph.style.left = wrap.clientLeft + x + "px";
  ph.style.top = wrap.clientTop + "px";
  ph.style.height = wrap.clientHeight + "px";
  ph.classList.toggle("flip", x > W - 130);
  $("playAt").textContent = (view.b - view.a <= 6 * 3600 ? dfSec : dfFull).format(dateOf(playT));
}
export function togglePlay() {
  if (play) return stopPlay();
  if (playT == null || playT < view.a || playT >= view.b || playT >= nowRel) playT = Math.max(view.a, dataStart);
  if (playT >= nowRel) return;
  let last = performance.now(),
    laid = last;
  play = { raf: 0 };
  $("play").textContent = "❚❚";
  $("play").setAttribute("aria-pressed", "true");
  const step = (now) => {
    const span = view.b - view.a,
      dt = Math.min(0.1, (now - last) / 1000);
    last = now;
    playT = Math.min(nowRel, playT + (span / PLAY_SWEEP) * dt);
    const follow = view.a + span * 0.75;
    if (playT > follow) {
      view.a += playT - follow;
      view.b += playT - follow;
      changedView();
      document.querySelectorAll("#presets button").forEach((b) => b.setAttribute("aria-pressed", "false"));
      if (now - laid > 250) {
        laid = now;
        relayout();
      } else draw();
    }
    placePlayhead();
    if (playT >= nowRel) return stopPlay();
    play.raf = requestAnimationFrame(step);
  };
  play.raf = requestAnimationFrame(step);
}
function stopPlay() {
  if (!play) return;
  cancelAnimationFrame(play.raf);
  play = null;
  $("play").textContent = "▶";
  $("play").setAttribute("aria-pressed", "false");
  relayout();
}
$("play").onclick = togglePlay;
