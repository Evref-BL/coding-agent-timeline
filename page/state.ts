// What the page shows and keeps: the view, the filters, the marks and the
// colours, some of it kept in storage.

import type { Picked } from "../lib/data.ts";
import { D, KINDS, RT, cF, cFail, cT, cap, dataStart, fCls, fPat, nextMove, nowRel, repoProj } from "./data.ts";

export function failMatch(i) {
  const f = cFail[i],
    q = state.fsel;
  if (f < 0 || !q) return false;
  return q.c != null
    ? fCls[f] === q.c
    : q.p != null
      ? fPat[f] === q.p
      : q.t != null
        ? cT[i] === q.t
        : nextMove(i) === q.n && !(cF[i] & 1);
}
export const repoInProject = (r) => state.project < 0 || repoProj[r].has(state.project);
// The scope says which kinds it looks in: all of them, or any few.
export const SCOPES: Record<string, [string, string]> = {
  sessions: ["Sessions", "name, project or id"],
  prompts: ["Prompts", "text"],
  answers: ["Agent answers", "text"],
  repos: ["Repositories", "name"],
  commits: ["Commits", "message or hash"],
  prs: ["Pull requests", "title or number"],
  rels: ["Releases", "repository or tag"],
  ...Object.fromEntries(RT.map((t) => [t.key, [cap(t.many), "name"]])),
  calls: ["Tool calls", "tool or detail"],
};

// ---- State ----------------------------------------------------------------
export const view = D.span
  ? { a: D.span[0], b: D.span[1] }
  : { a: Math.max(dataStart, nowRel - 7 * 86400), b: nowRel + 1800 };
export const init = D.init || {};
/** What the page shows: its project, selection, search, panel and rows. */
interface State {
  project: number;
  side: boolean;
  notes: boolean;
  q: string;
  sel: number;
  pick: Picked | null;
  hover: any;
  gut: number;
  copied: number;
  open: Record<string, boolean>;
  shut: Set<string>;
  scope: Set<string>;
  subs: Set<string>;
  // Set as the page runs: the failure picked in the panel, the message
  // selected and whether to scroll to it, and the vertical zoom.
  fsel?: any;
  msgSel?: any;
  msgScroll?: boolean;
  vz?: number;
}
export const state: State = {
  project: -1,
  side: init.side ?? true,
  notes: init.notes ?? false,
  q: init.q ?? "",
  sel: init.sel ?? -1,
  pick: init.pick ?? null,
  hover: null,
  gut: -1,
  copied: -1,
  open: init.open ?? { repos: false, ...Object.fromEntries(RT.map((t) => [t.key, false])), sessions: true },
  shut: new Set(init.shut ?? []),
  scope: new Set(Object.keys(SCOPES)),
  // The sessions whose subagents have rows of their own, by id.
  subs: new Set(Array.isArray(init.subs) ? init.subs : []),
};
// Marks the legend hides on the timeline, by key: prompt, msg, kind:<name>,
// commit, run:<resource type>... An export keeps its own, starting from those
// hidden when it was made.
export const MARKS_KEY = D.span
  ? "usage-timeline.export.marks." + (D.id || `${D.span[0]}-${D.span[1]}`)
  : "usage-timeline.marks";
export let hiddenMarks = new Set(Array.isArray(init.marks) ? init.marks : []);
export function setHiddenMarks(s) {
  hiddenMarks = s;
}
try {
  const v = JSON.parse(localStorage.getItem(MARKS_KEY) || "null");
  if (Array.isArray(v)) hiddenMarks = new Set(v);
} catch {}
// A mark is on unless the legend hides it; one whose key starts with "+" is
// off until the legend shows it, kept in the same set.
export const markOn = (k) => (k[0] === "+" ? hiddenMarks.has(k) : !hiddenMarks.has(k));
export const setMark = (k, on) => {
  if ((k[0] === "+") === on) hiddenMarks.add(k);
  else hiddenMarks.delete(k);
};
export const prMark = (i) => {
  const p = D.prs[i];
  return p.m != null ? "pr" : p.c != null ? "prClosed" : "prOpen";
};
// The scope is remembered by what it leaves out, so that a kind of search
// added later is in it; an export remembers its own.
export const SCOPE_KEY = D.span
  ? "usage-timeline.export.scopeOff." + (D.id || `${D.span[0]}-${D.span[1]}`)
  : "usage-timeline.scopeOff";
try {
  if (Array.isArray(init.scope)) state.scope = new Set(init.scope.filter((k) => k in SCOPES));
  const off = JSON.parse(localStorage.getItem(SCOPE_KEY) || "null");
  if (Array.isArray(off)) state.scope = new Set(Object.keys(SCOPES).filter((k) => !off.includes(k)));
} catch {}
export let colors: Record<string, any> = {};
export function readColors() {
  const cs = getComputedStyle(document.documentElement);
  for (const k of [
    "pr",
    "surface",
    "surface-2",
    "ink",
    "ink-2",
    "ink-3",
    "grid",
    "axis",
    "border",
    "critical",
    "accent",
    "marker",
    "band",
    "hover",
    ...KINDS.map((k) => k.c),
    ...RT.map((t) => t.color),
  ])
    colors[k] = cs.getPropertyValue("--" + k).trim();
  colors.kinds = KINDS.map((k) => colors[k.c] || colors["ink-2"]);
}
readColors();

export const visibleProject = (p) => state.project < 0 || p === state.project;
// The id an export was made with, which its storage keys hold.
export const EXPORT_ID = D.span ? D.id || `${D.span[0]}-${D.span[1]}` : "";
