// The tooltip: what the pointer is on, over the timeline or Align's view,
// beside the pointer and inside the view. It renders, at once, what the
// code that shows it says of what the pointer is on, and reads its size as
// it renders, once for each content: following the pointer only moves it.
// What it says on the timeline is here; on Align's view, in `ui/align.tsx`.

import { Fragment, type ComponentChildren } from "preact";
import { env } from "../environment.ts";
import { render } from "./render.ts";
import { useLayoutEffect } from "preact/hooks";
import { signal, untracked } from "@preact/signals";
import {
  AG,
  AP,
  API_ERRORS,
  AREQ,
  COMPACTIONS,
  CTX_MAX,
  D,
  FC,
  FMSG,
  KINDS,
  P,
  REQ,
  REQ_TOP,
  estimatedReq,
  REQ_TOP_IS_MAX,
  RT,
  S,
  T0,
  agentCalls,
  agentEnd,
  agentName,
  agentPromptName,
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
  turnName,
  tells,
  UNTOLD,
  costOf,
} from "../data.ts";
import { apiReason, dateOf, dfFullSec, fmt, fmtDur, fmtIn, fmtN, fmtUsd, prNum } from "../format.ts";
import { state } from "../state.ts";
import { sessionName } from "../search.ts";
import { MAC, tip } from "../dom.ts";
import { agentLane, lanes, markedPrs, sessionLane, stepAt } from "../layout.ts";
import { markers, targetOf } from "../markers.ts";
import { anchorText, refOf, targetName } from "../refs.ts";
import { soloed } from "../lanes.ts";
import { groupNames } from "../draw.ts";
import { flushRenders } from "./flush.ts";

/** What the tooltip is on, what says what it is, and the count of the
 * contents shown so far, which keys this one. */
interface On<H> {
  h: H;
  say: (h: H) => ComponentChildren;
  n: number;
}
const on = signal<Readonly<On<any>> | null>(null);
let shown = 0;
// Where the pointer is, and the tooltip's size as it last rendered.
let px = 0,
  py = 0,
  w = 0,
  ht = 0;

function place() {
  const at = env.point(px, py, tip);
  let x = at.x + 14,
    y = at.y + 14;
  if (x + w > at.right - 8) x = at.x - w - 14;
  if (y + ht > at.bottom - 8) y = at.y - ht - 14;
  tip.style.left = Math.max(at.left + 8, x) + "px";
  tip.style.top = Math.max(at.top + 8, y) + "px";
}

// What it says follows what the pointer is on, given anew at each change,
// and not the signals it reads: by a change to those, what the pointer was
// on may be gone, as a marker deleted. Each content renders afresh, not over
// the one before: text kept from it, moved with the tooltip by a fraction of
// a pixel, can keep the antialiasing of where it was.
function Tip() {
  const now = on.value;
  // A new content: its size.
  useLayoutEffect(() => {
    if (!now) return;
    tip.hidden = false;
    const r = tip.getBoundingClientRect();
    w = env.standalone ? r.width : tip.offsetWidth;
    ht = env.standalone ? r.height : tip.offsetHeight;
    place();
  });
  return now ? <Fragment key={now.n}>{untracked(() => now.say(now.h))}</Fragment> : null;
}

/** Puts the tooltip, hidden, in its place in the page. */
export function mountTip() {
  render(<Tip />, tip);
}

/** Shows the tooltip at the pointer of `e`, saying what `say` says of `h`:
 * it renders before this returns. */
export function showTip<H>(say: (h: H) => ComponentChildren, h: H, e: { clientX: number; clientY: number }) {
  px = e.clientX;
  py = e.clientY;
  on.value = Object.freeze({ h, say, n: ++shown });
  flushRenders();
}

/** Moves the tooltip to the pointer of `e`, saying what it said. */
export function placeTip(e: { clientX: number; clientY: number }) {
  px = e.clientX;
  py = e.clientY;
  place();
}

