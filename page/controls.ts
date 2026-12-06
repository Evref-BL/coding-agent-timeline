// The header's controls: their pop-ups, the project, the scope and the
// legend.

import {
  AP,
  D,
  EXPORT_KEEP,
  KINDS,
  N,
  P,
  REPORT,
  RT,
  S,
  apKind,
  cap,
  counted,
  dataStart,
  kindMark,
  noun,
  nowRel,
  numWord,
  work,
} from "./data.ts";
import { COST_TIP, WORK_TIP, esc, fmtN, fmtUsd, fmtWork, priceTip } from "./format.ts";
import { MARKS_KEY, SCOPES, SCOPE_KEY, hiddenMarks, markOn, setMark, state, view } from "./state.ts";
import { allScopes, scopeLabel } from "./search.ts";
import { $, projSel } from "./dom.ts";
import { buildPrSteps, relayout, vzoom } from "./layout.ts";
import { buildRunning } from "./lanes.ts";
import { drawAll } from "./draw.ts";
import { buildOverview } from "./overview.ts";
import { setView, zoomAt } from "./pointer.ts";
import { hideTip } from "./hover.ts";
import { renderPanel } from "./panel.ts";

// ---- Controls -------------------------------------------------------------
// A pop-up opens leftwards from its button, rightwards where that would leave the screen.
export function placePop(pop) {
  pop.style.left = pop.style.right = "";
  if (!pop.hidden && pop.getBoundingClientRect().left < 8) {
    pop.style.left = "0";
    pop.style.right = "auto";
  }
}
// All the data holds, its agents' work in the same terms as the counts of
// the view.
{
  const w = work(-Infinity, Infinity, () => true),
    out = P.reduce((sum, p) => sum + (p.tk ? p.tk[1] : 0), 0);
  const cost = P.reduce((sum, p) => sum + (p.c || 0), 0),
    part = (text, tip) => `<span title="${esc(tip)}">${esc(text)}</span>`;
  $("sub").innerHTML =
    [
      counted(S.length, "session"),
      counted(P.filter((p) => p.k < 3).length, "prompt"),
      part(fmtWork(w.turns) + " agent worktime", "The turns, " + WORK_TIP),
      counted(N, "tool call"),
      counted(D.commits.length, "commit"),
      counted(D.prs.length, "PR"),
      counted(D.releases.length, "release"),
      fmtN(out) + " " + noun(out, "output token"),
      part(fmtUsd(cost) + " at API prices", "What the turns " + COST_TIP + priceTip(w.models.keys())),
    ]
      .map((x) => (x.startsWith("<span") ? x : esc(x)))
      .join(" · ") +
    esc(
      (D.built
        ? ` · built ${new Date(D.built).toLocaleString([], { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}`
        : "") +
        (D.span
          ? ` · ${REPORT ? "a session's report" : "an exported view"}${D.left?.length ? ", without " + D.left.map((k) => EXPORT_KEEP[k].split(":")[0].toLowerCase()).join(", ") : ""}`
          : ""),
    );
}
$("side").checked = state.side;
$("notes").checked = state.notes;
$("q").value = state.q;
projSel.innerHTML =
  `<option value="-1">All projects</option>` +
  D.projects
    .map((p, i): [string, number] => [p, i])
    .sort((x, y) => x[0].localeCompare(y[0]))
    .map(([p, i]) => `<option value="${i}">${esc(p)}</option>`)
    .join("");
