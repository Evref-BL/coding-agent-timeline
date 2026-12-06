// The page's own elements, found once.

export const $ = (id: string): any => document.getElementById(id);
// Mac keys or the others', in tooltips and the keys sheet.
export const MAC = /Mac|iP/.test(navigator.platform);
export const projSel = $("project");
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
