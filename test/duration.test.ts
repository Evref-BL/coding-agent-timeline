import assert from "node:assert/strict";
import { test } from "node:test";
import { durationInWords } from "../page/duration.ts";

test("a length of time is written to the tenth, the second or the minute", () => {
  const written = [0, 0.42, 7.4, 65, 21 * 60 + 5, 3600, 2 * 3600 + 9 * 60 + 20].map(durationInWords);
  assert.deepEqual(written, ["0 s", "0.4 s", "7 s", "1 min 5 s", "21 min 5 s", "1 h", "2 h 9 min"]);
});

test("a part rounded up to a whole unit carries it", () => {
  const written = [0.96, 59.6, 5 * 60 + 59.6, 3599.6, 12 * 3600 + 59.6 * 60].map(durationInWords);
  assert.deepEqual(written, ["1 s", "1 min", "6 min", "1 h", "13 h"]);
});