projSel.onchange = () => {
  state.project = +projSel.value;
  refilter();
};
export function refilter() {
  buildRunning();
  buildPrSteps();
  buildOverview();
  relayout();
  renderPanel();
}
// Subagents' rows and their buttons come and go with their calls.
$("side").onchange = (e) => {
  state.side = e.target.checked;
  relayout();
  renderPanel();
};
$("notes").onchange = (e) => {
  state.notes = e.target.checked;
  drawAll();
};
let qTimer;
function renderScope() {
  const label = scopeLabel();
  $("scopeBtn").textContent = label;
  $("scopeBtn").title = "Search in: " + label.toLowerCase();
  $("q").placeholder = allScopes()
    ? "Search everything"
    : state.scope.size
      ? "Search " + label.toLowerCase().replace(/ \+ /g, ", ")
      : "Search nothing";
  $("scopePop").innerHTML =
    `<ul class="list"><li><label><input type="checkbox" data-scope="*"${allScopes() ? " checked" : ""}> <b>Everything</b></label></li>` +
    Object.entries(SCOPES)
      .map(
        ([k, [name, what]]) =>
          `<li><label><input type="checkbox" data-scope="${esc(k)}"${state.scope.has(k) ? " checked" : ""}> <span>${esc(name)}</span> <span class="what">${esc(what)}</span></label>` +
          `<button class="btn only" data-only="${esc(k)}" title="Search ${esc(name.toLowerCase())} only">Only</button></li>`,
      )
      .join("") +
    `</ul>`;
  $("scopePop")
    .querySelectorAll("[data-scope]")
    .forEach(
      (b) =>
        (b.onchange = () => {
          const k = b.dataset.scope;
          if (k === "*") state.scope = new Set(b.checked ? Object.keys(SCOPES) : []);
          else if (b.checked) state.scope.add(k);
          else state.scope.delete(k);
          setScope();
        }),
    );
  $("scopePop")
    .querySelectorAll("[data-only]")
    .forEach(
      (b) =>
        (b.onclick = () => {
          state.scope = new Set([b.dataset.only]);
          setScope();
        }),
    );
}
function setScope() {
  try {
    localStorage.setItem(SCOPE_KEY, JSON.stringify(Object.keys(SCOPES).filter((k) => !state.scope.has(k))));
  } catch {}
  renderScope();
  if (state.q) {
    drawAll();
    renderPanel();
  }
}
$("scopeBtn").onclick = () => {
  const open = $("scopePop").hidden;
  $("scopePop").hidden = !open;
  placePop($("scopePop"));
  $("scopeBtn").setAttribute("aria-expanded", String(open));
};
renderScope();
$("q").oninput = (e) => {
  clearTimeout(qTimer);
  qTimer = setTimeout(() => {
    state.q = e.target.value.trim().toLowerCase();
    drawAll();
    renderPanel();
  }, 150);
};
document.querySelectorAll<HTMLElement>("#presets button").forEach(
  (b) =>
    (b.onclick = () => {
      if (b.dataset.span === "all") setView(dataStart - 3600, nowRel + 3600);
      else {
        const w = +b.dataset.span,
          c = Math.min((view.a + view.b) / 2, nowRel - w / 2 + 1800);
        setView(c - w / 2, c + w / 2);
      }
      b.setAttribute("aria-pressed", "true");
    }),
);
$("zin").onclick = () => zoomAt((view.a + view.b) / 2, 0.5);
$("vin").onclick = () => vzoom(1.35, 0);
$("vout").onclick = () => vzoom(1 / 1.35, 0);
$("zout").onclick = () => zoomAt((view.a + view.b) / 2, 2);

// Legend: the row order of a session's lane, top to bottom.
const sw = (c) => `<i style="background:${c}"></i>`;
const tri = `<svg width="10" height="10" viewBox="0 0 10 10"><path d="M1 1h8L5 8z" fill="var(--ink)"/></svg>`;
const dia = `<svg width="10" height="10" viewBox="0 0 10 10"><path d="M5 0l5 5-5 5-5-5z" fill="var(--ink)"/></svg>`;
const tick = `<svg width="6" height="10" viewBox="0 0 6 10"><rect x="2" y="0" width="2" height="10" fill="var(--ink)"/></svg>`;
const prBar = `<svg width="22" height="10" viewBox="0 0 22 10"><rect x="0" y="2" width="22" height="6" rx="2" fill="var(--pr)"/><rect x="20" y="2" width="2" height="6" fill="var(--ink-2)"/></svg>`;
const prOpen = `<svg width="22" height="10" viewBox="0 0 22 10"><rect x=".5" y="2.5" width="21" height="5" rx="2" fill="none" stroke="var(--ink-3)" stroke-dasharray="3 2"/></svg>`;
const life = `<svg width="18" height="10" viewBox="0 0 18 10"><line x1="0" y1="5.5" x2="16" y2="5.5" stroke="var(--axis)"/><rect x="15.5" y="1.5" width="2" height="8" fill="var(--ink-2)"/></svg>`;
const run = (c) =>
  `<svg width="18" height="10" viewBox="0 0 18 10"><rect x="0" y="2" width="18" height="6" rx="2" fill="var(--${c})" opacity=".55"/></svg>`;
