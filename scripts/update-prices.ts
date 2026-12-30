import { readFileSync, writeFileSync } from "node:fs";
import { OPENAI_PRICES_REF, PRICES, PRICES_REF } from "../lib/cost.ts";
import { published, update } from "./prices.ts";

async function page(ref: string) {
  const response = await fetch(ref + ".md", { signal: AbortSignal.timeout(30000) });
  if (!response.ok) throw Error(`${ref}: ${response.status}`);
  return response.text();
}

const file = new URL("../lib/cost.ts", import.meta.url);
const prices = published(await page(PRICES_REF), await page(OPENAI_PRICES_REF));
const source = readFileSync(file, "utf8");
const proposal = update(source, PRICES, prices);
if (proposal !== source) writeFileSync(file, proposal);
console.log(`Read ${prices.length} prices. ${proposal === source ? "No change." : "Updated PRICES."}`);
