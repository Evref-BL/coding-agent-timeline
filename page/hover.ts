// The tooltip, and what a click on the timeline selects.

import {
  AG,
  AP,
  API_ERRORS,
  API_ERROR_TURN,
  COMPACTIONS,
  COMPACTION_TURN,
  D,
  FC,
  FMSG,
  KINDS,
  P,
  PROMPT_KINDS,
  RT,
  S,
  T0,
  agentCalls,
  agentEnd,
  agentName,
  apCalls,
  apEnd,
  cD,
  cDe,
  cF,
  cFail,
  cK,
  cS,
  cSe,
  cT,
  counted,
  fCls,
  fMsg,
  leftOut,
  nowRel,
  pCalls,
  pEnd,
  pErr,
  repoNames,
  sessCalls,
  sessPrompts,
  times,
} from "./data.ts";
import { dateOf, dfFullSec, esc, fmt, fmtDur, fmtIn, fmtN, fmtUsd, prNum } from "./format.ts";
import { state, toggled, view } from "./state.ts";
import { sessionName } from "./search.ts";
import { MAC, tip, tl, wrap } from "./dom.ts";
import { CTX_MAX } from "./controls.ts";
import { lanes, markedPrs, relayout, sessionLane, stepAt } from "./layout.ts";
import { markers } from "./markers.ts";
import { placePlayhead, setPlayT } from "./playback.ts";
import { laneKey, soloClick } from "./lanes.ts";
import { draw, drawAll, frames, meterLine, soloHtml, stepGroup, stepHtml, stepOk, toggleGroup } from "./draw.ts";
import { setView, siblingsOf } from "./pointer.ts";
import { cardEnd, hit, laneAt } from "./hit.ts";
import { renderPanel } from "./panel.ts";
import { copyText, pick, reportCommand } from "./picks.ts";
import { setHidden } from "./stats.ts";

export function hideTip() {
  tip.hidden = true;
}
// The tooltip's size is read once per content; following the pointer only
// moves it.
let tipW = 0,
  tipH = 0;
export function showTip(html, e) {
  tip.innerHTML = html;
  tip.hidden = false;
  const r = tip.getBoundingClientRect();
  tipW = r.width;
  tipH = r.height;
  placeTip(e);
}
function placeTip(e) {
  let x = e.clientX + 14,
    y = e.clientY + 14;
  if (x + tipW > innerWidth - 8) x = e.clientX - tipW - 14;
  if (y + tipH > innerHeight - 8) y = e.clientY - tipH - 14;
  tip.style.left = Math.max(8, x) + "px";
  tip.style.top = Math.max(8, y) + "px";
}
function callHtml(i) {
  const f = cF[i],
    items = RT.map((t) => {
      const m = t.callItem[i],
        how = t.how[t.callHow[i]];
      return m < 0 ? "" : ` · ${esc(t.one)} ${esc(t.items[m].n)}${how ? ` (${esc(how)})` : ""}`;
    }).join("");
  return (
    `<b>${esc(D.tools[cT[i]])}</b> <span class="k">· ${esc(KINDS[cK[i]].n)}${f & 1 ? " · subagent" : ""}</span>` +
    (D.details[cDe[i]] ? `<div class="mono">${esc(D.details[cDe[i]])}</div>` : "") +
    `<div class="k">${dfFullSec.format(dateOf(cS[i]))} · ${f & 4 ? "no result" : fmtDur(cD[i])}${items}</div>` +
    (f & 2
      ? `<div style="color:var(--critical)">✕ ${cFail[i] >= 0 ? esc(FC[fCls[cFail[i]]]) : "Error"}</div>` +
        (cFail[i] >= 0 ? `<div class="mono">${esc(FMSG[fMsg[cFail[i]]].replace(/^<tool_use_error>/, ""))}</div>` : "")
      : "") +
    `<div class="k">${esc(sessionName(cSe[i]))}</div>`
  );
}
function compactionHtml(j) {
  const [t, s, asked, before] = COMPACTIONS[j];
  return (
    `<b>Context compacted</b> <span class="k">· ${asked ? "asked for" : "automatic"} · ${dfFullSec.format(dateOf(t))}</span>` +
    (before ? `<div class="k">${fmtN(before)} tokens before it</div>` : "") +
    `<div class="k">${esc(sessionName(s))}</div>`
  );
}
function apiErrorHtml(j) {
  const [t, s, attempt, retries, reason] = API_ERRORS[j];
  return (
    `<b>API error</b> <span class="k">· ${esc(apiReason(reason))} · ${dfFullSec.format(dateOf(t))}</span>` +
    (attempt ? `<div class="k">attempt ${esc(attempt)}${retries ? ` of ${esc(retries)} retries` : ""}</div>` : "") +
    `<div class="k">${esc(sessionName(s))}</div>`
  );
}
// What the agent wrote at a message's tick: its answer, or its messages of
// that second.
const saidAt = (p, h) =>
  h.ans
    ? p.a || ""
    : (p.mx || [])
        .filter((m) => m[0] === h.off)
        .map((m) => m[1])
        .join("\n\n");
