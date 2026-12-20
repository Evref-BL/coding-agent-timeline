import { env } from "./environment.ts";
// Export: the view as a page of its own.

import { signal, type ReadonlySignal } from "@preact/signals";
import type { LeftOut, PageData, Picked, SavedMarker, Session, View } from "../lib/data.ts";
import { VERSION } from "../lib/data-rules.ts";
import {
  AG,
  AP,
  API_ERRORS,
  AREQ,
  estimatedReq,
  COMPACTIONS,
  D,
  EVIDENCE,
  EXPORT_KEEP,
  FMSG,
  FPAT,
  N,
  P,
  PLUGINS,
  REPORT,
  REQ,
  RT,
  S,
  T0,
  apEnd,
  cA,
  cD,
  cDe,
  cF,
  cFail,
  cP,
  cS,
  cSe,
  cT,
  fCls,
  fMsg,
  fPat,
  isLog,
  leftOut,
  maxDur,
  nowRel,
  pEnd,
  prRepo,
  repoNames,
  repoOf,
  repoProj,
} from "./data.ts";
import { lowerBound } from "./format.ts";
import { FOLLOW_UP } from "./prs-data.ts";
import { SCOPES, state, view } from "./state.ts";
import { edits } from "./changes.ts";
import { saidElsewhere, turnSaid, type Edits } from "../lib/changes.ts";
import { laneScale } from "./layout.ts";
import { markers, targetOf } from "./markers.ts";
import { targetName, type Target } from "./refs.ts";
import { SORTS, order, shownItem, shownRepo, shownSession } from "./lanes.ts";
import { laneColors } from "./draw.ts";
import { toInput } from "./history.ts";

// ---- Export ---------------------------------------------------------------
// The view as a page of its own: this page, cloned as it was served, holding
// only the data in range on the lanes shown, re-indexed. Other projects,
// hidden lanes and anything before or after the range are not in the file, so
// they cannot be read from it: what crosses the range's edges is cut at them,
// and times count from its start. Folded groups are kept: they are in view,
// folded; so are subagent calls and notifications, which the legend only
// draws or not, and the export opens with the same marks. A plugin left out
// takes its kinds and resources out of the file: its kinds' calls go back to
// the base's kinds, and its resources go with the lane keys, sorts and search
// scopes naming them. The calls' details and failure messages, the base's
// text, stay under the options above.
// A report keeps the calls, their details and failures, and leaves out
// what was written: the prompts, the answers, the titles and branches, and
// each call's arguments and answer. Export's box makes these choices.
// The markers in range go with it, their comments unless left out, each
// anchored to its element where the export holds it: an anchor to anything
// else would name what is not in the file.
/** What an export keeps of the texts EXPORT_KEEP names, by key. */
export type Keep = Readonly<Partial<Record<LeftOut, boolean>>>;
/** Whether an export keeps each plugin's kinds and resources, by name. */
export type Plugged = Readonly<Partial<Record<string, boolean>>>;
const KEEPS = Object.keys(EXPORT_KEEP) as LeftOut[];
/** All the texts that a view shows: not the search, nor each call's
 * arguments and answer, which are no part of the view. */
export const KEEP_ALL: Keep = { ...Object.fromEntries(KEEPS.map((k) => [k, true])), search: false, depth: false };
/** Each plugin's kinds and resources, all kept. */
export const ALL_PLUGINS: Plugged = Object.fromEntries(PLUGINS.map(([name]) => [name, true]));
// An export starts with what the view shows, and the search; a report with
// the calls' details and failures only.
const keepSignal = signal<Keep>(
  REPORT ? Object.fromEntries(KEEPS.map((k) => [k, k === "details" || k === "fails"])) : { ...KEEP_ALL, search: true },
);
/** What the export keeps of the texts EXPORT_KEEP names, by key. */
export const exportKeep: ReadonlySignal<Keep> = keepSignal;
export function setKeep(k: LeftOut, on: boolean) {
  keepSignal.value = { ...keepSignal.value, [k]: on };
}
// What there is to keep: a search only with a search, a call's arguments
// and answer only where the data holds them, commits and pull requests not in
// a report, which holds none, and nothing the data left out already.
export const keepable = (k: LeftOut) =>
  (k !== "search" || state.q) &&
  (k !== "depth" || D.depth) &&
  (k !== "subjects" || !REPORT) &&
  (k !== "logs" || EVIDENCE.some(isLog)) &&
  !leftOut(k);
