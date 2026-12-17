import { env } from "./environment.ts";
// The range strip: the whole period in one band, and the view's place in it.

import { N, cS, cSe, dataStart, nowRel } from "./data.ts";
import { dateOf, dfDay } from "./format.ts";
import { colors, view } from "./state.ts";
import { octx, ov } from "./dom.ts";
import { shownSession } from "./lanes.ts";
import { localMidnight } from "./draw.ts";
import { placeStripTime } from "./cursor.ts";

// ---- Overview -------------------------------------------------------------
// It spans the data to now, ten years at most, as it counts calls by the hour
// and marks the days one by one: a commit may carry an odd date.
const OV_SPAN = 10 * 365 * 86400;
export let ovBins = null,
  ovA = 0,
  ovB = 1;
let preview: { a: number; b: number } | null = null;
export function previewOverview(a: number, b: number) {
  preview = { a, b };
  drawOverview();
}
export function clearOverviewPreview() {
  preview = null;
  drawOverview();
}
export function buildOverview() {
  ovA = dataStart - 3600;
  ovB = Math.min(nowRel + 3600, ovA + OV_SPAN);
  const n = Math.ceil((ovB - ovA) / 3600);
  ovBins = new Float32Array(n);
  for (let i = 0; i < N; i++) if (shownSession(cSe[i])) ovBins[((cS[i] - ovA) / 3600) | 0]++;
  drawOverview();
}
export function drawOverview() {
  if (!ovBins) return;
  const w = ov.clientWidth,
    h = ov.clientHeight,
    r = env.window.devicePixelRatio || 1;
  ov.width = Math.round(w * r);
  ov.height = Math.round(h * r);
  octx.setTransform(r, 0, 0, r, 0, 0);
  octx.clearRect(0, 0, w, h);
  const x = (t) => ((t - ovA) / (ovB - ovA)) * w;
  // Day marks.
  octx.fillStyle = colors["surface-2"];
  for (let d = localMidnight(ovA); d < ovB; d += 86400) {
    const m = localMidnight(d + 7200),
      day = dateOf(m + 7200).getDay();
    if (day === 0 || day === 6) octx.fillRect(x(m), 0, x(m + 86400) - x(m), h);
    d = m;
  }
  // Calls per pixel column.
  const cols = new Float32Array(Math.ceil(w));
  ovBins.forEach((v, i) => {
    const c = Math.floor(x(ovA + i * 3600));
    if (c >= 0 && c < cols.length) cols[c] += v;
  });
  const max = Math.max(1, ...cols);
  octx.fillStyle = colors["ink-3"];
  cols.forEach((v, c) => {
    if (v) {
      const bh = Math.max(1, Math.sqrt(v / max) * (h - 8));
      octx.fillRect(c, h - 3 - bh, 1, bh);
    }
  });
  // Months.
  octx.fillStyle = colors["ink-2"];
  octx.font = "10px system-ui, sans-serif";
  octx.textBaseline = "top";
  for (let d = localMidnight(ovA); d < ovB; d += 86400) {
    const dd = dateOf(d + 7200);
    if (dd.getDate() === 1 || d === localMidnight(ovA)) octx.fillText(dfDay.format(dd), x(d) + 3, 3);
  }
  // Window.
  const range = preview ?? view,
    a = Math.max(0, x(range.a)),
    b = Math.min(w, Math.max(a + 2, x(range.b)));
  octx.fillStyle = colors.band;
  octx.fillRect(a, 0, b - a, h);
  octx.strokeStyle = colors.accent;
  octx.lineWidth = 1.5;
  octx.strokeRect(a + 0.75, 0.75, b - a - 1.5, h - 1.5);
  placeStripTime();
}
// A host sizes the strip apart from the lanes.
new env.ResizeObserver(() => drawOverview()).observe(ov);
