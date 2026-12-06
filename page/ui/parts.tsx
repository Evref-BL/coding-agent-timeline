// The parts the panel's views share: sections that fold, facts, bars, the
// buttons that solo or hide lanes, the rows a press acts on, and the lists of
// a turn's messages, subagents and calls.

import { Fragment, type ComponentChildren } from "preact";
import type { AgentPrompt, Prompt } from "../../lib/data.ts";
import { signal, type ReadonlySignal } from "@preact/signals";
import {
  AP,
  D,
  FC,
  FMSG,
  KINDS,
  P,
  agentName,
  cDe,
  cF,
  cFail,
  cK,
  cS,
  cT,
  counted,
  fCls,
  fMsg,
  pEnd,
} from "../data.ts";
import { apiReason, dateOf, dfSec, fmtN, fmtWork } from "../format.ts";
import { panel } from "../dom.ts";
import { flushRenders } from "./flush.ts";
import { state, toggled, view } from "../state.ts";
import { groupNames } from "../draw.ts";
import { select } from "../hover.ts";
import { pick } from "../picks.ts";
import { hideLanes, selectMsg, soloLanes } from "../panel.ts";

// ---- Sections ---------------------------------------------------------------
// The sections shut, by id, which the page keeps.
const SHUT_KEY = "usage-timeline.shut";
const shut = signal<ReadonlySet<string>>(
  new Set(
    (() => {
      try {
        const v = JSON.parse(localStorage.getItem(SHUT_KEY) || "[]");
        return Array.isArray(v) ? v : [];
      } catch {
        return [];
      }
    })(),
  ),
);
/** The panel's sections shut, by id. */
export const shutSections: ReadonlySignal<ReadonlySet<string>> = shut;
/** Shuts the section `id`, or opens it, and keeps it so. */
export function toggleSection(id: string) {
  shut.value = toggled(shut.peek(), [id], !shut.peek().has(id));
  try {
    localStorage.setItem(SHUT_KEY, JSON.stringify([...shut.peek()]));
  } catch {}
}

/** A section under a title that shuts and opens it: a button, which says
 * whether the section is open. */
export const Section = ({
  id,
  title,
  tip,
  children,
}: {
  id: string;
  title: ComponentChildren;
  tip?: string;
  children: ComponentChildren;
}) => (
  <section class={shut.value.has(id) ? "sec shut" : "sec"} data-sec={id}>
    <h3 class="tog">
      <button class="plain" title={tip} aria-expanded={!shut.value.has(id)} onClick={() => toggleSection(id)}>
        {title}
      </button>
    </h3>
    <div class="body">{children}</div>
  </section>
);

/** A section listing the first `max` of `list`, titled with how many there
 * are; nothing for an empty list. Each row's key is its item, an index or
 * an id, unless `keyOf` gives one. */
export function ListSection<T>({
  id,
  title,
  list,
  row,
  max = 60,
  keyOf = (x) => x as string | number,
}: {
  id: string;
  title: string;
  list: T[];
  row: (x: T) => ComponentChildren;
  max?: number;
  keyOf?: (x: T, j: number) => string | number;
}) {
  if (!list.length) return null;
  return (
    <Section id={id} title={`${title} · ${list.length.toLocaleString()}`}>
      <ul class="list">
        {list.slice(0, max).map((x, j) => (
          <Fragment key={keyOf(x, j)}>{row(x)}</Fragment>
        ))}
      </ul>
      {list.length > max && <p class="meta">{`The first ${max} are listed.`}</p>}
    </Section>
  );
}

// ---- Facts and bars -----------------------------------------------------------
/** A fact: its label and its value, with what it means in its tooltip. */
export const Fact = ({ label, tip, children }: { label: string; tip?: string; children: ComponentChildren }) => (
  <div title={tip}>
    <span>{label}</span>
    <b>{children}</b>
  </div>
);

/** What `work` in data.ts found, as facts. A turn's, given its length,
 * leave out what its own facts say: its worktime when it is that length,
 * its model when it used one. */
