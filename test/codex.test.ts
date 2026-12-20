// Codex's threads, read through the same boundary as Claude Code's
// sessions: found from their rollouts' first lines, read into the same
// records, and answered by the same commands.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import zlib from "node:zlib";
import { after, before, describe, test } from "node:test";
import { calls } from "../lib/work.ts";
import { readTranscripts } from "../lib/transcripts.ts";
import { placeOf } from "../lib/shell.ts";
import { resolve, search, sessions, show } from "../lib/access.ts";
import type { Missing, ResolveAnswer, SearchAnswer, SessionsAnswer, TurnAnswer } from "../lib/access.ts";
import type { CallsAnswer } from "../lib/work.ts";
import { codex } from "../lib/hosts/codex.ts";
import { closeStore } from "../lib/store.ts";
import type { CallRecord, MessageRecord, ResultRecord, SourceRecord, UsageRecord } from "../lib/sources.ts";
import { CODEX, Rollout, makeCodex, makeCountsOnly, meta, write } from "./fixture/codex.ts";

process.env.TZ = "Europe/Paris";
const M = CODEX.main,
  SUB = CODEX.sub,
  FORK = CODEX.fork;
const NESTED = (n: number) => `exec-11111111-0000-4000-8000-00000000000${n}`;
const saved = {
  HOME: process.env.HOME,
  CLAUDE_CONFIG_DIR: process.env.CLAUDE_CONFIG_DIR,
  CODEX_HOME: process.env.CODEX_HOME,
};
let tmp: string, shop: string, lab: string;

before(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "timeline-codex-"));
  const work = path.join(tmp, "work");
  shop = path.join(work, "shop");
  lab = path.join(work, "lab");
  fs.mkdirSync(shop, { recursive: true });
  fs.mkdirSync(lab, { recursive: true });
  process.env.HOME = tmp;
  process.env.CLAUDE_CONFIG_DIR = path.join(tmp, "claude");
  process.env.CODEX_HOME = path.join(tmp, "codex");
  makeCodex(process.env.CODEX_HOME, work);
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

/** The records of the threads `ids`, as read. */
function records(ids: string[], select?: Parameters<typeof codex.read>[2]) {
  const all = codex.discover();
  const out: SourceRecord[] = [];
  const got = codex.read(
    all.filter((s) => ids.includes(s.id)),
    (r) => out.push(r),
    select,
  );
  return { out, got };
}

