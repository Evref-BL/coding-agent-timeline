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
  imagesNow,
  listing,
  now,
  resourceOf,
  resources,
  selectorOf,
} from "../plugins/pharo.ts";
import type { PharoFields } from "../plugins/pharo.ts";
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
  assert.equal(callDetail("Bash", { command: "ls" }), null);
});

test("a Pharo call keeps the image it names", () => {
  assert.deepEqual(callFields(tool("image_start"), { name: "dev" }), { image: "dev", all: false });
  assert.deepEqual(callFields(tool("image_stop"), { all: true }), { image: null, all: true });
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
