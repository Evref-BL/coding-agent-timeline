// The counts over the timeline: what happened in the range in view, in the
// lanes shown. They follow the view once it settles, as the panel's In view
// does, not at each move of a drag.

import { render } from "./render.ts";
import { USAGE_COST } from "../../lib/data-rules.ts";
import { D, KINDS, N, P, PK, S, cF, cK, cS, cSe, noun, prRepo, repoNames, repoOf, work, allUntold } from "../data.ts";
import { COST_TIP, WORK_TIP, fmtN, fmtUsd, fmtWork, lowerBound, priceTip } from "../format.ts";
import { $ } from "../dom.ts";
import { settled } from "../state.ts";
import { shownRepo, shownSession } from "../lanes.ts";
import { WORKED } from "../prs-data.ts";
import { openPrs } from "./prs.tsx";

function Stats() {
  const { a, b } = settled.value;
  // Each session's and repository's once: what they read, the render reads
  // once, not for each call.
  const shown = S.map((_, s) => shownSession(s)),
    isShown = (s: number) => shown[s],
    repoShown = repoNames.map((_, r) => shownRepo(r));
  let prompts = 0,
    calls = 0,
    errs = 0,
    commits = 0,
    merged = 0,
    rel = 0,
    out = 0,
    cost = 0;
  const byKind = Array.from({ length: PK }, () => 0);
  for (const p of P)
    if (p.t >= a && p.t <= b && shown[p.s]) {
      if (p.k < 3) prompts++;
      out += p.tk ? p.tk[1] : 0;
      cost += p.c || 0;
    }
  for (let i = lowerBound(cS, a, (v) => v); i < N && cS[i] <= b; i++) {
    if (!shown[cSe[i]]) continue;
    calls++;
    if (cK[i] < PK) byKind[cK[i]]++;
    if (cF[i] & 2) errs++;
  }
  for (const c of D.commits) if (c[0] >= a && c[0] <= b && repoShown[c[1]]) commits++;
  D.prs.forEach((p, i) => {
    if (p.m != null && p.m >= a && p.m <= b && repoShown[prRepo[i]]) merged++;
  });
  for (const r of D.releases) if (r.t >= a && r.t <= b && repoShown[repoOf(r.r)]) rel++;
  const w = work(a, b, isShown);
  // A count no session's source tells.
  const told = (n: number | string, ...what: string[]) => (allUntold(isShown, ...what) ? "—" : n);
  // In the legend's order: the sessions', their calls', the repositories'.
  // Failed goes with the calls it counts.
  const stats: [value: number | string, label: string, tip?: string][] = [
    [prompts, noun(prompts, "prompt")],
    [fmtWork(w.turns), "agent worktime", "The turns in view, " + WORK_TIP],
    [told(fmtN(out), "usage", "usage.output"), noun(out, "output token")],
    [
      told(fmtUsd(cost), ...USAGE_COST),
      "at API prices",
      "What the turns started in view " + COST_TIP + priceTip(w.models.keys()),
    ],
    [told(calls, "call"), noun(calls, "tool call")],
    ...KINDS.slice(0, PK).map((k, j): [number, string] => [byKind[j], k.n + " " + noun(byKind[j], "call")]),
    [told(errs, "call", "result", "result.outcome"), "failed"],
    [commits, noun(commits, "commit")],
    [merged, noun(merged, "PR merged", "PRs merged")],
    [rel, noun(rel, "release")],
  ];
  const prsAt = stats.length - 2;
  return (
    <>
      {/* The counts never change order: their place is their key. */}
      {stats.map(([v, l, tip], i) => {
        const inner = (
          <>
            <b>{typeof v === "number" ? v.toLocaleString() : v}</b>
            <span>{l}</span>
          </>
        );
        // The pull requests merged open what each pull request took.
        return i === prsAt && WORKED.length ? (
          <button
            type="button"
            class="stat"
            key={i}
            title="What each pull request took, and whether it lasted"
            onClick={(e) => openPrs(e.currentTarget)}
          >
            {inner}
          </button>
        ) : (
          <div class="stat" key={i} title={tip}>
            {inner}
          </div>
        );
      })}
    </>
  );
}

/** Puts the counts in their place over the timeline. */
export function mountStats() {
  render(<Stats />, $("stats"));
}
