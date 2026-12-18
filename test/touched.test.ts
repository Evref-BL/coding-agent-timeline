// What files answers: the files the sessions' calls read, searched and
// edited, most touched first; and, of one file, the sessions that touched it
// with what each read in the turn before it first changed it. And calls
// --file, the calls that touched a file.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { isMissing } from "../lib/access.ts";
import { ArgumentError } from "../lib/errors.ts";
import { files } from "../lib/touched.ts";
import type { FilesAnswer, FilesOptions } from "../lib/touched.ts";
import { calls } from "../lib/work.ts";
import type { CallsAnswer } from "../lib/work.ts";
import { session } from "./fixture/make.ts";

const A = "bbbb0001-0000-4000-8000-000000000001",
  B = "bbbb0002-0000-4000-8000-000000000002",
  C = "bbbb0003-0000-4000-8000-000000000003";
const T = (h: number, m = 0, s = 0) =>
  `2026-12-01T${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}.000Z`;

let tmp: string, shop: string, other: string;
const saved = { HOME: process.env.HOME, CLAUDE_CONFIG_DIR: process.env.CLAUDE_CONFIG_DIR };
const folderOf = (cwd: string) => cwd.replace(/[^a-zA-Z0-9]/g, "-");

function put(home: string, cwd: string, id: string, lines: readonly unknown[]): void {
  const file = path.join(home, ".claude", "projects", folderOf(cwd), `${id}.jsonl`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, lines.map((l) => JSON.stringify(l) + "\n").join(""));
  const last = new Date(T(18));
  fs.utimesSync(file, last, last);
}

const got = (o: FilesOptions = {}) => {
  const a = files({ all: true, ...o });
  assert.ok(!isMissing(a), JSON.stringify(a));
  return a as FilesAnswer;
};

before(() => {
  tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "coding-agent-timeline-touched-")));
  const home = path.join(tmp, "home");
  process.env.HOME = home;
  process.env.CLAUDE_CONFIG_DIR = path.join(home, ".claude");
  shop = path.join(home, "shop");
  other = path.join(home, "other");

  // A: a first turn that reads around before it edits the price, then a
  // second that reads it again and writes notes.
  const a = session(A, shop)
    .prompt(T(9), "Fix the total")
    .call(T(9, 0, 5), "toolu_a1", "Read", { file_path: path.join(shop, "lib/price.ts") })
    .result(T(9, 0, 6), "toolu_a1", "export const total = 1;")
    .call(T(9, 1), "toolu_a2", "Bash", { command: "rg -n total lib" })
    .result(T(9, 1, 1), "toolu_a2", "lib/price.ts:1")
    .call(T(9, 2), "toolu_a3", "Read", { file_path: path.join(shop, "lib/tax.ts") })
    .result(T(9, 2, 1), "toolu_a3", "export const tax = 1;")
    .call(T(9, 3), "toolu_a4", "Edit", { file_path: path.join(shop, "lib/price.ts"), old_string: "1", new_string: "2" })
    .result(T(9, 3, 1), "toolu_a4", "ok")
    .prompt(T(10), "Write it down")
    .call(T(10, 0, 5), "toolu_a5", "Bash", { command: "sed -n '1,20p' lib/price.ts" })
    .result(T(10, 0, 6), "toolu_a5", "export const total = 2;")
    .call(T(10, 1), "toolu_a6", "Write", { file_path: path.join(shop, "notes.md"), content: "Total fixed." })
    .result(T(10, 1, 1), "toolu_a6", "ok");
  put(home, shop, A, a.lines);

  // B: the same project later, reading the price alone.
  const b = session(B, shop)
    .prompt(T(12), "What is the total?")
    .call(T(12, 0, 5), "toolu_b1", "Bash", { command: "cd lib && cat price.ts" })
    .result(T(12, 0, 6), "toolu_b1", "export const total = 2;");
  put(home, shop, B, b.lines);

  // C: another project with a file of the same name.
  const c = session(C, other)
    .prompt(T(14), "Look")
    .call(T(14, 0, 5), "toolu_c1", "Read", { file_path: path.join(other, "lib/price.ts") })
    .result(T(14, 0, 6), "toolu_c1", "x");
  put(home, other, C, c.lines);
});

