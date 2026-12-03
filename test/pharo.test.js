import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { callDetail, callFields, debugEntries, evidence, listing, resources, selectorOf } from "../plugins/pharo.js";

const tool = (name) => `mcp__plugin_pharo-agent_pharo__${name}`;

test("a method's selector comes from its pattern", () => {
  assert.equal(selectorOf("at: i put: x\n  ^ self"), "at:put:");
  assert.equal(selectorOf("Foo class >> + other ^ 1"), "+");
  assert.equal(selectorOf("size ^ 0"), "size");
  assert.equal(selectorOf(null), "");
});

test("names are listed to fit, the rest counted", () => {
  assert.equal(listing(["Alpha", "Beta", "", null]), "Alpha, Beta");
  assert.equal(listing(Array.from({ length: 20 }, (_, i) => `ClassNumber${i}`)), "ClassNumber0, ClassNumber1, ClassNumber2, ClassNumber3 +16");
});

test("a Pharo call's detail is what it acts on", () => {
  assert.equal(callDetail(tool("method_compile"), { class: "Foo", side: "class", source: ["bar ^ 1", "baz: x ^ x"] }),
    "Foo class>>bar, Foo class>>baz:");
  assert.equal(callDetail(tool("evaluate"), { code: '| a | "a comment" a := 3 + 4.\n a' }), "a := 3 + 4.");
  assert.equal(callDetail(tool("test_run"), { classes: ["FooTest"] }), "FooTest");
  assert.equal(callDetail(tool("method_search"), { scope: { package: "Kernel" } }), "Kernel");
  assert.equal(callDetail(tool("image_list"), {}), null);
  assert.equal(callDetail("Bash", { command: "ls" }), null);
});

test("a Pharo call keeps the image it names", () => {
  assert.deepEqual(callFields(tool("image_start"), { name: "dev" }), { image: "dev", all: false });
  assert.deepEqual(callFields(tool("image_stop"), { all: true }), { image: null, all: true });
  assert.equal(callFields("Read", {}), null);
});

test("an image runs from its start to its stop, and takes the calls naming none", () => {
  const call = (i, t, name, image, ok = true) =>
    ({ i, t, end: t + 1, name: `mcp__pharo__${name}`, ok, project: 0, cwd: "", fields: { image, all: false } });
  const [images] = resources([call(0, 100, "image_start", "dev"), call(1, 200, "evaluate", null),
    call(2, 300, "image_stop", "dev"), call(3, 400, "evaluate", null)], 0);
  assert.deepEqual(images.items, [{ n: "dev", p: 0, c: 100, d: null, r: [[100, 301]], l: 301 }]);
  assert.deepEqual(images.calls, [0, 0, 0, 1, 0, 2, 2, 0, 0]);
});

test("a debug log gives the entries dated within the session, each cut to its head", () => {
  const entry = (error, at, more = "") => `THERE_BE_DRAGONS_HERE\r\n${error}\r\n${at}\r\n\r\nVM: x\r\n${more}`;
  const log = entry("Error: before", "2 November 2026 9:00:00 am") +
    "====\nNotice: no date\n====\n" +
    entry("Error: in it", "2 November 2026 12:30:05.5 pm") +
    entry("Error: long", "2 November 2026 1:00:00 pm", "frame\n".repeat(1000)) +
    entry("Error: after", "3 November 2026 12:00:00 am");
  const at = (h, m) => new Date(2026, 10, 2, h, m).getTime() / 1000;
  const got = debugEntries(log, at(12, 0), at(13, 30), 200);
  assert.deepEqual(got.map((e) => e.split("\n")[0]), ["Error: in it", "Error: long"]);
  assert.equal(got[0], "Error: in it\n2 November 2026 12:30:05.5 pm\n\nVM: x");
  assert.match(got[1], /\nframe\n\[… the rest of this entry is cut …\]$/);
  assert.ok(got[1].length < 250);
});

test("the evidence says what it could not read", async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pharo-evidence-"));
  const saved = { ...process.env };
  t.after(() => {
    for (const k of ["CLAUDE_CONFIG_DIR", "PATH"]) if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k];
    fs.rmSync(tmp, { recursive: true, force: true });
  });
  process.env.CLAUDE_CONFIG_DIR = path.join(tmp, "claude");
  const images = (...names) => [{ key: "images", items: names.map((n) => ({ n })) }];
  const facts = (sections) => Object.fromEntries(sections.map((x) => [x.title, Object.fromEntries(x.facts ?? [])]));

  // No plugin installed, no image used: the versions alone, and no PLexus run.
  assert.deepEqual(facts(await evidence({ cwd: tmp, start: 0, end: 1, resources: images() })),
    { Versions: { "pharo-agent plugin": "not installed in Claude Code", PLexus: "unknown" } });

  // PLexus does not answer: an npx that fails.
  const bin = path.join(tmp, "bin");
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, "npx"), "#!/bin/sh\necho 'npm error 404 Not Found' >&2\nexit 1\n", { mode: 0o755 });
  fs.writeFileSync(path.join(bin, "npx.cmd"), "@echo npm error 404 Not Found 1>&2\r\n@exit /b 1\r\n");
  process.env.PATH = bin + path.delimiter + saved.PATH;
  assert.deepEqual(facts(await evidence({ cwd: tmp, start: 0, end: 1, resources: images("dev") })).Images,
    { "PLexus did not list them": "npm error 404 Not Found" });
});
