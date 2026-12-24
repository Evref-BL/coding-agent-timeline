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
  assert.equal(failMessage(head + '{\n  "error": "nope"\n}'), 'Exit code 1 · "error": "nope"');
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

test("a line that holds a word is one in any script", () => {
  assert.equal(failMessage("Exit code 1\n文件不存在"), "Exit code 1 · 文件不存在");
  assert.equal(failMessage("Exit code 1\n---\n404\nнет файла"), "Exit code 1 · нет файла");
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

test("a command's failure is named by the line that says its error, wherever it is printed", () => {
  const said = (...lines: string[]) => failMessage(["Exit code 1", ...lines].join("\n"));
  const trace = ["Traceback (most recent call last):", '  File "tune.py", line 3, in <module>', "    weigh(x)"];
  assert.equal(said("12", ...trace, "KeyError: 'scale'"), "Exit code 1 · KeyError: 'scale'");
  assert.equal(
    said("total 8", "a.txt", "cat: b.txt: No such file or directory"),
    "Exit code 1 · cat: b.txt: No such file or directory",
  );
  assert.equal(said("ok", "(eval):1: no matches found: *.jam"), "Exit code 1 · (eval):1: no matches found: *.jam");
  assert.equal(
    said("ok", "\x1b[31mError: no jam\x1b[0m", "    at stir (jam.js:3:1)", "Node.js v26"),
    "Exit code 1 · Error: no jam",
  );
  assert.equal(
    said("a", "jam.ts(3,4): error TS1: bad", "jam.ts(5,4): error TS2: worse"),
    "Exit code 1 · jam.ts(3,4): error TS1: bad",
  );
  // The last command gives the exit code: its error is the last printed.
  assert.equal(
    said("ls: jars: No such file or directory", "12 jars", "fatal: not a git repository"),
    "Exit code 1 · fatal: not a git repository",
  );
});

test("a line that only mentions an error does not name a failure", () => {
  const said = (...lines: string[]) => failMessage(["Exit code 1", ...lines].join("\n"));
  assert.equal(said("jam.ts", "  error: string | null;", "no error was found"), "Exit code 1 · jam.ts");
  assert.equal(said("46", '"', "two jars"), "Exit code 1 · two jars");
  assert.equal(said("46", "---"), "Exit code 1");
});
