// The filter: the sessions it keeps, by their fields, which lib/filter.ts
// reads from the page's data as the commands read them from theirs. The
// resources' lanes keep the calls of the sessions kept.

import { signal, type ReadonlySignal } from "@preact/signals";
import { FilterError, facetsOf, parseFilter, passes } from "../lib/filter.ts";
import { D, RT, cSe } from "./data.ts";

const FACETS = facetsOf(D);
// Each resource's calls, by item, whatever the filter.
const ITEM_CALLS: number[][][] = RT.map((t) => t.itemCalls.map((cs: number[]) => cs.slice()));
// By session, 1 where it passes the filter; null while no filter is given. A
// signal, so that what counts the sessions shown counts again as it changes.
const kept = signal<Uint8Array | null>(null);
const problem = signal("");
const count = signal<{ kept: number; total: number } | null>(null);
/** Why the filter given does not read, or nothing. */
export const filterProblem: ReadonlySignal<string> = problem;
/** The sessions a valid filter keeps, and all sessions, or none. */
export const filterCount: ReadonlySignal<{ kept: number; total: number } | null> = count;

/** Whether session `s` passes the filter. */
export const keptByFilter = (s: number) => {
  const k = kept.value;
  return k === null || k[s] === 1;
};

/** Reads the filter `text` and keeps the sessions that pass it. One that
 * does not read keeps every session, and says why. */
export function readFilter(text: string) {
  try {
    const f = parseFilter(text);
    keep(f ? Uint8Array.from(FACETS, (x) => (passes(f, x) ? 1 : 0)) : null);
    problem.value = "";
  } catch (e) {
    if (!(e instanceof FilterError)) throw e;
    keep(null);
    problem.value = `The filter ${e.message}`;
  }
}

function keep(k: Uint8Array | null) {
  RT.forEach((t, r) =>
    ITEM_CALLS[r].forEach((cs, m) => {
      t.itemCalls[m] = k === null ? cs : cs.filter((i) => k[cSe[i]] === 1);
    }),
  );
  kept.value = k;
  count.value = k ? { kept: k.reduce((n, yes) => n + yes, 0), total: k.length } : null;
}
