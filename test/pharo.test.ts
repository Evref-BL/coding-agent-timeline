import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import type { Plugin } from "../lib/types.ts";
import * as pharo from "../plugins/pharo.ts";
import {
  callDetail,
  callFields,
  failReason,
  imagesNow,
  listing,
  now,
  resourceOf,
  resources,
  selectorOf,
} from "../plugins/pharo.ts";
import type { PharoFields } from "../plugins/pharo.ts";
import { failMessage, failures } from "../lib/failures.ts";
import { withEnv } from "./fixture/env.ts";

const tool = (name: string) => `mcp__plugin_pharo-agent_pharo__${name}`;

test("the plugin exports what the build reads of a plugin", () => {
  const plugin: Plugin<PharoFields> = pharo;
  assert.equal(plugin.NAME, "pharo");
});

test("a method's selector comes from its pattern", () => {
  assert.equal(selectorOf("at: i put: x\n  ^ self"), "at:put:");
  assert.equal(selectorOf("Foo class >> + other ^ 1"), "+");
  assert.equal(selectorOf("size ^ 0"), "size");
  assert.equal(selectorOf(null), "");
});

test("names are listed to fit, the rest counted", () => {
  assert.equal(listing(["Alpha", "Beta", "", null]), "Alpha, Beta");
  assert.equal(
    listing(Array.from({ length: 20 }, (_, i) => `ClassNumber${i}`)),
    "ClassNumber0, ClassNumber1, ClassNumber2, ClassNumber3 +16",
  );
});

test("a Pharo call's detail is what it acts on", () => {
  assert.equal(
    callDetail(tool("method_compile"), { class: "Foo", side: "class", source: ["bar ^ 1", "baz: x ^ x"] }),
    "Foo class>>bar, Foo class>>baz:",
  );
  assert.equal(callDetail(tool("evaluate"), { code: '| a | "a comment" a := 3 + 4.\n a' }), "a := 3 + 4. a");
  const code = "| cart |\ncart := Cart new.\n" + "cart add: Apple new.\n".repeat(9);
  assert.equal(
    callDetail(tool("evaluate"), { code }),
    "cart := Cart new. cart add: Apple new. cart add: Apple new. cart add: Apple new. cart add:…",
    "a script longer than what is shown says so",
  );
  assert.equal(callDetail(tool("test_run"), { classes: ["FooTest"] }), "FooTest");
  assert.equal(callDetail(tool("method_search"), { scope: { package: "Kernel" } }), "Kernel");
  assert.equal(callDetail(tool("image_list"), {}), null);
  // A tool that passes the call on shows what the one it names acts on.
  const passed = { image: "plums", project: "/work/shop", tool: "test_run", arguments: { classes: ["PlumTest"] } };
  assert.equal(callDetail("mcp__pharo__image_call", passed), "PlumTest");
  assert.deepEqual(callFields("mcp__pharo__image_call", passed), { tool: "test_run", image: "plums", all: false });
  assert.equal(callDetail("mcp__pharo__image_call", { image: "plums", tool: "test_run" }), "plums");
  assert.equal(callDetail("Bash", { command: "ls" }), null);
});

test("image_call accepts an object written as JSON, but no other JSON value calls a tool", () => {
  const name = tool("image_call");
  const input = (args: unknown) => ({ image: "pears", tool: "evaluate", arguments: args });
  const asText = input('{"image":"plums","code":"1 + 2"}');
  assert.equal(callDetail(name, asText), "1 + 2");
  assert.deepEqual(callFields(name, asText), { tool: "evaluate", image: "pears", all: false });
  assert.equal(pharo.toolOf(name, input("{}")), "mcp__pharo__evaluate");
  for (const other of [undefined, "", "{", "null", "[]", "1", '"{}"'])
    assert.equal(pharo.toolOf(name, input(other)), "mcp__pharo__image_call");
});

