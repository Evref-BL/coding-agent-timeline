// Order, a popover of the toolbar: the sort each group's lanes follow, and
// the lanes moved by hand, to put back.

import { render } from "./render.ts";
import { $ } from "../dom.ts";
import { SORTS, order, orderChanged, ordered, pickSort, putBack, resetOrder, sortOf } from "../lanes.ts";
import { Popover, removeSelf } from "./popover.tsx";

/** Under a group's row while lanes in it are moved by hand: what puts them
 * back. */
const Moved = ({ kind, label }: { kind: string; label: string }) => (
  <div class="moved">
    <span>{label}</span>
    <button class="btn" data-clear={kind} onClick={(e) => removeSelf(e.currentTarget, () => putBack(kind))}>
      Put back
    </button>
  </div>
);

function Sorts() {
  const o = order.value,
    groups = ordered(Object.keys(SORTS), (k) => "g:" + k, o.groups)
      .map((k) => SORTS[k].name)
      .join(", ");
  return (
    <>
      <p class="note">
        Each group's lanes follow the order picked here. A lane dragged by its name keeps its place on top of it.
      </p>
      <ul class="list">
        <li>
          <div>
            <span>Groups</span>
            <span class="moved">{groups}</span>
          </div>
          {o.groups?.length > 0 && <Moved kind="groups" label="Moved by hand" />}
        </li>
        {Object.entries(SORTS).map(([kind, { name, by }]) => (
          <li key={kind}>
            <div>
              <span>{name}</span>
              <select
                data-sort={kind}
                aria-label={`Order of the ${name.toLowerCase()}`}
                value={sortOf(o, kind)}
                onChange={(e) => pickSort(kind, e.currentTarget.value)}
              >
                {Object.entries<[string]>(by).map(([k, [label]], j) => (
                  <option key={k} value={k}>
                    {j ? label : `${label} (default)`}
                  </option>
                ))}
              </select>
            </div>
            {o[kind]?.length > 0 && <Moved kind={kind} label="Lanes moved by hand keep their place" />}
          </li>
        ))}
      </ul>
      <div class="row">
        <button class="btn" id="ordReset" onClick={resetOrder}>
          Default order
        </button>
      </div>
    </>
  );
}

const Order = () => (
  <Popover name="ord" label="Order" title="How the lanes are ordered" pressed={orderChanged}>
    <Sorts />
  </Popover>
);

/** Puts Order, closed, in its place in the toolbar. */
export function mountOrder() {
  render(<Order />, $("ord"));
}