export function workFacts(w, length: number | null = null) {
  const turn = length != null;
  const n = w.compactions.length,
    asked = w.compactions.filter((e) => e[2]).length,
    reasons = new Map<string, number>();
  w.errors.forEach((e) => {
    const r = apiReason(e[4]);
    reasons.set(r, (reasons.get(r) || 0) + 1);
  });
  const models: [string, number][] = [...w.models].sort((x, y) => y[1] - x[1]);
  return [
    w.span > 0 && (
      <Fact
        key="span"
        label="Session length"
        tip="From each session's first activity to its last, summed over the sessions"
      >
        {fmtWork(w.span)}
      </Fact>
    ),
    (!turn || Math.abs(w.turns - length) >= 1) && (
      <Fact
        key="turns"
        label="Agent worktime"
        tip="The turns, each from its prompt to the main agent's last message or the end of its last call, never past the next prompt, less the time it waited for your answers. A wait on a permission prompt is not told apart: it stays in"
      >
        {fmtWork(w.turns)}
      </Fact>
    ),
    <Fact
      key="tools"
      label="In tool calls"
      tip="The main agent's calls, less those that wait for your answer: calls that ran at once count once, and a subagent's work is in the call that started it"
    >
      {fmtWork(w.tools) + (w.turns > 0 ? " " : "")}
      {w.turns > 0 && <span class="meta">{`· ${Math.round(Math.min(1, w.tools / w.turns) * 100)}% of it`}</span>}
    </Fact>,
    w.asked > 0 && (
      <Fact
        key="asked"
        label="Waiting for your answers"
        tip="The agent's questions to you, and the plans it asked you to approve"
      >
        {fmtWork(w.asked)}
      </Fact>
    ),
    (!turn || models.length > 1) && (
      <Fact key="models" label="Models" tip="The model requests, subagents' included">
        {models.length
          ? models.map(([m, k], j) => (
              <Fragment key={m}>
                {j > 0 && <br />}
                {m + " "}
                <span class="meta">{`· ${counted(k, "request")}`}</span>
              </Fragment>
            ))
          : "—"}
      </Fact>
    ),
    <Fact
      key="context"
      label="Largest context"
      tip="The most the main agent sent the model at once: its input, with what it read from the cache and wrote to it"
    >
      {w.context ? fmtN(w.context) + " tokens" : "—"}
    </Fact>,
    <Fact
      key="compactions"
      label="Compactions"
      tip="Claude Code summarised the conversation to free the agent's context, and the agent went on from the summary"
    >
      {n ? (
        <>
          {n.toLocaleString() + " "}
          <span class="meta">{`· ${!asked ? "automatic" : asked === n ? "asked for" : `${n - asked} automatic, ${asked} asked for`}`}</span>
        </>
      ) : (
        "None"
      )}
    </Fact>,
    <Fact
      key="errors"
      label="API errors"
      tip="Requests to the model's API that failed, then were retried: the HTTP status, or the connection's error"
    >
      {w.errors.length ? (
        <>
          {w.errors.length.toLocaleString() + " "}
          <span class="meta">{`· ${[...reasons]
            .sort((x, y) => y[1] - x[1])
            .map(([r, k]) => `${r}${k > 1 ? " ×" + k : ""}`)
            .join(", ")}`}</span>
        </>
      ) : (
        "None"
      )}
    </Fact>,
  ].filter(Boolean);
}

/** A kind of call's colour, from the stylesheet: it follows the theme. */
export const kindColour = (k: number) => `var(--${KINDS[k].c}, var(--ink-2))`;

/** How many calls of each kind, as bars against the most. */
export function KindBars({ counts }: { counts: number[] }) {
  const max = Math.max(1, ...counts);
  return (
    <div class="bars">
      {KINDS.map((k, i) => (
        <Fragment key={i}>
          <span>{k.n}</span>
          <div class="track">
            <div class="fill" style={{ width: `${(counts[i] / max) * 100}%`, background: kindColour(i) }} />
          </div>
          <span class="n">{counts[i].toLocaleString()}</span>
        </Fragment>
      ))}
    </div>
  );
}

// ---- Lanes ------------------------------------------------------------------
/** The lanes of `keys` in the group `g` that are shown: those hidden
 * already, or in a group hidden, are left out. */
export const shownOf = (g: string, keys: Iterable<string>) =>
  [...new Set(keys)].filter((k) => !state.hiddenLanes.has(k) && !state.hiddenLanes.has("g:" + g));