test("a Pharo call of several targets says why they failed, as far as its answer tells", () => {
  const why = (...paragraphs: string[]) => failReason(tool("method_compile"), paragraphs.join("\n\n"));
  const gone = "Class Pear does not exist. Did you mean: Peach.";
  const variable = (name: string) => `Unable to compile method on Fig: Undeclared variable: ${name}. It is a slot.`;
  assert.equal(why("Compiled 0 of 2 methods. 2 failed.", gone, gone), "Class Pear does not exist.");
  assert.equal(
    why("Compiled 0 of 2 methods. 2 failed.\nWarning for each: slow", variable("a"), variable("b")),
    "Unable to compile method on Fig: Undeclared variable: a",
  );
  // The other tools that take several targets answer alike.
  assert.equal(
    why("Got 0 of 2 methods. 2 failed.", "Method Fig>>a does not exist.", "Method Fig>>b does not exist."),
    "Method Fig>>a does not exist.",
  );
  assert.equal(
    why(
      "Compiled 0 of 4 methods. 4 failed.",
      "Unable to compile method on Fig: Missing opener for closer: ]",
      variable("a"),
      "The source holds more than one method: b starts another at line 3. Pass each apart.",
      variable("c"),
    ),
    "Unable to compile method on Fig: Missing opener for closer: ] · " +
      "Unable to compile method on Fig: Undeclared variable: a · 1 other reason",
  );
  // Cut in its middle, by a host that says so, and at its end.
  assert.equal(
    why("Compiled 0 of 3 methods. 3 failed.", gone, "Unable to com… [90 characters truncated] …", "Unable to"),
    "Class Pear does not exist. · 2 reasons not known",
  );
  assert.equal(
    why("Compiled 0 of 2 methods. 2 failed.", "Class Pear does not exist. Did you… [90 characters truncated] …"),
    "Class Pear does not exist. · 1 reason not known",
  );
  // A last reason is whole however it ends, and a name may be any word.
  const syntax = "Unable to compile method on Fig: Missing opener for closer: ]";
  for (const [told, said] of [
    [[gone, syntax], `Class Pear does not exist. · ${syntax}`],
    [[syntax, gone], `${syntax} · Class Pear does not exist.`],
    [
      [gone, "Unable to compile method on Fig: Undeclared variable: truncated"],
      "Class Pear does not exist. · Unable to compile method on Fig: Undeclared variable: truncated",
    ],
    [
      ["Unable to compile method on Fig: Undeclared variable: truncated", gone],
      "Unable to compile method on Fig: Undeclared variable: truncated · Class Pear does not exist.",
    ],
  ] as [string[], string][])
    assert.equal(why("Compiled 0 of 2 methods. 2 failed.", ...told), said);
  // A paragraph that holds an empty line is no reason of its own.
  assert.equal(
    why("Compiled 0 of 2 methods. 2 failed.", `${variable("a")}\nLine 1:`, "a ^ 1", gone),
    "Unable to compile method on Fig: Undeclared variable: a · Class Pear does not exist.",
  );
  // Nor where the paragraphs are as many as the targets.
  assert.equal(
    why("Compiled 0 of 3 methods. 3 failed.", `${variable("a")}\nLine 1:`, "a ^ 1", gone),
    "Unable to compile method on Fig: Undeclared variable: a · Class Pear does not exist. · 1 reason not known",
  );
  assert.equal(
    why("Compiled 0 of 2 methods. 2 failed.", gone, "Please try again."),
    "Class Pear does not exist. · 1 reason not known",
  );
  // What was done is no reason, nor is what the tool does not say.
  assert.equal(why("Compiled 1 of 2 methods. 1 failed.", "Created method Fig>>a.", gone), "Class Pear does not exist.");
  assert.equal(why("Compiled 1 of 2 methods. 1 failed.", "Created method Fig>>a.", "Something else happened."), null);
  assert.equal(why("Compiled 0 of 2 methods. 2 failed."), null);
  assert.equal(why("Class Pear does not exist.", "Compiled 0 of 2 methods. 2 failed."), null);
  assert.equal(failReason("Bash", `Compiled 0 of 1 files. 1 failed.\n\n${gone}`), null);
});