after(() => {
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  fs.rmSync(tmp, { recursive: true, force: true });
});

test("lists the files the calls touched, most touched first, from their sessions' folder", () => {
  const a = got();
  assert.deepEqual(
    a.files!.map((f) => [f.project, f.path, f.sessions, f.reads, f.searches, f.edits]),
    [
      ["shop", "lib/price.ts", 2, 3, 0, 1],
      ["other", "lib/price.ts", 1, 1, 0, 0],
      ["shop", "notes.md", 1, 0, 0, 1],
      ["shop", "lib/tax.ts", 1, 1, 0, 0],
      ["shop", "lib", 1, 0, 1, 0],
    ],
  );
  assert.deepEqual(a.total, { sessions: 3, files: 5, calls: 8 });
  assert.equal(a.files![0].last, got().files![0].last);
});

test("keeps the touches asked for, and as many rows as asked", () => {
  // As many touches each: the last touched first.
  assert.deepEqual(
    got({ touches: ["edit"] }).files!.map((f) => f.path),
    ["notes.md", "lib/price.ts"],
  );
  assert.deepEqual(
    got({ touches: ["read,search"], limit: 2 }).files!.map((f) => f.path),
    ["lib/price.ts", "lib/price.ts"],
  );
  assert.equal(got({ limit: 2 }).more, 3);
  assert.throws(() => files({ all: true, touches: ["write"] }), ArgumentError);
});

test("of a file, the sessions that touched it, with what each read in the turn before it first edited it", () => {
  const a = got({ files: ["lib/price.ts"] });
  assert.deepEqual(
    a.sessions!.map((s) => [s.session, s.project, s.path, s.reads, s.searches, s.edits, s.title]),
    [
      [`claude:${C}`, "other", "lib/price.ts", 1, 0, 0, "Look"],
      [`claude:${B}`, "shop", "lib/price.ts", 1, 0, 0, "What is the total?"],
      [`claude:${A}`, "shop", "lib/price.ts", 2, 0, 1, "Fix the total"],
    ],
  );
  const first = a.sessions![2];
  assert.equal(first.edited, got({ files: ["lib/price.ts"] }).sessions![2].edited);
  assert.ok(first.edited! > first.first);
  // The file itself aside; the search of the folder and the other file read.
  assert.deepEqual(first.before, ["lib", "lib/tax.ts"]);
  assert.equal(a.sessions![0].before, undefined);
  assert.deepEqual(a.total, { sessions: 3, files: 2, calls: 5 });
});

test("a whole path asks of that file alone", () => {
  const a = got({ files: [path.join(shop, "lib/price.ts")] });
  assert.deepEqual(
    a.sessions!.map((s) => s.session),
    [`claude:${B}`, `claude:${A}`],
  );
  assert.deepEqual(got({ files: [path.join(shop, "lib/missing.ts")] }).sessions, []);
});

test("calls --file keeps the calls that touched the file", () => {
  const a = calls({ all: true, files: ["lib/price.ts"] });
  assert.ok(!isMissing(a));
  assert.deepEqual(
    (a as CallsAnswer).calls!.map((c) => c.ref.split("/").at(-1)),
    ["toolu_c1", "toolu_b1", "toolu_a5", "toolu_a4", "toolu_a1"],
  );
  const notes = calls({ all: true, files: ["notes.md"], tools: ["Write"] }) as CallsAnswer;
  assert.deepEqual(
    notes.calls!.map((c) => c.ref.split("/").at(-1)),
    ["toolu_a6"],
  );
});
