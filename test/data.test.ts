// The data's contract, lib/data.ts: what the build writes keeps to it and
// reads back whole, what breaks it is named by its path, and
// docs/data.schema.json is made from it.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { pageData, readData } from "../lib/data.ts";
import type { PageData } from "../lib/data.ts";
import { SCHEMA, schemaText } from "../scripts/data-schema.ts";

const EXPECTED = path.join(import.meta.dirname, "fixture", "expected");
const expected = (name: string): PageData =>
  JSON.parse(fs.readFileSync(path.join(EXPECTED, name, "data.json"), "utf8"));

test("the build's data keeps to the contract, which names each of its fields", () => {
  for (const name of ["local", "forges", "report"]) {
    const data = expected(name);
    const r = readData(data);
    assert.deepEqual([r.problems, r.warnings], [undefined, undefined], name);
    // Read by the contract, it loses nothing: it holds no field the
    // contract does not name.
    assert.deepEqual(pageData.parse(data), data, name);
  }
});

test("what breaks the contract is named by its path, with what was expected", async (t) => {
  const MARK = '<b class="injected">x</b>';
  const cases: [what: string, change: (d: PageData) => void, said: string][] = [
    [
      "a count as a string",
      (d) => Object.assign(d.prs[0], { ad: MARK }),
      "prs[0].ad: Invalid input: expected number, received string",
    ],
    ["a hash with markup", (d) => (d.commits[0][2] = MARK), "commits[0][2]: expected a hash in hex"],
    [
      "an index out of its list",
      (d) => (d.prompts[0].s = 99),
      `prompts[0].s: expected an index into sessions (0 to ${expected("forges").sessions.length - 1}), got 99`,
    ],
    [
      "a call's session out of its list",
      (d) => (d.calls[8 + 3] = 99),
      `calls[11]: call 1's session: expected an index into sessions (0 to ${expected("forges").sessions.length - 1}), got 99`,
    ],
    ["calls in no whole groups", (d) => d.calls.push(0), "calls: expected groups of 8 integers, got"],
    [
      "a touch's file out of its list",
      (d) => (d.touches![1] = d.details.length),
      `touches[1]: touch 0's file: expected an index into details (0 to ${expected("forges").details.length - 1}), got ${expected("forges").details.length}`,
    ],
    ["a touch of no kind", (d) => (d.touches![2] = 3), "touches[2]: touch 0's touch: expected 0, 1 or 2, got 3"],
    [
      "a resource key that is no word",
      (d) => (d.plugins.pharo.resources[0].key = `"${MARK}`),
      "plugins.pharo.resources[0].key: expected a word: a letter, then letters, digits, _ and -",
    ],
    [
      "a resource key the page uses",
      (d) => (d.plugins.pharo.resources[0].key = "sessions"),
      "plugins.pharo.resources[0].key: expected none of the page's own keys",
    ],
    [
      "a session id that is no id",
      (d) => (d.sessions[0].id = "aaaa1111; touch pwned"),
      "sessions[0].id: expected a session id: letters, digits, _ and -",
    ],
    ["a javascript: URL", (d) => (d.prs[0].u = "javascript:alert(1)"), "prs[0].u: expected an http(s) URL"],
    [
      "a model's requests as markup",
      (d) => {
        const asked: Record<string, unknown> = d.prompts.find((p) => p.mr)!.mr!;
        asked[Object.keys(asked)[0]] = MARK;
      },
      '.mr["',
    ],
    [
      "a part left out that the page does not know",
      (d) => (d.left = ["secrets" as "logs"]),
      "left[0]: Invalid option: expected one of",
    ],
    [
      "a pick out of its list",
      (d) => (d.init = { pick: { k: "pr", i: d.prs.length } }),
      `init.pick.i: expected an index into prs (0 to ${expected("forges").prs.length - 1}), got ${expected("forges").prs.length}`,
    ],
    ["no data", (d) => Object.assign(d, { sessions: undefined }), "sessions: Invalid input: expected array"],
    [
      "a session forked from itself",
      (d) => (d.sessions[1].f = 1),
      "sessions[1].f: expected a session before it (0 to 0), got 1",
    ],
    [
      "sessions forked from each other",
      (d) => [(d.sessions[0].f = 1), (d.sessions[1].f = 0)],
      "sessions[0].f: expected none, as it is the first, got 1",
    ],
    [
      "a fork before the session it came from",
      (d) => (d.sessions[1].f = 3),
      "sessions[1].f: expected a session before it (0 to 0), got 3",
    ],
    [
      "a Codex thread forked from a Claude Code session",
      (d) => Object.assign(d.sessions[1], { f: 0, host: "codex" }),
      "sessions[1].f: expected a session of its host, codex, got 0",
    ],
    [
      "a time a million years away",
      (d) => (d.sessions[0].a = -1e12),
      "sessions[0].a: Too small: expected number to be >=",
    ],
    ["a t0 past the dates a page shows", (d) => (d.t0 = 9007199254740000), "t0: Too big: expected number to be <="],
    [
      "a call's start the page cannot hold",
      (d) => (d.calls[0] = 2 ** 31),
      `calls[0]: call 0's start: expected a time within ${2 ** 31 - 1} seconds of t0, got ${2 ** 31}`,
    ],
    ...(
      [
        ["a check's flags on a page without check kinds", (d) => delete d.checkKinds, 32],
        ["a check's result without a check", (d) => d, 256],
        ["a check both failed and unclear", (d) => d, 32 | 256 | 512],
        ["a check of a kind the page does not list", (d) => (d.checkKinds = ["test"]), 32 | 64],
        ["a flag above 1024", (d) => d, 2048],
      ] as [string, (d: PageData) => unknown, number][]
    ).map(([what, page, flags]): [string, (d: PageData) => void, string] => [
      what,
      (d) => {
        page(d);
        d.calls[4] = flags;
      },
      `calls[4]: call 0's flags: expected 0 to ${what.includes("without check kinds") ? 15 : 2047}`,
    ]),
    [
      "a resource key repeated in its plugin",
      (d) => d.plugins.pharo.resources.push({ ...d.plugins.pharo.resources[0], items: [], calls: [] }),
      "plugins.pharo.resources[1].key: expected a key of its own, repeated in this plugin: resources[0] has it too",
    ],
    [
      "a resource key another plugin has",
      (d) => (d.plugins.other = { ...d.plugins.pharo, resources: [{ ...d.plugins.pharo.resources[0], calls: [] }] }),
      'plugins.other.resources[0].key: expected a key of its own, which "pharo" has too',
    ],
  ];
  for (const [what, change, said] of cases) {
    await t.test(what, () => {
      const data = expected("forges");
      change(data);
      const { problems } = readData(data);
      assert.ok(problems, "no problem found");
      assert.ok(problems[0].startsWith(said) || problems[0].includes(said), problems.join("\n"));
    });
  }
  await t.test("the first few, and how many more", () => {
    const data = expected("forges");
    data.sessions.forEach((s) => (s.id = "no id"));
    data.prompts.forEach((p) => (p.s = -2));
    const { problems } = readData(data, 3);
    assert.equal(problems?.length, 4);
    assert.equal(problems[3], `and ${data.sessions.length + data.prompts.length - 3} more`);
  });
  await t.test("not an object", () => {
    assert.deepEqual(readData([2]).problems, ["the data: Invalid input: expected object, received array"]);
  });
});