describe("Codex's threads", () => {
  test("are found from their first lines: subagents under their session, a fork naming its parent", () => {
    const all = codex.discover();
    assert.deepEqual(
      all.map((s) => [s.id, s.subagents.map((p) => p.id), s.parent, s.format.version]),
      [
        [FORK, [], M, "0.173.0"],
        [M, [SUB, CODEX.sub2, CODEX.guard], null, "0.173.0"],
      ],
    );
    const [fork, main] = all;
    assert.ok(main.locator.endsWith(".jsonl.zst"));
    assert.equal(main.created, Date.parse("2026-11-03T09:00:00Z") / 1000);
    assert.equal(main.updated, Date.parse("2026-11-04T08:00:07Z") / 1000, "its last rollout's change");
    assert.deepEqual(
      [codex.mayHaveStartedIn(main, shop), codex.mayHaveStartedIn(main, lab), codex.mayHaveStartedIn(fork, lab)],
      [true, false, true],
    );
    assert.deepEqual(
      [codex.projectOf(main), codex.mayBelongTo(fork, "LAB"), codex.mayBelongTo(fork, "shop")],
      ["shop", true, false],
    );
  });

  test("of the app's chats, each in a folder named after its first words, are of the chats folder's project", () => {
    const root = path.join(tmp, "chats-codex"),
      chats = path.join(tmp, "Documents", "Codex"),
      at = "2026-12-09T09:00:00.000Z",
      ids = ["01a00000-0000-7000-8000-000000000001", "01a00000-0000-7000-8000-000000000002"];
    const folders = [path.join(chats, "2026-12-09", "hi"), path.join(chats, "2026-12-09", "what-screen-do-i-have")];
    ids.forEach((id, i) =>
      write(root, id, at, [{ timestamp: at, type: "session_meta", payload: meta(id, at, folders[i]) }], i > 0),
    );
    const home = process.env.CODEX_HOME;
    process.env.CODEX_HOME = root;
    try {
      const all = codex.discover();
      assert.deepEqual(
        all.map((s) => [codex.projectOf(s), codex.mayBelongTo(s, "codex")]),
        [
          ["Codex", true],
          ["Codex", true],
        ],
      );
    } finally {
      process.env.CODEX_HOME = home;
    }
  });

  // Read before its parent is: what it copied is found from the parent's rollouts.
  test("keep what a fork copied of its parent as its parent's records, which open no turn", () => {
    const { out, got } = records([FORK]);
    const copies = out.filter((r) => r.copied);
    assert.ok(copies.length > 0 && copies.every((r) => r.session === M && r.agent === ""));
    assert.ok(out.filter((r) => !r.copied).every((r) => r.session === FORK));
    assert.deepEqual(
      out.filter((r) => r.type === "turn").map((r) => [r.id, r.copied]),
      [["turn-f1", false]],
    );
    const said = (r: SourceRecord) => r.type === "message" && [r.id?.replace(/^o\d+$/, "o#"), r.kind, r.turn, r.copied];
    assert.deepEqual(out.filter((r) => r.type === "message").map(said), [
      ["msg_dev1", "context", null, true],
      ["msg_env1", "context", null, true],
      ["msg_u1", "human", "turn-1", true],
      ["msg_a1", "text", "turn-1", true],
      // The fork's own records before its first turn continue the last it copied.
      ["msg_fdev", "context", "turn-1", false],
      ["o#", "human", "turn-f1", false],
      ["msg_f2", "text", "turn-f1", false],
    ]);
    // An output the fork wrote out longer, between lines it copied as they were.
    const sh1 = out.find((r): r is ResultRecord => r.type === "result" && r.call === "call_sh1")!;
    assert.deepEqual([sh1.session, sh1.copied], [M, true]);
    // Codex writes a copy when it forks: a copy is when its original was.
    const main = records([M]).out;
    for (const r of out.filter((r) => r.copied && r.type === "message")) {
      const original = main.find((o) => o.type === "message" && o.id === (r as { id: string }).id)!;
      assert.equal(r.t, original.t, (r as { id: string }).id);
    }
    const s = got.sessions.get(FORK)!;
    assert.deepEqual(
      [s.fork, s.start],
      [{ session: M, t: Date.parse("2026-11-03T09:00:13.200Z") / 1000 }, Date.parse("2026-11-05T10:00:00.000Z") / 1000],
    );
    assert.equal(found<ResolveAnswer>(resolve(`codex:${FORK}/msg_u1`)).ref, `codex:${M}/msg_u1`);
  });

  test("keep as a fork's own a line it wrote other than its parent did, past the last it copied as it was", () => {
    const home = path.join(tmp, "codex-rewritten");
    makeCodex(home, path.join(tmp, "work"));
    const day = path.join(home, "sessions", "2026", "11", "05");
    const file = path.join(day, fs.readdirSync(day)[0]);
    const lines = zlib.zstdDecompressSync(fs.readFileSync(file)).toString().split("\n");
    const end = lines.findIndex((l) => l.includes('"task_complete"'));
    lines[end] = lines[end].replace('"turn_id":"turn-1"', '"turn_id":"turn-1","last_agent_message":"The plum jam."');
    fs.writeFileSync(file, zlib.zstdCompressSync(Buffer.from(lines.join("\n"))));
    process.env.CODEX_HOME = home;
    try {
      const { out, got } = records([FORK]);
      assert.deepEqual(
        out.filter((r) => r.type === "message").map((r) => [r.id?.replace(/^o\d+$/, "o#"), r.copied]),
        [
          ["msg_dev1", true],
          ["msg_env1", true],
          ["msg_u1", true],
          ["msg_a1", true],
          ["msg_fdev", false],
          ["o#", false],
          ["msg_f2", false],
        ],
      );
      assert.deepEqual(got.sessions.get(FORK)!.fork, { session: M, t: Date.parse("2026-11-03T09:00:13.100Z") / 1000 });
    } finally {
      process.env.CODEX_HOME = path.join(tmp, "codex");
    }
  });

  test("are read as the history the model was given: turns, prompts, context, calls and their results", () => {
    const { out, got } = records([M]);
    const own = out.filter((r) => !r.agent);
    assert.deepEqual(
      own.filter((r) => r.type === "turn").map((r) => r.id),
      ["turn-1", "turn-2", "turn-3"],
    );
    const messages = own.filter((r): r is MessageRecord => r.type === "message" && !r.copied);
    assert.deepEqual(
      messages.map((r) => [r.id?.replace(/^o\d+$/, "o#"), r.role, r.kind, r.queued, r.turn]),
      [
        ["msg_dev1", "user", "context", false, null],
        ["msg_env1", "user", "context", false, null],
        ["msg_u1", "user", "human", false, "turn-1"],
        ["msg_a1", "agent", "text", false, "turn-1"],
        ["o#", "user", "human", false, "turn-2"],
        ["msg_hb1", "user", "context", false, "turn-2"],
        ["msg_n1", "user", "notification", false, "turn-2"],
        ["msg_a2", "agent", "text", false, "turn-2"],
        ["msg_u3", "user", "human", true, "turn-2"],
        ["msg_a3", "agent", "text", false, "turn-2"],
        ["o#", "user", "human", false, "turn-3"],
        ["o#", "agent", "text", false, "turn-3"],
        ["o#", "user", "summary", false, "turn-3"],
        ["msg_late1", "agent", "text", false, "turn-3"],
      ],
    );
    // The second rollout wrote the first's last lines again.
    assert.deepEqual(
      own.filter((r) => r.copied).map((r) => [r.type, r.type === "message" ? r.id : null]),
      [["message", "msg_a3"]],
    );
    const callsMade = own.filter((r): r is CallRecord => r.type === "call");
    const results = new Map(
      own.filter((r): r is ResultRecord => r.type === "result").map((r) => [r.call, [r.tool, r.outcome]]),
    );
    // Each web search is named by its place in the thread, apart from the others.
    const search = callsMade.filter((r) => r.name === "web_search").map((r) => r.id!);
    assert.match(search.join(" "), /^o\d+ o\d+$/);
    assert.notEqual(search[0], search[1]);
    assert.deepEqual(
      callsMade.map((r) => [r.id, r.name, results.get(r.id)]),
      [
        ["call_sh1", "exec_command", ["exec_command", "ok"]],
        ["call_mcp1", "mcp__pharo__class_get", ["mcp__pharo__class_get", "error"]],
        ["call_mcp2", "mcp__pharo__class_list", ["mcp__pharo__class_list", "ok"]],
        ["call_patch1", "apply_patch", ["apply_patch", "error"]],
        ["call_exec1", "exec", ["exec", "ok"]],
        [NESTED(1), "mcp__pharo__method_get", ["mcp__pharo__method_get", "ok"]],
        [NESTED(2), "exec_command", ["exec_command", "error"]],
        ["call_spawn1", "spawn_agent", ["spawn_agent", "ok"]],
        ["call_sh2", "exec_command", ["exec_command", "error"]],
        [search[0], "web_search", ["web_search", "ok"]],
        [search[1], "web_search", ["web_search", "ok"]],
        ["call_in1", "write_stdin", ["write_stdin", "error"]],
        ["call_in2", "write_stdin", ["write_stdin", "error"]],
        ["call_patch2", "apply_patch", ["apply_patch", "error"]],
        ["call_patch3", "apply_patch", ["apply_patch", "error"]],
        ["call_commit1", "exec_command", ["exec_command", "ok"]],
        ["call_exec2", "exec", ["exec", "error"]],
        [NESTED(3), "mcp__pharo__class_remove", ["mcp__pharo__class_remove", "error"]],
        ["call_sh3", "exec_command", ["exec_command", "error"]],
      ],
    );
    const at = (id: string) => callsMade.find((r) => r.id === id)!;
    assert.equal(at("call_sh1").cwd, path.join(shop, "repo"), "an exec_command runs in its workdir");
    assert.deepEqual(at("call_mcp1").input, { name: "Jam" });
    assert.equal(at(NESTED(1)).t, Date.parse("2026-11-03T09:00:08.500Z") / 1000);
    assert.equal(at(NESTED(2)).t, Date.parse("2026-11-03T09:00:10.500Z") / 1000);
    const usage = own.filter((r): r is UsageRecord => r.type === "usage");
    assert.deepEqual(
      usage.map((u) => [u.response, u.model, u.effort, u.input, u.cacheRead, u.output, u.reasoning, u.turn]),
      [["resp_1", "gpt-5.5", "high", 200, 1000, 80, 30, "turn-1"]],
    );
    assert.equal(own.filter((r) => r.type === "compaction").length, 1);
    const s = got.sessions.get(M)!;
    assert.deepEqual(
      [s.title, s.project, s.version, s.client, s.start, s.end, s.fork],
      [
        "Price the jams and damsons",
        "shop",
        "0.173.0",
        "Codex Desktop",
        Date.parse("2026-11-03T09:00:00Z") / 1000,
        Date.parse("2026-11-04T08:00:07Z") / 1000,
        null,
      ],
    );
    assert.deepEqual(
      got.coverage.map((c) => [path.basename(path.dirname(c.locator)), c.agent, c.malformed.count]),
      [
        ["03", "", 0],
        ["04", "", 0],
        ["03", SUB, 0],
        ["03", CODEX.sub2, 0],
        ["03", CODEX.guard, 0],
      ],
    );
  });

  test("give a subagent's records to its parent, in the turn open when it started", () => {
    const sub = records([M]).out.filter((r) => r.agent === SUB);
    assert.ok(sub.length > 0);
    assert.ok(sub.every((r) => r.session === M && "turn" in r && r.turn === "turn-2"));
    assert.deepEqual(
      sub.filter((r): r is MessageRecord => r.type === "message").map((r) => [r.id, r.kind]),
      [
        ["msg_s1", "task"],
        ["msg_s2", "text"],
      ],
    );
    assert.equal(sub.filter((r) => r.type === "turn").length, 0, "a subagent opens no turn of the session");
  });

  test("still name a result's tool and failure where a read leaves its call unparsed", () => {
    const { out } = records([M], () => (line, holds) => holds === "result" && line.includes("no class"));
    assert.deepEqual(
      out
        .filter((r) => r.type === "call" || r.type === "result")
        .map((r) => [r.type, (r as ResultRecord).tool, (r as ResultRecord).outcome]),
      [["result", "mcp__pharo__class_get", "error"]],
    );
  });

  test("say what a line's bytes hold of its calls", () => {
    const line = (o: object) => Buffer.from(JSON.stringify(o));
    // Codex writes a call's id after its arguments, however long.
    assert.deepEqual(
      codex.lineCalls(
        line({
          timestamp: "t",
          ordinal: 0,
          type: "response_item",
          payload: {
            type: "function_call",
            id: "fc_1",
            name: "exec_command",
            arguments: JSON.stringify({ cmd: "x".repeat(5000) }),
            call_id: "call_long",
          },
        }),
        "response",
      ),
      { calls: [{ id: "call_long", name: "exec_command" }], results: [] },
    );
    // A web search has no id: its place in the thread names it, as the reader does.
    assert.deepEqual(
      codex.lineCalls(
        line({
          timestamp: "t",
          ordinal: 7,
          type: "response_item",
          payload: { type: "web_search_call", status: "completed", action: { type: "open_page", url: "u" } },
        }),
        "response",
      ),
      { calls: [{ id: "o7", name: "web_search" }], results: [] },
    );
    assert.deepEqual(
      codex.lineCalls(
        line({
          timestamp: "t",
          ordinal: 1,
          type: "response_item",
          payload: { type: "function_call", name: "class_get", namespace: "mcp__pharo__", call_id: "call_1" },
        }),
        "response",
      ),
      { calls: [{ id: "call_1", name: "mcp__pharo__class_get" }], results: [] },
    );
    assert.deepEqual(
      codex.lineCalls(
        line({
          timestamp: "t",
          ordinal: 2,
          type: "response_item",
          payload: { type: "function_call_output", call_id: "call_1" },
        }),
        "result",
      ),
      { calls: [], results: ["call_1"] },
    );
    assert.deepEqual(
      codex.lineCalls(
        line({
          timestamp: "t",
          ordinal: 3,
          type: "event_msg",
          payload: {
            type: "item_completed",
            item: { type: "McpToolCall", id: "exec-1", server: "pharo", tool: "method_get" },
          },
        }),
        "response",
      ),
      { calls: [{ id: "exec-1", name: "mcp__pharo__method_get" }], results: ["exec-1"] },
    );
  });
});

