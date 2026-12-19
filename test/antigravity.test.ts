// Antigravity's conversations, read through the same boundary as Claude
// Code's sessions: found from their folders and agy's summaries of them,
// read into the same records, and answered by the same commands.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, describe, test } from "node:test";
import { pathToFileURL } from "node:url";
import { resolve, search, sessions } from "../lib/access.ts";
import type { Missing, ResolveAnswer, SearchAnswer, SessionsAnswer } from "../lib/access.ts";
import { KINDS, kindOf } from "../lib/calls.ts";
import { touchesOf } from "../lib/files.ts";
import { antigravity } from "../lib/hosts/antigravity.ts";
import type {
  ApiErrorRecord,
  CallRecord,
  MessageRecord,
  ResultRecord,
  SourceRecord,
  TurnRecord,
  UsageRecord,
} from "../lib/sources.ts";
import { calls } from "../lib/work.ts";
import type { CallsAnswer } from "../lib/work.ts";
import { ANTIGRAVITY, Steps, makeAntigravity, write, writeSummaries } from "./fixture/antigravity.ts";

process.env.TZ = "Europe/Paris";
const { main: M, sub: SUB, short: S } = ANTIGRAVITY;
/** A subagent's record's id, as the reader gives it. */
const subs = (id: string) => `${SUB.slice(0, 8)}.${id}`;
const HOMES = [
  "HOME",
  "USERPROFILE",
  "CLAUDE_CONFIG_DIR",
  "CODEX_HOME",
  "COPILOT_HOME",
  "TMPDIR",
  "TEMP",
  "TMP",
] as const;
const saved = Object.fromEntries(HOMES.map((k) => [k, process.env[k]]));
let tmp: string, root: string, shop: string, lab: string;

before(() => {
  tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "timeline-antigravity-")));
  const work = path.join(tmp, "work");
  shop = path.join(work, "shop");
  lab = path.join(work, "lab");
  fs.mkdirSync(shop, { recursive: true });
  fs.mkdirSync(lab, { recursive: true });
  // This machine has Antigravity's conversations alone, in its home folder,
  // and a temporary folder of its own.
  const temporary = path.join(tmp, "temporary");
  fs.mkdirSync(temporary);
  Object.assign(process.env, {
    TMPDIR: temporary,
    TEMP: temporary,
    TMP: temporary,
    HOME: tmp,
    USERPROFILE: tmp,
    CLAUDE_CONFIG_DIR: path.join(tmp, "claude"),
    CODEX_HOME: path.join(tmp, "codex"),
    COPILOT_HOME: path.join(tmp, "copilot"),
  });
  root = path.join(tmp, ".gemini", "antigravity-cli");
  makeAntigravity(root, work);
});
after(() => {
  for (const [k, v] of Object.entries(saved))
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  fs.rmSync(tmp, { recursive: true, force: true });
});

const found = <T extends object>(a: T | Missing): T => {
  assert.ok(!("error" in a && typeof a.error === "string"), JSON.stringify(a));
  return a as T;
};

/** The records of the conversations `ids`, as read. */
function records(ids: string[], select?: Parameters<typeof antigravity.read>[2]) {
  const out: SourceRecord[] = [];
  const got = antigravity.read(
    antigravity.discover().filter((s) => ids.includes(s.id)),
    (r) => out.push(r),
    select,
  );
  return { out, got };
}
const of = <T extends SourceRecord["type"]>(out: SourceRecord[], type: T) =>
  out.filter((r): r is Extract<SourceRecord, { type: T }> => r.type === type);

