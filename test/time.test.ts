// The days and times of the commands, in the zones they run in.
import assert from "node:assert/strict";
import { test } from "node:test";
import { utcDayOf } from "../lib/time.ts";

test("names the day in UTC that holds a local day's start", () => {
  const tz = process.env.TZ;
  try {
    for (const [zone, day] of [
      // East of UTC, a local day starts the day before in UTC.
      ["Asia/Tokyo", "2026-11-01"],
      ["Europe/Paris", "2026-11-01"],
      ["UTC", "2026-11-02"],
      ["America/Los_Angeles", "2026-11-02"],
    ]) {
      process.env.TZ = zone;
      assert.equal(utcDayOf("2026-11-02"), day, zone);
    }
  } finally {
    if (tz === undefined) delete process.env.TZ;
    else process.env.TZ = tz;
  }
});
