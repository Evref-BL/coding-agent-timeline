// What a model request cost at API list prices.
import { priceRefOf, priceRowOf } from "./data-rules.ts";

// $ per million tokens: input, output, cache read; and for a model with a
// long-prompt rate, past how many tokens of prompt, and how many times the
// prices it is, all of them or each. Cache writes use the factors below.
// Fast mode doubles everything. Each version needs its own row. A newer
// version has no price until its row is added.
/** A model's prices: its prefix, $ per million tokens in, out and read from
 * the cache, and past how many tokens of prompt, how many times them: one
 * factor, or one for input, output and cache read. */
export type PriceRow = [
  prefix: string,
  input: number,
  output: number,
  cacheRead: number,
  long?: number,
  times?: number | [input: number, output: number, cacheRead: number],
];

// scripts/update-prices.ts checks these rows against both Markdown pages.
export const PRICES: PriceRow[] = [
  ["claude-fable-5-2", 8, 40, 0.2],
  ["claude-mythos-5-2", 8, 40, 0.2],
  ["claude-fable-5-1", 10, 50, 0.25],
  ["claude-mythos-5-1", 10, 50, 0.25],
  ["claude-fable-5", 10, 50, 1],
  ["claude-mythos-5", 10, 50, 1],
  ["claude-opus-5-6", 4, 20, 0.2],
  ["claude-opus-5-5", 4, 20, 0.2],
  ["claude-opus-5", 5, 25, 0.5],
  ["claude-opus-4-8", 5, 25, 0.5],
  ["claude-opus-4-7", 5, 25, 0.5],
  ["claude-opus-4-6", 5, 25, 0.5],
  ["claude-opus-4-5", 5, 25, 0.5],
  ["claude-opus-4-1", 15, 75, 1.5],
  ["claude-opus-4", 15, 75, 1.5],
  ["claude-sonnet-5-6", 2, 10, 0.1],
  ["claude-sonnet-5-5", 2, 10, 0.1],
  ["claude-sonnet-5", 2, 10, 0.2],
  ["claude-sonnet-4-6", 3, 15, 0.3],
  ["claude-sonnet-4-5", 3, 15, 0.3],
  ["claude-sonnet-4", 3, 15, 0.3],
  ["claude-haiku-5-5", 0.1, 0.5, 0.01, 100_000, 5],
  ["claude-haiku-4-5", 1, 5, 0.1],
  ["gpt-6.3-astra", 8, 40, 0.4, 272_000, [2, 1.5, 2]],
  ["gpt-6.2-astra", 8, 40, 0.4, 272_000, [2, 1.5, 2]],
  ["gpt-6.2-sol", 2, 10, 0.1, 272_000, [2, 1.5, 2]],
  ["gpt-6.1-sol", 2, 10, 0.1, 272_000, [2, 1.5, 2]],
  ["gpt-6.1-terra", 1, 5, 0.05, 272_000, [2, 1.5, 2]],
  ["gpt-6-astra", 10, 50, 1, 272_000, [2, 1.5, 2]],
  ["gpt-6-sol", 2, 10, 0.2, 272_000, [2, 1.5, 2]],
  ["gpt-6-luna", 0.1, 0.5, 0.01, 272_000, [2, 1.5, 2]],
  ["gpt-5.6-sol", 5, 30, 0.5, 272_000, [2, 1.5, 2]],
  ["gpt-5.6-terra", 2, 12, 0.2, 272_000, [2, 1.5, 2]],
  ["gpt-5.6-luna", 0.2, 1.2, 0.02, 272_000, [2, 1.5, 2]],
  ["gpt-5.5", 5, 30, 0.5, 272_000, [2, 1.5, 2]],
  ["gpt-5.4", 2.5, 15, 0.25, 272_000, [2, 1.5, 2]],
  ["gpt-5.4-mini", 0.75, 4.5, 0.075],
  ["gpt-5.4-nano", 0.2, 1.25, 0.02],
  ["gpt-5.3-codex", 1.75, 14, 0.175],
  ["gpt-5.2", 1.75, 14, 0.175],
  ["gpt-5.1", 1.25, 10, 0.125],
  ["gpt-4.1", 2, 8, 0.5],
  ["gpt-4.1-mini", 0.4, 1.6, 0.1],
  ["gpt-4o", 2.5, 10, 1.25],
  ["gpt-4o-mini", 0.15, 0.6, 0.075],
];

// Where the prices come from: Anthropic's page, OpenAI's.
export const PRICES_REF = priceRefOf("claude-");
export const OPENAI_PRICES_REF = priceRefOf("gpt-");

/** The prices of the models named, and where they come from: one page, or
 * one for each provider; Anthropic's where none is priced. */
export function pricesFor(models: Iterable<unknown>): { ref: string | string[]; rows: PriceRow[] } {
  const rows = pricesOf(models),
    refs = [...new Set(rows.map(([prefix]) => priceRefOf(prefix)))];
  return { ref: refs.length > 1 ? refs : (refs[0] ?? PRICES_REF), rows };
}

/** The row that prices `model`. */
export const rowOf = (model: unknown) => priceRowOf(PRICES, model);

export const priced = (model: string) => !!rowOf(model);

/** The prices of the models named, a row each, in the order of PRICES. */
export function pricesOf(models: Iterable<unknown>): PriceRow[] {
  const used = new Set<PriceRow>();
  for (const m of models) {
    const p = rowOf(m);
    if (p) used.add(p);
  }
  return PRICES.filter((p) => used.has(p));
}

/** What a request cost at API list prices, in US dollars, by kind: its
 * input, its short and long cache writes, its cache reads,
 * its output and its web searches; null for a model with no price. */
export interface CostParts {
  input: number;
  cacheWrite: number;
  cacheWrite1h: number;
  cacheRead: number;
  output: number;
  webSearch: number;
}

/** A row's rates of input, output and cache read for a prompt of `prompt`
 * tokens. */
function rates([, pin, pout, pread, long, times]: PriceRow, prompt: number): [number, number, number] {
  if (!long || !times || prompt <= long) return [pin, pout, pread];
  const [ti, to, tr] = typeof times === "number" ? [times, times, times] : times;
  return [pin * ti, pout * to, pread * tr];
}

/** Short and long cache writes as multiples of input. Claude lists five
 * minutes and one hour, OpenAI 30 minutes and 12 hours. Earlier GPT models
 * have no separate write rates. The price job checks these factors too. */
export function writeFactors(model: string): [number, number] {
  if (!model.startsWith("gpt-")) return [1.25, 2];
  return /^gpt-(?:4o?\b|5\.[1-5]\b)/.test(model) ? [1, 1] : [1.25, 2.5];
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
  const p = rowOf(model);
  if (!p) return null;
  const [pin, pout, pread] = rates(p, i + cr + cw);
  const [shortWrite, longWrite] = writeFactors(p[0]);
  const m = fast ? 2 : 1;
  return {
    input: (i * pin * m) / 1e6,
    cacheWrite: (Math.max(0, cw - cw1h) * shortWrite * pin * m) / 1e6,
    cacheWrite1h: (cw1h * longWrite * pin * m) / 1e6,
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
  const p = rowOf(model);
  if (!p) return 0;
  const [pin, pout, pread] = rates(p, i + cr + cw);
  const [shortWrite, longWrite] = writeFactors(p[0]);
  const c =
    (i * pin + o * pout + cr * pread + Math.max(0, cw - cw1h) * shortWrite * pin + cw1h * longWrite * pin) / 1e6;
  return c * (fast ? 2 : 1) + web * 0.01;
}
