// The hosts' readers, on the fixture's transcripts and on transcripts made
// for one case each: what discovery finds, and the records read, with their
// own ids, their kinds, their turns, their copies and what was not read.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { after, before, test } from "node:test";
import { claude } from "../lib/hosts/claude.ts";
import { requestOf as matchOf, type CountedRequest } from "../lib/telemetry.ts";
import type {
  CallRecord,
  LineSelection,
  MessageRecord,
  ReadResult,
  ResultRecord,
  SessionSource,
  SourceRecord,
  TurnRecord,
  UsageRecord,
} from "../lib/sources.ts";
import { length } from "../lib/text.ts";
import { coverageLine, projectLabel, readTranscripts, shownPrompt } from "../lib/transcripts.ts";
import { makeFixture, session, text, write } from "./fixture/make.ts";

const A = "aaaa1111-0000-4000-8000-000000000001",
  B = "bbbb2222-0000-4000-8000-000000000002",
  C = "cccc3333-0000-4000-8000-000000000003",
  D = "dddd4444-0000-4000-8000-000000000004",
  E = "eeee5555-0000-4000-8000-000000000005",
  F = "ffff6666-0000-4000-8000-000000000006",
  G = "abcd7777-0000-4000-8000-000000000007";

let tmp: string, projects: string, sources: SessionSource[], records: SourceRecord[], read: ReadResult;
before(() => {
  tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "coding-agent-timeline-reader-")));
  fs.mkdirSync(path.join(tmp, "machine"));
  projects = path.join(makeFixture(path.join(tmp, "machine")).CLAUDE_CONFIG_DIR, "projects");
  sources = claude.discover(projects);
  records = [];
  read = claude.read(sources, (r) => records.push(r));
});
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

const of = <T extends SourceRecord["type"]>(type: T) =>
  records.filter((r): r is Extract<SourceRecord, { type: T }> => r.type === type);
const messages = (sid: string, agent = "") =>
  of("message").filter((m) => m.session === sid && m.agent === agent && !m.copied);
const source = (sid: string) => sources.find((s) => s.id === sid)!;

let cases = 0;
/** Reads the transcripts written under a new projects folder, by their path
 * there: what discovery finds, and what the read hands on and answers. */
function readCase(files: Record<string, unknown[]>, select?: LineSelection) {
  const dir = path.join(tmp, `case-${++cases}`);
  for (const [file, lines] of Object.entries(files)) write(path.join(dir, file), lines as string[]);
  const found = claude.discover(dir);
  const got: SourceRecord[] = [];
  const r = claude.read(found, (x) => got.push(x), select);
  const typed = <T extends SourceRecord["type"]>(type: T) =>
    got.filter((x): x is Extract<SourceRecord, { type: T }> => x.type === type);
  return { dir, found, got, r, typed };
}
/** A time of a case's day, `s` seconds after 10:00. */
const T = (s: number) => new Date(Date.UTC(2026, 10, 6, 10, 0, s)).toISOString();
const at = (s: number) => Date.UTC(2026, 10, 6, 10, 0, s) / 1000;

test("discovery finds each session's transcript and its subagents', by their whole ids", () => {
  assert.deepEqual(sources.map((s) => s.id).sort(), [A, B, C, D, E, F, G].sort());
  for (const s of sources) {
    assert.equal(s.host, "claude");
    assert.equal(s.locator, path.join(projects, s.folder, `${s.id}.jsonl`));
    assert.equal(s.format.name, "claude-code-jsonl");
  }
  assert.deepEqual(
    sources.map((s) => s.updated),
    sources.map((s) => s.updated).sort((a, b) => b - a),
  );
  assert.deepEqual(source(A).subagents, [
    {
      id: "agent-a1b2c3",
      locator: path.join(projects, source(A).folder, A, "subagents", "agent-a1b2c3.jsonl"),
      run: null,
    },
  ]);
  assert.deepEqual(
    sources.filter((s) => s.subagents.length).map((s) => s.id),
    [A],
  );
});

test("records keep the transcripts' own ids, which pair calls with their results", () => {
  const calls = of("call"),
    results = of("result");
  assert.deepEqual(
    calls.filter((c) => c.session === A && !c.agent && !c.copied).map((c) => c.id),
    [
      "toolu_a01",
      "toolu_a02",
      "toolu_a03",
      "toolu_a04",
      "toolu_a05",
      "toolu_a06",
      "toolu_a07",
      "toolu_a08",
      "toolu_a09",
    ],
  );
  for (const r of results)
    assert.ok(
      calls.some((c) => c.id === r.call && c.session === r.session),
      String(r.call),
    );
  // A call is its message's, whose id is the record's uuid.
  const read = calls.find((c) => c.id === "toolu_a01")!;
  const said = of("message").find((m) => m.id === read.message)!;
  assert.deepEqual([said.role, said.kind, said.text, said.line], ["agent", "text", "", read.line]);
  assert.match(read.message!, /^aaaa1111-u\d{3}$/);
  // A response written in two records counts its usage twice, so far.
  const usage = of("usage").filter((u) => u.response === "msg_aaaa1111-u002" && !u.copied);
  assert.deepEqual(
    usage.map((u) => [u.scope, u.output]),
    [
      ["response-so-far", 150],
      ["response-so-far", 300],
    ],
  );
  assert.deepEqual(results.find((r) => r.call === "toolu_a05")!.outcome, "error");
});

test("the user's own words are told from what the host injects", () => {
  const user = messages(A).filter((m) => m.role === "user");
  assert.deepEqual(
    user.map((m) => [m.kind, m.queued]),
    [
      ["human", false],
      ["command", false],
      ["shell", false],
      ["output", false],
      ["interruption", false],
      ["context", false],
      ["human", false],
      ["summary", false],
      ["human", true],
      ["notification", false],
      ["human", false],
    ],
  );
  const words = (kind: string) => user.filter((m) => m.kind === kind).map((m) => m.text);
  assert.equal(words("human")[0], "Add the price list 💶");
  assert.deepEqual(words("command"), ["/review the prices"]);
  assert.deepEqual(words("shell"), ["ls"]);
  assert.deepEqual(words("notification"), ['Background command "npm run build" completed']);
  assert.deepEqual(words("human").slice(2), ["and the coffee", "line one\nline two\n\nWhat is this?"]);
  assert.deepEqual(
    messages(D).map((m) => m.kind),
    ["human", "text", "peer"],
  );
  assert.deepEqual(
    messages(A)
      .filter((m) => m.role === "agent" && m.text)
      .map((m) => m.kind),
    ["text", "text", "text"],
  );
});

test("a prompt's text is whole, and the page cuts it", () => {
  const long = messages(A).find((m) => m.text.startsWith("Write the catalogue"))!;
  assert.equal(long.text, "Write the catalogue: " + "🍵 tea, ".repeat(700));
  assert.equal(length(shownPrompt("human", long.text)), 4000);
  assert.equal(shownPrompt("shell", "ls"), "! ls");
});

test("a subagent's records are its own, tied to the call that started it", () => {
  const sub = records.filter((r) => r.agent === "agent-a1b2c3");
  assert.ok(sub.length);
  for (const r of sub) assert.equal(r.session, A);
  assert.ok(sub.every((r) => r.locator === source(A).subagents[0].locator));
  const [told] = messages(A, "agent-a1b2c3");
  assert.deepEqual([told.role, told.kind, told.text], ["user", "task", "Find the totals"]);
  assert.deepEqual(
    sub.filter((r): r is CallRecord => r.type === "call").map((c) => c.id),
    ["toolu_s01"],
  );
  const started = of("result").find((r) => r.call === "toolu_a07")!;
  assert.equal(started.subagent, "agent-a1b2c3");
  assert.deepEqual(
    of("result")
      .filter((r) => r.subagent)
      .map((r) => r.call),
    ["toolu_a07"],
  );
  // Its compaction and its error are its own, not the session's agent's.
  assert.deepEqual(
    sub.filter((r) => r.type === "compaction" || r.type === "api-error").map((r) => r.type),
    ["api-error", "compaction"],
  );
});