// An API error's reason: its HTTP status, or the connection's error code.
export const apiReason = (r) => (/^\d{3}$/.test(r) ? "HTTP " + r : r === "error" ? "no reason given" : r);
// What the pointer was on when the timeline was last drawn for it: a move
// that stays on the same thing, with nothing drawn since, draws nothing and
// only moves the tooltip.
let hoverWas = { key: null, frame: -1 };
// A message's distance to the pointer changes at each move; its message does
// not.
const hoverKey = (h) =>
  state.gut +
  "|" +
  state.copied +
  "|" +
  (h
    ? JSON.stringify(h.kind === "msg" || h.kind === "amsg" ? { ...h, d: 0 } : h, (k, v) => (k === "L" ? undefined : v))
    : "");
export function hover(e) {
  const at = laneAt(e.offsetY),
    got = at && e.offsetX < cardEnd(at.L) ? at : null;
  state.gut = got && laneKey(got.L) ? lanes.indexOf(got.L) : -1;
  const h = hit(e),
    key = hoverKey(h);
  state.hover = h;
  if (key === hoverWas.key && frames === hoverWas.frame) {
    if (!tip.hidden) placeTip(e);
    return;
  }
  draw();
  hoverWas = { key, frame: frames };
  if (!(h && h.kind === "report")) state.copied = -1;
  const grab =
    state.gut >= 0 &&
    !(h && ["hide", "solo", "report", "step", "subs", "edge"].includes(h.kind)) &&
    siblingsOf(state.gut);
  if (!h) {
    hideTip();
    tl.style.cursor = grab ? "grab" : "";
    return;
  }
  tl.style.cursor = h.kind === "edge" ? "ns-resize" : grab ? "grab" : h.kind === "step" && !stepOk(h) ? "" : "pointer";
  let html = "";
  if (h.kind === "ctx") {
    const p = P[h.k];
    html = `<b>${esc(p.cx.toLocaleString())} tokens of context</b> <span class="k">· ${fmt(p.t)}</span><div class="k">This turn's largest request; the page's largest is ${CTX_MAX.toLocaleString()}.</div><div class="k">${esc(sessionName(p.s))}</div>`;
  } else if (h.kind === "axis") html = `<b>Put the playhead here</b><div class="k">Space plays from it.</div>`;
  else if (h.kind === "edge")
    html = `<b>Drag for taller or shorter rows</b><div class="k">This session's only; double-click to give it the size of the others.</div>`;
  else if (h.kind === "marker") {
    const m = markers.value[h.m];
    html = `<b>${esc(m.n)}</b> <span class="k">· marker ${h.m + 1}</span><div class="k">${esc(dfFullSec.format(dateOf(m.t - T0)))}</div><div class="k">Click to centre the view on it; “,” and “.” go from one to the next. Locations, at the top, renames or deletes it.</div>`;
  } else if (h.kind === "call") html = callHtml(h.i);
  else if (h.kind === "compaction") html = compactionHtml(h.i);
  else if (h.kind === "apiError") html = apiErrorHtml(h.i);
  else if (h.kind === "prompt") {
    const p = P[h.i],
      n = pCalls[h.i].length;
    html =
      `<b>${PROMPT_KINDS[p.k]}</b> <span class="k">· ${fmt(p.t)}</span><div>${p.x ? esc(p.x.slice(0, 280)) + (p.x.length > 280 ? "…" : "") : leftOut("prompts") ? `<span class="k">Text left out of this export</span>` : ""}</div>` +
      (p.a
        ? `<div class="k" style="margin-top:4px">Answer</div><div>${esc(p.a.slice(0, 200)) + (p.a.length > 200 ? "…" : "")}</div>`
        : "") +
      `<div class="k">${counted(n, "tool call")} · ${fmtDur(pEnd[h.i] - p.t)}${pErr[h.i] ? ` · ${counted(pErr[h.i], "error")}` : ""} · click for the turn</div>`;
  } else if (h.kind === "msg" || h.kind === "amsg") {
    const sub = h.kind === "amsg",
      p = sub ? AP[h.k] : P[h.k],
      said = saidAt(p, h);
    html =
      `<b>${h.ans ? (sub ? "Subagent's answer" : "Answer") : sub ? "Subagent message" : "Agent message"}</b> <span class="k">· ${dfFullSec.format(dateOf(p.t + h.off))}</span>` +
      `<div>${said ? esc(said.slice(0, 280)) + (said.length > 280 ? "…" : "") : `<span class="k">${leftOut("answers") ? "Text left out of this export" : "No text in this data: build it again"}</span>`}</div>` +
      `<div class="k">click for its turn</div>`;
  } else if (h.kind === "aprompt") {
    const p = AP[h.i],
      n = apCalls[h.i].length;
    html =
      `<b>Subagent prompt</b> <span class="k">· ${esc(agentName(p.g))} · ${fmt(p.t)}</span><div>${p.x ? esc(p.x.slice(0, 280)) + (p.x.length > 280 ? "…" : "") : leftOut("prompts") ? `<span class="k">Text left out of this export</span>` : ""}</div>` +
      (p.a
        ? `<div class="k" style="margin-top:4px">Answer</div><div>${esc(p.a.slice(0, 200)) + (p.a.length > 200 ? "…" : "")}</div>`
        : "") +
      `<div class="k">${counted(n, "tool call")} · ${fmtDur(apEnd[h.i] - p.t)} · click for its turn</div>`;
  } else if (h.kind === "commit") {
    const c = D.commits[h.i];
    html = `<b>${esc(c[3])}</b><div class="k mono">${esc(repoNames[c[1]])} ${esc(String(c[2]).slice(0, 8))}</div><div class="k">${fmt(c[0])}${c[6] != null ? " · rewritten " + fmt(c[6]) : ""}${c[4] >= 0 ? " · " + esc(sessionName(c[4])) : " · no session found"}</div>`;
  } else if (h.kind === "pr") {
    const p = D.prs[h.i];
    html =
      `<b>${esc(p.r)}${esc(prNum(p))}</b> ${esc(p.x)}<div class="k">opened ${fmt(p.a)}${p.m != null ? " · merged " + fmt(p.m) : p.c != null ? " · closed " + fmt(p.c) : " · open"}${p.gl ? "" : ` · +${esc(p.ad)} −${esc(p.de)}`}</div>` +
      (p.s >= 0 ? `<div class="k">${esc(sessionName(p.s))}</div>` : "");
  } else if (h.kind === "release") {
    const r = D.releases[h.i];
    html = `<b>${esc(r.r)} ${esc(r.g)}</b><div class="k">${fmt(r.t)}${r.by ? " · " + esc(r.by) : ""}</div>`;
  } else if (h.kind === "item") {
    const t = RT[h.rt],
      im = t.items[h.i];
    html =
      `<b>${esc(im.n)}</b> <span class="k">· ${esc(D.projects[im.p])}</span><div class="k">first ${fmtIn(im.c)}${im.d != null ? " · deleted " + fmt(im.d) : " · last call " + fmtIn(im.l)}</div>` +
      `<div class="k">${counted(t.itemCalls[h.i].length, "call")} · ran ${times(im.r.length)}, ${fmtDur(im.r.reduce((s, r) => s + r[1] - r[0], 0))} in all${im.r.some((r) => r[2]) ? " (last run still open)" : ""}</div>` +
      meterLine(
        lanes.find((L) => L.type === "item" && L.rt === h.rt && L.i === h.i),
        "call",
      );
  } else if (h.kind === "selPr") {
    html =
      `<b>The selected turn's pull requests</b>` +
      h.list
        .map((i) => {
          const p = D.prs[i];
          return `<div class="k">${esc(p.r.split("/")[1])}${esc(prNum(p))} ${esc(p.x.slice(0, 60))} · ${p.m != null ? "merged " + fmt(p.m) : p.c != null ? "closed " + fmt(p.c) : "open"}</div>`;
        })
        .join("");
  } else if (h.kind === "prOpen") {
    const open = markedPrs.filter((p) => p.a <= h.t && (p.m ?? p.c ?? nowRel) > h.t);
    html =
      `<b>${counted(open.length, "pull request")} open</b> <span class="k">· ${fmt(h.t)}</span>` +
      open
        .slice(0, 6)
        .map((p) => `<div class="k">${esc(p.r.split("/")[1])}${esc(prNum(p))} ${esc(p.x.slice(0, 60))}</div>`)
        .join("") +
      (open.length > 6 ? `<div class="k">and ${open.length - 6} more; open the group to see each</div>` : "");
  } else if (h.kind === "running") {
    const t = RT[h.rt],
      n = stepAt(t.running, h.t);
    html = `<b>${n} ${esc(n === 1 ? t.one : t.many)} running</b><div class="k">${fmt(h.t)}</div><div class="k">Open the group to see each ${esc(t.one)}.</div>`;
  } else if (h.kind === "solo") {
    html = soloHtml(h);
  } else if (h.kind === "report") {
    html =
      state.copied === h.s
        ? `<b>Copied</b><div class="mono">${esc(reportCommand(h.s))}</div><div class="k">Run it in this page's folder: it makes the session's report and opens it.</div>`
        : `<b>Copy the command for its report</b><div class="k">The session with each call's arguments and answer, which this page leaves out.</div>`;
  } else if (h.kind === "hide") {
    html = `<b>Hide this lane</b><div class="k">It leaves the counts too. Bring it back from “Hidden” at the top.</div>`;
  } else if (h.kind === "group") {
    html = `<b>${state.shut.has(h.key) ? "Expand" : "Collapse"}</b> <span class="k">this group${state.shut.has(h.key) ? "" : " to its header"}</span>`;
  } else if (h.kind === "step") {
    html = stepHtml(h);
  } else if (h.kind === "subs") {
    const L = lanes[sessionLane[h.s]];
    html =
      `<b>${L.open ? "Close" : "Open"} its subagents' rows</b><div class="k">${counted(L.agents.length, "subagent")} in view` +
      `${L.open ? "" : ", each in a row of its own, their calls out of the session's rows"}</div>`;
  } else if (h.kind === "agent") {
    const g = h.a,
      cs = agentCalls[g];
    html =
      `<b>${esc(agentName(g))}</b> <span class="k">· subagent of ${esc(sessionName(AG[g][0]))}</span>` +
      `<div class="k">${fmt(cS[cs[0]])} – ${fmt(agentEnd[g])} · ${counted(cs.length, "call")}</div>` +
      (AG[g][1] >= 0 ? `<div class="k">click for the call that started it</div>` : "");
  } else if (h.kind === "sessionAll") {
    html = `<b>All sessions</b> <span class="k">· ${counted(h.n, "session")} in view</span><div class="k">Their prompts and calls over each other's. The group's + gives each a lane.</div>`;
  } else if (h.kind === "session") {
    const s = S[h.s];
    html =
      `<b>${esc(sessionName(h.s))}</b><div class="k">${esc(D.projects[s.p])} · ${esc(s.entry)} · ${esc(s.id)}</div><div class="k">${fmt(s.a)} – ${fmt(s.b)}</div>` +
      (s.f != null ? `<div class="k">Branched from ${esc(sessionName(s.f))} · ${fmtIn(s.ft)}</div>` : "") +
      `<div class="k">${counted(sessPrompts[h.s].filter((i) => P[i].k < 3).length, "prompt")} · ${counted(sessCalls[h.s].length, "tool call")}</div>` +
      `<div class="k">${fmtUsd(sessPrompts[h.s].reduce((sum, i) => sum + (P[i].c || 0), 0))} at API prices</div>` +
      meterLine(lanes[sessionLane[h.s]], "call") +
      `<div class="k">Drag its lower edge, or ${MAC ? "⌥" : "Alt"}-scroll here, for taller rows; right-click for a colour.</div>`;
  }
  showTip(html, e);
}
export function click(e) {
  const h = hit(e);
  if (!h) return;
  if (h.kind === "axis") {
    setPlayT(h.t);
    placePlayhead();
    return;
  }
  if (h.kind === "hide") {
    setHidden(h.key, true);
    return;
  }
  if (h.kind === "solo") {
    soloClick(h, e);
    return;
  }
  if (h.kind === "report") {
    state.copied = h.s;
    void copyText(reportCommand(h.s)).then((ok) => {
      if (!ok) {
        state.copied = -1;
        pick("session", h.s);
      }
    });
    return;
  }
  if (h.kind === "group") {
    toggleGroup(h.key);
    return;
  }
  if (h.kind === "step") {
    stepGroup(h.key, h.d);
    return;
  }
  if (h.kind === "subs") {
    const id = S[h.s].id;
    state.subs = toggled(state.subs, [id], !state.subs.has(id));
    relayout();
    return;
  }
  if (h.kind === "agent") {
    if (AG[h.a][1] >= 0) pick("call", AG[h.a][1]);
    return;
  }
  if (h.kind === "msg" || h.kind === "amsg") {
    state.msgSel = { kind: h.kind, k: h.k, off: h.off, ans: h.ans };
    state.msgScroll = true;
    if (h.kind === "msg") select(h.k);
    else pick("aprompt", h.k);
    return;
  }
  if (h.kind === "prompt") select(h.i);
  else if (h.kind === "compaction" || h.kind === "apiError") {
    const k = (h.kind === "compaction" ? COMPACTION_TURN : API_ERROR_TURN)[h.i];
    if (k >= 0) select(k);
  } else if (["call", "commit", "pr", "release", "aprompt"].includes(h.kind)) pick(h.kind, h.i);
  else if (h.kind === "session") pick("session", h.s);
  else if (h.kind === "item") pick("item", h.i, false, h.rt);
}
export function select(k, zoom?) {
  if (!(state.msgSel && state.msgSel.kind === "msg" && state.msgSel.k === k)) state.msgSel = null;
  state.sel = k;
  state.pick = null;
  if (zoom) {
    const p = P[k];
    setView(p.t, pEnd[k]);
    const ln = sessionLane[p.s];
    if (ln >= 0) wrap.scrollTop = Math.max(0, lanes[ln].y - 80);
  } else drawAll();
  renderPanel();
}
// A session's turns, whatever started them, and those your prompts started.
export function turnSteps(k) {
  const all = sessPrompts[P[k].s],
    mine = all.filter((i) => P[i].k < 3 || i === k);
  return { all, mine, at: all.indexOf(k), mi: mine.indexOf(k) };
}
export function stepPrompt(d, mine?) {
  const st = turnSteps(state.sel),
    ps = mine ? st.mine : st.all,
    j = (mine ? st.mi : st.at) + d;
  if (j >= 0 && j < ps.length) select(ps[j], !(P[ps[j]].t >= view.a && P[ps[j]].t <= view.b));
}
