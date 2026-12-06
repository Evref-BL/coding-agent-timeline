// What a model request cost at API list prices.

// $ per million tokens: input, output, cache read; and for a model with a
// long-prompt rate, past how many tokens of prompt, and how many times the
// prices it is. Cache writes cost 1.25x input for five minutes, 2x for an
// hour; fast mode doubles everything. The first prefix that matches the
// model wins.
/** A model's prices: its prefix, $ per million tokens in, out and read from
 * the cache, and past how many tokens of prompt, how many times them. */
export type PriceRow = [
  prefix: string,
  input: number,
  output: number,
  cacheRead: number,
  long?: number,
  times?: number,
];

export const PRICES: PriceRow[] = [
  ["claude-fable-5-2", 8, 40, 0.2],
  ["claude-mythos-5-2", 8, 40, 0.2],
  ["claude-fable-5-1", 10, 50, 0.25],
  ["claude-mythos-5-1", 10, 50, 0.25],
  ["claude-fable-5", 10, 50, 1],
  ["claude-mythos-5", 10, 50, 1],
  ["claude-opus-5-5", 4, 20, 0.2],
  ["claude-opus-5", 5, 25, 0.5],
  ["claude-opus-4-1", 15, 75, 1.5],
  ["claude-opus-4-2025", 15, 75, 1.5],
  ["claude-opus-4", 5, 25, 0.5],
  ["claude-sonnet-5-5", 2, 10, 0.1],
  ["claude-sonnet-5", 2, 10, 0.2],
  ["claude-sonnet-4", 3, 15, 0.3],
  ["claude-haiku-5-5", 0.1, 0.5, 0.01, 100_000, 5],
  ["claude-haiku-4-5", 1, 5, 0.1],
];

// Where the prices come from.
export const PRICES_REF = "https://platform.claude.com/docs/en/about-claude/pricing";

export const priced = (model: string) => PRICES.some(([prefix]) => model.startsWith(prefix));

/** The prices of the models named, a row each, in the order of PRICES. */
export function pricesOf(models: Iterable<unknown>): PriceRow[] {
  const used = new Set<PriceRow>();
  for (const m of models)
    if (typeof m === "string") {
      const p = PRICES.find(([prefix]) => m.startsWith(prefix));
      if (p) used.add(p);
    }
  return PRICES.filter((p) => used.has(p));
}

/** What a request cost at API list prices, in US dollars, by kind: its
 * input, its cache writes for five minutes and for an hour, its cache reads,
 * its output and its web searches; null for a model with no price. */
export interface CostParts {
  input: number;
  cacheWrite: number;
  cacheWrite1h: number;
  cacheRead: number;
  output: number;
  webSearch: number;
}

export function costParts(
  model: unknown,
  i: number,
  o: number,
  cr: number,
  cw: number,
  cw1h: number,
  web: number,
  fast: boolean,
): CostParts | null {
  const p = typeof model === "string" ? PRICES.find(([prefix]) => model.startsWith(prefix)) : undefined;
  if (!p) return null;
  let [, pin, pout, pread, long, times] = p;
  if (long && times && i + cr + cw > long) [pin, pout, pread] = [pin * times, pout * times, pread * times];
  const m = fast ? 2 : 1;
  return {
    input: (i * pin * m) / 1e6,
    cacheWrite: (Math.max(0, cw - cw1h) * 1.25 * pin * m) / 1e6,
    cacheWrite1h: (cw1h * 2 * pin * m) / 1e6,
    cacheRead: (cr * pread * m) / 1e6,
    output: (o * pout * m) / 1e6,
    webSearch: web * 0.01,
  };
}

export function costOf(
  model: unknown,
  i: number,
  o: number,
  cr: number,
  cw: number,
  cw1h: number,
  web: number,
  fast: boolean,
): number {
  const p = typeof model === "string" ? PRICES.find(([prefix]) => model.startsWith(prefix)) : undefined;
  if (!p) return 0;
  let [, pin, pout, pread, long, times] = p;
  if (long && times && i + cr + cw > long) [pin, pout, pread] = [pin * times, pout * times, pread * times];
  const c = (i * pin + o * pout + cr * pread + Math.max(0, cw - cw1h) * 1.25 * pin + cw1h * 2 * pin) / 1e6;
  return c * (fast ? 2 : 1) + web * 0.01;
}
