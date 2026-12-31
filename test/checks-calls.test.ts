// What calls tells of the work: which calls check it, of which kind, which
// edit it, which make a failed call again, and which are slow; and why calls
// failed, a secret in what a call answered redacted.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import * as pharo from "../plugins/pharo.ts";
import type { Plugin } from "../lib/types.ts";
import { sessions, type SessionsAnswer } from "../lib/access.ts";
import { calls } from "../lib/work.ts";
import { sessionsData } from "../lib/build/sessions-data.ts";
import { AGAIN, checkOfFlags, editedBy, resultOfFlags } from "../lib/outcomes.ts";
import type { CallLine, CallsAnswer } from "../lib/work.ts";
import { folderOf, session, write } from "./fixture/make.ts";
import { homeIn, useEnv, withEnv } from "./fixture/env.ts";

const S = "eeee0002-0000-4000-8000-000000000002";
// The session of another machine, whose failed call answered a secret.
const F = "eeee0001-0000-4000-8000-000000000001";
const TOKEN = "ghp_" + "Ab1Cd2Ef3Gh4Ij5Kl6Mn7Op8Qr9St0Uv1Wx2Y";
let tmp: string;

before(() => {
  tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "coding-agent-timeline-checks-")));
  const home = path.join(tmp, "home");
  const repo = path.join(home, "repo");
  const s = session(S, repo)
    .prompt("2026-12-01T09:00:00.000Z", "Fix the total")
    .call("2026-12-01T09:00:05.000Z", "toolu_t1", "Bash", { command: "cd lib && npm test" })
    .result("2026-12-01T09:00:50.000Z", "toolu_t1", "Exit code 1\n1 failed", true)
    .call("2026-12-01T09:00:55.000Z", "toolu_t2", "Bash", { command: "cd lib && npm test" })
    .result("2026-12-01T09:01:30.000Z", "toolu_t2", "Exit code 1\n1 failed", true)
    .call("2026-12-01T09:01:35.000Z", "toolu_e1", "Edit", {
      file_path: path.join(repo, "total.ts"),
      old_string: "a",
      new_string: "b",
    })
    .result("2026-12-01T09:01:36.000Z", "toolu_e1", "ok")
    .ran("2026-12-01T09:01:40.000Z", "toolu_t3", "Bash", { command: "cd lib && npm test" }, "1 passed", { secs: 5 })
    .ran("2026-12-01T09:01:50.000Z", "toolu_l1", "Bash", { command: "npx --no-install eslint ." }, "ok", { secs: 2 })
    .call("2026-12-01T09:01:55.000Z", "toolu_t4", "Bash", { command: "npm test 2>&1 | tail -5" })
    .result("2026-12-01T09:01:58.000Z", "toolu_t4", "1 passed")
    .ran("2026-12-01T09:02:00.000Z", "toolu_w1", "Write", { file_path: "/tmp/scratch.txt", content: "x" }, "ok")
    .call("2026-12-01T09:02:05.000Z", "toolu_e2", "Edit", {
      file_path: path.join(repo, "total.ts"),
      old_string: "zzz",
      new_string: "b",
    })
    .result("2026-12-01T09:02:06.000Z", "toolu_e2", "String to replace not found", true)
    .call("2026-12-01T09:02:10.000Z", "toolu_e3", "Edit", {
      file_path: path.join(repo, "total.ts"),
      old_string: "b",
      new_string: "c",
    })
    .result("2026-12-01T09:02:11.000Z", "toolu_e3", "ok")
    .call("2026-12-01T09:02:15.000Z", "toolu_r1", "Bash", { command: "rm -rf build" })
    .result(
      "2026-12-01T09:02:55.000Z",
      "toolu_r1",
      "The user doesn't want to proceed with this tool use. The tool use was rejected.",
      true,
    );
  s.call("2026-12-01T09:03:00.000Z", "toolu_s1", "Bash", { command: "sed -i '' s/a/b/ total.ts" })
    .result("2026-12-01T09:03:01.000Z", "toolu_s1", "")
    .call("2026-12-01T09:03:02.000Z", "toolu_s2", "Bash", { command: "sed -i '' s/a/b/ notes.md" })
    .result("2026-12-01T09:03:03.000Z", "toolu_s2", "");
  // The agent ran cd: the first in a folder of the work, the second out of it.
  const at = (id: string, cwd: string) =>
    Object.assign(
      s.lines.find((l) => JSON.stringify(l).includes(`"id":"${id}"`))!,
      { cwd },
    );
  at("toolu_s1", path.join(repo, "lib"));
  at("toolu_s2", path.join(home, "scratch"));
  write(path.join(home, ".claude", "projects", folderOf(repo), `${S}.jsonl`), s.lines);
  const other = path.join(tmp, "other"),
    pushed = path.join(other, "repo");
  const f = session(F, pushed)
    .prompt("2026-12-01T09:00:00.000Z", "Push it")
    .call("2026-12-01T09:00:05.000Z", "toolu_p1", "Bash", { command: "git push" })
    .result("2026-12-01T09:00:06.000Z", "toolu_p1", `Exit code 1\nbad credentials for token ${TOKEN}`, true);
  write(path.join(other, ".claude", "projects", folderOf(pushed), `${F}.jsonl`), f.lines);
});

