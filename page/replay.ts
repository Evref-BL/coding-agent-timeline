// Whether the replay shows, in place of the timeline, and how it opened.
// Align's view and it take the same place: one opening closes the other.

import { signal, type ReadonlySignal } from "@preact/signals";

/** How the replay opens: at a time, in milliseconds since 1970, playing or
 * not, at a speed, live or not, which of its controls takes the focus, if
 * one does, and where its picture is scrolled to. */
export interface Opening {
  at: number;
  playing: boolean;
  speed: number;
  /** Whether it keeps up with the present, as one that reached its end does. */
  live: boolean;
  /** A selector of one of its controls. */
  focus: string | null;
  scroll: number;
  /** Which opening it is: each starts afresh. */
  id: number;
}

/** How it opened, while it shows. */
const opened = signal<Opening | null>(null);
export const replayShown: ReadonlySignal<Opening | null> = opened;
let openings = 0;
export function showReplay(opening: Omit<Opening, "id">) {
  opened.value = { ...opening, id: ++openings };
}
export function closeReplay() {
  opened.value = null;
}