const forkMark = `<svg width="10" height="12" viewBox="0 0 10 12"><path d="M5 0v4" stroke="var(--ink-2)" stroke-dasharray="2 2"/><circle cx="5" cy="7.5" r="3.2" fill="none" stroke="var(--ink-2)"/></svg>`;
const prClosed = `<svg width="22" height="10" viewBox="0 0 22 10"><rect x=".5" y="2.5" width="21" height="5" rx="2" fill="none" stroke="var(--ink-3)"/></svg>`;
const faded = `<i style="background:var(--ink-2);opacity:.42"></i>`;
const msgMark = `<svg width="6" height="10" viewBox="0 0 6 10"><rect x="2.25" y="4" width="1.5" height="4" fill="var(--ink-2)"/></svg>`;
const answerMark = `<svg width="6" height="10" viewBox="0 0 6 10"><rect x="2" y="1" width="2" height="7" fill="var(--ink)"/></svg>`;
const subTri = `<svg width="10" height="10" viewBox="0 0 10 10"><path d="M1 1h8L5 8z" fill="${apKind >= 0 ? `var(--${KINDS[apKind].c})` : "var(--ink-2)"}"/></svg>`;
const errDot = `<svg width="8" height="10" viewBox="0 0 8 10"><rect x="1" y="6" width="6" height="3" rx="1" fill="var(--critical)"/></svg>`;
const compactMark = `<svg width="10" height="12" viewBox="0 0 10 12"><path d="M5 0v12" stroke="var(--ink-2)" stroke-dasharray="2 2"/><path d="M1.5 3.5L5 6l3.5-2.5" fill="none" stroke="var(--ink-2)"/></svg>`;
const ctxMark = `<svg width="14" height="10" viewBox="0 0 14 10"><path d="M1 8V6h4V3h3v5h5" fill="none" stroke="var(--ink-2)" stroke-width="1.3"/></svg>`;
// The largest context of any turn: the scale of every session's context row.
export const CTX_MAX = P.reduce((m, p) => Math.max(m, p.cx || 0), 0);
const apiMark = `<svg width="10" height="10" viewBox="0 0 10 10"><circle cx="5" cy="5" r="3" fill="none" stroke="var(--critical)" stroke-width="1.4"/></svg>`;
// Its marks by what they belong to: a session's lane, its calls, the
// repositories, each plugin's resources. A click on a mark hides it on the
// timeline, or shows it again; on a group's name, all of the group's.
const LEGEND = [
  [
    "Sessions",
    [
      ["prompt", tri, "Prompt", "A prompt: yours, a command, a peer's message or a notification"],
      ...(AP.length
        ? [
            [
              "aprompt",
              subTri,
              "Subagent prompt",
              "What a subagent was told, in its own row: the prompt that started it, and each sent to it after",
            ],
          ]
        : []),
      [
        "msg",
        msgMark,
        "Agent message",
        "A message the agent wrote, a short tick under the prompt row: point at it to read it",
      ],
      [
        "answer",
        answerMark,
        "Answer",
        "What the agent wrote after its last call in the turn, a taller tick under the prompt row: point at it to read it",
      ],
      ["error", errDot, "Error", "A call that failed"],
      [
        "compaction",
        compactMark,
        "Compaction",
        "Where the agent's context was compacted: Claude Code summarised the conversation so far, and the agent went on from the summary",
      ],
      ["branch", forkMark, "Branch", "Where a session branched from the one above it: a fork or a resume"],
      ["apiError", apiMark, "API error", "A request to the model's API that failed, then was retried"],
      ...(CTX_MAX
        ? [
            [
              "+context",
              ctxMark,
              "Context",
              "A row under each session's calls: the size of its context turn by turn, each turn's largest request, on one scale for every session. It drops where the context was compacted. Off until clicked, as it makes every session's lane taller",
            ],
          ]
        : []),
    ],
  ],
  [
    "Calls",
    [
      ...KINDS.map((k, i) => [
        kindMark[i],
        sw(`var(--${k.c})`),
        esc(k.n),
        `Tool calls of this kind. A session's ${numWord(KINDS.length)} thin rows follow this order, top to bottom`,
      ]),
      [
        "subagent",
        faded,
        "Subagent",
        "A call made by a subagent: faded in its session's rows, at full strength in a row of its own, which its session's card opens",
      ],
    ],
  ],
  [
    "Repositories",
    [
      ["commit", tick, "Commit"],
      ["pr", prBar, "PR", "A pull or merge request, from opened to merged"],
      ["prOpen", prOpen, "Open", "A PR still open"],
      ["prClosed", prClosed, "Closed", "A PR closed without merging"],
      ["release", dia, "Release"],
    ],
  ],
  ...RT.map((t) => [
    cap(t.many),
    [
      [
        "life:" + t.key,
        life,
        esc(cap(t.one)),
        `When the ${t.one} existed: from its making, or its first call, to its deletion, marked by a bar, or to its last call`,
      ],
      ["run:" + t.key, run(t.color), "Running", `When the ${t.one} was running`],
    ],
  ]),
];
export function renderLegend() {
  $("legend").innerHTML = LEGEND.map(([group, marks], g) => {
    const all = marks.every(([key]) => !markOn(key));
    return (
      `<span class="grp"><b data-grp="${g}" title="${all ? "Show" : "Hide"} all of these on the timeline">${esc(group)}</b>` +
      marks
        .map(([key, icon, text, tip]) => {
          const off = !markOn(key);
          return `<span data-mark="${esc(key)}"${off ? ` class="off"` : ""} title="${tip ? esc(tip) + "\n" : ""}${off ? "Hidden on the timeline: click to show" : "Click to hide on the timeline"}">${icon}${text}</span>`;
        })
        .join("") +
      `</span>`
    );
  }).join("");
}
$("legend").addEventListener("click", (e) => {
  const m = e.target.closest("[data-mark]"),
    g = e.target.closest("[data-grp]");
  if (m) setMark(m.dataset.mark, !markOn(m.dataset.mark));
  else if (g) {
    const keys = LEGEND[+g.dataset.grp][1].map(([key]) => key),
      off = keys.every((k) => !markOn(k));
    keys.forEach((k) => setMark(k, off));
  } else return;
  try {
    localStorage.setItem(MARKS_KEY, JSON.stringify([...hiddenMarks]));
  } catch {}
  state.hover = null;
  hideTip();
  renderLegend();
  buildPrSteps();
  relayout();
});
renderLegend();
