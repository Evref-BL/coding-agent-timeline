// Rows by dimension: what an answer counts, grouped by its value of each
// dimension asked for, such as a tool, a day or a model, and ranked, as
// calls and cost count them.
import { byName } from "./text.ts";

/** How rows are made and ranked: each item's value of a dimension; `times`,
 * the dimensions whose values are times, ranked by the earliest item they
 * hold, at the time `when` gives it; the others ranked by `measure`, the
 * most first, then by name; and `row`, the row of the items that share
 * `keys`, one value for each dimension. */
export interface Rows<T, D extends string, R> {
  keyOf: (d: D, x: T) => string;
  times: ReadonlySet<D>;
  when: (x: T) => number;
  measure: (list: T[]) => number;
  row: (keys: string[], list: T[]) => R;
}

/** The items of `list` counted by each value of `dims`, as `how` says: the
 * first `limit` rows, how many more there are, and the items those hold. */
export function rowsOf<T, D extends string, R>(
  list: readonly T[],
  dims: readonly D[],
  limit: number,
  how: Rows<T, D, R>,
): { rows: R[]; more: number; left: T[] } {
  const groups = new Map<string, { keys: string[]; list: T[] }>();
  // Each value of each dimension, with all it holds, to rank by.
  const byValue = dims.map(() => new Map<string, T[]>());
  for (const x of list) {
    const keys = dims.map((d) => how.keyOf(d, x));
    keys.forEach((k, i) => {
      const l = byValue[i].get(k);
      if (l) l.push(x);
      else byValue[i].set(k, [x]);
    });
    const k = keys.join("\0");
    let g = groups.get(k);
    if (!g) groups.set(k, (g = { keys, list: [] }));
    g.list.push(x);
  }
  // A time's rank is how early it is: an hour a clock change repeats sorts
  // by when it was, not by its offset.
  const sizes = dims.map(
    (d, i) =>
      new Map(
        [...byValue[i]].map(([k, l]) => [
          k,
          how.times.has(d) ? -l.reduce((m, x) => Math.min(m, how.when(x)), Infinity) : how.measure(l),
        ]),
      ),
  );
  const ranked = [...groups.values()].sort((a, b) => {
    for (const i of dims.keys()) {
      const x = a.keys[i],
        y = b.keys[i];
      if (x === y) continue;
      return sizes[i].get(y)! - sizes[i].get(x)! || byName(x, y);
    }
    return 0;
  });
  return {
    rows: ranked.slice(0, limit).map((g) => how.row(g.keys, g.list)),
    more: Math.max(0, ranked.length - limit),
    left: ranked.slice(limit).flatMap((g) => g.list),
  };
}
