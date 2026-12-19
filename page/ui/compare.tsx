// The comparison sheet: the sessions the filter keeps against the others,
// by what one unit of their work took, a person's turn and a merged pull
// request, as compare answers. The page's whole data, whatever its view.
// The filter's count opens it; Esc, or a click beside it, closes it.

import { useLayoutEffect, useMemo, useRef } from "preact/hooks";
import { signal } from "@preact/signals";
import { render } from "./render.ts";
import { $ } from "../dom.ts";
import { opens } from "../open.ts";
import { env } from "../environment.ts";
import { D } from "../data.ts";
import { fmtN, fmtUsd, fmtWork, noPrice } from "../format.ts";
import { filterCount, filterProblem, keptByFilter } from "../filter.ts";
import { NOW } from "../prs-data.ts";
import { FilterInput } from "./filter.tsx";
import { compare } from "../../lib/comparison.ts";
import type { Both, GroupFacts, Middle, PrMeasure, TurnMeasure } from "../../lib/comparison.ts";
import { MIN_UNITS } from "../../lib/stats.ts";

const open = signal(false);
opens(open);
export function openCompare(from: Element | null = env.active()) {
  env.adopt($("compareSheet"), from);
  open.value = true;
}
env.onLeave(() => {
  const dialog = $("compare") as HTMLDialogElement | null;
  if (dialog?.open) dialog.close();
  open.value = false;
});

const NAMES = ["Kept by the filter", "The others"];
const usd = (c: number) => (c > 0 && c < 0.1 ? "$" + c.toFixed(3) : fmtUsd(c)),
  share = (x: number) => Math.round(x * 100) + "%",
  count = (x: number) => (+x.toFixed(1)).toLocaleString();

/** Each measure of a turn: its name, how it reads, and whether it is a
 * share, drawn from 0 to 100%. */
const TURN: [TurnMeasure, string, (x: number) => string, boolean?][] = [
  ["cost", "Cost at API prices", usd],
  ["tokens", "Tokens", fmtN],
  ["requests", "Model requests", count],
  ["context", "Largest context", fmtN],
  ["cached", "Input read from the cache", share, true],
  ["agent", "Agent's time", fmtWork],
  ["reply", "Person's reply before it", fmtWork],
  ["slow", "Time in slow calls and answers", fmtWork],
  ["subagents", "Turns that ran subagents", share, true],
  ["asked", "Turns that asked the person", share, true],
  ["failed", "Turns with a failed call", share, true],
  ["loop", "Turns that made a failed call again, unchanged", share, true],
  ["verified", "Edited turns whose checks passed", share, true],
];
const PR: [PrMeasure, string, (x: number) => string][] = [
  ["cost", "Cost at API prices", usd],
  ["size", "Cost per 100 changed lines", usd],
  ["agent", "Agent's time", fmtWork],
  ["person", "Person's time", fmtWork],
];

const fmtMiddle = (m: Middle | null, f: (x: number) => string) =>
  !m ? "none" : m.low != null && m.high != null ? `${f(m.mid)} (${f(m.low)} to ${f(m.high)})` : f(m.mid);

/** A measure's two medians, each a tick on its interval, on one scale from
 * 0: a hollow tick where too few units make no interval. */
function Pair({ both, unit }: { both: Both; unit?: boolean }) {
  const W = 200,
    ends = [both.a, both.b].flatMap((m) => (m ? [m.mid, m.high ?? m.mid] : [])),
    max = unit ? 1 : Math.max(...ends, 0) || 1,
    x = (v: number) => 4 + (v / max) * (W - 8);
  return (
    <svg class="pr-chart cmp-pair" viewBox={`0 0 ${W} 24`} aria-hidden="true">
      {[both.a, both.b].map((m, r) =>
        m ? (
          <g key={r} class={`g${r}`}>
            {m.low != null && m.high != null && (
              <rect class="band" x={x(m.low)} y={2 + r * 11} width={Math.max(2, x(m.high) - x(m.low))} height={9} />
            )}
            <line
              class={m.low == null ? "tick few" : "tick"}
              x1={x(m.mid)}
              x2={x(m.mid)}
              y1={1 + r * 11}
              y2={12 + r * 11}
            />
          </g>
        ) : null,
      )}
    </svg>
  );
}

function Rows({ rows, of }: { rows: [string, string, (x: number) => string, boolean?][]; of: Record<string, Both> }) {
  return (
    <tbody>
      {rows.map(([k, label, f, unit]) => {
        const b = of[k];
        return (
          <tr key={k}>
            <th scope="row">
              {label}
              {b.apart && (
                <span class="cmp-apart" title="Their intervals do not overlap">
                  {" "}
                  ≠
                </span>
              )}
            </th>
            <td class="num">{fmtMiddle(b.a, f)}</td>
            <td class="num">{fmtMiddle(b.b, f)}</td>
            <td>
              <Pair both={b} unit={unit} />
            </td>
            <td class="num sub">
              {(b.a?.n ?? 0).toLocaleString()} · {(b.b?.n ?? 0).toLocaleString()}
            </td>
          </tr>
        );
      })}
    </tbody>
  );
}