test("a fork's copies of its parent's records stay the parent's", () => {
  const inB = records.filter((r) => r.locator === source(B).locator);
  const copies = inB.filter((r) => r.copied);
  assert.ok(copies.length);
  for (const r of copies) assert.equal(r.session, A);
  assert.deepEqual(read.sessions.get(B)!.fork?.session, A);
  // F rewrote its copies' session id, and kept their uuids, which A wrote.
  const inF = records.filter((r) => r.locator === source(F).locator && r.type === "message") as MessageRecord[];
  assert.deepEqual(
    inF.map((m) => [m.session === A, m.copied]),
    [
      [true, true],
      [true, true],
      [true, true],
      [false, false],
      [false, false],
      [false, false],
    ],
  );
  assert.deepEqual(read.sessions.get(F)!.fork?.session, A);
});

test("a fork made before its parent is still read after the parent's records", () => {
  const parent = session(A, "/work/shop")
    .prompt(T(1), "parent record")
    .say(T(2), [text("parent answer")]);
  const fork = session(B, "/work/shop")
    .raw(...parent.lines)
    .prompt(T(20), "fork record");
  const { found } = readCase({
    [`-work-shop/${B}.jsonl`]: fork.lines,
    [`-work-shop/${A}.jsonl`]: parent.lines,
  });
  const forkSource = found.find((s) => s.id === B)!;
  const parentSource = found.find((s) => s.id === A)!;
  if (forkSource.created !== null && parentSource.created !== null)
    assert.ok(forkSource.created < parentSource.created, "the fork file was created first");
  const got: SourceRecord[] = [];
  const r = claude.read([forkSource], (record) => got.push(record));
  const copied = got.filter((record) => record.locator === forkSource.locator && record.copied);
  assert.ok(copied.length);
  assert.ok(copied.every((record) => record.session === A));
  assert.deepEqual(r.sessions.get(B)!.fork?.session, A);
});

test("a fork whose copies rewrite session ids finds its parent by shared uuids", () => {
  const got: SourceRecord[] = [];
  const r = claude.read([source(F)], (record) => got.push(record));
  assert.ok(r.sessions.has(A));
  const copied = got.filter((record) => record.locator === source(F).locator && record.copied);
  assert.ok(copied.length);
  assert.ok(copied.every((record) => record.session === A));
  assert.deepEqual(r.sessions.get(F)!.fork?.session, A);
});

test("where the host records no turns, a prompt to the session's agent opens one, but not a queued one", () => {
  const turns = of("turn").filter((t) => t.session === A && !t.copied);
  assert.ok(turns.every((t: TurnRecord) => t.inferred && t.prompt === null && t.agent === ""));
  const openers = messages(A).filter((m) => turns.some((t) => t.id === m.id));
  assert.deepEqual(
    openers.map((m) => m.kind),
    ["human", "command", "shell", "human", "notification", "human"],
  );
  for (const m of openers) assert.equal(m.turn, m.id);
  const turnOf = (cid: string) => of("call").find((c) => c.id === cid)!.turn;
  assert.equal(turnOf("toolu_a07"), openers[1].id);
  assert.equal(turnOf("toolu_a08"), openers[3].id);
  // The prompt sent while the agent worked reached it within the turn, and
  // so did the call made at its very time; what is no one's words opens none.
  const queued = messages(A).find((m) => m.queued)!;
  assert.equal(queued.turn, openers[3].id);
  assert.equal(turnOf("toolu_a09"), openers[3].id);
  assert.ok(!turns.some((t) => messages(A).find((m) => m.id === t.id)?.kind === "summary"));
  // A subagent's records are in the turn of the call that started it.
  const sub = records.filter((r) => r.agent === "agent-a1b2c3");
  assert.ok(!sub.some((r) => r.type === "turn"));
  for (const r of sub) if ("turn" in r) assert.equal(r.turn, openers[1].id);
  // A fork's records are in the turns of the records it copied until its
  // own prompt opens one.
  const inB = records.filter((r) => r.locator === source(B).locator && r.type === "message") as MessageRecord[];
  assert.ok(inB.filter((m) => m.copied).every((m) => m.turn === inB[0].id));
  const own = inB.find((m) => !m.copied)!;
  assert.equal(own.turn, own.id);
});

test("what reading says of each session", () => {
  const s = (sid: string) => read.sessions.get(sid)!;
  assert.deepEqual(
    [s(A).title, s(C).name, s(C).client, s(C).version, s(A).client],
    ["Price list", "Parser loader", "claude-desktop", "2.1.0", "cli"],
  );
  assert.deepEqual(
    [s(D).project, s(E).project, s(C).project, s(A).project],
    ["scratch-2026-11-04-k2", "work", "lab", "shop"],
  );
  // The page's names for a chat in a scratch workspace and a probe.
  assert.deepEqual([s(D), s(E), s(C)].map(projectLabel), ["Chat scratch 2026-11-04", "Probe · work", "lab"]);
  assert.equal(s(A).source, source(A));
  assert.equal(s(A).cwd, path.join(tmp, "machine", "home", "work", "shop"));
  assert.ok(s(G).start! < s(G).end!);
});

test("a line that is no JSON is said, and the read goes on", () => {
  const cov = read.coverage.find((c) => c.locator === source(A).locator)!;
  const lines = fs.readFileSync(source(A).locator, "utf8").split("\n");
  assert.deepEqual(cov.malformed, { count: 1, lines: [lines.indexOf("this line is not JSON") + 1] });
  assert.equal(cov.lines, lines.length - 1);
  assert.deepEqual(cov.unread, { "api-request": 1, "file-history": 1 });
  assert.deepEqual(cov.unknown, {});
  assert.equal(cov.error, null);
  assert.ok(messages(A).some((m) => m.kind === "command" && m.line > cov.malformed.lines[0]));
  assert.deepEqual(
    read.coverage.filter((c) => c.session === A).map((c) => c.agent),
    ["", "agent-a1b2c3"],
  );
});

