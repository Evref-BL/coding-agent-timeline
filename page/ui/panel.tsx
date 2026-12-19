import { env } from "../environment.ts";
// The panel beside the timeline: what is in view, what a search found, the
// turn selected, or what a click picked, a commit, a call or a session.

import { Fragment, type ComponentChildren } from "preact";
import { ChangeButton, ChangedNote } from "./change.tsx";
import { render } from "./render.ts";
import {
  D,
  EVIDENCE,
  FAIL_TIPS,
  FC,
  FPAT,
  KINDS,
  N,
  NEXT,
  P,
  turnName,
  RT,
  S,
  cD,
  cDe,
  cF,
  cFail,
  cK,
  cNext,
  cS,
  cSe,
  cT,
  cap,
  commitsBy,
  counted,
  fCls,
  fPat,
  isLog,
  leftOut,
  nextMove,
  noun,
  numWord,
  pCalls,
  pCommits,
  pEnd,
  pErr,
  pKinds,
  pPrs,
  pSide,
  pOutcome,
  tOutcome,
  CHECKS,
  cRepeat,
  cSlow,
  cAnswer,
  prRepo,
  repoNames,
  repoOf,
  turnAP,
  work,
  UNTOLD,
  allUntold,
  tells,
  costOf,
} from "../data.ts";
import {
  COST_TIP,
  dateOf,
  dfDay,
  fmt,
  fmtDur,
  fmtN,
  fmtUsd,
  fmtWork,
  lowerBound,
  noPrice,
  prNum,
  priceTip,
  webUrl,
} from "../format.ts";
import { panel } from "../dom.ts";
import { SCOPES, failMatch, settled, state } from "../state.ts";
import { search, sessionName } from "../search.ts";
import { itemKey, repoKey, shownSession } from "../lanes.ts";
import { select, stepPrompt, turnSteps } from "../hover.ts";
import { pick } from "../picks.ts";
import { around, clearFails, closeTurn, goTo, pickFails, repoLastAt } from "../panel.ts";
import { Mixer } from "./mixer.tsx";
import {
  CHECK_RESULTS,
  OUTCOMES,
  OUTCOME_HELP,
  REPEAT_WITHIN,
  SLOW_ANSWER,
  SLOW_CALL,
  resultOfFlags,
  wallOf,
} from "../../lib/outcomes.ts";
import { typed } from "../controls.ts";
import { filterCount } from "../filter.ts";
import { looksLikeRef, parseRef } from "../refs.ts";
import { PickView } from "./picks.tsx";
import {
  AllFoundLanes,
  Answer,
  Calls,
  ClickRow,
  Fact,
  Files,
  KindBars,
  LaneSet,
  MarkButton,
  MarkersInView,
  MarkersOn,
  Messages,
  OpenRow,
  RefButton,
  RefShown,
  Section,
  Subagents,
  failMessage,
  keepFocus,
  openRow,
  pressable,
  workFacts,
} from "./parts.tsx";

// ---- In view ----------------------------------------------------------------
/** The failed calls in view, `failed`, of `calls` calls by tool `tools`: how
 * many, why, what came next, which tools, and the error messages that
 * repeat. Each can be picked: its calls are outlined on the timeline and
 * listed, each opening its turn. */
