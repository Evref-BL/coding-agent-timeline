import { env } from "./environment.ts";
// Which lanes there are and in what order: hidden lanes, solo, sorting,
// and how much runs at once.

import { computed, signal, type ReadonlySignal } from "@preact/signals";
import {
  D,
  RT,
  S,
  cD,
  cS,
  commitsBy,
  maxDur,
  nowRel,
  prRepo,
  prsBy,
  relBy,
  repoNames,
  repoOf,
  sessCalls,
} from "./data.ts";
import { lowerBound } from "./format.ts";
import { EXPORT_ID, init, repoInProject, state, toggled, view, visibleProject, visibleSession } from "./state.ts";
import { sessionName } from "./search.ts";
import { $, MAC } from "./dom.ts";
import { refilter } from "./controls.ts";
import { lanes, relayout } from "./layout.ts";
import { laneGroup } from "./draw.ts";
import { hideTip } from "./ui/tip.tsx";

// How many items of each resource type ran at once, as steps [t, count], for
// the projects shown.
export function buildRunning() {
  RT.forEach((t) => {
    const ev = [];
    t.items.forEach((it, i) => {
      if (it.c != null && shownItem(t, i))
        it.r.forEach((r) => {
          ev.push([r[0], 1]);
          ev.push([r[1], -1]);
        });
    });
    ev.sort((x, y) => x[0] - y[0] || x[1] - y[1]);
    let n = 0;
    t.running = ev.map(([at, d]) => [at, (n += d)]);
  });
}
// Lanes hidden by hand, by a key that survives a rebuild: s:<session id>,
// r:<repository>, x:<resource type>/<project>/<item>, g:<group>.
// An export keeps its own, under the id it was made with, and only those
// naming one of its lanes.
export const HIDDEN_KEY = D.span ? "usage-timeline.export.hidden." + EXPORT_ID : "usage-timeline.hidden";
try {
  state.hiddenLanes = new Set(JSON.parse(env.storage.getItem(HIDDEN_KEY) || "[]"));
} catch {}
export const itemKey = (t, i) => "x:" + t.key + "/" + D.projects[t.items[i].p] + "/" + t.items[i].n;
export const repoKey = (r) => "r:" + repoNames[r].toLowerCase();
// Lanes soloed, by group ("repos", a resource type's key, "sessions"), in
// state.solo: a group with some soloed shows only those, and counts only
// those, as if the others were hidden. The page keeps them while it is open
// only, and the last lane clicked in each group, for ⇧-click.
export const soloAnchor = {};
export const soloed = (g) => !!(state.solo[g] && state.solo[g].size);
// A lane solo safe shows whatever its group soloes, as a DAW's track solo
// safe keeps playing; the page keeps them.
const SAFE_KEY = D.span
  ? "usage-timeline.export.soloSafe." + (D.id || `${D.span[0]}-${D.span[1]}`)
  : "usage-timeline.soloSafe";
state.soloSafe = new Set(
  (() => {
    try {
      const v = JSON.parse(env.storage.getItem(SAFE_KEY) || "null");
      return Array.isArray(v) ? v : init.soloSafe || [];
    } catch {
      return init.soloSafe || [];
    }
  })(),
);
const keepSafe = () => {
  try {
    env.storage.setItem(SAFE_KEY, JSON.stringify([...state.soloSafe]));
  } catch {}
};
export const soloOn = (g, key) => !soloed(g) || state.solo[g].has(key) || state.soloSafe.has(key);
// While ⌘ (ctrl off a Mac) or ⇧ is held, a soloed group lays out its other
// lanes again, dimmed, for more to be picked.
// The buttons that have a gesture say it, in the platform's own keys.
$("zin").title = `Zoom in (${MAC ? "⌘" : "Ctrl"}-scroll or pinch, or double-click the timeline)`;
$("zout").title = `Zoom out (${MAC ? "⌘" : "Ctrl"}-scroll or pinch)`;
$("vout").title = `Shorter rows (${MAC ? "⌥" : "Alt"}-scroll)`;
$("vin").title = `Taller rows (${MAC ? "⌥" : "Alt"}-scroll)`;
export const multiKey = (e) => (MAC ? e.metaKey : e.ctrlKey);
export let soloPick = false;
export function resetSoloPick() {
  soloPick = false;
}
export const shownSession0 = (i) =>
  visibleSession(i) && !state.hiddenLanes.has("g:sessions") && !state.hiddenLanes.has("s:" + S[i].id);