test("records it does not read, or cannot place, are counted, and a transcript gone is said", () => {
  const dir = path.join(tmp, "odd"),
    sid = "0dd00000-0000-4000-8000-00000000000b",
    gone = "0dd00000-0000-4000-8000-00000000000c";
  const s = session(sid, "/work/odd")
    .prompt("2026-11-05T10:00:00.000Z", "Hello")
    .say("2026-11-05T10:00:01.000Z", [text("No response requested.")], { model: "<synthetic>" })
    .raw(
      { type: "a-record-to-come", sessionId: sid },
      // Two that hold the state of the interface, which it knows and leaves.
      { type: "bridge-session", sessionId: sid, bridgeSessionId: "b", lastSequenceNum: 3 },
      { type: "denial-counts", sessionId: sid, consecutive: 0, total: 2 },
      {
        type: "system",
        subtype: "stop_hook_summary",
        uuid: "0dd-s1",
        sessionId: sid,
        timestamp: "2026-11-05T10:00:02Z",
      },
      { type: "user", uuid: "0dd-u9", sessionId: sid, timestamp: "noon", message: { role: "user", content: "?" } },
      "[1, 2]",
    );
  write(path.join(dir, "-work-odd", `${sid}.jsonl`), s.lines);
  write(
    path.join(dir, "-work-odd", `${gone}.jsonl`),
    session(gone, "/work/odd").prompt("2026-11-05T11:00:00Z", "Hi").lines,
  );
  const found = claude.discover(dir);
  fs.rmSync(path.join(dir, "-work-odd", `${gone}.jsonl`));
  const got: SourceRecord[] = [];
  const r = claude.read(found, (x) => got.push(x));
  const cov = r.coverage.find((c) => c.session === sid)!;
  assert.deepEqual(cov.unread, { "bridge-session": 1, "denial-counts": 1, "system:stop_hook_summary": 1 });
  assert.deepEqual(cov.unknown, { "a-record-to-come": 1 });
  assert.equal(cov.untimed, 1);
  assert.deepEqual(cov.malformed, { count: 1, lines: [8] });
  assert.equal(r.coverage.find((c) => c.session === gone)!.error, "ENOENT");
  // Only what the reader did not expect is said: not the records it leaves.
  assert.equal(
    coverageLine(r.coverage),
    "not read: 1 malformed line, 1 record of 1 unknown type, 1 record with no time, 1 transcript (ENOENT)",
  );
  assert.equal(coverageLine(read.coverage.filter((c) => c.session === B)), null);
  assert.deepEqual(
    got.filter((x): x is MessageRecord => x.type === "message").map((m) => [m.role, m.kind, m.text]),
    [
      ["user", "human", "Hello"],
      ["agent", "host", "No response requested."],
    ],
  );
  const usage = got.find((x): x is UsageRecord => x.type === "usage")!;
  assert.deepEqual([usage.model, usage.input, usage.cacheRead], ["<synthetic>", 0, 0]);
  assert.ok(!got.some((x): x is ResultRecord => x.type === "result"));
});

test("a session read alone gives the records it gives read with the others of its folder", () => {
  // Each fork's transcript starts with copies of A's records, which F gave
  // its own session id, written before the transcript was created: read
  // alone, A and the sessions before it changed since are read too, their
  // records not handed on. (The fixture dates its transcripts' changes
  // before their records, which some file systems take for their creation:
  // here they changed since, as a transcript does once its records are
  // written.)
  const dir = path.dirname(source(F).locator),
    files = fs.readdirSync(dir).filter((f) => f.endsWith(".jsonl")),
    times = files.map((f) => fs.statSync(path.join(dir, f)).mtime);
  try {
    for (const f of files) fs.utimesSync(path.join(dir, f), new Date(), new Date());
    for (const sid of [F, B]) {
      const got: SourceRecord[] = [];
      const r = claude.read([{ ...source(sid), created: Date.now() / 1000 }], (x) => got.push(x));
      assert.deepEqual(
        got,
        records.filter((x) => x.locator === source(sid).locator),
      );
      const alone = r.sessions.get(sid)!,
        whole = read.sessions.get(sid)!;
      assert.deepEqual(
        [alone.fork, alone.start, alone.end, alone.version, alone.title, alone.copiedTitle],
        [whole.fork, whole.start, whole.end, whole.version, whole.title, whole.copiedTitle],
      );
      assert.deepEqual(
        r.coverage.map((c) => c.locator),
        [source(sid).locator],
      );
    }
  } finally {
    files.forEach((f, i) => fs.utimesSync(path.join(dir, f), times[i], times[i]));
  }
  // A transcript whose first record was written as it was created copied
  // nothing: it is read alone.
  const X = "9e000000-0000-4000-8000-000000000001",
    Y = "9e100000-0000-4000-8000-000000000002",
    now = Date.now();
  const c = readCase({
    [`-work-x/${X}.jsonl`]: session(X, "/work/x").prompt(new Date(now).toISOString(), "First").lines,
    [`-work-x/${Y}.jsonl`]: session(Y, "/work/x").prompt(new Date(now + 1).toISOString(), "Second").lines,
  });
  const y = c.found.find((s) => s.id === Y)!;
  y.created = now / 1000;
  assert.deepEqual([...claude.read([y], () => {}).sessions.keys()], [Y]);

  // K forked P, which went on after: of P, read for K, only the lines K
  // holds too are read, so that what the read answers of P is what those
  // say; Q, last changed before the earliest record K holds, holds none.
  const P = "9e200000-0000-4000-8000-000000000001",
    Q = "9e300000-0000-4000-8000-000000000002",
    K = "9e400000-0000-4000-8000-000000000003";
  const p = session(P, "/work/p")
    .prompt(T(10), "Plan")
    .say(T(11), [text("Planned")]);
  const copies = p.lines.map((l) => ({ ...(l as Record<string, unknown>), sessionId: K }));
  p.prompt(T(13), "Later");
  const k = session(K, "/work/p")
    .raw(...copies)
    .prompt(T(20), "Go on");
  const d = readCase({
    [`-work-p/${Q}.jsonl`]: session(Q, "/work/p").prompt(T(1), "Old").lines,
    [`-work-p/${P}.jsonl`]: p.lines,
    [`-work-p/${K}.jsonl`]: k.lines,
  });
  const file = (sid: string) => path.join(d.dir, "-work-p", `${sid}.jsonl`);
  for (const [sid, s] of [
    [Q, 2],
    [P, 14],
    [K, 21],
  ] as const)
    fs.utimesSync(file(sid), at(s), at(s));
  // K was created after the others, whose creation the read takes from the
  // file system: only macOS moves it back with their times.
  const created = Date.now() / 1000 + 1;
  const kept: SourceRecord[] = [];
  const alone = claude.read([{ ...d.found.find((s) => s.id === K)!, updated: at(21), created }], (x) => kept.push(x));
  assert.deepEqual([...alone.sessions.keys()].sort(), [P, K]);
  assert.equal(alone.sessions.get(P)!.end, at(11));
  assert.deepEqual(
    kept.filter((x) => x.type === "message").map((m) => [m.session, m.copied]),
    [
      [P, true],
      [P, true],
      [K, false],
    ],
  );
  // Not exact, K is read alone, and takes what it copied for its own.
  const quick: SourceRecord[] = [];
  const fast = claude.read(
    [{ ...d.found.find((s) => s.id === K)!, updated: at(21), created }],
    (x) => quick.push(x),
    undefined,
    { exact: false },
  );
  assert.deepEqual([...fast.sessions.keys()], [K]);
  assert.deepEqual(
    quick.filter((x) => x.type === "message").map((m) => [m.session, m.copied]),
    [
      [K, false],
      [K, false],
      [K, false],
    ],
  );
});

test("a record read again is a copy, in its session's transcript or a subagent's", () => {
  // A transcript that writes its history again, from another folder and
  // under another promptId.
  const R = "9b000000-0000-4000-8000-000000000001";
  const r = session(R, "/work/r")
    .prompt(T(0), "Hello", { promptId: "p1" })
    .say(T(1), [text("Hi")]);
  const [prompt, answer] = r.lines as Record<string, unknown>[];
  r.raw({ ...prompt, promptId: "p2", cwd: "/work/r2" }, { ...answer, cwd: "/work/r2" });
  const told = session(R, "/work/r", { tag: "s" }).prompt(T(2), "Count", { isSidechain: true, promptId: "p1" }).lines;
  const c = readCase({
    [`-work-r/${R}.jsonl`]: r.lines,
    [`-work-r/${R}/subagents/agent-s1.jsonl`]: told,
    [`-work-r/${R}/subagents/agent-s2.jsonl`]: told,
  });
  assert.deepEqual(
    c.typed("message").map((m) => [m.agent, m.kind, m.copied, m.session === R]),
    [
      ["", "human", false, true],
      ["", "text", false, true],
      ["", "human", true, true],
      ["", "text", true, true],
      ["agent-s1", "task", false, true],
      ["agent-s2", "task", true, true],
    ],
  );
  assert.deepEqual(
    c.typed("turn").map((t) => [t.id, t.inferred]),
    [["p1", false]],
  );
});

