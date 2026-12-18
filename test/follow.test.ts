// A read that goes on: as a session's files grow, a line at a time in the
// order their records were written, what it reads on gives at each step what
// a read of the whole files gives; and where the files did not only grow, it
// says so, and a read of the whole files starts again.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import type { FollowedRead, Following } from "../lib/follow.ts";
import { claude } from "../lib/hosts/claude.ts";
import type { ReadResult, SessionSource, SourceRecord } from "../lib/sources.ts";
import { makeFixture } from "./fixture/make.ts";

let tmp: string, projects: string;
const saved: Record<string, string | undefined> = {};
// Each file of the fixture's transcripts as it was made.
const made = new Map<string, Buffer>();

before(() => {
  tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "timeline-follow-")));
  const env = makeFixture(tmp);
  for (const k of ["CLAUDE_CONFIG_DIR", "HOME", "CLAUDE_CODE_SESSION_ID"]) {
    saved[k] = process.env[k];
    process.env[k] = k === "CLAUDE_CODE_SESSION_ID" ? "" : env[k];
  }
  projects = path.join(env.CLAUDE_CONFIG_DIR, "projects");
  for (const f of fs.readdirSync(projects, { recursive: true, encoding: "utf8" }))
    if (f.endsWith(".jsonl")) made.set(path.join(projects, f), fs.readFileSync(path.join(projects, f)));
});
after(() => {
  for (const [k, v] of Object.entries(saved))
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  fs.rmSync(tmp, { recursive: true, force: true });
});

/** The fixture's files as they were made. */
function restore(): void {
  for (const [f, bytes] of made) {
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, bytes);
  }
}

/** The session at `locator` as it is found now. */
const found = (locator: string): SessionSource => claude.discover().find((s) => s.locator === locator)!;

/** What a read gives, in a form two reads compare in. */
function given(records: SourceRecord[], got: ReadResult) {
  return {
    records,
    sessions: [...got.sessions].map(([id, s]) => [id, { ...s, source: s.source?.locator ?? null, cwds: [...s.cwds] }]),
    coverage: got.coverage,
  };
}

/** A read of the whole files of `src`, with those read for its sake, as
 * the store gives them: the sessions before it whose records it copied. */
function whole(src: SessionSource, sharing: SessionSource[]) {
  const records: SourceRecord[] = [];
  return given(
    records,
    claude.read([src], (r) => records.push(r), undefined, { sharing }),
  );
}

/** Reads that follow a session: each file's records, handed on in the files'
 * order, then what the end of each gives. */
class Follower {
  byFile = new Map<string, SourceRecord[]>();
  following: Following | undefined;
  restarts = 0;
  stops = 0;
  step(src: SessionSource, sharing: SessionSource[]) {
    const add = (r: SourceRecord) => {
      if (!this.byFile.has(r.locator)) this.byFile.set(r.locator, []);
      this.byFile.get(r.locator)!.push(r);
    };
    const restart = (locator: string) => {
      this.restarts++;
      this.byFile.set(locator, []);
    };
    let got: FollowedRead | null = this.following?.more([src], add, restart, sharing) ?? null;
    if (!got) {
      if (this.following) this.stops++;
      this.byFile = new Map();
      got = claude.read([src], add, undefined, { sharing, follow: true }) as FollowedRead;
    }
    assert.ok(got.following && got.tail, "a read that follows goes on");
    this.following = got.following;
    const { tail } = got;
    const files = [src.locator, ...src.subagents.map((s) => s.locator)];
    const records = files.flatMap((f) => [...(this.byFile.get(f) ?? []), ...tail.filter((r) => r.locator === f)]);
    return given(records, got);
  }
}

/** A file's lines, each with its line break: \n, \r\n or \r alone. */
function linesOf(bytes: Buffer): Buffer[] {
  const out: Buffer[] = [];
  for (let at = 0; at < bytes.length;) {
    let end = at;
    while (end < bytes.length && bytes[end] !== 10 && bytes[end] !== 13) end++;
    if (bytes[end] === 13 && bytes[end + 1] === 10) end++;
    out.push(bytes.subarray(at, Math.min(end + 1, bytes.length)));
    at = end + 1;
  }
  return out;
}

/** When a line was written, as its record says; null where it says none. */
function timeOf(line: Buffer): string | null {
  try {
    const t = (JSON.parse(line.toString("utf8")) as { timestamp?: unknown }).timestamp;
    return typeof t === "string" ? t : null;
  } catch {
    return null;
  }
}

/** The lines of a session's files in the order they were written: each
 * file's in its order, the files' merged by their records' times. */
function writes(files: string[]): { file: string; line: Buffer }[] {
  const queues = files.map((file) => {
    let t = "";
    return linesOf(made.get(file)!).map((line) => ({ file, line, t: (t = timeOf(line) ?? t) }));
  });
  const out: { file: string; line: Buffer }[] = [];
  while (queues.some((q) => q.length)) {
    const next = queues.filter((q) => q.length).reduce((a, b) => (b[0].t < a[0].t ? b : a));
    out.push(next.shift()!);
  }
  return out;
}