/** "Show only" and "Hide" for the lanes `by`, by group. */
const LaneButtons = ({
  by,
  only,
  hide,
  soloTip,
  muteTip,
}: {
  by: Record<string, string[]>;
  only: string;
  hide: string;
  soloTip: string;
  muteTip: string;
}) => (
  <div class="row lanes">
    <button
      class="btn"
      data-act="only"
      title={soloTip}
      onClick={(e) => keepFocus(e.currentTarget, "same", () => soloLanes(by))}
    >
      {only}
    </button>
    <button
      class="btn"
      data-act="hide"
      title={muteTip}
      onClick={(e) => keepFocus(e.currentTarget, "same", () => hideLanes(by))}
    >
      {hide}
    </button>
  </div>
);

/** What the panel offers for the lanes of what was found or picked, `keys`
 * in the group `g`: to show them alone in their group, as their S would, or
 * to hide them, as their × would. `whose` names them: "theirs" for the
 * lanes that hold what was found, "own" for what was found itself. Nothing
 * once none of them is shown. */
export function LaneSet({ g, keys, whose }: { g: string; keys: string[]; whose: "theirs" | "own" }) {
  const ks = shownOf(g, keys);
  if (!ks.length) return null;
  const [one, many] = groupNames(g),
    n = ks.length;
  const what =
    whose === "theirs" ? (n === 1 ? `its ${one}` : `their ${n} ${many}`) : n === 1 ? `this ${one}` : `these ${n}`;
  return (
    <LaneButtons
      by={{ [g]: ks }}
      only={`Show only ${what}`}
      hide={`Hide ${what}`}
      soloTip={`Solo: the ${many} show only ${what}, until the S of their group's header shows all again`}
      muteTip={`Mute: ${what} leave${n === 1 ? "s" : ""} the timeline and the counts, as with their ×, until “Hidden” at the top brings ${n === 1 ? "it" : "them"} back`}
    />
  );
}

/** "Show only all found" and "Hide all found": the lanes of all that a
 * search found, each group's, `parts` giving each kind's group and lanes. */
export function AllFoundLanes({ parts }: { parts: [g: string, keys: string[]][] }) {
  const by: Record<string, string[]> = {};
  for (const [g, keys] of parts) {
    const ks = shownOf(g, keys);
    if (ks.length) by[g] = [...new Set([...(by[g] || []), ...ks])];
  }
  const gs = Object.keys(by);
  if (!gs.length) return null;
  const what = gs
    .map((g) => {
      const n = by[g].length,
        [one, many] = groupNames(g);
      return `${n} ${n === 1 ? one : many}`;
    })
    .join(", ");
  return (
    <LaneButtons
      by={by}
      only="Show only all found"
      hide="Hide all found"
      soloTip={`Solo in each group the lanes found or holding what was found: ${what}; the S of a group's header shows its lanes all again`}
      muteTip={`Mute the lanes found or holding what was found: ${what}; “Hidden” at the top brings them back`}
    />
  );
}

// ---- Focus --------------------------------------------------------------------
/** The controls of the panel that take the focus, in order: none disabled,
 * nor in a section shut. */
const controls = () =>
  [...(panel as HTMLElement).querySelectorAll<HTMLElement>("button, a[href], input, select, [role=button]")].filter(
    (c) => !(c as HTMLButtonElement).disabled && c.getClientRects().length > 0,
  );

/** What a press shows in the panel, as the press says, never guessed from
 * what the render kept: "same", the view it was in, as a step, a pick in or
 * out, S or × do, and a repository's row or name, which shows its lane on
 * the timeline; "other", another view, as a row, a name or a link that opens
 * an item does, and Close. */
export type Shows = "same" | "other";

/** Runs `act`, a press of `control` in the panel, and renders what it
 * changed. Where it shows another view, the panel scrolls to its top, and
 * the focus the control had goes to the panel itself; in the same view, the
 * scroll stays, and where the press takes the control away, disables it or
 * hides it, the focus goes to the control now at its place, the next one,
 * else the one before: never to the page. */