const pluginSignal = signal<Plugged>(ALL_PLUGINS);
/** Whether the export keeps each plugin's kinds and resources, by name. */
export const exportPlugins: ReadonlySignal<Plugged> = pluginSignal;
export function setPlugin(name: string, on: boolean) {
  pluginSignal.value = { ...pluginSignal.value, [name]: on };
}
const commentsSignal = signal(true);
/** Whether an export keeps the markers' comments: the reader's own words,
 * and the reason to send it. */
export const exportComments: ReadonlySignal<boolean> = commentsSignal;
export function setComments(on: boolean) {
  commentsSignal.value = on;
}
let exportCounts: Record<string, number> = {};
/** The export of the view as it is now, keeping what `keep`, `plugged` and
 * `comments` say, with the items changed as `ed` says, by their places in
 * the page: its data, and how many answers, branches, calls held in depth,
 * logs and markers' comments it may keep. */
export function makeExport(
  keep: Keep = exportKeep.value,
  plugged: Plugged = exportPlugins.value,
  comments: boolean = exportComments.value,
  ed: Edits = edits.value,
) {
  const data = exportData(keep, plugged, comments, ed);
  return { data, counts: exportCounts };
}
function exportData(keep: Keep, plugged: Plugged, comments: boolean, ed: Edits): PageData {
  const A = Math.floor(view.a),
    B = Math.ceil(view.b);
  const keptEvidence = (list) => (keep.logs ? list : list.filter((x) => !isLog(x)));
  const T = (t) => Math.min(Math.max(t, A), B) - A;
  // A turn's messages in range, in seconds after t.
  const textsIn = (p, t) =>
    p.mx &&
    p.mx
      .map(([d, x]) => [p.t + d, x])
      .filter(([x]) => x >= A && x <= B)
      .map(([x, text]) => [x - t, text]);
  const index = (map, list, key, value) => {
    if (!map.has(key)) {
      map.set(key, list.length);
      list.push(value);
    }
    return map.get(key);
  };
  const calls = [];
  for (let i = lowerBound(cS, A - maxDur, (v) => v); i < N && cS[i] <= B; i++)
    if (cS[i] + cD[i] >= A && shownSession(cSe[i])) calls.push(i);
  const kept = [];
  P.forEach((p, k) => {
    if (p.t <= B && pEnd[k] >= A && shownSession(p.s)) kept.push(k);
  });
  const used = new Uint8Array(S.length),
    turnCost = new Float64Array(S.length);
  calls.forEach((i) => {
    used[cSe[i]] = 1;
  });
  kept.forEach((k) => {
    used[P[k].s] = 1;
    turnCost[P[k].s] += P[k].c || 0;
  });

  const projects = [],
    projIdx = new Map(),
    proj = (p) => index(projIdx, projects, p, D.projects[p]);
  // Sessions keep their order, a branch after the session it came from.
  const sMap = new Int32Array(S.length).fill(-1),
    sessions: Session[] = [];
  S.forEach((s, i) => {
    if (!used[i]) return;
    sMap[i] = sessions.length;
    const whole = s.a >= A && s.b <= B;
    const o: Session = {
      id: s.id,
      ...(s.uid && { uid: s.uid }),
      ...(s.host && { host: s.host }),
      title: keep.titles ? (ed.titles.get(i) ?? ed.said(s.title)) : "Session " + s.id,
      p: proj(s.p),
      entry: s.entry,
      a: T(s.a),
      b: T(s.b),
      cost: whole ? s.cost : Math.round(turnCost[i] * 100) / 100,
      ...(s.np != null && { np: s.np }),
      ...(s.lacks?.length && { lacks: s.lacks }),
    };
    if (s.f != null && sMap[s.f] >= 0) {
      o.f = sMap[s.f];
      o.ft = T(s.ft);
      o.d = (sessions[o.f].d || 0) + 1;
    }
    sessions.push(o);
  });
  const pMap = new Int32Array(P.length).fill(-1);
  exportCounts = {
    answers: kept.filter((k) => (ed.prompts.get(k) ?? P[k]).a).length,
    branches: new Set(kept.map((k) => P[k].br).filter(Boolean)).size,
    depth: D.depth ? calls.filter((i) => D.depth.args[i] != null || D.depth.answers[i] != null).length : 0,
    logs: EVIDENCE.filter(isLog).length,
  };
  const prompts = kept.map((k, n) => {
    pMap[k] = n;
    const p = ed.prompts.get(k) ?? turnSaid(P[k], (x) => ed.saidIn(x, k)),
      t = Math.max(p.t, A);
    // The agent's messages, in seconds after the prompt, those in range.
    const at = (list) =>
      list &&
      list
        .map((d) => p.t + d)
        .filter((x) => x >= A && x <= B)
        .map((x) => x - t);
    return {
      ...(p.id && { id: p.id }),
      s: sMap[p.s],
      t: T(p.t),
      e: T(p.e ?? p.t),
      k: p.k,
      ...(p.n != null && { n: p.n }),
      x: keep.prompts ? p.x : "",
      a: keep.answers ? p.a : undefined,
      am: at(p.am),
      aa: at(p.aa),
      mx: keep.answers ? textsIn(p, t) : undefined,
      br: keep.branches ? p.br : "",
      tk: p.tk,
      m: p.m,
      c: p.c,
      ck: p.ck,
      sc: p.sc,
      mr: p.mr,
      cx: p.cx,
    };
  });
  const cMap = new Int32Array(N).fill(-1);
  calls.forEach((i, n) => {
    cMap[i] = n;
  });
  // Calls; dropped texts keep their distinct indices, so that the same call
  // made again still reads as the same.
  const tools = [],
    tIdx = new Map(),
    details = [""],
    dIdx = new Map([[0, 0]]);
  const flat = [],
    fails = [],
    pats = [],
    patIdx = new Map(),
    msgs = [],
    msgIdx = new Map();
  calls.forEach((i, n) => {
    flat.push(
      T(cS[i]),
      Math.round((Math.min(cS[i] + cD[i], B) - Math.max(cS[i], A)) * 10),
      D.calls[i * 8 + 2],
      sMap[cSe[i]],
      cF[i],
      index(tIdx, tools, cT[i], D.tools[cT[i]]),
      index(dIdx, details, cDe[i], keep.details ? D.details[cDe[i]] : ""),
      cP[i] >= 0 ? pMap[cP[i]] : -1,
    );
    const f = cFail[i];
    if (f >= 0)
      fails.push(
        n,
        fCls[f],
        index(patIdx, pats, fPat[f], keep.fails ? FPAT[fPat[f]] : ""),
        index(msgIdx, msgs, fMsg[f], keep.fails ? FMSG[fMsg[f]] : ""),
      );
  });
  // The files the calls kept touched, which are details: none where those
  // are left out.
  const touches = [],
    tt = (keep.details && D.touches) || [];
  for (let j = 0; j < tt.length; j += 3)
    if (cMap[tt[j]] >= 0) touches.push(cMap[tt[j]], index(dIdx, details, tt[j + 1], D.details[tt[j + 1]]), tt[j + 2]);
  const events = (list) =>
    list.filter((e) => e[0] >= A && e[0] <= B && sMap[e[1]] >= 0).map(([t, s, ...rest]) => [T(t), sMap[s], ...rest]);
  // The subagents of the calls kept, and the call that started each, if kept.
  const gMap = new Int32Array(AG.length).fill(-1),
    agents = [];
  const callAgents = calls.map((i) => {
    const g = cA[i];
    if (g < 0) return 0;
    if (gMap[g] < 0) {
      gMap[g] = agents.length;
      agents.push([sMap[AG[g][0]], AG[g][1] >= 0 ? cMap[AG[g][1]] : -1, ...(AG[g][2] ? [AG[g][2]] : [])]);
    }
    return gMap[g] + 1;
  });
  // And those whose requests in range are of the sessions kept, which may
  // have made no call in it.
  for (const [t, g] of AREQ) {
    if (t < A || t > B || gMap[g] >= 0 || sMap[AG[g][0]] < 0) continue;
    gMap[g] = agents.length;
    agents.push([sMap[AG[g][0]], AG[g][1] >= 0 ? cMap[AG[g][1]] : -1, ...(AG[g][2] ? [AG[g][2]] : [])]);
  }
  // Their prompts in range, the texts as kept.
  const apMap = new Int32Array(AP.length).fill(-1),
    agentPrompts = [];
  AP.forEach((p, j) => {
    if (gMap[p.g] < 0 || p.t > B || apEnd[j] < A) return;
    const t = Math.max(p.t, A),
      at = (list) =>
        list &&
        list
          .map((d) => p.t + d)
          .filter((x) => x >= A && x <= B)
          .map((x) => x - t);
    apMap[j] = agentPrompts.length;
    agentPrompts.push({
      ...(p.id && { id: p.id }),
      g: gMap[p.g],
      t: T(p.t),
      ...(p.n != null && { n: p.n }),
      x: keep.prompts ? p.x : "",
      a: keep.answers ? p.a : undefined,
      am: at(p.am),
      aa: at(p.aa),
      mx: keep.answers ? textsIn(p, t) : undefined,
      cx: p.cx,
    });
  });
  // The requests in range of the sessions and subagents kept; a subagent's
  // with the turn whose figures hold it.
  const requestsOf = (list, laneMap, turnMap, subagent) =>
    list
      .filter(([t, lane]) => t >= A && t <= B && laneMap[lane] >= 0)
      .map((r) => {
        const [t, lane, turn, i, o, cr, cw, c, held] = r;
        return [
          T(t),
          laneMap[lane],
          turn >= 0 ? turnMap[turn] : -1,
          i,
          o,
          cr,
          cw,
          c,
          ...(subagent ? [held >= 0 ? (pMap[held] ?? -1) : -1] : []),
          ...(estimatedReq(r, subagent) ? [1] : []),
        ];
      });
  const repos = [],
    rIdx = new Map(),
    commits = [],
    kMap = new Map();
  D.commits.forEach((c, i) => {
    const subject = ed.commits.get(i);
    if (c[0] < A || c[0] > B || !shownRepo(c[1]) || subject === null) return;
    kMap.set(i, commits.length);
    const s = c[4] >= 0 ? sMap[c[4]] : -1,
      rewritten = c[6] != null && c[6] >= A && c[6] <= B ? T(c[6]) : null;
    commits.push([
      T(c[0]),
      index(rIdx, repos, c[1], repoNames[c[1]]),
      c[2],
      keep.subjects ? (subject ?? ed.said(c[3])) : "",
      s,
      c[5] >= 0 ? pMap[c[5]] : -1,
      // How its session was found, while the export holds it.
      ...(s >= 0 && c[7] ? [rewritten, c[7]] : rewritten !== null ? [rewritten] : []),
    ]);
  });
  const prs = [],
    qMap = new Map();
  D.prs.forEach((p, i) => {
    const title = ed.prs.get(i);
    if (p.a > B || (p.m ?? p.c ?? nowRel) < A || !shownRepo(prRepo[i]) || title === null) return;
    qMap.set(i, prs.length);
    // As it stood at the range's end; how its session was found, while the
    // export holds it.
    const m = p.m != null && p.m <= B ? T(p.m) : null,
      c = p.c != null && p.c <= B ? T(p.c) : null;
    const { by, lt, rv, fu, ws, w, ...rest } = p;
    const kept = ws?.flatMap((s) => (sMap[s] >= 0 ? [sMap[s]] : [])),
      // What followed its merge, once the 14 days to follow it up had run
      // by the range's end.
      settled = m != null && p.m! + FOLLOW_UP <= B;
    prs.push({
      ...rest,
      ...(by && p.s >= 0 && sMap[p.s] >= 0 && { by }),
      ...(settled && { lt, rv, fu }),
      ...(kept?.length && { ws: kept }),
      ...(w && { w: [T(w[0]), T(w[1])] }),
      x: keep.subjects ? (title ?? ed.said(p.x)) : "",
      a: T(p.a),
      m,
      c,
      st: m != null ? "MERGED" : c != null ? "CLOSED" : "OPEN",
      s: p.s >= 0 ? sMap[p.s] : -1,
      k: p.k >= 0 ? pMap[p.k] : -1,
    });
  });
  const releases = [],
    lMap = new Map(),
    iMaps = new Map<(typeof RT)[number], Int32Array>();
  D.releases.forEach((r, i) => {
    if (r.t >= A && r.t <= B && shownRepo(repoOf(r.r)) && !ed.releases.has(i)) {
      lMap.set(i, releases.length);
      releases.push({ ...r, t: T(r.t) });
    }
  });
  // The plugins kept: their kinds' calls and their resources in range on the
  // lanes shown, re-indexed.
  const plugins: Record<string, any> = {},
    dropped = new Set(RT.filter((t) => !plugged[t.plugin]).map((t) => t.key));
  // What the view has picked, by its index in the export: an item's is
  // found with its resource type, below.
  const pickedAt = {
    session: (i: number) => sMap[i],
    call: (i: number) => cMap[i],
    aprompt: (i: number) => apMap[i],
    commit: (i: number) => kMap.get(i),
    pr: (i: number) => qMap.get(i),
    release: (i: number) => lMap.get(i),
    item: () => undefined,
  } satisfies Record<Picked["k"], (i: number) => number | undefined>;
  const q = state.pick,
    at = q ? (pickedAt[q.k](q.i) ?? -1) : -1;
  let pickOut: View["pick"] = q && at >= 0 ? { k: q.k, i: at } : null;
  let rtOut = 0;
  PLUGINS.forEach(([name, p]) => {
    if (!plugged[name]) return;
    plugins[name] = {
      label: p.label,
      kinds: (p.kinds || []).map((k) => ({ n: k.n, c: k.c, calls: k.calls.map((i) => cMap[i]).filter((n) => n >= 0) })),
      resources: RT.filter((t) => t.plugin === name).map((t) => {
        const iMap = new Int32Array(t.items.length).fill(-1),
          items = [],
          tied = [];
        iMaps.set(t, iMap);
        t.items.forEach((it, i) => {
          if (it.c == null || !shownItem(t, i) || it.c > B || (it.d ?? it.l ?? it.c) < A) return;
          iMap[i] = items.length;
          // Its dates, like its runs, go no further than the range.
          items.push({
            n: it.n,
            p: proj(it.p),
            c: T(it.c),
            d: it.d != null && it.d <= B ? T(it.d) : null,
            l: it.l != null && it.l >= A ? T(it.l) : null,
            r: it.r.filter((r) => r[0] <= B && r[1] >= A).map((r) => [T(r[0]), T(r[1]), ...r.slice(2)]),
          });
        });
        if (q && q.k === "item" && RT[q.rt] === t && iMap[q.i] >= 0) pickOut = { k: "item", rt: rtOut, i: iMap[q.i] };
        rtOut++;
        for (let j = 0; j < t.tied.length; j += 3) {
          const c = cMap[t.tied[j]],
            m = iMap[t.tied[j + 1]];
          if (c >= 0 && m >= 0) tied.push(c, m, t.tied[j + 2]);
        }
        return { key: t.key, name: t.name, one: t.one, many: t.many, how: t.how, items, calls: tied };
      }),
    };
  });
  // What the page keeps by lane, for the export's lanes only: the others'
  // keys would name them.
  const laneKeys = exportLanes(projects, sessions, repos, prs, releases, plugins),
    ofLanes = <T>(by: Readonly<Record<string, T>>) =>
      Object.fromEntries(Object.entries(by).filter(([k]) => laneKeys.has(k)));
  // And the kinds' marks the legend hides, of the kinds it holds only: a
  // plugin left out takes its kinds' names out of the file.
  const kinds = new Set([...D.kinds, ...Object.values(plugins).flatMap((p) => p.kinds)].map((k) => "kind:" + k.n));
  // Whether the export holds the element `m` is anchored to, under the
  // anchor it keeps: a call cut at the range's start keeps no time of its own.
  const holds = (m: (typeof markers.value)[number]) => {
    const t = targetOf(m);
    if (!t) return false;
    switch (t.k) {
      case "session":
        return sMap[t.i] >= 0;
      case "turn":
        return pMap[t.i] >= 0;
      case "aprompt":
        return apMap[t.i] >= 0;
      case "call":
        return cMap[t.i] >= 0 && (cS[t.i] > A || !m.at.c?.startsWith("@"));
      case "commit":
        return kMap.has(t.i);
      case "pr":
        return qMap.has(t.i);
      case "release":
        return lMap.has(t.i);
      case "item":
        return (iMaps.get(RT[t.rt])?.[t.i] ?? -1) >= 0;
    }
  };
  const inRange = markers.value.filter((m) => m.t >= A + T0 && m.t <= B + T0);
  exportCounts.comments = inRange.filter((m) => m.c).length;
  const keptMarkers = inRange.map((m, j): SavedMarker => {
    const { t, n, c, at } = m,
      held = holds(m),
      target = targetOf(m);
    // The name the page gave a marker names its element, and may quote its
    // text: on one the export leaves out or changes, or whose text it does
    // not keep, or holding a text a change takes out, it is named as a
    // marker of its own.
    const quotes = QUOTES[target?.k ?? ""],
      named =
        target &&
        n === targetName(target).replace(/^the /, "") &&
        (!held || changedItem(target, ed) || (quotes && !keep[quotes]) || ed.said(n) !== n);
    return {
      t,
      n: named ? `Marker ${j + 1}` : n,
      ...(comments && c && { c }),
      ...(at && held && { at }),
    };
  });
  return saidElsewhere(
    {
      v: VERSION,
      t0: D.t0 + A,
      kinds: D.kinds,
      projects,
      sessions,
      prompts,
      tools,
      details,
      calls: flat,
      agents,
      callAgents,
      ...(keep.details && D.touches && { touches }),
      agentPrompts,
      requests: requestsOf(REQ, sMap, pMap, false),
      agentRequests: requestsOf(AREQ, gMap, apMap, true),
      failClasses: D.failClasses,
      ...(D.checkKinds && { checkKinds: D.checkKinds }),
      fails,
      failPats: pats,
      failMsgs: msgs,
      compactions: events(COMPACTIONS),
      apiErrors: events(API_ERRORS),
      repos,
      commits,
      prs,
      releases,
      plugins,
      repoProjects: repos.map((n) => [...repoProj[repoOf(n)]].filter((p) => projIdx.has(p)).map((p) => projIdx.get(p))),
      commitUrls: Object.fromEntries(repos.filter((n) => D.commitUrls?.[n]).map((n) => [n, D.commitUrls[n]])),
      ...(REPORT && { report: 1 }),
      ...(D.evidence && { evidence: keptEvidence(D.evidence) }),
      ...(D.prices && { prices: D.prices }),
      ...(D.callIds && { callIds: calls.map((i) => D.callIds[i]) }),
      ...(D.depth &&
        keep.depth && {
          depth: { args: calls.map((i) => D.depth.args[i]), answers: calls.map((i) => D.depth.answers[i]) },
        }),
      span: [0, B - A],
      id: Math.random().toString(36).slice(2, 10),
      left: (Object.keys(EXPORT_KEEP) as LeftOut[]).filter((k) => leftOut(k) || (keepable(k) && !keep[k])),
      init: {
        q: keep.search ? state.q : "",
        scope: exportScope(dropped),
        order: exportOrder(laneKeys, dropped),
        sel: state.sel >= 0 ? pMap[state.sel] : -1,
        pick: pickOut,
        open: Object.fromEntries(Object.entries(state.open).filter(([k]) => !dropped.has(k))),
        shut: [...state.shut].filter((k) => !dropped.has(k)),
        subs: sessions.map((o) => o.id).filter((id) => state.subs.has(id)),
        marks: [...state.hiddenMarks].filter((m) => !m.startsWith("kind:") || kinds.has(m)),
        markers: keptMarkers,
        heights: ofLanes(laneScale.value),
        colors: ofLanes(laneColors.value),
        soloSafe: [...state.soloSafe].filter((k) => laneKeys.has(k)),
      },
    },
    ed.said,
  );
}

