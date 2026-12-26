// What a person has open that new data would close: a popover, a dialog, the
// film, Align, the chance to bring a marker back, a range being typed. A host
// that replaces the data waits until none is open, so as not to close it under
// them. The replay is not one: the core that shows new data opens it again.

import { computed, signal, type ReadonlySignal } from "@preact/signals";

const states = signal<readonly ReadonlySignal<unknown>[]>([]);

/** Counts `state` as open while it is neither null nor false. */
export function opens(state: ReadonlySignal<unknown>) {
  states.value = [...states.value, state];
}

/** Whether anything is open. */
export const anyOpen = computed(() => states.value.some((state) => state.value !== null && state.value !== false));
