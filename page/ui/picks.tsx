// What a click opens in the panel, in a view of its own: a commit, pull
// request, release, call, subagent's prompt, session or resource. What the
// timeline knows of it, a link to it on its forge, its turn, and the one
// before and after it.

import { Fragment, type ComponentChildren } from "preact";
import { ChangeButton, ChangedNote } from "./change.tsx";
import type { Picked } from "../../lib/data.ts";
import type { Target } from "../refs.ts";
import {
  AG,
  AP,
  D,
  FC,
  KINDS,
  NEXT,
  P,
  PROMPT_KINDS,
  turnName,
  agentPromptName,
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
  fCls,
  fPat,
  leftOut,
  nextMove,
  nowRel,
  pCalls,
  pEnd,
  prRepo,
  repoNames,
  repoOf,
  sessAgents,
  sessCalls,
  sessPrompts,
  spawnOf,
  times,
  work,
  callCount,
  costOf,
  tells,
  UNTOLD,
  REPORT,
} from "../data.ts";
import { dateOf, dfDay, dfFull, dfFullSec, fmt, fmtDur, fmtIn, fmtUsd, fmtWork, prNum, webUrl } from "../format.ts";
import { FOLLOW_UP, after, outcome } from "../prs-data.ts";
import { sessionName } from "../search.ts";
import { itemKey, repoKey } from "../lanes.ts";
import { releaseOf, releaseParts } from "../draw.ts";
import { PICK_STEPS, REPORTS, closePick, pick, pickSiblings, pickTurn, reportCommand, stepPick } from "../picks.ts";
import { fitLanes, sessionLane } from "../layout.ts";
import {
  AnswerSection,
  Calls,
  Copy,
  Count,
  End,
  Fact,
  Files,
  KindBars,
  LaneSet,
  ListSection,
  MarkButton,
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

/** What opens the view of `what`, as "session:3" or "item:0:2": a name in
 * a line, which a press opens. */
const Go = ({ what, children }: { what: string; children: ComponentChildren }) => (
  <span class="go" data-pk={what} {...pressable("other", (e) => openRow(e, what))}>
    {children}
  </span>
);
const GoSession = ({ s }: { s: number }) => <Go what={`session:${s}`}>{sessionName(s)}</Go>;
/** A subagent, by the first prompt it was told. */
const GoAgent = ({ g }: { g: number }) =>
  agentPromptsOf[g].length ? <Go what={`aprompt:${agentPromptsOf[g][0]}`}>{agentName(g)}</Go> : <>{agentName(g)}</>;
/** The repository's first release after a commit was written or a pull
 * request merged: by time alone, which says nothing of whether it holds it. */
function Released({ q }: { q: Picked }) {
  const k = releaseOf(q);
  return (
    <Fact label="Next release">
      {k >= 0 ? (
        <>
          <Go what={`release:${k}`}>{D.releases[k].g}</Go> <span class="meta">{`· ${fmtIn(D.releases[k].t)}`}</span>
        </>
      ) : (
        "no release since"
      )}
    </Fact>
  );
}

/** A turn, by its prompt: a press opens it. */
function TurnSection({ k, title = "Its turn" }: { k: number; title?: string }) {
  const p = P[k];
  return (
    <Section id="v-turn" title={title}>
      <p class="meta">{`${turnName(p)} · ${fmt(p.t)} · ${callCount(p.s, pCalls[k].length)} · ${fmtDur(pEnd[k] - p.t)}`}</p>
      <div
        class="text go"
        data-pk={`turn:${k}`}
        title="Open the turn"
        {...pressable("other", (e) => openRow(e, `turn:${k}`))}
      >
        {p.x ? (
          p.x.slice(0, 600) + (p.x.length > 600 ? "…" : "")
        ) : (
          <span class="meta">{leftOut("prompts") ? "Text left out of this export" : "No text"}</span>
        )}
      </div>
    </Section>
  );
}
const CommitRow = ({ i }: { i: number }) => {
  const c = D.commits[i];
  return (
    <OpenRow what={`commit:${i}`}>
      <span class="when mono">{String(c[2]).slice(0, 7)}</span>
      <span class="what" title={c[3]}>
        {c[3]}
      </span>
    </OpenRow>
  );
};
const PrRow = ({ i }: { i: number }) => {
  const p = D.prs[i];
  return (
    <OpenRow what={`pr:${i}`}>
      <span class="when">{p.m != null ? "merged" : p.c != null ? "closed" : "open"}</span>
      <span class="what">{`${p.r.split("/").pop()}${prNum(p)} ${p.x}`}</span>
    </OpenRow>
  );
};

// ---- A session's report -------------------------------------------------------
/** The command that writes the session `s`'s report, to copy: none for an
 * id the page does not take for a session's. */
function ReportBox({ s }: { s: number }) {
  const cmd = reportCommand(s);
  if (!cmd) return null;
  return (
    <>
      <div class="cmd">
        <div class="text mono">{cmd}</div>
        <Copy text={cmd} />
      </div>
      <p class="meta">{`Run it in this page's folder: it writes report-${S[s].id}.html, the session with each call's arguments and answer, and opens it.`}</p>
    </>
  );
}

// ---- Each kind's figures and body -----------------------------------------------
/** A call's arguments, one per line: a text as it is, indented under its
 * name when it runs over several lines, anything else as JSON. */
function argsText(args) {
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

/** What a view shows of what is picked: its title, the line under it, where
 * it is on its forge, its figures and the rest. */
interface Shown {
  title: string;
  meta: ComponentChildren;
  link?: string;
  facts: ComponentChildren;
  body: ComponentChildren;
}

/** How a commit's or a pull request's session was found, as the data says:
 * nothing for data made before it said. */
const FOUND_BY: Record<string, string> = {
  hash: "its hash, in the answer of the git command that made it",
  address: "its address, in the answer of the call that opened it",
  host: "the agent host's own record of its address, which names no turn",
};
function FoundBy({ by, what }: { by: string | null | undefined; what: string }) {
  if (!by) return null;
  return (
    <Fact label="Found by">
      {by === "time"
        ? `time only: a call of this session that ${what} was running then; it may be another's`
        : FOUND_BY[by]}
    </Fact>
  );
}

function commitShown(q: Picked, turn: number): Shown {
  const c = D.commits[q.i],
    repo = repoNames[c[1]],
    at = D.commitUrls && Object.prototype.hasOwnProperty.call(D.commitUrls, repo) ? D.commitUrls[repo] : "";
  return {
    title: c[3] ? c[3] : leftOut("subjects") ? "Message left out of this export" : "No message",
    meta: (
      <>
        {`Commit · ${repo} · `}
        <span class="mono">{c[2]}</span>
      </>
    ),
    link: at ? at + c[2] : "",
    facts: (
      <>
        <Fact label="Written">{fmtIn(c[0])}</Fact>
        {c[6] != null && <Fact label="Rewritten">{fmtIn(c[6])}</Fact>}
        <Fact label="Session">{c[4] >= 0 ? <GoSession s={c[4]} /> : "none found"}</Fact>
        {c[4] >= 0 && <FoundBy by={c[7]} what="wrote or rewrote commits" />}
        <Released q={q} />
      </>
    ),
    body: turn >= 0 && <TurnSection k={turn} />,
  };
}

/** What followed a pull request's merge: the pull requests that reverted
 * or followed it up, each opening its view when the page holds it. */
function AfterMerge({ i }: { i: number }) {
  const p = D.prs[i],
    parts = after(p);
  const of = (n: number) => {
    const j = D.prs.findIndex((x) => x.r === p.r && x.n === n && !x.gl);
    return j >= 0 ? <Go what={`pr:${j}`}>#{n}</Go> : <>#{n}</>;
  };
  return (
    <Fact label="After merge">
      {!parts.length && outcome(p)}
      {parts.map(([how, by], k) => (
        <Fragment key={how}>
          {k ? `; ${how} by ` : `${how} by `}
          {by.map((n, j) => (
            <Fragment key={n}>
              {j ? ", " : ""}
              {of(n)}
            </Fragment>
          ))}
        </Fragment>
      ))}
      {outcome(p) === "Waiting" && ` for ${FOLLOW_UP / 86400} days to run`}
    </Fact>
  );
}

function prShown(q: Picked, turn: number): Shown {
  const p = D.prs[q.i],
    end = p.m ?? p.c;
  return {
    title: p.x ? p.x : leftOut("subjects") ? "Title left out of this export" : "No title",
    meta: `${p.gl ? "Merge request" : "Pull request"} · ${p.r}${prNum(p)}`,
    link: p.u,
    facts: (
      <>
        <Fact label="Opened">{fmtIn(p.a)}</Fact>
        <Fact label={p.m != null ? "Merged" : p.c != null ? "Closed" : p.dr ? "Draft" : "Open"}>
          {end != null ? fmtIn(end) : "still open"}
        </Fact>
        <Fact label={end != null ? "Open for" : "Open so far"}>{fmtDur((end ?? nowRel) - p.a)}</Fact>
        {!p.gl && <Fact label="Lines">{`+${p.ad.toLocaleString()} −${p.de.toLocaleString()}`}</Fact>}
        {p.rq != null && (
          <>
            <Fact label="At API prices">{`${fmtUsd(p.co ?? 0)} · ${p.rq.toLocaleString()} requests on its branch`}</Fact>
            <Fact label="Agent's time">{fmtWork(p.aw ?? 0)}</Fact>
            <Fact label="Person's time">{`waits ${fmtWork(p.pw?.[0] ?? 0)} · replies ${fmtWork(p.pw?.[1] ?? 0)}`}</Fact>
          </>
        )}
        {p.m != null && !p.gl && <AfterMerge i={q.i} />}
        <Fact label="Session">{p.s >= 0 ? <GoSession s={p.s} /> : "none found"}</Fact>
        {p.s >= 0 && <FoundBy by={p.by} what="opens one" />}
        {p.m != null && <Released q={q} />}
      </>
    ),
    body: turn >= 0 && <TurnSection k={turn} title="The turn that opened it" />,
  };
}

function releaseShown(q: Picked): Shown {
  const r = D.releases[q.i],
    { prev, from, commits: held, prs: merged } = releaseParts(q.i),
    since = prev >= 0 ? "since " + D.releases[prev].g : "before it";
  return {
    title: `${r.r.split("/").pop()} ${r.g}`,
    meta: `Release · ${r.r}`,
    link: r.u,
    facts: (
      <>
        <Fact label="Released">{fmtIn(r.t)}</Fact>
        {r.by && <Fact label="By">{r.by}</Fact>}
        <Fact label="Previous">
          {prev >= 0 ? <Go what={`release:${prev}`}>{D.releases[prev].g}</Go> : "none in the data"}
        </Fact>
        {prev >= 0 && <Fact label="Since then">{fmtDur(r.t - from)}</Fact>}
      </>
    ),
    body: (
      <>
        <p class="meta">
          By time alone: what was written or merged in this repository between its release before and this one. A commit
          of another branch, or one merged later, can be listed and not be in it.
        </p>
        <ListSection<number>
          id="v-rcommits"
          title={"Commits " + since}
          list={held.slice().reverse()}
          row={(i) => <CommitRow i={i} />}
        />
        <ListSection<number>
          id="v-rprs"
          title={"Merged " + since}
          list={merged.slice().sort((x, y) => D.prs[y].m - D.prs[x].m)}
          row={(i) => <PrRow i={i} />}
        />
      </>
    ),
  };
}

function callShown(q: Picked, turn: number): Shown {
  const i = q.i,
    f = cF[i],
    d = D.details[cDe[i]];
  let failed: ComponentChildren = null;
  if (f & 2) {
    const fi = cFail[i],
      same = fi >= 0 ? fPat.filter((p) => p === fPat[fi]).length : 0,
      m = f & 1 ? -1 : nextMove(i),
      nx = cNext[i];
    failed = (
      <Section id="v-fail" title="Failed">
        <p>
          <b style={{ color: "var(--critical)" }}>{`✕ ${fi >= 0 ? FC[fCls[fi]] : "Error"}`}</b>
          {same > 1 && " "}
          {same > 1 && <span class="meta">{`· the same error ${same.toLocaleString()} times in the data`}</span>}
        </p>
        {fi >= 0 && <div class="text mono">{failMessage(fi) || <span class="meta">Left out of this export</span>}</div>}
        {m >= 0 && (
          <p class="meta">
            {nx >= 0 ? (
              <>
                {`Then: ${NEXT[m]}, `}
                <Go what={`call:${nx}`}>{D.tools[cT[nx]]}</Go>
                {`${cF[nx] & 2 ? ", which failed too" : ""}.`}
              </>
            ) : (
              `Then: ${NEXT[m]}.`
            )}
          </p>
        )}
      </Section>
    );
  }
  const args = D.depth?.args[i],
    ans = D.depth?.answers[i];
  return {
    title: D.tools[cT[i]],
    meta: `Tool call · ${KINDS[cK[i]].n}${f & 1 ? " · by a subagent" : ""}`,
    facts: (
      <>
        <Fact label="Started">{dfFullSec.format(dateOf(cS[i]))}</Fact>
        <Fact label="Took">{f & 4 ? "no result" : fmtDur(cD[i])}</Fact>
        <Fact label="Session">
          <GoSession s={cSe[i]} />
        </Fact>
        {spawnOf[i] >= 0 && (
          <Fact label="Subagent">
            <GoAgent g={spawnOf[i]} />
          </Fact>
        )}
        {RT.map((t, rt) => {
          const m = t.callItem[i],
            how = t.how[t.callHow[i]];
          return (
            m >= 0 && (
              <Fact key={t.key} label={cap(t.one)}>
                <Go what={`item:${rt}:${m}`}>{t.items[m].n}</Go>
                {how && " "}
                {how && <span class="meta">{`(${how})`}</span>}
              </Fact>
            )
          );
        })}
      </>
    ),
    body: (
      <>
        {d ? (
          <div class="text mono">{d}</div>
        ) : (
          leftOut("details") && <p class="meta">Its details are left out of this export.</p>
        )}
        {leftOut("depth") && (
          <p class="meta">{`Its arguments and answer are left out of this ${REPORT ? "report" : "export"}.`}</p>
        )}
        {
          // The page of all sessions holds no call's arguments: its session's report does.
          REPORTS && (
            <Section id="v-report" title="Its arguments and answer">
              <p class="meta">
                {
                  "Not on this page, which keeps a summary of each call: the start of a command, a file's name, with … where it is cut. Its session's report holds them."
                }
              </p>
              <ReportBox s={cSe[i]} />
            </Section>
          )
        }
        {D.depth && (
          <>
            <Section id="v-args" title="Arguments">
              {args == null ? <p class="meta">None</p> : <div class="text mono">{argsText(args)}</div>}
            </Section>
            <Section id="v-answer" title="Answer">
              {ans == null ? (
                <p class="meta">{f & 4 ? "No answer came" : "None"}</p>
              ) : ans ? (
                <div class="text mono">{ans}</div>
              ) : (
                <p class="meta">Empty</p>
              )}
            </Section>
          </>
        )}
        {failed}
        {turn >= 0 && <TurnSection k={turn} />}
      </>
    ),
  };
}

function apromptShown(q: Picked, turn: number): Shown {
  const p = AP[q.i],
    g = p.g,
    c = AG[g][1],
    calls = apCalls[q.i];
  return {
    title: "↳ " + agentName(g),
    meta: `${agentPromptName(p)} · ${fmt(p.t)}`,
    facts: (
      <>
        <Fact label="Session">
          <GoSession s={AG[g][0]} />
        </Fact>
        {c >= 0 && (
          <Fact label="Started by">
            <Go what={`call:${c}`}>{D.tools[cT[c]]}</Go> <span class="meta">{`· ${fmtIn(cS[c])}`}</span>
          </Fact>
        )}
        <Fact label="Turn">{fmtDur(apEnd[q.i] - p.t)}</Fact>
        <Fact label="Tool calls">{calls.length.toLocaleString()}</Fact>
        <Fact label="Failed calls">{calls.filter((i) => cF[i] & 2).length.toLocaleString()}</Fact>
      </>
    ),
    body: (
      <>
        <Section
          id="v-aprompt"
          title="Prompt"
          tip="What the subagent was told: the prompt that started it, or one sent to it after"
        >
          {p.x ? (
            <div class="text">{p.x}</div>
          ) : (
            <p class="meta">{leftOut("prompts") ? "Text left out of this export" : "No text"}</p>
          )}
        </Section>
        <Messages
          id="v-amsgs"
          p={p}
          kind="amsg"
          k={q.i}
          tip="What the subagent wrote before its last call in the turn"
        />
        <AnswerSection id="v-aanswer" p={p} kind="amsg" k={q.i} />
        <Calls id="v-acalls" calls={calls} />
        {turn >= 0 && <TurnSection k={turn} title="The session's turn" />}
      </>
    ),
  };
}

function sessionShown(q: Picked): Shown {
  const s = S[q.i],
    ps = sessPrompts[q.i].filter((k) => P[k].k < 3),
    cs = sessCalls[q.i],
    counts = KINDS.map(() => 0);
  cs.forEach((i) => counts[cK[i]]++);
  const kids = S.map((_, i) => i).filter((i) => S[i].f === q.i);
  return {
    title: sessionName(q.i),
    meta: (
      <>
        {`Session · ${D.projects[s.p]} · ${s.entry && s.entry + " · "}`}
        <span class="mono">{s.id}</span>
      </>
    ),
    facts: (
      <>
        <Fact label="Started">{fmtIn(s.a)}</Fact>
        <Fact label="Last activity">{fmtIn(s.b)}</Fact>
        <Fact label="Prompts">{ps.length.toLocaleString()}</Fact>
        <Fact label="Tool calls">{tells(q.i, "call") ? cs.length.toLocaleString() : UNTOLD}</Fact>
        <Fact label="Failed calls">
          {tells(q.i, "call", "result", "result.outcome")
            ? cs.filter((i) => cF[i] & 2).length.toLocaleString()
            : UNTOLD}
        </Fact>
        <Fact label="At API prices">
          {costOf(
            q.i,
            sessPrompts[q.i].reduce((sum, k) => sum + (P[k].c || 0), 0),
          )}
        </Fact>
        {s.f != null && (
          <Fact label="Branched from">
            <GoSession s={s.f} /> <span class="meta">{`· ${fmtIn(s.ft)}`}</span>
          </Fact>
        )}
        {workFacts(
          work(-Infinity, Infinity, (i) => i === q.i),
          (i) => i === q.i,
        )}
      </>
    ),
    body: (
      <>
        {REPORTS && (
          <Section id="v-sreport" title="Its report">
            <p class="meta">
              {"This page keeps a summary of each call. The session's report holds each call's arguments and answer."}
            </p>
            <ReportBox s={q.i} />
          </Section>
        )}
        {tells(q.i, "call") && (
          <Section id="v-kinds" title="Calls by kind">
            <KindBars counts={counts} />
          </Section>
        )}
        <Files id="v-sfiles" calls={cs} />
        <Subagents
          id="v-ssubs"
          js={sessAgents[q.i].filter((g) => agentPromptsOf[g].length).map((g) => agentPromptsOf[g][0])}
        />
        <ListSection
          id="v-branches"
          title="Branches"
          list={kids}
          row={(i) => (
            <OpenRow what={`session:${i}`}>
              <span class="when">{dfDay.format(dateOf(S[i].a))}</span>
              <span class="what">{sessionName(i)}</span>
            </OpenRow>
          )}
        />
        <ListSection
          id="v-scommits"
          title="Commits"
          list={D.commits.map((c, i) => (c[4] === q.i ? i : -1)).filter((i) => i >= 0)}
          row={(i) => <CommitRow i={i} />}
        />
        <ListSection
          id="v-sprs"
          title="Pull requests opened"
          list={D.prs.map((p, i) => (p.s === q.i ? i : -1)).filter((i) => i >= 0)}
          row={(i) => <PrRow i={i} />}
        />
        <ListSection
          id="v-prompts"
          title="Prompts"
          list={ps}
          max={80}
          row={(k) => (
            <OpenRow what={`turn:${k}`}>
              <span class="when">{dfFull.format(dateOf(P[k].t))}</span>
              <span class="what">
                {P[k].n ? <span class="meta">{`${P[k].n} · `}</span> : null}
                {P[k].x ? P[k].x.slice(0, 140) : <span class="meta">{PROMPT_KINDS[P[k].k]}</span>}
              </span>
            </OpenRow>
          )}
        />
      </>
    ),
  };
}

function itemShown(q: Picked): Shown {
  const t = RT[q.rt],
    im = t.items[q.i],
    cs = t.itemCalls[q.i],
    hows = t.how.map(() => 0),
    turns = new Map<number, number>();
  cs.forEach((i) => {
    hows[t.callHow[i]]++;
    if (cP[i] >= 0) turns.set(cP[i], (turns.get(cP[i]) || 0) + 1);
  });
  const open = im.r.some((r) => r[2]);
  return {
    title: im.n,
    meta: `${cap(t.one)} · ${D.projects[im.p]}`,
    facts: (
      <>
        <Fact label="First seen">{im.c == null ? "named only, never seen to run" : fmtIn(im.c)}</Fact>
        {im.d != null ? (
          <Fact label="Deleted">{fmtIn(im.d)}</Fact>
        ) : (
          im.l != null && <Fact label="Last call">{fmtIn(im.l)}</Fact>
        )}
        <Fact label="Calls">{cs.length.toLocaleString()}</Fact>
        <Fact label="Ran">
          {`${times(im.r.length)}, ${fmtDur(im.r.reduce((s, r) => s + r[1] - r[0], 0))}${open ? " " : ""}`}
          {open && <span class="meta">(last still open)</span>}
        </Fact>
      </>
    ),
    body: (
      <>
        <Section id="v-how" title="How its calls were tied">
          <ul class="list">
            {hows.map(
              (n, h) =>
                n > 0 && <Count key={h} what={h ? "naming none, " + t.how[h] : "naming it"} n={n.toLocaleString()} />,
            )}
          </ul>
        </Section>
        <ListSection
          id="v-turns"
          title="Turns that called it"
          list={[...turns.keys()].sort((x, y) => P[x].t - P[y].t)}
          row={(k) => (
            <OpenRow what={`turn:${k}`}>
              <span class="when">{dfDay.format(dateOf(P[k].t))}</span>
              <span class="what">{P[k].x ? P[k].x.slice(0, 120) : sessionName(P[k].s)}</span>
              <End>{turns.get(k)}</End>
            </OpenRow>
          )}
        />
        <ListSection
          id="v-runs"
          title="Runs"
          list={im.r.slice().reverse()}
          max={30}
          keyOf={(r) => r[0]}
          row={(r) => (
            <li>
              <span class="when">{dfFull.format(dateOf(r[0]))}</span>
              <span class="what">{`${fmtDur(r[1] - r[0])}${r[2] ? " · still running" : ""}`}</span>
            </li>
          )}
        />
      </>
    ),
  };
}

/** The lanes of what is picked, which the view offers to show alone or to
 * hide. */
function PickLanes({ q }: { q: Picked }) {
  if (q.k === "session") return <LaneSet g="sessions" keys={["s:" + S[q.i].id]} whose="own" />;
  if (q.k === "item") return <LaneSet g={RT[q.rt].key} keys={[itemKey(RT[q.rt], q.i)]} whose="own" />;
  if (q.k === "call") return <LaneSet g="sessions" keys={["s:" + S[cSe[q.i]].id]} whose="theirs" />;
  if (q.k === "aprompt") return <LaneSet g="sessions" keys={["s:" + S[AG[AP[q.i].g][0]].id]} whose="theirs" />;
  const r = q.k === "commit" ? D.commits[q.i][1] : q.k === "pr" ? prRepo[q.i] : repoOf(D.releases[q.i].r);
  return <LaneSet g="repos" keys={[repoKey(r)]} whose="theirs" />;
}

const forgeOf = (u: string) => (u.startsWith("https://github.com/") ? "GitHub" : "GitLab");

// What the view of a pick or of a turn offers of its target `t`, here beside
// what imports change.tsx already: parts.tsx importing it would run it first.
/** The buttons at the end of the view's row: a marker, a reference, a change
 * and Close, which `close` does. */
export const TargetTools = ({ t, close }: { t: Target; close: () => void }) => (
  <>
    <MarkButton t={t} />
    <RefButton t={t} />
    <ChangeButton t={t} />
    <button
      class="btn"
      id="cl"
      title="Close it (Esc, which clears the other highlights too)"
      onClick={(e) => keepFocus(e.currentTarget, "other", close)}
    >
      Close
    </button>
  </>
);
/** What the view says under its row of the target `t`: its reference, its
 * change and its markers, in the section `id`. */
export const TargetNotes = ({ id, t }: { id: string; t: Target }) => (
  <>
    <RefShown t={t} />
    <ChangedNote t={t} />
    <MarkersOn id={id} t={t} />
  </>
);

/** The view of what `q` picks: its title, its steps to the one before and
 * after, its link, turn, zoom and Close, its lanes, figures and the rest. */
export function PickView({ q }: { q: Picked }) {
  const list = pickSiblings(q),
    j = list.indexOf(q.i),
    turn = pickTurn(q);
  const shown =
    q.k === "commit"
      ? commitShown(q, turn)
      : q.k === "pr"
        ? prShown(q, turn)
        : q.k === "release"
          ? releaseShown(q)
          : q.k === "call"
            ? callShown(q, turn)
            : q.k === "aprompt"
              ? apromptShown(q, turn)
              : q.k === "session"
                ? sessionShown(q)
                : itemShown(q);
  const step = PICK_STEPS[q.k] || `this project's ${RT[q.rt].many}`,
    link = webUrl(shown.link);
  return (
    <>
      <h2>{shown.title}</h2>
      <p class="meta">{shown.meta}</p>
      <div class="row">
        <button
          class="btn"
          id="pv"
          title={`The one before, among ${step} (←)`}
          disabled={j <= 0}
          onClick={(e) => keepFocus(e.currentTarget, "same", () => stepPick(-1))}
        >
          ← Previous
        </button>
        <button
          class="btn"
          id="nx"
          title={`The one after, among ${step} (→)`}
          disabled={j < 0 || j >= list.length - 1}
          onClick={(e) => keepFocus(e.currentTarget, "same", () => stepPick(1))}
        >
          Next →
        </button>
        {link && (
          <a class="btn" href={link} target="_blank" rel="noopener">
            {`${forgeOf(link)} ↗`}
          </a>
        )}
        {turn >= 0 && (
          <button
            class="btn"
            data-pk={`turn:${turn}`}
            onClick={(e) => keepFocus(e.currentTarget, "other", () => openRow(e, `turn:${turn}`))}
          >
            Its turn
          </button>
        )}
        <button
          class="btn"
          id="zt"
          onClick={(e) => keepFocus(e.currentTarget, "same", () => pick(q.k, q.i, true, q.rt))}
        >
          Zoom to it
        </button>
        {q.k === "session" && (
          <button
            class="btn"
            id="fitS"
            title="Fit its lane, its subagents' rows opened and its forks', to the timeline's height; Restore at the top gives back the layout before"
            onClick={(e) =>
              keepFocus(e.currentTarget, "same", () => {
                if (sessionLane[q.i] < 0) pick(q.k, q.i, true);
                fitLanes(q.i);
              })
            }
          >
            Fit session
          </button>
        )}
        <TargetTools t={q} close={closePick} />
      </div>
      <TargetNotes id="v-markers" t={q} />
      <PickLanes q={q} />
      <div class="facts">{shown.facts}</div>
      {/* The pick's own: its boxes that scroll start at their top on another. */}
      <Fragment key={`${q.k}:${q.rt ?? ""}:${q.i}`}>{shown.body}</Fragment>
    </>
  );
}
