// What the page shows and keeps: the view, the filters, the marks and the
// colours, some of it kept in storage.

import { signal } from "@preact/signals";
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
/** A message selected, on the timeline and in the panel: a turn's ("msg") or
 * a subagent's ("amsg"), by its seconds after the prompt, or the answer. */
interface MsgSel {
  kind: "msg" | "amsg";
  k: number;
  off: number;
  ans: boolean;
}
/** The failed calls picked in the panel: by class, pattern, tool or what
 * came next. */
interface FailPick {
  c?: number;
  p?: number;
  t?: number;
  n?: number;
}
/** What several modules set and the surfaces show: the project, the
 * filters, the search, the selection and the groups' rows. Each field is a
 * signal that `state` reads and sets: a component that reads one renders
 * again when it is set. A Set or an object is replaced, never changed in
 * place, which its type keeps to: a signal is told of a new value only. */
interface Shared {
  project: number;
  side: boolean;
  notes: boolean;
  q: string;
  sel: number;
  pick: Picked | null;
  msgSel: MsgSel | null;
  fsel: FailPick | null;
  // Each group's lanes, by key: open, a lane each, or shut to its header.
  open: Readonly<Record<string, boolean>>;
  shut: ReadonlySet<string>;
  scope: ReadonlySet<string>;
  // The sessions whose subagents have rows of their own, by id.
  subs: ReadonlySet<string>;
}
/** `Shared`, and what stays out of signals: what the pointer is on, the card
 * it is over and the report whose command was copied, which the canvas reads
 * at each move; whether the panel's next render scrolls to the message
 * selected; and the rows' vertical zoom. */
interface State extends Shared {
  hover: any;
  gut: number;
  copied: number;
  msgScroll?: boolean;
  vz?: number;
}
/** `fields`, each read and set through a signal of its own. */
function signalled<T extends object>(fields: T): T {
  // A T once the loop has defined each of its fields.
  const out = {} as T;
  for (const k of Object.keys(fields) as (keyof T)[]) {
    const s = signal(fields[k]);
    Object.defineProperty(out, k, {
      get: () => s.value,
      set: (v: T[keyof T]) => {
        s.value = v;
      },
      enumerable: true,
    });
  }
  return out;
}
export const state: State = Object.assign(
  signalled<Shared>({
    project: -1,
    side: init.side ?? true,
    notes: init.notes ?? false,
    q: init.q ?? "",
    sel: init.sel ?? -1,
    pick: init.pick ?? null,
    msgSel: null,
    fsel: null,
    open: init.open ?? { repos: false, ...Object.fromEntries(RT.map((t) => [t.key, false])), sessions: true },
    shut: new Set(init.shut ?? []),
    scope: new Set(Object.keys(SCOPES)),
    subs: new Set(Array.isArray(init.subs) ? init.subs : []),
  }),
  { hover: null, gut: -1, copied: -1 },
);
/** `s` with the keys `ks` in it, or out of it: a new Set when that changes
 * it, for a signal to take, or `s` itself. */
export function toggled<T>(s: ReadonlySet<T>, ks: Iterable<T>, on: boolean): ReadonlySet<T> {
  const out = new Set(s);
  for (const k of ks)
    if (on) out.add(k);
    else out.delete(k);
  return out.size === s.size ? s : out;
}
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
