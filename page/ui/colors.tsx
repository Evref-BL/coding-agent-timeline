import { env } from "../environment.ts";
// A lane's colour: a dialog a right-click on the lane header opens at the
// pointer, and a right-click, the context menu's key or ⇧F10 on the lane's
// name in the panel's Lanes under the name: a popover that shares the one
// open with the toolbar's. Its swatches are buttons, the lane's colour
// pressed, or None. The focus moves into it as it opens, and goes back to
// what had it as a choice or Esc closes it; a press outside closes it too,
// and so does the focus leaving it.

import { render } from "./render.ts";
import { useCallback } from "preact/hooks";
import { signal } from "@preact/signals";
import { cap } from "../data.ts";
import { $, tl } from "../dom.ts";
import { GUTTER } from "../layout.ts";
import { laneKey } from "../lanes.ts";
import { PALETTE, draw, isColour, laneColors, setColour } from "../draw.ts";
import { laneAt } from "../hit.ts";
import { PopBox, closePopover, focusBack, isOpen, openPopover } from "./popover.tsx";

/** The lane the colours are for, by its key, and where the pointer was. */
interface For {
  key: string;
  x: number;
  y: number;
}
const target = signal<Readonly<For> | null>(null);

/** Gives the lane its colour, or none, and closes the colours. */
function choose(key: string, c: string) {
  setColour(key, c);
  closePopover("color", true);
  draw();
}

function Swatches({ at }: { at: For }) {
  const c = laneColors.value[at.key],
    current = isColour(c) ? c : "";
  return (
    <>
      {Object.entries(PALETTE).map(([n, c]) => (
        <button
          key={n}
          class={current === n ? "sw on" : "sw"}
          data-c={n}
          title={cap(n)}
          aria-label={cap(n)}
          aria-pressed={current === n}
          style={{ background: c }}
          onClick={() => choose(at.key, n)}
        />
      ))}
      <button class="btn" data-c="" title="No colour" aria-pressed={!current} onClick={() => choose(at.key, "")}>
        None
      </button>
    </>
  );
}

function Colors() {
  const at = target.value;
  // At the pointer, inside the window; the focus on the lane's colour.
  const show = useCallback(
    (box: HTMLDivElement) => {
      if (box.hidden || !at) return;
      const point = env.point(at.x, at.y, box);
      box.style.left = Math.max(point.left + 8, Math.min(point.right - box.offsetWidth - 8, point.x)) + "px";
      box.style.top = Math.max(point.top + 8, Math.min(point.bottom - box.offsetHeight - 8, point.y)) + "px";
      (box.querySelector<HTMLElement>('[aria-pressed="true"]') ?? box.querySelector("button"))?.focus();
    },
    [at],
  );
  return (
    <PopBox name="color" class="colors" role="dialog" aria-label="Lane colour" onShow={show}>
      {at && <Swatches at={at} />}
    </PopBox>
  );
}

/** Opens the colours of the lane `key` at `x`, `y` in the window, beside
 * `from`, which opened them: the focus goes back to `back` from them. Open for the lane already, they stay as
 * they are: the context menu's key opens them as it goes down, and a
 * browser may send its menu's event for it too. A press elsewhere closes
 * them before a right-click opens them again. */
export function openColors(key: string, x: number, y: number, back: HTMLElement | null, from: Element) {
  if (isOpen("color") && target.value?.key === key) return;
  env.adopt($("colors"), from);
  target.value = Object.freeze({ key, x, y });
  openPopover("color", back);
}

/** Puts the colours, closed, in their place in the page. */
export function mountColors() {
  const host: HTMLElement = $("colors");
  render(<Colors />, host);
  // The focus leaving the colours closes them, as a press outside does: for
  // a control outside them, or by Tab out of the page, where it goes to no
  // element. The focus the window loses goes to none too, and leaves them
  // open, as does a choice or Esc that closes them and blurs what had it.
  // The focusout after a Tab is the Tab's: each moves the focus.
  let tab = false;
  // The browser's menu has no use over the swatches. On Windows, the context
  // menu's key brings it as it comes up, once the focus is in them.
  env.listen(host, "contextmenu", (e) => e.preventDefault());
  env.listen(host, "keydown", (e) => {
    tab = e.key === "Tab";
  });
  env.listen(host, "focusout", (e) => {
    const to = e.relatedTarget as Node | null,
      tabbed = tab;
    tab = false;
    if (to ? !host.contains(to) : tabbed) closePopover("color");
  });
}

// What had the focus before a press on the timeline, which moves it to the
// page: where it goes back to from the colours. Where the press closes a
// toolbar popover that had it in its box, which goes, it is its button.
let before: HTMLElement | null = null;
env.listen(tl, "pointerdown", () => {
  if (!$("colorPop")?.contains(env.active())) before = focusBack(env.active());
});
env.listen(tl, "contextmenu", (e) => {
  const got = e.offsetX < GUTTER ? laneAt(e.offsetY) : null,
    key = got && laneKey(got.L);
  if (!key) return;
  e.preventDefault();
  openColors(key, e.clientX, e.clientY, before, tl);
});
