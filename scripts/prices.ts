// The providers publish several tables with the same model names. Read only
// the list rates, and stop if a heading, a column or a rate changed shape.
import { writeFactors, type PriceRow } from "../lib/cost.ts";

type Rates = [number, number, number];

function table(page: string, header: string): string[][] {
  const lines = page.split(/\r?\n/);
  const cells = (line: string) =>
    line
      .slice(1, -1)
      .split("|")
      .map((s) => s.trim());
  const at = lines.findIndex((line) => line.startsWith("|") && cells(line).join("|") === header);
  const width = header.split("|").length;
  const rows: string[][] = [];
  if (at >= 0)
    for (const line of lines.slice(at + 2)) {
      if (!line.startsWith("|")) break;
      const row = cells(line);
      if (!line.endsWith("|") || row.length !== width) throw Error("Incomplete price row");
      rows.push(row);
    }
  if (!rows.length) throw Error(`Missing price table: ${header}`);
  return rows;
}

function dollars(cell: string): number {
  const match = /^\$(\d+(?:\.\d+)?)(?: \/ MTok)?(?:<sup>\d+<\/sup>)?$/.exec(cell);
  if (!match || !Number.isFinite(+match[1]) || +match[1] <= 0) throw Error(`Unknown price: ${cell}`);
  return +match[1];
}

// The table in cost.ts stores only input rates for cache writes. Stop
// before proposing a change that its factors cannot express.
function checkWrites(id: string, input: number, short: string, long: string) {
  const [a, b] = writeFactors(id);
  if (short === "-" && long === "-" && a === 1 && b === 1) return;
  const matches = (cell: string, factor: number) => dollars(cell) === Number((input * factor).toPrecision(12));
  if (!matches(short, a) || !matches(long, b)) throw Error(`Unexpected cache write price for ${id}`);
}

function longer(row: PriceRow, limit: number, rates: Rates) {
  if (!Number.isSafeInteger(limit) || limit <= 0) throw Error("Invalid long context threshold");
  const [a, b, c] = rates.map((rate, i) => Number((rate / Number(row[i + 1])).toPrecision(12)));
  row[4] = limit;
  row[5] = a === b && b === c ? a : [a, b, c];
}

export function published(claude: string, openai: string): PriceRow[] {
  const prices = new Map<string, PriceRow>();
  const add = (row: PriceRow) => {
    if (prices.has(row[0])) throw Error(`Duplicate price for ${row[0]}`);
    prices.set(row[0], row);
  };
  const limits = new Map<string, number>();
  for (const [label, input, short, long, read, output] of table(
    claude,
    "Model|Base input tokens|5m cache writes|1h cache writes|Cache hits and refreshes|Output tokens",
  )) {
    const name = label.split(" (")[0];
    if (!/^Claude [A-Za-z]+ \d+(?:\.\d+)?$/.test(name)) throw Error(`Unknown model: ${label}`);
    const id = name.toLowerCase().replace(/[ .]/g, "-");
    const rates: Rates = [dollars(input), dollars(output), dollars(read)];
    checkWrites(id, rates[0], short, long);
    const range = /\(for prompts (up to|over) ([\d,]+) tokens\)/.exec(label);
    const limit = Number(range?.[2].replaceAll(",", ""));
    if (range?.[1] === "over") {
      if (!limit || limits.get(id) !== limit) throw Error(`Unexpected long rate for ${id}`);
      longer(prices.get(id)!, limit, rates);
      limits.delete(id);
    } else {
      if (range) limits.set(id, limit);
      add([id, ...rates]);
    }
  }
  if (limits.size) throw Error("Missing long rate");
  const standard = openai.split("### Standard pricing data")[1]?.split("###")[0] ?? "";
  const limit = Number(/up to ([\d,]+) input tokens/.exec(openai)?.[1].replaceAll(",", ""));
  if (!limit) throw Error("Missing long context threshold");
  const columns = ["input", "output", "cached input", "30m write", "12h write"];
  const header = ["Model", ...["Short", "Long"].flatMap((kind) => columns.map((col) => `${kind} context ${col}`))];
  const codex = table(openai, "Category|Model|Input|Output|Cached input|30m write|12h write")
    .filter(([category]) => category === "Codex")
    .map((row) => row.slice(1));
  if (!codex.length) throw Error("Missing Codex prices");
  for (const [label, input, output, read, short, long, li, lo, lr, ls, ll] of [
    ...table(standard, header.join("|")),
    ...table(standard, "Model|Input|Output|Cached input"),
    ...codex,
  ]) {
    const id = label.replace(/ \(<\d+K context length\)$/, "");
    if (!/^gpt-[a-z0-9.-]+$/.test(id)) throw Error(`Unknown model: ${label}`);
    if (read === "-" && id.endsWith("-pro")) continue; // No cache price.
    const row: PriceRow = [id, dollars(input), dollars(output), dollars(read)];
    if (short !== undefined) checkWrites(id, row[1], short, long);
    if (li !== undefined) {
      const rates: Rates = [dollars(li), dollars(lo), dollars(lr)];
      checkWrites(id, rates[0], ls, ll);
      longer(row, limit, rates);
    }
    add(row);
  }
  return [...prices.values()];
}

// Keep historical rates for models the provider no longer lists.
export function update(source: string, current: PriceRow[], listed: PriceRow[]): string {
  const next = new Map(listed.map((row) => [row[0], row]));
  const rows = current.map((row) => {
    const replacement = next.get(row[0]);
    next.delete(row[0]);
    return replacement ?? row;
  });
  const result = [...next.values(), ...rows];
  if (JSON.stringify(result) === JSON.stringify(current)) return source;
  const start = "export const PRICES: PriceRow[] = [";
  const at = source.indexOf(start),
    end = source.indexOf("\n];", at);
  if (at < 0 || end < 0) throw Error("Missing PRICES");
  const lines = result.map(([model, input, output, read, limit, times]) => {
    const extra = limit
      ? `, ${limit.toLocaleString("en-US").replaceAll(",", "_")}, ${JSON.stringify(times).replaceAll(",", ", ")}`
      : "";
    return `  ["${model}", ${input}, ${output}, ${read}${extra}],`;
  });
  return source.slice(0, at + start.length) + "\n" + lines.join("\n") + source.slice(end);
}