function Failures({
  failed,
  calls,
  tools,
  again,
}: {
  failed: number[];
  calls: number;
  tools: Map<number, number>;
  again: number[];
}) {
  if (!failed.length)
    return (
      <Section id="failed" title="Failed calls">
        <p class="meta">None in view.</p>
      </Section>
    );
  const byCls = new Map<number, number>(),
    byPat = new Map<number, number>(),
    byTool = new Map<number, number>(),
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
  const bar = (key: string, v: number, label: string, n: number, max: number, tip: string, color: string) => (
    <Fragment key={v}>
      <button
        class={q[key] === v ? "plain lbl pick on" : "plain lbl pick"}
        data-fs={`${key}:${v}`}
        title={tip || undefined}
        aria-pressed={q[key] === v}
        onClick={(e) => keepFocus(e.currentTarget, "same", () => pickFails({ [key]: v }))}
      >
        {label}
      </button>
      <div class="track">
        <div class="fill" style={{ width: `${(n / max) * 100}%`, background: color }} />
      </div>
      <span class="n">{n.toLocaleString()}</span>
    </Fragment>
  );
  const cls = [...byCls].sort((a, b) => b[1] - a[1]),
    cmax = Math.max(1, ...cls.map((x) => x[1]));
  const mmax = Math.max(1, ...moves.map((x) => x[0]));
  const tl = [...byTool].sort((a, b) => b[1] - a[1]).slice(0, 6);
  const pats = [...byPat].sort((a, b) => b[1] - a[1]).slice(0, 8);
  const patTool = (p: number) => {
    const t = new Map<number, number>();
    for (const i of failed) if (cFail[i] >= 0 && fPat[cFail[i]] === p) t.set(cT[i], (t.get(cT[i]) || 0) + 1);
    return [...t].sort((a, b) => b[1] - a[1])[0][0];
  };
  const rescued = moves.reduce((s, [, ok]) => s + ok, 0);
  const picked = state.fsel ? failed.filter(failMatch) : [],
    shown = picked.slice(-60).reverse();
  return (
    <>
      <Section id="failed" title="Failed calls">
        <div class="failhead">
          <b>{failed.length.toLocaleString()}</b>
          <span class="meta">{`of ${counted(calls, "call")} · ${((failed.length / Math.max(1, calls)) * 100).toFixed(1)}%`}</span>
        </div>
        <div class="bars wide" style={{ marginTop: "6px" }}>
          {cls.map(([c, n]) => bar("c", c, FC[c], n, cmax, FAIL_TIPS[FC[c]], "var(--critical)"))}
        </div>
      </Section>
      <Section
        id="next"
        title="After a failure"
        tip="What the main agent's next call in the same turn was, after each of its failed calls"
      >
        <div class="bars wide">
          {moves.map(([n, ok], m) =>
            n
              ? bar(
                  "n",
                  m,
                  NEXT[m],
                  n,
                  mmax,
                  m === 6 ? "No further call in the turn" : `${ok} of ${n} then succeeded`,
                  "var(--ink-3)",
                )
              : null,
          )}
        </div>
        <p class="meta">{`${counted(main, "failure")} of the main agent; ${rescued.toLocaleString()} ${noun(rescued, "was", "were")} followed by a call that succeeded.`}</p>
        {again[0] + again[1] ? (
          <p class="meta">{`Made again by any agent within ${REPEAT_WITHIN} of its calls, the same arguments: ${again[1].toLocaleString()} after an edit, ${again[0].toLocaleString()} with nothing edited between.`}</p>
        ) : null}
      </Section>
      <Section id="failtools" title="Failing most">
        <ul class="list">
          {tl.map(([t, n]) => (
            <ClickRow
              key={t}
              class={q.t === t ? "on" : undefined}
              data-fs={`t:${t}`}
              pressed={q.t === t}
              shows="same"
              press={() => pickFails({ t })}
            >
              <span class="what">{D.tools[t]}</span>
              <span
                class="when"
                style={{ marginLeft: "auto" }}
                title={`${n} of ${counted(tools.get(t), "call")} failed`}
              >{`${n.toLocaleString()} · ${Math.round((n / tools.get(t)) * 100)}%`}</span>
            </ClickRow>
          ))}
        </ul>
      </Section>
      <Section
        id="coming"
        title="Repeated failures"
        tip="Failed calls that gave the same error message, once names, paths and numbers are taken out of it"
      >
        <ul class="list">
          {pats.map(([p, n]) => (
            <ClickRow
              key={p}
              class={q.p === p ? "stack on" : "stack"}
              data-fs={`p:${p}`}
              pressed={q.p === p}
              shows="same"
              press={() => pickFails({ p })}
            >
              <span class="line">
                <span class="when">{`${n.toLocaleString()}×`}</span>
                <span class="what">{D.tools[patTool(p)]}</span>
                <span class="chip" style={{ marginLeft: "auto" }}>
                  {FC[fCls[failed.map((i) => cFail[i]).find((f) => f >= 0 && fPat[f] === p)]]}
                </span>
              </span>
              <span class="msg mono">{FPAT[p]}</span>
            </ClickRow>
          ))}
        </ul>
      </Section>
      {state.fsel && (
        <>
          <h3 id="fpicked">
            {counted(picked.length, "failed call") +
              (q.c != null
                ? `: ${FC[q.c]}`
                : q.p != null
                  ? " with the same message"
                  : q.t != null
                    ? ` of ${D.tools[q.t]}`
                    : `, then: ${NEXT[q.n]}`) +
              " "}
            <button class="btn link" id="fclear" onClick={(e) => keepFocus(e.currentTarget, "same", clearFails)}>
              clear
            </button>
          </h3>
          <p class="meta">
            {`Outlined on the timeline. Click one to open it.${picked.length > shown.length ? ` The latest ${shown.length} are listed.` : ""}`}
          </p>
          <ul class="list">
            {shown.map((i) => (
              <ClickRow key={i} class="stack" data-fc={i} shows="other" press={() => pick("call", i, true)}>
                <span class="line">
                  <span class="when">{fmt(cS[i])}</span>
                  <span class="what">
                    {D.tools[cT[i]] + " "}
                    <span class="meta">{sessionName(cSe[i])}</span>
                  </span>
                </span>
                {cFail[i] >= 0 && <span class="msg mono">{failMessage(cFail[i])}</span>}
              </ClickRow>
            ))}
          </ul>
        </>
      )}
    </>
  );
}

