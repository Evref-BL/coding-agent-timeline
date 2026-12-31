import assert from "node:assert/strict";
import test from "node:test";
import { OPENAI_PRICES_REF, PRICES_REF, costParts, costOf, pricesFor, pricesOf } from "../lib/cost.ts";
import { priceRowOf } from "../lib/data-rules.ts";

test("a request costs its tokens at its model's list prices, the cache's writes and fast mode included", () => {
  assert.equal(costOf("claude-opus-4-5-20251101", 1e6, 1e6, 1e6, 0, 0, 0, false), 5 + 25 + 0.5);
  // Five minutes of cache at 1.25 times the input's price, an hour at twice it.
  assert.equal(costOf("claude-opus-4-5-20251101", 0, 0, 0, 2e6, 1e6, 0, false), 1.25 * 5 + 2 * 5);
  assert.equal(costOf("claude-opus-4-5-20251101", 1e6, 0, 0, 0, 0, 0, true), 10);
  assert.equal(costOf("claude-unknown-9", 1e6, 1e6, 0, 0, 0, 0, false), 0);
});

test("a model's long-prompt rate applies past its threshold only", () => {
  assert.equal(costOf("claude-haiku-5-5", 100_000, 0, 0, 0, 0, 0, false), 0.01);
  assert.equal(costOf("claude-haiku-5-5", 100_001, 0, 0, 0, 0, 0, false), (100_001 * 0.5) / 1e6);
});

test("the prices of the models named, a row each, unknown ones left out", () => {
  assert.deepEqual(
    pricesOf(["claude-haiku-5-5", "claude-opus-4-5-20251101", "claude-opus-4-6", "claude-unknown-9", undefined]),
    [
      ["claude-opus-4-6", 5, 25, 0.5],
      ["claude-opus-4-5", 5, 25, 0.5],
      ["claude-haiku-5-5", 0.1, 0.5, 0.01, 100_000, 5],
    ],
  );
});

test("OpenAI's long prompts cost twice their input and cache reads, 1.5 times their output", () => {
  const close = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-12, `${a} != ${b}`);
  close(costOf("gpt-5.5", 272_000, 1e6, 0, 0, 0, 0, false), (272_000 * 5) / 1e6 + 30);
  close(
    costOf("gpt-5.5", 10_000, 1000, 290_000, 0, 0, 0, false),
    (10_000 * 5 * 2 + 1000 * 30 * 1.5 + 290_000 * 0.5 * 2) / 1e6,
  );
});

test("a Claude row prices its version, however it is dated or served, and no later one", () => {
  const input = (m: string) => costOf(m, 1e6, 0, 0, 0, 0, 0, false);
  assert.equal(costOf("claude-opus-5-6", 1e6, 1e6, 1e6, 0, 0, 0, false), 4 + 20 + 0.2);
  for (const m of ["claude-opus-5", "claude-opus-5-20260801", "claude-opus-5[1m]", "claude-opus-5@20260801"])
    assert.equal(input(m), 5, m);
  assert.equal(input("claude-opus-4-20250514"), 15);
  assert.equal(input("claude-opus-4-0"), 15);
  // As Copilot writes them.
  assert.deepEqual(["claude-opus-5.6", "claude-opus-4.6", "claude-haiku-4.5"].map(input), [4, 5, 1]);
  // The row of an earlier page.
  assert.deepEqual(priceRowOf([["claude-opus-4", 5, 25, 0.5]], "claude-opus-4-5-20251101"), [
    "claude-opus-4",
    5,
    25,
    0.5,
  ]);
  // One not in the list is said to have no price, not given an earlier one's.
  for (const m of ["claude-opus-5-9", "claude-opus-5-9-20270101", "claude-opus-5-10", "claude-opus-5.9"])
    assert.deepEqual([input(m), pricesOf([m])], [0, []], m);
});

test("OpenAI's cache writes cost 1.25 times the input's price since GPT-5.6, the input's before", () => {
  assert.equal(costOf("gpt-6.3-astra", 0, 0, 0, 100_000, 0, 0, false), 1);
  assert.equal(costOf("gpt-6.3-astra", 0, 0, 0, 100_000, 100_000, 0, false), 2);
  assert.equal(costParts("gpt-6.3-astra", 0, 0, 0, 300_000, 300_000, 0, false)?.cacheWrite1h, 12);
  assert.equal(costOf("gpt-5.5", 0, 0, 0, 100_000, 0, 0, false), costOf("gpt-5.5", 100_000, 0, 0, 0, 0, 0, false));
});

test("an OpenAI row prices its model and its dated snapshots, not another model named after it", () => {
  assert.equal(costOf("gpt-5.4-2026-03-05", 100_000, 0, 0, 0, 0, 0, false), 0.25);
  for (const m of ["gpt-5.4-other", "gpt-5.5-codex", "gpt-5.5-pro", "gpt-reserve", "codex-auto-review"])
    assert.equal(costOf(m, 1e6, 1e6, 0, 0, 0, 0, false), 0, m);
});

test("the prices name the page of each provider whose models they hold", () => {
  assert.deepEqual(pricesFor(["claude-haiku-4-5"]).ref, PRICES_REF);
  assert.deepEqual(pricesFor(["gpt-5.4"]).ref, OPENAI_PRICES_REF);
  assert.deepEqual(pricesFor(["gpt-5.4", "claude-haiku-4-5"]).ref, [PRICES_REF, OPENAI_PRICES_REF]);
  assert.deepEqual(pricesFor(["gpt-reserve"]), { ref: PRICES_REF, rows: [] });
});