test("text that is only shown reads as empty when it is not a string, and is said", () => {
  const data = expected("forges");
  Object.assign(data.sessions[0], { title: 5 });
  Object.assign(data.details, { 1: { text: "x" } });
  delete (data.prs[0] as Partial<PageData["prs"][0]>).x;
  const r = readData(data);
  assert.equal(r.problems, undefined);
  assert.deepEqual(r.warnings, [
    "sessions[0].title: Invalid input: expected string, received number",
    "details[1]: Invalid input: expected string, received object",
    "prs[0].x: Invalid input: expected string, received undefined",
  ]);
  assert.deepEqual([r.data.sessions[0].title, r.data.details[1], r.data.prs[0].x], ["", "", ""]);
  // What keeps the page whole is no text: still a problem, the text aside.
  data.prs[0].u = "javascript:alert(1)";
  assert.deepEqual(readData(data), { problems: ["prs[0].u: expected an http(s) URL"] });
});

test("what is read holds only the fields the contract names, none under __proto__", () => {
  const blob = JSON.stringify(expected("forges"))
    .replace('"plugins":{', '"plugins":{"__proto__":{"label":"x","kinds":"none"},')
    .replace('"sessions":[{', '"sessions":[{"extra":1,');
  const given: unknown = JSON.parse(blob);
  const { data } = readData(given);
  assert.ok(data);
  assert.deepEqual(Object.keys(data.plugins), ["pharo"]);
  assert.equal("extra" in data.sessions[0], false);
  assert.deepEqual(data, readData(expected("forges")).data);
});

test("the page holds none of Zod: it takes the contract's types and the rules it shares, not its schema", () => {
  const template = fs.readFileSync(path.join(import.meta.dirname, "..", "dist", "template.html"), "utf8");
  assert.doesNotMatch(template, /_zod|\$Zod|ZodError/);
});

test("docs/data.schema.json is the contract's JSON Schema: npm run schema writes it", () => {
  assert.equal(fs.readFileSync(SCHEMA, "utf8"), schemaText());
});