/** Of each kind of element, the text its name quotes, as Keep names it. */
const QUOTES: Partial<Record<string, LeftOut>> = {
  session: "titles",
  turn: "prompts",
  aprompt: "prompts",
  commit: "subjects",
  pr: "subjects",
};

/** Whether a change made the item a marker is on. */
const changedItem = (t: Target, ed: Edits) =>
  !!{ session: ed.titles, turn: ed.prompts, commit: ed.commits, pr: ed.prs, release: ed.releases }[t.k as string]?.has(
    (t as { i: number }).i,
  );
// The search scope without the resources left out; everything when it held
// only those.
function exportScope(dropped) {
  const kept = [...state.scope].filter((k) => !dropped.has(k));
  return kept.length || !state.scope.size ? kept : Object.keys(SCOPES).filter((k) => !dropped.has(k));
}
/** The keys of the lanes an export holds, and of their groups. */
function exportLanes(projects, sessions, repos, prs, releases, plugins: Record<string, any>) {
  const types = Object.values(plugins).flatMap((p) => p.resources);
  return new Set<string>([
    "g:repos",
    "g:sessions",
    ...sessions.map((s) => "s:" + s.id),
    ...[...repos, ...prs.map((p) => p.r), ...releases.map((r) => r.r)].map((r) => "r:" + r.toLowerCase()),
    ...types.flatMap((t) => ["g:" + t.key, ...t.items.map((it) => "x:" + t.key + "/" + projects[it.p] + "/" + it.n)]),
  ]);
}
// The lane order, for the export's lanes only, `keep`: the others' keys
// would name them, and so would the sorts of the resources left out.
function exportOrder(keep: ReadonlySet<string>, dropped): View["order"] {
  const kinds = new Set(Object.keys(SORTS).filter((k) => !dropped.has(k)));
  return Object.fromEntries(
    Object.entries(order.value)
      .filter(([kind]) => kind === "groups" || kind === "sort" || kinds.has(kind))
      .map(([kind, v]) => [
        kind,
        Array.isArray(v)
          ? v.filter((k) => keep.has(k))
          : Object.fromEntries(Object.entries(v as Record<string, string>).filter(([k]) => kinds.has(k))),
      ]),
  );
}
/** The page of an export: this page as it was served, holding `data`. */
export async function exportHtml(data: PageData) {
  return env.exportPage(data);
}
export const fmtSize = (n: number) =>
  n < 1e6 ? `${Math.max(1, Math.round(n / 1e3)).toLocaleString()} KB` : `${(n / 1e6).toFixed(n < 1e7 ? 1 : 0)} MB`;
