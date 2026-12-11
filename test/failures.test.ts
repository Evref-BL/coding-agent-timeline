import assert from "node:assert/strict";
import test from "node:test";
import { failMessage, failures } from "../lib/failures.ts";
import * as pharo from "../plugins/pharo.ts";

test("a failure's message is its first line that says something", () => {
  assert.equal(
    failMessage("\n  Exit code 1\nfatal: not a git repository\n"),
    "Exit code 1 · fatal: not a git repository",
  );
  assert.equal(
    failMessage("<tool_use_error>File has not been read yet.</tool_use_error>"),
    "<tool_use_error>File has not been read yet.",
  );
  assert.equal(failMessage([{ type: "text", text: '{"error": {"message": "no such class"}}' }]), "no such class");
  assert.equal(failMessage([{ type: "image" }]), '[{"type": "image"}]');
  assert.equal(failMessage(""), "(no message)");
});

test("a Codex tool's failure is read under the lines Codex writes before its output", () => {
  const head = "Chunk ID: 4f2a\nWall time: 0.2 seconds\nProcess exited with code 1\nOriginal token count: 9\nOutput:\n";
  assert.equal(failMessage(head + "fatal: not a git repository\n"), "Exit code 1 · fatal: not a git repository");
  assert.equal(failMessage(head), "Exit code 1");
  assert.equal(failMessage(head.replace("code 1", "code 0") + "done"), "done");
  // An MCP tool's answer: its content, then the JSON's summary.
  const answer = JSON.stringify({
    status: "error",
    summary: "Evaluation failed (ZeroDivide)",
    error: { message: "x" },
  });
  assert.equal(failMessage("Wall time: 1.5 seconds\nOutput:\n" + answer), "Evaluation failed (ZeroDivide)");
  assert.equal(
    failMessage("Wall time: 1.5 seconds\nOutput:\n" + JSON.stringify([{ type: "text", text: answer }])),
    "Evaluation failed (ZeroDivide)",
  );
  assert.equal(failMessage("Wall time: 1.5 seconds\nOutput:\n"), "(no message)");
  // A script that failed: the line after its error's heading.
  assert.equal(
    failMessage("Script failed\nWall time 0.3 seconds\nOutput:\n\nScript error\nTypeError: x is not a function"),
    "TypeError: x is not a function",
  );
  assert.equal(failMessage("Script failed\nError: Quince is referenced"), "Error: Quince is referenced");
  assert.equal(
    failMessage(JSON.stringify({ output: "patch rejected", metadata: { exit_code: 1, duration_seconds: 0 } })),
    "Exit code 1 · patch rejected",
  );
  // Another tool's output that only holds such a line further down is its own.
  assert.equal(failMessage("Exit code 1\nWall time: 3\nOutput:\nboom"), "Exit code 1 · Wall time: 3");
  // A shell's output is read by its first line, JSON or not, as Claude Code's.
  assert.equal(failMessage(head + '{\n  "error": "nope"\n}'), "Exit code 1 · {");
  // An exit code below 0, as a killed process has.
  assert.equal(failMessage(head.replace("code 1", "code -1") + "killed"), "Exit code -1 · killed");
  assert.equal(failures([]).failClass("Exit code -1 · killed"), "exit code");
  // A JSON output's error says more than its output.
  assert.equal(
    failMessage(JSON.stringify({ output: "", metadata: { kind: "x" }, error: "Not found: Foo" })),
    "Not found: Foo",
  );
  // An error kept as a dict.
  assert.equal(failMessage({ error: { message: "tool call failed: no such tool" } }), "tool call failed: no such tool");
  assert.equal(failMessage({ content: [], isError: true }), "(no message)");
});

test("what the user typed when declining is left out", () => {
  assert.equal(
    failMessage("The user doesn't want to proceed. the user said:\nnot this one"),
    "The user doesn't want to proceed. the user said: …",
  );
});

test("a failure's class and pattern take the plugins' rules", () => {
  const { failClass, failPattern } = failures([pharo]);
  assert.equal(failClass("Exit code 2 · boom"), "exit code");
  assert.equal(failClass("Error: MessageNotUnderstood: Foo>>bar"), "exception");
  assert.equal(failClass("no image is running"), "unreachable");
  assert.equal(failClass("something else"), "other");
  assert.equal(
    failPattern("Error in Foo>>bar at /Users/me/x.st line 12: 'quoted' deadbeef1"),
    "Error in <Class>>>bar at <path> line N: … <id>",
  );
});

test("a plugin cannot add to a class that does not exist", () => {
  assert.throws(() => failures([{ NAME: "x", LABEL: "X", FAIL_PATTERNS: { nope: "a" } }]), /does not exist/);
});