/** What a report found on the machine, each section its own: facts, or a
 * log. */
const Evidence = () => (
  <>
    {EVIDENCE.map((x, i) => (
      <Section key={i} id={`ev-${i}`} title={(x.source ? x.source + " · " : "") + x.title}>
        {isLog(x) ? (
          <div class="text mono">{x.text}</div>
        ) : (
          <div class="facts">
            {x.facts.map(([l, v], j) => (
              <Fact key={j} label={l}>
                {v}
              </Fact>
            ))}
          </div>
        )}
      </Section>
    ))}
    {leftOut("logs") && (
      <Section id="ev-logs" title="Logs">
        <p class="meta">The logs from the machine are left out of this report.</p>
      </Section>
    )}
  </>
);

const HowTo = () => (
  <Section id="howto" title="How to read it">
    <p class="meta">
      {`Each session is a lane: ▼ marks a prompt, a tick on its row each message the agent wrote (half its height, its whole height for its answer), and the ${numWord(KINDS.length)} thin rows below it are the tool calls it led to, one row per kind, as wide as the call took; a red line under a call marks a failure, a dashed line across the lane a compaction of the agent's context, and a red ring on the prompt row an error of the model's API. ` +
        `Click a prompt to open its turn, or a call, a commit, a pull request, a release, a session's name or ${((one) => (/^[aeiou]/i.test(one) ? "an " : "a ") + one)(RT.length ? RT[0].one : "resource")}'s to open it here. Drag or scroll sideways to move, ⌘-scroll or pinch to zoom, ⌥-scroll or ↕ for taller rows. Drag inside the range strip to move the range, an edge to resize it, or outside to choose a range; Home and End move it to either end. Drag a lane by its lane header to move it: ${["groups", "repositories", ...RT.map((t) => t.many), "and sessions with their branches"].join(", ")}; “Order” at the top sorts each group and puts lanes back. Point at a lane header and click its × to hide it; “Hidden” at the top brings it back.`}
    </p>
  </Section>
);

// The kinds of token a turn's cost is split by, in the order of its `ck`,
// with where each is in its `tk`.
const COST_KINDS: [label: string, tk: number][] = [
  ["Input", 0],
  ["Written to the cache", 3],
  ["Read from the cache", 2],
  ["Output", 1],
];

/** What the turns started in view would cost, by kind of token, and what
 * their subagents' requests cost of it; and how many of their requests were
 * on a model with no price, whose tokens count and whose cost is unknown. */
function Cost({ a, b, shown, models }: { a: number; b: number; shown: boolean[]; models: Iterable<string> }) {
  let cost = 0,
    sub = 0,
    requests = 0,
    unpriced = 0;
  const costs = [0, 0, 0, 0],
    tokens = [0, 0, 0, 0];
  // Of the output, the reasoning, where the hosts say.
  let reasoning = 0;
  for (const p of P)
    if (p.t >= a && p.t <= b && shown[p.s]) {
      cost += p.c || 0;
      sub += p.sc || 0;
      requests += p.tk?.[4] ?? 0;
      for (const [m, n] of Object.entries(p.mr ?? {})) if (noPrice(m)) unpriced += n;
      reasoning += p.tk?.[5] ?? 0;
      COST_KINDS.forEach(([, j], k) => {
        costs[k] += p.ck ? (p.ck as readonly number[])[k] : 0;
        tokens[k] += p.tk ? (p.tk as readonly number[])[j] : 0;
      });
    }
  const row = (label: string, value: string) => (
    <li key={label}>
      <span class="what">{label}</span>
      <span class="when" style={{ marginLeft: "auto" }}>
        {value}
      </span>
    </li>
  );
  return (
    <Section id="cost" title="Cost" tip={"What the turns started in view " + COST_TIP + priceTip(models)}>
      {requests ? (
        <ul class="list">
          {cost ? row("At API prices", fmtUsd(cost)) : null}
          {COST_KINDS.map(([label], k) =>
            tokens[k]
              ? row(label, cost ? `${fmtUsd(costs[k])} · ${fmtN(tokens[k])} tokens` : `${fmtN(tokens[k])} tokens`)
              : null,
          )}
          {reasoning ? row("Of the output, reasoning", `${fmtN(reasoning)} tokens`) : null}
          {unpriced ? row("No price known", `${fmtN(unpriced)} of ${fmtN(requests)} requests`) : null}
          {sub ? row("By subagents", `${fmtUsd(sub)} · ${Math.round((100 * sub) / cost)}%`) : null}
        </ul>
      ) : (
        <p class="meta">{allUntold((s) => shown[s], "usage") ? "Not recorded." : "None in view."}</p>
      )}
    </Section>
  );
}