export function keepFocus(control: HTMLElement, shows: Shows, act: () => void) {
  const had = document.activeElement === control,
    at = controls().indexOf(control);
  act();
  flushRenders();
  if (shows === "other") {
    panel.scrollTop = 0;
    if (had) panel.focus();
    return;
  }
  if (!had) return;
  if (control.isConnected && control.getClientRects().length > 0 && !(control as HTMLButtonElement).disabled) return;
  const after = controls();
  (after.length ? after[Math.max(0, Math.min(at, after.length - 1))] : panel).focus();
}

/** Runs `act`, a key's that changes what the panel shows, as `keepFocus`
 * does where the focus is in the panel; elsewhere, the focus stays, and
 * another view scrolls the panel to its top all the same. */
export function keyKeepsFocus(shows: Shows, act: () => void) {
  const had = document.activeElement;
  if (had instanceof HTMLElement && panel.contains(had)) return keepFocus(had, shows, act);
  act();
  flushRenders();
  if (shows === "other") panel.scrollTop = 0;
}

/** What makes text a button where it cannot be a `<button>`: a name in a
 * line, which a button would keep from wrapping, or a box of text that
 * scrolls. The keyboard reaches it, and Enter or Space presses it, as a
 * click does; the focus stays in the panel as what it shows changes. */
export const pressable = (shows: Shows, press: (e: MouseEvent) => void) => ({
  role: "button" as const,
  tabIndex: 0,
  onClick: (e: MouseEvent) => keepFocus(e.currentTarget as HTMLElement, shows, () => press(e)),
  onKeyDown: (e: KeyboardEvent) => {
    if ((e.key !== "Enter" && e.key !== " ") || e.altKey || e.ctrlKey || e.metaKey) return;
    e.preventDefault();
    (e.currentTarget as HTMLElement).click();
  },
});

// ---- Rows ---------------------------------------------------------------------
type Data = { [data: `data-${string}`]: string | number | undefined };

/** A row of a list that a press acts on, `press`, which `shows` the same
 * view or another: a button that fills the row, laid out as the row was,
 * its text still selected as text. `pressed` says whether what it picks is
 * picked, for a row that picks something in and out; `current` that it is
 * the one selected. The focus stays in the panel as what it shows changes. */
export function ClickRow({
  class: kind,
  title,
  pressed,
  current,
  shows,
  press,
  children,
  ...data
}: Data & {
  class?: string;
  title?: string;
  pressed?: boolean;
  current?: boolean;
  shows: Shows;
  press: (e: MouseEvent) => void;
  children: ComponentChildren;
}) {
  return (
    <li class={kind ? `click ${kind}` : "click"} {...data}>
      <button
        class="plain"
        title={title}
        aria-pressed={pressed}
        aria-current={current || undefined}
        onClick={(e) => keepFocus(e.currentTarget, shows, () => press(e))}
      >
        {children}
      </button>
    </li>
  );
}

/** A row that opens what it names, as `openRow` does `what`: another view. */
export const OpenRow = ({
  what,
  zoom = false,
  class: kind,
  children,
}: {
  what: string;
  zoom?: boolean;
  class?: string;
  children: ComponentChildren;
}) => (
  <ClickRow
    class={kind}
    data-pk={what}
    data-z={zoom ? "1" : undefined}
    shows="other"
    press={(e) => openRow(e, what, zoom)}
  >
    {children}
  </ClickRow>
);

// ---- A turn's lists -------------------------------------------------------------
/** Opens what a row names, `what` as "turn:k", "item:rt:i" or "kind:i": a
 * turn by its prompt, anything else in a view of its own, brought into view
 * when it is out of it, or to the middle of the view with `zoom`. A press on
 * a link in the row only follows the link. */
export function openRow(e: MouseEvent, what: string, zoom = false) {
  if ((e.target as Element).closest("a")) return;
  const [k, a, b] = what.split(":");
  if (k === "turn") return select(+a, pEnd[+a] < view.a || P[+a].t > view.b);
  if (k === "item") return pick("item", +b, zoom || "out", +a);
  pick(k, +a, zoom || "out");
}

/** Whether the message at `off`, or the answer with `ans`, of the turn `k`
 * of `kind`, "msg" for a session's, "amsg" for a subagent's, is the one
 * selected. */
const selected = (kind: "msg" | "amsg", k: number, off: number, ans: boolean) => {
  const m = state.msgSel;
  return !!m && m.kind === kind && m.k === k && m.ans === ans && (ans || m.off === off);
};

