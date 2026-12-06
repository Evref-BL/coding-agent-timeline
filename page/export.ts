// Export: the view as a page of its own.

import type { LeftOut, PageData, Picked, Session, View } from "../lib/data.ts";
import { VERSION } from "../lib/data-rules.ts";
import {
  AG,
  AP,
  API_ERRORS,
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
  RT,
  S,
  SKELETON,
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
  pack,
  prRepo,
  repoNames,
  repoOf,
  repoProj,
} from "./data.ts";
import { esc, fmt, lowerBound } from "./format.ts";
import { SCOPES, hiddenMarks, state, view } from "./state.ts";
import { $ } from "./dom.ts";
import { laneScale } from "./layout.ts";
import { markers } from "./markers.ts";
import { SORTS, order, shownItem, shownRepo, shownSession, soloSafe } from "./lanes.ts";
import { laneColors } from "./draw.ts";
import { toInput } from "./history.ts";
import { placePop } from "./ui/popover.tsx";

// ---- Export ---------------------------------------------------------------
// The view as a page of its own: this page, cloned as it was served, holding
// only the data in range on the lanes shown, re-indexed. Other projects,
// hidden lanes and anything before or after the range are not in the file, so
// they cannot be read from it: what crosses the range's edges is cut at them,
// and times count from its start. Folded groups are kept: they are in view,
// folded; so are subagent calls and notifications, which their toggles only
// draw or not, and the export opens with the same toggles. A plugin left out
// takes its kinds and resources out of the file: its kinds' calls go back to
// the base's kinds, and its resources go with the lane keys, sorts and search
// scopes naming them. The calls' details and failure messages, the base's
// text, stay under the options above.
// A report keeps the calls, their details and failures, and leaves out
// what was written: the prompts, the answers, the titles and branches, and
// each call's arguments and answer.
const exportKeep = REPORT
  ? {
      prompts: false,
      answers: false,
      titles: false,
      branches: false,
      subjects: false,
      details: true,
      fails: true,
      search: false,
      depth: false,
      logs: false,
    }
  : {
      prompts: true,
      answers: true,
      titles: true,
      branches: true,
      subjects: true,
      details: true,
      fails: true,
      search: true,
      logs: true,
    };
// What there is to keep: a search only with a search, a call's arguments
// and answer only in a report, which holds no commits or pull requests, and
// nothing the data left out already.
const keepable = (k) =>
  (k !== "search" || state.q) &&
  (k !== "depth" || D.depth) &&
  (k !== "subjects" || !REPORT) &&
  (k !== "logs" || EVIDENCE.some(isLog)) &&
  !leftOut(k);