const top = (xs: [string, number][]) => xs.map(([x, s]) => `${x || "none"} ${share(s)}`).join(", ");
const counted = (n: number, what: string) => `${n.toLocaleString()} ${what}${n === 1 ? "" : "s"}`;

/** What a group holds, in a line. */
function Holds({ g, name, r }: { g: GroupFacts; name: string; r: number }) {
  const l = g.lasting;
  return (
    <p class="meta">
      <i class={`sw g${r}`} /> <b>{name}</b>: {counted(g.turns, "turn")} in {counted(g.sessions, "session")},{" "}
      {counted(g.prs, "merged pull request")}
      {g.prs
        ? `, lasted: ${l.settled ? `${l.lasted} of ${l.settled}` : "none settled"}${l.waiting ? `, ${l.waiting} waiting` : ""}`
        : ""}
      {g.turns ? `. ${top(g.hosts)}; ${top(g.models)}; ${top(g.projects)}.` : "."}
    </p>
  );
}

function Sheet() {
  const n = filterCount.value,
    problem = filterProblem.value;
  // The filter's sessions, read again only when it changes.
  const c = useMemo(
    () =>
      n && n.kept < n.total
        ? compare(
            D,
            (s) => keptByFilter(s),
            (s) => !keptByFilter(s),
            NOW,
            (m) => !noPrice(m),
          )
        : null,
    [n],
  );
  return (
    <>
      <h2 id="compareTitle">Two ways of working</h2>
      <p class="meta">
        The sessions the filter keeps against the others, by what a unit of their work took: a person's turn, from their
        prompt to their next, with its subagents' work; and a merged pull request. Each figure is a median, or a share
        of the turns, with its 95% interval from {MIN_UNITS} units on. The groups chose themselves: a difference says
        where to look, not why. Esc closes this.
      </p>
      <div class="pr-tools">
        <label class="pr-filter">
          Filter <FilterInput placeholder="host:codex" />
        </label>
      </div>
      {!c ? (
        <p class="meta">{problem || "A filter splits the sessions: those it keeps, and the others."}</p>
      ) : (
        <>
          {c.groups.map((g, r) => (
            <Holds key={r} g={g} name={NAMES[r]} r={r} />
          ))}
          <table class="pr-table cmp-table">
            <thead>
              <tr>
                <th scope="col">A person's turn</th>
                <th scope="col">{NAMES[0]}</th>
                <th scope="col">{NAMES[1]}</th>
                <th scope="col" />
                <th scope="col" class="num">
                  Turns
                </th>
              </tr>
            </thead>
            <Rows rows={TURN} of={c.turn} />
            {c.groups.some((g) => g.prs) && (
              <>
                <thead>
                  <tr>
                    <th scope="col">A merged pull request</th>
                    <th scope="col" />
                    <th scope="col" />
                    <th scope="col" />
                    <th scope="col" class="num">
                      Merged
                    </th>
                  </tr>
                </thead>
                <Rows rows={PR} of={c.pr} />
              </>
            )}
          </table>
          <p class="meta">
            ≠ marks the measures whose two intervals do not overlap. A pull request is a group's when one of its
            sessions worked on it, so one may be in both.
          </p>
        </>
      )}
    </>
  );
}

function CompareSheet() {
  const dialog = useRef<HTMLDialogElement>(null),
    shown = open.value;
  useLayoutEffect(() => {
    if (shown && dialog.current.open && !dialog.current.matches(":modal")) dialog.current.close();
    if (shown && !dialog.current.open) dialog.current.showModal();
    else if (!shown && dialog.current.open) dialog.current.close();
  }, [shown]);
  return (
    <dialog
      class="keys prs"
      id="compare"
      aria-labelledby="compareTitle"
      ref={dialog}
      onCancel={() => (open.value = false)}
      onClose={(e) => {
        if (!e.currentTarget.open) open.value = false;
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) open.value = false;
      }}
      // Esc in its filter field closes it too, instead of emptying the field
      // and with it the page's filter.
      onKeyDownCapture={(e) => {
        if (e.key === "Escape" && e.target instanceof HTMLInputElement) {
          e.preventDefault();
          open.value = false;
        }
      }}
    >
      {shown && <Sheet />}
    </dialog>
  );
}

/** Puts the sheet, closed, in its place in the page. */
export function mountCompare() {
  render(<CompareSheet />, $("compareSheet"));
}
