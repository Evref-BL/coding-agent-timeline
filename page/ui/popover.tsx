// The toolbar's popovers: a button, and a box under it that it opens and
// closes. One is open at a time. Its button again, a press outside the
// element that holds its button and box, or Esc closes it.

import type { ComponentChildren, Signalish } from "preact";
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

/** Closes the popover `name`, if it is the one open: for code outside it, as
 * the export's preview. */
export function closePopover(name: string) {
  if (open.value === name) close();
}

// A press outside the element that holds the open popover's button and box
// closes it: on another popover's button too, which then opens its own.
document.addEventListener("pointerdown", (e) => {
  if (open.value && !$(`${open.value}Pop`).parentElement.contains(e.target as Node)) close();
});

// Esc closes the popover open, before the page's keys see it, and does
// nothing else: the next Esc is the page's, or a search field's, which keeps
// what it holds until then. From inside the box the focus goes back to the
// popover's button; from elsewhere, as the search field, it stays. The Esc
// that ends a composition is the field's, and a modal dialog over the
// popover takes its own.
addEventListener(
  "keydown",
  (e) => {
    if (e.isComposing || e.keyCode === 229) return;
    if (e.key !== "Escape" || !open.value || document.querySelector("dialog:modal")) return;
    e.stopPropagation();
    e.preventDefault();
    const button = $(`${open.value}Btn`),
      inside = $(`${open.value}Pop`).contains(document.activeElement);
    close();
    if (inside) button.focus();
  },
  true,
);

/** Runs `remove`, which takes away the row of `button`, in a list in the
 * open popover's box, and gives the focus to the same button in the row after
 * it, else before it, else to the popover's button: not to the page. */
export function removeRow(button: HTMLElement, remove: () => void) {
  const row = button.closest("li"),
    at = [...row.querySelectorAll("button")].indexOf(button as HTMLButtonElement),
    next = (row.nextElementSibling ?? row.previousElementSibling)?.querySelectorAll("button")[at];
  remove();
  (next ?? $(`${open.value}Btn`)).focus();
}

/** Runs `remove`, which takes away `button` but not its row, in a list in
 * the open popover's box, and gives the focus to the row's first other
 * control, else to the popover's button: not to the page. */
export function removeSelf(button: HTMLElement, remove: () => void) {
  const stays = [...button.closest("li").querySelectorAll<HTMLElement>("button, input, select")].find(
    (c) => c !== button,
  );
  remove();
  (stays ?? $(`${open.value}Btn`)).focus();
}

/** Runs `remove`, which takes the open popover away, its button with it,
 * and gives the focus to the first control after the popover's place in the
 * toolbar: not to the page. */
export function removePopover(remove: () => void) {
  const place: HTMLElement = $(`${open.value}Btn`).parentElement,
    next = [...place.parentElement.querySelectorAll<HTMLElement>("button, input, select")].find(
      (c) =>
        place.compareDocumentPosition(c) & Node.DOCUMENT_POSITION_FOLLOWING &&
        !place.contains(c) &&
        !(c as HTMLButtonElement).disabled &&
        c.getClientRects().length > 0,
    );
  remove();
  next?.focus();
}

/** Places a popover's box: leftwards from its button, rightwards where that
 * would leave the screen. */
function placePop(pop: HTMLElement) {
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
  /** What the button shows: its text, its tooltip and whether it is pressed,
   * each a value or a signal, which updates the button by itself. */
  label: ComponentChildren;
  title?: Signalish<string | undefined>;
  pressed?: Signalish<boolean | undefined>;
  /** The box's class, besides `pop`. */
  class?: string;
  /** Runs as its button opens it, before its box renders. */
  onOpen?: () => void;
  /** What the box holds, rendered while it is open. */
  children: ComponentChildren;
}

/** A popover: its button, and its box, which holds its children while it
 * is open. Both go in the element it renders into. A popover that goes, as
 * Hidden does once no lane is hidden, closes: it comes back closed. */
export function Popover({ name, label, title, pressed, class: kind, onOpen, children }: PopoverProps) {
  const box = useRef<HTMLDivElement>(null),
    shown = open.value === name;
  useLayoutEffect(() => placePop(box.current), [shown]);
  useLayoutEffect(
    () => () => {
      if (open.value === name) open.value = null;
    },
    [name],
  );
  return (
    <>
      <button
        class="btn"
        id={`${name}Btn`}
        aria-expanded={shown ? "true" : "false"}
        aria-pressed={pressed}
        aria-controls={`${name}Pop`}
        title={title}
        onClick={() => {
          if (shown) return close();
          onOpen?.();
          open.value = name;
        }}
      >
        {label}
      </button>
      <div class={kind ? `pop ${kind}` : "pop"} id={`${name}Pop`} hidden={!shown} ref={box}>
        {shown && children}
      </div>
    </>
  );
}
