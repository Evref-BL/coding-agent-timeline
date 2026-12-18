import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import type { Plugin } from "../lib/types.ts";
import * as pharo from "../plugins/pharo.ts";
import { callDetail, callFields, imagesNow, listing, now, resources, selectorOf } from "../plugins/pharo.ts";
import type { PharoFields } from "../plugins/pharo.ts";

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
  assert.equal(callDetail("Bash", { command: "ls" }), null);
});

test("a Pharo call keeps the image it names", () => {
  assert.deepEqual(callFields(tool("image_start"), { name: "dev" }), { image: "dev", all: false });
  assert.deepEqual(callFields(tool("image_stop"), { all: true }), { image: null, all: true });
  assert.equal(callFields("Read", {}), null);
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
    fields: { image, all: false },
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

test("the images now are PLexus's, by the names calls give them, with the sessions that used them", async () => {
  assert.deepEqual(
    imagesNow([
      { name: "shop.1a2b3c4d-dev", running: true, sessions: [{ id: "s1" }, { id: "s2" }] },
      { name: "lab-pretty-print-formatter", running: false },
    ]),
    {
      images: [
        { name: "dev", key: "shop.1a2b3c4d-dev", running: true, sessions: ["s1", "s2"] },
        { name: "pretty-print-formatter", key: "lab-pretty-print-formatter", running: false, sessions: [] },
      ],
    },
  );
  // From PLexus's own home: none in a new one.
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "cat-plexus-"));
  const was = process.env.PLEXUS_HOME;
  process.env.PLEXUS_HOME = home;
  try {
    assert.deepEqual(await now(), { images: [] });
  } finally {
    if (was === undefined) delete process.env.PLEXUS_HOME;
    else process.env.PLEXUS_HOME = was;
    fs.rmSync(home, { recursive: true, force: true });
  }
});
