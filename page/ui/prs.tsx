// The pull request sheet: what each pull request took, and whether it
// lasted, in three views of the page's whole data. Pull requests lists them
// by repository; Over time gives the cost of a merged one by week beside the
// share that lasted; Two groups splits them by the session filter. The
// count of pull requests merged, in the counts, opens it; Esc, or a click
// beside it, closes it.

import type { ComponentChildren } from "preact";
import { useLayoutEffect, useRef } from "preact/hooks";
import { signal } from "@preact/signals";
import { render } from "./render.ts";
import { $ } from "../dom.ts";
import { env } from "../environment.ts";
import { D, cap, noun } from "../data.ts";
import { dfDay, dateOf, fmtUsd, fmtWork, prNum } from "../format.ts";
import { filterCount, keptByFilter } from "../filter.ts";
import { pick, showLaneOf } from "../picks.ts";
import { setView } from "../pointer.ts";
import {
  after,
  FOLLOW_UP,
  WORKED,
  byWeek,
  groups,
  outcome,
  personTime,
  spend,
  type Group,
  type Middle,
  type Week,
} from "../prs-data.ts";
import { MIN_UNITS } from "../../lib/stats.ts";

const open = signal(false),
  view = signal<"list" | "weeks" | "groups">("list"),
  order = signal<"cost" | "time" | "date">("cost"),
  asTable = signal(false);
export function openPrs(from: Element | null = env.active()) {
  env.adopt($("prsSheet"), from);
  open.value = true;
}
env.onLeave(() => {
  const dialog = $("prs") as HTMLDialogElement | null;
  if (dialog?.open) dialog.close();
  open.value = false;
});

// The kinds of token a request's cost splits into, in the page's first
// colours, in their fixed order.
const KINDS = ["Input", "Written to the cache", "Read from the cache", "Output", "Web searches"];
const KIND_COLOR = ["var(--k0)", "var(--k1)", "var(--k2)", "var(--k3)", "var(--ink-3)"];
const DAYS = FOLLOW_UP / 86400;

/** The pull request on the timeline: picked, its work and its life in
 * view, its lane shown. */
function go(i: number) {
  open.value = false;
  const p = D.prs[i],
    end = p.m ?? p.c ?? p.a,
    a = Math.min(p.a, p.w?.[0] ?? p.a),
    b = Math.max(end, p.w?.[1] ?? end),
    pad = Math.max(60, (b - a) * 0.05);
  pick("pr", i);
  setView(a - pad, b + pad);
  showLaneOf({ k: "pr", i });
}

const Seg = <T extends string>({ value, set, options }: { value: T; set: (v: T) => void; options: [T, string][] }) => (
  <span class="seg">
    {options.map(([v, label]) => (
      <button key={v} type="button" aria-pressed={value === v} onClick={() => set(v)}>
        {label}
      </button>
    ))}
  </span>
);

const fmtMiddle = (m: Middle | null, f: (x: number) => string) =>
  !m ? "none" : m.enough ? `${f(m.mid)} (${f(m.low ?? 0)} to ${m.high == null ? "?" : f(m.high)})` : f(m.mid);
const fmtLasting = (x: { settled: number; lasted: number; waiting: number }) =>
  (x.settled ? `${x.lasted} of ${x.settled}` : "none settled") + (x.waiting ? `, ${x.waiting} waiting` : "");

// ---- Pull requests --------------------------------------------------------

/** Whether any pull request's requests searched the web. */
const WEB = WORKED.some((i) => (D.prs[i].ck?.[4] ?? 0) > 0);

function Bar({ ck, max }: { ck: readonly number[]; max: number }) {
  return (
    <span class="pr-bar" aria-hidden="true">
      {ck.map((c, k) =>
        c > 0 ? (
          <i
            key={k}
            style={{ width: `${(100 * c) / max}%`, background: KIND_COLOR[k] }}
            title={`${KINDS[k]}: ${fmtUsd(c)}`}
          />
        ) : null,
      )}
    </span>
  );
}

