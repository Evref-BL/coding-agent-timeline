// What a call does to the work, and what came of it: checks, edits,
// outcomes, repeats and waits.
import assert from "node:assert/strict";
import path from "node:path";
import os from "node:os";
import test from "node:test";
import { checkOfCommand, checksOf, resultOf, workRules } from "../lib/checks.ts";
import { BuildError } from "../lib/errors.ts";
import {
  AGAIN,
  CHECK_KINDS,
  CHECK_RESULTS,
  checkOfFlags,
  outcomeOf,
  resultOfFlags,
  repeatsOf,
  waitsOf,
  wallOf,
  workFlags,
  workIn,
  type Step,
  type Timed,
  type WorkCall,
} from "../lib/outcomes.ts";
import * as pharo from "../plugins/pharo.ts";
import type { Plugin } from "../lib/types.ts";

test("a shell command's check is its first kind, test before lint, types and build", () => {
  for (const [command, kind] of [
    ["npm test", "test"],
    ["npm run test:unit -- --watch=false", "test"],
    ["cd sources/x && npm run typecheck && npm test", "test"],
    ["tsc --noEmit && npm run lint", "lint"],
    ["CI=1 npx --no-install vitest run", "test"],
    ["./node_modules/.bin/playwright test test/page", "test"],
    ["node --conditions=x --test test/*.test.ts", "test"],
    ["node --import tsx --test", "test"],
    ["python3 -m pytest -q tests/", "test"],
    ["uv run pytest", "test"],
    ["/usr/bin/env pytest", "test"],
    ["cargo nextest run", "test"],
    ["cargo +nightly test", "test"],
    ["go test ./...", "test"],
    ["./gradlew build", "build"],
    ["./gradlew build -x test", "build"],
    ["./gradlew check", "test"],
    ["mvn -q verify", "test"],
    ["mvn -Dmaven.test.skip=true package", "build"],
    ["make", "build"],
    ["make -j8", "build"],
    ["make test", "test"],
    ["make lint", "lint"],
    ["xcodebuild -scheme App test", "test"],
    ["xcodebuild -scheme App", "build"],
    ["npx tsc --noEmit -p .", "types"],
    ["cargo check", "types"],
    ["mypy src", "types"],
    ["npx --no-install prettier --check .", "lint"],
    ["ruff check .", "lint"],
    ["cargo clippy -- -D warnings", "lint"],
    ["timeout 600 npm run build", "build"],
    ["bundle exec rspec spec/a_spec.rb", "test"],
    ["pnpm vitest run", "test"],
    ["npm run -s typecheck", "types"],
    ["npm.cmd test", "test"],
    ["./gradlew.bat build", "build"],
    ["gradlew.bat test", "test"],
    ["pytest.exe -q", "test"],
    ["npx.cmd vitest run", "test"],
    ['"C:\\tools\\ruff.exe" check .', "lint"],
    ["./gradlew connectedCheck", "test"],
    ["staticcheck ./...", "lint"],
    ["hadolint Dockerfile", "lint"],
    ["gofmt -l .", "lint"],
    ["npx prettier -l src", "lint"],
    ["rake spec", "test"],
    ["mvn -q install", "build"],
    ["ctest --output-on-failure", "test"],
    ["biome ci .", "lint"],
    ["pycodestyle src", "lint"],
    ["basedpyright", "types"],
    ["vue-tsc --noEmit", "types"],
    ["npm run --silent lint", "lint"],
    ["pnpm run --filter web build", "build"],
    ["npm run -w shop test:unit", "test"],
    ["node node_modules/typescript/bin/tsc -p .", "types"],
    ["node ./node_modules/vitest/vitest.mjs run", "test"],
    ["pnpm -r test", "test"],
    ["pnpm --filter web test", "test"],
    ["npm --prefix web test", "test"],
    ["npm -w pkg run test", "test"],
    ["yarn workspace web test", "test"],
    ["bash -c 'npm test'", "test"],
    ["cmd /c npm test", "test"],
    ["powershell.exe -Command npm test", "test"],
    ["webpack --mode production", "build"],
  ] as const)
    assert.equal(checkOfCommand(command)?.kind, kind, command);
  for (const command of [
    "npm install",
    "npm run check",
    "npm run build-storybook",
    "prettier --write .",
    "ruff format .",
    "git commit -m 'make test pass'",
    "echo npm test",
    "grep -r pytest .",
    "cat Makefile",
    "npm run dev",
    "gofmt -w x.go",
    "make clean",
    "make install",
    "make help",
    "make -n",
    "ninja -t clean",
    "xcodebuild -list",
    "webpack serve",
    "webpack-dev-server",
    "vitest --version",
    "pytest --collect-only",
    "tsc --init",
    "npx tsc -v",
    "git checkout main",
    "cat .github/workflows/ci.yml",
    "flow init",
    "node x.js --test-only",
    "node x.js --test",
  ])
    assert.equal(checkOfCommand(command), null, command);
});

