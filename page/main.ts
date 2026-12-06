// The page: its modules, each run once as it opens, depth first in the order
// their imports reach them, not the order listed here; then its first draw. A module's `let` is set only in that module, by a setter of its
// own when another module needs to.

import { D } from "./data.ts";
import "./format.ts";
import "./state.ts";
import "./search.ts";
import { $ } from "./dom.ts";
import "./controls.ts";
import { buildPrSteps, relayout } from "./layout.ts";
import "./markers.ts";
import "./playback.ts";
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
import { mountLocations } from "./ui/locations.tsx";
import { mountOrder } from "./ui/order.tsx";
import { mountHidden } from "./ui/hidden.tsx";
import { mountExport } from "./ui/export.tsx";
import { mountSearch } from "./ui/search.tsx";
import { mountPanel } from "./ui/panel.tsx";
import { mountTotals } from "./ui/totals.tsx";
import { mountProject } from "./ui/project.tsx";
import { mountStats } from "./ui/stats.tsx";
import { mountAlign } from "./ui/align.tsx";
import { mountLegend } from "./ui/legend.tsx";
import { mountColors } from "./ui/colors.tsx";
import { mountTip } from "./ui/tip.tsx";

// The surfaces first: a draw that throws leaves them working. The page an
// export clones was taken before any of this ran.
mountTotals();
mountProject();
mountKeys();
mountLocations();
mountOrder();
mountHidden();
mountExport();
mountSearch();
mountStats();
mountLegend();
mountAlign();
mountColors();
mountTip();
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
document
  .querySelector(`#presets button[data-span="${D.span ? "all" : "604800"}"]`)
  .setAttribute("aria-pressed", "true");
if (reloaded) restoreSel(history.state);
keepRange();
