// The toolbar's popovers: a button, and a box under it that it opens and
// closes. One is open at a time. Its button again, or a press outside the
// element that holds its button and box, closes it. Esc is the page's, as
// everywhere outside a field, and focus stays where the click or key put it.

import type { ComponentChildren } from "preact";
import { useLayoutEffect, useRef } from "preact/hooks";
import { signal } from "@preact/signals";
import { $ } from "../dom.ts";

// The popover open, by its name, or null.
const open = signal<string | null>(null);

/** Closes the popover open. The field in its box that has the focus loses
 * it first, which commits what was typed in it: the field goes with the box,
 * and not every browser commits a field it takes away. */
function close() {
  const field = document.activeElement as HTMLElement;
  if ($(`${open.value}Pop`).contains(field)) field.blur();
  open.value = null;
}

/** Closes popover `name`, if it is the one open. */
export function closePopover(name: string) {
  if (open.value === name) close();
}

// A press outside the element that holds the open popover's button and box
// closes it: on another popover's button too, which then opens its own.
document.addEventListener("pointerdown", (e) => {
  if (open.value && !$(`${open.value}Pop`).parentElement.contains(e.target as Node)) close();
});

/** Places a popover's box: leftwards from its button, rightwards where that
 * would leave the screen. */
export function placePop(pop: HTMLElement) {
  pop.style.left = pop.style.right = "";
  if (!pop.hidden && pop.getBoundingClientRect().left < 8) {
    pop.style.left = "0";
    pop.style.right = "auto";
  }
}

interface PopoverProps {
  /** Its name, which gives its button and box their ids: `${name}Btn` and
   * `${name}Pop`. */
  name: string;
  /** The button's text, and its tooltip. */
  label: ComponentChildren;
  title?: string;
  /** The box's class, besides `pop`. */
  class?: string;
  /** What the box holds, rendered while it is open. */
  children: ComponentChildren;
}

/** A popover: its button, and its box, which holds its children while it
 * is open. Both go in the element it renders into. */
export function Popover({ name, label, title, class: kind, children }: PopoverProps) {
  const box = useRef<HTMLDivElement>(null),
    shown = open.value === name;
  useLayoutEffect(() => placePop(box.current), [shown]);
  return (
    <>
      <button
        class="btn"
        id={`${name}Btn`}
        aria-expanded={shown ? "true" : "false"}
        aria-controls={`${name}Pop`}
        title={title}
        onClick={() => (shown ? close() : (open.value = name))}
      >
        {label}
      </button>
      <div class={kind ? `pop ${kind}` : "pop"} id={`${name}Pop`} hidden={!shown} ref={box}>
        {shown && children}
      </div>
    </>
  );
}
