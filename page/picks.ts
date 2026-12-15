import { env } from "./environment.ts";
// What a click opens in the panel: a commit, pull request, release, call,
// subagent's prompt, session or resource. Its view is ui/picks.tsx.

import type { Picked } from "../lib/data.ts";
import {
  AG,
  AP,
  D,
  RT,
  S,
  P,
  agentPromptsOf,
  apEnd,
  cA,
  cD,
  cF,
  cP,
  cS,
  cSe,
  commitsBy,
  nowRel,
  pCalls,
  prRepo,
  prsBy,
  relBy,
  repoOf,
  sessCalls,
  turnAt,
} from "./data.ts";
import { SESSION_ID } from "../lib/data-rules.ts";
import { markOn, state, toggled, view } from "./state.ts";
import { wrap } from "./dom.ts";
import { agentLane, lanes, relayout, sessionLane } from "./layout.ts";
import { shownSession } from "./lanes.ts";
import { drawAll, openGroup } from "./draw.ts";
import { setView } from "./pointer.ts";
import { renderPanel } from "./panel.ts";

// ---- Open in the panel ----------------------------------------------------
// A commit, pull request, release, call, session or resource clicked opens a
// view of its own: what the timeline knows of it, a link to it on its forge,
// its turn, and the one before and after it. Its turn stays lit.
export const picked = (k, i, rt?) =>
  !!state.pick && state.pick.k === k && state.pick.i === i && (rt == null || state.pick.rt === rt);
/** The turn of what `q` picks, or -1. */
export function pickTurn(q: Readonly<Picked>) {
  return q.k === "commit"
    ? D.commits[q.i][5]
    : q.k === "pr"
      ? D.prs[q.i].k
      : q.k === "call"
        ? cP[q.i]
        : q.k === "aprompt"
          ? turnAt(AG[AP[q.i].g][0], AP[q.i].t)
          : -1;
}
function pickExtent(q) {
  if (q.k === "commit") return [D.commits[q.i][0], D.commits[q.i][0]];
  if (q.k === "release") return [D.releases[q.i].t, D.releases[q.i].t];
  if (q.k === "pr") {
    const p = D.prs[q.i];
    return [p.a, p.m ?? p.c ?? nowRel];
  }
  if (q.k === "call") return [cS[q.i], cS[q.i] + cD[q.i]];
  if (q.k === "session") return [S[q.i].a, S[q.i].b];
  if (q.k === "aprompt") return [AP[q.i].t, apEnd[q.i]];
  const im = RT[q.rt].items[q.i];
  return im.c == null ? [null, null] : [im.c, im.d ?? im.l ?? im.c];
}
// zoom: true brings it to the middle of the view, "out" only when it is out
// of view.
export function pick(k, i, zoom?, rt?) {
  // A subagent's prompt is drawn in its row: its session's rows open.
  const g = k === "aprompt" ? AP[i].g : -1;
  if (g >= 0 && !state.subs.has(S[AG[g][0]].id)) {
    state.subs = toggled(state.subs, [S[AG[g][0]].id], true);
    relayout();
  }
  if (!(k === "aprompt" && state.msgSel && state.msgSel.kind === "amsg" && state.msgSel.k === i)) state.msgSel = null;
  state.pick = rt != null ? { k, rt, i } : { k, i };
  state.sel = pickTurn(state.pick);
  const [a, b] = pickExtent(state.pick);
  if (a != null && (zoom === true || (zoom === "out" && (b < view.a || a > view.b)))) {
    openGroupOf(state.pick);
    // To the thing exactly, a minute at least.
    setView(a, b);
    const L = laneOf(state.pick);
    if (L) wrap.scrollTop = Math.max(0, L.y - 80);
  } else drawAll();
  renderPanel();
}
// Its group opens, so that its lane is there to scroll to; true if it was
// shut.
function openGroupOf(q: Readonly<Picked> | { readonly k: "turn"; readonly rt?: undefined }) {
  const k = q.k,
    group = k === "commit" || k === "pr" || k === "release" ? "repos" : k === "item" ? RT[q.rt].key : "sessions";
  if (!state.shut.has(group) && state.open[group]) return false;
  openGroup(group);
  return true;
}
// The lane that draws what `q` picks, or a turn: a subagent's, its session's,
// its repository's, the resource's.
function laneOf(q: Readonly<Picked> | { readonly k: "turn"; readonly i: number; readonly rt?: undefined }) {
  const { k, i } = q,
    g = k === "aprompt" ? AP[i].g : k === "call" ? cA[i] : -1,
    r = k === "commit" ? D.commits[i][1] : k === "pr" ? prRepo[i] : k === "release" ? repoOf(D.releases[i].r) : -1;
  const s = k === "call" ? cSe[i] : k === "session" ? i : k === "turn" ? P[i].s : k === "aprompt" ? AG[AP[i].g][0] : -1;
  return g >= 0 && agentLane[g] >= 0
    ? lanes[agentLane[g]]
    : s >= 0
      ? lanes[sessionLane[s]]
      : lanes.find((L) =>
          r >= 0
            ? (L.type === "repo" && L.r === r) || (L.type === "repoAll" && L.repos.includes(r))
            : L.type === "item" && L.rt === q.rt && L.i === i,
        );
}
/** Brings what `q` picks, or a turn, into sight without changing the time
 * range: its group opens, and its lane scrolls into view when it is not. */