/** Hides the tooltip. */
export function hideTip() {
  tip.hidden = true;
  on.value = null;
}
env.onLeave(hideTip);

// ---- On the timeline ------------------------------------------------------------
const clip = (s: string, n: number) => s.slice(0, n) + (s.length > n ? "…" : "");
// What a turn was told, or why it shows not, and what it answered.
const told = (x: string | undefined) =>
  x ? clip(x, 280) : leftOut("prompts") ? <span class="k">Text left out of this export</span> : null;
const answer = (a: string | undefined) =>
  a ? (
    <>
      <div class="k" style={{ marginTop: "4px" }}>
        Answer
      </div>
      <div>{clip(a, 200)}</div>
    </>
  ) : null;
// What the agent wrote at a message's tick: its answer, or its messages of
// that second.
const saidAt = (p, h) =>
  h.ans
    ? p.a || ""
    : (p.mx || [])
        .filter((m) => m[0] === h.off)
        .map((m) => m[1])
        .join("\n\n");
// A lane's activity in view against its group's busiest, which the bar
// along its lane header's foot draws.
const meter = (L, what: string) =>
  L && L.busy != null ? (
    <div class="k">
      {`${counted(L.busy, what)} in view${L.meter < 1 ? `, against ${Math.round(L.busy / L.meter).toLocaleString()} for the busiest` : ", the busiest of its group"}`}
    </div>
  ) : null;

function call(i: number) {
  const f = cF[i],
    items = RT.map((t) => {
      const m = t.callItem[i],
        how = t.how[t.callHow[i]];
      return m < 0 ? "" : ` · ${t.one} ${t.items[m].n}${how ? ` (${how})` : ""}`;
    }).join("");
  return (
    <>
      <b>{D.tools[cT[i]]}</b> <span class="k">{`· ${KINDS[cK[i]].n}${f & 1 ? " · subagent" : ""}`}</span>
      {D.details[cDe[i]] ? <div class="mono">{D.details[cDe[i]]}</div> : null}
      <div class="k">{`${dfFullSec.format(dateOf(cS[i]))} · ${f & 4 ? "no result" : fmtDur(cD[i])}${items}`}</div>
      {f & 2 ? (
        <>
          <div style={{ color: "var(--critical)" }}>{`✕ ${cFail[i] >= 0 ? FC[fCls[cFail[i]]] : "Error"}`}</div>
          {cFail[i] >= 0 && <div class="mono">{FMSG[fMsg[cFail[i]]].replace(/^<tool_use_error>/, "")}</div>}
        </>
      ) : null}
      <div class="k">{sessionName(cSe[i])}</div>
    </>
  );
}

// The calls a band shows under one: their tools, by how many each, and how
// many failed.
function others(list: number[]) {
  const by = new Map<string, number>();
  for (const i of list) by.set(D.tools[cT[i]], (by.get(D.tools[cT[i]]) ?? 0) + 1);
  const failed = list.filter((i) => cF[i] & 2).length;
  return (
    [...by].map(([tool, n]) => (n > 1 ? `${tool} ×${n}` : tool)).join(", ") +
    (failed ? ` · ${counted(failed, "failed", "failed")}` : "")
  );
}

function solo(h) {
  const [one, many] = groupNames(h.g);
  if (h.key == null)
    return (
      <>
        <b>{`Show all the ${many} again`}</b>
        <div class="k">Only the ones soloed show now.</div>
      </>
    );
  const set = state.solo[h.g],
    mine = soloed(h.g) && set.has(h.key),
    add = `${MAC ? "⌘" : "Ctrl"}-click`,
    alt = MAC ? "⌥" : "Alt";
  return (
    <>
      {mine && set.size === 1 ? (
        <>
          <b>{`Show all the ${many} again`}</b>
          <div class="k">{`${add} another to add it.`}</div>
        </>
      ) : mine ? (
        <>
          <b>Solo</b> <span class="k">{`· only this ${one}`}</span>
          <div class="k">{`${add} to take it out.`}</div>
        </>
      ) : (
        <>
          <b>Solo</b> <span class="k">{`· only this ${one} among the ${many}`}</span>
          <div class="k">{`${add} to add one, ⇧-click for the ones from the last clicked; hold the key to see the others.`}</div>
        </>
      )}
      <div class="k">
        {state.soloSafe.has(h.key)
          ? `Solo safe: no solo hides it. ${alt}-click to undo.`
          : `${alt}-click: solo safe, no solo in its group hides it.`}
      </div>
    </>
  );
}

