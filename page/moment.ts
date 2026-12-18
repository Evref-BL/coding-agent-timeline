// Whether the picture of a moment shows, in place of the timeline, and the
// time it opened at. Align's view and it take the same place: one opening
// closes the other.

import { signal, type ReadonlySignal } from "@preact/signals";

/** The time it opened at, in milliseconds since 1970, while it shows. */
const opened = signal<number | null>(null);
export const momentAt: ReadonlySignal<number | null> = opened;
export function showMoment(at: number) {
  opened.value = at;
}
export function closeMoment() {
  opened.value = null;
}
