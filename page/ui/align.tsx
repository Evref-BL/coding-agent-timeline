// The bar over Align's view, while it is open: what it aligns, each with how
// many are in view, and in what order. Its counts follow what is in view as
// the header's do, the view as it settles and what the filters show, and so
// do Align's rows, which it lays out again as it renders. And what the
// tooltip says over the view.

import { type ComponentChildren } from "preact";
import { render } from "./render.ts";
import { useLayoutEffect } from "preact/hooks";
import { D, P, PROMPT_KINDS, cD, cDe, cF, cS, cT } from "../data.ts";
import { fmt, fmtDur } from "../format.ts";
import { $ } from "../dom.ts";
import { settled } from "../state.ts";
import { align, alignBy, alignOpen, alignUnits, along, relayAlign, sortAlign } from "../align.ts";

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

/** What the tooltip says of what the pointer is on over Align's view: a mark,
 * and when it came after its row's start, or the row, with how far into it
 * the pointer is. */
export function alignTip(h): ComponentChildren {
  const R = h.R,
    from = (t: number) => <div class="k">{`+${fmtDur(t - R.a)} from its start · ${fmt(t)}`}</div>;
  switch (h.kind) {
    case "prompt":
      return (
        <>
          <b>{PROMPT_KINDS[P[h.k].k]}</b>
          <div>{P[h.k].x.slice(0, 160)}</div>
          {from(P[h.k].t)}
        </>
      );
    case "call": {
      const i = h.i;
      return (
        <>
          <b>{D.tools[cT[i]]}</b> <span class="k">{`· ${fmtDur(cD[i])}`}</span>
          {D.details[cDe[i]] ? <div class="mono">{D.details[cDe[i]].slice(0, 100)}</div> : null}
          <div class="k">{`+${fmtDur(cS[i] - R.a)} from its start${cF[i] & 2 ? " · failed" : ""}`}</div>
        </>
      );
    }
    case "commit": {
      const cm = D.commits[h.i];
      return (
        <>
          <b class="mono">{String(cm[2]).slice(0, 8)}</b>
          {` ${cm[3]}`}
          {from(cm[0])}
        </>
      );
    }
    case "pr": {
      const p = D.prs[h.i];
      return (
        <>
          <b>{p.x}</b>
          <div class="k">{p.m != null ? `merged after ${fmtDur(p.m - p.a)}` : p.c != null ? "closed" : "open"}</div>
          {from(p.a)}
        </>
      );
    }
    case "release":
      return (
        <>
          <b>{D.releases[h.i].g}</b>
          {from(D.releases[h.i].t)}
        </>
      );
    case "run":
      return (
        <>
          <b>{`Ran ${fmtDur(h.r[1] - h.r[0])}`}</b>
          {h.r[2] ? <div class="k">Still open</div> : null}
          {from(h.r[0])}
        </>
      );
  }
  const [name, ...lines] = align.U.tip(R),
    at = along(h);
  return (
    <>
      <b>{name}</b>
      {lines.map((line, i) => (
        <div class="k" key={i}>
          {line}
        </div>
      ))}
      {at ? <div class="k">{`+${at} from its start`}</div> : null}
    </>
  );
}