function step(h) {
  const G = lanes.find((L) => L.type === "group" && L.key === h.key),
    t = RT.find((t) => t.key === h.key);
  const many = h.key === "repos" ? ["repositories", "repository"] : t ? [t.many, t.one] : ["sessions", "session"];
  if (!G || !(h.d > 0 ? G.more : G.less))
    return <span class="k">{h.d > 0 ? "Fully expanded" : "Fully collapsed"}</span>;
  const shut = state.shut.has(h.key),
    each = !shut && state.open[h.key];
  const what =
    h.d > 0
      ? shut
        ? `one lane for all the ${many[0]}`
        : !each
          ? `a lane for each ${many[1]}`
          : "each session's subagents in rows of their own"
      : G.open
        ? "the sessions without their subagents' rows"
        : each
          ? `one lane for all the ${many[0]}`
          : `no lane for the ${many[0]}, only this group header`;
  return (
    <>
      <b>{h.d > 0 ? "Expand" : "Collapse"}</b> <span class="k">{`· ${what}`}</span>
    </>
  );
}

/** A request's cost in dollars, to a tenth of a cent or finer. */
const usd = (c) => (c >= 1 ? fmtUsd(c) : "$" + c.toFixed(c < 0.01 ? 4 : 3));

/** What the tooltip says of what the pointer is on over the timeline, the
 * target `hit` found. */