/** A turn's messages before its answer, the first 200, each with its time;
 * a click selects one. `p` is a prompt, of `kind`, a session's or a
 * subagent's, at `k`. */
export function Messages({
  id,
  p,
  kind,
  k,
  tip,
}: {
  id: string;
  p: Prompt | AgentPrompt;
  kind: "msg" | "amsg";
  k: number;
  tip: string;
}) {
  if (!p.mx || !p.mx.length) return null;
  const shown = p.mx.slice(0, 200),
    // Two messages at the same second: the first is the one selected.
    on = shown.findIndex(([off]) => selected(kind, k, off, false));
  return (
    <Section id={id} title={`Messages · ${p.mx.length}`} tip={tip}>
      <ul class="list">
        {shown.map(([off, text], j) => (
          <ClickRow
            key={j}
            class={j === on ? "stack on" : "stack"}
            data-msg={off}
            title="Select it on the timeline"
            current={j === on}
            shows="same"
            press={() => selectMsg(kind, k, off, false)}
          >
            <span class="when">{dfSec.format(dateOf(p.t + off))}</span>
            <span class="said">{text}</span>
          </ClickRow>
        ))}
      </ul>
      {p.mx.length > 200 && <p class="meta">The first 200 are listed.</p>}
    </Section>
  );
}

/** A turn's answer, which a press selects: a box of text that scrolls. */
export function Answer({ p, kind, k }: { p: Prompt | AgentPrompt; kind: "msg" | "amsg"; k: number }) {
  const off = p.aa?.[0] ?? 0,
    on = selected(kind, k, off, true);
  return (
    <div
      class={on ? "text answer go on" : "text answer go"}
      data-msg={off}
      data-ans="1"
      title="Select it on the timeline"
      aria-current={on || undefined}
      {...pressable("same", () => selectMsg(kind, k, off, true))}
    >
      {p.a}
    </div>
  );
}

/** The subagents a turn told, `js` their first prompts, each opening its
 * turn. */
export const Subagents = ({ id, js }: { id: string; js: number[] }) => (
  <ListSection
    id={id}
    title="Subagents"
    list={js}
    row={(j) => (
      <OpenRow what={`aprompt:${j}`}>
        <span class="when">{dfSec.format(dateOf(AP[j].t))}</span>
        <span class="what">
          {`↳ ${agentName(AP[j].g)}${AP[j].x ? " " : ""}`}
          {AP[j].x && <span class="meta">{AP[j].x.slice(0, 120)}</span>}
        </span>
      </OpenRow>
    )}
  />
);

/** What a failed call's error said, without the tag some tools wrap it in. */
export const failMessage = (f: number) => FMSG[fMsg[f]].replace(/^<tool_use_error>/, "");

/** A turn's calls, the first `max`, each opening its call in the middle of
 * the view. */
export function Calls({ id, calls, max = 80 }: { id: string; calls: number[]; max?: number }) {
  const shown = calls.slice(0, max);
  if (!shown.length) return null;
  return (
    <Section id={id} title={`Calls${calls.length > shown.length ? ` (first ${shown.length})` : ""}`}>
      <ul class="list">
        {shown.map((i) => (
          <OpenRow key={i} class={cFail[i] >= 0 ? "stack" : undefined} what={`call:${i}`} zoom>
            <span class="line">
              <span class="when">{dfSec.format(dateOf(cS[i]))}</span>
              <span class="what">
                <i
                  style={{
                    display: "inline-block",
                    width: "8px",
                    height: "8px",
                    borderRadius: "2px",
                    background: kindColour(cK[i]),
                    opacity: cF[i] & 1 ? 0.45 : 1,
                  }}
                />
                {` ${D.tools[cT[i]]} `}
                <span class="meta mono">{D.details[cDe[i]]}</span>
              </span>
              {cF[i] & 2 ? (
                <span class="err" style={{ marginLeft: "auto" }}>
                  ✕
                </span>
              ) : null}
            </span>
            {cFail[i] >= 0 && <span class="msg mono">{`${FC[fCls[cFail[i]]]}: ${failMessage(cFail[i])}`}</span>}
          </OpenRow>
        ))}
      </ul>
    </Section>
  );
}
