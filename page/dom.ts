import { env } from "./environment.ts";
// The page's own elements, found once.

export const $ = (id: string): any => env.byId(id);
// Mac keys or the others', in tooltips and the keys sheet.
export const MAC = /Mac|iP/.test(navigator.platform);
export const wrap = $("wrap"),
  tl = $("tl"),
  spacer = $("spacer"),
  ctx = tl.getContext("2d");
export const alignC = $("align"),
  actx = alignC.getContext("2d");
export const ov = $("ov"),
  octx = ov.getContext("2d");
export const tip = $("tip");
export const panel = $("panel");
/** Moves `el`, a note floating under a control, back into the page where
 * it would cross its right edge, never past its left one: the window's, or
 * an embedded viewer's own. */
export function keepInView(el: HTMLElement) {
  el.style.translate = "";
  const r = el.getBoundingClientRect();
  if (!r.width) return;
  const right = env.point(r.right, r.top, el),
    left = env.point(r.left, r.top, el),
    over = right.x - (right.right - 8);
  if (over > 0) el.style.translate = `${-Math.min(over, Math.max(0, left.x - (left.left + 8)))}px 0`;
}