test("a check's result is its call's only where its status reaches the call's", () => {
  for (const [command, told] of [
    ["npm test", true],
    ["cd x && npm test", true],
    ["npm test && echo done", true],
    ["(cd x && npm test)", true],
    ["npm test;", true],
    ["npm test 2>&1 > out.log", true],
    ["tsc && npm test", true],
    ["npm test 2>&1 | tail -20", false],
    ["set -o pipefail; npm test | tail -20", true],
    ["npm test; echo $?", false],
    ["npm test || true", false],
    ["false || npm test", false],
    ["npm test &", false],
    ["(cd x && npm test) | tail", false],
    ["npm run lint; npm test", false],
    ["bash -c 'npm test | tail'", false],
    ["npm test && echo PASS || echo FAIL", false],
    ["npm test && git add . ; git commit", false],
    ["for f in test/*.ts; do node --test $f; done", false],
    ["while true; do npm test && break; done", false],
    // A loop word in quotes or a here-document is no loop.
    ['npm test && git commit -m "fix\nfor the record"', true],
    ["npm test && cat <<EOF\nwhile it lasts\nEOF", true],
  ] as const)
    assert.equal(checkOfCommand(command)?.told, told, command);
  const rules = workRules();
  assert.equal(rules.checkOf("Bash", { command: "npm test", run_in_background: true })?.told, false);
  const check = rules.checkOf("Bash", { command: "npm test" })!;
  assert.equal(
    resultOf(check, false, () => ""),
    "passed",
  );
  assert.equal(
    resultOf(check, true, () => ""),
    "failed",
  );
  assert.equal(
    resultOf({ ...check, told: false }, true, () => ""),
    "unclear",
  );
  // A command the host left running in the background has not ended.
  assert.equal(
    resultOf(check, false, () => "Command was moved to the background (ID: b1) after running for 180s."),
    "unclear",
  );
  assert.equal(
    resultOf(
      check,
      false,
      () => "Command did not complete within its 120s timeout and was moved to the background (ID: b2).",
    ),
    "unclear",
  );
});

test("config.json's checks come before the base's, from a command's start, and are checked", () => {
  const extra = checksOf({ test: ["npm run check\\b"], build: ["just dist\\b"] });
  assert.equal(checkOfCommand("npm run check", extra)?.kind, "test");
  assert.equal(checkOfCommand("cd x && just dist", extra)?.kind, "build");
  for (const command of [
    "git commit -m 'npm run check passes'",
    "grep 'npm run check' README.md",
    "echo npm run check",
  ])
    assert.equal(checkOfCommand(command, extra), null, command);
  assert.throws(() => checksOf({ tests: ["x"] } as never), BuildError);
  assert.throws(() => checksOf({ test: ["("] }), BuildError);
  assert.throws(() => checksOf({ test: "npm run check" } as never), BuildError);
  assert.throws(() => checksOf({ test: [42] } as never), BuildError);
  assert.throws(() => checksOf("npm test" as never), BuildError);
});

