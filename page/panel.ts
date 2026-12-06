// The panel: what is selected, in detail.

import {
  AP,
  D,
  EVIDENCE,
  FAIL_TIPS,
  FC,
  FMSG,
  FPAT,
  KINDS,
  N,
  NEXT,
  P,
  PROMPT_KINDS,
  RT,
  S,
  agentName,
  cD,
  cDe,
  cF,
  cFail,
  cK,
  cNext,
  cP,
  cS,
  cSe,
  cT,
  cap,
  commitsBy,
  counted,
  fCls,
  fMsg,
  fPat,
  isLog,
  leftOut,
  maxDur,
  nextMove,
  noun,
  nowRel,
  numWord,
  pCalls,
  pCommits,
  pEnd,
  pErr,
  pKinds,
  pPrs,
  pSide,
  prRepo,
  prsBy,
  relBy,
  repoNames,
  repoOf,
  sessCalls,
  sessPrompts,
  turnAP,
  wEnd,
  work,
} from "./data.ts";
import { dateOf, dfDay, dfSec, esc, fmt, fmtDur, fmtN, fmtUsd, fmtWork, lowerBound, prNum, webUrl } from "./format.ts";
import { SCOPES, colors, failMatch, state, view } from "./state.ts";
import { search, sessionName } from "./search.ts";
import { $, MAC, panel, wrap } from "./dom.ts";
import { refilter } from "./controls.ts";
import { lanes, relayout } from "./layout.ts";
import {
  callsIn,
  itemKey,
  repoBusy,
  repoKey,
  repoLast,
  resetSoloPick,
  shownItem0,
  shownRepo0,
  shownSession,
  shownSession0,
  soloAnchor,
  soloClick,
  soloOn,
  soloed,
} from "./lanes.ts";
import { drawAll, groupNames, openGroup, updateClear } from "./draw.ts";
import { setView } from "./pointer.ts";
import { hideTip, select, stepPrompt, turnSteps } from "./hover.ts";
import { fact, listSec, pick, renderPick, wirePicks, workFacts } from "./picks.ts";
import { setHiddenMany } from "./stats.ts";
import { foldTip, placeFold, syncHistory } from "./history.ts";

// ---- Panel ----------------------------------------------------------------
const shutSecs = new Set(
  (() => {
    try {
      const v = JSON.parse(localStorage.getItem("usage-timeline.shut") || "[]");
      return Array.isArray(v) ? v : [];
    } catch {
      return [];
    }
  })(),
);
// Some text on either side of where a search found it.
function around(text, q, n = 70) {
  const at = text.toLowerCase().indexOf(q),
    a = Math.max(0, at - n),
    b = Math.min(text.length, at + q.length + n);
  return (a ? "…" : "") + text.slice(a, b).replace(/\s+/g, " ") + (b < text.length ? "…" : "");
}
// A search result: a prompt opens its turn, anything else its own view.
function goTo(kind, i) {
  if (kind === "p") return select(i, true);
  if (kind === "c") return pick("commit", i, true);
  if (kind === "r") return pick("pr", i, true);
  if (kind === "l") return pick("release", i, true);
  if (kind[0] === "m") {
    const rt = +kind.slice(1);
    openGroup(RT[rt].key);
    return pick("item", i, true, rt);
  }
  if (kind === "x") return pick("call", i, true);
  if (kind === "s") return pick("session", i, true);
  if (kind === "g") return revealRepo(i);
}
// A repository's last work, if any.
const repoLastAt = (r) => (isFinite(repoLast[r]) ? repoLast[r] : null);
// A repository's lane, in its group opened: the view moves to its last work
// when none of it is in view.
export function revealRepo(r) {
  openGroup("repos");
  const find = () => lanes.find((L) => L.type === "repo" && L.r === r);
  relayout();
  if (!find()) {
    const t = repoLastAt(r);
    if (t != null) {
      const span = view.b - view.a;
      setView(t - span * 0.8, t + span * 0.2);
    }
  }
  const L = find();
  if (L) wrap.scrollTop = Math.max(0, L.y - 80);
  drawAll();
}
// Lanes the panel offers to show alone in their group, as their S would, or
// to hide, as their × would: those of what was found or picked. Lanes hidden
// already are left out; none left, no buttons.
export let laneSets = [];
export function clearLaneSets() {
  laneSets = [];
}
const laneShown = (g) => (k) => !state.hiddenLanes.has(k) && !state.hiddenLanes.has("g:" + g);
export function laneSetHtml(g, keys, whose) {
  const ks = [...new Set(keys)].filter(laneShown(g));
  if (!ks.length) return "";
  const [one, many] = groupNames(g),
    n = ks.length,
    set = laneSets.push({ [g]: ks }) - 1;
  const what =
    whose === "theirs"
      ? n === 1
        ? `its ${one}`
        : `their ${n} ${many}`
      : whose === "own"
        ? n === 1
          ? `this ${one}`
          : `these ${n}`
        : whose;
  const solo = `Solo: the ${many} show only ${what}, until the S of their group's header shows all again`;
  const mute = `Mute: ${what} leave${n === 1 ? "s" : ""} the timeline and the counts, as with their ×, until “Hidden” at the top brings ${n === 1 ? "it" : "them"} back`;
  return laneButtons(set, `Show only ${what}`, `Hide ${what}`, solo, mute);
}
const laneButtons = (set, only, hide, soloTip, muteTip) =>
  `<div class="row lanes"><button class="btn" data-ls="${set}" data-act="only" title="${esc(soloTip)}">${esc(only)}</button>` +
  `<button class="btn" data-ls="${set}" data-act="hide" title="${esc(muteTip)}">${esc(hide)}</button></div>`;