function List() {
  const by = order.value,
    key = (i: number) => {
      const p = D.prs[i];
      return by === "cost" ? (p.co ?? 0) : by === "time" ? (p.aw ?? 0) : (p.m ?? p.c ?? p.a);
    };
  const rows = WORKED.slice().sort((x, y) => key(y) - key(x));
  const repos = [...new Set(rows.map((i) => D.prs[i].r))].sort((x, y) => x.localeCompare(y));
  const kinds = (i: number) => (D.prs[i].ck ?? []) as readonly number[],
    max = Math.max(...rows.map((i) => kinds(i).reduce((s, c) => s + c, 0)), 0.01);
  const { these, others, none, from } = spend(),
    rest = D.prs.length - WORKED.length;
  return (
    <>
      <div class="pr-tools">
        <span>Sort by</span>
        <Seg
          value={by}
          set={(v) => (order.value = v)}
          options={[
            ["cost", "Cost"],
            ["time", "Agent's time"],
            ["date", "Date"],
          ]}
        />
        <span class="pr-legend" aria-label="The cost's kinds of token">
          {KINDS.slice(0, WEB ? 5 : 4).map((k, j) => (
            <span key={k}>
              <i class="sw" style={{ background: KIND_COLOR[j] }} /> {k}
            </span>
          ))}
        </span>
      </div>
      <table class="pr-table">
        <thead>
          <tr>
            <th>Pull request</th>
            <th>At API prices</th>
            <th title="The agent's time on its branch">Agent</th>
            <th title="The person's time: waits for their answer, then replies after the agent's">Person</th>
            <th title={`What followed its merge within ${DAYS} days`}>After merge</th>
            <th>Size</th>
          </tr>
        </thead>
        {repos.map((r) => (
          <tbody key={r}>
            <tr class="pr-repo">
              <th colSpan={6}>{r}</th>
            </tr>
            {rows
              .filter((i) => D.prs[i].r === r)
              .map((i) => {
                const p = D.prs[i],
                  what = outcome(p);
                return (
                  <tr key={i}>
                    <td>
                      <button type="button" class="pr-go" onClick={() => go(i)} title="Show its work on the timeline">
                        <b>{prNum(p)}</b> {p.x}
                      </button>
                    </td>
                    <td class="num">
                      <Bar ck={kinds(i)} max={max} />
                      {fmtUsd(p.co ?? 0)}
                      <span class="sub"> · {(p.rq ?? 0).toLocaleString()}</span>
                    </td>
                    <td class="num">{fmtWork(p.aw ?? 0)}</td>
                    <td class="num" title={`Waits ${fmtWork(p.pw?.[0] ?? 0)}, replies ${fmtWork(p.pw?.[1] ?? 0)}`}>
                      {fmtWork(personTime(p))}
                    </td>
                    <td>
                      {after(p).length
                        ? cap(
                            after(p)
                              .map(([how, by]) => `${how.toLowerCase()} by ${by.map((n) => "#" + n).join(", ")}`)
                              .join("; "),
                          )
                        : what}
                    </td>
                    <td class="num">
                      +{p.ad.toLocaleString()} −{p.de.toLocaleString()}
                      {p.nf != null && <span class="sub"> · {counted(p.nf, "file")}</span>}
                    </td>
                  </tr>
                );
              })}
          </tbody>
        ))}
        <tfoot>
          {from > 0 && others != null && (
            <tr>
              <th
                colSpan={6}
                title="Requests before it were not read: from the page's window, or from 30 days before the first day the build was given"
              >
                Requests read from {dfDay.format(dateOf(from))}
              </th>
            </tr>
          )}
          {(
            [
              ["On these pull requests", these, ""],
              ["On other pull requests", others, "Requests on the branch of a pull request this page does not hold"],
              [
                "On no pull request",
                none,
                "Requests on no branch of a pull request: on main, in a workspace or a chat",
              ],
            ] as const
          ).map(([what, cost, tip]) =>
            cost == null ? null : (
              <tr key={what}>
                <th title={tip}>{what}</th>
                <td class="num">{fmtUsd(cost)}</td>
                <td colSpan={4} />
              </tr>
            ),
          )}
        </tfoot>
      </table>
      {rest > 0 && (
        <p class="meta">
          {rest} more {noun(rest, "pull request")} on the page {rest === 1 ? "has" : "have"} no request placed on{" "}
          {rest === 1 ? "it" : "them"}.
        </p>
      )}
    </>
  );
}

const counted = (n: number, one: string) => `${n.toLocaleString()} ${noun(n, one)}`;

// ---- Over time ------------------------------------------------------------

const W = 640,
  LEFT = 48,
  RIGHT = 8;

/** A y axis of three lines from 0 to `max`, labelled by `f`. */
function Grid({ max, h, f }: { max: number; h: number; f: (v: number) => string }) {
  return (
    <g class="grid">
      {[0, 0.5, 1].map((q) => (
        <g key={q}>
          <line x1={LEFT} x2={W - RIGHT} y1={h - q * (h - 10)} y2={h - q * (h - 10)} />
          <text x={LEFT - 6} y={h - q * (h - 10) + 4} text-anchor="end">
            {f(q * max)}
          </text>
        </g>
      ))}
    </g>
  );
}

