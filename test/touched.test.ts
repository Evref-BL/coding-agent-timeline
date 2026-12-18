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
  C = "bbbb0003-0000-4000-8000-000000000003",
  D = "bbbb0004-0000-4000-8000-000000000004",
  E = "bbbb0005-0000-4000-8000-000000000005";
const T = (h: number, m = 0, s = 0) =>
  `2026-12-01T${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}.000Z`;

const D2 = (h: number, m = 0, s = 0) => T(h, m, s).replace("2026-12-01", "2026-12-02");
/** The first day's sessions; the lab's are the next day's. */
const FIRST = Date.parse("2026-12-02T00:00:00Z") / 1000;

let tmp: string, shop: string, other: string, lab: string, desk: string;
const saved = { HOME: process.env.HOME, CLAUDE_CONFIG_DIR: process.env.CLAUDE_CONFIG_DIR };
const folderOf = (cwd: string) => cwd.replace(/[^a-zA-Z0-9]/g, "-");

function put(home: string, cwd: string, id: string, lines: readonly unknown[], sub = ""): void {
  const folder = path.join(home, ".claude", "projects", folderOf(cwd));
  const file = sub ? path.join(folder, id, "subagents", `${sub}.jsonl`) : path.join(folder, `${id}.jsonl`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, lines.map((l) => JSON.stringify(l) + "\n").join(""));
  const last = new Date(D2(18));
  fs.utimesSync(file, last, last);
}

/** An answer, its paths written with /, as the asserts write them. */
const slashed = (a: ReturnType<typeof files>): FilesAnswer => {
  assert.ok(!isMissing(a), JSON.stringify(a));
  const s = (p: string) => p.split(path.sep).join("/");
  const got = a as FilesAnswer;
  return {
    ...got,
    files: got.files?.map((f) => ({ ...f, path: s(f.path) })),
    sessions: got.sessions?.map((x) => ({ ...x, path: s(x.path), before: x.before?.map(s) })),
  };
};
const got = (o: FilesOptions = {}) => slashed(files({ all: true, until: FIRST, ...o }));

before(() => {
  tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "coding-agent-timeline-touched-")));
  const home = path.join(tmp, "home");
  process.env.HOME = home;
  process.env.CLAUDE_CONFIG_DIR = path.join(home, ".claude");
  shop = path.join(home, "shop");
  other = path.join(home, "other");
  lab = path.join(home, "lab");
  desk = path.join(home, "desk");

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

  // D: a subagent reads before the agent edits, in the same turn; a write
  // that failed.
  const d = session(D, lab)
    .prompt(D2(9), "Change z", { promptId: "d1" })
    .call(D2(9, 0, 5), "toolu_d1", "Agent", { description: "Look", prompt: "Look at x" })
    .result(D2(9, 2), "toolu_d1", "Done.", false, {
      promptId: "d1",
      toolUseResult: { status: "completed", agentId: "look" },
    })
    .call(D2(9, 3), "toolu_d2", "Write", { file_path: path.join(lab, "lib/y.ts"), content: "y" })
    .result(D2(9, 3, 1), "toolu_d2", "Permission denied", true, { promptId: "d1" })
    .call(D2(9, 4), "toolu_d3", "Edit", { file_path: path.join(lab, "lib/z.ts"), old_string: "a", new_string: "b" })
    .result(D2(9, 4, 1), "toolu_d3", "ok", false, { promptId: "d1" });
  put(home, lab, D, d.lines);
  const look = session(D, lab, { tag: "s" })
    .prompt(D2(9, 0, 10), "Look at x", { isSidechain: true, promptId: "d1" })
    .call(D2(9, 0, 20), "toolu_s1", "Read", { file_path: path.join(lab, "lib/x.ts") }, { sidechain: true })
    .result(D2(9, 0, 21), "toolu_s1", "x", false, { isSidechain: true, promptId: "d1" })
    .lines.map((l) => (typeof l === "object" ? { ...l, promptId: "d1" } : l));
  put(home, lab, D, look, "agent-look");

  // E: reads the plan twice, edits it, reads it, and reads it once more; a
  // subagent edits it, and E reads it again.
  const plan = path.join(desk, "plan.md");
  const e = session(E, desk)
    .prompt(D2(11), "Plan")
    .call(D2(11, 0, 5), "toolu_e1", "Read", { file_path: plan })
    .result(D2(11, 0, 6), "toolu_e1", "a")
    .call(D2(11, 1), "toolu_e2", "Bash", { command: "cat plan.md" })
    .result(D2(11, 1, 1), "toolu_e2", "a")
    .call(D2(11, 2), "toolu_e3", "Edit", { file_path: plan, old_string: "a", new_string: "b" })
    .result(D2(11, 2, 1), "toolu_e3", "ok")
    .call(D2(11, 3), "toolu_e4", "Read", { file_path: plan })
    .result(D2(11, 3, 1), "toolu_e4", "b")
    .call(D2(11, 4), "toolu_e5", "Read", { file_path: plan })
    .result(D2(11, 4, 1), "toolu_e5", "b")
    .call(D2(11, 6), "toolu_e6", "Read", { file_path: plan })
    .result(D2(11, 6, 1), "toolu_e6", "c");
  put(home, desk, E, e.lines);
  const tidy = session(E, desk, { tag: "t" })
    .prompt(D2(11, 5), "Tidy the plan", { isSidechain: true })
    .call(D2(11, 5, 10), "toolu_t1", "Edit", { file_path: plan, old_string: "b", new_string: "c" }, { sidechain: true })
    .result(D2(11, 5, 11), "toolu_t1", "ok", false, { isSidechain: true }).lines;
  put(home, desk, E, tidy, "agent-tidy");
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
  assert.deepEqual(a.total, { sessions: 3, files: 5, calls: 8, reads: 5, rereads: 0 });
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
  assert.deepEqual(a.total, { sessions: 3, files: 2, calls: 5, reads: 4, rereads: 0 });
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

test("a call of a file tool that failed touched nothing", () => {
  const a = slashed(files({ project: "lab" }));
  assert.deepEqual(
    a.files!.map((f) => [f.path, f.reads, f.edits]),
    [
      ["lib/z.ts", 0, 1],
      ["lib/x.ts", 1, 0],
    ],
  );
});

test("what a subagent read in the turn, before the edit, is read before it", () => {
  const a = slashed(files({ project: "lab", files: ["lib/z.ts"] }));
  assert.deepEqual(
    a.sessions!.map((s) => [s.session, s.before]),
    [[`claude:${D}`, ["lib/x.ts"]]],
  );
});

test("a read of a file its agent read before, with no edit of it between, is read again", () => {
  const a = slashed(files({ project: "desk" }));
  // A subagent's edit makes the next read a new one.
  assert.deepEqual(
    a.files!.map((f) => [f.path, f.reads, f.edits, f.rereads]),
    [["plan.md", 5, 2, 2]],
  );
  assert.deepEqual([a.total.reads, a.total.rereads], [5, 2]);
  const one = slashed(files({ project: "desk", files: ["plan.md"] }));
  assert.deepEqual(
    one.sessions!.map((x) => [x.reads, x.rereads]),
    [[5, 2]],
  );
  // A read before the time asked of makes the first one in it read again.
  const late = slashed(files({ project: "desk", since: Date.parse(D2(11, 4)) / 1000 }));
  assert.deepEqual([late.total.reads, late.total.rereads], [2, 1]);
  // None read again: no count.
  assert.equal(got().files![0].rereads, undefined);
});