// The lanes of all that a search found, each group's: those found and those
// holding what was found.
function laneSetAllHtml(parts) {
  const by = {};
  for (const [g, keys] of parts) for (const k of keys) if (laneShown(g)(k)) (by[g] ??= new Set()).add(k);
  const gs = Object.keys(by);
  if (!gs.length) return "";
  const set = laneSets.push(Object.fromEntries(gs.map((g) => [g, [...by[g]]]))) - 1;
  const what = gs
    .map((g) => {
      const n = by[g].size,
        [one, many] = groupNames(g);
      return `${n} ${n === 1 ? one : many}`;
    })
    .join(", ");
  return laneButtons(
    set,
    "Show only all found",
    "Hide all found",
    `Solo in each group the lanes found or holding what was found: ${what}; the S of a group's header shows its lanes all again`,
    `Mute the lanes found or holding what was found: ${what}; “Hidden” at the top brings them back`,
  );
}
export function wireLaneSets() {
  panel.querySelectorAll("[data-ls]").forEach(
    (b) =>
      (b.onclick = () => {
        const by = laneSets[+b.dataset.ls];
        if (b.dataset.act === "hide") return setHiddenMany(Object.values(by).flat(), true);
        for (const [g, keys] of Object.entries<string[]>(by)) {
          state.solo = { ...state.solo, [g]: new Set(keys) };
          delete soloAnchor[g];
          openGroup(g);
        }
        resetSoloPick();
        state.hover = null;
        hideTip();
        refilter();
      }),
  );
}
// A call's arguments, one per line: a text as it is, indented under its
// name when it runs over several lines, anything else as JSON.
export function argsText(args) {
  if (args === null || typeof args !== "object" || Array.isArray(args)) return JSON.stringify(args, null, 1);
  return Object.entries(args)
    .map(([k, v]) =>
      typeof v !== "string"
        ? `${k}: ${JSON.stringify(v)}`
        : v.includes("\n")
          ? `${k}:\n${v.replace(/^/gm, "  ")}`
          : `${k}: ${v}`,
    )
    .join("\n");
}
export function sec(id, title, body, tip?) {
  return `<section class="sec${shutSecs.has(id) ? " shut" : ""}" data-sec="${esc(id)}"><h3 class="tog"${tip ? ` title="${esc(tip)}"` : ""}>${title}</h3><div class="body">${body}</div></section>`;
}
export function wireSections() {
  panel.querySelectorAll("section.sec > h3.tog").forEach(
    (h) =>
      (h.onclick = () => {
        const box = h.parentElement,
          id = box.dataset.sec;
        if (box.classList.toggle("shut")) shutSecs.add(id);
        else shutSecs.delete(id);
        try {
          localStorage.setItem("usage-timeline.shut", JSON.stringify([...shutSecs]));
        } catch {}
      }),
  );
}
export function kindBars(counts) {
  const max = Math.max(1, ...counts);
  return (
    `<div class="bars">` +
    KINDS.map(
      (k, i) =>
        `<span>${esc(k.n)}</span><div class="track"><div class="fill" style="width:${(counts[i] / max) * 100}%;background:${colors.kinds[i]}"></div></div><span class="n">${counts[i].toLocaleString()}</span>`,
    ).join("") +
    `</div>`
  );
}
export function renderPanel() {
  updateClear();
  renderPanelBody();
  foldTip();
  placeFold();
  syncHistory();
}
// The panel's title, as the fold's tooltip and the history's buttons name it.
export function panelName() {
  const h = panel.querySelector("h2"),
    t = h ? h.textContent.replace(/\s+/g, " ").trim() : "";
  return t.length > 60 ? t.slice(0, 59) + "…" : t;
}
function renderPanelBody() {
  if (state.pick) return renderPick();
  if (state.sel >= 0) return renderPrompt(state.sel);
  const qm = search();
  if (qm) {
    const MAX = 60,
      short = (r) => r.split("/").pop();
    const row = (go, i, t, what) =>
      `<li class="click" data-go="${go}" data-i="${i}"><span class="when">${t != null ? dfDay.format(dateOf(t)) : ""}</span><span class="what">${what}</span></li>`;
    // lanes: the group and the lane of each found, theirs or their own.
    laneSets = [];
    const found = [];
    const part = (id, title, list, html, lanes) =>
      (lanes && list.length && found.push([lanes[0], list.map(lanes[1])]), list.length)
        ? sec(
            "q-" + id,
            `${title} · ${list.length.toLocaleString()}`,
            (lanes ? laneSetHtml(lanes[0], list.map(lanes[1]), lanes[2]) : "") +
              `<ul class="list">${list.slice(-MAX).reverse().map(html).join("")}</ul>` +
              (list.length > MAX ? `<p class="meta">The latest ${MAX} are listed.</p>` : ""),
          )
        : "";
    const ofSession = (s) => "s:" + S[s].id,
      theirs = (g, key) => [g, key, "theirs"],
      own = (g, key) => [g, key, "own"];
    const n =
      qm.sessions.length +
      qm.repos.length +
      qm.prompts.length +
      qm.answers.length +
      qm.commits.length +
      qm.prs.length +
      qm.rels.length +
      qm.res.reduce((s, l) => s + l.length, 0) +
      qm.calls.length;
    const parts = [
      part(
        "sessions",
        "Sessions",
        qm.sessions,
        (i) => row("s", i, S[i].a, `${esc(sessionName(i))} <span class="meta">· ${esc(D.projects[S[i].p])}</span>`),
        own("sessions", ofSession),
      ) +
        part(
          "prompts",
          "Prompts",
          qm.prompts,
          (i) => row("p", i, P[i].t, esc(P[i].x.slice(0, 140))),
          theirs("sessions", (i) => ofSession(P[i].s)),
        ) +
        part(
          "answers",
          "Agent answers",
          qm.answers,
          (i) => row("p", i, P[i].t, esc(around(P[i].a, state.q))),
          theirs("sessions", (i) => ofSession(P[i].s)),
        ) +
        part(
          "repos",
          "Repositories",
          qm.repos,
          (r) =>
            row(
              "g",
              r,
              repoLastAt(r),
              `${esc(repoNames[r])} <span class="meta">· ${counted((commitsBy[r] || []).length, "commit")}</span>`,
            ),
          own("repos", repoKey),
        ) +
        part(
          "commits",
          "Commits",
          qm.commits,
          (i) => {
            const c = D.commits[i];
            return row(
              "c",
              i,
              c[0],
              `<span class="mono">${esc(String(c[2]).slice(0, 8))}</span> ${esc(c[3])} <span class="meta">· ${esc(short(repoNames[c[1]]))}</span>`,
            );
          },
          theirs("repos", (i) => repoKey(D.commits[i][1])),
        ) +
        part(
          "prs",
          "Pull requests",
          qm.prs,
          (i) => {
            const p = D.prs[i];
            return row("r", i, p.a, `${esc(short(p.r))}${esc(prNum(p))} ${esc(p.x)}`);
          },
          theirs("repos", (i) => repoKey(prRepo[i])),
        ) +
        part(
          "rels",
          "Releases",
          qm.rels,
          (i) => {
            const r = D.releases[i];
            return row("l", i, r.t, `${esc(short(r.r))} ${esc(r.g)}`);
          },
          theirs("repos", (i) => repoKey(repoOf(D.releases[i].r))),
        ) +
        RT.map((t, rt) =>
          part(
            t.key,
            esc(cap(t.many)),
            qm.res[rt],
            (i) =>
              row(
                "m" + rt,
                i,
                t.items[i].c,
                `${esc(t.items[i].n)} <span class="meta">· ${counted(t.itemCalls[i].length, "call")}</span>`,
              ),
            own(t.key, (i) => itemKey(t, i)),
          ),
        ).join("") +
        part(
          "calls",
          "Tool calls",
          qm.calls,
          (i) =>
            row(
              "x",
              i,
              cS[i],
              `${esc(D.tools[cT[i]])}${D.details[cDe[i]] ? ` <span class="mono">${esc(D.details[cDe[i]].slice(0, 100))}</span>` : ""}`,
            ),
          theirs("sessions", (i) => ofSession(cSe[i])),
        ),
    ].join("");
    panel.innerHTML =
      `<h2>${n ? n.toLocaleString() + " found" : "Nothing found"}</h2>` +
      `<p class="meta">“${esc(state.q)}” in ${
        state.scope.size
          ? Object.keys(SCOPES)
              .filter((k) => state.scope.has(k))
              .map((k) => esc(`${SCOPES[k][0].toLowerCase()} (${SCOPES[k][1]})`))
              .join(", ")
          : "nothing: choose what to search in beside the box"
      }. Blue on the timeline. Click one to go to it.</p>` +
      laneSetAllHtml(found) +
      parts;
    panel.querySelectorAll("[data-go]").forEach((li) => (li.onclick = () => goTo(li.dataset.go, +li.dataset.i)));
    wireSections();
    wireLaneSets();
    return;
  }
  // The window: what happened in it.
  const counts = KINDS.map(() => 0),
    tools = new Map(),
    toolTime = new Map(),
    failed = [];
  const lo = lowerBound(cS, view.a, (v) => v);
  for (let i = lo; i < N && cS[i] <= view.b; i++) {
    if (!shownSession(cSe[i])) continue;
    counts[cK[i]]++;
    tools.set(cT[i], (tools.get(cT[i]) || 0) + 1);
    toolTime.set(cT[i], (toolTime.get(cT[i]) || 0) + Math.min(cD[i], view.b - cS[i]));
    if (cF[i] & 2) failed.push(i);
  }
  const calls = counts.reduce((a, b) => a + b, 0);
  const top = [...tools].sort((a, b) => b[1] - a[1]).slice(0, 12);
  panel.innerHTML =
    `<h2>In view</h2><p class="meta">${fmt(view.a)} – ${fmt(view.b)}</p>` +
    sec(
      "work",
      "Agent work",
      ((w) =>
        w.span || w.turns || w.errors.length
          ? `<div class="facts">${workFacts(w).join("")}</div>`
          : `<p class="meta">None in view.</p>`)(work(view.a, view.b, shownSession)),
    ) +
    sec("kinds", "Tool calls by kind", kindBars(counts)) +
    sec(
      "tools",
      "Most used tools",
      `<ul class="list">${top.map(([t, n]) => `<li><span class="what">${esc(D.tools[t])}</span><span class="when" style="margin-left:auto">${n.toLocaleString()} · ${fmtWork(toolTime.get(t))}</span></li>`).join("")}</ul>`,
      "Each tool's calls, and the time they took, subagents' included",
    ) +
    mixerHtml() +
    failuresHtml(failed, calls, tools) +
    evidenceHtml() +
    sec(
      "howto",
      "How to read it",
      `<p class="meta">Each session is a lane: ▼ marks a prompt, a tick under it each message the agent wrote (taller for its answer), and the ${numWord(KINDS.length)} thin rows below it are the tool calls it led to, one row per kind, as wide as the call took; a red line under a call marks a failure, a dashed line across the lane a compaction of the agent's context, and a red ring on the prompt row an error of the model's API. ` +
        `Click a prompt to open its turn, or a call, a commit, a pull request, a release, a session's name or ${((one) => (/^[aeiou]/i.test(one) ? "an " : "a ") + esc(one))(RT.length ? RT[0].one : "resource")}'s to open it here. Drag or scroll sideways to move, ⌘-scroll or pinch to zoom, ⌥-scroll or ↕ for taller rows, drag across the strip above or type dates at the top to pick a range. Drag a lane by its name to move it: ${["groups", "repositories", ...RT.map((t) => esc(t.many)), "and sessions with their branches"].join(", ")}; “Order” at the top sorts each group and puts lanes back. Point at a lane's name and click × to hide it; “Hidden” at the top brings it back.</p>`,
    );
  wireSections();
  wireMixer();
  panel.querySelectorAll("[data-fs]").forEach(
    (el) =>
      (el.onclick = () => {
        const [k, v] = el.dataset.fs.split(":"),
          q = { [k]: +v };
        const same = state.fsel && state.fsel[k] === +v;
        state.fsel = same ? null : q;
        drawAll();
        renderPanel();
        const h = $("fpicked");
        if (h) h.scrollIntoView({ block: "start", behavior: "smooth" });
      }),
  );
  panel.querySelectorAll("[data-fc]").forEach((li) => (li.onclick = () => pick("call", +li.dataset.fc, true)));
  const clear = $("fclear");
  if (clear)
    clear.onclick = () => {
      state.fsel = null;
      drawAll();
      renderPanel();
    };
}
// The lanes in view side by side, as a mixer's channels: each group's lanes
// shown, busiest first, with their figures in view, a meter, their S and ×.
const MIX_MAX = 10;
export function sessionWork(s, a, b) {
  let turns = 0,
    asked = 0,
    cost = 0,
    failed = 0;
  for (const k of sessPrompts[s]) {
    const p = P[k],
      lo = Math.max(p.t, a),
      hi = Math.min(wEnd[k], b);
    if (p.t >= a && p.t <= b) cost += p.c || 0;
    if (hi > lo) turns += hi - lo;
  }
  const cs = sessCalls[s];
  for (let j = lowerBound(cs, a - maxDur, (i) => cS[i]); j < cs.length && cS[cs[j]] <= b; j++) {
    const i = cs[j];
    if (cS[i] + cD[i] < a) continue;
    if (cF[i] & 2) failed++;
    const k = cP[i];
    if (!(cF[i] & 8) || cF[i] & 1 || k < 0) continue;
    asked += Math.max(0, Math.min(cS[i] + cD[i], b, wEnd[k]) - Math.max(cS[i], a, P[k].t));
  }
  return { work: Math.max(0, turns - asked), cost, failed };
}
function mixerHtml() {
  const a = view.a,
    b = view.b,
    groups = [];
  // A lane a solo leaves out stays, dimmed, for its S to bring back.
  const ss = [];
  S.forEach((x, i) => {
    if (shownSession0(i) && x.a <= b && x.b >= a) ss.push(i);
  });
  groups.push([
    "sessions",
    "Sessions",
    ss.map((i) => {
      const w = sessionWork(i, a, b),
        n = callsIn(sessCalls[i]);
      return {
        key: "s:" + S[i].id,
        go: "s",
        i,
        name: sessionName(i),
        level: w.work,
        figs: [
          fmtWork(w.work),
          counted(n, "call"),
          ...(w.failed ? [`<span class="bad">${w.failed.toLocaleString()} failed</span>`] : []),
          ...(w.cost ? [fmtUsd(w.cost)] : []),
        ],
      };
    }),
    "worktime",
  ]);
  const rs = [];
  repoNames.forEach((x, r) => {
    if (shownRepo0(r) && repoBusy(r)) rs.push(r);
  });
  groups.push([
    "repos",
    "Repositories",
    rs.map((r) => {
      const c = (commitsBy[r] || []).filter((i) => D.commits[i][0] >= a && D.commits[i][0] <= b).length;
      const prs = (prsBy[r] || []).filter((i) => {
        const x = D.prs[i];
        return x.a <= b && (x.m ?? x.c ?? nowRel) >= a;
      });
      const m = prs.filter((i) => D.prs[i].m != null && D.prs[i].m >= a && D.prs[i].m <= b).length;
      const l = (relBy[r] || []).filter((i) => D.releases[i].t >= a && D.releases[i].t <= b).length;
      const figs = [
        ...(c ? [counted(c, "commit")] : []),
        ...(prs.length ? [counted(prs.length, "pull request") + (m ? ` (${m.toLocaleString()} merged)` : "")] : []),
        ...(l ? [counted(l, "release")] : []),
      ];
      return { key: repoKey(r), go: "g", i: r, name: repoNames[r], level: repoBusy(r), figs };
    }),
    "activity",
  ]);
  RT.forEach((t, rt) => {
    const its = [];
    t.items.forEach((it, i) => {
      if (it.c != null && shownItem0(t, i) && it.c <= b && (it.d ?? it.l ?? it.c) >= a) its.push(i);
    });
    groups.push([
      t.key,
      cap(t.many),
      its.map((i) => {
        const list = t.itemCalls[i],
          n = callsIn(list);
        let failed = 0;
        for (let j = lowerBound(list, a - maxDur, (x) => cS[x]); j < list.length && cS[list[j]] <= b; j++)
          if (cF[list[j]] & 2 && cS[list[j]] + cD[list[j]] >= a) failed++;
        return {
          key: itemKey(t, i),
          go: "m" + rt,
          i,
          name: t.items[i].n,
          level: n,
          figs: [counted(n, "call"), ...(failed ? [`<span class="bad">${failed.toLocaleString()} failed</span>`] : [])],
        };
      }),
      "calls",
    ]);
  });
  const body = groups
    .filter((g) => g[2].length)
    .map(([g, title, rows, by]) => {
      rows.sort((x, y) => y.level - x.level);
      const top = rows[0].level || 1,
        [one] = groupNames(g),
        alt = MAC ? "⌥" : "Alt";
      return (
        `<div class="mixg"><div class="mixh">${esc(title)} · ${rows.length.toLocaleString()} <span class="meta">by ${by}</span></div>` +
        rows
          .slice(0, MIX_MAX)
          .map((r) => {
            const on = soloed(g) && state.solo[g].has(r.key),
              safe = state.soloSafe.has(r.key);
            return (
              `<div class="mix${soloOn(g, r.key) ? "" : " off"}"><span class="nm click" data-mgo="${r.go}" data-i="${r.i}" title="Open this ${esc(one)}">${esc(r.name)}</span>` +
              `<button class="mb${on ? " on" : ""}${safe ? " safe" : ""}" data-mg="${esc(g)}" data-mk="${esc(r.key)}" title="Solo: show only this ${esc(one)} among the ${esc(groupNames(g)[1])}; ${MAC ? "⌘" : "Ctrl"}-click to add it, ${alt}-click for solo safe">S</button>` +
              `<button class="mb" data-mh="${esc(r.key)}" title="Mute: hide this ${esc(one)}, as its ×; “Hidden” at the top brings it back">×</button>` +
              `<span class="lv"><i style="width:${Math.max(r.level ? 2 : 0, (r.level / top) * 100)}%"></i></span><span class="fg">${r.figs.join(" · ")}</span></div>`
            );
          })
          .join("") +
        (rows.length > MIX_MAX ? `<p class="meta">And ${(rows.length - MIX_MAX).toLocaleString()} quieter.</p>` : "") +
        `</div>`
      );
    })
    .join("");
  return sec(
    "mixer",
    "Lanes",
    body || `<p class="meta">None in view.</p>`,
    "Each lane in view, as a mixer's channels: its figures in view and a meter against its group's busiest, with its S and ×",
  );
}
function wireMixer() {
  panel.querySelectorAll("[data-mgo]").forEach(
    (el) =>
      (el.onclick = () => {
        const kind = el.dataset.mgo,
          i = +el.dataset.i;
        if (kind === "s") pick("session", i);
        else if (kind[0] === "m") pick("item", i, false, +kind.slice(1));
        else goTo(kind, i);
      }),
  );
  panel.querySelectorAll("[data-mg]").forEach(
    (el) =>
      (el.onclick = (e) => {
        openGroup(el.dataset.mg);
        soloClick({ g: el.dataset.mg, key: el.dataset.mk }, e);
      }),
  );
  panel.querySelectorAll("[data-mh]").forEach((el) => (el.onclick = () => setHiddenMany([el.dataset.mh], true)));
}
// What a report found on the machine, each section its own: facts, or a log.
function evidenceHtml() {
  return (
    EVIDENCE.map((x, i) =>
      sec(
        `ev-${i}`,
        (x.source ? esc(x.source) + " · " : "") + esc(x.title),
        isLog(x)
          ? `<div class="text mono">${esc(x.text)}</div>`
          : `<div class="facts">${x.facts.map(([l, v]) => fact(esc(l), esc(v))).join("")}</div>`,
      ),
    ).join("") +
    (leftOut("logs")
      ? sec("ev-logs", "Logs", `<p class="meta">The logs from the machine are left out of this report.</p>`)
      : "")
  );
}
// The failed calls in view: how many, why, what came next, which tools, and
// the error messages that repeat. Each can be picked: its calls are outlined on
// the timeline and listed, each opening its turn.
function failuresHtml(failed, calls, tools) {
  if (!failed.length) return sec("failed", "Failed calls", `<p class="meta">None in view.</p>`);
  const byCls = new Map(),
    byPat = new Map(),
    byTool = new Map(),
    moves = NEXT.map(() => [0, 0]);
  let main = 0;
  for (const i of failed) {
    const f = cFail[i];
    if (f >= 0) {
      byCls.set(fCls[f], (byCls.get(fCls[f]) || 0) + 1);
      byPat.set(fPat[f], (byPat.get(fPat[f]) || 0) + 1);
    }
    byTool.set(cT[i], (byTool.get(cT[i]) || 0) + 1);
    if (!(cF[i] & 1)) {
      main++;
      const m = nextMove(i);
      moves[m][0]++;
      if (m !== 6 && !(cF[cNext[i]] & 2)) moves[m][1]++;
    }
  }
  const q = state.fsel || {};
  const bar = (key, v, label, n, max, tip, color) =>
    `<span class="lbl pick${q[key] === v ? " on" : ""}" data-fs="${esc(key)}:${esc(v)}"${tip ? ` title="${esc(tip)}"` : ""}>${esc(label)}</span>` +
    `<div class="track"><div class="fill" style="width:${(n / max) * 100}%;background:${color}"></div></div><span class="n">${n.toLocaleString()}</span>`;
  const cls = [...byCls].sort((a, b) => b[1] - a[1]),
    cmax = Math.max(1, ...cls.map((x) => x[1]));
  const mmax = Math.max(1, ...moves.map((x) => x[0]));
  const tl = [...byTool].sort((a, b) => b[1] - a[1]).slice(0, 6);
  const pats = [...byPat].sort((a, b) => b[1] - a[1]).slice(0, 8);
  const patTool = (p) => {
    const t = new Map();
    for (const i of failed) if (cFail[i] >= 0 && fPat[cFail[i]] === p) t.set(cT[i], (t.get(cT[i]) || 0) + 1);
    return [...t].sort((a, b) => b[1] - a[1])[0][0];
  };
  const rescued = moves.reduce((s, [, ok]) => s + ok, 0);
  let html =
    sec(
      "failed",
      "Failed calls",
      `<div class="failhead"><b>${failed.length.toLocaleString()}</b><span class="meta">of ${counted(calls, "call")} · ${((failed.length / Math.max(1, calls)) * 100).toFixed(1)}%</span></div>` +
        `<div class="bars wide" style="margin-top:6px">${cls.map(([c, n]) => bar("c", c, FC[c], n, cmax, FAIL_TIPS[FC[c]], colors.critical)).join("")}</div>`,
    ) +
    sec(
      "next",
      "After a failure",
      `<div class="bars wide">${moves.map(([n, ok], m) => (n ? bar("n", m, NEXT[m], n, mmax, m === 6 ? "No further call in the turn" : `${ok} of ${n} then succeeded`, "var(--ink-3)") : "")).join("")}</div>` +
        `<p class="meta">${counted(main, "failure")} of the main agent; ${rescued.toLocaleString()} ${noun(rescued, "was", "were")} followed by a call that succeeded.</p>`,
      "What the main agent's next call in the same turn was, after each of its failed calls",
    ) +
    sec(
      "failtools",
      "Failing most",
      `<ul class="list">${tl.map(([t, n]) => `<li class="click${q.t === t ? " on" : ""}" data-fs="t:${esc(t)}"><span class="what">${esc(D.tools[t])}</span><span class="when" style="margin-left:auto" title="${n} of ${counted(tools.get(t), "call")} failed">${n.toLocaleString()} · ${Math.round((n / tools.get(t)) * 100)}%</span></li>`).join("")}</ul>`,
    ) +
    sec(
      "coming",
      "Repeated failures",
      `<ul class="list">${pats.map(([p, n]) => `<li class="click stack${q.p === p ? " on" : ""}" data-fs="p:${esc(p)}"><div><span class="when">${n.toLocaleString()}×</span><span class="what">${esc(D.tools[patTool(p)])}</span><span class="chip" style="margin-left:auto">${esc(FC[fCls[failed.map((i) => cFail[i]).find((f) => f >= 0 && fPat[f] === p)]])}</span></div><span class="msg mono">${esc(FPAT[p])}</span></li>`).join("")}</ul>`,
      "Failed calls that gave the same error message, once names, paths and numbers are taken out of it",
    );
  if (state.fsel) {
    const picked = failed.filter(failMatch),
      shown = picked.slice(-60).reverse();
    const what =
      q.c != null
        ? `: ${esc(FC[q.c])}`
        : q.p != null
          ? " with the same message"
          : q.t != null
            ? ` of ${esc(D.tools[q.t])}`
            : `, then: ${esc(NEXT[q.n])}`;
    html +=
      `<h3 id="fpicked">${counted(picked.length, "failed call")}${what} <button class="btn link" id="fclear">clear</button></h3>` +
      `<p class="meta">Outlined on the timeline. Click one to open it.${picked.length > shown.length ? ` The latest ${shown.length} are listed.` : ""}</p>` +
      `<ul class="list">${shown
        .map(
          (i) =>
            `<li class="click stack" data-fc="${i}"><div><span class="when">${fmt(cS[i])}</span><span class="what">${esc(D.tools[cT[i]])} <span class="meta">${esc(sessionName(cSe[i]))}</span></span></div>` +
            (cFail[i] >= 0
              ? `<span class="msg mono">${esc(FMSG[fMsg[cFail[i]]].replace(/^<tool_use_error>/, ""))}</span>`
              : "") +
            `</li>`,
        )
        .join("")}</ul>`;
  }
  return html;
}
// A turn's messages before its answer, each with its time; a click selects
// one.
export const msgsSec = (id, p, tip) =>
  p.mx && p.mx.length
    ? sec(
        id,
        `Messages · ${p.mx.length}`,
        `<ul class="list">${p.mx
          .slice(0, 200)
          .map(
            ([off, text]) =>
              `<li class="stack click" data-msg="${esc(off)}" title="Select it on the timeline"><span class="when">${dfSec.format(dateOf(p.t + off))}</span><span class="said">${esc(text)}</span></li>`,
          )
          .join("")}</ul>` + (p.mx.length > 200 ? `<p class="meta">The first 200 are listed.</p>` : ""),
        tip,
      )
    : "";
