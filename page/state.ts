import { applyTheme } from "./theme.ts";
import { env, keep, kept } from "./environment.ts";
// What the page shows and keeps: the view, the filters, the marks and the
// colours, some of it kept in storage.

import { signal, type ReadonlySignal } from "@preact/signals";
import type { Picked } from "../lib/data.ts";
import { D, KINDS, RT, S, cF, cFail, cT, cap, dataStart, fCls, fPat, nextMove, nowRel, repoProj } from "./data.ts";
import { keptByFilter } from "./filter.ts";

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
// In the legend's order: the sessions and what they hold, their calls, the
// repositories, the resources.
export const SCOPES: Record<string, [string, string]> = {
  sessions: ["Sessions", "name, project or id"],
  prompts: ["Prompts", "text"],
  answers: ["Answers", "text"],
  calls: ["Tool calls", "tool, detail or file"],
  repos: ["Repositories", "name"],
  commits: ["Commits", "message or hash"],
  prs: ["Pull requests", "title or number"],
  rels: ["Releases", "repository or tag"],
  ...Object.fromEntries(RT.map((t) => [t.key, [cap(t.many), "name"]])),
};

// ---- State ----------------------------------------------------------------
/** A range of time, in seconds from T0. */
export interface Range {
  readonly a: number;
  readonly b: number;
}
const range = signal<Range>(
  Object.freeze(
    D.span ? { a: D.span[0], b: D.span[1] } : { a: Math.max(dataStart, nowRel - 7 * 86400), b: nowRel + 1800 },
  ),
);
/** The range in view, read as `view.a` and `view.b`: a component, an effect
 * or a computed that reads it follows it. `setView`, in `pointer.ts`, sets
 * it, and a drag places it as it goes. Code that reads it for
 * each of many things, as the draw does for each call, reads it once before:
 * a read through a signal costs more than a plain field's. */
export const view: Range = Object.freeze({
  get a() {
    return range.value.a;
  },
  get b() {
    return range.value.b;
  },
});
/** Puts the range `a`–`b` in view, as it is: `setView` keeps it to the
 * spans the page allows, and lays the lanes out again. */
export function placeView(a: number, b: number) {
  range.value = Object.freeze({ a, b });
}
const settledRange = signal<Range>(range.peek());
/** The range in view as the panel last took it: what is in view follows it,
 * rendered once a drag or a wheel rests, not at each move. */
export const settled: ReadonlySignal<Range> = settledRange;
/** Takes the range in view as settled, as the panel renders. */
export function settleView() {
  settledRange.value = range.peek();
}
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
/** What the surfaces show and the pointer does not set at each move: the
 * project, the filters, the search, the selection, the groups' rows, the
 * lanes hidden and soloed, and the marks hidden. Each field is a signal that
 * `state` reads and sets: a component that reads one renders again when it
 * is set. A field takes a new value on each change: its setter freezes a
 * plain object, so that a change made in place to one throws, the page's
 * code being strict. A Set cannot be frozen: typed `ReadonlySet`, it refuses
 * an add or a delete only where the code knows it as one of these fields. */
interface Shared {
  project: number;
  filter: string;
  q: string;
  sel: number;
  pick: Readonly<Picked> | null;
  msgSel: Readonly<MsgSel> | null;
  fsel: Readonly<FailPick> | null;
  // Each group's lanes, by key: open, a lane each, or shut to its header.
  open: Readonly<Record<string, boolean>>;
  shut: ReadonlySet<string>;
  scope: ReadonlySet<string>;
  // The sessions whose subagents have rows of their own, by id.
  subs: ReadonlySet<string>;
  // Lanes hidden, soloed by group, and solo safe, by key: lanes.ts reads the
  // hidden and the solo safe from storage as it runs.
  hiddenLanes: ReadonlySet<string>;
  solo: Readonly<Record<string, ReadonlySet<string>>>;
  soloSafe: ReadonlySet<string>;
  // Marks the legend hides, by key.
  hiddenMarks: ReadonlySet<string>;
}
/** `Shared`, and what stays plain: what the pointer is on, the lane header
 * it is over and the report whose command was copied, which each move sets
 * or clears and the canvas draws, the tooltip given what the pointer is on
 * where it changes; whether the panel's next render scrolls to the message
 * selected, a flag that render reads and clears; and the rows' vertical
 * zoom, which no surface shows. */