test("where the host records turns, they are its: a queued prompt, a command and a late result open none", () => {
  const P = "9a000000-0000-4000-8000-000000000001";
  const p = session(P, "/work/p")
    .prompt(T(0), "Look around", { promptId: "p1" })
    .call(T(1), "toolu_p1", "Bash", { command: "sleep 9" })
    .raw({
      type: "attachment",
      uuid: "9a000000-q1",
      sessionId: P,
      timestamp: T(2),
      attachment: { type: "queued_command", commandMode: "prompt", prompt: "and this too" },
    })
    .result(T(3), "toolu_p1", "done", false, { promptId: "p1" })
    .say(T(4), [text("Done.")])
    // A command Claude Code runs itself takes the turn it is typed in.
    .prompt(T(5), "<command-name>/model</command-name>", { promptId: "p1" })
    .prompt(T(6), "<local-command-stdout>opus</local-command-stdout>", { promptId: "p1" })
    .prompt(T(7), "Go on", { promptId: "p2" })
    .call(T(8), "toolu_p2", "Bash", { command: "ls" })
    // A call of the turn before, run in the background, answers now.
    .result(T(9), "toolu_old", "late", false, { promptId: "p1" })
    .say(T(10), [text("Listed.")])
    .result(T(11), "toolu_p2", "a b", false, { promptId: "p2" })
    // A command and the prompt after it under one promptId: one turn.
    .prompt(T(12), "<command-name>/review</command-name>", { promptId: "p3" })
    .prompt(T(13), "Review the list", { promptId: "p3" });
  const c = readCase({ [`-work-p/${P}.jsonl`]: p.lines });
  const turns = c.typed("turn");
  assert.deepEqual(
    turns.map((t) => [t.id, t.prompt, t.inferred, t.line]),
    [
      ["p1", "p1", false, 1],
      ["p2", "p2", false, 8],
      ["p3", "p3", false, 13],
    ],
  );
  assert.deepEqual(
    c.typed("message").map((m) => [m.kind, m.queued, m.turn]),
    [
      ["human", false, "p1"],
      ["text", false, "p1"],
      ["human", true, "p1"],
      ["text", false, "p1"],
      ["command", false, "p1"],
      ["output", false, "p1"],
      ["human", false, "p2"],
      ["text", false, "p2"],
      ["text", false, "p2"],
      ["command", false, "p3"],
      ["human", false, "p3"],
    ],
  );
  assert.deepEqual(
    c.typed("result").map((r) => [r.call, r.turn, r.tool]),
    [
      ["toolu_p1", "p1", "Bash"],
      ["toolu_old", "p1", null],
      ["toolu_p2", "p2", "Bash"],
    ],
  );
});

test("a subagent is tied to what started it: a forked one's task, a coordinator's messages, a workflow's agents", () => {
  const S = "9c000000-0000-4000-8000-000000000001";
  const main = session(S, "/work/s")
    .prompt(T(0), "Split the work", { promptId: "p1" })
    .call(T(1), "toolu_f", "Agent", { description: "Fork", prompt: "Count the lines" })
    .result(T(5), "toolu_f", [text("42")], false, {
      promptId: "p1",
      toolUseResult: { status: "completed", agentId: "f01" },
    })
    .call(T(6), "toolu_c", "Agent", { description: "Helper", prompt: "Help" })
    .result(T(10), "toolu_c", [text("ok")], false, { promptId: "p1", toolUseResult: { agentId: "c01" } })
    .prompt(T(11), "Run the checks", { promptId: "p2" })
    .call(T(12), "toolu_w", "Workflow", { name: "checks" })
    .result(T(13), "toolu_w", "started", false, {
      promptId: "p2",
      toolUseResult: { runId: "wf1", transcriptDir: "elsewhere", status: "running" },
    });
  // A forked subagent's transcript starts with a reference to the session's
  // records, its context, and holds no task.
  const fork = session(S, "/work/s", { tag: "f" })
    .raw({
      type: "fork-context-ref",
      agentId: "f01",
      contextLength: 1,
      parentSessionId: S,
      parentLastUuid: (main.lines[0] as Record<string, unknown>).uuid,
    })
    .say(T(2), [{ type: "tool_use", id: "toolu_f1", name: "Bash", input: { command: "wc -l" } }], { sidechain: true })
    .result(T(3), "toolu_f1", "42", false, { isSidechain: true, promptId: "p1" })
    .say(T(4), [text("42 lines.")], { sidechain: true });
  const helper = session(S, "/work/s", { tag: "c" })
    .prompt(T(7), "Help", { isSidechain: true, promptId: "p1" })
    .say(T(8), [text("On it.")], { sidechain: true })
    .prompt(T(8), "Also check the tests", {
      isSidechain: true,
      isMeta: true,
      origin: { kind: "coordinator" },
      promptId: "p1",
    })
    .raw({
      type: "attachment",
      uuid: "9c000000-cq1",
      sessionId: S,
      isSidechain: true,
      timestamp: T(9),
      attachment: { type: "queued_command", prompt: "And the docs", origin: { kind: "coordinator" }, isMeta: true },
    });
  const runner = session(S, "/work/s", { tag: "w" })
    .prompt(T(13), "Check", { isSidechain: true })
    .say(T(14), [text("Checked.")], { sidechain: true });
  const sub = `-work-s/${S}/subagents`;
  const files = {
    [`-work-s/${S}.jsonl`]: main.lines,
    [`${sub}/agent-f01.jsonl`]: fork.lines,
    [`${sub}/agent-c01.jsonl`]: helper.lines,
    [`${sub}/workflows/wf1/journal.jsonl`]: [{ type: "launched" }, { type: "started", agentId: "w01", key: "k" }],
    [`${sub}/workflows/wf1/agent-w01.jsonl`]: runner.lines,
  };
  const c = readCase(files);
  // A workflow's journal is no agent's transcript.
  assert.deepEqual(
    c.found[0].subagents.map((x) => [x.id, x.run]),
    [
      ["agent-c01", null],
      ["agent-f01", null],
      ["agent-w01", "wf1"],
    ],
  );
  const said = (agent: string) =>
    c
      .typed("message")
      .filter((m) => m.agent === agent)
      .map((m) => [m.kind, m.text, m.queued, m.turn]);
  assert.deepEqual(said("agent-f01"), [
    ["task", "Count the lines", false, "p1"],
    ["text", "", false, "p1"],
    ["text", "42 lines.", false, "p1"],
  ]);
  assert.equal(c.typed("message").find((m) => m.agent === "agent-f01")!.t, at(1));
  assert.deepEqual(said("agent-c01"), [
    ["task", "Help", false, "p1"],
    ["text", "On it.", false, "p1"],
    ["task", "Also check the tests", false, "p1"],
    ["task", "And the docs", true, "p1"],
  ]);
  // Its agents are the run's, which its result names, and in its turn.
  assert.deepEqual(said("agent-w01"), [
    ["task", "Check", false, "p2"],
    ["text", "Checked.", false, "p2"],
  ]);
  assert.deepEqual(
    c
      .typed("result")
      .filter((r) => !r.agent)
      .map((r) => [r.call, r.subagent, r.run]),
    [
      ["toolu_f", "agent-f01", null],
      ["toolu_c", "agent-c01", null],
      ["toolu_w", null, "wf1"],
    ],
  );
  assert.ok(c.typed("turn").every((t) => t.agent === ""));
  for (const cov of c.r.coverage) assert.deepEqual([cov.unread, cov.malformed.count], [{}, 0], cov.agent);
  // A read of what places the others still ties each subagent to its call,
  // and gives a forked one the task its call gave.
  const tasks = (list: SourceRecord[]) =>
    list
      .filter((m): m is MessageRecord => m.type === "message" && m.kind === "task")
      .map((m) => [m.agent, m.text, m.turn]);
  assert.deepEqual(tasks(readCase(files, () => false).got), tasks(c.got));
});