const keptEvidence = (list) => (exportKeep.logs ? list : list.filter((x) => !isLog(x)));
let exportCounts: Record<string, number> = {};
const exportPlugins = Object.fromEntries(PLUGINS.map(([name]) => [name, true]));
function exportData(): PageData {
  const A = Math.floor(view.a),
    B = Math.ceil(view.b),
    keep = exportKeep;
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
      title: keep.titles ? s.title : "Session " + s.id,
      p: proj(s.p),
      entry: s.entry,
      a: T(s.a),
      b: T(s.b),
      cost: whole ? s.cost : Math.round(turnCost[i] * 100) / 100,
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
    answers: kept.filter((k) => P[k].a).length,
    branches: new Set(kept.map((k) => P[k].br).filter(Boolean)).size,
    depth: D.depth ? calls.filter((i) => D.depth.args[i] != null || D.depth.answers[i] != null).length : 0,
    logs: EVIDENCE.filter(isLog).length,
  };
  const prompts = kept.map((k, n) => {
    pMap[k] = n;
    const p = P[k],
      t = Math.max(p.t, A);
    // The agent's messages, in seconds after the prompt, those in range.
    const at = (list) =>
      list &&
      list
        .map((d) => p.t + d)
        .filter((x) => x >= A && x <= B)
        .map((x) => x - t);
    return {
      s: sMap[p.s],
      t: T(p.t),
      e: T(p.e ?? p.t),
      k: p.k,
      x: keep.prompts ? p.x : "",
      a: keep.answers ? p.a : undefined,
      am: at(p.am),
      aa: at(p.aa),
      mx: keep.answers ? textsIn(p, t) : undefined,
      br: keep.branches ? p.br : "",
      tk: p.tk,
      m: p.m,
      c: p.c,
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
      agents.push([sMap[AG[g][0]], AG[g][1] >= 0 ? cMap[AG[g][1]] : -1]);
    }
    return gMap[g] + 1;
  });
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
      g: gMap[p.g],
      t: T(p.t),
      x: keep.prompts ? p.x : "",
      a: keep.answers ? p.a : undefined,
      am: at(p.am),
      aa: at(p.aa),
      mx: keep.answers ? textsIn(p, t) : undefined,
    });
  });
  const repos = [],
    rIdx = new Map(),
    commits = [],
    kMap = new Map();
  D.commits.forEach((c, i) => {
    if (c[0] < A || c[0] > B || !shownRepo(c[1])) return;
    kMap.set(i, commits.length);
    commits.push([
      T(c[0]),
      index(rIdx, repos, c[1], repoNames[c[1]]),
      c[2],
      keep.subjects ? c[3] : "",
      c[4] >= 0 ? sMap[c[4]] : -1,
      c[5] >= 0 ? pMap[c[5]] : -1,
      ...(c[6] != null && c[6] >= A && c[6] <= B ? [T(c[6])] : []),
    ]);
  });
  const prs = [],
    qMap = new Map();
  D.prs.forEach((p, i) => {
    if (p.a > B || (p.m ?? p.c ?? nowRel) < A || !shownRepo(prRepo[i])) return;
    qMap.set(i, prs.length);
    // As it stood at the range's end.
    const m = p.m != null && p.m <= B ? T(p.m) : null,
      c = p.c != null && p.c <= B ? T(p.c) : null;
    prs.push({
      ...p,
      x: keep.subjects ? p.x : "",
      a: T(p.a),
      m,
      c,
      st: m != null ? "MERGED" : c != null ? "CLOSED" : "OPEN",
      s: p.s >= 0 ? sMap[p.s] : -1,
      k: p.k >= 0 ? pMap[p.k] : -1,
    });
  });
  const releases = [],
    lMap = new Map();
  D.releases.forEach((r, i) => {
    if (r.t >= A && r.t <= B && shownRepo(repoOf(r.r))) {
      lMap.set(i, releases.length);
      releases.push({ ...r, t: T(r.t) });
    }
  });
  // The plugins kept: their kinds' calls and their resources in range on the
  // lanes shown, re-indexed.
  const plugins: Record<string, any> = {},
    dropped = new Set(RT.filter((t) => !exportPlugins[t.plugin]).map((t) => t.key));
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
    if (!exportPlugins[name]) return;
    plugins[name] = {
      label: p.label,
      kinds: (p.kinds || []).map((k) => ({ n: k.n, c: k.c, calls: k.calls.map((i) => cMap[i]).filter((n) => n >= 0) })),
      resources: RT.filter((t) => t.plugin === name).map((t) => {
        const iMap = new Int32Array(t.items.length).fill(-1),
          items = [],
          tied = [];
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
  return {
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
    agentPrompts,
    failClasses: D.failClasses,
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
    ...(D.depth &&
      keep.depth && {
        depth: { args: calls.map((i) => D.depth.args[i]), answers: calls.map((i) => D.depth.answers[i]) },
      }),
    span: [0, B - A],
    id: Math.random().toString(36).slice(2, 10),
    left: (Object.keys(EXPORT_KEEP) as LeftOut[]).filter((k) => leftOut(k) || (keepable(k) && !keep[k])),
    init: {
      side: state.side,
      notes: state.notes,
      q: keep.search ? state.q : "",
      scope: exportScope(dropped),
      order: exportOrder(projects, sessions, repos, prs, releases, plugins, dropped),
      sel: state.sel >= 0 ? pMap[state.sel] : -1,
      pick: pickOut,
      open: Object.fromEntries(Object.entries(state.open).filter(([k]) => !dropped.has(k))),
      shut: [...state.shut].filter((k) => !dropped.has(k)),
      subs: sessions.map((o) => o.id).filter((id) => state.subs.has(id)),
      marks: [...hiddenMarks],
      markers: markers.value.filter((m) => m.t >= A + T0 && m.t <= B + T0),
      heights: laneScale,
      colors: laneColors,
      soloSafe: [...soloSafe],
    },
  };
}
// The search scope without the resources left out; everything when it held
// only those.
function exportScope(dropped) {
  const kept = [...state.scope].filter((k) => !dropped.has(k));
  return kept.length || !state.scope.size ? kept : Object.keys(SCOPES).filter((k) => !dropped.has(k));
}
// The lane order, for the export's lanes only: the others' keys would name
// them, and so would the sorts of the resources left out.
function exportOrder(projects, sessions, repos, prs, releases, plugins: Record<string, any>, dropped): View["order"] {
  const types = Object.values(plugins).flatMap((p) => p.resources);
  const keep = new Set([
    "g:repos",
    "g:sessions",
    ...sessions.map((s) => "s:" + s.id),
    ...[...repos, ...prs.map((p) => p.r), ...releases.map((r) => r.r)].map((r) => "r:" + r.toLowerCase()),
    ...types.flatMap((t) => ["g:" + t.key, ...t.items.map((it) => "x:" + t.key + "/" + projects[it.p] + "/" + it.n)]),
  ]);
  const kinds = new Set(Object.keys(SORTS).filter((k) => !dropped.has(k)));
  return Object.fromEntries(
    Object.entries(order)
      .filter(([kind]) => kind === "groups" || kind === "sort" || kinds.has(kind))
      .map(([kind, v]) => [
        kind,
        Array.isArray(v)
          ? v.filter((k) => keep.has(k))
          : Object.fromEntries(Object.entries(v as Record<string, string>).filter(([k]) => kinds.has(k))),
      ]),
  );
}
async function exportHtml(data) {
  const doc = SKELETON.cloneNode(true) as HTMLElement;
  doc.querySelector("#data").textContent = await pack(JSON.stringify(data));
  return "<!doctype html>\n" + doc.outerHTML;
}
const fmtSize = (n) =>
  n < 1e6 ? `${Math.max(1, Math.round(n / 1e3)).toLocaleString()} KB` : `${(n / 1e6).toFixed(n < 1e7 ? 1 : 0)} MB`;
// The file the dialog's choices make, packed while the dialog shows; the
// latest choices win.
let exportFile = null;
const exportName = () => {
  const st = (t) => toInput(t).replace(/[-:]/g, "").replace("T", "-");
  return `${REPORT ? "report-" + S[0].id : "timeline"}-${st(view.a)}-${st(view.b)}.html`;
};
// The marks the report command leaves where it blanked a string, as
// lib/redact.ts's BLANKED.
const BLANKED = /\[redacted (?:secret|email|user|host)\]/g;
function renderExport() {
  const d = exportData(),
    n = d.calls.length / 8,
    file = (exportFile = exportHtml(d).then((html) => ({ html, name: exportName() })));
  const count = (v, w) =>
    `<li><span class="what">${esc(w)}</span><span class="when" style="margin-left:auto">${v.toLocaleString()}</span></li>`;
  const texts = {
    prompts: d.prompts.filter((p) => p.k < 3).length,
    answers: exportCounts.answers,
    titles: d.sessions.length,
    branches: exportCounts.branches,
    subjects: d.commits.length + d.prs.length,
    details: d.details.length - 1,
    fails: d.failMsgs.length,
    search: "“" + state.q + "”",
    depth: exportCounts.depth,
    logs: exportCounts.logs,
  };
  const blanked = REPORT ? (JSON.stringify(d).match(BLANKED) || []).length : 0;
  $("expPop").innerHTML =
    (REPORT
      ? `<p class="note">The report to send: this session from ${esc(fmt(view.a))} to ${esc(fmt(view.b))}, its calls, their tools, times and failures, and what you tick below. Anything else is not in the file.</p>` +
        `<p class="note warn">A report is for the maintainers you send it to, never for a public issue, a gist or a paste service. Tick a part only if you would let them read it. The home folder reads ~, and ${blanked ? blanked.toLocaleString() + " string" + (blanked === 1 ? " shaped like a secret, an email or a name is" : "s shaped like secrets, emails or names are") : "strings shaped like secrets, emails or names are"} blanked: a best effort, so preview it before you send it.</p>`
      : `<p class="note">A page of its own, the same timeline holding only what this view shows: ${esc(fmt(view.a))} – ${esc(fmt(view.b))}, the lanes shown${state.project >= 0 ? ", " + esc(D.projects[state.project]) : ""}. Anything else is not in the file. The names of projects, repositories and resources, release tags and commit hashes are always in it.</p>`) +
    // A report holds one session, and no commits, pull requests or releases.
    `<ul class="list">${REPORT ? "" : count(d.sessions.length, "Sessions")}${count(d.prompts.length, "Prompts")}${count(n, "Tool calls")}` +
    `${REPORT ? "" : count(d.commits.length, "Commits") + count(d.prs.length, "Pull requests") + count(d.releases.length, "Releases")}` +
    `${Object.values<any>(d.plugins)
      .flatMap((p) => p.resources)
      .map((t) => count(t.items.length, t.name))
      .join("")}</ul>` +
    `<p class="note">Projects: ${d.projects.map(esc).join(", ") || "none"}${d.repos.length || d.prs.length ? ` · Repositories: ${[...new Set([...d.repos, ...d.prs.map((p) => p.r), ...d.releases.map((r) => r.r)])].map((r) => esc(r.split("/").pop())).join(", ")}` : ""}</p>` +
    `<fieldset><legend>Keep</legend>${Object.entries(EXPORT_KEEP)
      .filter(([k]) => keepable(k) && (!REPORT || texts[k]))
      .map(
        ([k, label]) =>
          `<label><input type="checkbox" data-keep="${k}"${exportKeep[k] ? " checked" : ""}> ${esc(label)} <span class="note">· ${esc(texts[k].toLocaleString())}</span></label>`,
      )
      .join("")}</fieldset>` +
    (PLUGINS.length
      ? `<fieldset><legend title="A plugin left out takes its kinds and resources out of the file. Its calls stay, under the base's kinds, with their details and failure messages unless left out above.">Plugins</legend>${PLUGINS.map(
          ([name, p]) =>
            `<label><input type="checkbox" data-plugin="${esc(name)}"${exportPlugins[name] ? " checked" : ""}> ${esc(p.label || name)} <span class="note">· ${esc(
              [...(p.kinds || []).map((k) => k.n + " calls"), ...(p.resources || []).map((t) => t.name)].join(", "),
            )}</span></label>`,
        ).join("")}</fieldset>`
      : "") +
    `<div class="row"><button class="btn" id="expPreview">Preview</button><button class="btn" id="expSave">Save…</button>` +
    `<span class="note" id="expSize" style="margin-left:auto;align-self:center">…</span></div>`;
  void file.then((f) => {
    if (file === exportFile && $("expSize")) $("expSize").textContent = fmtSize(f.html.length);
  });
  $("expPop")
    .querySelectorAll("[data-keep]")
    .forEach(
      (b) =>
        (b.onchange = () => {
          exportKeep[b.dataset.keep] = b.checked;
          renderExport();
        }),
    );
  $("expPop")
    .querySelectorAll("[data-plugin]")
    .forEach(
      (b) =>
        (b.onchange = () => {
          exportPlugins[b.dataset.plugin] = b.checked;
          renderExport();
        }),
    );
  $("expPreview").onclick = previewExport;
  $("expSave").onclick = () => file.then((f) => saveExport(f.html, f.name));
}
// The export in a frame over the page, as someone opening the file sees it.
async function previewExport() {
  const data = exportData(),
    name = exportName(),
    html = await exportHtml(data);
  $("expPop").hidden = true;
  $("expBtn").setAttribute("aria-expanded", "false");
  const box = document.createElement("div");
  box.className = "expView";
  box.innerHTML =
    `<div class="bar"><b>Preview of the export</b><span class="note">${esc(name)} · ${fmtSize(html.length)}</span>` +
    `<button class="btn" data-a="save">Save…</button><button class="btn" data-a="close">Close</button></div>`;
  const frame = document.createElement("iframe");
  frame.title = "Preview of the export";
  frame.srcdoc = html;
  box.append(frame);
  document.body.append(box);
  box.querySelector<HTMLElement>('[data-a="save"]').onclick = () => saveExport(html, name);
  // The frame shares this page's storage: what it kept goes with it.
  box.querySelector<HTMLElement>('[data-a="close"]').onclick = () => {
    box.remove();
    try {
      for (const k of ["order", "hidden", "scopeOff"]) localStorage.removeItem(`usage-timeline.export.${k}.${data.id}`);
    } catch {}
  };
}
async function saveExport(html, name) {
  if (window.showSaveFilePicker) {
    try {
      const h = await showSaveFilePicker({
        suggestedName: name,
        types: [{ description: "Web page", accept: { "text/html": [".html"] } }],
      });
      const w = await h.createWritable();
      await w.write(html);
      await w.close();
      return;
    } catch (e) {
      if (e.name === "AbortError") return;
    }
  }
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([html], { type: "text/html" }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 60000);
}
$("expBtn").onclick = () => {
  const open = $("expPop").hidden;
  $("expPop").hidden = !open;
  placePop($("expPop"));
  $("expBtn").setAttribute("aria-expanded", String(open));
  if (open) renderExport();
};
