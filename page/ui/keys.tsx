// The sheet of keys and gestures: every key and gesture the page has, in the
// platform's keys. ? and the ? button open it; Esc, or a click beside it,
// closes it.

import { Fragment, type ComponentChildren } from "preact";
import { render } from "./render.ts";
import { useLayoutEffect, useRef } from "preact/hooks";
import { signal } from "@preact/signals";
import { $, MAC } from "../dom.ts";
import { opens } from "../open.ts";
import { env } from "../environment.ts";

// Whether the sheet shows.
const open = signal(false);
opens(open);
export function openKeys(from: Element | null = env.active()) {
  // Its dialog opens in the surface the key or the button was in.
  env.adopt($("keysSheet"), from);
  open.value = true;
}
// A surface taken out takes the sheet with it, closed.
env.onLeave(() => {
  const dialog = $("keys") as HTMLDialogElement | null;
  if (dialog?.open) dialog.close();
  open.value = false;
});

/** Keys, each in its cap, a space apart. */
const k = (...keys: string[]) =>
  keys.map((key, i) => (
    <Fragment key={key}>
      {i > 0 && " "}
      <kbd>{key}</kbd>
    </Fragment>
  ));

type Row = [gesture: ComponentChildren, meaning: ComponentChildren];

function sections(): [title: string, rows: Row[]][] {
  const mod = MAC ? "⌘" : "Ctrl",
    alt = MAC ? "⌥" : "Alt";
  return [
    [
      "Timeline",
      [
        [<>Drag, scroll sideways, or {k("⇧")}-scroll</>, "Move in time"],
        ...(env.timeAsked ? [["Press or drag on the time axis", "Show the time there"] satisfies Row] : []),
        [
          <>
            {k(mod)}-scroll, pinch, {k("+", "−")}
          </>,
          "Zoom",
        ],
        ["Double-click", "Zoom in there; on the time axis, add a marker"],
        [
          <>
            {k("←", "→")}, {k("⇧←", "⇧→")}
          </>,
          "With nothing selected, move a tenth of the view, or a whole view",
        ],
        [<>{k("Z", "⇧Z")}, ↶ ↷</>, "Back and forth through the ranges looked at"],
        ["Click or drag in the range strip", "Move the range there, or resize it by an edge; Esc drops the drag"],
        [<>{k("⇧")}-drag in the range strip</>, "Pick another range"],
        [<>{k("Home", "End")}</>, "Move the range to either end"],
        [<>{k("P")}, Moment</>, "The picture of the moment pointed at"],
      ],
    ],
    [
      "Selection and panel history",
      [
        ["Click a timeline mark", "Open it in the panel"],
        [k("←", "→"), "The one before and after"],
        [k("⇧←", "⇧→"), "Your prompt before and after"],
        [<>{MAC ? k("⌘[", "⌘]") : k("Alt+←", "Alt+→")}, ‹ ›</>, "Back and forth through what was selected"],
        [<>{k(alt)}-scroll over the panel</>, "Up: previous selection. Down: next selection."],
        [<>{k("Esc")}, Clear</>, "Clear the selection, the search and the outlines"],
      ],
    ],
    [
      "Lanes and layout",
      [
        [<>{k(alt)}-scroll over the timeline</>, "Change row height; over a session header, change its rows only"],
        ["Fit, Restore", "Fit the lanes shown to the timeline's height; give back the layout before"],
        ["Drag a lane header", "Move the lane"],
        ["S on a lane header", "Show it alone in its group (solo)"],
        [
          <>
            {k(mod)}-click, {k("⇧")}-click S
          </>,
          "Add one, add a range",
        ],
        [<>{k(alt)}-click S</>, "Solo safe: no solo hides it"],
        [
          <>
            {k(mod)}- or {k("⇧")}-scroll over the lane headers
          </>,
          "Scroll the lanes",
        ],
        ["× on a lane header", "Hide it (mute)"],
        [
          <>Drag a session's lane header by its lower edge, {k(alt)}-scroll over it</>,
          "Its rows taller or shorter; double-click the edge to reset",
        ],
        ["Compact", "Each session and subagent in one band of calls, its header on one line"],
        ["☰ on a lane header, while compact", "Its calls by kind, in that lane only"],
        ["Right-click a lane header", "Give the lane a colour"],
        [
          MAC ? (
            <>Right-click or {k("⇧F10")} on a lane's name in Lanes</>
          ) : (
            <>
              Right-click, {k("⇧F10")} or {k("Menu")} on a lane's name in Lanes
            </>
          ),
          "Give the lane a colour",
        ],
        ["A legend item", "Hide or show its marks"],
      ],
    ],
    [
      "Align",
      [
        ["Align", "Compare sessions, turns, repositories or resources from their own start"],
        ["Related lanes", "Show linked activity at each subject's start; hidden lanes stay hidden"],
        ["Move the pointer over the plot", "Read elapsed time across the lanes"],
        ["Drag", "Move in time and through the lanes"],
        ["Scroll", "Scroll the lanes"],
        [<>{k("⇧")}-scroll, or scroll sideways</>, "Move in time"],
        [<>{k(mod)}-scroll, pinch</>, "Zoom around the pointer"],
        ["Click a row or mark", "Open it in the panel"],
        [k("Esc"), "Leave Align, or Moment"],
      ],
    ],
    [
      "Markers and views",
      [
        [k("M"), "Mark what the pointer is on, else drop a marker where it is"],
        ["Click a marker's flag", "Centre its time and open its element"],
        [<>{k("⇧")}-click a marker's flag</>, "Delete it; Undo restores it"],
        [k(",", "."), "Go to the marker before, after"],
        [
          <>
            {k("1")} … {k("9")}
          </>,
          "Bring back a saved view",
        ],
        ["Mark", "Mark what the panel shows"],
        ["Locations", "Name markers, comment on them, copy them; save and update views"],
      ],
    ],
    [
      "Page",
      [
        [k("?"), "This sheet"],
        ["PRs merged, in the counts", "What each pull request took, and whether it lasted"],
        ["» on the time axis", "Fold the panel"],
        ["⌃ beside the title", "Fold the header"],
      ],
    ],
  ];
}

function Sheet() {
  return (
    <>
      <h2 id="keysTitle">Keys and gestures</h2>
      <p class="meta">Esc closes this.</p>
      <div class="cols">
        {sections().map(([title, rows]) => (
          <section key={title} class={`keys-${title.toLowerCase().replaceAll(" ", "-")}`}>
            <h3>{title}</h3>
            <dl>
              {/* The rows never change order: their place is their key. */}
              {rows.map(([gesture, meaning], i) => (
                <Fragment key={i}>
                  <dt>{gesture}</dt>
                  <dd>{meaning}</dd>
                </Fragment>
              ))}
            </dl>
          </section>
        ))}
      </div>
    </>
  );
}

// The dialog shows while `open` is set, with the keys in it. Esc closes it by
// itself, and `open` follows at once, on `cancel`: `close` comes later, after
// the next key, and is ignored if that key opened the sheet again. A click
// beside it unsets `open`.
function KeysSheet() {
  const dialog = useRef<HTMLDialogElement>(null),
    shown = open.value;
  useLayoutEffect(() => {
    // A sheet left open where the dialog was not modal opens again as one.
    if (shown && dialog.current.open && !dialog.current.matches(":modal")) dialog.current.close();
    if (shown && !dialog.current.open) dialog.current.showModal();
    else if (!shown && dialog.current.open) dialog.current.close();
  }, [shown]);
  return (
    <dialog
      class="keys"
      id="keys"
      aria-labelledby="keysTitle"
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
export function mountKeys() {
  render(<KeysSheet />, $("keysSheet"));
}

$("keysBtn").onclick = (e) => openKeys(e.currentTarget as Element);