// A fork's read starts again while it copies its parent's records, as Claude
// Code writes them all at once, at the fork's start: its parent is then read
// for its sake, in the lines those copies tell.
for (const [name, restarts, parent] of [
  ["aaaa1111", false, null],
  ["bbbb2222", true, "aaaa1111"],
  ["cccc3333", false, null],
  // Its lines end in \r alone.
  ["dddd4444", false, null],
  ["ffff6666", true, "aaaa1111"],
] as const)
  test(`a read that goes on gives what a whole read gives, as session ${name}'s files grow`, () => {
    restore();
    const main = [...made.keys()].find((f) => path.basename(f).startsWith(name))!;
    const files = [main, ...found(main).subagents.map((s) => s.locator)];
    const of = parent && [...made.keys()].find((f) => path.basename(f).startsWith(parent))!;
    const sharing = () => (of ? [found(of)] : []);
    // The session starts empty, its subagents not yet there.
    fs.writeFileSync(main, "");
    for (const f of files.slice(1)) fs.rmSync(f);
    const follower = new Follower();
    assert.deepEqual(follower.step(found(main), sharing()), whole(found(main), sharing()));
    for (const { file, line } of writes(files)) {
      fs.appendFileSync(file, line);
      const src = found(main);
      assert.deepEqual(follower.step(src, sharing()), whole(src, sharing()), `after a line of ${path.basename(file)}`);
    }
    assert.equal(follower.stops > 0, restarts);
    // Nothing more: the same again.
    assert.deepEqual(follower.step(found(main), sharing()), whole(found(main), sharing()));
  });

/** None: the sessions of the tests below copied no other's records. */
const none = (): SessionSource[] => [];

test("a line being written is read once it is whole", () => {
  restore();
  const main = [...made.keys()].find((f) => path.basename(f).startsWith("cccc3333"))!;
  const lines = linesOf(made.get(main)!);
  const half = Math.floor(lines.length / 2);
  fs.writeFileSync(main, Buffer.concat(lines.slice(0, half)));
  const follower = new Follower();
  assert.deepEqual(follower.step(found(main), none()), whole(found(main), none()));
  const line = lines[half];
  fs.appendFileSync(main, line.subarray(0, line.length >> 1));
  const midway = follower.step(found(main), none());
  fs.appendFileSync(main, line.subarray(line.length >> 1));
  assert.deepEqual(follower.step(found(main), none()), whole(found(main), none()));
  assert.equal(midway.coverage[0].malformed.count, 0, "half a line is no line yet");
  assert.equal(follower.stops, 0);
});

test("a subagent's file is read again from its start once its session says what started it", () => {
  restore();
  const main = [...made.keys()].find((f) => path.basename(f).startsWith("aaaa1111") && !f.includes("subagents"))!;
  const sub = found(main).subagents[0].locator;
  const lines = linesOf(made.get(main)!);
  // The session up to the call that starts the subagent, then the subagent
  // whole but its compaction, and only then the result that names it.
  const result = lines.findIndex((l) => l.includes('"agentId":"a1b2c3"'));
  fs.writeFileSync(main, Buffer.concat(lines.slice(0, result)));
  const own = linesOf(made.get(sub)!).filter((l) => !l.includes("compact_boundary"));
  fs.writeFileSync(sub, Buffer.concat(own));
  const follower = new Follower();
  const before = follower.step(found(main), none());
  assert.deepEqual(before, whole(found(main), none()));
  fs.appendFileSync(main, lines[result]);
  const after = follower.step(found(main), none());
  assert.deepEqual(after, whole(found(main), none()));
  assert.equal(follower.restarts, 1);
  assert.equal(follower.stops, 0);
  const turns = (got: typeof before) => got.records.flatMap((r) => (r.locator === sub && "turn" in r ? [r.turn] : []));
  assert.notDeepEqual(
    turns(before),
    turns(after),
    "the subagent's records moved to the turn of the call that started it",
  );
});

test("a file written again, not only grown, is read whole again", () => {
  restore();
  const main = [...made.keys()].find((f) => path.basename(f).startsWith("cccc3333"))!;
  const lines = linesOf(made.get(main)!);
  const follower = new Follower();
  follower.step(found(main), none());
  // The same size, other bytes.
  fs.writeFileSync(main, Buffer.concat([...lines.slice(1), lines[0]]));
  assert.deepEqual(follower.step(found(main), none()), whole(found(main), none()));
  assert.equal(follower.stops, 1);
});

test("a \\r\\n written in two goes ends one line", () => {
  restore();
  // Its lines end in \r\n.
  const main = [...made.keys()].find((f) => path.basename(f).startsWith("bbbb2222"))!;
  const lines = linesOf(made.get(main)!);
  fs.writeFileSync(main, "");
  const follower = new Follower();
  for (const line of lines) {
    assert.equal(line.at(-1), 10);
    fs.appendFileSync(main, line.subarray(0, -1));
    assert.deepEqual(follower.step(found(main), none()), whole(found(main), none()));
    fs.appendFileSync(main, line.subarray(-1));
    assert.deepEqual(follower.step(found(main), none()), whole(found(main), none()));
  }
});

test(
  "a file that cannot be read stops the read, and the whole read says why",
  { skip: process.platform === "win32" || process.getuid?.() === 0 },
  () => {
    restore();
    const main = [...made.keys()].find((f) => path.basename(f).startsWith("cccc3333"))!;
    const got = claude.read([found(main)], () => {}, undefined, { follow: true });
    assert.ok(got.following);
    fs.appendFileSync(main, linesOf(made.get(main)!)[0]);
    fs.chmodSync(main, 0);
    try {
      assert.equal(
        got.following.more(
          [found(main)],
          () => {},
          () => {},
        ),
        null,
      );
      const again = claude.read([found(main)], () => {}, undefined, { follow: true });
      assert.equal(again.coverage[0].error, "EACCES");
      assert.equal(again.following, undefined);
    } finally {
      fs.chmodSync(main, 0o644);
    }
  },
);
