// The bar over Align's view, while it is open: what it aligns, each with how
// many are in view, and in what order. Its counts follow what is in view as
// the header's do, the view as it settles and what the filters show, and so
// do Align's rows, which it lays out again as it renders. And what the
// tooltip says over the view.

import { type ComponentChildren } from "preact";
import { render } from "./render.ts";
import { useLayoutEffect } from "preact/hooks";
import { D, P, cD, cDe, cF, cS, cT, turnName } from "../data.ts";
import { fmt, fmtDur } from "../format.ts";
import { $ } from "../dom.ts";
import { settled } from "../state.ts";
import {
  align,
  alignAlong,
  alignBy,
  alignOpen,
  alignUnits,
  along,
  alongText,
  HAS_REQUESTS,
  relayAlign,
  showRelated,
  sortAlign,
  usageLine,
  usageUnit,
  type Along,
} from "../align.ts";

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
        id="alignAlong"
        aria-label="Along"
        title={
          usageUnit(at.by)
            ? "Lay each row along its time, or along its model requests' tokens or cost, subagents included"
            : HAS_REQUESTS
              ? "Only sessions and turns have model requests to lay along"
              : "This page holds no model requests to lay along"
        }
        disabled={!usageUnit(at.by)}
        value={at.along}
        onChange={(e) => alignAlong(e.currentTarget.value as Along)}
      >
        <option value="time">Along time</option>
        <option value="tokens">Along tokens</option>
        <option value="cost">Along cost</option>
      </select>
      <select
        id="alignSort"
        aria-label="Order"
        title="In what order"
        value={at.sort}
        onChange={(e) => sortAlign(e.currentTarget.value)}
      >
        <option value="start">By start</option>
        <option value="length">
          {at.along === "tokens" ? "Most tokens first" : at.along === "cost" ? "Costliest first" : "Longest first"}
        </option>
      </select>
      <button
        id="alignRelated"
        type="button"
        aria-pressed={at.related}
        title="Show rows linked to each aligned subject"
        onClick={() => showRelated(!at.related)}
      >
        Related lanes
      </button>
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
    usage = align.along !== "time",
    // Along usage, where it is along the row, and its time all the same.
    place = (t: number) => (usage ? `${alongText(R.at(t))} · ` : ""),
    from = (t: number) => <div class="k">{`${place(t)}+${fmtDur(t - R.a)} from its start · ${fmt(t)}`}</div>;
  if (R.related) {
    const at =
        h.kind === "call"
          ? cS[h.i]
          : h.kind === "prompt"
            ? P[h.k].t
            : h.kind === "commit"
              ? D.commits[h.i][0]
              : h.kind === "pr"
                ? D.prs[h.i].a
                : null,
      activity = h.kind === "call" ? D.tools[cT[h.i]] : h.kind === "prompt" ? turnName(P[h.k]) : h.kind;
    return (
      <>
        <b>{R.name}</b>
        <div class="k">{R.reason}</div>
        <div class="k">
          {usage
            ? `Placed by ${R.subject}'s ${align.along === "cost" ? "cost" : "tokens"} at each time; original times are kept.`
            : `Aligned to ${R.subject}'s start; original times are kept.`}
        </div>
        {at != null ? (
          <div class="k">{`Linked ${activity} · ${place(at)}${at < R.a ? "−" : "+"}${fmtDur(Math.abs(at - R.a))} · ${fmt(at)}`}</div>
        ) : null}
        {R.groupFolded ? <div class="k">Shown here from the folded {R.U.name.toLowerCase()} group.</div> : null}
        {R.outside ? <div class="k">Includes linked activity outside the visible time range.</div> : null}
      </>
    );
  }
  switch (h.kind) {
    case "prompt":
      return (
        <>
          <b>{turnName(P[h.k])}</b>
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
          <div class="k">{`${place(cS[i])}+${fmtDur(cS[i] - R.a)} from its start${cF[i] & 2 ? " · failed" : ""}`}</div>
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
      {usage ? <div class="k">{usageLine(R)}</div> : null}
      {at ? <div class="k">{`${at} from its start`}</div> : null}
    </>
  );
}
