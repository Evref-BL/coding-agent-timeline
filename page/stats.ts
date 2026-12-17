import { env } from "./environment.ts";
// When the counts over the timeline follow the view, and what hides lanes and
// shows them again.

import { settleView, state, toggled } from "./state.ts";
import { refilter } from "./controls.ts";
import { HIDDEN_KEY } from "./lanes.ts";
import { hideTip } from "./ui/tip.tsx";
import { panning } from "./pointer.ts";

// ---- Stats ----------------------------------------------------------------
// The counts, in ui/stats.tsx, and the panel's In view follow the view once
// it settles, a moment after the last draw: a drag or a zoom renders them as
// it rests, not at each move.
let statTimer;
export function updateStats() {
  env.clearTimeout(statTimer);
  statTimer = env.setTimeout(() => {
    settleView();
    // A drag held still is no range yet: its release draws again.
    if (!panning()) env.viewSettled();
  }, 60);
}

// ---- Hidden lanes ---------------------------------------------------------
export const setHidden = (key, hide) => setHiddenMany([key], hide);
export function setHiddenMany(keys, hide) {
  state.hiddenLanes = toggled(state.hiddenLanes, keys, hide);
  try {
    env.storage.setItem(HIDDEN_KEY, JSON.stringify([...state.hiddenLanes]));
  } catch {}
  state.gut = state.head = -1;
  state.hover = null;
  hideTip();
  refilter();
}