/** What happened in the range in view once it settled: the agents' work,
 * what it cost, the calls by kind and tool, the lanes, the failures, and
 * what a report found on the machine. */
function InView() {
  if (filterCount.value?.kept === 0)
    return (
      <>
        <h2>In view</h2>
        <p class="meta">No session matches the filter.</p>
      </>
    );
  const { a, b } = settled.value;
  // Each session's once: what it reads, the render reads once, not per call.
  const shown = S.map((_, s) => shownSession(s)),
    isShown = (s: number) => shown[s];
  const counts = KINDS.map(() => 0),
    tools = new Map<number, number>(),
    toolTime = new Map<number, number>(),
    failed: number[] = [],
    again = [0, 0],
    checks = CHECKS.map(() => CHECK_RESULTS.map(() => 0)),
    slow = [0, 0],
    slowTools = new Map<number, number>(),
    answers = [0, 0],
    slowSpans: [number, number][] = [],
    answerSpans: [number, number][] = [];
  for (let i = lowerBound(cS, a, (v) => v); i < N && cS[i] <= b; i++) {
    if (!shown[cSe[i]]) continue;
    counts[cK[i]]++;
    tools.set(cT[i], (tools.get(cT[i]) || 0) + 1);
    toolTime.set(cT[i], (toolTime.get(cT[i]) || 0) + Math.min(cD[i], b - cS[i]));
    if (cF[i] & 2) failed.push(i);
    if (cRepeat[i]) again[2 - cRepeat[i]]++;
    // A check's kind by its index in the data's checkKinds; a check the
    // person declined did not run.
    const result = resultOfFlags(cF[i]);
    if (result && !(cFail[i] >= 0 && FC[fCls[cFail[i]]] === "declined"))
      checks[(cF[i] >> 6) & 3][CHECK_RESULTS.indexOf(result)]++;
    if (cSlow[i]) {
      slow[0]++;
      slowSpans.push([cS[i], cS[i] + cSlow[i]]);
      slowTools.set(cT[i], (slowTools.get(cT[i]) || 0) + cSlow[i]);
    }
    if (cAnswer[i]) {
      answers[0]++;
      answerSpans.push([cS[i] - cAnswer[i], cS[i]]);
    }
  }
  // Each moment once: calls made at once and subagents overlap.
  slow[1] = wallOf(slowSpans);
  answers[1] = wallOf(answerSpans);
  const calls = counts.reduce((x, y) => x + y, 0);
  // The person's turns with calls that started in view, as compare counts
  // them, where the host records the calls' results.
  const outcomes = OUTCOMES.map(() => 0);
  P.forEach((p, k) => {
    const o = tOutcome[k];
    if (o && p.t >= a && p.t <= b && shown[p.s] && tells(p.s, "call", "result", "result.outcome"))
      outcomes[OUTCOMES.indexOf(o)]++;
  });
  const top = [...tools].sort((x, y) => y[1] - x[1]).slice(0, 12);
  const w = work(a, b, isShown);
  return (
    <>
      <h2>In view</h2>
      <p class="meta">{`${fmt(a)} – ${fmt(b)}`}</p>
      <MarkersInView />
      <Section id="work" title="Agent work">
        {w.span || w.turns || w.errors.length ? (
          <div class="facts">{workFacts(w, isShown)}</div>
        ) : (
          <p class="meta">None in view.</p>
        )}
      </Section>
      <Cost a={a} b={b} shown={shown} models={w.models.keys()} />
      {!allUntold(isShown, "call") && (
        <Section id="kinds" title="Tool calls by kind">
          <KindBars counts={counts} />
        </Section>
      )}
      <Section id="tools" title="Most used tools" tip="Each tool's calls, and the time they took, subagents' included">
        <ul class="list">
          {top.map(([t, n]) => (
            <li key={t}>
              <span class="what">{D.tools[t]}</span>
              <span class="when" style={{ marginLeft: "auto" }}>
                {`${n.toLocaleString()} · ${fmtWork(toolTime.get(t))}`}
              </span>
            </li>
          ))}
        </ul>
      </Section>
      <Mixer a={a} b={b} />
      <Failures failed={failed} calls={calls} tools={tools} again={again} />
      <Outcomes outcomes={outcomes} checks={checks} />
      <Waits slow={slow} tools={slowTools} answers={answers} />
      <Evidence />
      <HowTo />
    </>
  );
}

/** What came of the turns in view, by outcome, and their checks by kind,
 * passed and failed. */