test("a subagent's result is in its call's turn, though its session moved on since", () => {
  const S = "9c100000-0000-4000-8000-000000000001";
  const main = session(S, "/work/m")
    .prompt(T(0), "Review the module in the background", { promptId: "p1" })
    .call(T(1), "toolu_bg", "Agent", { prompt: "Review", run_in_background: true })
    .result(T(2), "toolu_bg", "started", false, { promptId: "p1", toolUseResult: { agentId: "b01", isAsync: true } })
    .prompt(T(10), "Meanwhile, fix the typo", { promptId: "p2" });
  // The subagent's results name the turn its session is in when written.
  const bg = session(S, "/work/m", { tag: "b" })
    .prompt(T(3), "Review", { isSidechain: true, promptId: "p1" })
    .say(T(11), [{ type: "tool_use", id: "toolu_b1", name: "Bash", input: { command: "npm test" } }], {
      sidechain: true,
    })
    .result(T(12), "toolu_b1", "ok", false, { isSidechain: true, promptId: "p2" });
  const files = { [`-work-m/${S}.jsonl`]: main.lines, [`-work-m/${S}/subagents/agent-b01.jsonl`]: bg.lines };
  const c = readCase(files);
  // A read that leaves the call's line unparsed places the result alike.
  const resultsOnly = readCase(files, () => (_line, holds) => holds === "result");
  assert.deepEqual(
    resultsOnly.typed("result").map((r) => [r.agent, r.turn]),
    c.typed("result").map((r) => [r.agent, r.turn]),
  );
  assert.deepEqual(
    c.got
      .filter((r): r is CallRecord | ResultRecord => r.agent !== "" && (r.type === "call" || r.type === "result"))
      .map((r) => [r.type, r.turn]),
    [
      ["call", "p1"],
      ["result", "p1"],
    ],
  );
});

test("a result to a copied call is in the turn it names, though the call's line is left unparsed", () => {
  const S = "9c110000-0000-4000-8000-000000000001",
    B = "9c120000-0000-4000-8000-000000000002";
  // S starts with copies of B's prompt and call, which keep B's id, as a
  // fork does, then writes its own prompt and its own result to that call.
  const b = session(B, "/work/e")
    .prompt(T(0), "Theirs", { promptId: "pB" })
    .call(T(1), "toolu_b", "Bash", { command: "ls" });
  const s = session(S, "/work/e")
    .raw(...b.lines)
    .prompt(T(2), "Mine", { promptId: "pS" })
    .result(T(3), "toolu_b", "a b", false, { promptId: "pS" });
  const files = { [`-work-e/${S}.jsonl`]: s.lines };
  const results = (got: SourceRecord[]) =>
    got.filter((x): x is ResultRecord => x.type === "result").map((r) => [r.session, r.copied, r.turn]);
  const full = readCase(files);
  assert.deepEqual(results(full.got), [[S, false, "pS"]]);
  assert.deepEqual(results(readCase(files, () => (_line, holds) => holds !== "response").got), results(full.got));
});

test("a transcript holding copies after records of its own is read alone with the session it copied", () => {
  const P = "9c200000-0000-4000-8000-000000000001",
    Q = "9c300000-0000-4000-8000-000000000002",
    R = "9c400000-0000-4000-8000-000000000003";
  const p = session(P, "/work/c")
    .prompt(T(0), "First")
    .say(T(1), [text("One.")]);
  // Copies of P's records, given the copier's id, as some forks give them,
  // and written where it worked.
  const as = (sid: string) =>
    p.lines.map((l) => ({ ...(l as Record<string, unknown>), sessionId: sid, cwd: `/work/c/${sid.slice(0, 4)}` }));
  // Q writes them after its own prompt; R after a record of its own that
  // opens no turn.
  const q = session(Q, "/work/c").prompt(T(10), "Mine");
  const r = session(R, "/work/c").raw({
    type: "system",
    subtype: "api_error",
    uuid: "9c400000-e1",
    sessionId: R,
    timestamp: T(20),
    error: { status: 529 },
  });
  const c = readCase({
    [`-work-c/${P}.jsonl`]: p.lines,
    [`-work-c/${Q}.jsonl`]: [...q.lines, ...as(Q), ...session(Q, "/work/c", { tag: "q" }).prompt(T(12), "Again").lines],
    [`-work-c/${R}.jsonl`]: [...r.lines, ...as(R), ...session(R, "/work/c", { tag: "r" }).prompt(T(21), "Go").lines],
  });
  const times: Record<string, [number, number]> = { [P]: [at(0), at(1)], [Q]: [at(10), at(12)], [R]: [at(20), at(21)] };
  const found = c.found.map((s) => ({ ...s, created: times[s.id][0], updated: times[s.id][1] }));
  // P changed since the records Q and R copied, as a transcript does once
  // they are written (the fixture dates its files before their records).
  const pFile = found.find((s) => s.id === P)!.locator;
  fs.utimesSync(pFile, new Date(), new Date());
  const whole: SourceRecord[] = [];
  const all = claude.read(found, (x) => whole.push(x));
  // A copy read again tells nothing of its session: P's folder is its own.
  assert.deepEqual([...all.sessions.get(P)!.cwds], ["/work/c"]);
  // Read alone, Q and R find P by its creation on the file system, which
  // only macOS moves back with its times: they were created after it.
  const created = Date.now() / 1000 + 1;
  for (const sid of [Q, R]) {
    const src = found.find((s) => s.id === sid)!;
    const got: SourceRecord[] = [];
    const alone = claude.read([{ ...src, created }], (x) => got.push(x));
    const want = whole.filter((x) => x.locator === src.locator);
    assert.ok(want.some((x) => x.copied && x.session === P));
    assert.deepEqual(got, want);
    const [a, w] = [alone.sessions.get(sid)!, all.sessions.get(sid)!];
    assert.deepEqual([a.start, a.fork, a.cwds], [w.start, w.fork, w.cwds]);
  }
});

test("shared fork heads find their parent when another fork is listed first", () => {
  const P = "9c400000-0000-4000-8000-000000000011",
    Q = "9c300000-0000-4000-8000-000000000012",
    R = "9c200000-0000-4000-8000-000000000013";
  const parent = session(P, "/work/shared")
    .prompt(T(0), "Parent")
    .say(T(1), [text("Shared.")]);
  const copies = (sid: string) => parent.lines.map((l) => ({ ...(l as Record<string, unknown>), sessionId: sid }));
  const fork = session(Q, "/work/shared").prompt(T(10), "Fork");
  const { found } = readCase({
    [`-work-shared/${P}.jsonl`]: parent.lines,
    [`-work-shared/${R}.jsonl`]: [...copies(R), ...session(R, "/work/shared").prompt(T(20), "Other").lines],
    [`-work-shared/${Q}.jsonl`]: [...copies(Q), ...fork.lines],
  });
  const selected = found.find((s) => s.id === Q)!;
  const got: SourceRecord[] = [];
  const result = claude.read([selected], (r) => got.push(r));
  assert.ok(result.sessions.has(P));
  assert.ok(got.some((r) => r.type === "message" && r.session === P && r.copied));
});

