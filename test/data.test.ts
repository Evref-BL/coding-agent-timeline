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
    assert.equal(readData(data).problems, undefined, name);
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
      (d) => (d.init = { pick: { k: "pr", i: 7 } }),
      `init.pick.i: expected an index into prs (0 to ${expected("forges").prs.length - 1}), got 7`,
    ],
    ["no data", (d) => Object.assign(d, { sessions: undefined }), "sessions: Invalid input: expected array"],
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

test("docs/data.schema.json is the contract's JSON Schema: npm run schema writes it", () => {
  assert.equal(fs.readFileSync(SCHEMA, "utf8"), schemaText());
});