test("a plugin's tools check and edit, and a call edits by the files it touches in the work", () => {
  const rules = workRules([pharo as unknown as Plugin], { lint: ["make style\\b"] });
  assert.equal(rules.checkOf("mcp__plugin_pharo-agent_pharo__test_run", {})?.kind, "test");
  assert.equal(rules.checkOf("mcp__pharo__critique_run", {})?.kind, "lint");
  assert.equal(rules.checkOf("mcp__pharo__tool_call", { name: "test_run", arguments: {} })?.kind, "test");
  assert.equal(rules.checkOf("mcp__pharo__method_get", {}), null);
  assert.equal(rules.checkOf("Bash", { command: "make style" })?.kind, "lint");
  assert.equal(rules.checkOf("exec_command", { cmd: ["bash", "-lc", "npm test"] })?.kind, "test");
  assert.equal(rules.checkOf("Read", { file_path: "/a/package.json" }), null);
  assert.ok(rules.edits("mcp__pharo__method_compile", {}, null, null));
  assert.ok(rules.edits("mcp__pharo__tool_call", { name: "class_slot_add" }, null, null));
  assert.ok(rules.edits("Edit", { file_path: "/a/b.ts" }, "/a", "/a"));
  assert.ok(rules.edits("Edit", { file_path: "b.ts" }, null, null));
  assert.ok(!rules.edits("Edit", { file_path: "/tmp/scratch.ts" }, "/a", "/a"), "outside the work");
  assert.ok(!rules.edits("Write", { file_path: "/home/me/.claude/memory/x.md" }, "/a", "/a"));
  assert.ok(rules.edits("Bash", { command: "sed -i '' s/a/b/ lib/x.ts" }, "/a", "/a"));
  assert.ok(!rules.edits("Read", { file_path: "/a/b.ts" }, "/a", "/a"));
  assert.ok(!rules.edits("mcp__pharo__test_run", {}, null, null));
  assert.ok(rules.edits("mcp__pharo__history_entry_revert", {}, null, null));
  // Its paths read from where it ran, judged by where its session started.
  assert.ok(rules.edits("Bash", { command: "sed -i '' s/a/b/ x.ts" }, "/a/sub", "/a"));
  assert.ok(!rules.edits("Bash", { command: "sed -i '' s/a/b/ x.ts" }, "/a/sub", "/b"));
});

test("a Pharo test run and critique tell how they ended from their answer", () => {
  const rules = workRules([pharo as unknown as Plugin]);
  const run = rules.checkOf("mcp__pharo__test_run", {})!;
  assert.equal(
    resultOf(run, false, () => "Ran 3 tests (3 passed)."),
    "passed",
  );
  assert.equal(
    resultOf(run, false, () => "Ran 30 tests (29 passed). 1 failure."),
    "failed",
  );
  assert.equal(
    resultOf(run, false, () => "Ran 2 tests (0 passed). 2 errors."),
    "failed",
  );
  assert.equal(
    resultOf(run, false, () => "Ran 3 tests (2 passed). 1 skipped."),
    "passed",
  );
  assert.equal(
    resultOf(run, false, () => "Ran 5 tests (2 passed). Timed out after 90 seconds, during T>>#a."),
    "failed",
  );
  assert.equal(
    resultOf(run, false, () => "Ran 0 tests (0 passed). X has no tests."),
    "unclear",
  );
  assert.equal(
    resultOf(run, false, () => "something else"),
    "unclear",
  );
  assert.equal(
    resultOf(run, true, () => ""),
    "failed",
  );
  const critique = rules.checkOf("mcp__pharo__critique_run", {})!;
  // MCP's openings: hits, a page of them, none, none past an offset.
  for (const [answer, result] of [
    ["No critique hits in Shop.", "passed"],
    ["1 critique hit in Shop.", "failed"],
    ["7 critique hits in Shop. Line numbers count each method as stored.", "failed"],
    ["First 20 critique hits in Shop. Next page: offset 20.", "failed"],
    ["Critique hits 21 to 40 in Shop. Next page: offset 40.", "failed"],
    ["Critique hit 47 in Shop.", "failed"],
    ["No critique hits from offset 60 in Shop.", "unclear"],
    ["No critique hits: the scope names nothing that exists.", "unclear"],
  ] as const)
    assert.equal(
      resultOf(critique, false, () => answer),
      result,
      answer,
    );
});

