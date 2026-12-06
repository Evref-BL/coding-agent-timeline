// The probes' generated pages, scripts/probe/generate.ts: the same seed and
// size give the same data, which keeps to the contract.
import assert from "node:assert/strict";
import { test } from "node:test";
import { pageData, readData } from "../lib/data.ts";
import { generate } from "../scripts/probe/generate.ts";

test("a seed and a size give the same data each time, and another seed other data", () => {
  const data = generate({ sessions: 40, seed: 3 });
  assert.deepEqual(generate({ sessions: 40, seed: 3 }), data);
  assert.notDeepEqual(generate({ sessions: 40, seed: 4 }), data);
  assert.equal(data.sessions.length, 40);
});

test("the generated data keeps to the contract, which names each of its fields", () => {
  for (const seed of [1, 2]) {
    const data = generate({ sessions: 60, seed, days: 3 });
    const r = readData(data);
    assert.deepEqual([r.problems, r.warnings], [undefined, undefined], `seed ${seed}`);
    assert.deepEqual(pageData.parse(data), data, `seed ${seed}`);
  }
});