// The answer, which a click selects; the subagents a turn told, each opening
// its turn.
export const answerText = (p) =>
  `<div class="text answer go" data-msg="${esc(p.aa?.[0] ?? 0)}" data-ans="1" title="Select it on the timeline">${esc(p.a)}</div>`;
export const subsSec = (id, js) =>
  listSec(
    id,
    "Subagents",
    js,
    (j) =>
      `<li class="click" data-pk="aprompt:${j}"><span class="when">${dfSec.format(dateOf(AP[j].t))}</span>` +
      `<span class="what">↳ ${esc(agentName(AP[j].g))}${AP[j].x ? ` <span class="meta">${esc(AP[j].x.slice(0, 120))}</span>` : ""}</span></li>`,
  );
// The message selected, on the timeline and in the panel: kind "msg" for
// a turn's, "amsg" for a subagent's.
export function wireMsgs(kind, k) {
  panel.querySelectorAll("[data-msg]").forEach(
    (el) =>
      (el.onclick = () => {
        state.msgSel = { kind, k, off: +el.dataset.msg, ans: el.dataset.ans === "1" };
        markMsg(false);
        const t = (kind === "msg" ? P[k] : AP[k]).t + state.msgSel.off,
          span = view.b - view.a;
        if (t < view.a || t > view.b) setView(t - span / 2, t + span / 2);
        else drawAll();
        syncHistory();
      }),
  );
  markMsg(state.msgScroll);
  state.msgScroll = false;
}
function markMsg(scroll) {
  panel.querySelectorAll("[data-msg].on").forEach((el) => el.classList.remove("on"));
  const h = state.msgSel;
  if (!h) return;
  const el = panel.querySelector(h.ans ? '[data-ans="1"]' : `li[data-msg="${h.off}"]`);
  if (el) {
    el.classList.add("on");
    if (scroll) el.scrollIntoView({ block: "nearest" });
  }
}
// A turn's calls, the first 80, each opening its call.
export function callsSec(id, calls, max = 80) {
  const shown = calls.slice(0, max);
  return shown.length
    ? sec(
        id,
        `Calls${calls.length > shown.length ? ` (first ${shown.length})` : ""}`,
        `<ul class="list">${shown
          .map(
            (i) =>
              `<li class="click${cFail[i] >= 0 ? " stack" : ""}" data-pk="call:${i}" data-z="1"><div><span class="when">${dfSec.format(dateOf(cS[i]))}</span><span class="what"><i style="display:inline-block;width:8px;height:8px;border-radius:2px;background:${colors.kinds[cK[i]]};opacity:${cF[i] & 1 ? 0.45 : 1}"></i> ${esc(D.tools[cT[i]])} <span class="meta mono">${esc(D.details[cDe[i]])}</span></span>${cF[i] & 2 ? `<span class="err" style="margin-left:auto">✕</span>` : ""}</div>` +
              (cFail[i] >= 0
                ? `<span class="msg mono">${esc(FC[fCls[cFail[i]]])}: ${esc(FMSG[fMsg[cFail[i]]].replace(/^<tool_use_error>/, ""))}</span>`
                : "") +
              `</li>`,
          )
          .join("")}</ul>`,
      )
    : "";
}
function renderPrompt(k) {
  const p = P[k],
    s = S[p.s],
    calls = pCalls[k];
  const tools = new Map(),
    items = RT.map(() => new Map());
  calls.forEach((i) => {
    tools.set(cT[i], (tools.get(cT[i]) || 0) + 1);
    RT.forEach((t, rt) => {
      const m = t.callItem[i];
      if (m >= 0) items[rt].set(m, (items[rt].get(m) || 0) + 1);
    });
  });
  const top = [...tools].sort((a, b) => b[1] - a[1]).slice(0, 10);
  const tk = p.tk || [0, 0, 0, 0, 0];
  const commits = pCommits[k],
    prs = pPrs[k],
    turns = turnSteps(k);
  panel.innerHTML =
    `<h2><span class="go" data-pk="session:${esc(p.s)}">${esc(sessionName(p.s))}</span></h2><p class="meta">${esc(D.projects[s.p])}${p.br ? " · " + esc(p.br) : ""} · ${PROMPT_KINDS[p.k]} · ${fmt(p.t)}</p>` +
    `<div class="row"><button class="btn" id="pv" title="The turn before, whatever started it: your prompt, a notification, another session's message (←)"${turns.at <= 0 ? " disabled" : ""}>← Previous</button>` +
    `<button class="btn" id="nx" title="The turn after, whatever started it (→)"${turns.at >= turns.all.length - 1 ? " disabled" : ""}>Next →</button>` +
    `<button class="btn" id="pp" title="Your prompt before, past the notifications and other sessions' messages (⇧←)"${turns.mi <= 0 ? " disabled" : ""}>← Prompt</button>` +
    `<button class="btn" id="np" title="Your prompt after (⇧→)"${turns.mi >= turns.mine.length - 1 ? " disabled" : ""}>Prompt →</button>` +
    `<button class="btn" id="zt">Zoom to turn</button><button class="btn" id="cl" title="Close it (Esc, which clears the other highlights too)">Close</button></div>` +
    `<div class="text">${p.x ? esc(p.x) : leftOut("prompts") ? `<span class="meta">Text left out of this export</span>` : ""}</div>` +
    msgsSec("t-msgs", p, "What the agent wrote before its last call in the turn") +
    sec(
      "t-answer",
      "Answer",
      p.a
        ? answerText(p)
        : `<p class="meta">${leftOut("answers") ? "Left out of this export." : "None: the agent wrote nothing after its last call."}</p>`,
      "What the agent wrote after its last call in the turn",
    ) +
    `<div class="facts"><div><span>Turn</span><b>${fmtDur(pEnd[k] - p.t)}</b></div><div><span>Tool calls</span><b>${calls.length.toLocaleString()}</b>${pSide[k] ? ` <span class="meta">(${pSide[k]} by subagents)</span>` : ""}</div>` +
    `<div><span>Failed calls</span><b>${pErr[k]}</b></div><div><span>Model requests</span><b>${esc(tk[4].toLocaleString())}</b></div>` +
    `<div><span>Output tokens</span><b>${fmtN(tk[1])}</b></div><div><span>Input tokens</span><b>${fmtN(tk[0] + tk[3])}</b> <span class="meta">+ ${fmtN(tk[2])} from cache</span></div>` +
    (p.mr && Object.keys(p.mr).length > 1 ? "" : `<div><span>Model</span><b>${esc(p.m || "—")}</b></div>`) +
    `<div><span>At API prices</span><b>${fmtUsd(p.c || 0)}</b></div>` +
    workFacts(work(p.t, pEnd[k], null, k), pEnd[k] - p.t).join("") +
    `</div>` +
    sec("t-kinds", "Calls by kind", kindBars(pKinds[k])) +
    (top.length
      ? sec(
          "t-tools",
          "Tools",
          `<ul class="list">${top.map(([t, n]) => `<li><span class="what">${esc(D.tools[t])}</span><span class="when" style="margin-left:auto">${n}</span></li>`).join("")}</ul>`,
        )
      : "") +
    RT.map((t, rt) =>
      items[rt].size
        ? sec(
            "t-" + t.key,
            esc(t.name),
            `<ul class="list">${[...items[rt]].map(([i, n]) => `<li class="click" data-pk="item:${esc(rt)}:${i}"><span class="what">${esc(t.items[i].n)}</span><span class="when" style="margin-left:auto">${n}</span></li>`).join("")}</ul>`,
          )
        : "",
    ).join("") +
    (commits.length
      ? sec(
          "t-commits",
          "Commits",
          `<ul class="list">${commits
            .map((i) => {
              const c = D.commits[i];
              return `<li class="click" data-pk="commit:${i}"><span class="when mono">${esc(String(c[2]).slice(0, 7))}</span><span class="what" title="${esc(c[3])}">${esc(repoNames[c[1]])}: ${esc(c[3])}</span></li>`;
            })
            .join("")}</ul>`,
        )
      : "") +
    subsSec("t-subs", turnAP[k]) +
    (prs.length
      ? sec(
          "t-prs",
          "Pull requests",
          `<ul class="list">${prs
            .map((i) => {
              const q = D.prs[i];
              return `<li class="click" data-pk="pr:${i}"><span class="what">${webUrl(q.u) ? `<a href="${esc(q.u)}" target="_blank" rel="noopener">${esc(q.r)}${esc(prNum(q))}</a>` : esc(q.r + prNum(q))} ${esc(q.x)}</span></li>`;
            })
            .join("")}</ul>`,
        )
      : "") +
    callsSec("t-calls", calls);
  wireSections();
  $("pv").onclick = () => stepPrompt(-1);
  $("nx").onclick = () => stepPrompt(1);
  $("pp").onclick = () => stepPrompt(-1, true);
  $("np").onclick = () => stepPrompt(1, true);
  $("zt").onclick = () => select(k, true);
  $("cl").onclick = () => {
    state.sel = -1;
    drawAll();
    renderPanel();
  };
  wirePicks();
  wireMsgs("msg", k);
}