function Outcomes({ outcomes, checks }: { outcomes: number[]; checks: number[][] }) {
  const max = Math.max(1, ...outcomes);
  return (
    <>
      {outcomes.some(Boolean) && (
        <Section
          id="outcomes"
          title="Outcomes"
          tip="What came of each of the person's turns that started in view, by its calls and its subagents', the notifications that follow it included"
        >
          <div class="bars wide">
            {OUTCOMES.map((o, n) =>
              outcomes[n] ? (
                <Fragment key={o}>
                  <span class="lbl" title={OUTCOME_HELP[o]}>
                    {o}
                  </span>
                  <div class="track">
                    <div class="fill" style={{ width: `${(outcomes[n] / max) * 100}%`, background: "var(--ink-3)" }} />
                  </div>
                  <span class="n">{outcomes[n].toLocaleString()}</span>
                </Fragment>
              ) : null,
            )}
          </div>
        </Section>
      )}
      {checks.some((n) => n.some(Boolean)) && (
        <Section
          id="checks"
          title="Checks"
          tip="The calls in view that checked the work, by kind: tests, builds, lints and type checks. Unclear: nothing tells how it ended, as when its output went through a pipe"
        >
          <ul class="list">
            {CHECKS.map((kind, n) =>
              checks[n].some(Boolean) ? (
                <li key={kind}>
                  <span class="what">{kind}</span>
                  <span class="when" style={{ marginLeft: "auto" }}>
                    {CHECK_RESULTS.flatMap((r, m) =>
                      checks[n][m] ? [`${checks[n][m].toLocaleString()} ${r}`] : [],
                    ).join(" · ")}
                  </span>
                </li>
              ) : null,
            )}
          </ul>
        </Section>
      )}
    </>
  );
}

/** The time in view the agents spent on slow calls, by tool, and waiting
 * for slow answers. */
function Waits({ slow, tools, answers }: { slow: number[]; tools: Map<number, number>; answers: number[] }) {
  if (!slow[0] && !answers[0]) return null;
  const top = [...tools].sort((x, y) => y[1] - x[1]).slice(0, 6);
  return (
    <Section
      id="waits"
      title="Waits"
      tip={`Calls of ${SLOW_CALL} s or more that were the agent's own work, and ${SLOW_ANSWER} s or more of the model's time before a call`}
    >
      <div class="facts">
        <Fact label="Slow calls">{`${slow[0].toLocaleString()} · ${fmtWork(slow[1])}`}</Fact>
        <Fact label="Slow answers">{`${answers[0].toLocaleString()} · ${fmtWork(answers[1])}`}</Fact>
      </div>
      <ul class="list">
        {top.map(([t, s]) => (
          <li key={t}>
            <span class="what">{D.tools[t]}</span>
            <span class="when" style={{ marginLeft: "auto" }}>
              {fmtWork(s)}
            </span>
          </li>
        ))}
      </ul>
    </Section>
  );
}

// ---- Found ------------------------------------------------------------------
const MAX_FOUND = 60;
const short = (r: string) => r.split("/").pop();
/** A row of what was found: a press goes to it, opening it in the panel, or
 * showing a repository's lane on the timeline. */
const Row = ({ go, i, t, children }: { go: string; i: number; t: number | null; children: ComponentChildren }) => (
  <ClickRow data-go={go} data-i={i} shows={go === "g" ? "same" : "other"} press={() => goTo(go, i)}>
    <span class="when">{t != null ? dfDay.format(dateOf(t)) : ""}</span>
    <span class="what">{children}</span>
  </ClickRow>
);
/** A kind of what was found: the latest `MAX_FOUND`, and the lanes they
 * are or are in, `lanes` their group, key and whose. */
interface Kind {
  id: string;
  title: string;
  list: number[];
  row: (i: number) => ComponentChildren;
  lanes?: [g: string, key: (i: number) => string, whose: "theirs" | "own"];
}

/** What the search found, each kind in a section with the lanes that hold
 * it. */
