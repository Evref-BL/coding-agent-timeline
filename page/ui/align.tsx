// The bar over Align's view, while it is open: what it aligns, each with how
// many are in view, and in what order.

import { render } from "preact";
import { $ } from "../dom.ts";
import { alignBar, alignBy, sortAlign } from "../align.ts";

/** Nothing while Align is closed: its place goes, empty. */
function AlignBar() {
  const at = alignBar.value;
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
        {at.units.map(([k, name, n]) => (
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