export const shownRepo0 = (r) =>
  repoInProject(r) && !state.hiddenLanes.has("g:repos") && !state.hiddenLanes.has(repoKey(r));
export const shownItem0 = (t, i) =>
  visibleProject(t.items[i].p) && !state.hiddenLanes.has("g:" + t.key) && !state.hiddenLanes.has(itemKey(t, i));
export const shownSession = (i) => shownSession0(i) && soloOn("sessions", "s:" + S[i].id);
export const shownRepo = (r) => shownRepo0(r) && soloOn("repos", repoKey(r));
export const shownItem = (t, i) => shownItem0(t, i) && soloOn(t.key, itemKey(t, i));
state.hiddenLanes = new Set([...state.hiddenLanes].filter((k) => /^[srxg]:/.test(k)));
if (D.span) {
  const known = new Set([
    ...S.map((s) => "s:" + s.id),
    ...repoNames.map((r, i) => repoKey(i)),
    ...RT.flatMap((t) => t.items.map((it, i) => itemKey(t, i))),
    "g:repos",
    ...RT.map((t) => "g:" + t.key),
    "g:sessions",
  ]);
  state.hiddenLanes = new Set([...state.hiddenLanes].filter((k) => known.has(k)));
}
// Lanes keep the order they were dragged into, by the same keys. A lane never
// placed keeps its default place among the others. An export starts from the
// order it was made with and keeps its own.
const ORDER_KEY = D.span ? "usage-timeline.export.order." + EXPORT_ID : "usage-timeline.order";
/** Each group's lanes moved by hand, by key, under the group's key; the
 * groups moved by hand under `groups`; and the sort each group follows, under
 * `sort`. */
type Order = Readonly<Record<string, any>>;
const isObject = (o: unknown): o is Record<string, unknown> => !!o && typeof o === "object" && !Array.isArray(o);
/** The order `o` holds, read from storage or from the data: what is not
 * shaped as an order loads as no order. */
function readOrder(o: unknown): Order {
  if (!isObject(o)) return {};
  return Object.fromEntries(
    Object.entries(o).flatMap(([kind, v]): [string, unknown][] =>
      kind === "sort"
        ? isObject(v)
          ? [[kind, Object.fromEntries(Object.entries(v).filter(([, by]) => typeof by === "string"))]]
          : []
        : Array.isArray(v)
          ? [[kind, v.filter((k) => typeof k === "string" && /^[srxg]:/.test(k))]]
          : [],
    ),
  );
}
const orderSignal = signal<Order>(
  (() => {
    let o: unknown;
    try {
      o = JSON.parse(env.storage.getItem(ORDER_KEY) || "null");
    } catch {}
    return readOrder(o || init.order);
  })(),
);
/** The lanes' order, which the layout follows and Order shows. */
export const order: ReadonlySignal<Order> = orderSignal;
// Each group's lanes in an order picked from these, the first being the
// default; lanes moved by hand keep their place on top of it. Ties keep the
// default order.
/** How many of the calls `list` ran in the range `a`–`b`, the view's
 * unless given. */
export const callsIn = (list, a = view.a, b = view.b) => {
  let n = 0;
  for (let j = lowerBound(list, a - maxDur, (i) => cS[i]); j < list.length && cS[list[j]] <= b; j++)
    if (cS[list[j]] + cD[list[j]] >= a) n++;
  return n;
};
export const repoFirst = repoNames.map(() => Infinity),
  repoLast = repoNames.map(() => -Infinity);
