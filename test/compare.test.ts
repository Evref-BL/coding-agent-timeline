// compare on the fixture's machine: two groups of its sessions, by a filter
// or by a time, what each holds, the same of a page as of the machine, and
// what it says of arguments it cannot take.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, describe, test } from "node:test";
import { compare } from "../lib/compare.ts";
import type { CompareAnswer, CompareOptions } from "../lib/compare.ts";
import { ArgumentError } from "../lib/errors.ts";
import { page } from "../lib/page.ts";
import type { PageAnswer } from "../lib/page.ts";
import { makeFixture } from "./fixture/make.ts";

// gh is a script here, which Windows does not run as a command.
const scripts =
  process.platform === "win32" && "the gh of the fixture is a script, which Windows runs only through a shell";

let tmp: string, saved: NodeJS.ProcessEnv;
before(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cat-compare-"));
  saved = { ...process.env };
  Object.assign(process.env, makeFixture(tmp), {
    PATH: [path.join(import.meta.dirname, "fixture", "bin"), process.env.PATH].filter(Boolean).join(path.delimiter),
  });
});
after(() => {
  process.env = saved;
  fs.rmSync(tmp, { recursive: true, force: true });
});

const answer = (o: CompareOptions) => {
  const a = compare(o);
  assert.ok("groups" in a, JSON.stringify(a));
  return a as CompareAnswer;
};

describe("compare", { skip: scripts }, () => {
  test("puts the sessions a filter keeps against those it leaves", () => {
    const a = answer({ all: true, group: "host:codex" });
    const [codex, others] = a.groups;
    assert.equal(codex.keeps, "host:codex");
    assert.equal(others.keeps, "NOT (host:codex)");
    assert.deepEqual(codex.hosts, { codex: 1 });
    assert.ok(!("codex" in others.hosts));
    assert.ok(codex.turns > 0 && others.turns > codex.turns);
    // Each measure counts the turns of its group that have it.
    assert.equal(a.turn.cost.a?.n, codex.turns);
    assert.equal(a.turn.cost.b?.n, others.turns);
    // Five turns or more have an interval, around their median.
    const b = a.turn.cost.b as { median: number; interval?: [number, number] };
    assert.ok(b.interval && b.interval[0] <= b.median && b.median <= b.interval[1]);
    // A share of the turns where most have none.
    assert.ok("share" in a.turn.failed.b!);
    assert.equal(a.turn.cost.a?.interval, undefined);
    // The fixture's merged pull requests were worked on by Claude Code.
    assert.ok(others.prs > 0 && others.lasted);
    assert.equal(a.pr?.cost.a, null);
  });

  test("puts a filter against another, and the work before a time against the work after", () => {
    const all = answer({ all: true, group: "host:codex" }).groups;
    const both = answer({ all: true, group: "host:codex", against: "host:claude" }).groups;
    assert.equal(both[1].keeps, "host:claude");
    assert.deepEqual(
      both.map((g) => g.turns),
      all.map((g) => g.turns),
    );
    const at = Date.parse("2026-11-04T00:00:00+01:00") / 1000;
    const split = answer({ all: true, split: at });
    assert.match(split.groups[0].keeps, /^before 2026-11-04T00:00/);
    assert.ok(split.groups.every((g) => g.turns > 0));
    assert.equal(split.groups[0].turns + split.groups[1].turns, all[0].turns + all[1].turns);
    // In a window, only the turns that started in it.
    const since = answer({ all: true, group: "host:codex", since: at });
    assert.equal(since.groups[0].turns + since.groups[1].turns, split.groups[1].turns);
  });

  test("answers of a page as of this machine", async () => {
    const written = (await page({ all: true, out: path.join(tmp, "page.html") })) as PageAnswer;
    const mine = answer({ all: true, group: "host:codex" }),
      paged = answer({ page: written.page, group: "host:codex" });
    assert.deepEqual(paged.groups, mine.groups);
    assert.deepEqual(paged.turn, mine.turn);
    assert.deepEqual(paged.pr, mine.pr);
  });

  test("says which groups to give", () => {
    const wrong = (o: CompareOptions, message: RegExp) =>
      assert.throws(
        () => compare({ all: true, ...o }),
        (e: unknown) => e instanceof ArgumentError && message.test(e.message),
      );
    wrong({}, /give it a filter, such as host:codex, or give --split a time/);
    wrong({ group: "host:codex", split: 0 }, /each make the groups: give one/);
    wrong({ against: "host:codex" }, /give --group too/);
    wrong({ group: "host:(" }, /does not read at character/);
    wrong({ group: " " }, /takes a filter/);
  });
});
