import { env } from "../environment.ts";
// The page's popovers: the toolbar's, each a button and a box under it that
// it opens and closes, and the lane colours, a box a right-click opens. One
// is open at a time. A press outside the element that holds its box, and its
// button if it has one, or Esc closes it; so does a toolbar popover's button.

import type { AriaRole, ComponentChildren, Signalish } from "preact";
import { useLayoutEffect, useRef } from "preact/hooks";
import { signal } from "@preact/signals";
import { $ } from "../dom.ts";
import { opens } from "../open.ts";

// The popover open, by its name, or null; and what the focus goes back to
// from inside its box: a toolbar popover's button, or what had the focus
// before the colours opened.
const open = signal<string | null>(null);
opens(open);
let back: HTMLElement | null = null;

/** Whether the popover `name` is open. */
export const isOpen = (name: string) => open.value === name;

/** Opens the popover `name`, closing the one open: the focus goes back to
 * `to` from inside its box as Esc or a choice closes it. */
export function openPopover(name: string, to: HTMLElement | null) {
  back = to;
  open.value = name;
}

/** Closes the popover open. The field in its box that has the focus loses
 * it first, which commits what was typed in it: the field goes with the box,
 * and not every browser commits a field it takes away. With `refocus`, the
 * focus that was in the box goes back to where it came from. */
function close(refocus = false) {
  const field = env.active() as HTMLElement,
    inside = $(`${open.value}Pop`).contains(field),
    to = back;
  if (inside) field.blur();
  open.value = null;
  back = null;
  if (refocus && inside && to?.isConnected) to.focus();
}

/** Where the focus on `el` goes back to after the popover open closes: the
 * button of the toolbar popover whose box holds `el`, as its box goes and
 * the button stays; else `el`. */
export function focusBack(el: Element | null): HTMLElement | null {
  const name = open.value,
    button: HTMLElement | null = name && $(`${name}Btn`);
  return button && $(`${name}Pop`).contains(el) ? button : (el as HTMLElement | null);
}

/** Closes the popover `name`, if it is the one open: for code outside it, as
 * the export's preview, or for a choice in it that closes it, which gives
 * the focus back with `refocus`. */
export function closePopover(name: string, refocus = false) {
  if (open.value === name) close(refocus);
}

// A press outside the element that holds the open popover's box, and its
// button, closes it: on another popover's button too, which then opens its
// own, and on the timeline, where a right-click opens the colours.
env.listenRoot("pointerdown", (e) => {
  if (open.value && !$(`${open.value}Pop`).parentElement.contains(e.target as Node)) close();
});

// A surface taken out, or a host's press outside the timeline's surfaces,
// closes it too.
env.onLeave(() => {
  if (open.value) close();
});
if (!env.standalone)
  env.listen(env.document, "pointerdown", (e) => {
    if (open.value && !e.composedPath().some((node) => (node as Element).tagName === "CAT-VIEWER")) close();
  });

// Esc closes the popover open, before the page's keys see it, and does
// nothing else: the next Esc is the page's, or a search field's, which keeps
// what it holds until then. From inside the box the focus goes back to where
// it came from, a toolbar popover's button; from elsewhere, as the search
// field, it stays. The Esc that ends a composition is the field's, and a
// modal dialog over the popover takes its own.
env.listenGlobal(
  "keydown",
  (e) => {
    if (e.isComposing || e.keyCode === 229) return;
    if (e.key !== "Escape" || !open.value || env.modal()) return;
    e.stopPropagation();
    e.preventDefault();
    close(true);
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

interface BoxProps {
  /** The popover's name, which gives the box its id, `${name}Pop`. */
  name: string;
  /** The box's class. */
  class: string;
  /** Runs as the box shows or hides, after it rendered and before the
   * paint, and again when it changes while the box shows: places it, and
   * may move the focus into it. */
  onShow?: (box: HTMLDivElement) => void;
  /** What a dialog says it is. */
  role?: AriaRole;
  "aria-label"?: string;
  /** What the box holds, rendered while it is open. */
  children: ComponentChildren;
}

/** A popover's box, which holds its children while it is open. A box that
 * goes, as Hidden's does once no lane is hidden, closes: it comes back
 * closed. */
export function PopBox({ name, class: kind, onShow, children, ...attrs }: BoxProps) {
  const box = useRef<HTMLDivElement>(null),
    shown = open.value === name;
  useLayoutEffect(() => onShow?.(box.current), [shown, onShow]);
  useLayoutEffect(
    () => () => {
      if (open.value === name) open.value = null;
    },
    [name],
  );
  return (
    <div class={kind} id={`${name}Pop`} hidden={!shown} ref={box} {...attrs}>
      {shown && children}
    </div>
  );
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

/** A toolbar popover: its button, and its box under it. Both go in the
 * element it renders into. */
export function Popover({ name, label, title, pressed, class: kind, onOpen, children }: PopoverProps) {
  const shown = open.value === name;
  return (
    <>
      <button
        class="btn"
        id={`${name}Btn`}
        aria-expanded={shown ? "true" : "false"}
        aria-pressed={pressed}
        aria-controls={`${name}Pop`}
        title={title}
        onClick={(e) => {
          if (shown) return close();
          onOpen?.();
          openPopover(name, e.currentTarget);
        }}
      >
        {label}
      </button>
      <PopBox name={name} class={kind ? `pop ${kind}` : "pop"} onShow={placePop}>
        {children}
      </PopBox>
    </>
  );
}