const seenAt = (r, a, b = a) => {
  repoFirst[r] = Math.min(repoFirst[r], a);
  repoLast[r] = Math.max(repoLast[r], b);
};
D.commits.forEach((c) => seenAt(c[1], c[0]));
D.prs.forEach((p, i) => seenAt(prRepo[i], p.a, p.m ?? p.c ?? p.a));
D.releases.forEach((r) => seenAt(repoOf(r.r), r.t));
/** How much a repository did in the range `a`–`b`, the view's unless
 * given: its commits, pull requests open and releases. */
export const repoBusy = (r, a = view.a, b = view.b) =>
  (commitsBy[r] || []).filter((i) => D.commits[i][0] >= a && D.commits[i][0] <= b).length +
  (prsBy[r] || []).filter((i) => {
    const p = D.prs[i];
    return p.a <= b && (p.m ?? p.c ?? nowRel) >= a;
  }).length +
  (relBy[r] || []).filter((i) => D.releases[i].t >= a && D.releases[i].t <= b).length;
export const SORTS: Record<string, any> = {
  repos: {
    name: "Repositories",
    by: {
      first: ["First active", (r) => repoFirst[r]],
      last: ["Last active", (r) => -repoLast[r]],
      busy: ["Most activity in view", (r) => -repoBusy(r)],
      name: ["Name", (r) => repoNames[r].toLowerCase()],
    },
  },
  ...Object.fromEntries(
    RT.map((t) => [
      t.key,
      {
        name: t.name,
        by: {
          created: ["Created", (i) => t.items[i].c],
          newest: ["Created, newest first", (i) => -t.items[i].c],
          used: ["Last used", (i) => -(t.items[i].l ?? t.items[i].d ?? t.items[i].c)],
          calls: ["Most calls in view", (i) => -callsIn(t.itemCalls[i])],
          name: ["Name", (i) => t.items[i].n.toLowerCase()],
        },
      },
    ]),
  ),
  sessions: {
    name: "Sessions",
    by: {
      start: ["Started", (i) => S[i].a],
      newest: ["Started, newest first", (i) => -S[i].a],
      active: ["Last active", (i) => -S[i].b],
      calls: ["Most calls in view", (i) => -callsIn(sessCalls[i])],
      cost: ["Cost", (i) => -(S[i].cost || 0)],
      project: ["Project", (i) => D.projects[S[i].p].toLowerCase()],
      title: ["Title", (i) => sessionName(i).toLowerCase()],
    },
  },
};
/** The sort a group's lanes follow in the order `o`: the one picked, else
 * its default. */
export const sortOf = (o: Order, kind: string) => {
  const k = o.sort?.[kind];
  return Object.hasOwn(SORTS[kind].by, k) ? k : Object.keys(SORTS[kind].by)[0];
};
/** A group's lanes, in the sort they follow in the order `o`. */
export function sortLanes(o: Order, kind, list) {
  const f = SORTS[kind].by[sortOf(o, kind)][1];
  return list
    .map((x, j) => [f(x), j, x])
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[1] - b[1]))
    .map((e) => e[2]);
}
export function ordered(list, keyOf, saved) {
  if (!saved || !saved.length) return list;
  const pos = new Map<string, number>(saved.map((k, i) => [k, i])),
    slots = [];
  list.forEach((x, i) => {
    if (pos.has(keyOf(x))) slots.push(i);
  });
  const moved = slots.map((i) => list[i]).sort((x, y) => pos.get(keyOf(x)) - pos.get(keyOf(y)));
  const out = list.slice();
  slots.forEach((slot, j) => {
    out[slot] = moved[j];
  });
  return out;
}
/** Keeps a group's lanes, or the groups, in the order of `keys`, as a drag
 * leaves them: those keys first, then the others moved before. */
