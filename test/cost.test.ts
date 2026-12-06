import assert from "node:assert/strict";
import test from "node:test";
import { costOf, pricesOf } from "../lib/cost.ts";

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
      ["claude-opus-4", 5, 25, 0.5],
      ["claude-haiku-5-5", 0.1, 0.5, 0.01, 100_000, 5],
    ],
  );
});
