// The legend: the timeline's marks by what they belong to, a session's lane,
// its calls, the repositories, each plugin's resources. Each mark is a button
// that hides it on the timeline or shows it again; a group's name, all of the
// group's.

import { type ComponentChildren } from "preact";
import { render } from "./render.ts";
import { AP, KINDS, RT, apKind, cap, kindMark, numWord } from "../data.ts";
import { $ } from "../dom.ts";
import { markOn } from "../state.ts";
import { setMarks } from "../controls.ts";
import { measureHeld } from "../layout.ts";

/** A mark: its key, its icon, its name and what it means; and its full
 * name, where another group's mark has the same short one. */
type Mark = [key: string, icon: ComponentChildren, text: string, tip?: string, full?: string];

const swatch = (c: string) => <i style={{ background: c }} />;
const tri = (fill: string) => (
  <svg width="10" height="10" viewBox="0 0 10 10">
    <path d="M1 1h8L5 8z" fill={fill} />
  </svg>
);

const noteMark = (
  <svg width="10" height="10" viewBox="0 0 10 10">
    <circle cx="5" cy="5" r="2.6" fill="none" stroke="var(--ink-3)" />
  </svg>
);
const msgMark = (
  <svg width="6" height="10" viewBox="0 0 6 10">
    <rect x="2.25" y="5" width="1.5" height="4" fill="var(--ink-2)" />
  </svg>
);
const answerMark = (
  <svg width="6" height="10" viewBox="0 0 6 10">
    <rect x="2" y="1" width="2" height="8" fill="var(--ink)" />
  </svg>
);
const errMark = (
  <svg width="8" height="10" viewBox="0 0 8 10">
    <rect x="1" y="6" width="6" height="3" rx="1" fill="var(--critical)" />
  </svg>
);
const compactMark = (
  <svg width="10" height="12" viewBox="0 0 10 12">
    <path d="M5 0v12" stroke="var(--ink-2)" stroke-dasharray="2 2" />
    <path d="M1.5 3.5L5 6l3.5-2.5" fill="none" stroke="var(--ink-2)" />
  </svg>
);
const forkMark = (
  <svg width="10" height="12" viewBox="0 0 10 12">
    <path d="M5 0v4" stroke="var(--ink-2)" stroke-dasharray="2 2" />
    <circle cx="5" cy="7.5" r="3.2" fill="none" stroke="var(--ink-2)" />
  </svg>
);
const apiMark = (
  <svg width="10" height="10" viewBox="0 0 10 10">
    <circle cx="5" cy="5" r="3" fill="none" stroke="var(--critical)" stroke-width="1.4" />
  </svg>
);
const ctxMark = (
  <svg width="14" height="10" viewBox="0 0 14 10">
    <path d="M1 8V6h4V3h3v5h5" fill="none" stroke="var(--ink-2)" stroke-width="1.3" />
  </svg>
);
// Stems of a request's measure: one dotted, unknown.
const stems = (dotted: boolean) => (
  <svg width="14" height="10" viewBox="0 0 14 10">
    <path
      d={dotted ? "M2 10V6M5 10V1M11 10V4" : "M2 10V6M5 10V1M8 10V7M11 10V4"}
      stroke="var(--ink-2)"
      stroke-width="1.5"
    />
    {dotted && <path d="M8 10V1" stroke="var(--ink-3)" stroke-width="1.5" stroke-dasharray="1.5 1.5" />}
  </svg>
);
const costMark = stems(true),
  stemMark = stems(false);
const inputMark = (
  <svg width="14" height="10" viewBox="0 0 14 10">
    {[
      [2, 4, 1, 1],
      [6, 7, 1, 1],
      [10, 5, 3, 1],
    ].map(([x, read, written, fresh]) => (
      <g key={x}>
        <rect x={x} y={10 - read} width="1.5" height={read} fill="var(--ink-3)" />
        <rect x={x} y={10 - read - written} width="1.5" height={written} fill="var(--ink-2)" />
        <rect x={x} y={10 - read - written - fresh} width="1.5" height={fresh} fill="var(--ink)" />
      </g>
    ))}
  </svg>
);
const tick = (
  <svg width="6" height="10" viewBox="0 0 6 10">
    <rect x="2" y="0" width="2" height="10" fill="var(--ink)" />
  </svg>
);
const prBar = (
  <svg width="22" height="10" viewBox="0 0 22 10">
    <rect x="0" y="2" width="22" height="6" rx="2" fill="var(--pr)" />
    <rect x="20" y="2" width="2" height="6" fill="var(--ink-2)" />
  </svg>
);
const prOpen = (
  <svg width="22" height="10" viewBox="0 0 22 10">
    <rect x=".5" y="2.5" width="21" height="5" rx="2" fill="none" stroke="var(--ink-3)" stroke-dasharray="3 2" />
  </svg>
);
const prClosed = (
  <svg width="22" height="10" viewBox="0 0 22 10">
    <rect x=".5" y="2.5" width="21" height="5" rx="2" fill="none" stroke="var(--ink-3)" />
  </svg>
);
const dia = (
  <svg width="10" height="10" viewBox="0 0 10 10">
    <path d="M5 0l5 5-5 5-5-5z" fill="var(--ink)" />
  </svg>
);
// A mark each kind of resource has: made anew for each.
const life = () => (
  <svg width="18" height="10" viewBox="0 0 18 10">
    <line x1="0" y1="5.5" x2="16" y2="5.5" stroke="var(--axis)" />
    <rect x="15.5" y="1.5" width="2" height="8" fill="var(--ink-2)" />
  </svg>
);
const run = (c: string) => (
  <svg width="18" height="10" viewBox="0 0 18 10">
    <rect x="0" y="2" width="18" height="6" rx="2" fill={`var(--${c})`} opacity=".55" />
  </svg>
);
const faded = <i style={{ background: "var(--ink-2)", opacity: 0.42 }} />;

