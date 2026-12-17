import assert from "node:assert/strict";
import test from "node:test";
import { clipEnds } from "../lib/calls.ts";
import {
  brief,
  Pattern,
  compareStrings,
  cut,
  dumps,
  length,
  or,
  roundEven,
  roundTo,
  show,
  splitLines,
  strip,
  truthy,
} from "../lib/text.ts";

test("strip takes off Unicode whitespace, and no byte-order mark", () => {
  assert.equal(strip("　\x1c a b \n"), "a b");
  assert.equal(strip("﻿a"), "﻿a");
});

test("splitLines splits on every line break and drops a last empty line", () => {
  assert.deepEqual(splitLines("a\r\nb\rc\x0bd e\n"), ["a", "b", "c", "d", "e"]);
  assert.deepEqual(splitLines("\n"), [""]);
  assert.deepEqual(splitLines(""), []);
});

test("cut and length count an emoji as one character", () => {
  assert.equal(cut("😀😀😀", 2), "😀😀");
  assert.equal(length("a😀"), 2);
});

test("strings sort by code point", () => {
  assert.ok(compareStrings("￿", "😀") < 0);
  assert.ok(compareStrings("a", "b") < 0);
});

test("numbers round half to even, on their exact value", () => {
  assert.equal(roundEven(2.5), 2);
  assert.equal(roundEven(3.5), 4);
  assert.equal(roundEven(-2.5), -2);
  assert.equal(roundTo(0.125, 2), 0.12);
  assert.equal(roundTo(0.375, 2), 0.38);
  assert.equal(roundTo(2.675, 2), 2.67); // just below the half
  assert.equal(roundTo(1.23456, 3), 1.235);
});

test("a value is true as JSON data has it", () => {
  for (const v of [null, undefined, "", 0, false, [], {}]) assert.equal(truthy(v), false);
  for (const v of ["a", 1, true, [0], { a: 0 }]) assert.equal(truthy(v), true);
  assert.deepEqual(or<unknown>([], "", { a: 1 }), { a: 1 });
  assert.equal(or(null, ""), "");
});

test("show writes a value as a label shows it", () => {
  assert.equal(show([1, "a", null, true, 1.5, 1e-5]), "[1, 'a', None, True, 1.5, 1e-05]");
  assert.equal(show({ "it's": "x" }), `{"it's": 'x'}`);
});

test("dumps puts a space after separators and escapes past ASCII", () => {
  assert.equal(dumps({ a: [1, "é\n"] }), '{"a": [1, "\\u00e9\\n"]}');
  assert.equal(dumps({ a: "é😀" }, { ascii: false }), '{"a": "é😀"}');
  assert.equal(dumps("😀"), '"\\ud83d\\ude00"');
});

test("patterns read words, digits and spaces of any script", () => {
  assert.equal(new Pattern(String.raw`/[\w.]+`).search("in /Téléchargements/x")![0], "/Téléchargements");
  assert.ok(new Pattern(String.raw`\bno\b`).search("é no"));
  assert.equal(new Pattern(String.raw`\bno\b`).search("éno"), null);
  assert.ok(new Pattern(String.raw`\d+`).fullmatch("٣٤"));
});

test("`$` meets the end or a last newline, `.` all but a newline", () => {
  assert.ok(new Pattern("a$").search("a\n"));
  assert.equal(new Pattern("a$").search("a\n\n"), null);
  assert.equal(new Pattern("a.b").search("a\nb"), null);
  assert.ok(new Pattern("a.b", "s").search("a\nb"));
  assert.ok(new Pattern("a.b").search("a\rb"));
  assert.deepEqual(
    [...new Pattern("^x", "m").all("x\nx\rx")].map((m) => m.index),
    [0, 2],
  );
});

test("match is anchored at the start, sub replaces every match", () => {
  assert.equal(new Pattern("b").match("ab"), null);
  assert.ok(new Pattern("a").match("ab"));
  assert.equal(new Pattern("(o)").sub("[\\1]", "foo"), "f[o][o]");
  assert.equal(new Pattern(String.raw`\-\"`).search('a-"')![0], '-"');
});

test("clipEnds keeps a text's head and end, and says how much it cut", () => {
  assert.equal(clipEnds("short", 8), "short");
  assert.equal(clipEnds("abcdefghij", 8), "abcdef\n[… 2 characters cut …]\nij");
  assert.equal(clipEnds("🍵".repeat(12), 8), "🍵".repeat(6) + "\n[… 4 characters cut …]\n" + "🍵".repeat(2));
});

test("a text in brief is on one line, and says where it was cut", () => {
  assert.equal(brief("git status"), "git status");
  assert.equal(brief("  npm test  \n"), "npm test");
  assert.equal(brief("cd shop &&\r\n\n\tnpm test"), "cd shop && npm test");
  assert.equal(brief("a\x85b\x1cc\u2028d\ufeffe"), "a b c d e", "every space and line break");
  assert.equal(brief("x".repeat(90)), "x".repeat(90));
  assert.equal(brief("x".repeat(91)), "x".repeat(90) + "…");
  assert.equal(brief("cd shop &&\nnpm test", 11), "cd shop &&…");
  assert.equal(brief(""), "");
});
