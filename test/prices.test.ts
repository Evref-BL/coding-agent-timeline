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
| gpt-8-test | $2 | $8 | $0.1 | $2.50 | $5 | $6 | $12 | $0.2 | $7.50 | $15 |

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
| Codex | gpt-7-code | $1 | $5 | $0.1 | $1.25 | $2.50 |`;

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

test("a change to either provider's cache write rates stops the job, including long prompts and Codex", () => {
  for (const changed of [
    claude.replace("$2.50", "$7"),
    claude.replace("$4 | $0.1", "$7 | $0.1"),
    claude.replace("$5", "$7"),
    claude.replace("$8 | $0.20", "$9 | $0.20"),
  ])
    assert.throws(() => published(changed, openai), /cache write/);
  for (const changed of [
    openai.replace("$2.50", "$3"),
    openai.replace("$5 | $6", "$7 | $6"),
    openai.replace("$7.50", "$8"),
    openai.replace("$15", "$16"),
    openai.replace("$1.25", "$2"),
    openai.replace("$1.25 | $2.50", "$1.25 | $3"),
  ])
    assert.throws(() => published(claude, changed), /cache write/);
});

test("older GPT models can have no separate cache write price", () => {
  const older = openai.replace("gpt-7-code", "gpt-5.3-codex").replace("$1.25 | $2.50", "- | -");
  assert.deepEqual(published(claude, older).at(-1), ["gpt-5.3-codex", 1, 5, 0.1]);
  assert.throws(() => published(claude, older.replace("- | - |", "$1.25 | $2.50 |")), /cache write/);
});
