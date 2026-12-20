// A modal sheet: the dialog of the keys, of the pull requests or of the
// comparison, which a button or a key opens; Esc, or a click beside it,
// closes it. Each is placed in its own element, its id and "Sheet".

import type { ComponentChildren } from "preact";
import { useLayoutEffect, useRef } from "preact/hooks";
import { signal } from "@preact/signals";
import { render } from "./render.ts";
import { $ } from "../dom.ts";
import { opens } from "../open.ts";
import { env } from "../environment.ts";

/** The sheet of dialog `id`, of class `cls`, showing `Body` while it is
 * open. `fields`: whether the sheet holds a field that Esc is to close it
 * from too, instead of emptying the field and with it the page's filter. */
export function sheet(id: string, Body: () => ComponentChildren, cls: string, fields = false) {
  // Whether the sheet shows.
  const open = signal(false);
  opens(open);
  // A surface taken out takes the sheet with it, closed.
  env.onLeave(() => {
    const dialog = $(id) as HTMLDialogElement | null;
    if (dialog?.open) dialog.close();
    open.value = false;
  });
  const close = () => (open.value = false);

  // The dialog shows while `open` is set, with the body in it. Esc closes it
  // by itself, and `open` follows at once, on `cancel`: `close` comes later,
  // after the next key, and is ignored if that key opened the sheet again. A
  // click beside it unsets `open`.
  function Sheet() {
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
        class={cls}
        id={id}
        aria-labelledby={id + "Title"}
        ref={dialog}
        onCancel={close}
        onClose={(e) => {
          if (!e.currentTarget.open) close();
        }}
        onClick={(e) => {
          if (e.target === e.currentTarget) close();
        }}
        onKeyDownCapture={
          fields
            ? (e) => {
                if (e.key === "Escape" && e.target instanceof HTMLInputElement) {
                  e.preventDefault();
                  close();
                }
              }
            : undefined
        }
      >
        {shown && <Body />}
      </dialog>
    );
  }

  return {
    /** Opens the sheet, its dialog in the surface the key or the button
     * `from` was in. */
    open: (from: Element | null = env.active()) => {
      env.adopt($(id + "Sheet"), from);
      open.value = true;
    },
    close,
    /** Puts the sheet, closed, in its place in the page. */
    mount: () => render(<Sheet />, $(id + "Sheet")),
  };
}
