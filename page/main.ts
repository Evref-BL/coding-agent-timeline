import { env } from "./environment.ts";
// The page: its modules, each run once as it opens, depth first in the order
// their imports reach them, not the order listed here; then its first draw. A module's `let` is set only in that module, by a setter of its
// own when another module needs to.

import { D, T0 } from "./data.ts";
import "./format.ts";
import "./state.ts";
import "./search.ts";
import { $ } from "./dom.ts";
import { goToRef } from "./controls.ts";
import { buildPrSteps, relayout } from "./layout.ts";
import { firstOpen, markRef } from "./markers.ts";
import { init } from "./state.ts";
import { setView } from "./pointer.ts";
import { readAddress } from "./address.ts";
import { chooseTheme, chosenTheme, nextTheme, onSystemTheme, shownTheme } from "./theme.ts";
import { readColors } from "./state.ts";
import { drawAll } from "./draw.ts";
import "./align.ts";
import { keepRange } from "./zoom.ts";
import { buildRunning } from "./lanes.ts";
import "./draw.ts";
import { buildOverview } from "./overview.ts";
import "./pointer.ts";
import "./hit.ts";
import "./hover.ts";
import { renderPanel } from "./panel.ts";
import "./picks.ts";
import "./stats.ts";
import "./export.ts";
import { HIST, applyFolds, folds, ours, restoreSel, setFold, setRestoring } from "./history.ts";
import "./ui/popover.tsx";
import { mountKeys } from "./ui/keys.tsx";
import { mountChange } from "./ui/change.tsx";
import { mountPrs } from "./ui/prs.tsx";
import { mountCompare } from "./ui/compare.tsx";
import { mountLocations } from "./ui/locations.tsx";
import { mountOrder } from "./ui/order.tsx";
import { mountHidden } from "./ui/hidden.tsx";
import { mountExport } from "./ui/export.tsx";
import { mountFilm, openFilm } from "./ui/film.tsx";
import { mountSearch } from "./ui/search.tsx";
import { mountPanel } from "./ui/panel.tsx";
import { mountTotals } from "./ui/totals.tsx";
import { mountProject } from "./ui/project.tsx";
import { mountFilter } from "./ui/filter.tsx";
import { mountStats } from "./ui/stats.tsx";
import { mountAlign } from "./ui/align.tsx";
import { mountReplay } from "./ui/replay.tsx";
import { mountLegend } from "./ui/legend.tsx";
import { mountColors } from "./ui/colors.tsx";
import { mountMarkerUndo } from "./ui/marker-undo.tsx";
import { mountTip } from "./ui/tip.tsx";

// The header's theme button: what it shows and names follows the theme.
const NAMES = { system: "the system's", light: "light", dark: "dark" };
/** Names the theme in use, and the next, on the header's button. */
export function labelTheme() {
  const button = $("themeBtn"),
    chosen = chosenTheme(),
    next = nextTheme();
  button.dataset.theme = chosen;
  const now = chosen === "system" ? `the system's, ${shownTheme()}` : chosen;
  button.title = `Theme: ${now}. Click for ${NAMES[next]}`;
  button.setAttribute("aria-label", `Theme: ${now}`);
}
const repaintTheme = () => {
  readColors();
  drawAll();
  labelTheme();
};
onSystemTheme(repaintTheme);
$("themeBtn").onclick = () => {
  chooseTheme(nextTheme());
  repaintTheme();
};
labelTheme();

// The surfaces first: a draw that throws leaves them working. The page an
// export clones was taken before any of this ran.
mountTotals();
mountProject();
mountFilter();
mountKeys();
mountChange();
mountPrs();
mountCompare();
mountLocations();
mountOrder();
mountHidden();
mountExport();
mountFilm();
mountSearch();
mountStats();
mountLegend();
mountAlign();
mountReplay();
mountColors();
mountTip();
mountMarkerUndo();
mountPanel();

$("foldPanel").onclick = () => setFold("panel", !folds.panel);
$("foldTop").onclick = () => setFold("top", !folds.top);
applyFolds();

buildRunning();
buildPrSteps();
buildOverview();
relayout();
// A reload goes back to the entry it was on, after the default view is set.
const reloaded = HIST && ours(history.state);
setRestoring(reloaded);
renderPanel();
setRestoring(false);
env.query(`#presets button[data-span="${D.span ? "all" : "604800"}"]`).setAttribute("aria-pressed", "true");
if (reloaded) restoreSel(history.state);
keepRange();

// What the data marks, marked as the page first opens, and the film it opens on.
if (firstOpen) for (const ref of init.markRefs ?? []) markRef(ref);
if (init.film) openFilm(D);

// The page's address marks what its references name, opens one and shows a
// range: as the page opens, unless a reload went back to an entry, and as
// the address changes. A reference to open that names nothing on this page
// is searched for.
function openAddressRef() {
  const asked = readAddress(location.hash);
  if (!asked) return;
  for (const ref of asked.marks) markRef(ref);
  if (asked.ref) goToRef(asked.ref);
  if (asked.view) setView(asked.view[0] - T0, asked.view[1] - T0);
  keepRange();
}
if (env.standalone && !reloaded) openAddressRef();
// Back and Forward between the page's own entries change the address too:
// those restore what they were on, and only a new address opens its
// reference.
env.listenGlobal("hashchange", () => {
  if (!(HIST && ours(history.state))) openAddressRef();
});