export function timelineTip(h): ComponentChildren {
  switch (h.kind) {
    case "ctx": {
      const p = P[h.k];
      return (
        <>
          <b>{`${p.cx.toLocaleString()} tokens of context`}</b> <span class="k">{`· ${fmt(p.t)}`}</span>
          <div class="k">{`This turn's largest request; the page's largest is ${CTX_MAX.toLocaleString()}.`}</div>
          <div class="k">{sessionName(p.s)}</div>
        </>
      );
    }
    case "actx": {
      const p = AP[h.j];
      return (
        <>
          <b>{`${p.cx.toLocaleString()} tokens of context`}</b> <span class="k">{`· ${fmt(p.t)}`}</span>
          <div class="k">{`This subagent's largest request until its next prompt; the page's largest is ${CTX_MAX.toLocaleString()}.`}</div>
          <div class="k">{agentName(p.g)}</div>
        </>
      );
    }
    case "req":
    case "areq": {
      const r = (h.kind === "req" ? REQ : AREQ)[h.j],
        m = h.m,
        n = (x) => x.toLocaleString();
      const said = {
        cost: r[7] === null ? "Cost unknown: its model has no known price" : `${usd(r[7])} at API list prices`,
        input: `${n(r[3] + r[5] + r[6])} tokens of input: ${n(r[5])} read from the cache, ${n(r[6])} written to it, ${n(r[3])} new`,
        output: `${n(r[4])} tokens of output`,
      };
      return (
        <>
          <b>{said[m]}</b> <span class="k">{`· ${fmt(r[0])}`}</span>
          {["cost", "input", "output"]
            .filter((k) => k !== m)
            .map((k) => (
              <div class="k" key={k}>
                {said[k]}
              </div>
            ))}
          {estimatedReq(r, h.kind === "areq") ? (
            <div class="k">Estimated: a compaction's request, which its transcript does not count.</div>
          ) : null}
          <div class="k">{`The row's top is ${m === "cost" ? usd(REQ_TOP.cost) : n(REQ_TOP[m]) + " tokens"}${REQ_TOP_IS_MAX[m] ? ", the page's largest request." : `: one request in 100 on the page ${{ cost: "costs", input: "sends", output: "writes" }[m]} more.`}`}</div>
          <div class="k">{h.kind === "req" ? sessionName(r[1]) : agentName(r[1])}</div>
        </>
      );
    }
    case "edge":
      return (
        <>
          <b>Drag for taller or shorter rows</b>
          <div class="k">This session's only; double-click to give it the size of the others.</div>
        </>
      );
    case "marker": {
      const m = markers.value[h.m],
        t = targetOf(m);
      return (
        <>
          <b>{m.n}</b> <span class="k">{`· marker ${h.m + 1}`}</span>
          <div class="k">{dfFullSec.format(dateOf(m.t - T0))}</div>
          {t ? (
            <div>{`On ${targetName(t)}`}</div>
          ) : m.at ? (
            <div class="k">{`Its element, ${anchorText(m.at)}, is not on this page: it marks the time only.`}</div>
          ) : null}
          {m.c ? <div class="comment">{m.c}</div> : null}
          <div class="k">
            {t ? "Click to centre the view on it and open its element" : "Click to centre the view on it"}; “,” and “.”
            go from one to the next. Shift-click to delete.
          </div>
        </>
      );
    }
    case "call":
      return (
        <>
          {call(h.i)}
          {h.more ? <div class="k">{`${counted(h.more.length, "other call")} here: ${others(h.more)}`}</div> : null}
        </>
      );
    case "kinds":
      return h.one ? (
        <>
          <b>Its calls by kind</b>
          <div class="k">A row for each kind, in this lane only; the others keep their band.</div>
        </>
      ) : (
        <>
          <b>Its calls in one band</b>
          <div class="k">As the other lanes show theirs while the page is compact.</div>
        </>
      );
    case "compaction": {
      const [t, s, asked, before, cost, estimated] = COMPACTIONS[h.i];
      return (
        <>
          <b>Context compacted</b>{" "}
          <span class="k">{`· ${asked === null ? "" : asked ? "asked for · " : "automatic · "}${dfFullSec.format(dateOf(t))}`}</span>
          {before ? <div class="k">{`${fmtN(before)} tokens before it`}</div> : null}
          {cost !== undefined ? (
            <div class="k">{`Its summary: ${cost === null ? "cost unknown" : `${usd(cost)} at API list prices`}${estimated ? ", estimated" : ""}`}</div>
          ) : null}
          <div class="k">{sessionName(s)}</div>
        </>
      );
    }
    case "apiError": {
      const [t, s, attempt, retries, reason] = API_ERRORS[h.i];
      return (
        <>
          <b>API error</b> <span class="k">{`· ${apiReason(reason)} · ${dfFullSec.format(dateOf(t))}`}</span>
          {attempt ? <div class="k">{`attempt ${attempt}${retries ? ` of ${retries} retries` : ""}`}</div> : null}
          <div class="k">{sessionName(s)}</div>
        </>
      );
    }
    case "prompt": {
      const p = P[h.i];
      return (
        <>
          <b>{turnName(p)}</b> <span class="k">{`· ${fmt(p.t)}`}</span>
          <div>{told(p.x)}</div>
          {answer(p.a)}
          <div class="k">
            {`${counted(pCalls[h.i].length, "tool call")} · ${fmtDur(pEnd[h.i] - p.t)}${pErr[h.i] ? ` · ${counted(pErr[h.i], "error")}` : ""} · click for the turn`}
          </div>
        </>
      );
    }
    case "msg":
    case "amsg": {
      const sub = h.kind === "amsg",
        p = sub ? AP[h.k] : P[h.k],
        said = saidAt(p, h);
      return (
        <>
          <b>{h.ans ? (sub ? "Subagent's answer" : "Answer") : sub ? "Subagent message" : "Agent message"}</b>{" "}
          <span class="k">{`· ${dfFullSec.format(dateOf(p.t + h.off))}`}</span>
          <div>
            {said ? (
              clip(said, 280)
            ) : (
              <span class="k">
                {leftOut("answers") ? "Text left out of this export" : "No text in this data: build it again"}
              </span>
            )}
          </div>
          <div class="k">click for its turn</div>
        </>
      );
    }
    case "aprompt": {
      const p = AP[h.i];
      return (
        <>
          <b>{agentPromptName(p)}</b> <span class="k">{`· ${agentName(p.g)} · ${fmt(p.t)}`}</span>
          <div>{told(p.x)}</div>
          {answer(p.a)}
          <div class="k">{`${counted(apCalls[h.i].length, "tool call")} · ${fmtDur(apEnd[h.i] - p.t)} · click for its turn`}</div>
        </>
      );
    }
    case "commit": {
      const c = D.commits[h.i];
      return (
        <>
          <b>{c[3]}</b>
          <div class="k mono">{`${repoNames[c[1]]} ${String(c[2]).slice(0, 8)}`}</div>
          <div class="k">
            {`${fmt(c[0])}${c[6] != null ? " · rewritten " + fmt(c[6]) : ""}${c[4] >= 0 ? " · " + sessionName(c[4]) + (c[7] === "time" ? " (by time)" : "") : " · no session found"}`}
          </div>
        </>
      );
    }
    case "pr": {
      const p = D.prs[h.i];
      return (
        <>
          <b>{`${p.r}${prNum(p)}`}</b>
          {` ${p.x}`}
          <div class="k">
            {`opened ${fmt(p.a)}${p.m != null ? " · merged " + fmt(p.m) : p.c != null ? " · closed " + fmt(p.c) : " · open"}${p.gl ? "" : ` · +${p.ad} −${p.de}`}`}
          </div>
          {p.s >= 0 ? <div class="k">{sessionName(p.s) + (p.by === "time" ? " (by time)" : "")}</div> : null}
        </>
      );
    }
    case "release": {
      const r = D.releases[h.i];
      return (
        <>
          <b>{`${r.r} ${r.g}`}</b>
          <div class="k">{`${fmt(r.t)}${r.by ? " · " + r.by : ""}`}</div>
        </>
      );
    }
    case "item": {
      const t = RT[h.rt],
        im = t.items[h.i];
      return (
        <>
          <b>{im.n}</b> <span class="k">{`· ${D.projects[im.p]}`}</span>
          <div class="k">{`first ${fmtIn(im.c)}${im.d != null ? " · deleted " + fmt(im.d) : " · last call " + fmtIn(im.l)}`}</div>
          <div class="k">
            {`${counted(t.itemCalls[h.i].length, "call")} · ran ${times(im.r.length)}, ${fmtDur(im.r.reduce((s, r) => s + r[1] - r[0], 0))} in all${im.r.some((r) => r[2]) ? " (last run still open)" : ""}`}
          </div>
          {meter(
            lanes.find((L) => L.type === "item" && L.rt === h.rt && L.i === h.i),
            "call",
          )}
        </>
      );
    }
    case "selPr":
      return (
        <>
          <b>The selected turn's pull requests</b>
          {h.list.map((i) => {
            const p = D.prs[i];
            return (
              <div class="k" key={i}>
                {`${p.r.split("/")[1]}${prNum(p)} ${p.x.slice(0, 60)} · ${p.m != null ? "merged " + fmt(p.m) : p.c != null ? "closed " + fmt(p.c) : "open"}`}
              </div>
            );
          })}
        </>
      );
    case "prOpen": {
      const open = markedPrs.filter((p) => p.a <= h.t && (p.m ?? p.c ?? nowRel) > h.t);
      return (
        <>
          <b>{`${counted(open.length, "pull request")} open`}</b> <span class="k">{`· ${fmt(h.t)}`}</span>
          {open.slice(0, 6).map((p) => (
            <div class="k" key={p.r + prNum(p)}>{`${p.r.split("/")[1]}${prNum(p)} ${p.x.slice(0, 60)}`}</div>
          ))}
          {open.length > 6 ? <div class="k">{`and ${open.length - 6} more; open the group to see each`}</div> : null}
        </>
      );
    }
    case "running": {
      const t = RT[h.rt],
        n = stepAt(t.running, h.t);
      return (
        <>
          <b>{`${n} ${n === 1 ? t.one : t.many} running`}</b>
          <div class="k">{fmt(h.t)}</div>
          <div class="k">{`Open the group to see each ${t.one}.`}</div>
        </>
      );
    }
    case "solo":
      return solo(h);
    case "copyRef":
      return state.copied === h.s ? (
        <>
          <b>Copied</b>
          <div class="mono">{refOf({ k: "session", i: h.s })!.ref}</div>
          <div class="k">An agent opens the session by it, with the timeline's tools.</div>
        </>
      ) : (
        <>
          <b>Copy the session's reference</b>
          <div class="k">Paste it to an agent, or in the search box to open it here.</div>
        </>
      );
    case "hide":
      return (
        <>
          <b>Hide this lane</b>
          <div class="k">It leaves the counts too. Bring it back from “Hidden” at the top.</div>
        </>
      );
    case "group": {
      const shut = state.shut.has(h.key);
      return (
        <>
          <b>{shut ? "Expand" : "Collapse"}</b> <span class="k">{`this group${shut ? "" : " to its header"}`}</span>
        </>
      );
    }
    case "step":
      return step(h);
    case "subs": {
      const L = lanes[sessionLane[h.s]];
      return (
        <>
          <b>{`${L.open ? "Close" : "Open"} its subagents' rows`}</b>
          <div class="k">
            {`${counted(L.agents.length, "subagent")} in view${L.open ? "" : ", each in a row of its own, their calls out of the session's rows"}`}
          </div>
        </>
      );
    }
    case "agent": {
      const g = h.a,
        cs = agentCalls[g];
      return (
        <>
          <b>{agentName(g)}</b> <span class="k">{`· subagent of ${sessionName(AG[g][0])}`}</span>
          <div class="k">{`${fmt(cS[cs[0]])} – ${fmt(agentEnd[g])} · ${counted(cs.length, "call")}`}</div>
          {meter(lanes[agentLane[g]], "call")}
          {AG[g][1] >= 0 ? <div class="k">click for the call that started it</div> : null}
        </>
      );
    }
    case "sessionAll":
      return (
        <>
          <b>All sessions</b> <span class="k">{`· ${counted(h.n, "session")} in view`}</span>
          <div class="k">Their prompts and calls over each other's. The group's + gives each a lane.</div>
        </>
      );
    case "session": {
      const s = S[h.s],
        ps = sessPrompts[h.s];
      return (
        <>
          <b>{sessionName(h.s)}</b>
          <div class="k">{`${D.projects[s.p]}${s.entry && " · " + s.entry} · ${s.id}`}</div>
          <div class="k">{`${fmt(s.a)} – ${fmt(s.b)}`}</div>
          {s.f != null ? <div class="k">{`Branched from ${sessionName(s.f)} · ${fmtIn(s.ft)}`}</div> : null}
          <div class="k">{`${counted(ps.filter((i) => P[i].k < 3).length, "prompt")} · ${tells(h.s, "call") ? counted(sessCalls[h.s].length, "tool call") : `tool calls ${UNTOLD}`}`}</div>
          <div class="k">
            {"At API prices: " +
              costOf(
                h.s,
                ps.reduce((sum, i) => sum + (P[i].c || 0), 0),
              )}
          </div>
          {meter(lanes[sessionLane[h.s]], "call")}
          <div class="k">{`Drag its lower edge, or ${MAC ? "⌥" : "Alt"}-scroll here, for taller rows; right-click for a colour.`}</div>
        </>
      );
    }
  }
  return null;
}
