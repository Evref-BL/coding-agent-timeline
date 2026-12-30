import assert from "node:assert/strict";
import test from "node:test";
import { published, update } from "../scripts/prices.ts";
import type { PriceRow } from "../lib/cost.ts";

const claude = `| Model | Base input tokens | 5m cache writes | 1h cache writes | Cache hits and refreshes | Output tokens |
| --- | --- | --- | --- | --- | --- |
| Claude Sample 7.1 (for prompts up to 10,000 tokens) | $2 / MTok | $2.50 | $4 | $0.1 / MTok<sup>2</sup> | $8 |
| Claude Sample 7.1 (for prompts over 10,000 tokens) | $4 | $5 | $8 | $0.20 | $16 |

| Claude Sample 7.1 | $1 | $2 | $3 | $4 | $5 |`;
const openai = `Short for up to 55,000 input tokens
### Standard pricing data
| Model | Short context input | Short context output | Short context cached input | Short context 30m write | Short context 12h write | Long context input | Long context output | Long context cached input | Long context 30m write | Long context 12h write |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| gpt-8-test | $2 | $8 | $0.1 | - | - | $6 | $12 | $0.2 | - | - |

| Model | Input | Output | Cached input |
| --- | --- | --- | --- |
| gpt-7 | $3 | $7 | $0.2 |
| gpt-7-pro | $40 | $60 | - |

### Fast pricing data
| Model | Input | Output | Cached input |
| --- | --- | --- | --- |
| gpt-7 | $6 | $14 | $0.4 |

| Category | Model | Input | Output | Cached input | 30m write | 12h write |
| --- | --- | --- | --- | --- | --- | --- |
| Codex | gpt-7-code | $1 | $5 | $0.1 | - | - |`;

test("the price job proposes new models and changes once, keeping historical models", () => {
  const rows = published(claude, openai);
  assert.deepEqual(rows, [
    ["claude-sample-7-1", 2, 8, 0.1, 10000, 2],
    ["gpt-8-test", 2, 8, 0.1, 55000, [3, 1.5, 2]],
    ["gpt-7", 3, 7, 0.2],
    ["gpt-7-code", 1, 5, 0.1],
  ]);
  const old: PriceRow[] = [
    ["gpt-7", 1, 2, 3],
    ["gpt-old", 1, 2, 3],
  ];
  const proposal = update("export const PRICES: PriceRow[] = [\n];\n", old, rows);
  assert.match(proposal, /\["gpt-7", 3, 7, 0.2\]/);
  assert.match(proposal, /gpt-old/);
  assert.match(proposal, /claude-sample-7-1/);
  assert.equal(update(proposal, [...rows, old[1]], rows), proposal);
});

test("a missing table, a lost rate or an unfamiliar amount stops the price job", () => {
  assert.throws(() => published(claude, ""), /threshold/);
  assert.throws(() => published(claude, openai.replace("Standard", "Batch")), /table/);
  assert.throws(() => published(claude.split("\n").slice(0, 3).join("\n"), openai), /long rate/);
  assert.throws(() => published(claude, openai.replace("$8", "ask")), /price/);
  assert.throws(() => published(claude, openai.replace("$6", "")), /price/);
  assert.throws(() => published(claude, openai.replace("55,000", "0")), /threshold/);
});