test("the page reads every task a subagent was given, no prompt in the host's words, and a fork's title from its parent", () => {
  const S = "9c500000-0000-4000-8000-000000000001",
    K = "9c600000-0000-4000-8000-000000000002";
  const main = session(S, "/work/t")
    .prompt(T(0), "Continue from where you left off.", { turnOrigin: "host_synthetic" })
    .prompt(T(1), "Split the work", { promptId: "p1" })
    .call(T(2), "toolu_f", "Agent", { prompt: "Count the lines" })
    .result(T(5), "toolu_f", [text("42")], false, { promptId: "p1", toolUseResult: { agentId: "f01" } })
    .call(T(6), "toolu_c", "Agent", { prompt: "Help" })
    .result(T(9), "toolu_c", [text("ok")], false, { promptId: "p1", toolUseResult: { agentId: "c01" } })
    .raw({ type: "custom-title", customTitle: "Line count", sessionId: S });
  const fork = session(S, "/work/t", { tag: "f" })
    .raw({ type: "fork-context-ref", agentId: "f01", parentSessionId: S })
    .say(T(3), [text("42 lines.")], { sidechain: true });
  const helper = session(S, "/work/t", { tag: "c" })
    .prompt(T(7), "Help", { isSidechain: true, promptId: "p1" })
    .prompt(T(8), "Also check the tests", { isSidechain: true, isMeta: true, origin: { kind: "coordinator" } })
    .raw({
      type: "attachment",
      uuid: "9c500000-cq1",
      sessionId: S,
      isSidechain: true,
      timestamp: T(8),
      attachment: { type: "queued_command", prompt: "And the docs", origin: { kind: "coordinator" }, isMeta: true },
    });
  // K forks S after its title, and names itself nothing.
  const k = session(K, "/work/t")
    .raw(...main.lines)
    .prompt(T(20), "Go on");
  const c = readCase({
    [`-work-t/${S}.jsonl`]: main.lines,
    [`-work-t/${S}/subagents/agent-f01.jsonl`]: fork.lines,
    [`-work-t/${S}/subagents/agent-c01.jsonl`]: helper.lines,
    [`-work-t/${K}.jsonl`]: k.lines,
  });
  const t = readTranscripts(c.found, { detailOf: () => "", pluginFields: () => null });
  assert.deepEqual(
    [...t.prompts.values()].filter((x) => x.sid === S).map((x) => [x.kind, x.text]),
    [["human", "Split the work"]],
  );
  assert.deepEqual(
    [...t.subPrompts.values()].map((x) => [x.agent, x.text]),
    [
      ["agent-c01", "Help"],
      ["agent-c01", "Also check the tests"],
      ["agent-c01", "And the docs"],
      ["agent-f01", "Count the lines"],
    ],
  );
  const own = t.sessions.get(K)!;
  assert.deepEqual([own.title, own.copiedTitle], [null, "Line count"]);
});

test("the host's words keep the kind they say: a compaction's summary, and another session's note, which opens a turn", () => {
  const S = "9c700000-0000-4000-8000-000000000001";
  const host = { turnOrigin: "host_synthetic" };
  const main = session(S, "/work/n")
    .prompt(T(0), "Go")
    .prompt(T(1), "This session is being continued from a previous conversation.", { ...host, isCompactSummary: true })
    .prompt(
      T(2),
      "<system-reminder>\nA session you started finished a turn.\n</system-reminder>\n\n<side-sessions-event>None of the sessions you started is working now.</side-sessions-event>",
      host,
    )
    .prompt(T(3), "Continue from where you left off.", host);
  const c = readCase({ [`-work-n/${S}.jsonl`]: main.lines });
  const user = c.typed("message").filter((m) => m.role === "user");
  assert.deepEqual(
    user.map((m) => [m.kind, m.text]),
    [
      ["human", "Go"],
      ["summary", "This session is being continued from a previous conversation."],
      ["notification", "None of the sessions you started is working now."],
      ["context", "Continue from where you left off."],
    ],
  );
  const opened = c.typed("turn").map((t) => user.find((m) => m.id === t.id)?.kind);
  assert.deepEqual(opened, ["human", "notification"]);
});

test("the files a call touched are read where it ran in the window, though it started before", () => {
  const S = "9c800000-0000-4000-8000-000000000001";
  const c = readCase({
    [`-work-w/${S}.jsonl`]: session(S, "/work/w")
      .prompt(T(0), "Look")
      .call(T(1), "toolu_w1", "Read", { file_path: "/work/w/a.md" })
      .result(T(2), "toolu_w1", "a")
      .call(T(3), "toolu_w2", "Bash", { command: "sleep 9; cat b.md" })
      .result(T(12), "toolu_w2", "b")
      .call(T(13), "toolu_w3", "Edit", { file_path: "c.md" })
      .call(T(20), "toolu_w4", "Read", { file_path: "/work/w/d.md" })
      .result(T(21), "toolu_w4", "d").lines,
  });
  const files = (window?: [number, number]) =>
    [...readTranscripts(c.found, { detailOf: () => "", pluginFields: () => null }, { window }).calls.values()].map(
      (x) => x.files.map((f) => `${f.touch} ${f.path}`).join(),
    );
  // As the system writes a path: D:\work\w\a.md on Windows.
  const [a, b, c2, d] = ["a", "b", "c", "d"].map((f) => path.resolve("/work/w", f + ".md"));
  assert.deepEqual(files(), [`read ${a}`, `read ${b}`, `edit ${c2}`, `read ${d}`]);
  // The window starts at T(10) and ends at T(15): the first call ended
  // before it, the last started after it, the third has no answer.
  const at = (s: number) => Date.parse(T(s)) / 1000;
  assert.deepEqual(files([at(10), at(15)]), ["", `read ${b}`, `edit ${c2}`, ""]);
});

test("a subagent's prompt copied into another subagent's transcript counts once", () => {
  const S = "9c700000-0000-4000-8000-000000000001";
  const a = session(S, "/work/t", { tag: "a" })
    .prompt(T(1), "Read the menu", { isSidechain: true })
    .say(T(2), [text("Soup.")], { sidechain: true });
  const b = session(S, "/work/t", { tag: "b" })
    .raw(a.lines[0])
    .say(T(5), [text("Cheap.")], { sidechain: true });
  const c = readCase({
    [`-work-t/${S}.jsonl`]: session(S, "/work/t").prompt(T(0), "Ask two").lines,
    [`-work-t/${S}/subagents/agent-a01.jsonl`]: a.lines,
    [`-work-t/${S}/subagents/agent-b01.jsonl`]: b.lines,
  });
  const t = readTranscripts(c.found, { detailOf: () => "", pluginFields: () => null });
  assert.deepEqual(
    [...t.subPrompts.values()].map((x) => x.text),
    ["Read the menu"],
  );
  assert.deepEqual([...t.subTexts.values()].map(([, agent, , , x]) => [agent, x]).length, 2);
});

test("the host's words in the person's place, and the person's own whatever they start with", () => {
  const H = "9f000000-0000-4000-8000-000000000001";
  const c = readCase({
    [`-work-h/${H}.jsonl`]: session(H, "/work/h")
      .prompt(T(0), "Continue from where you left off.", { turnOrigin: "host_synthetic" })
      .prompt(T(1), "<b>bold</b> is what I mean", { origin: { kind: "human" } })
      .prompt(T(2), "<b>bold</b> as printed")
      .raw({ type: "user", uuid: 12345, sessionId: H, timestamp: T(3), message: { role: "user", content: "Hi" } })
      .lines,
  });
  assert.deepEqual(
    c.typed("message").map((m) => [m.kind, m.id]),
    [
      ["context", "9f000000-u001"],
      ["human", "9f000000-u002"],
      ["output", "9f000000-u003"],
      ["human", "12345"],
    ],
  );
  assert.deepEqual(
    c.typed("turn").map((t) => t.id),
    ["9f000000-u002", "12345"],
  );
});

