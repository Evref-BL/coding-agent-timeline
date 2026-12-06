// A lane's colour: a dialog a right-click on the lane's card opens at the
// pointer, a popover that shares the one open with the toolbar's. Its
// swatches are buttons, the lane's colour pressed. The focus moves into it as
// it opens, and goes back to what had it as a choice or Esc closes it; a
// press outside closes it too.

import { render } from "preact";
import { useCallback } from "preact/hooks";
import { signal } from "@preact/signals";
import { cap } from "../data.ts";
import { $, tl } from "../dom.ts";
import { GUTTER } from "../layout.ts";
import { laneKey } from "../lanes.ts";
import { PALETTE, draw, laneColors, setColour } from "../draw.ts";
import { laneAt } from "../hit.ts";
import { PopBox, closePopover, openPopover } from "./popover.tsx";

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
  const current = laneColors.value[at.key];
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
      box.style.left = Math.min(innerWidth - box.offsetWidth - 8, at.x) + "px";
      box.style.top = Math.min(innerHeight - box.offsetHeight - 8, at.y) + "px";
      box.querySelector<HTMLElement>('[aria-pressed="true"]').focus();
    },
    [at],
  );
  return (
    <PopBox name="color" class="colors" role="dialog" aria-label="Lane colour" onShow={show}>
      {at && <Swatches at={at} />}
    </PopBox>
  );
}

/** Puts the colours, closed, in their place in the page. */
export function mountColors() {
  render(<Colors />, $("colors"));
}

// What had the focus before a press on the timeline, which moves it to the
// page: where it goes back to from the colours.
let before: HTMLElement | null = null;
tl.addEventListener("pointerdown", () => {
  if (!$("colorPop")?.contains(document.activeElement)) before = document.activeElement as HTMLElement;
});
tl.addEventListener("contextmenu", (e) => {
  const got = e.offsetX < GUTTER ? laneAt(e.offsetY) : null,
    key = got && laneKey(got.L);
  if (!key) return;
  e.preventDefault();
  target.value = Object.freeze({ key, x: e.clientX, y: e.clientY });
  openPopover("color", before);
});