useEnv(() => homeIn(path.join(tmp, "home")));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

const byId = (list: CallLine[]) => new Map(list.map((c) => [c.ref.split("/").at(-1)!, c]));

test("calls says which calls check the work, which edit it, and which make a failed call again", () => {
  const got = byId((calls({ all: true }) as CallsAnswer).calls!);
  assert.equal(got.get("toolu_t1")!.check, "test");
  assert.equal(got.get("toolu_t1")!.result, "failed");
  assert.equal(got.get("toolu_t3")!.result, "passed");
  assert.equal(got.get("toolu_t4")!.result, "unclear", "a pipe's status is not the test's");
  assert.equal(got.get("toolu_l1")!.check, "lint");
  assert.equal(got.get("toolu_e1")!.edit, true);
  assert.equal(got.get("toolu_e1")!.check, undefined);
  assert.equal(got.get("toolu_w1")!.edit, undefined, "a file outside the work is not the work");
  assert.equal(got.get("toolu_s1")!.edit, true, "a file under the folder the session started in");
  assert.equal(got.get("toolu_s2")!.edit, undefined, "a file out of it, where the agent went");
  assert.equal(got.get("toolu_e2")!.edit, undefined, "an edit that failed edited nothing");
  assert.equal(got.get("toolu_e3")!.repeats, undefined, "the same file with other arguments is no repeat");
  const again = got.get("toolu_t2")!;
  assert.equal(again.repeats, got.get("toolu_t1")!.ref);
  assert.equal(again.attempt, 2);
  assert.equal(again.loop, true, "nothing was edited between");
  const fixed = got.get("toolu_t3")!;
  assert.equal(fixed.repeats, again.ref);
  assert.equal(fixed.attempt, 3);
  assert.equal(fixed.loop, undefined, "an edit came between");
});

test("a repeat is found where a filter left out the calls between", () => {
  const got = byId((calls({ all: true, tools: ["Bash"], checks: ["test"] }) as CallsAnswer).calls!);
  assert.deepEqual([...got.keys()].sort(), ["toolu_t1", "toolu_t2", "toolu_t3", "toolu_t4"]);
  assert.equal(got.get("toolu_t3")!.loop, undefined, "the edit between counts, though no Edit is listed");
});

test("calls keeps the checks of a kind, the slow calls, and counts by check", () => {
  const lint = (calls({ all: true, checks: ["lint"] }) as CallsAnswer).calls!;
  assert.deepEqual(
    lint.map((c) => c.args),
    ["npx --no-install eslint ."],
  );
  const slow = byId((calls({ all: true, slow: true }) as CallsAnswer).calls!);
  assert.deepEqual([...slow.keys()].sort(), ["toolu_t1", "toolu_t2"], "a call declined waited for the person");
  const rows = (calls({ all: true, by: ["check"] }) as CallsAnswer).rows!;
  assert.deepEqual(
    rows.map((r) => [r.check, r.calls, r.failed]),
    [
      ["none", 7, 2],
      ["test", 4, 2],
      ["lint", 1, 0],
    ],
  );
  assert.throws(() => calls({ all: true, checks: ["tests"] }), /takes test, build, lint, types/);
});