describe("Antigravity's conversations", () => {
  test("are found in their folders, a subagent's under the conversation that started it", () => {
    const all = antigravity.discover();
    assert.deepEqual(
      all.map((s) => [s.id, s.subagents.map((p) => p.id), antigravity.projectOf(s)]),
      [
        [S, [], "shop"],
        [M, [SUB], "lab"],
      ],
    );
    assert.deepEqual(
      all.map((s) => [antigravity.mayHaveStartedIn(s, lab), antigravity.mayBelongTo(s, "Lab")]),
      [
        [false, false],
        [true, true],
      ],
    );
    assert.deepEqual(antigravity.files(all[1]), [all[1].locator, all[1].subagents[0].locator]);
  });

  test("are read as turns, prompts, calls and their results, a subagent's in the turn it worked in", () => {
    const { out, got } = records([M]);
    const s = got.sessions.get(M)!;
    assert.deepEqual([s.cwd, s.title, s.project, s.client], [lab, "Parser tests", "lab", null]);
    assert.deepEqual(
      of(out, "turn").map((r: TurnRecord) => [r.id, r.inferred]),
      [
        ["s0", true],
        ["s11", true],
      ],
    );
    // The person's words, without what agy adds around them.
    assert.deepEqual(
      of(out, "message").map((r: MessageRecord) => [r.id, r.agent, r.kind, r.turn, r.text]),
      [
        ["s0", "", "human", "s0", "Test the parser"],
        ["s10", "", "text", "s0", "The parser is tested."],
        ["s11", "", "human", "s11", "Thanks"],
        ["s12", "", "text", "s11", "You are welcome."],
        [subs("s0"), SUB, "task", "s0", "Find the parser's tests"],
        [subs("s3"), SUB, "text", "s0", "The tests are in ParserTest."],
      ],
    );
    // Each call is named by its step and its place there, as soon as it is
    // made; MCP tools as Claude Code names them.
    assert.deepEqual(
      of(out, "call").map((r: CallRecord) => [r.id, r.agent, r.name, r.input]),
      [
        ["s1.0", "", "read_file", { Path: "parser.st" }],
        [
          "s1.1",
          "",
          "run_command",
          { CommandLine: "git log --oneline -1", WaitMsBeforeAsync: 500, toolSummary: "Log" },
        ],
        ["s5.0", "", "mcp__pharo__class_get", { name: "Parser" }],
        [
          "s5.1",
          "",
          "invoke_subagent",
          { TypeName: "research", Prompt: "Find the parser's tests", Model: "gemini-3-flash" },
        ],
        ["s8.0", "", "write_to_file", { TargetFile: "notes.md", CodeContent: "parser tested" }],
        // A new step came before its result: it has none.
        ["s8.1", "", "list_dir", { DirectoryPath: "." }],
        [subs("s1.0"), SUB, "grep_search", { SearchPath: "tests", Query: "ParserTest" }],
      ],
    );
    assert.deepEqual(
      of(out, "result").map((r: ResultRecord) => [r.call, r.tool, r.outcome, r.subagent, r.content]),
      [
        ["s1.0", "read_file", "ok", null, "Object subclass: #Parser"],
        ["s1.1", "run_command", "error", null, "Command exited with code 128.\nfatal: not a git repository"],
        ["s5.0", "mcp__pharo__class_get", "error", null, "no class Parser"],
        ["s5.1", "invoke_subagent", "ok", SUB, `Subagent ${SUB} finished: the tests are in ParserTest.`],
        ["s8.0", "write_to_file", "ok", null, "Wrote notes.md"],
        [subs("s1.0"), "grep_search", "ok", null, "tests/parser-tests.st"],
      ],
    );
    // A call starts when its tool did, and its result is when it ended.
    const sub = of(out, "result").find((r) => r.call === "s5.1")!;
    const started = of(out, "call").find((r) => r.id === "s5.1")!;
    assert.deepEqual(
      [started.t, sub.t],
      [Date.parse("2026-11-04T14:00:13Z") / 1000, Date.parse("2026-11-04T14:00:32Z") / 1000],
    );
  });

  test("count each request's tokens, the cache's apart, its model, and the failed ones", () => {
    const { out } = records([M]);
    assert.deepEqual(
      of(out, "usage").map((r: UsageRecord) => [r.agent, r.model, r.input, r.cacheRead, r.output]),
      [
        ["", "gemini-3-pro", 9000, 0, 200],
        ["", "gemini-3-pro", 2000, 9000, 150],
        ["", "gemini-3-pro", 1500, 11000, 120],
        ["", "gemini-3-pro", 800, 12500, 30],
        ["", "gemini-3-pro", 100, 13300, 10],
        [SUB, "gemini-3-flash", 3000, 0, 40],
        [SUB, "gemini-3-flash", 200, 3000, 20],
      ],
    );
    // agy names no request: each is its step's, which no other session's is.
    const responses = of(out, "usage").map((r) => r.response!);
    assert.ok(responses.every((r) => r.startsWith("counted:")));
    assert.equal(new Set(responses).size, responses.length);
    const said = of(out, "message").find((r) => r.id === "s10")!;
    assert.equal(said.response, responses[3]);
    assert.deepEqual(
      of(out, "api-error").map((r: ApiErrorRecord) => [r.id, r.attempt, r.reason]),
      [["s4", 1, "503"]],
    );
  });

  test("say what a line's bytes hold of its calls, a superset of what a read finds", () => {
    const [src] = antigravity.discover().filter((s) => s.id === M);
    const { out } = records([M]);
    for (const loc of antigravity.files(src)) {
      const lines = fs.readFileSync(loc, "utf8").trimEnd().split("\n");
      const answered = lines.flatMap((l) => antigravity.lineCalls(Buffer.from(l), "result", loc).results);
      for (const r of of(out, "result").filter((x) => x.locator === loc))
        assert.ok(answered.includes(r.call!), r.call!);
      const planned = lines.flatMap((l) => antigravity.lineCalls(Buffer.from(l), "response", loc).calls);
      assert.deepEqual(
        planned.map((c) => [c.id, c.name]),
        of(out, "call")
          .filter((x) => x.locator === loc)
          .sort((a, b) => a.line - b.line)
          .map((c) => [c.id, c.name]),
      );
    }
    // A read of the results alone still names each one's call and tool.
    const only = records([M], () => (_line, holds) => holds === "result").out;
    assert.deepEqual(
      of(only, "result").map((r) => [r.call, r.tool]),
      of(out, "result").map((r) => [r.call, r.tool]),
    );
  });

  test("read the last copy of a step agy wrote again, and count what they do not know", () => {
    const id = "8a6a0009-0000-4000-8000-000000000009";
    const steps = new Steps()
      .user("2026-11-06T09:00:00Z", "Again")
      .plan("2026-11-06T09:00:01Z", "gemini-3-pro", 10, 0, 1, {});
    // The answer, first written as it ran, then whole.
    steps.lines.push({ ...steps.lines[1], content: "All done." });
    const dir = path.join(tmp, "again", "brain", id, ".system_generated", "logs");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(
      path.join(dir, "transcript_full.jsonl"),
      [...steps.lines.map((l) => JSON.stringify(l)), JSON.stringify({ step_index: 3, type: "NEW_KIND" }), "{"].join(
        "\n",
      ) + "\n",
    );
    const all = antigravity.discover(path.join(tmp, "again"));
    // No summary tells where it worked.
    assert.deepEqual(
      all.map((s) => [s.id, antigravity.projectOf(s)]),
      [[id, null]],
    );
    const out: SourceRecord[] = [];
    const got = antigravity.read(all, (r) => out.push(r));
    assert.deepEqual(
      of(out, "message").map((r) => r.text),
      ["Again", "All done."],
    );
    assert.equal(of(out, "usage").length, 1);
    const [cov] = got.coverage;
    assert.deepEqual(
      [cov.unread, cov.unknown, cov.malformed.count, got.sessions.get(id)!.cwd],
      [{ rewritten: 1 }, { NEW_KIND: 1 }, 1, null],
    );
  });

  test("pair each result with its call in the order of the steps, a step written again after later ones", () => {
    const id = "8a6a0010-0000-4000-8000-000000000010";
    const steps = new Steps()
      .user("2026-11-07T09:00:00Z", "Look")
      .plan("2026-11-07T09:00:01Z", "gemini-3-pro", 10, 0, 1, {
        tool_calls: [
          { name: "read_file", args: { Path: "a.st" } },
          { name: "read_file", args: { Path: "b.st" } },
        ],
      })
      .result("2026-11-07T09:00:02Z", "2026-11-07T09:00:02Z", "running")
      .result("2026-11-07T09:00:03Z", "2026-11-07T09:00:03Z", "b")
      .plan("2026-11-07T09:00:04Z", "gemini-3-pro", 10, 0, 1, { content: "Read." });
    // The first result, written again whole after the next planner step.
    const [u, p, first, second, last] = steps.lines;
    const lines = [u, p, first, second, last, { ...first, content: "Created At: x\na" }];
    const dir = path.join(tmp, "order", "brain", id, ".system_generated", "logs");
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, "transcript_full.jsonl");
    fs.writeFileSync(file, lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
    const all = antigravity.discover(path.join(tmp, "order"));
    const out: SourceRecord[] = [];
    antigravity.read(all, (r) => out.push(r));
    assert.deepEqual(
      of(out, "result").map((r) => [r.call, r.content]),
      [
        ["s1.0", "a"],
        ["s1.1", "b"],
      ],
    );
    // A line's bytes name the same calls, by the file they are in.
    const named = fs
      .readFileSync(file, "utf8")
      .trimEnd()
      .split("\n")
      .map((l) => antigravity.lineCalls(Buffer.from(l), "result", file));
    assert.deepEqual(
      named.map((x) => [x.calls.map((c) => c.id), x.results]),
      [
        [[], []],
        [["s1.0", "s1.1"], []],
        [[], ["s1.0"]],
        [[], ["s1.1"]],
        [[], []],
        [[], ["s1.0"]],
      ],
    );
  });

  test("do not tell how a command agy stopped waiting for ended, and read its exit from its own answer only", () => {
    const id = "8a6a0010-0000-4000-8000-000000000011";
    const steps = new Steps()
      .user("2026-11-07T10:00:00Z", "Test")
      .plan("2026-11-07T10:00:01Z", "gemini-3-pro", 10, 0, 1, {
        tool_calls: [
          { name: "run_command", args: { CommandLine: "npm test", WaitMsBeforeAsync: 500 } },
          { name: "run_command", args: { CommandLine: "npm run lint", WaitMsBeforeAsync: 500 } },
          { name: "read_file", args: { Path: "ci.log" } },
        ],
      })
      .result("2026-11-07T10:00:02Z", "2026-11-07T10:00:03Z", "Background command ID: 7")
      .result("2026-11-07T10:00:04Z", "2026-11-07T10:00:05Z", "\nCommand exited with code 2.\nlint errors")
      .result("2026-11-07T10:00:06Z", "2026-11-07T10:00:06Z", "step 1\nCommand exited with code 1.");
    const dir = path.join(tmp, "waits", "brain", id, ".system_generated", "logs");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(
      path.join(dir, "transcript_full.jsonl"),
      steps.lines.map((l) => JSON.stringify(l)).join("\n") + "\n",
    );
    const out: SourceRecord[] = [];
    antigravity.read(antigravity.discover(path.join(tmp, "waits")), (r) => out.push(r));
    assert.deepEqual(
      of(out, "result").map((r) => [r.call, r.outcome, r.untold ?? false]),
      [
        ["s1.0", "ok", true],
        ["s1.1", "error", false],
        // A file that holds such a line is no command.
        ["s1.2", "ok", false],
      ],
    );
  });

  test("read agy's summaries without writing a file, while agy writes them too", () => {
    const at = path.join(tmp, "journal");
    fs.cpSync(root, at, { recursive: true });
    const names = () => fs.readdirSync(at).sort();
    const copies = () => fs.readdirSync(os.tmpdir()).filter((n) => n.startsWith("timeline-agy-summaries-")).length;
    const projectOf = (id: string) => antigravity.projectOf(antigravity.discover(at).find((s) => s.id === id)!);
    const before = names(),
      copied = copies();
    // Closed, the database holds every change.
    assert.ok(!before.includes("conversation_summaries.db-wal"));
    assert.equal(projectOf(S), "shop");
    assert.deepEqual(names(), before);
    // agy at work: its journal holds a change the database does not yet.
    const db = new (process.getBuiltinModule("node:sqlite").DatabaseSync)(path.join(at, "conversation_summaries.db"));
    try {
      db.exec("PRAGMA wal_autocheckpoint=0");
      db.prepare("UPDATE conversation_summaries SET workspace_uris = ? WHERE conversation_id = ?").run(
        JSON.stringify([pathToFileURL(lab).href]),
        S,
      );
      const working = names();
      assert.ok(working.includes("conversation_summaries.db-wal"));
      assert.equal(projectOf(S), "lab");
      assert.deepEqual(names(), working);
      // The copy it was read from is gone.
      assert.equal(copies(), copied);
    } finally {
      db.close();
    }
  });

  test("read agy's summaries again, from a copy, where agy wrote them as they were read", (t) => {
    const at = path.join(tmp, "torn");
    fs.cpSync(root, at, { recursive: true });
    const { DatabaseSync } = process.getBuiltinModule("node:sqlite");
    // agy holds its database open, its journal empty.
    const agy = new DatabaseSync(path.join(at, "conversation_summaries.db"));
    agy.exec("PRAGMA wal_autocheckpoint=0");
    agy.prepare("SELECT count(*) FROM conversation_summaries").get();
    assert.equal(fs.statSync(path.join(at, "conversation_summaries.db-wal")).size, 0);
    // It writes as soon as the reader is done reading the database alone.
    let wrote = false;
    const close = Object.getOwnPropertyDescriptor(DatabaseSync.prototype, "close")!.value as (this: object) => void;
    t.mock.method(DatabaseSync.prototype, "close", function (this: InstanceType<typeof DatabaseSync>) {
      close.call(this);
      if (wrote) return;
      wrote = true;
      agy
        .prepare("UPDATE conversation_summaries SET workspace_uris = ? WHERE conversation_id = ?")
        .run(JSON.stringify([pathToFileURL(lab).href]), S);
    });
    try {
      assert.equal(antigravity.projectOf(antigravity.discover(at).find((s) => s.id === S)!), "lab");
      assert.ok(wrote);
    } finally {
      t.mock.restoreAll();
      agy.close();
    }
  });

  test("delete the copies of agy's database a command stopped as it read them left", () => {
    const at = path.join(tmp, "left");
    fs.cpSync(root, at, { recursive: true });
    const copy = (name: string, age: number) => {
      const dir = path.join(os.tmpdir(), `timeline-agy-summaries-${name}`);
      fs.mkdirSync(dir);
      fs.writeFileSync(path.join(dir, "summaries.db"), "");
      const t = new Date(Date.now() - age);
      fs.utimesSync(dir, t, t);
    };
    copy("left", 3_600_000);
    copy("read", 0);
    fs.writeFileSync(path.join(os.tmpdir(), "timeline-agy-summaries-file"), "");
    assert.equal(antigravity.projectOf(antigravity.discover(at).find((s) => s.id === S)!), "shop");
    assert.deepEqual(
      fs
        .readdirSync(os.tmpdir())
        .filter((n) => n.startsWith("timeline-agy-summaries-"))
        .sort(),
      ["timeline-agy-summaries-file", "timeline-agy-summaries-read"],
    );
  });

  test("read agy's summaries again when they change", () => {
    const at = path.join(tmp, "moved");
    fs.cpSync(root, at, { recursive: true });
    assert.equal(antigravity.projectOf(antigravity.discover(at).find((s) => s.id === S)!), "shop");
    writeSummaries(at, [{ id: S, cwd: lab }]);
    const again = antigravity.discover(at);
    assert.equal(antigravity.projectOf(again.find((s) => s.id === S)!), "lab");
    // Its parent no longer named, the subagent is a conversation of its own.
    assert.deepEqual(again.map((s) => s.id).sort(), [M, SUB, S].sort());
  });
});

