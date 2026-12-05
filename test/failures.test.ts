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