function Found({ qm }) {
  const ofSession = (s: number) => "s:" + S[s].id;
  const kinds: Kind[] = [
    {
      id: "sessions",
      title: "Sessions",
      list: qm.sessions,
      row: (i) => (
        <Row go="s" i={i} t={S[i].a}>
          {sessionName(i) + " "}
          <span class="meta">{`· ${D.projects[S[i].p]}`}</span>
        </Row>
      ),
      lanes: ["sessions", ofSession, "own"],
    },
    {
      id: "prompts",
      title: "Prompts",
      list: qm.prompts,
      row: (i) => (
        <Row go="p" i={i} t={P[i].t}>
          {P[i].x.slice(0, 140)}
        </Row>
      ),
      lanes: ["sessions", (i) => ofSession(P[i].s), "theirs"],
    },
    {
      id: "answers",
      title: "Agent answers",
      list: qm.answers,
      row: (i) => (
        <Row go="p" i={i} t={P[i].t}>
          {around(P[i].a, state.q)}
        </Row>
      ),
      lanes: ["sessions", (i) => ofSession(P[i].s), "theirs"],
    },
    {
      id: "repos",
      title: "Repositories",
      list: qm.repos,
      row: (r) => (
        <Row go="g" i={r} t={repoLastAt(r)}>
          {repoNames[r] + " "}
          <span class="meta">{`· ${counted((commitsBy[r] || []).length, "commit")}`}</span>
        </Row>
      ),
      lanes: ["repos", repoKey, "own"],
    },
    {
      id: "commits",
      title: "Commits",
      list: qm.commits,
      row: (i) => {
        const c = D.commits[i];
        return (
          <Row go="c" i={i} t={c[0]}>
            <span class="mono">{String(c[2]).slice(0, 8)}</span>
            {` ${c[3]} `}
            <span class="meta">{`· ${short(repoNames[c[1]])}`}</span>
          </Row>
        );
      },
      lanes: ["repos", (i) => repoKey(D.commits[i][1]), "theirs"],
    },
    {
      id: "prs",
      title: "Pull requests",
      list: qm.prs,
      row: (i) => {
        const p = D.prs[i];
        return (
          <Row go="r" i={i} t={p.a}>
            {`${short(p.r)}${prNum(p)} ${p.x}`}
          </Row>
        );
      },
      lanes: ["repos", (i) => repoKey(prRepo[i]), "theirs"],
    },
    {
      id: "rels",
      title: "Releases",
      list: qm.rels,
      row: (i) => {
        const r = D.releases[i];
        return (
          <Row go="l" i={i} t={r.t}>
            {`${short(r.r)} ${r.g}`}
          </Row>
        );
      },
      lanes: ["repos", (i) => repoKey(repoOf(D.releases[i].r)), "theirs"],
    },
    ...RT.map((t, rt): Kind => ({
      id: t.key,
      title: cap(t.many),
      list: qm.res[rt],
      row: (i) => (
        <Row go={"m" + rt} i={i} t={t.items[i].c}>
          {t.items[i].n + " "}
          <span class="meta">{`· ${counted(t.itemCalls[i].length, "call")}`}</span>
        </Row>
      ),
      lanes: [t.key, (i) => itemKey(t, i), "own"],
    })),
    {
      id: "calls",
      title: "Tool calls",
      list: qm.calls,
      row: (i) => (
        <Row go="x" i={i} t={cS[i]}>
          {D.tools[cT[i]] + (D.details[cDe[i]] ? " " : "")}
          {D.details[cDe[i]] && <span class="mono">{D.details[cDe[i]].slice(0, 100)}</span>}
        </Row>
      ),
      lanes: ["sessions", (i) => ofSession(cSe[i]), "theirs"],
    },
  ];
  const n = kinds.reduce((sum, k) => sum + k.list.length, 0);
  const found = kinds
    .filter((k) => k.lanes && k.list.length)
    .map((k): [string, string[]] => [k.lanes[0], k.list.map(k.lanes[1])]);
  return (
    <>
      <h2>{n ? n.toLocaleString() + " found" : "Nothing found"}</h2>
      <p class="meta">{`“${state.q}” in ${
        state.scope.size
          ? Object.keys(SCOPES)
              .filter((k) => state.scope.has(k))
              .map((k) => `${SCOPES[k][0].toLowerCase()} (${SCOPES[k][1]})`)
              .join(", ")
          : "nothing: choose what to search in beside the box"
      }. Blue on the timeline. Click one to go to it.`}</p>
      {looksLikeRef(typed.value) && (
        <p class="meta">
          {parseRef(typed.value)
            ? "A reference: Enter opens what it names."
            : "A reference to nothing on this page: an agent reads it with coding-agent-timeline show."}
        </p>
      )}
      <AllFoundLanes parts={found} />
      {kinds.map(
        (k) =>
          k.list.length > 0 && (
            <Section key={k.id} id={"q-" + k.id} title={`${k.title} · ${k.list.length.toLocaleString()}`}>
              {k.lanes && <LaneSet g={k.lanes[0]} keys={k.list.map(k.lanes[1])} whose={k.lanes[2]} />}
              <ul class="list">
                {k.list
                  .slice(-MAX_FOUND)
                  .reverse()
                  .map((i) => (
                    <Fragment key={i}>{k.row(i)}</Fragment>
                  ))}
              </ul>
              {k.list.length > MAX_FOUND && <p class="meta">{`The latest ${MAX_FOUND} are listed.`}</p>}
            </Section>
          ),
      )}
    </>
  );
}