describe("the agent commands, on Codex's threads", () => {
  test("list them and find their messages, in compressed rollouts too", () => {
    const s = found<SessionsAnswer>(sessions({ all: true }));
    assert.deepEqual(
      s.sessions.map((x) => [x.ref, "title" in x ? x.title : null, "turns" in x ? x.turns : null]),
      [
        [`codex:${FORK}`, "Try the jam in the lab", 1],
        [`codex:${M}`, "Price the jams and damsons", 3],
      ],
    );
    const hits = found<SearchAnswer>(search({ all: true, query: "plum jam", who: [], kinds: [] })).hits;
    assert.deepEqual(
      hits.map((h) => h.ref),
      [`codex:${M}/msg_a1`, `codex:${M}/msg_u1`],
    );
    const damson = found<SearchAnswer>(search({ all: true, query: "damson list", who: [], kinds: [] })).hits;
    assert.match(damson[0].ref, new RegExp(`^codex:${M}/o\\d+$`));
    assert.equal(found<ResolveAnswer>(resolve(damson[0].ref)).kind, "human");
  });

  test("open a call, a subagent's message and a message without an id", () => {
    const call = found<ResolveAnswer>(resolve(`codex:${M}/call_mcp1`));
    assert.deepEqual(
      [call.type, call.call, call.error, call.turn, call.page],
      ["call", "mcp__pharo__class_get", true, `codex:${M}/turn-1`, `codex:${M}/@2026-11-03T09:00:05Z/class_get`],
    );
    // A thread's short id, the end of its id, names it too.
    assert.equal(found<ResolveAnswer>(resolve(`codex:${M.slice(-8)}/call_mcp1`)).ref, `codex:${M}/call_mcp1`);
    const sub = found<ResolveAnswer>(resolve(`codex:${M}/${SUB}/msg_s2`));
    assert.deepEqual([sub.type, sub.who], ["message", "subagent"]);
    const turn = found(show(`codex:${M}/call_patch1`)) as TurnAnswer;
    assert.deepEqual(
      turn.items.map((i) => i.ref),
      ["msg_u1", "call_sh1", "call_mcp1", "call_mcp2", "call_patch1", "call_exec1", NESTED(1), NESTED(2), "msg_a1"],
    );
    // What a call answered, whether Codex wrote it as parts or as an MCP result.
    assert.deepEqual(
      turn.items.filter((i) => /exec/.test(i.ref)).map((i) => [i.ref, i.result]),
      [
        ["call_exec1", "done"],
        [NESTED(1), "price ^ 4"],
        [NESTED(2), "Exit code 128\nfatal: not a git repository"],
      ],
    );
    assert.equal(found<ResolveAnswer>(resolve(`codex:${M}/msg_late1`)).turn, `codex:${M}/turn-3`);
    assert.equal((resolve(`codex:${M}/call_none`) as Missing).error, "no-record");
  });

  test("list their web searches with what they searched, though Codex numbers them itself", () => {
    const searches = found<CallsAnswer>(calls({ all: true, tools: ["web_search"] }));
    assert.deepEqual(
      searches.calls!.map((c) => c.args),
      ["https://example.org/quince", "quince season"],
    );
  });

  test("count their calls, the exec tool's own among them, and their failures", () => {
    const pharo = found<CallsAnswer>(calls({ all: true, tools: ["mcp__pharo*"] }));
    // The fork's copies of the first turn are not counted again.
    assert.deepEqual(
      pharo.calls!.map((c) => [c.ref, c.error ?? false]),
      [
        [`codex:${M}/${NESTED(3)}`, true],
        [`codex:${M}/${NESTED(1)}`, false],
        [`codex:${M}/call_mcp2`, false],
        [`codex:${M}/call_mcp1`, true],
      ],
    );
    const failed = found<CallsAnswer>(calls({ all: true, failed: true }));
    assert.deepEqual(
      failed.calls!.map((c) => c.ref.split("/").pop()),
      [
        "call_sh3",
        NESTED(3),
        "call_exec2",
        "call_patch3",
        "call_patch2",
        "call_in2",
        "call_in1",
        "call_sh2",
        NESTED(2),
        "call_patch1",
        "call_mcp1",
      ],
    );
    // Why each failed, as the output under Codex's own lines says.
    assert.deepEqual(
      failed.calls!.map((c) => [c.failure, c.message]),
      [
        ["declined", "aborted by user"],
        ["other", "Quince is referenced"],
        ["exception", "Error: Quince is referenced"],
        ["domain", "apply_patch verification failed: no such file"],
        ["exit code", "Exit code 1 · rejected"],
        ["domain", "write_stdin failed: Unknown process id 9"],
        ["exit code", "Exit code 2 · no"],
        ["exit code", "Exit code 1 · rejected"],
        ["exit code", "Exit code 128 · fatal: not a git repository"],
        ["exit code", "Exit code 1 · patch rejected"],
        ["domain", "no class Jam"],
      ],
    );
  });

  test("find what the exec tool's own calls answered", () => {
    const hits = found<SearchAnswer>(search({ all: true, query: "fatal", who: ["tool"], kinds: [] })).hits;
    assert.deepEqual(
      hits.map((h) => [h.ref, h.tool]),
      [[`codex:${M}/${NESTED(2)}`, "exec_command"]],
    );
  });

  test("say a thread whose later rollout cannot be read is here and cannot be read", (t) => {
    if (process.getuid?.() === 0) return t.skip("root reads every file");
    if (process.platform === "win32") return t.skip("Windows reads a file whatever its mode");
    const page = codex.discover().find((s) => s.id === M)!;
    const second = path.join(path.dirname(path.dirname(page.locator)), "04");
    const file = path.join(second, fs.readdirSync(second)[0]);
    fs.chmodSync(file, 0o000);
    try {
      const r = resolve(`codex:${M}/msg_u1`) as Missing;
      assert.equal(r.error, "unreadable");
      assert.match(r.message, /rollout-2026-11-04T08-00-00-.*EACCES/);
      // Not from what was read of it while it could be.
      closeStore();
      const listed = found<SessionsAnswer>(sessions({ all: true })).sessions.find((x) => x.ref === `codex:${M}`);
      assert.match((listed as { unreadable?: string }).unreadable ?? "", /EACCES/);
    } finally {
      fs.chmodSync(file, 0o644);
    }
  });

  test("read a folder an older Codex wrote as a file: URL as its path", () => {
    const home = path.join(tmp, "codex-url"),
      id = "019a0000-0000-7000-8000-00000000f11e",
      url = pathToFileURL(shop).href;
    const t = (s: number) => new Date(Date.parse("2026-11-22T09:00:00.000Z") + s * 1000).toISOString();
    const lines = [
      ["session_meta", { id, timestamp: t(0), cwd: url, originator: "codex_cli_rs", cli_version: "0.30.0" }],
      ["turn_context", { turn_id: "turn-u", cwd: url, model: "gpt-5" }],
      ["event_msg", { type: "task_started", turn_id: "turn-u" }],
      [
        "response_item",
        { type: "message", role: "user", content: [{ type: "input_text", text: "Where?" }], id: "msg_u" },
      ],
      [
        "response_item",
        { type: "function_call", call_id: "call_u1", id: "fc_u1", name: "exec_command", arguments: '{"cmd":"pwd"}' },
      ],
    ].map(([type, payload], i) => ({ timestamp: t(i), type, payload }));
    const file = path.join(home, "sessions", "2026", "11", "22", `rollout-2026-11-22T09-00-00-${id}.jsonl`);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
    process.env.CODEX_HOME = home;
    try {
      const out: SourceRecord[] = [];
      codex.read(codex.discover(), (r) => out.push(r));
      assert.equal(out.find((r): r is CallRecord => r.type === "call")!.cwd, shop);
      // Started in shop: listed there, not in the folder the command runs in.
      assert.deepEqual(
        found<SessionsAnswer>(sessions({ cwd: shop })).sessions.map((x) => x.ref),
        [`codex:${id}`],
      );
      assert.deepEqual(found<SessionsAnswer>(sessions({ cwd: process.cwd() })).sessions, []);
    } finally {
      process.env.CODEX_HOME = path.join(tmp, "codex");
    }
  });

  test("place a Codex shell call where its command goes", () => {
    assert.equal(placeOf("exec_command", { cmd: "cd lib && git status" }, "/w"), path.resolve("/w/lib"));
    assert.equal(
      placeOf("exec_command", { command: ["/bin/zsh", "-lc", "git -C repo log"], cwd: "/w" }, "/w"),
      path.resolve("/w/repo"),
    );
    assert.equal(placeOf("exec", { cmd: "cd lib" }, "/w"), "/w");
  });
});