/** The marks, a session's rows in their order, top to bottom; and the
 * group's tip, where it needs one. */
function marks(): [group: string, marks: Mark[], tip?: string][] {
  const measures = (
    [
      ["+context", ctxMark, "Context", "Each turn's largest request, a subagent's by prompt, in tokens"],
      [
        "+cost",
        costMark,
        "Cost",
        "Each request's cost at API list prices. A dotted line: its model has no known price",
      ],
      [
        "+input",
        inputMark,
        "Input",
        "Each request's input, in tokens, bottom to top: read from the cache, written to it, new",
      ],
      ["+output", stemMark, "Output", "Each request's output, in tokens, its reasoning included"],
    ] as Mark[]
  ).filter(([key]) => measureHeld(key.slice(1)));
  return [
    [
      "Sessions",
      [
        ["prompt", tri("var(--ink)"), "Prompt", "A prompt: yours, a command or a peer's message"],
        [
          "+notification",
          noteMark,
          "Notification",
          "A notification the agent got as a prompt, such as a background task's end",
        ],
        ...(AP.length
          ? [
              [
                "aprompt",
                tri(apKind >= 0 ? `var(--${KINDS[apKind].c})` : "var(--ink-2)"),
                "Subagent",
                "What a subagent was told, in its own row: the prompt that started it, and each sent to it after",
                "Subagent prompt",
              ] as Mark,
            ]
          : []),
        ["msg", msgMark, "Message", "A message the agent wrote: point at it to read it"],
        [
          "answer",
          answerMark,
          "Answer",
          "What the agent wrote after its last call in the turn: point at it to read it",
        ],
        [
          "compaction",
          compactMark,
          "Compaction",
          "Where the agent's context was compacted: its host summarised the conversation so far, and the agent went on from the summary",
        ],
        ["branch", forkMark, "Branch", "Where a session branched from the one above it: a fork or a resume"],
        ["apiError", apiMark, "API error", "A request to the model's API that failed, then was retried"],
      ],
    ],
    [
      "Calls",
      [
        ...KINDS.map((k, i): Mark => [
          kindMark[i],
          swatch(`var(--${k.c})`),
          k.n,
          `Tool calls of this kind. A session's ${numWord(KINDS.length)} thin rows follow this order, top to bottom`,
        ]),
        [
          "subagent",
          faded,
          "Subagent",
          "A call made by a subagent: faded in its session's rows, at full strength in its own row",
        ],
        ["error", errMark, "Error", "A call that failed: a red line under it"],
      ],
    ],
    ...(measures.length
      ? [
          ["Measure", measures, "A row under each lane for each measure shown, each on its own scale"] as [
            string,
            Mark[],
            string,
          ],
        ]
      : []),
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
    ...RT.map((t): [string, Mark[]] => [
      cap(t.many),
      [
        [
          "life:" + t.key,
          life(),
          cap(t.one),
          `When the ${t.one} existed: from its making, or its first call, to its deletion, marked by a bar, or to its last call`,
        ],
        ["run:" + t.key, run(t.color), "Running", `When the ${t.one} was running`],
      ],
    ]),
  ];
}

/** Each group's name, which is pressed while all its marks show, and its
 * marks, each pressed while it shows. */
function Legend({ groups }: { groups: [group: string, marks: Mark[], tip?: string][] }) {
  return (
    <>
      {groups.map(([group, list, tip], g) => {
        const shown = list.filter(([key]) => markOn(key)).length;
        return (
          <span class="grp" key={group}>
            <button
              data-grp={g}
              aria-pressed={shown === list.length ? "true" : shown ? "mixed" : "false"}
              title={`${tip ? tip + "\n" : ""}${shown ? "Hide" : "Show"} all of these on the timeline`}
              onClick={() =>
                setMarks(
                  list.map(([key]) => key),
                  !shown,
                )
              }
            >
              {group}
            </button>
            {list.map(([key, icon, text, tip, full]) => {
              const on = markOn(key);
              return (
                <button
                  key={key}
                  data-mark={key}
                  class={on ? undefined : "off"}
                  aria-pressed={on}
                  aria-label={full}
                  title={`${tip ? tip + "\n" : ""}${on ? "Click to hide on the timeline" : "Hidden on the timeline: click to show"}`}
                  onClick={() => setMarks([key], !on)}
                >
                  {icon}
                  {text}
                </button>
              );
            })}
          </span>
        );
      })}
    </>
  );
}

/** Puts the legend in its place over the timeline. */
export function mountLegend() {
  render(<Legend groups={marks()} />, $("legend"));
}