test("a call's flags hold its check, its result and its edit, and give them back", () => {
  for (const kind of CHECK_KINDS)
    for (const result of CHECK_RESULTS) {
      const flags = 2 | workFlags(true, kind, result);
      assert.equal(checkOfFlags(flags), kind);
      assert.equal(resultOfFlags(flags), result);
      assert.ok(flags & 16 && (flags | AGAIN) <= 2047);
    }
  assert.equal(resultOfFlags(workFlags(false, "test", "passed") | 4), null, "no result yet");
  assert.equal(checkOfFlags(workFlags(false, null)), null);
  assert.equal(workFlags(false, null), 0);
});

const EDIT = workFlags(true, null),
  TEST = workFlags(false, "test", "passed"),
  TEST_FAILED = workFlags(false, "test", "failed"),
  TEST_UNCLEAR = workFlags(false, "test", "unclear"),
  LINT_FAILED = workFlags(false, "lint", "failed"),
  FAILED = 2,
  NO_RESULT = 4;
const calls = (...flags: number[]): WorkCall[] => flags.map((f) => ({ flags: f }));

test("an outcome is the first of its rules that holds", () => {
  assert.equal(outcomeOf([]), "unedited");
  assert.equal(outcomeOf(calls(0, TEST)), "unedited");
  assert.equal(outcomeOf(calls(EDIT | FAILED)), "unedited", "an edit that failed edited nothing");
  assert.equal(outcomeOf(calls(TEST, EDIT)), "unchecked", "edited after the last check");
  assert.equal(outcomeOf(calls(EDIT)), "unchecked");
  assert.equal(outcomeOf(calls(EDIT, TEST_FAILED | FAILED)), "failing");
  assert.equal(outcomeOf(calls(EDIT, TEST_FAILED, EDIT, TEST)), "verified");
  assert.equal(outcomeOf(calls(EDIT, TEST_FAILED, TEST)), "verified", "the last of a kind decides");
  assert.equal(outcomeOf(calls(EDIT, TEST, LINT_FAILED)), "failing", "every kind must pass");
  assert.equal(outcomeOf(calls(EDIT, TEST_UNCLEAR)), "unclear");
  assert.equal(outcomeOf(calls(EDIT, TEST_UNCLEAR, LINT_FAILED)), "failing");
  assert.equal(outcomeOf(calls(EDIT, TEST, NO_RESULT)), "unfinished");
  assert.equal(outcomeOf([{ flags: EDIT }, { flags: FAILED, declined: true }]), "unfinished");
  assert.equal(
    outcomeOf([{ flags: EDIT }, { flags: TEST_FAILED | FAILED, declined: true }, { flags: 0 }]),
    "unchecked",
    "a check the person declined did not run",
  );
});

const step = (o: Partial<Step>): Step => ({
  agent: 0,
  turn: 1,
  tool: "Bash",
  detail: "npm test",
  failed: false,
  edits: false,
  args: "same",
  ...o,
});

test("a repeat is a failed call made again by its agent, in its turn, soon", () => {
  const steps = [
    step({ failed: true }),
    step({ tool: "Read", detail: "a.ts" }),
    step({ failed: true }),
    step({ tool: "Edit", detail: "a.ts", edits: true }),
    step({}),
    step({ agent: 1, failed: true }),
    step({ agent: 1, turn: 2 }),
  ];
  const r = repeatsOf(steps);
  assert.deepEqual(r[2], { of: 0, edited: false, attempt: 2 }, "nothing edited between: a loop");
  assert.deepEqual(r[4], { of: 2, edited: true, attempt: 3 });
  assert.equal(r[6], null, "another turn's call repeats nothing");
  assert.equal(r[1], null);
  const far = [step({ failed: true }), ...Array.from({ length: 5 }, (_, i) => step({ detail: `x${i}` })), step({})];
  assert.equal(repeatsOf(far)[6], null, "beyond five calls of its agent");
  const other = [step({ failed: true }), step({ agent: 2 })];
  assert.equal(repeatsOf(other)[1], null, "another agent's call repeats none of this one's");
  const changed = [step({ failed: true }), step({ args: "other" })];
  assert.equal(repeatsOf(changed)[1], null, "the same detail with other arguments is a new call");
  const page = [step({ failed: true, args: undefined }), step({ args: undefined, again: true })];
  assert.deepEqual(repeatsOf(page)[1], { of: 0, edited: false, attempt: 2 }, "a page's flag says so");
  assert.equal(repeatsOf([step({ failed: true, args: undefined }), step({ args: undefined })])[1], null);
});