function Weeks() {
  const weeks = byWeek();
  if (!weeks.length) return <p class="meta">No merged pull request on the page holds placed work.</p>;
  const band = (W - LEFT - RIGHT) / weeks.length,
    x = (j: number) => LEFT + band * (j + 0.5),
    H = 150,
    H2 = 90,
    half = Math.min(14, band / 3);
  const max = Math.max(...weeks.map((w) => w.cost?.high ?? w.cost?.mid ?? 0), 0.01),
    y = (v: number) => H - (v / max) * (H - 10);
  const label = (w: Week) => dfDay.format(dateOf(w.at));
  const every = Math.ceil(weeks.length / 8);
  const tip = (w: Week) =>
    `Week of ${label(w)}: ${counted(w.merged.length, "pull request")} merged, median ${fmtMiddle(w.cost, fmtUsd)}` +
    (w.cost && !w.cost.enough ? `, too few for an interval (${MIN_UNITS} needed)` : "");
  if (asTable.value)
    return (
      <table class="pr-table">
        <thead>
          <tr>
            <th>Week of</th>
            <th>Merged</th>
            <th>Median cost (95% interval)</th>
            <th>Lasted</th>
          </tr>
        </thead>
        <tbody>
          {weeks.map((w) => (
            <tr key={w.at}>
              <td>{label(w)}</td>
              <td class="num">{w.merged.length}</td>
              <td class="num">{fmtMiddle(w.cost, fmtUsd)}</td>
              <td class="num">{fmtLasting(w)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    );
  return (
    <>
      <h3>Cost of a merged pull request: median, with its 95% interval</h3>
      <svg class="pr-chart" viewBox={`0 0 ${W} ${H + 20}`} role="img" aria-label="Median cost by week">
        <Grid max={max} h={H} f={fmtUsd} />
        {weeks.map((w, j) =>
          w.cost ? (
            <g key={w.at}>
              <title>{tip(w)}</title>
              <rect class="hit" x={x(j) - band / 2} y={0} width={band} height={H} />
              {w.cost.enough && w.cost.low != null && (
                <line class="iv" x1={x(j)} x2={x(j)} y1={y(w.cost.low)} y2={y(w.cost.high ?? max)} />
              )}
              <circle class={w.cost.enough ? "mid" : "mid few"} cx={x(j)} cy={y(w.cost.mid)} r={4} />
            </g>
          ) : null,
        )}
        {weeks.map((w, j) =>
          j % every ? null : (
            <text key={w.at} class="tick" x={x(j)} y={H + 16} text-anchor="middle">
              {label(w)}
            </text>
          ),
        )}
      </svg>
      <h3>Share that lasted {DAYS} days after their merge, neither reverted nor followed up</h3>
      <svg class="pr-chart" viewBox={`0 0 ${W} ${H2 + 20}`} role="img" aria-label="Share that lasted by week">
        <Grid max={1} h={H2} f={(v) => Math.round(v * 100) + "%"} />
        {weeks.map((w, j) => {
          const share = w.settled ? w.lasted / w.settled : 0,
            top = H2 - share * (H2 - 10);
          return (
            <g key={w.at}>
              <title>{`Week of ${label(w)}: ${fmtLasting(w)} lasted`}</title>
              <rect class="hit" x={x(j) - band / 2} y={0} width={band} height={H2} />
              {w.settled > 0 && share === 0 && <line class="iv" x1={x(j) - half} x2={x(j) + half} y1={H2} y2={H2} />}
              {share > 0 && (
                <path
                  class="lasted"
                  d={`M${x(j) - half},${H2}V${Math.min(H2, top + 4)}q0,-4 4,-4H${x(j) + half - 4}q4,0 4,4V${H2}Z`}
                />
              )}
              {w.waiting ? (
                <text class="tick" x={x(j)} y={H2 + 16} text-anchor="middle">
                  {w.waiting} waiting
                </text>
              ) : null}
            </g>
          );
        })}
      </svg>
    </>
  );
}

// ---- Two groups -----------------------------------------------------------

/** One measure of both groups: a row of dots each, on a shared log scale,
 * with the median and its interval. */
function Strip({
  title,
  both,
  of,
  mid,
  f,
}: {
  title: string;
  both: [Group, Group];
  of: (i: number) => number;
  mid: (g: Group) => Middle | null;
  f: (v: number) => string;
}) {
  const all = both.flatMap((g) => g.merged.map(of)).filter((v) => v > 0);
  if (!all.length)
    return (
      <>
        <h3>{title}</h3>
        <p class="meta">None on these pull requests.</p>
      </>
    );
  const lo = Math.floor(Math.log10(Math.min(...all))),
    hi = Math.max(lo + 1, Math.ceil(Math.log10(Math.max(...all)))),
    x = (v: number) => LEFT + 80 + ((Math.log10(Math.max(v, 10 ** lo)) - lo) / (hi - lo)) * (W - LEFT - 80 - 40),
    ROW = 28;
  const ticks = Array.from({ length: hi - lo + 1 }, (_, j) => 10 ** (lo + j));
  return (
    <>
      <h3>{title}</h3>
      <svg class="pr-chart" viewBox={`0 0 ${W} ${ROW * 2 + 22}`} role="img" aria-label={title}>
        <g class="grid">
          {ticks.map((t) => (
            <g key={t}>
              <line x1={x(t)} x2={x(t)} y1={0} y2={ROW * 2} />
              <text x={x(t)} y={ROW * 2 + 16} text-anchor="middle">
                {f(t)}
              </text>
            </g>
          ))}
        </g>
        {both.map((g, r) => {
          const m = mid(g),
            cy = ROW * r + ROW / 2;
          return (
            <g key={g.name} class={`grp g${r}`}>
              <text class="name" x={0} y={cy + 4}>
                {g.name}
              </text>
              {m?.enough && m.low != null && (
                <rect
                  class="iv"
                  x={x(m.low)}
                  y={cy - 7}
                  width={Math.max(2, x(m.high ?? 10 ** hi) - x(m.low))}
                  height={14}
                >
                  <title>{`${g.name}: median ${fmtMiddle(m, f)}`}</title>
                </rect>
              )}
              {m && (
                <line class="med" x1={x(m.mid)} x2={x(m.mid)} y1={cy - 9} y2={cy + 9}>
                  <title>{`${g.name}: median ${fmtMiddle(m, f)}`}</title>
                </line>
              )}
              {g.merged.map((i) => (
                <circle key={i} class="dot" cx={x(of(i))} cy={cy} r={4}>
                  <title>{`${prNum(D.prs[i])} ${D.prs[i].x}: ${f(of(i))}`}</title>
                </circle>
              ))}
            </g>
          );
        })}
      </svg>
    </>
  );
}

function Groups() {
  const count = filterCount.value;
  if (!count)
    return (
      <p class="meta">
        Give a filter over the timeline: it splits the merged pull requests in two, those a session it keeps worked on
        and the others.
      </p>
    );
  const both = groups(keptByFilter);
  if (asTable.value)
    return (
      <table class="pr-table">
        <thead>
          <tr>
            <th>Group</th>
            <th>Merged</th>
            <th>Median cost (95% interval)</th>
            <th>Agent's time</th>
            <th>Person's time</th>
            <th>Lasted</th>
          </tr>
        </thead>
        <tbody>
          {both.map((g) => (
            <tr key={g.name}>
              <td>{g.name}</td>
              <td class="num">{g.merged.length}</td>
              <td class="num">{fmtMiddle(g.cost, fmtUsd)}</td>
              <td class="num">{fmtMiddle(g.agent, fmtWork)}</td>
              <td class="num">{fmtMiddle(g.person, fmtWork)}</td>
              <td class="num">{fmtLasting(g)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    );
  return (
    <>
      <p class="meta">
        {both
          .map((g) => `${g.name}: ${counted(g.merged.length, "merged pull request")}, ${fmtLasting(g)} lasted.`)
          .join(" ")}{" "}
        A bar is a median's 95% interval, for {MIN_UNITS} pull requests or more.
      </p>
      <Strip title="At API prices" both={both} of={(i) => D.prs[i].co ?? 0} mid={(g) => g.cost} f={fmtUsd} />
      <Strip title="Agent's time" both={both} of={(i) => D.prs[i].aw ?? 0} mid={(g) => g.agent} f={fmtWork} />
      <Strip title="Person's time" both={both} of={(i) => personTime(D.prs[i])} mid={(g) => g.person} f={fmtWork} />
    </>
  );
}

// ---- The sheet ------------------------------------------------------------

function Sheet() {
  const v = view.value;
  const body: Record<typeof v, ComponentChildren> = { list: <List />, weeks: <Weeks />, groups: <Groups /> };
  return (
    <>
      <h2 id="prsTitle">What each pull request took</h2>
      <p class="meta">
        The page's pull requests, by the requests that ran on their branches, and what followed their merge. Esc closes
        this.
      </p>
      <div class="pr-tools">
        <Seg
          value={v}
          set={(x) => (view.value = x)}
          options={[
            ["list", "Pull requests"],
            ["weeks", "Over time"],
            ["groups", "Two groups"],
          ]}
        />
        {v !== "list" && (
          <label class="tog">
            <input
              type="checkbox"
              checked={asTable.value}
              onChange={(e) => (asTable.value = e.currentTarget.checked)}
            />
            Table
          </label>
        )}
      </div>
      {body[v]}
    </>
  );
}

function PrsSheet() {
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
      id="prs"
      aria-labelledby="prsTitle"
      ref={dialog}
      onCancel={() => (open.value = false)}
      onClose={(e) => {
        if (!e.currentTarget.open) open.value = false;
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) open.value = false;
      }}
    >
      {shown && <Sheet />}
    </dialog>
  );
}

/** Puts the sheet, closed, in its place in the page. */
export function mountPrs() {
  render(<PrsSheet />, $("prsSheet"));
}
