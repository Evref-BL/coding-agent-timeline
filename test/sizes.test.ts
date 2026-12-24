// How large the tools' answers were: what `calls --sizes` answers of a
// made-up machine, read from its transcripts and from the store.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { answer } from "../lib/ask.ts";
import type { Given } from "../lib/ask.ts";
import type { CallsAnswer } from "../lib/work.ts";
import { homeIn, useEnv } from "./fixture/env.ts";
import { folderOf, put, session } from "./fixture/make.ts";

const A = "bbbb0001-0000-4000-8000-000000000001";
const T = (min: number) => new Date(Date.UTC(2026, 11, 14, 9, min)).toISOString();
const LONG = "opening\n" + "pear\n".repeat(200);

let tmp: string, shop: string;
before(() => {
  tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "coding-agent-timeline-sizes-")));
  shop = path.join(tmp, "shop");
  fs.mkdirSync(shop);
  const a = session(A, shop)
    .prompt(T(1), "Weigh the pears")
    .ran(T(2), "toolu_1", "mcp__scales__weigh", { kind: "pears" }, "1240 g")
    .ran(T(3), "toolu_2", "mcp__scales__weigh", { kind: "all" }, LONG)
    .ran(T(4), "toolu_3", "mcp__scales__weigh", { kind: "figs" }, "no figs here", { failed: true })
    .ran(T(5), "toolu_4", "Bash", { command: "cat pears.txt" }, LONG)
    .call(T(6), "toolu_5", "Bash", { command: "sleep 9" });
  put(path.join(tmp, "home", ".claude", "projects", folderOf(shop), `${A}.jsonl`), a.lines);
});
after(() => fs.rmSync(tmp, { recursive: true, force: true }));
useEnv(() => ({ ...homeIn(path.join(tmp, "home")), XDG_CACHE_HOME: path.join(tmp, "cache") }));

const calls = (given: Given) => answer("calls", given, { cwd: shop }) as Promise<CallsAnswer>;

test("a call's size is its whole answer's, read again from the store or not", async () => {
  for (const time of ["first", "again"]) {
    const { calls: list, total } = await calls({ sizes: true });
    assert.deepEqual(
      list!.map((c) => c.size),
      [undefined, LONG.length, 12, LONG.length, 6],
      time,
    );
    assert.equal(total!.sizes!.answers, 4, "a call with no answer yet has no size");
  }
});

test("rows give the median, the largest and the sum, and the largest answer's call", async () => {
  const { rows } = await calls({ sizes: true, by: ["tool"] });
  const [weigh] = rows!;
  assert.deepEqual(weigh.sizes, { answers: 3, median: 12, max: LONG.length, sum: LONG.length + 18 });
  assert.equal(weigh.example, `claude:${A}/toolu_2`);
});

test("an answer without sizes asked for holds none", async () => {
  assert.doesNotMatch(JSON.stringify([await calls({}), await calls({ by: ["tool"] })]), /"sizes?":/);
});

test("a page, which does not hold the answers whole, is refused", async () => {
  await assert.rejects(async () => calls({ sizes: true, page: "report.html" }), /a page does not hold/);
});

test("an answer a records file leaves out has no size, and an empty one has 0", async () => {
  const dir = path.join(tmp, "records");
  fs.mkdirSync(dir);
  const t = Date.parse(T(1)) / 1000;
  const lines = [
    {
      type: "session",
      contract: "1.4",
      producer: { name: "my-tool" },
      host: "my-agent",
      id: "s1",
      covers: ["call", "result"],
    },
    ...[undefined, "", "ten chars."].flatMap((content, i) => [
      { type: "call", t: t + 2 * i, id: `c${i}`, name: "weigh", input: { n: i } },
      { type: "result", t: t + 2 * i + 1, call: `c${i}`, outcome: "ok", content },
    ]),
  ];
  fs.writeFileSync(path.join(dir, "s1.jsonl"), lines.map((l) => JSON.stringify(l) + "\n").join(""));
  for (const time of ["first", "again"]) {
    const a = (await answer("calls", { sizes: true }, { cwd: shop, records: dir })) as CallsAnswer;
    assert.deepEqual(
      a.calls!.map((c) => c.size),
      [10, 0, undefined],
      time,
    );
    assert.deepEqual(a.total!.sizes, { answers: 2, median: 5, max: 10, sum: 10 }, time);
  }
});