export function saveOrder(kind, keys) {
  const set = new Set(keys),
    o = order.value;
  setOrder({ ...o, [kind]: [...keys, ...(o[kind] || []).filter((k) => !set.has(k))] });
}
/** Sorts a group's lanes by `by`. Picking a sort is asking for it: the lanes
 * moved by hand in that group go back. */
export function pickSort(kind, by) {
  const o = order.value;
  setOrder({ ...o, sort: { ...o.sort, [kind]: by }, [kind]: [] });
  relayout();
}
/** Puts back the lanes moved by hand in a group, or the groups. */
export function putBack(kind) {
  setOrder({ ...order.value, [kind]: [] });
  relayout();
}
/** Puts every lane back in its default order. */
export function resetOrder() {
  setOrder({});
  relayout();
}
function setOrder(next: Order) {
  orderSignal.value = next;
  storeOrder();
}
function storeOrder() {
  try {
    env.storage.setItem(ORDER_KEY, JSON.stringify(order.value));
  } catch {}
}
/** Whether the lanes are in an order of their own: some moved by hand, or a
 * group sorted otherwise than by its default. Order's button shows it. */
export const orderChanged = computed(() => {
  const o = order.value;
  return (
    ["groups", ...Object.keys(SORTS)].some((k) => o[k]?.length) ||
    Object.keys(SORTS).some((k) => sortOf(o, k) !== Object.keys(SORTS[k].by)[0])
  );
});
storeOrder();
export const laneKey = (L) =>
  L.type === "session"
    ? "s:" + S[L.s].id
    : L.type === "repo"
      ? repoKey(L.r)
      : L.type === "item"
        ? itemKey(RT[L.rt], L.i)
        : L.type === "group"
          ? "g:" + L.key
          : L.type === "repoAll"
            ? "g:repos"
            : L.type === "itemAll"
              ? "g:" + RT[L.rt].key
              : L.type === "sessionAll"
                ? "g:sessions"
                : null;
export function soloClick(h, e) {
  if (e.altKey && h.key != null) {
    state.soloSafe = toggled(state.soloSafe, [h.key], !state.soloSafe.has(h.key));
    keepSafe();
    state.hover = null;
    hideTip();
    refilter();
    return;
  }
  // The group's soloed lanes as they will be, built from those it has.
  const g = h.g,
    set = new Set(state.solo[g]);
  if (h.key == null) set.clear();
  else if (e.shiftKey && soloAnchor[g] != null) {
    // The lanes from the last one clicked to this one, in their order here.
    const keys = lanes.filter((L) => laneGroup(L) === g).map(laneKey),
      i = keys.indexOf(soloAnchor[g]),
      j = keys.indexOf(h.key);
    (i >= 0 && j >= 0 ? keys.slice(Math.min(i, j), Math.max(i, j) + 1) : [h.key]).forEach((k) => set.add(k));
  } else if (multiKey(e) || e.shiftKey) {
    if (!set.delete(h.key)) set.add(h.key);
    soloAnchor[g] = h.key;
  } else {
    const only = set.size === 1 && set.has(h.key);
    set.clear();
    if (!only) set.add(h.key);
    soloAnchor[g] = h.key;
  }
  state.solo = { ...state.solo, [g]: set };
  if (!set.size) delete soloAnchor[g];
  // A key still held keeps the others in view, to pick more.
  soloPick = (multiKey(e) || e.shiftKey) && Object.keys(state.solo).some(soloed);
  state.hover = null;
  hideTip();
  refilter();
}
function setSoloPick(on) {
  if (on === soloPick || (on && !Object.keys(state.solo).some(soloed))) return;
  soloPick = on;
  relayout();
}
env.listenGlobal("keydown", (e) => {
  if (
    !(e.target as Element).closest?.("input, textarea, select") &&
    (e.key === "Shift" || e.key === (MAC ? "Meta" : "Control"))
  )
    setSoloPick(true);
});
env.listenGlobal("keyup", (e) => {
  if (!multiKey(e) && !e.shiftKey) setSoloPick(false);
});
env.listenGlobal("blur", () => setSoloPick(false));