export function showLaneOf(q: Readonly<Picked> | { readonly k: "turn"; readonly i: number; readonly rt?: undefined }) {
  if (openGroupOf(q)) relayout();
  const L = laneOf(q);
  if (L && (L.y < wrap.scrollTop || L.y + L.h > wrap.scrollTop + wrap.clientHeight))
    wrap.scrollTop = Math.max(0, L.y - 80);
}
/** What Previous and Next go through, from what `q` picks. */
export function pickSiblings(q: Readonly<Picked>) {
  if (q.k === "commit") return commitsBy[D.commits[q.i][1]] || [];
  if (q.k === "pr") return (prsBy[prRepo[q.i]] || []).slice().sort((x, y) => D.prs[x].a - D.prs[y].a);
  if (q.k === "release")
    return (relBy[repoOf(D.releases[q.i].r)] || []).slice().sort((x, y) => D.releases[x].t - D.releases[y].t);
  if (q.k === "call")
    return (cP[q.i] >= 0 ? pCalls[cP[q.i]] : sessCalls[cSe[q.i]]).filter(
      (i) => markOn("subagent") || !(cF[i] & 1) || i === q.i,
    );
  if (q.k === "session")
    return S.map((_, i) => i)
      .filter((i) => shownSession(i) || i === q.i)
      .sort((x, y) => S[x].a - S[y].a);
  if (q.k === "aprompt") return agentPromptsOf[AP[q.i].g];
  const t = RT[q.rt],
    p = t.items[q.i].p;
  return t.items
    .map((_, i) => i)
    .filter((i) => t.items[i].p === p && t.items[i].c != null)
    .sort((x, y) => t.items[x].c - t.items[y].c);
}
/** What Previous and Next go through, by what is picked; a resource's are
 * its project's. */
export const PICK_STEPS: Record<string, string> = {
  commit: "this repository's commits",
  pr: "this repository's pull requests",
  release: "this repository's releases",
  call: "this turn's calls",
  session: "the sessions shown, by start",
  aprompt: "this subagent's prompts",
};
export function stepPick(d) {
  const q = state.pick,
    list = pickSiblings(q),
    at = list.indexOf(q.i),
    j = at + d;
  if (at >= 0 && j >= 0 && j < list.length) pick(q.k, list[j], "out", q.rt);
}
/** Closes what is picked. */
export function closePick() {
  state.pick = null;
  state.sel = -1;
  drawAll();
  renderPanel();
}
// The page of all sessions keeps a summary of each call; its session's
// report, which the command line makes from the transcripts, holds its
// arguments and answer. A report or an export has no command to give, nor has
// a page of records files, whose transcripts are elsewhere.
export const REPORTS = !D.depth && !D.span && !D.records;
// A session id goes into a command the user pastes into a shell: only one
// shaped as the agents write them.
export const reportCommand = (s) =>
  SESSION_ID.test(S[s].id)
    ? `coding-agent-timeline report --session ${S[s].host === "codex" ? "codex:" : ""}${S[s].id} --open`
    : "";
export async function copyText(t) {
  try {
    await navigator.clipboard.writeText(t);
    return true;
  } catch {}
  // A field to copy from takes the focus a moment: it goes back after.
  const had = env.active(),
    ta = env.document.createElement("textarea");
  ta.value = t;
  ta.style.position = "fixed";
  ta.style.opacity = "0";
  env.layer(had).appendChild(ta);
  ta.select();
  let ok = false;
  try {
    ok = env.document.execCommand("copy");
  } catch {}
  ta.remove();
  if (had instanceof HTMLElement && had.isConnected) had.focus({ preventScroll: true });
  return ok;
}