interface State extends Shared {
  hover: any;
  gut: number;
  copied: number;
  msgScroll?: boolean;
  vz?: number;
  compact?: boolean;
  head?: number;
}
/** `v`, frozen when it is a plain object. */
const frozen = <V>(v: V): V =>
  typeof v === "object" && v !== null && Object.getPrototypeOf(v) === Object.prototype ? Object.freeze(v) : v;
/** `fields`, each read and set through a signal of its own. */
function signalled<T extends object>(fields: T): T {
  // A T once the loop has defined each of its fields.
  const out = {} as T;
  for (const k of Object.keys(fields) as (keyof T)[]) {
    const s = signal(frozen(fields[k]));
    Object.defineProperty(out, k, {
      get: () => s.value,
      set: (v: T[keyof T]) => {
        s.value = frozen(v);
      },
      enumerable: true,
    });
  }
  return out;
}
/** The marks hidden at the start: an export's; and where its data still
 * says it with the toggles the legend's Subagent and Notification replaced,
 * `side` and `notes`, the subagents' calls hidden or the notifications
 * shown. */
function initMarks(): string[] {
  const marks: string[] = Array.isArray(init.marks) ? [...init.marks] : [];
  if (init.side === false) marks.push("subagent");
  if (init.notes === true) marks.push("+notification");
  return marks;
}
export const state: State = Object.assign(
  signalled<Shared>({
    project: -1,
    filter: "",
    q: init.q ?? "",
    sel: init.sel ?? -1,
    pick: init.pick ?? null,
    msgSel: null,
    fsel: null,
    open: init.open ?? { repos: false, ...Object.fromEntries(RT.map((t) => [t.key, false])), sessions: true },
    shut: new Set(init.shut ?? []),
    scope: new Set(Object.keys(SCOPES)),
    subs: new Set(Array.isArray(init.subs) ? init.subs : []),
    hiddenLanes: new Set(),
    solo: {},
    soloSafe: new Set(),
    hiddenMarks: new Set(initMarks()),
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
const MARKS_KEY = D.span
  ? "usage-timeline.export.marks." + (D.id || `${D.span[0]}-${D.span[1]}`)
  : "usage-timeline.marks";
const marksKept = kept(MARKS_KEY);
if (Array.isArray(marksKept)) state.hiddenMarks = new Set(marksKept);
/** Keeps the marks hidden. */
export const keepMarks = () => keep(MARKS_KEY, [...state.hiddenMarks]);
// A mark is on unless the legend hides it; one whose key starts with "+" is
// off until the legend shows it, kept in the same set.
export const markOn = (k) => (k[0] === "+" ? state.hiddenMarks.has(k) : !state.hiddenMarks.has(k));
export const setMark = (k, on) => {
  state.hiddenMarks = toggled(state.hiddenMarks, [k], (k[0] === "+") === on);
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
if (Array.isArray(init.scope)) state.scope = new Set(init.scope.filter((k) => k in SCOPES));
const scopeOff = kept(SCOPE_KEY);
if (Array.isArray(scopeOff)) state.scope = new Set(Object.keys(SCOPES).filter((k) => !scopeOff.includes(k)));
export let colors: Record<string, any> = {};
export function readColors() {
  const cs = getComputedStyle(env.styleRoot());
  for (const k of [
    "pr",
    "page",
    "film-made",
    "film-prompt",
    "film-subagent",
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
    "group",
    "group-span",
    "hover",
    ...KINDS.map((k) => k.c),
    ...RT.map((t) => t.color),
  ])
    colors[k] = cs.getPropertyValue("--" + k).trim();
  colors.kinds = KINDS.map((k) => colors[k.c] || colors["ink-2"]);
  read.value = { ...colors };
}
const read = signal<Record<string, any>>({});
/** `colors` as last read: another each time the theme changes. */
export const colorsRead: ReadonlySignal<Record<string, any>> = read;
applyTheme();
readColors();

export const visibleProject = (p) => state.project < 0 || p === state.project;
/** Whether session `s` is in the project chosen, and passes the filter. */
export const visibleSession = (s) => visibleProject(S[s].p) && keptByFilter(s);
// The id an export was made with, which its storage keys hold.
export const EXPORT_ID = D.span ? D.id || `${D.span[0]}-${D.span[1]}` : "";