describe("Antigravity's subagents", () => {
  test("given more work in a later turn, work for that turn", () => {
    const at = path.join(tmp, "retasked");
    const [main, sub] = ["8a6a0011-0000-4000-8000-000000000011", "8a6a0012-0000-4000-8000-000000000012"];
    const plan = (t: string, file: string) =>
      [t, "gemini-3-flash", 100, 0, 10, { tool_calls: [{ name: "read_file", args: { Path: file } }] }] as const;
    write(
      at,
      main,
      new Steps()
        .user("2026-11-05T10:00:00Z", "Read the parser")
        .plan("2026-11-05T10:00:01Z", "gemini-3-pro", 100, 0, 10, {
          tool_calls: [{ name: "invoke_subagent", args: { TypeName: "research", Prompt: "Read the parser" } }],
        })
        .user("2026-11-05T10:05:00Z", "Now the lexer")
        .plan("2026-11-05T10:05:01Z", "gemini-3-pro", 100, 0, 10, { content: "It reads it." }),
    );
    write(
      at,
      sub,
      new Steps()
        .add("2026-11-05T10:00:02Z", "SYSTEM_MESSAGE", "SYSTEM", { content: "Read the parser" })
        .plan(...plan("2026-11-05T10:00:03Z", "parser.st"))
        .result("2026-11-05T10:00:04Z", "2026-11-05T10:00:04Z", "Object subclass: #Parser")
        .user("2026-11-05T10:05:02Z", "Now the lexer")
        .plan(...plan("2026-11-05T10:05:03Z", "lexer.st"))
        .result("2026-11-05T10:05:04Z", "2026-11-05T10:05:04Z", "Object subclass: #Lexer"),
    );
    writeSummaries(at, [
      { id: main, cwd: lab },
      { id: sub, cwd: lab, parent: main },
    ]);
    const out: SourceRecord[] = [];
    antigravity.read(antigravity.discover(at), (r) => out.push(r));
    assert.deepEqual(
      of(out, "call")
        .filter((r) => r.name === "read_file")
        .map((r) => r.turn),
      of(out, "turn").map((r) => r.id),
    );
  });
});