/** The name the export's file is saved under. */
export const exportName = () => {
  const st = (t) => toInput(t).replace(/[-:]/g, "").replace("T", "-");
  return `${REPORT ? "report-" + S[0].id : "timeline"}-${st(view.a)}-${st(view.b)}.html`;
};
// The marks the report command leaves where it blanked a string, as
// lib/redact.ts's BLANKED.
export const BLANKED = /\[redacted (?:secret|email|user|host)\]/g;
/** Saves an export's page, or a film's video, under `name`, where the browser asks where. */
export async function saveExport(file: string | Blob, name: string) {
  const video = name.endsWith(".mp4");
  if (env.window.showSaveFilePicker) {
    try {
      const h = await showSaveFilePicker({
        suggestedName: name,
        types: [
          video
            ? { description: "Video", accept: { "video/mp4": [".mp4"] } }
            : { description: "Web page", accept: { "text/html": [".html"] } },
        ],
      });
      const w = await h.createWritable();
      // oxlint-disable-next-line eslint/no-restricted-properties -- it writes the export to the file
      await w.write(file);
      await w.close();
      return;
    } catch (e) {
      if (e.name === "AbortError") return;
    }
  }
  const a = env.document.createElement("a");
  a.href = URL.createObjectURL(typeof file === "string" ? new Blob([file], { type: "text/html" }) : file);
  a.download = name;
  a.click();
  env.setTimeout(() => URL.revokeObjectURL(a.href), 60000);
}