// ---- A turn -------------------------------------------------------------------
/** A step button: through the turns, or through your prompts. */
const Step = ({ id, title, off, onStep, children }) => (
  <button class="btn" id={id} title={title} disabled={off} onClick={(e) => keepFocus(e.currentTarget, "same", onStep)}>
    {children}
  </button>
);

/** The turn of the prompt `k`: its prompt, messages, answer, figures, and
 * what it led to. */
function Turn({ k }: { k: number }) {
  const p = P[k],
    s = S[p.s],
    calls = pCalls[k];
  const tools = new Map<number, number>(),
    items = RT.map(() => new Map<number, number>());
  calls.forEach((i) => {
    tools.set(cT[i], (tools.get(cT[i]) || 0) + 1);
    RT.forEach((t, rt) => {
      const m = t.callItem[i];
      if (m >= 0) items[rt].set(m, (items[rt].get(m) || 0) + 1);
    });
  });
  const top = [...tools].sort((a, b) => b[1] - a[1]).slice(0, 10);
  const tk = p.tk || [0, 0, 0, 0, 0];
  // With several models, subagents' included, workFacts lists the requests
  // to each: the turn's own Model and Model requests would say it twice.
  const w = work(p.t, pEnd[k], null, k),
    oneModel = w.models.size <= 1;
  const commits = pCommits[k],
    prs = pPrs[k],
    turns = turnSteps(k),
    here = { k: "turn", i: k } as const;
  return (
    <>
      <h2>
        <span class="go" data-pk={`session:${p.s}`} {...pressable("other", (e) => openRow(e, `session:${p.s}`))}>
          {sessionName(p.s)}
        </span>
      </h2>
      <p class="meta">{`${D.projects[s.p]}${p.br ? " · " + p.br : ""} · ${turnName(p, s.np)} · ${fmt(p.t)}`}</p>
      <div class="row">
        <Step
          id="pv"
          title="The turn before, whatever started it: your prompt, a notification, another session's message (←)"
          off={turns.at <= 0}
          onStep={() => stepPrompt(-1)}
        >
          ← Previous
        </Step>
        <Step
          id="nx"
          title="The turn after, whatever started it (→)"
          off={turns.at >= turns.all.length - 1}
          onStep={() => stepPrompt(1)}
        >
          Next →
        </Step>
        <Step
          id="pp"
          title="Your prompt before, past the notifications and other sessions' messages (⇧←)"
          off={turns.mi <= 0}
          onStep={() => stepPrompt(-1, true)}
        >
          ← Prompt
        </Step>
        <Step
          id="np"
          title="Your prompt after (⇧→)"
          off={turns.mi >= turns.mine.length - 1}
          onStep={() => stepPrompt(1, true)}
        >
          Prompt →
        </Step>
        <button class="btn" id="zt" onClick={(e) => keepFocus(e.currentTarget, "same", () => select(k, true))}>
          Zoom to turn
        </button>
        <MarkButton t={here} />
        <RefButton t={here} />
        <ChangeButton t={here} />
        <button
          class="btn"
          id="cl"
          title="Close it (Esc, which clears the other highlights too)"
          onClick={(e) => keepFocus(e.currentTarget, "other", closeTurn)}
        >
          Close
        </button>
      </div>
      <RefShown t={here} />
      <ChangedNote t={here} />
      <MarkersOn id="t-markers" t={here} />
      {/* Its boxes that scroll are the turn's own: another turn's start at their top. */}
      <div class="text" key={k}>
        {p.x ? p.x : leftOut("prompts") ? <span class="meta">Text left out of this export</span> : ""}
      </div>
      <Messages id="t-msgs" p={p} kind="msg" k={k} tip="What the agent wrote before its last call in the turn" />
      <Section id="t-answer" title="Answer" tip="What the agent wrote after its last call in the turn">
        {p.a ? (
          <Answer key={k} p={p} kind="msg" k={k} />
        ) : (
          <p class="meta">
            {leftOut("answers") ? "Left out of this export." : "None: the agent wrote nothing after its last call."}
          </p>
        )}
      </Section>
      <div class="facts">
        <Fact label="Turn">{fmtDur(pEnd[k] - p.t)}</Fact>
        <div>
          <span>Tool calls</span>
          <b>{tells(p.s, "call") ? calls.length.toLocaleString() : UNTOLD}</b>
          {pSide[k] ? (
            <>
              {" "}
              <span class="meta">{`(${pSide[k]} by subagents)`}</span>
            </>
          ) : null}
        </div>
        <Fact label="Failed calls">{tells(p.s, "call", "result", "result.outcome") ? pErr[k] : UNTOLD}</Fact>
        {pOutcome[k] && (
          <Fact label="Outcome">{tells(p.s, "call", "result", "result.outcome") ? pOutcome[k] : UNTOLD}</Fact>
        )}
        {oneModel && <Fact label="Model requests">{tk[4].toLocaleString()}</Fact>}
        <div>
          <span>Output tokens</span>
          <b>{tells(p.s, "usage", "usage.output") ? fmtN(tk[1]) : UNTOLD}</b>
          {tk[5] ? <span class="meta">{`of which ${fmtN(tk[5])} reasoning`}</span> : null}
        </div>
        <div>
          <span>Input tokens</span>
          {tells(p.s, "usage", "usage.input") ? (
            <>
              <b>{fmtN(tk[0] + tk[3])}</b> <span class="meta">{`+ ${fmtN(tk[2])} from cache`}</span>
            </>
          ) : (
            <b>{UNTOLD}</b>
          )}
        </div>
        {oneModel && <Fact label="Model">{p.m || "—"}</Fact>}
        <div>
          <span>At API prices</span>
          <b>{costOf(p.s, p.c || 0)}</b>
          {p.sc ? (
            <>
              {" "}
              <span class="meta">{`(${fmtUsd(p.sc)} by subagents)`}</span>
            </>
          ) : null}
        </div>
        {workFacts(w, (s) => s === p.s, pEnd[k] - p.t)}
      </div>
      {tells(p.s, "call") && (
        <Section id="t-kinds" title="Calls by kind">
          <KindBars counts={pKinds[k]} />
        </Section>
      )}
      {top.length > 0 && (
        <Section id="t-tools" title="Tools">
          <ul class="list">
            {top.map(([t, n]) => (
              <li key={t}>
                <span class="what">{D.tools[t]}</span>
                <span class="when" style={{ marginLeft: "auto" }}>
                  {n}
                </span>
              </li>
            ))}
          </ul>
        </Section>
      )}
      <Files id="t-files" calls={calls} />
      {RT.map(
        (t, rt) =>
          items[rt].size > 0 && (
            <Section key={t.key} id={"t-" + t.key} title={t.name}>
              <ul class="list">
                {[...items[rt]].map(([i, n]) => (
                  <OpenRow key={i} what={`item:${rt}:${i}`}>
                    <span class="what">{t.items[i].n}</span>
                    <span class="when" style={{ marginLeft: "auto" }}>
                      {n}
                    </span>
                  </OpenRow>
                ))}
              </ul>
            </Section>
          ),
      )}
      {commits.length > 0 && (
        <Section id="t-commits" title="Commits">
          <ul class="list">
            {commits.map((i) => {
              const c = D.commits[i];
              return (
                <OpenRow key={i} what={`commit:${i}`}>
                  <span class="when mono">{String(c[2]).slice(0, 7)}</span>
                  <span class="what" title={c[3]}>
                    {`${repoNames[c[1]]}: ${c[3]}`}
                  </span>
                </OpenRow>
              );
            })}
          </ul>
        </Section>
      )}
      <Subagents id="t-subs" js={turnAP[k]} />
      {prs.length > 0 && (
        <Section id="t-prs" title="Pull requests">
          <ul class="list">
            {prs.map((i) => {
              const q = D.prs[i];
              // Its link to the forge, where it has one, and a button that
              // opens it in the panel, beside the link: not around it.
              return webUrl(q.u) ? (
                <li key={i} class="click linked" data-pk={`pr:${i}`}>
                  <a href={q.u} target="_blank" rel="noopener">{`${q.r}${prNum(q)}`}</a>
                  <button
                    class="plain"
                    onClick={(e) => keepFocus(e.currentTarget, "other", () => openRow(e, `pr:${i}`))}
                  >
                    <span class="what">{q.x}</span>
                  </button>
                </li>
              ) : (
                <OpenRow key={i} what={`pr:${i}`}>
                  <span class="what">{`${q.r}${prNum(q)} ${q.x}`}</span>
                </OpenRow>
              );
            })}
          </ul>
        </Section>
      )}
      <Calls id="t-calls" calls={calls} />
    </>
  );
}

// ---- The panel ----------------------------------------------------------------
/** The panel's view: what is picked; the turn selected; what a search
 * found; else what is in view. */
function Panel() {
  if (state.pick) return <PickView q={state.pick} />;
  if (state.sel >= 0) return <Turn k={state.sel} />;
  const qm = search();
  return qm ? <Found qm={qm} /> : <InView />;
}

/** Puts the panel's view in its place. */
export function mountPanel() {
  render(<Panel />, panel);
  // A click in the panel takes away the ring a key gave it, which the
  // browser keeps on what has the focus already.
  env.listen(panel, "pointerdown", () => env.active() === panel && panel.blur());
}
