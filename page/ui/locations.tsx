// Locations, a popover of the toolbar: the markers and the views saved, to
// name, go to, update and delete. M drops a marker where the pointer is, and
// 1 to 9 bring a view back.

import { render } from "preact";
import { T0 } from "../data.ts";
import { dateOf, dfDay, dfFull } from "../format.ts";
import { $ } from "../dom.ts";
import {
  centreOnMarker,
  deleteMarker,
  deleteView,
  keyOf,
  markers,
  recallSavedView,
  renameMarker,
  renameView,
  saveView,
  updateView,
  views,
  type SavedView,
} from "../markers.ts";
import { Popover, removeRow } from "./popover.tsx";

/** What a view brings back, in a line: its range, project, lanes hidden and
 * soloed. */
function summary(v: SavedView) {
  const soloed = Object.values<string[]>(v.solo || {}).reduce((n, ks) => n + ks.length, 0),
    hid = (v.hidden || []).length;
  return [
    `${dfDay.format(dateOf(v.a - T0))} – ${dfDay.format(dateOf(v.b - T0))}`,
    v.project,
    hid && `${hid} hidden`,
    soloed && `${soloed} soloed`,
  ]
    .filter(Boolean)
    .join(" · ");
}

/** A row's ×, named after its row: the focus goes on to the next row's. */
const Delete = ({ label, onDelete }: { label: string; onDelete: () => void }) => (
  <button
    class="btn"
    data-del=""
    aria-label={label}
    title={label}
    onClick={(e) => removeRow(e.currentTarget, onDelete)}
  >
    ×
  </button>
);

function Markers() {
  const list = markers.value;
  if (!list.length) return <p class="note">None yet: M drops one where the pointer is on the timeline.</p>;
  return (
    <ul class="list">
      {list.map((m, i) => {
        const key = keyOf(m);
        return (
          <li key={key} data-mk={i}>
            <span class="num">{i + 1}</span>
            <input
              class="name"
              value={m.n}
              aria-label={`Marker ${i + 1}'s name`}
              onChange={(e) => renameMarker(key, e.currentTarget.value)}
            />
            <span class="at">{dfFull.format(dateOf(m.t - T0))}</span>
            <button class="btn" data-go="" title="Centre the view on it" onClick={() => centreOnMarker(key)}>
              Go
            </button>
            <Delete label={`Delete marker ${i + 1}`} onDelete={() => deleteMarker(key)} />
          </li>
        );
      })}
    </ul>
  );
}

function Views() {
  const list = views.value;
  if (!list.length)
    return (
      <p class="note">
        None yet: a view keeps the range, the lanes hidden and soloed, the groups open, the legend, the project and the
        folds.
      </p>
    );
  return (
    <ul class="list">
      {list.map((v, i) => {
        const key = keyOf(v);
        return (
          <li key={key} data-vw={i}>
            <span class="num view">{i < 9 ? i + 1 : ""}</span>
            <input
              class="name"
              value={v.n}
              aria-label={`View ${i + 1}'s name`}
              onChange={(e) => renameView(key, e.currentTarget.value)}
            />
            <button
              class="btn"
              data-go=""
              title={`Bring it back${i < 9 ? ` (${i + 1})` : ""}: ${summary(v)}`}
              onClick={() => recallSavedView(key)}
            >
              Recall
            </button>
            <button
              class="btn"
              data-set=""
              title="Keep the view as it is now under this name"
              onClick={() => updateView(key)}
            >
              Update
            </button>
            <Delete label={`Delete view ${v.n}`} onDelete={() => deleteView(key)} />
          </li>
        );
      })}
    </ul>
  );
}

function Locations() {
  const n = markers.value.length + views.value.length;
  return (
    <Popover
      name="loc"
      class="loc"
      label={n ? `Locations · ${n}` : "Locations"}
      title="Markers and saved views: M drops a marker where the pointer is, 1 to 9 bring a view back"
    >
      <h4>Markers</h4>
      <Markers />
      <h4>Views</h4>
      <Views />
      <div class="row">
        <button class="btn" id="vsave" onClick={saveView}>
          Save this view
        </button>
      </div>
    </Popover>
  );
}

/** Puts Locations, closed, in its place in the toolbar. */
export function mountLocations() {
  render(<Locations />, $("loc"));
}