test("sessions created at the same instant are read in the order of their paths", () => {
  const X = "9d000000-0000-4000-8000-000000000001",
    Y = "9d100000-0000-4000-8000-000000000002";
  const c = readCase({
    [`-work-d/${X}.jsonl`]: session(X, "/work/d").prompt(T(0), "One").lines,
    [`-work-d/${Y}.jsonl`]: session(Y, "/work/d").prompt(T(1), "Two").lines,
  });
  const order = (created: Record<string, number>) => {
    const got: SourceRecord[] = [];
    claude.read(
      c.found.map((s) => ({ ...s, created: created[s.id] })),
      (x) => got.push(x),
    );
    return [...new Set(got.map((x) => x.session))];
  };
  assert.deepEqual(order({ [X]: 5, [Y]: 5 }), [X, Y]);
  assert.deepEqual(order({ [X]: 5, [Y]: 4 }), [Y, X]);
});

test(
  "a transcript that cannot be read is said, with why",
  { skip: process.platform === "win32" || process.getuid?.() === 0 },
  () => {
    const K = "9f100000-0000-4000-8000-000000000001";
    const file = path.join(tmp, "locked", "-work-k", `${K}.jsonl`);
    write(file, session(K, "/work/k").prompt(T(0), "Hello").lines);
    fs.chmodSync(file, 0);
    try {
      const found = claude.discover(path.join(tmp, "locked"));
      const r = claude.read(found, () => {});
      assert.deepEqual(
        r.coverage.map((c) => [c.session, c.error]),
        [[K, "EACCES"]],
      );
      assert.equal(coverageLine(r.coverage), "not read: 1 transcript (EACCES)");
    } finally {
      fs.chmodSync(file, 0o644);
    }
  },
);

test("a read of what places the others alone opens the same turns, with the same prompts", () => {
  const got: SourceRecord[] = [];
  const r = claude.read(
    sources,
    (x) => got.push(x),
    () => false,
  );
  const turns = (list: SourceRecord[]) => list.filter((x) => x.type === "turn");
  const prompts = (list: SourceRecord[]) => {
    const opened = new Set(turns(list).map((t) => `${t.session}/${t.agent}/${t.id}`));
    return list.filter((x) => x.type === "message" && opened.has(`${x.session}/${x.agent}/${x.id}`));
  };
  assert.deepEqual(turns(got), turns(records));
  assert.deepEqual(prompts(got), prompts(records));
  assert.ok(got.some((m) => m.type === "message" && m.queued));
  for (const [sid, s] of read.sessions)
    assert.deepEqual(
      [r.sessions.get(sid)!.title, r.sessions.get(sid)!.name, r.sessions.get(sid)!.start],
      [s.title, s.name, s.start],
    );
  assert.ok(!got.some((x) => x.type === "call" || x.type === "result"));
  const cov = (c: ReadResult) => c.coverage.find((x) => x.locator === source(A).locator)!;
  assert.equal(cov(r).lines, cov(read).lines);
  assert.ok(cov(r).unwanted > 0);
  assert.equal(cov(read).unwanted, 0);
});

test("a selection is given each line it may leave, as written, and what it holds", () => {
  const seen = new Set<string>();
  const got: SourceRecord[] = [];
  claude.read(
    [source(A)],
    (x) => got.push(x),
    () => (line, holds) => {
      seen.add(holds);
      return holds === "result" && line.includes("toolu_a05");
    },
  );
  assert.deepEqual([...seen].sort(), ["response", "result"]);
  // The result names its call's tool, read from the call's line left.
  assert.deepEqual(
    got.filter((x): x is ResultRecord => x.type === "result" && !x.copied && !x.agent).map((x) => [x.call, x.tool]),
    [["toolu_a05", "Bash"]],
  );
  assert.ok(got.some((x) => x.type === "message" && x.kind === "human"));
});

test("a session moved to another folder is found under that one", () => {
  const M = "9c700000-0000-4000-8000-000000000001";
  const c = readCase({
    [`-work-q/${M}.jsonl`]: session(M, "/work/p")
      .prompt(T(0), "Start here")
      .raw({ type: "relocated", relocatedCwd: "/work/q", sessionId: M })
      .lines.concat(session(M, "/work/q", { tag: "m" }).prompt(T(5), "Go on there").lines),
  });
  const [src] = c.found,
    s = c.r.sessions.get(M)!;
  assert.deepEqual([s.cwd, s.project, [...s.cwds]], ["/work/p", "p", ["/work/p", "/work/q"]]);
  assert.deepEqual([claude.mayHaveStartedIn(src, "/work/q"), claude.mayBelongTo(src, "q")], [true, true]);
  assert.deepEqual([claude.mayHaveStartedIn(src, "/work/p"), claude.mayBelongTo(src, "p")], [false, false]);
});

test("discovery tells which sessions may have started in a folder or under it", () => {
  const a = source(A);
  assert.equal(a.folder, "-Users-x-work-shop");
  for (const [dir, may] of [
    ["/Users/x/work/shop", true],
    ["/Users/x/work", true],
    ["/Users/x/work.shop", true], // the same folder name: the session's cwd tells them apart
    ["/Users/x/work/sh", false],
    ["/Users/x/work/shop/sub", false],
  ] as const)
    assert.equal(claude.mayHaveStartedIn(a, dir), may, dir);
  // A folder named after a longer cwd is cut, and ends with a hash of it.
  const long = "/Users/x/" + "deep/".repeat(45) + "shop";
  const cut = { ...a, folder: long.replace(/[^a-zA-Z0-9]/g, "-").slice(0, 200) + "-k3h9x2" };
  for (const [dir, may] of [
    [long, true],
    [long + "/sub", true], // cut at the same place: its cwd tells them apart
    ["/Users/x/deep", true],
    ["/Users/x/" + "deep/".repeat(20) + "other", false],
    ["/Users/x/work/shop", false],
  ] as const)
    assert.equal(claude.mayHaveStartedIn(cut, dir), may, dir);
});

test("discovery tells which sessions may be of a project, and the host which session runs this", () => {
  const a = source(A);
  for (const [project, may] of [
    ["shop", true],
    ["Shop", true],
    ["work-shop", true], // the same folder name: the session's project tells them apart
    ["hop", false],
    ["work", false],
  ] as const)
    assert.equal(claude.mayBelongTo(a, project), may, project);
  assert.equal(claude.mayBelongTo({ ...a, folder: "-Users-x-" + "deep-".repeat(40) + "-k3h9x2" }, "work"), true);
  const was = process.env.CLAUDE_CODE_SESSION_ID;
  try {
    process.env.CLAUDE_CODE_SESSION_ID = A;
    assert.equal(claude.current(), A);
    delete process.env.CLAUDE_CODE_SESSION_ID;
    assert.equal(claude.current(), null);
  } finally {
    if (was === undefined) delete process.env.CLAUDE_CODE_SESSION_ID;
    else process.env.CLAUDE_CODE_SESSION_ID = was;
  }
});

