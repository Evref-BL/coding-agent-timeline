// The header's line of totals: all the data holds, its agents' work in the
// same terms as the counts of the view, and when and how the page was made.

import { render } from "./render.ts";
import { USAGE_COST } from "../../lib/data-rules.ts";
import { D, EXPORT_KEEP, N, P, REPORT, S, counted, noun, UNTOLD, allUntold, untold, work } from "../data.ts";
import { COST_TIP, WORK_TIP, fmtN, fmtUsd, fmtWork, priceTip } from "../format.ts";
import { $ } from "../dom.ts";

/** The totals, a run of text each side of the two that say more on a
 * tooltip: each run one string, which the browser lays out as one. In the
 * legend's order: the sessions', their calls', the repositories'. */
function Totals() {
  const w = work(-Infinity, Infinity, () => true),
    out = P.reduce((sum, p) => sum + (p.tk ? p.tk[1] : 0), 0),
    cost = P.reduce((sum, p) => sum + (p.c || 0), 0);
  const all = () => true;
  const built = D.built
      ? ` · built ${new Date(D.built).toLocaleString([], { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}`
      : "",
    made = D.span
      ? ` · ${REPORT ? "a session's report" : "an exported view"}${D.left?.length ? ", without " + D.left.map((k) => EXPORT_KEEP[k].split(":")[0].toLowerCase()).join(", ") : ""}`
      : "";
  return (
    <>
      {`${counted(S.length, "session")} · ${counted(P.filter((p) => p.k < 3).length, "prompt")} · `}
      <span title={"The turns, " + WORK_TIP}>{fmtWork(w.turns) + " agent worktime"}</span>
      {` · ${allUntold(all, "usage", "usage.output") ? `output tokens ${UNTOLD}` : `${fmtN(out)} ${noun(out, "output token")}`} · `}
      <span title={"What the turns " + COST_TIP + priceTip(w.models.keys())}>
        {allUntold(all, ...USAGE_COST) ? `cost ${UNTOLD}` : fmtUsd(cost) + " at API prices" + untold()}
      </span>
      {` · ${allUntold(all, "call") ? `tool calls ${UNTOLD}` : counted(N, "tool call")} · ${counted(D.commits.length, "commit")} · ${counted(D.prs.length, "PR")} · ${counted(D.releases.length, "release")}`}
      {built + made}
    </>
  );
}

/** Puts the totals in their place in the header. */
export function mountTotals() {
  render(<Totals />, $("sub"));
}
