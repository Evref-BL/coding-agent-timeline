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

/** Messages of the Pharo tools, by the one pattern that each group has. */
const ONE_PATTERN: Record<string, string[]> = {
  "Evaluation failed during compilation (OCUndeclaredVariableNotice): Undeclared variable: <name>": [
    "Evaluation failed during compilation (OCUndeclaredVariableNotice): Undeclared variable: pear",
    "Evaluation failed during compilation (OCUndeclaredVariableNotice): Undeclared variable: QuinceJam Line 3",
  ],
  "Evaluation failed during execution (OCCompilationError): Compilation failed with following errors: Undeclared variable: <name>":
    [
      "Evaluation failed during execution (OCCompilationError): Compilation failed with following errors: - OCUndeclaredVariableNotice(68:Undeclared variable named pear in weigh:)",
      "Evaluation failed during execution (OCCompilationError): Compilation of Pear>>weigh: failed with following errors: - OCUndeclaredVariableNotice(1204:Undeclared variable named x in weigh:)",
      "Evaluation failed during execution (OCCompilationError): Compilation of Pear class>>new failed with following errors: - OCUndeclaredVariableNotice(9:Undeclared variable named Jam in new)",
    ],
  "Refactoring warning for changeDefinition: Methods use what this change takes away, and would read undeclared variables: <names>":
    [
      "Refactoring warning for changeDefinition: Methods use what this change takes away, and would read undeclared variables: Pear>>weigh (scale); Pear>>ripe (colour). Rerun with force: true to proceed anyway.",
      "Refactoring warning for changeDefinition: Methods use what this change takes away, and would read undeclared variables: Quince class>>default (default). Rerun with force: true to proceed anyway.",
    ],
  "Unable to compile method on <Class>: Undeclared variable: <name>": [
    "Unable to compile method on Pear: Undeclared variable: scale",
    "Compiled 0 of 3 methods. 3 failed. · Unable to compile method on Quince class: Undeclared variable: jam",
    "Compiled 2 of 3 methods. 1 failed. · Unable to compile method on Quince: Undeclared variable: jar",
  ],
  "Class <Class> does not exist.": [
    "Class Pear does not exist. Create it with class_create, then compile into it.",
    "Class Quince does not exist. Did you mean: QuinceJam, NotFound.",
    "Compiled 0 of 2 methods. 2 failed. · Class Fig does not exist.",
  ],
  "Method <Class>>><selector> does not exist.": [
    "Method Pear>>weigh:on: does not exist. method_search with scope.classes lists the methods of Pear.",
    "Got 0 of 2 methods. 2 failed. · Method Quince class>>new does not exist.",
  ],
  "Package <Package> does not exist.": [
    "Package Fruit-Tests does not exist.",
    "Package Jam-Core does not exist. Did you mean: Jam, Jam-Tests.",
  ],
  "No repository is registered at <path>. · Class <Class> does not exist.": [
    "No repository is registered at /work/pear. Registered: Fig. · Class Pear does not exist.",
    "No repository is registered at /jam. · Class Plum does not exist.",
  ],
  "Evaluation failed during execution (KeyNotFound): key <key> not found in MethodDictionary": [
    "Evaluation failed during execution (KeyNotFound): key #weigh:on: not found in MethodDictionary",
    "Evaluation failed during execution (KeyNotFound): key 'two pears' not found in MethodDictionary",
    "Evaluation failed during execution (KeyNotFound): key 12 not found in MethodDictionary",
  ],
  "Image <image> is not running. Start it with image_start; it starts as it was last saved.": [
    "Image pears is not running. Start it with image_start; it starts as it was last saved.",
    "Image quince-jam-2 is not running. Start it with image_start; it starts as it was last saved.",
  ],
};

test("a failure has one pattern, whatever names it gives and however many targets its call had", () => {
  const { failPattern } = failures([pharo]);
  for (const [pattern, messages] of Object.entries(ONE_PATTERN))
    for (const message of messages) assert.equal(failPattern(message), pattern, message);
});