test("config.json's checks name a project's own commands", () => {
  const got = calls({
    all: true,
    checks: ["types"],
    reads: { plugins: [], checks: { types: ["npx --no-install eslint"] } },
  });
  assert.deepEqual(
    (got as CallsAnswer).calls!.map((c) => c.ref.split("/").at(-1)),
    ["toolu_l1"],
  );
});

test("a page built from the sessions says of each call what calls says", () => {
  const d = sessionsData(new Set([S])) as unknown as { t0: number; calls: number[] };
  const lines = (calls({ all: true }) as CallsAnswer).calls!;
  const at = new Map(lines.map((c) => [Date.parse(c.t) / 1000, c]));
  assert.equal(d.calls.length / 8, lines.length);
  for (let i = 0; i < d.calls.length; i += 8) {
    const flags = d.calls[i + 4],
      line = at.get(d.t0 + d.calls[i])!;
    assert.equal(checkOfFlags(flags) ?? undefined, line.check, line.ref);
    assert.equal(resultOfFlags(flags) ?? undefined, line.result, line.ref);
    assert.equal(editedBy(flags) || undefined, line.edit, line.ref);
    assert.equal((flags & AGAIN) !== 0, line.repeats !== undefined, line.ref);
  }
});

test("a secret a failed call answered is redacted in its message and in its pattern", () =>
  withEnv(homeIn(path.join(tmp, "other")), () => {
    const listed = calls({ all: true, failed: true }) as CallsAnswer;
    const byPattern = calls({ all: true, by: ["pattern"] }) as CallsAnswer;
    const said = JSON.stringify([listed, byPattern]);
    assert.ok(!said.includes(TOKEN.slice(4, 12)) && !said.includes("AbNCdN"), said);
    assert.match(listed.calls![0].message!, /^Exit code 1 · bad credentials for token \[redacted/);
    assert.equal(byPattern.rows![0].failure, undefined);
    assert.match(byPattern.rows![0].pattern!, /^Exit code N · bad credentials for token \[redacted/);
  }));

test("an advisory critique neither fails nor verifies a session, even when the tool fails", () => {
  const home = path.join(tmp, "advice");
  const repo = path.join(home, "shop");
  const s = session(S, repo)
    .prompt("2026-12-01T10:00:00Z", "Change the total")
    .ran("2026-12-01T10:00:05Z", "edit", "mcp__pharo__method_compile", {}, "ok")
    .ran("2026-12-01T10:00:10Z", "hits", "mcp__pharo__critique_run", {}, "3 critique hits in Shop.")
    .ran("2026-12-01T10:00:15Z", "run", "mcp__pharo__test_run", {}, "Ran 2 tests (2 passed).")
    .ran(
      "2026-12-01T10:00:20Z",
      "error",
      "mcp__pharo__image_call",
      { tool: "critique_run", arguments: {} },
      "Image closed",
      { failed: true },
    );
  write(path.join(home, ".claude", "projects", folderOf(repo), S + ".jsonl"), s.lines);
  withEnv(homeIn(home), () => {
    const reads = { plugins: [pharo as unknown as Plugin] };
    const outcome = (until?: number) => {
      const row = (sessions({ all: true, until, reads }) as SessionsAnswer).sessions[0];
      return "outcome" in row ? row.outcome : null;
    };
    assert.equal(outcome(Date.parse("2026-12-01T10:00:13Z") / 1000), "unchecked");
    assert.equal(outcome(), "verified");
    assert.equal(byId((calls({ all: true, reads }) as CallsAnswer).calls!).get("error")?.error, true);
  });
});