test("wall time counts each moment once", () => {
  assert.equal(
    wallOf([
      [0, 10],
      [5, 20],
      [30, 40],
    ]),
    30,
  );
  assert.equal(wallOf([]), 0);
});

test("waits mark slow calls and slow answers, not the person's or subagents'", () => {
  const timed = (o: Partial<Timed>): Timed => ({ agent: 0, turn: 1, start: 0, end: 1, waits: false, ...o });
  const w = waitsOf(
    [
      timed({ start: 10, end: 50 }),
      timed({ start: 120, end: 121 }),
      timed({ start: 125, end: 400, waits: true }),
      timed({ start: 410, end: 411 }),
      timed({ start: 412, end: null }),
    ],
    () => 0,
  );
  assert.deepEqual(
    w.map((x) => [x.call, x.answer]),
    [
      [40, 0],
      [0, 70],
      [0, 0],
      [0, 0],
      [0, 0],
    ],
  );
  const parallel = waitsOf(
    [timed({ start: 0, end: 100 }), timed({ start: 1, end: 2 }), timed({ start: 101, end: 102 })],
    () => 0,
  );
  assert.equal(parallel[2].answer, 0, "the model answers after the last of calls made at once");
});

test("a page's check kinds are read through its own list", () => {
  // The page lists lint first: its index 0 is this version's lint.
  const lint = 32 | (0 << 6) | 256;
  assert.equal(checkOfFlags(workIn(lint, ["lint", "test"])), "lint");
  assert.equal(resultOfFlags(workIn(lint, ["lint", "test"])), "failed");
  // A kind this version does not know is no check; the rest is kept.
  assert.equal(workIn(32 | (1 << 6) | 16 | 1024, ["test", "fuzz"]), 16 | 1024);
  assert.equal(workIn(16, ["test"]), 16);
});

test("a check of Copilot's or agy's shell ends as their answers say", () => {
  const rules = workRules();
  const of = (name: string, input: unknown) => rules.checkOf(name, input, "/a")!;
  // Copilot's async mode and detached shells answer before the command ends.
  assert.equal(of("bash", { command: "npm test" }).told, true);
  assert.equal(of("bash", { command: "npm test", mode: "async" }).told, false);
  assert.equal(of("powershell", { command: "npm test", detach: true }).told, false);
  // A host may not tell how its command ended: agy that stopped waiting,
  // Copilot without an exit code.
  const agy = of("run_command", { CommandLine: "npm test", WaitMsBeforeAsync: 500 });
  assert.equal(agy.kind, "test");
  assert.equal(
    resultOf(agy, false, () => "Command exited with code 0.\nok"),
    "passed",
  );
  assert.equal(
    resultOf(agy, false, () => "", true),
    "unclear",
  );
});

test("where a session's folder is not known, the hosts' own files are not the work", () => {
  const rules = workRules();
  const home = os.homedir();
  assert.ok(rules.edits("Write", { file_path: path.join(home, "shop", "a.ts") }, null, null));
  for (const own of [".gemini/antigravity-cli/brain/c1/plan.md", ".claude/projects/x/memory/m.md", ".copilot/x.md"])
    assert.ok(!rules.edits("Write", { file_path: path.join(home, own) }, null, null), own);
});