test("a failure has the class of its cause, whether its call had one target or several", () => {
  const { failClass } = failures([pharo]);
  const heads = ["", "Compiled 0 of 2 methods. 2 failed. · ", "Compiled 1 of 2 methods. 1 failed. · "];
  const reasons: [cls: string, reason: string][] = [
    ["compilation", "Did not compile Pear>>ripe, because a critique blocks compiling it: line 1: Unused argument"],
    ["compilation", "Did not compile Pear class>>new, because 2 critiques block compiling it: line 1: Unused argument"],
    ["compilation", "Unable to compile method on Pear: Undeclared variable: weight"],
    ["domain", "Class Pear does not exist."],
    ["domain", "Class Pear does not exist. Did you mean: NotFound, PearError."],
    ["domain", "Class NotFound does not exist."],
    // Named after an error, or a timeout, and extended by a project.
    ["domain", "Class UndefinedObject class does not exist."],
    ["domain", "Class ConnectionTimeout does not exist."],
    ["domain", "Method UndefinedObject>>isPear does not exist."],
    ["domain", "Method ZeroDivide class>>new does not exist."],
    ["domain", "Method Pear>>waitTimeout: does not exist."],
    ["domain", "Package NotFound-Tests does not exist."],
    ["domain", "Method Pear>>ripe does not exist."],
    ["domain", "Method Pear class>>ripe:on: does not exist. Did you mean: Pear>>ripe."],
  ];
  for (const [cls, reason] of reasons)
    for (const head of heads) assert.equal(failClass(head + reason), cls, head + reason);
  // Without a reason, what the call was for tells.
  for (const bare of ["Compiled 0 of 2 methods. 2 failed.", "Compiled 1 of 2 methods. 1 failed."])
    assert.equal(failClass(bare), "compilation", bare);
  // What an evaluation raised stays an exception.
  for (const raised of [
    "Evaluation failed during execution (MessageNotUnderstood): Message not understood: Pear >> #ripe Did you mean: ripen",
    "Evaluation failed during execution (NotFound): 3 not found in Array",
    "Evaluation failed during execution (KeyNotFound): key #waitFor:ifTimedOut: not found in MethodDictionary",
    "Error in Pear>>ripe",
  ])
    assert.equal(failClass(raised), "exception", raised);
});

test("a suggested selector changes neither the cause nor the pattern of a missing send", () => {
  const { failClass, failPattern } = failures([pharo]);
  const missing = "Evaluation failed during execution (MessageNotUnderstood): Message not understood: Pear >> #wait:";
  const suggestion = missing + " Did you mean: wait:onTimeout:";
  assert.equal(failClass(suggestion), "exception");
  assert.equal(failPattern(suggestion), failPattern(missing));
  assert.equal(failClass(suggestion + " · Timed out after 3 seconds"), "timeout");
});

test("the receiver, selector and dictionary name distinguish failures without deciding their class", () => {
  const { failClass, failPattern } = failures([pharo]);
  const send = (what: string) => `(MessageNotUnderstood): Message not understood: ${what}`;
  const messages = [
    send("BlockClosure >> #valueWithin:onTimeOut:"),
    send("BlockClosure >> #valueWithin:onTimeOut: Did you mean: valueWithin:onTimeout:"),
    send("ZnClient >> #timeout"),
    send("TimeoutError class >> #foo"),
    "(KeyNotFound): key #foo not found in TimeoutRegistry",
    "Error: MessageNotUnderstood: Client>>timeout",
  ];
  for (const message of messages) assert.equal(failClass(message), "exception", message);
  assert.match(failPattern(messages[0]), /#valueWithin:onTimeOut:/);
  assert.match(failPattern(messages[4]), /TimeoutRegistry/);
  assert.equal(failClass("Evaluation failed during execution (Timeout): timed out"), "timeout");
});

test("failures with different causes keep patterns of their own", () => {
  const { failPattern } = failures([pharo]);
  const told = [
    "Evaluation failed during execution (MessageNotUnderstood): Message not understood: Pear >> #weigh",
    "Evaluation failed during execution (MessageNotUnderstood): Message not understood: Pear >> #ripe",
    "Evaluation failed during execution (KeyNotFound): key #weigh not found in SystemEnvironment",
    "Evaluation failed during execution (KeyNotFound): key #weigh not found in MethodDictionary",
    "Compiled 0 of 2 methods. 2 failed.",
    "Compiled 0 of 2 methods. 2 failed. · Class Pear does not exist. · Unable to compile method on Jam: Undeclared variable: x",
    "Compiled 0 of 2 methods. 2 failed. · Class Pear does not exist. · 1 reason not known",
    "Compiled 0 of 2 methods. 2 failed. · Class Pear does not exist.",
    "Image pears did not answer evaluate within 60 s, and still runs.",
    "Image pears stopped before answering evaluate.",
  ];
  assert.equal(new Set(told.map(failPattern)).size, told.length);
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