test("calls that failed for the same reasons have one pattern, however long the names in them", () => {
  const { failPattern } = failures([pharo]);
  const names = ["Fig", `Fig${"Tree".repeat(9)}Test`, `Fig${"Tree".repeat(14)}Test`];
  const patterns = new Set<string>();
  for (const cls of names)
    for (let n = 1; n < 110; n++) {
      const answer = [
        "Compiled 0 of 4 methods. 4 failed.",
        `Unable to compile method on ${cls}: Undeclared variable: weight`,
        `Did not compile ${cls}>>${"t".repeat(n)}, because a critique blocks compiling it:\nline 1: Unused argument`,
        "Unable to compile method on Fig: Missing opener for closer: ]",
      ].join("\n\n");
      const message = failMessage(answer, undefined, (text) => failReason(tool("method_compile"), text));
      patterns.add(failPattern(message));
    }
  const [pattern, ...others] = patterns;
  assert.deepEqual(others, []);
  assert.ok(
    pattern.startsWith(
      "Unable to compile method on <Class>: Undeclared variable: <name> · Did not compile <Class>>><selector>, because",
    ),
    pattern,
  );
});

test("a Pharo call keeps the image it names", () => {
  assert.deepEqual(callFields(tool("image_start"), { name: "dev" }), { tool: "image_start", image: "dev", all: false });
  assert.deepEqual(callFields(tool("image_stop"), { all: true }), { tool: "image_stop", image: null, all: true });
  assert.equal(callFields("Read", {}), null);
  // For the live page: none named is the default image, and a call of
  // another's tools is none of its.
  assert.equal(resourceOf(tool("tool_call"), { name: "test_run", image: "dev", arguments: {} }), "dev");
  assert.equal(resourceOf(tool("test_run"), { classes: ["FooTest"] }), null);
  assert.equal(resourceOf("Read", { image: "dev" }), undefined);
});

test("an image runs from its start to its stop, and takes the calls naming none", () => {
  const call = (i: number, t: number, name: string, image: string | null, ok = true) => ({
    i,
    t,
    end: t + 1,
    name: `mcp__pharo__${name}`,
    ok,
    project: 0,
    cwd: "",
    fields: { tool: name, image, all: false },
  });
  const [images] = resources(
    [
      call(0, 100, "image_start", "dev"),
      call(1, 200, "evaluate", null),
      call(2, 300, "image_stop", "dev"),
      call(3, 400, "evaluate", null),
    ],
    0,
  );
  assert.deepEqual(images.items, [{ n: "dev", p: 0, c: 100, d: null, r: [[100, 301]], l: 301 }]);
  assert.deepEqual(images.calls, [0, 0, 0, 1, 0, 2, 2, 0, 0]);
});

test("the images now are PLexus's, by the names calls give them, with the sessions that used them and their calls", async () => {
  const at = Date.parse("2026-11-03T09:00:00Z") / 1000;
  assert.deepEqual(
    imagesNow([
      {
        name: "shop.1a2b3c4d-dev",
        running: true,
        sessions: [
          {
            id: "s1",
            calls: [
              { tool: "class_get", started: "2026-11-03T09:00:00.000Z", ended: "2026-11-03T09:00:02.500Z" },
              {
                tool: "test_run",
                started: "2026-11-03T09:00:03.000Z",
                ended: "2026-11-03T09:00:04.000Z",
                failed: true,
              },
            ],
          },
          { id: "s2", calls: [{ tool: "evaluate", started: "2026-11-03T09:00:05.000Z", running: true }] },
        ],
      },
      { name: "lab-pretty-print-formatter", running: false },
    ]),
    {
      images: [
        {
          name: "dev",
          key: "shop.1a2b3c4d-dev",
          running: true,
          sessions: ["s1", "s2"],
          calls: [
            { session: "s1", tool: "class_get", t: at, end: at + 2.5, ok: true, running: false },
            { session: "s1", tool: "test_run", t: at + 3, end: at + 4, ok: false, running: false },
            { session: "s2", tool: "evaluate", t: at + 5, running: true },
          ],
        },
        { name: "pretty-print-formatter", key: "lab-pretty-print-formatter", running: false, sessions: [], calls: [] },
      ],
    },
  );
  // From PLexus's own home: none in a new one.
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "cat-plexus-"));
  try {
    assert.deepEqual(await withEnv({ PLEXUS_HOME: home }, now), { images: [] });
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});