test("a thread begun before Codex recorded each request's usage takes its requests from its counts until it does", () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "timeline-codex-counts-"));
  try {
    const id = makeCountsOnly(home, path.join(tmp, "work", "shop"));
    const out: SourceRecord[] = [];
    const got = codex.read(
      codex.discover(home).filter((s) => s.id === id),
      (r) => out.push(r),
    );
    const usage = out.filter((r): r is UsageRecord => r.type === "usage");
    // A request where the total grew: not the repeat, nor the estimate;
    // then the record, not its count. A turn whose context names no effort
    // has none, whatever the turn before had.
    assert.deepEqual(
      usage.map((u) => [u.model, u.effort, u.input, u.cacheRead, u.output, u.reasoning, u.turn]),
      [
        ["gpt-5.4", "high", 2000, 1000, 200, 120, "turn-1"],
        ["gpt-5.5", undefined, 10_000, 290_000, 1000, 0, "turn-2"],
        ["gpt-5.5", undefined, 400, 0, 50, 10, "turn-3"],
      ],
    );
    // They add up to the totals the requests gave.
    assert.equal(
      usage.reduce((a, u) => a + u.input + u.cacheRead + u.output, 0),
      304_200 + 450,
    );
    // The call stopped ends when its output says, not when it was written,
    // in a read that leaves the call unparsed too.
    const stoppedAt = Date.parse("2026-05-04T08:00:07.500Z") / 1000;
    const result = out.find((r): r is ResultRecord => r.type === "result" && r.call === "call_wait1")!;
    assert.equal(result.t, stoppedAt);
    const results: SourceRecord[] = [];
    codex.read(
      codex.discover(home).filter((s) => s.id === id),
      (r) => results.push(r),
      () => (_line, holds) => holds === "result",
    );
    assert.equal(results.find((r): r is ResultRecord => r.type === "result" && r.call === "call_wait1")!.t, stoppedAt);
    assert.equal(got.sessions.get(id)!.end, Date.parse("2026-05-04T08:40:05.000Z") / 1000);
    // A count as the thread is opened again is no activity.
    fs.rmSync(home, { recursive: true, force: true });
    makeCountsOnly(home, path.join(tmp, "work", "shop"), false);
    const reopened = codex.read(
      codex.discover(home).filter((s) => s.id === id),
      () => {},
    );
    assert.equal(reopened.sessions.get(id)!.end, Date.parse("2026-05-04T08:31:10.200Z") / 1000);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("a subagent is the call's that spawned it, whatever copy of that call is read too", () => {
  // A copy of the main thread under another id, a day later, that nothing
  // marks as a fork: its spawn names the same subagent.
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "timeline-codex-copy-")),
    home = path.join(root, "codex"),
    was = process.env.CODEX_HOME;
  const COPY = "019a0000-0000-7000-8000-00000000c0b1";
  try {
    makeCodex(home, path.join(root, "work"));
    const day = (d: string) => path.join(home, "sessions", "2026", "11", d);
    fs.mkdirSync(day("04"), { recursive: true });
    for (const name of fs.readdirSync(day("03")).filter((n) => n.includes(M))) {
      const raw = fs.readFileSync(path.join(day("03"), name));
      const text = (name.endsWith(".zst") ? zlib.zstdDecompressSync(raw) : raw).toString();
      fs.writeFileSync(
        path.join(day("04"), name.replace(M, COPY).replace(".zst", "").replaceAll("2026-11-03", "2026-11-04")),
        text.replaceAll(M, COPY).replaceAll("2026-11-03", "2026-11-04"),
      );
    }
    process.env.CODEX_HOME = home;
    const all = codex.discover();
    const of = (ids: string[]) =>
      readTranscripts(
        all.filter((s) => ids.includes(s.id)),
        { detailOf: () => "", pluginFields: () => null },
      ).spawns.get(SUB);
    const own = of([M]);
    assert.ok(own);
    assert.equal(of([M, COPY]), own);
  } finally {
    if (was === undefined) delete process.env.CODEX_HOME;
    else process.env.CODEX_HOME = was;
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("subagents whose messages Codex wrote on the same line of their threads keep each its own", () => {
  // Codex writes no id on a message: its line in its thread names it, and
  // each subagent's thread is a file of its own.
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "timeline-codex-lines-")),
    home = path.join(root, "codex"),
    was = process.env.CODEX_HOME;
  const P = "019a0000-0000-7000-8000-0000000001a1",
    A = "019a0000-0000-7000-8000-0000000001a2",
    B = "019a0000-0000-7000-8000-0000000001a3";
  const at = (s: number) => `2026-11-05T10:00:0${s}.000Z`;
  try {
    write(
      home,
      P,
      at(0),
      new Rollout(P).add(at(0), "session_meta", meta(P, at(0), root)).user(at(1), "Ask two").lines,
      false,
    );
    for (const [id, s, task, said] of [
      [A, 2, "Read the menu", "Soup."],
      [B, 4, "Read the prices", "Cheap."],
    ] as const) {
      const spawn = { source: { subagent: { thread_spawn: { parent_thread_id: P, depth: 1 } } } };
      const r = new Rollout(id)
        .add(at(s), "session_meta", meta(id, at(s), root, spawn))
        .user(at(s), task)
        .agent(at(s + 1), said);
      write(home, id, at(s), r.lines, false);
    }
    process.env.CODEX_HOME = home;
    const read = readTranscripts(codex.discover(), { detailOf: () => "", pluginFields: () => null });
    assert.deepEqual(
      new Map([...read.subPrompts.values()].map((p) => [p.agent, p.text])),
      new Map([
        [A, "Read the menu"],
        [B, "Read the prices"],
      ]),
    );
    assert.deepEqual(
      new Map([...read.subTexts.values()].map(([, agent, , , text]) => [agent, text])),
      new Map([
        [A, "Soup."],
        [B, "Cheap."],
      ]),
    );
  } finally {
    if (was === undefined) delete process.env.CODEX_HOME;
    else process.env.CODEX_HOME = was;
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("a subagent given more work in a later turn works for that turn", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "timeline-codex-tasks-")),
    home = path.join(root, "codex"),
    was = process.env.CODEX_HOME;
  const P = "019a0000-0000-7000-8000-0000000001b1",
    A = "019a0000-0000-7000-8000-0000000001b2";
  const at = (m: number, s = 0) => `2026-11-05T10:${String(m).padStart(2, "0")}:0${s}.000Z`;
  try {
    const main = new Rollout(P).add(at(0), "session_meta", meta(P, at(0), root));
    for (const [m, turn, said] of [
      [0, "turn-1", "Look at the menu"],
      [10, "turn-2", "Now the prices"],
    ] as const)
      main
        .add(at(m), "turn_context", { turn_id: turn, cwd: root, model: "gpt-5.5" })
        .event(at(m), { type: "task_started", turn_id: turn })
        .user(at(m, 1), said);
    write(home, P, at(0), main.lines, false);
    const spawn = { source: { subagent: { thread_spawn: { parent_thread_id: P, depth: 1 } } } };
    const sub = new Rollout(A)
      .add(at(0, 2), "session_meta", meta(A, at(0, 2), root, spawn))
      .event(at(0, 2), { type: "task_started", turn_id: "s-1" })
      .user(at(0, 2), "Read the menu")
      .call(at(0, 3), "call_a1", "exec_command", { cmd: "cat menu.md", workdir: "." })
      .event(at(10, 2), { type: "task_started", turn_id: "s-2" })
      .user(at(10, 2), "Read the prices")
      .call(at(10, 3), "call_a2", "exec_command", { cmd: "cat prices.md", workdir: "." });
    write(home, A, at(0, 2), sub.lines, false);
    process.env.CODEX_HOME = home;
    const out: SourceRecord[] = [];
    codex.read(
      codex.discover().filter((s) => s.id === P),
      (r) => out.push(r),
    );
    assert.deepEqual(
      out.filter((r): r is CallRecord => r.type === "call" && r.agent === A).map((r) => [r.id, r.turn]),
      [
        ["call_a1", "turn-1"],
        ["call_a2", "turn-2"],
      ],
    );
  } finally {
    if (was === undefined) delete process.env.CODEX_HOME;
    else process.env.CODEX_HOME = was;
    fs.rmSync(root, { recursive: true, force: true });
  }
});
