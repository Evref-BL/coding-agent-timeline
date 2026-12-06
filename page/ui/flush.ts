// Preact renders a component again on a signal it reads, in a microtask
// after the change: a component whose props and signals did not change it
// renders not at all, even under a render() of its parent. Code that reads
// what a surface shows right after changing what it shows, as the panel's
// title for the history, renders what waits first.

import { options } from "preact";

let waiting: (() => void) | null = null;
options.debounceRendering = (run) => {
  waiting = run;
  queueMicrotask(flushRenders);
};

/** Renders now the components waiting to render again. */
export function flushRenders() {
  const run = waiting;
  waiting = null;
  run?.();
}
