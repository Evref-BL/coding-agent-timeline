// What a click opens in the panel: a commit, pull request, release, call,
// session or resource.

import {
  AG,
  AP,
  D,
  FC,
  FMSG,
  KINDS,
  NEXT,
  P,
  PROMPT_KINDS,
  RT,
  S,
  agentName,
  agentPromptsOf,
  apCalls,
  apEnd,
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
  leftOut,
  nextMove,
  nowRel,
  pCalls,
  pEnd,
  prRepo,
  prsBy,
  relBy,
  repoNames,
  repoOf,
  sessAgents,
  sessCalls,
  sessPrompts,
  spawnOf,
  times,
  turnAt,
  work,
} from "./data.ts";
import {
  dateOf,
  dfDay,
  dfFull,
  dfFullSec,
  dfSec,
  esc,
  fmt,
  fmtDur,
  fmtIn,
  fmtN,
  fmtUsd,
  fmtWork,
  prNum,
  webUrl,
} from "./format.ts";
import { SESSION_ID } from "../lib/data-rules.ts";
import { colors, state, toggled, view } from "./state.ts";
import { sessionName } from "./search.ts";
import { $, wrap } from "./dom.ts";
import { agentLane, lanes, relayout, sessionLane } from "./layout.ts";
import { itemKey, repoKey, shownSession } from "./lanes.ts";
import { drawAll, groupNames, openGroup, releaseOf, releaseParts } from "./draw.ts";
import { setView } from "./pointer.ts";
import { apiReason, select } from "./hover.ts";
import { renderPanel, selectMsg, hideLanes, soloLanes } from "./panel.ts";
import { shutSections, toggleSection } from "./ui/parts.tsx";

