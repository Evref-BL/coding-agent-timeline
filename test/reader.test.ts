// The hosts' readers, on the fixture's transcripts: what discovery finds, and
// the records read, with their own ids, their kinds, their turns and what
// was not read.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { claude } from "../lib/hosts/claude.ts";
import type {
  CallRecord,
  MessageRecord,
  ReadResult,
  ResultRecord,
  SessionSource,
  SourceRecord,
  TurnRecord,
  UsageRecord,
} from "../lib/sources.ts";
import { length } from "../lib/text.ts";
import { shownPrompt } from "../lib/transcripts.ts";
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
    { id: "agent-a1b2c3", locator: path.join(projects, source(A).folder, A, "subagents", "agent-a1b2c3.jsonl") },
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
    ],
  );
  assert.deepEqual(read.sessions.get(F)!.fork?.session, A);
});

test("turns are the reader's, each opened by a prompt", () => {
  const turns = of("turn").filter((t) => t.session === A && !t.agent && !t.copied);
  assert.ok(turns.every((t: TurnRecord) => t.inferred));
  const openers = messages(A).filter((m) => turns.some((t) => t.id === m.id));
  assert.deepEqual(
    openers.map((m) => m.kind),
    ["human", "command", "shell", "human", "human", "notification", "human"],
  );
  for (const m of openers) assert.equal(m.turn, m.id);
  const turnOf = (cid: string) => of("call").find((c) => c.id === cid)!.turn;
  assert.equal(turnOf("toolu_a07"), openers[1].id);
  assert.equal(turnOf("toolu_a08"), openers[3].id);
  // The prompt sent while the agent worked opens a turn; what is no one's
  // words does not.
  assert.equal(turnOf("toolu_a09"), openers[4].id);
  assert.ok(!turns.some((t) => messages(A).find((m) => m.id === t.id)?.kind === "summary"));
  const [subTurn] = of("turn").filter((t) => t.agent === "agent-a1b2c3");
  assert.equal(subTurn.id, messages(A, "agent-a1b2c3")[0].id);
});

test("what reading says of each session", () => {
  const s = (sid: string) => read.sessions.get(sid)!;
  assert.deepEqual(
    [s(A).title, s(C).name, s(C).client, s(C).version, s(A).client],
    ["Price list", "Parser loader", "claude-desktop", "2.1.0", "cli"],
  );
  assert.deepEqual(
    [s(D).project, s(E).project, s(C).project, s(A).project],
    ["Chat scratch 2026-11-04", "Probe · work", "lab", "shop"],
  );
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
  assert.deepEqual(cov.unread, { "a-record-to-come": 1, "system:stop_hook_summary": 1 });
  assert.equal(cov.untimed, 1);
  assert.deepEqual(cov.malformed, { count: 1, lines: [6] });
  assert.equal(r.coverage.find((c) => c.session === gone)!.error, "ENOENT");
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