test("a compaction hands on its request: telemetry's where it counts it, else estimated", () => {
  const S = "9c000000-0000-4000-8000-000000000001";
  const ONE_HOUR = { ephemeral_1h_input_tokens: 10_000, ephemeral_5m_input_tokens: 0 };
  /** A session that compacts `gap` seconds after its answer, its summary
   * 4,000 characters long. */
  const compacting = (gap: number, extra: Record<string, unknown> = {}) =>
    session(S, "/work/c")
      .prompt(T(0), "Go")
      .say(T(10), [text("Done")], {
        model: "claude-opus-5-5",
        usage: {
          input_tokens: 2,
          cache_read_input_tokens: 30_000,
          cache_creation_input_tokens: 10_000,
          cache_creation: ONE_HOUR,
          output_tokens: 600,
        },
      })
      // A message Claude Code wrote itself made no request.
      .say(T(11), [text("API Error")], { model: "<synthetic>" })
      .raw({
        type: "system",
        subtype: "compact_boundary",
        uuid: "9c000000-b",
        sessionId: S,
        timestamp: T(10 + gap),
        compactMetadata: { trigger: "auto", preTokens: 40_602, durationMs: 50_000, ...extra },
      })
      .prompt(T(10 + gap), "x".repeat(4000), { isCompactSummary: true, turnOrigin: "host_synthetic" })
      .say(T(20 + gap), [text("Going on.")], { model: "claude-opus-5-5" }).lines;
  const requestOf = (c: ReturnType<typeof readCase>) => {
    const b = c.typed("compaction")[0];
    const u = c.typed("usage").filter((r) => r.response === b.request);
    assert.equal(u.length, 1, JSON.stringify(c.typed("usage")));
    return [b, u[0]] as const;
  };

  // Within the hour's cache of the last request: read from it, but what
  // its answer wrote last; then the instruction, and the summary's tokens,
  // about.
  const [warmB, warm] = requestOf(readCase({ [`-work-c/${S}.jsonl`]: compacting(60) }));
  assert.equal(warmB.request, "estimated:9c000000-b");
  assert.deepEqual(
    [warm.estimated, warm.model, warm.cacheRead, warm.cacheWrite, warm.input, warm.output, warm.t],
    [true, "claude-opus-5-5", 40_002, 600, 1_900, 1_000, at(70)],
  );
  // Past it: all of the context written to the cache again; a summary
  // prepared before was made while it was warm.
  const [, cold] = requestOf(readCase({ [`-work-c/${S}.jsonl`]: compacting(3_700) }));
  assert.deepEqual([cold.cacheRead, cold.cacheWrite], [0, 40_602]);
  const [, prepared] = requestOf(readCase({ [`-work-c/${S}.jsonl`]: compacting(3_700, { precomputed: true }) }));
  assert.deepEqual([prepared.cacheRead, prepared.cacheWrite], [40_002, 600]);
  // A read that leaves the responses unparsed reads their usage from their
  // bytes: the same request.
  const [, skipped] = requestOf(readCase({ [`-work-c/${S}.jsonl`]: compacting(60) }, () => () => false));
  assert.deepEqual(
    [skipped.model, skipped.cacheRead, skipped.cacheWrite, skipped.input, skipped.output, skipped.t],
    [warm.model, warm.cacheRead, warm.cacheWrite, warm.input, warm.output, warm.t],
  );

  // Telemetry counts it: the compaction request of the session nearest the
  // record, exactly.
  const dir = path.join(tmp, "telemetry-1");
  fs.mkdirSync(dir);
  const event = (t: number, id: string, input: number, sid = S) => ({
    attributes: [
      ...Object.entries({
        "event.name": "api_request",
        "event.timestamp": new Date(t * 1000).toISOString(),
        "session.id": sid,
        query_source: "compact",
        request_id: id,
        model: "claude-opus-5-5",
      }).map(([key, v]) => ({ key, value: { stringValue: v } })),
      ...Object.entries({
        input_tokens: input,
        output_tokens: 900,
        cache_read_tokens: 40_000,
        cache_creation_tokens: 700,
        cache_creation_1h_tokens: 0,
      }).map(([key, v]) => ({ key, value: { intValue: String(v) } })),
    ],
  });
  const otlp = (...records: unknown[]) =>
    JSON.stringify({ resourceLogs: [{ scopeLogs: [{ logRecords: records }] }] }) + "\n";
  fs.writeFileSync(path.join(dir, "logs.jsonl"), otlp(event(at(30), "req_older", 1), event(at(69), "req_it", 1_890)));
  // A file packed with zstd holds it again, and another session's.
  fs.writeFileSync(
    path.join(dir, "logs-1-size.jsonl.zst"),
    zlib.zstdCompressSync(otlp(event(at(69), "req_it", 1_890), event(at(69), "req_other", 5, "another-session"))),
  );
  process.env.CODING_AGENT_TIMELINE_TELEMETRY = dir;
  try {
    const [exactB, exact] = requestOf(readCase({ [`-work-c/${S}.jsonl`]: compacting(60) }));
    assert.equal(exactB.request, "telemetry:req_it");
    assert.deepEqual(
      [exact.estimated, exact.cacheRead, exact.cacheWrite, exact.input, exact.output, exact.t],
      [undefined, 40_000, 700, 1_890, 900, at(69)],
    );
    // So does a read that leaves the responses unparsed.
    const [skippedB] = requestOf(readCase({ [`-work-c/${S}.jsonl`]: compacting(60) }, () => false));
    assert.equal(skippedB.request, "telemetry:req_it");

    // A file the exporter still writes is read again where it grew; one it
    // wrote compressed holds each message in a zstd frame after its length.
    const live = path.join(tmp, "telemetry-2");
    fs.mkdirSync(live);
    // An older request, before this compaction ran.
    fs.writeFileSync(path.join(live, "logs.jsonl"), otlp(event(at(5), "req_older", 1)));
    process.env.CODING_AGENT_TIMELINE_TELEMETRY = live;
    assert.equal(requestOf(readCase({ [`-work-c/${S}.jsonl`]: compacting(60) }))[0].request, "estimated:9c000000-b");
    fs.appendFileSync(path.join(live, "logs.jsonl"), otlp(event(at(69), "req_late", 1_890)));
    assert.equal(requestOf(readCase({ [`-work-c/${S}.jsonl`]: compacting(60) }))[0].request, "telemetry:req_late");
    const framed = path.join(tmp, "telemetry-3");
    fs.mkdirSync(framed);
    const frame = (line: string) => {
      const z = zlib.zstdCompressSync(line),
        n = Buffer.alloc(4);
      n.writeUInt32BE(z.length);
      return Buffer.concat([n, z]);
    };
    fs.writeFileSync(
      path.join(framed, "logs.zst"),
      Buffer.concat([frame(otlp(event(at(30), "req_older", 1))), frame(otlp(event(at(69), "req_framed", 1_890)))]),
    );
    process.env.CODING_AGENT_TIMELINE_TELEMETRY = framed;
    assert.equal(requestOf(readCase({ [`-work-c/${S}.jsonl`]: compacting(60) }))[0].request, "telemetry:req_framed");
  } finally {
    delete process.env.CODING_AGENT_TIMELINE_TELEMETRY;
  }
});

test("a compaction's request in telemetry is the nearest its record, made while it ran", () => {
  const r = (t: number, request: string): CountedRequest => ({
    t,
    session: "s",
    prompt: null,
    model: null,
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    cacheWrite1h: 0,
    fast: false,
    request,
  });
  // A subagent's compaction just before: not the one this record's ran.
  const sub = [r(985, "sub")];
  assert.equal(matchOf(sub, { t: 1000, took: 4, prepared: false }, new Set()), null);
  assert.equal(matchOf(sub, { t: 990, took: 4, prepared: false }, new Set())?.request, "sub");
  // Of two, the nearest; one taken is not taken again.
  const two = [r(999.99, "main"), r(1001, "sub")];
  assert.equal(matchOf(two, { t: 1000, took: 4, prepared: false }, new Set())?.request, "main");
  assert.equal(matchOf(two, { t: 1001.01, took: 4, prepared: false }, new Set(["main"]))?.request, "sub");
  // A summary prepared ahead was made within the hour before.
  assert.equal(matchOf([r(-2000, "ahead")], { t: 1000, took: 1, prepared: true }, new Set())?.request, "ahead");
  assert.equal(matchOf([r(-3000, "ahead")], { t: 1000, took: 1, prepared: true }, new Set()), null);
});