// ---- The pick's view, as markup ------------------------------------------------
// Written into its place in the panel, #pickView, until it moves to Preact as
// the panel's other views did: the parts below are theirs, as strings.
const pickView = (): HTMLElement => $("pickView");
const shown = (g) => (k) => !state.hiddenLanes.has(k) && !state.hiddenLanes.has("g:" + g);
// Lanes the view offers to show alone in their group, or to hide: those of
// what is picked. Lanes hidden already are left out; none left, no buttons.
let laneSets = [];
function laneSetHtml(g, keys, whose) {
  const ks = [...new Set(keys)].filter(shown(g));
  if (!ks.length) return "";
  const [one, many] = groupNames(g),
    n = ks.length,
    set = laneSets.push({ [g]: ks }) - 1;
  const what =
    whose === "theirs" ? (n === 1 ? `its ${one}` : `their ${n} ${many}`) : n === 1 ? `this ${one}` : `these ${n}`;
  const solo = `Solo: the ${many} show only ${what}, until the S of their group's header shows all again`;
  const mute = `Mute: ${what} leave${n === 1 ? "s" : ""} the timeline and the counts, as with their ×, until “Hidden” at the top brings ${n === 1 ? "it" : "them"} back`;
  return (
    `<div class="row lanes"><button class="btn" data-ls="${set}" data-act="only" title="${esc(solo)}">${esc(`Show only ${what}`)}</button>` +
    `<button class="btn" data-ls="${set}" data-act="hide" title="${esc(mute)}">${esc(`Hide ${what}`)}</button></div>`
  );
}
function wireLaneSets() {
  pickView()
    .querySelectorAll("[data-ls]")
    .forEach(
      (b: HTMLElement) =>
        (b.onclick = () => {
          const by = laneSets[+b.dataset.ls];
          if (b.dataset.act === "hide") hideLanes(by);
          else soloLanes(by);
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
function sec(id, title, body, tip?) {
  return `<section class="sec${shutSections.peek().has(id) ? " shut" : ""}" data-sec="${esc(id)}"><h3 class="tog"${tip ? ` title="${esc(tip)}"` : ""}>${title}</h3><div class="body">${body}</div></section>`;
}
function wireSections() {
  pickView()
    .querySelectorAll("section.sec > h3.tog")
    .forEach(
      (h: HTMLElement) =>
        (h.onclick = () => {
          const box = h.parentElement;
          toggleSection(box.dataset.sec);
          box.classList.toggle("shut", shutSections.peek().has(box.dataset.sec));
        }),
    );
}
function kindBars(counts) {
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
// A turn's messages before its answer, each with its time; a click selects
// one.
const msgsSec = (id, p, tip) =>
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
const answerText = (p) =>
  `<div class="text answer go" data-msg="${esc(p.aa?.[0] ?? 0)}" data-ans="1" title="Select it on the timeline">${esc(p.a)}</div>`;
const subsSec = (id, js) =>
  listSec(
    id,
    "Subagents",
    js,
    (j) =>
      `<li class="click" data-pk="aprompt:${j}"><span class="when">${dfSec.format(dateOf(AP[j].t))}</span>` +
      `<span class="what">↳ ${esc(agentName(AP[j].g))}${AP[j].x ? ` <span class="meta">${esc(AP[j].x.slice(0, 120))}</span>` : ""}</span></li>`,
  );
// The message selected, on the timeline and in the view.
function wireMsgs(kind, k) {
  pickView()
    .querySelectorAll("[data-msg]")
    .forEach(
      (el: HTMLElement) =>
        (el.onclick = () => {
          selectMsg(kind, k, +el.dataset.msg, el.dataset.ans === "1");
          markMsg(false);
        }),
    );
  markMsg(state.msgScroll);
  state.msgScroll = false;
}
function markMsg(scroll) {
  pickView()
    .querySelectorAll("[data-msg].on")
    .forEach((el) => el.classList.remove("on"));
  const h = state.msgSel;
  if (!h) return;
  const el = pickView().querySelector(h.ans ? '[data-ans="1"]' : `li[data-msg="${h.off}"]`);
  if (el) {
    el.classList.add("on");
    if (scroll) el.scrollIntoView({ block: "nearest" });
  }
}
// A turn's calls, the first 80, each opening its call.
function callsSec(id, calls, max = 80) {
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

// ---- Open in the panel ----------------------------------------------------
// A commit, pull request, release, call, session or resource clicked opens a
// view of its own: what the timeline knows of it, a link to it on its forge,
// its turn, and the one before and after it. Its turn stays lit.
export const picked = (k, i, rt?) =>
  !!state.pick && state.pick.k === k && state.pick.i === i && (rt == null || state.pick.rt === rt);
const forgeOf = (u) => (u.startsWith("https://github.com/") ? "GitHub" : "GitLab");
function pickTurn(q) {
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
    // Its group opens, so that its lane is there to scroll to.
    const group = k === "commit" || k === "pr" || k === "release" ? "repos" : k === "item" ? RT[rt].key : "sessions";
    if (state.shut.has(group) || !state.open[group]) openGroup(group);
    // To the thing exactly, a minute at least.
    setView(a, b);
    const q = state.pick,
      r = k === "commit" ? D.commits[i][1] : k === "pr" ? prRepo[i] : k === "release" ? repoOf(D.releases[i].r) : -1;
    const s = k === "call" ? cSe[i] : k === "session" ? i : g >= 0 ? AG[g][0] : -1;
    const L =
      g >= 0 && agentLane[g] >= 0
        ? lanes[agentLane[g]]
        : s >= 0
          ? lanes[sessionLane[s]]
          : lanes.find((L) =>
              r >= 0 ? L.type === "repo" && L.r === r : L.type === "item" && L.rt === q.rt && L.i === q.i,
            );
    if (L) wrap.scrollTop = Math.max(0, L.y - 80);
  } else drawAll();
  renderPanel();
}
// The ones Previous and Next go through.
function pickSiblings(q) {
  if (q.k === "commit") return commitsBy[D.commits[q.i][1]] || [];
  if (q.k === "pr") return (prsBy[prRepo[q.i]] || []).slice().sort((x, y) => D.prs[x].a - D.prs[y].a);
  if (q.k === "release")
    return (relBy[repoOf(D.releases[q.i].r)] || []).slice().sort((x, y) => D.releases[x].t - D.releases[y].t);
  if (q.k === "call")
    return (cP[q.i] >= 0 ? pCalls[cP[q.i]] : sessCalls[cSe[q.i]]).filter(
      (i) => state.side || !(cF[i] & 1) || i === q.i,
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
const PICK_STEPS = {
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
const goSession = (s) => `<span class="go" data-pk="session:${esc(s)}">${esc(sessionName(s))}</span>`;
// The release a commit or a merge went out in.
const relFact = (q) => {
  const k = releaseOf(q);
  return fact(
    "Released in",
    k >= 0
      ? `<span class="go" data-pk="release:${k}">${esc(D.releases[k].g)}</span> <span class="meta">· ${fmtIn(D.releases[k].t)}</span>`
      : "no release since",
  );
};
// A subagent by the first prompt it was told.
const goAgent = (g) =>
  agentPromptsOf[g].length
    ? `<span class="go" data-pk="aprompt:${agentPromptsOf[g][0]}">${esc(agentName(g))}</span>`
    : esc(agentName(g));
const fact = (label, html) => `<div><span>${label}</span><b>${html}</b></div>`;
const tfact = (label, html, tip) => `<div title="${esc(tip)}"><span>${label}</span><b>${html}</b></div>`;
// What work() found, as facts. A turn's, given its length, leave out what
// its own facts say: its worktime when it is that length, its model when it
// used one.
function workFacts(w, length = null) {
  const turn = length != null;
  const n = w.compactions.length,
    asked = w.compactions.filter((e) => e[2]).length,
    reasons = new Map();
  w.errors.forEach((e) => {
    const r = apiReason(e[4]);
    reasons.set(r, (reasons.get(r) || 0) + 1);
  });
  const models = [...w.models].sort((x, y) => y[1] - x[1]);
  return [
    w.span > 0 &&
      tfact(
        "Session length",
        fmtWork(w.span),
        "From each session's first activity to its last, summed over the sessions",
      ),
    (!turn || Math.abs(w.turns - length) >= 1) &&
      tfact(
        "Agent worktime",
        fmtWork(w.turns),
        "The turns, each from its prompt to the main agent's last message or the end of its last call, never past the next prompt, less the time it waited for your answers. A wait on a permission prompt is not told apart: it stays in",
      ),
    tfact(
      "In tool calls",
      fmtWork(w.tools) +
        (w.turns > 0 ? ` <span class="meta">· ${Math.round(Math.min(1, w.tools / w.turns) * 100)}% of it</span>` : ""),
      "The main agent's calls, less those that wait for your answer: calls that ran at once count once, and a subagent's work is in the call that started it",
    ),
    w.asked > 0 &&
      tfact(
        "Waiting for your answers",
        fmtWork(w.asked),
        "The agent's questions to you, and the plans it asked you to approve",
      ),
    (!turn || models.length > 1) &&
      tfact(
        "Models",
        models.length
          ? models.map(([m, k]) => `${esc(m)} <span class="meta">· ${counted(k, "request")}</span>`).join("<br>")
          : "—",
        "The model requests, subagents' included",
      ),
    tfact(
      "Largest context",
      w.context ? fmtN(w.context) + " tokens" : "—",
      "The most the main agent sent the model at once: its input, with what it read from the cache and wrote to it",
    ),
    tfact(
      "Compactions",
      n
        ? `${n.toLocaleString()} <span class="meta">· ${!asked ? "automatic" : asked === n ? "asked for" : `${n - asked} automatic, ${asked} asked for`}</span>`
        : "None",
      "Claude Code summarised the conversation to free the agent's context, and the agent went on from the summary",
    ),
    tfact(
      "API errors",
      w.errors.length
        ? `${w.errors.length.toLocaleString()} <span class="meta">· ${[...reasons]
            .sort((x, y) => y[1] - x[1])
            .map(([r, k]) => `${esc(r)}${k > 1 ? " ×" + k : ""}`)
            .join(", ")}</span>`
        : "None",
      "Requests to the model's API that failed, then were retried: the HTTP status, or the connection's error",
    ),
  ].filter(Boolean);
}
// A turn, by its prompt: a click opens it.
function turnCard(k, title = "Its turn") {
  const p = P[k];
  return sec(
    "v-turn",
    title,
    `<p class="meta">${PROMPT_KINDS[p.k]} · ${fmt(p.t)} · ${counted(pCalls[k].length, "call")} · ${fmtDur(pEnd[k] - p.t)}</p>` +
      `<div class="text go" data-pk="turn:${k}" title="Open the turn">${p.x ? esc(p.x.slice(0, 600)) + (p.x.length > 600 ? "…" : "") : `<span class="meta">${leftOut("prompts") ? "Text left out of this export" : "No text"}</span>`}</div>`,
  );
}
const commitRow = (i) => {
  const c = D.commits[i];
  return `<li class="click" data-pk="commit:${i}"><span class="when mono">${esc(String(c[2]).slice(0, 7))}</span><span class="what" title="${esc(c[3])}">${esc(c[3])}</span></li>`;
};
const prRow = (i) => {
  const p = D.prs[i];
  return `<li class="click" data-pk="pr:${i}"><span class="when">${p.m != null ? "merged" : p.c != null ? "closed" : "open"}</span><span class="what">${esc(p.r.split("/").pop())}${esc(prNum(p))} ${esc(p.x)}</span></li>`;
};
const listSec = (id, title, list, row, max = 60) =>
  list.length
    ? sec(
        id,
        `${title} · ${list.length.toLocaleString()}`,
        `<ul class="list">${list.slice(0, max).map(row).join("")}</ul>` +
          (list.length > max ? `<p class="meta">The first ${max} are listed.</p>` : ""),
      )
    : "";
/** Writes the view of what is picked in its place in the panel, and empties
 * it while nothing is. */
export function renderPick() {
  if (!state.pick) {
    pickView().textContent = "";
    return;
  }
  const q = state.pick,
    list = pickSiblings(q),
    j = list.indexOf(q.i),
    turn = pickTurn(q);
  let title = "",
    meta = "",
    link = "",
    facts = [],
    body = "";
  if (q.k === "commit") {
    const c = D.commits[q.i],
      repo = repoNames[c[1]],
      at = D.commitUrls && Object.prototype.hasOwnProperty.call(D.commitUrls, repo) ? D.commitUrls[repo] : "";
    link = at ? at + c[2] : "";
    title = c[3] ? esc(c[3]) : leftOut("subjects") ? "Message left out of this export" : "No message";
    meta = `Commit · ${esc(repo)} · <span class="mono">${esc(c[2])}</span>`;
    facts = [
      fact("Written", fmtIn(c[0])),
      c[6] != null && fact("Rewritten", fmtIn(c[6])),
      fact("Session", c[4] >= 0 ? goSession(c[4]) : "none found"),
      relFact(q),
    ];
    body = turn >= 0 ? turnCard(turn) : "";
  } else if (q.k === "pr") {
    const p = D.prs[q.i],
      end = p.m ?? p.c;
    link = p.u;
    title = p.x ? esc(p.x) : leftOut("subjects") ? "Title left out of this export" : "No title";
    meta = `${p.gl ? "Merge request" : "Pull request"} · ${esc(p.r)}${esc(prNum(p))}`;
    facts = [
      fact("Opened", fmtIn(p.a)),
      fact(
        p.m != null ? "Merged" : p.c != null ? "Closed" : p.dr ? "Draft" : "Open",
        end != null ? fmtIn(end) : "still open",
      ),
      fact(end != null ? "Open for" : "Open so far", fmtDur((end ?? nowRel) - p.a)),
      !p.gl && fact("Lines", `+${esc(p.ad.toLocaleString())} −${esc(p.de.toLocaleString())}`),
      fact("Session", p.s >= 0 ? goSession(p.s) : "none found"),
      p.m != null && relFact(q),
    ];
    body = turn >= 0 ? turnCard(turn, "The turn that opened it") : "";
  } else if (q.k === "release") {
    const r = D.releases[q.i],
      { prev, from, commits: held, prs: merged } = releaseParts(q.i);
    link = r.u;
    title = `${esc(r.r.split("/").pop())} ${esc(r.g)}`;
    meta = `Release · ${esc(r.r)}`;
    facts = [
      fact("Released", fmtIn(r.t)),
      r.by && fact("By", esc(r.by)),
      fact(
        "Previous",
        prev >= 0 ? `<span class="go" data-pk="release:${prev}">${esc(D.releases[prev].g)}</span>` : "none in the data",
      ),
      prev >= 0 && fact("Since then", fmtDur(r.t - from)),
    ];
    const since = prev >= 0 ? "since " + esc(D.releases[prev].g) : "before it";
    body =
      listSec("v-rcommits", "Commits " + since, held.slice().reverse(), commitRow) +
      listSec(
        "v-rprs",
        "Merged " + since,
        merged.slice().sort((x, y) => D.prs[y].m - D.prs[x].m),
        prRow,
      );
  } else if (q.k === "call") {
    const i = q.i,
      f = cF[i],
      d = D.details[cDe[i]];
    title = esc(D.tools[cT[i]]);
    meta = `Tool call · ${esc(KINDS[cK[i]].n)}${f & 1 ? " · by a subagent" : ""}`;
    facts = [
      fact("Started", dfFullSec.format(dateOf(cS[i]))),
      fact("Took", f & 4 ? "no result" : fmtDur(cD[i])),
      fact("Session", goSession(cSe[i])),
      spawnOf[i] >= 0 && fact("Subagent", goAgent(spawnOf[i])),
      ...RT.map((t, rt) => {
        const m = t.callItem[i],
          how = t.how[t.callHow[i]];
        return (
          m >= 0 &&
          fact(
            esc(cap(t.one)),
            `<span class="go" data-pk="item:${esc(rt)}:${esc(m)}">${esc(t.items[m].n)}</span>${how ? ` <span class="meta">(${esc(how)})</span>` : ""}`,
          )
        );
      }),
    ];
    body =
      (d
        ? `<div class="text mono">${esc(d)}</div>`
        : leftOut("details")
          ? `<p class="meta">Its details are left out of this export.</p>`
          : "") +
      (leftOut("depth") ? `<p class="meta">Its arguments and answer are left out of this report.</p>` : "") +
      // The page of all sessions holds no call's arguments: its session's report does.
      (REPORTS
        ? sec(
            "v-report",
            "Its arguments and answer",
            `<p class="meta">Not on this page, which keeps a summary of each call: a command's first line, a file's name, with … where it is cut. Its session's report holds them.</p>` +
              reportBox(cSe[i]),
          )
        : "");
    if (D.depth) {
      const args = D.depth.args[i],
        ans = D.depth.answers[i];
      body +=
        sec(
          "v-args",
          "Arguments",
          args == null ? `<p class="meta">None</p>` : `<div class="text mono">${esc(argsText(args))}</div>`,
        ) +
        sec(
          "v-answer",
          "Answer",
          ans == null
            ? `<p class="meta">${f & 4 ? "No answer came" : "None"}</p>`
            : ans
              ? `<div class="text mono">${esc(ans)}</div>`
              : `<p class="meta">Empty</p>`,
        );
    }
    if (f & 2) {
      const fi = cFail[i],
        same = fi >= 0 ? fPat.filter((p) => p === fPat[fi]).length : 0,
        m = f & 1 ? -1 : nextMove(i),
        nx = cNext[i];
      body += sec(
        "v-fail",
        "Failed",
        `<p><b style="color:var(--critical)">✕ ${fi >= 0 ? esc(FC[fCls[fi]]) : "Error"}</b>${same > 1 ? ` <span class="meta">· the same error ${same.toLocaleString()} times in the data</span>` : ""}</p>` +
          (fi >= 0
            ? `<div class="text mono">${esc(FMSG[fMsg[fi]].replace(/^<tool_use_error>/, "")) || `<span class="meta">Left out of this export</span>`}</div>`
            : "") +
          (m >= 0
            ? `<p class="meta">Then: ${esc(NEXT[m])}${nx >= 0 ? `, <span class="go" data-pk="call:${nx}">${esc(D.tools[cT[nx]])}</span>${cF[nx] & 2 ? ", which failed too" : ""}` : ""}.</p>`
            : ""),
      );
    }
    body += turn >= 0 ? turnCard(turn) : "";
  } else if (q.k === "aprompt") {
    const p = AP[q.i],
      g = p.g,
      c = AG[g][1],
      calls = apCalls[q.i];
    title = "↳ " + esc(agentName(g));
    meta = `Subagent prompt · ${fmt(p.t)}`;
    facts = [
      fact("Session", goSession(AG[g][0])),
      c >= 0 &&
        fact(
          "Started by",
          `<span class="go" data-pk="call:${c}">${esc(D.tools[cT[c]])}</span> <span class="meta">· ${fmtIn(cS[c])}</span>`,
        ),
      fact("Turn", fmtDur(apEnd[q.i] - p.t)),
      fact("Tool calls", calls.length.toLocaleString()),
      fact("Failed calls", calls.filter((i) => cF[i] & 2).length.toLocaleString()),
    ];
    body =
      sec(
        "v-aprompt",
        "Prompt",
        p.x
          ? `<div class="text">${esc(p.x)}</div>`
          : `<p class="meta">${leftOut("prompts") ? "Text left out of this export" : "No text"}</p>`,
        "What the subagent was told: the prompt that started it, or one sent to it after",
      ) +
      msgsSec("v-amsgs", p, "What the subagent wrote before its last call in the turn") +
      sec(
        "v-aanswer",
        "Answer",
        p.a
          ? answerText(p)
          : `<p class="meta">${leftOut("answers") ? "Left out of this export." : "None: it wrote nothing after its last call."}</p>`,
        "What the subagent wrote after its last call in the turn",
      ) +
      callsSec("v-acalls", calls) +
      (turn >= 0 ? turnCard(turn, "The session's turn") : "");
  } else if (q.k === "session") {
    const s = S[q.i],
      ps = sessPrompts[q.i].filter((k) => P[k].k < 3),
      cs = sessCalls[q.i],
      counts = KINDS.map(() => 0);
    cs.forEach((i) => counts[cK[i]]++);
    title = esc(sessionName(q.i));
    meta = `Session · ${esc(D.projects[s.p])} · ${esc(s.entry)} · <span class="mono">${esc(s.id)}</span>`;
    facts = [
      fact("Started", fmtIn(s.a)),
      fact("Last activity", fmtIn(s.b)),
      fact("Prompts", ps.length.toLocaleString()),
      fact("Tool calls", cs.length.toLocaleString()),
      fact("Failed calls", cs.filter((i) => cF[i] & 2).length.toLocaleString()),
      fact("At API prices", fmtUsd(sessPrompts[q.i].reduce((sum, k) => sum + (P[k].c || 0), 0))),
      s.f != null && fact("Branched from", `${goSession(s.f)} <span class="meta">· ${fmtIn(s.ft)}</span>`),
      ...workFacts(work(-Infinity, Infinity, (i) => i === q.i)),
    ];
    const kids = S.map((_, i) => i).filter((i) => S[i].f === q.i);
    body =
      (REPORTS
        ? sec(
            "v-sreport",
            "Its report",
            `<p class="meta">This page keeps a summary of each call. The session's report holds each call's arguments and answer.</p>` +
              reportBox(q.i),
          )
        : "") +
      sec("v-kinds", "Calls by kind", kindBars(counts)) +
      subsSec(
        "v-ssubs",
        sessAgents[q.i].filter((g) => agentPromptsOf[g].length).map((g) => agentPromptsOf[g][0]),
      ) +
      listSec(
        "v-branches",
        "Branches",
        kids,
        (i) =>
          `<li class="click" data-pk="session:${i}"><span class="when">${dfDay.format(dateOf(S[i].a))}</span><span class="what">${esc(sessionName(i))}</span></li>`,
      ) +
      listSec(
        "v-scommits",
        "Commits",
        D.commits.map((c, i) => (c[4] === q.i ? i : -1)).filter((i) => i >= 0),
        commitRow,
      ) +
      listSec(
        "v-sprs",
        "Pull requests opened",
        D.prs.map((p, i) => (p.s === q.i ? i : -1)).filter((i) => i >= 0),
        prRow,
      ) +
      listSec(
        "v-prompts",
        "Prompts",
        ps,
        (k) =>
          `<li class="click" data-pk="turn:${k}"><span class="when">${dfFull.format(dateOf(P[k].t))}</span><span class="what">${P[k].x ? esc(P[k].x.slice(0, 140)) : `<span class="meta">${PROMPT_KINDS[P[k].k]}</span>`}</span></li>`,
        80,
      );
  } else {
    const t = RT[q.rt],
      im = t.items[q.i],
      cs = t.itemCalls[q.i],
      hows = t.how.map(() => 0),
      turns = new Map();
    cs.forEach((i) => {
      hows[t.callHow[i]]++;
      if (cP[i] >= 0) turns.set(cP[i], (turns.get(cP[i]) || 0) + 1);
    });
    title = esc(im.n);
    meta = `${esc(cap(t.one))} · ${esc(D.projects[im.p])}`;
    facts = [
      im.c == null ? fact("First seen", "named only, never seen to run") : fact("First seen", fmtIn(im.c)),
      im.d != null ? fact("Deleted", fmtIn(im.d)) : im.l != null && fact("Last call", fmtIn(im.l)),
      fact("Calls", cs.length.toLocaleString()),
      fact(
        "Ran",
        `${times(im.r.length)}, ${fmtDur(im.r.reduce((s, r) => s + r[1] - r[0], 0))}${im.r.some((r) => r[2]) ? ' <span class="meta">(last still open)</span>' : ""}`,
      ),
    ];
    body =
      sec(
        "v-how",
        "How its calls were tied",
        `<ul class="list">${hows.map((n, h) => (n ? `<li><span class="what">${h ? "naming none, " + esc(t.how[h]) : "naming it"}</span><span class="when" style="margin-left:auto">${n.toLocaleString()}</span></li>` : "")).join("")}</ul>`,
      ) +
      listSec(
        "v-turns",
        "Turns that called it",
        [...turns.keys()].sort((x, y) => P[x].t - P[y].t),
        (k) =>
          `<li class="click" data-pk="turn:${k}"><span class="when">${dfDay.format(dateOf(P[k].t))}</span><span class="what">${P[k].x ? esc(P[k].x.slice(0, 120)) : esc(sessionName(P[k].s))}</span><span class="when" style="margin-left:auto">${turns.get(k)}</span></li>`,
      ) +
      listSec(
        "v-runs",
        "Runs",
        im.r.slice().reverse(),
        (r) =>
          `<li><span class="when">${dfFull.format(dateOf(r[0]))}</span><span class="what">${fmtDur(r[1] - r[0])}${r[2] ? " · still running" : ""}</span></li>`,
        30,
      );
  }
  const step = PICK_STEPS[q.k] || `this project's ${esc(RT[q.rt].many)}`;
  laneSets = [];
  const lanesOf =
    q.k === "session"
      ? laneSetHtml("sessions", ["s:" + S[q.i].id], "own")
      : q.k === "item"
        ? laneSetHtml(RT[q.rt].key, [itemKey(RT[q.rt], q.i)], "own")
        : q.k === "call"
          ? laneSetHtml("sessions", ["s:" + S[cSe[q.i]].id], "theirs")
          : q.k === "aprompt"
            ? laneSetHtml("sessions", ["s:" + S[AG[AP[q.i].g][0]].id], "theirs")
            : q.k === "commit"
              ? laneSetHtml("repos", [repoKey(D.commits[q.i][1])], "theirs")
              : q.k === "pr"
                ? laneSetHtml("repos", [repoKey(prRepo[q.i])], "theirs")
                : q.k === "release"
                  ? laneSetHtml("repos", [repoKey(repoOf(D.releases[q.i].r))], "theirs")
                  : "";
  pickView().innerHTML =
    `<h2>${title}</h2><p class="meta">${meta}</p>` +
    `<div class="row"><button class="btn" id="pv" title="The one before, among ${step} (←)"${j <= 0 ? " disabled" : ""}>← Previous</button>` +
    `<button class="btn" id="nx" title="The one after, among ${step} (→)"${j < 0 || j >= list.length - 1 ? " disabled" : ""}>Next →</button>` +
    (webUrl(link) ? `<a class="btn" href="${esc(link)}" target="_blank" rel="noopener">${forgeOf(link)} ↗</a>` : "") +
    (turn >= 0 ? `<button class="btn" data-pk="turn:${turn}">Its turn</button>` : "") +
    `<button class="btn" id="zt">Zoom to it</button><button class="btn" id="cl" title="Close it (Esc, which clears the other highlights too)">Close</button></div>` +
    lanesOf +
    `<div class="facts">${facts.filter(Boolean).join("")}</div>` +
    body;
  wireSections();
  wirePicks();
  wireLaneSets();
  if (q.k === "aprompt") wireMsgs("amsg", q.i);
  $("pv").onclick = () => stepPick(-1);
  $("nx").onclick = () => stepPick(1);
  $("zt").onclick = () => pick(q.k, q.i, true, q.rt);
  $("cl").onclick = () => {
    state.pick = null;
    state.sel = -1;
    drawAll();
    renderPanel();
  };
}
// Anything marked data-pk="kind:i" (or "item:rt:i", "turn:k") opens its view.
// The page of all sessions keeps a summary of each call; its session's
// report, which the command line makes from the transcripts, holds its
// arguments and answer. A report or an export has no command to give.
export const REPORTS = !D.depth && !D.span;
// A session id goes into a command the user pastes into a shell: only one
// shaped as the agents write them.
export const reportCommand = (s) =>
  SESSION_ID.test(S[s].id) ? `coding-agent-timeline report --session ${S[s].id} --open` : "";
const reportBox = (s) =>
  !reportCommand(s)
    ? ""
    : `<div class="cmd"><div class="text mono">${esc(reportCommand(s))}</div><button class="btn" data-copy="${esc(reportCommand(s))}">Copy</button></div>` +
      `<p class="meta">Run it in this page's folder: it writes report-${esc(S[s].id)}.html, the session with each call's arguments and answer, and opens it.</p>`;
export async function copyText(t) {
  try {
    await navigator.clipboard.writeText(t);
    return true;
  } catch {}
  const ta = document.createElement("textarea");
  ta.value = t;
  ta.style.position = "fixed";
  ta.style.opacity = "0";
  document.body.appendChild(ta);
  ta.select();
  let ok = false;
  try {
    ok = document.execCommand("copy");
  } catch {}
  ta.remove();
  return ok;
}
function wireCopies() {
  pickView()
    .querySelectorAll<HTMLElement>("[data-copy]")
    .forEach(
      (b) =>
        (b.onclick = async () => {
          const ok = await copyText(b.dataset.copy);
          b.textContent = ok ? "Copied" : "Select it to copy";
          setTimeout(() => {
            b.textContent = "Copy";
          }, 1800);
        }),
    );
}
export function wirePicks() {
  wireCopies();
  pickView()
    .querySelectorAll<HTMLElement>("[data-pk]")
    .forEach(
      (el) =>
        (el.onclick = (e) => {
          if ((e.target as Element).closest("a")) return;
          const [k, a, b] = el.dataset.pk.split(":"),
            zoom = el.dataset.z ? true : "out";
          if (k === "turn") return select(+a, pEnd[+a] < view.a || P[+a].t > view.b);
          if (k === "item") return pick("item", +b, zoom, +a);
          pick(k, +a, zoom);
        }),
    );
}