describe("Antigravity's tools", () => {
  test("are of the kinds of Claude Code's, and touch the files they name", () => {
    const kind = (name: string) => KINDS[kindOf(name)].n;
    assert.deepEqual(
      ["run_command", "read_file", "write_to_file", "grep_search", "invoke_subagent", "read_url_content"].map(kind),
      ["Shell", "Files", "Files", "Files", "Agents", "Web"],
    );
    assert.deepEqual(
      touchesOf("read_file", { Path: "parser.st" }, lab).map((t) => [t.touch, t.path]),
      [["read", path.join(lab, "parser.st")]],
    );
    assert.deepEqual(
      touchesOf("write_to_file", { TargetFile: "notes.md" }, lab).map((t) => [t.touch, t.path]),
      [["edit", path.join(lab, "notes.md")]],
    );
  });
});

describe("the agent commands, on Antigravity's conversations", () => {
  test("list them, find their messages and open a subagent's", () => {
    const s = found<SessionsAnswer>(sessions({ all: true }));
    assert.deepEqual(
      s.sessions.map((x) => [x.ref, "title" in x ? x.title : null]),
      [
        [`antigravity:${S}`, "What does the shop sell?"],
        [`antigravity:${M}`, "Parser tests"],
      ],
    );
    const hits = found<SearchAnswer>(search({ all: true, query: "ParserTest", who: ["all"], kinds: [] })).hits;
    assert.ok(hits.some((h) => h.ref === `antigravity:${M}/${SUB}/${subs("s3")}`));
    const sub = found<ResolveAnswer>(resolve(`antigravity:${M}/${SUB}/${subs("s1.0")}`));
    assert.deepEqual([sub.type, sub.call, sub.who], ["call", "grep_search", "subagent"]);
    const main = found<ResolveAnswer>(resolve(`antigravity:${M}/s1.0`));
    assert.deepEqual([main.ref, main.type, main.call], [`antigravity:${M}/s1.0`, "call", "read_file"]);
    // The step of a call's result names the call too.
    for (const [ref, call] of [
      [`antigravity:${M}/s2`, `antigravity:${M}/s1.0`],
      [`antigravity:${M}/${SUB}/${subs("s2")}`, `antigravity:${M}/${SUB}/${subs("s1.0")}`],
    ]) {
      const got = found<ResolveAnswer>(resolve(ref));
      assert.deepEqual([got.ref, got.type], [call, "call"]);
    }
  });

  test("count their calls and failures", () => {
    const failed = found<CallsAnswer>(calls({ all: true, failed: true }));
    assert.deepEqual(
      failed.calls!.map((c) => [c.ref.split("/").pop(), c.tool]),
      [
        ["s5.0", "mcp__pharo__class_get"],
        ["s1.1", "run_command"],
      ],
    );
  });
});
