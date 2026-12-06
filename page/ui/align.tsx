// The bar over Align's view, while it is open: what it aligns, each with how
// many are in view, and in what order. Its counts follow what is in view as
// the header's do, the view as it settles and what the filters show, and so
// do Align's rows, which it lays out again as it renders.

import { render } from "preact";
import { useLayoutEffect } from "preact/hooks";
import { $ } from "../dom.ts";
import { settled } from "../state.ts";
import { alignBy, alignOpen, alignUnits, relayAlign, sortAlign } from "../align.ts";

/** Nothing while Align is closed: its place goes, empty. */
function AlignBar() {
  const at = alignOpen.value,
    units = at && alignUnits(settled.value);
  useLayoutEffect(() => relayAlign());
  if (!at) return null;
  return (
    <>
      <select
        id="alignBy"
        aria-label="What to align"
        title="What to align at its start"
        value={at.by}
        onChange={(e) => alignBy(e.currentTarget.value)}
      >
        {units.map(([k, name, n]) => (
          <option key={k} value={k}>
            {`${name} · ${n.toLocaleString()}`}
          </option>
        ))}
      </select>
      <select
        id="alignSort"
        aria-label="Order"
        title="In what order"
        value={at.sort}
        onChange={(e) => sortAlign(e.currentTarget.value)}
      >
        <option value="start">By start</option>
        <option value="length">Longest first</option>
      </select>
    </>
  );
}

/** Puts the bar in its place over Align's view, shown while Align is open. */
export function mountAlign() {
  render(<AlignBar />, $("alignBar"));
}
