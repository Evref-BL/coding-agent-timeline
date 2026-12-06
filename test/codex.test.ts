// Codex's threads, read through the same boundary as Claude Code's
// sessions: found from their rollouts' first lines, read into the same
// records, and answered by the same commands.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, describe, test } from "node:test";
import { calls } from "../lib/work.ts";
import { placeOf } from "../lib/work.ts";
import { resolve, search, sessions, show } from "../lib/access.ts";
import type { Missing, ResolveAnswer, SearchAnswer, SessionsAnswer, TurnAnswer } from "../lib/access.ts";
import type { CallsAnswer } from "../lib/work.ts";
import { codex } from "../lib/hosts/codex.ts";
import type { CallRecord, MessageRecord, ResultRecord, SourceRecord, UsageRecord } from "../lib/sources.ts";
import { CODEX, makeCodex } from "./fixture/codex.ts";

process.env.TZ = "Europe/Paris";
const M = CODEX.main,
  SUB = CODEX.sub,
  FORK = CODEX.fork;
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
  test("are found from their first lines: a subagent under its parent, a fork naming its parent", () => {
    const all = codex.discover();
    assert.deepEqual(
      all.map((s) => [s.id, s.subagents.map((p) => p.id), s.parent, s.format.version]),
      [
        [FORK, [], M, "0.173.0"],
        [M, [SUB], null, "0.173.0"],
      ],
    );
    const [fork, main] = all;
    assert.ok(main.locator.endsWith(".jsonl.zst"));
    assert.equal(main.created, Date.parse("2026-11-20T09:00:00Z") / 1000);
    assert.equal(main.updated, Date.parse("2026-11-21T08:00:07Z") / 1000, "its last rollout's change");
    assert.deepEqual(
      [codex.mayHaveStartedIn(main, shop), codex.mayHaveStartedIn(main, lab), codex.mayHaveStartedIn(fork, lab)],
      [true, false, true],
    );
    assert.deepEqual(
      [codex.projectOf(main), codex.mayBelongTo(fork, "LAB"), codex.mayBelongTo(fork, "shop")],
      ["shop", true, false],
    );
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
        ["msg_u2", "user", "human", false, "turn-2"],
        ["msg_n1", "user", "notification", false, "turn-2"],
        ["msg_a2", "agent", "text", false, "turn-2"],
        ["msg_u3", "user", "human", true, "turn-2"],
        ["msg_a3", "agent", "text", false, "turn-2"],
        ["o#", "user", "human", false, "turn-3"],
        ["o#", "agent", "text", false, "turn-3"],
        ["o#", "user", "summary", false, "turn-3"],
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
    assert.deepEqual(
      callsMade.map((r) => [r.id, r.name, results.get(r.id)]),
      [
        ["call_sh1", "exec_command", ["exec_command", "ok"]],
        ["call_mcp1", "mcp__pharo__class_get", ["mcp__pharo__class_get", "error"]],
        ["call_mcp2", "mcp__pharo__class_list", ["mcp__pharo__class_list", "ok"]],
        ["call_patch1", "apply_patch", ["apply_patch", "error"]],
        ["call_exec1", "exec", ["exec", "ok"]],
        ["exec-11111111-0000-4000-8000-000000000001", "mcp__pharo__method_get", ["mcp__pharo__method_get", "ok"]],
        ["exec-11111111-0000-4000-8000-000000000002", "exec_command", ["exec_command", "error"]],
        ["call_spawn1", "spawn_agent", ["spawn_agent", "ok"]],
        ["call_sh2", "exec_command", ["exec_command", "error"]],
      ],
    );
    const at = (id: string) => callsMade.find((r) => r.id === id)!;
    assert.equal(at("call_sh1").cwd, path.join(shop, "repo"), "an exec_command runs in its workdir");
    assert.deepEqual(at("call_mcp1").input, { name: "Jam" });
    assert.equal(at("exec-11111111-0000-4000-8000-000000000001").t, Date.parse("2026-11-20T09:00:08.500Z") / 1000);
    assert.equal(at("exec-11111111-0000-4000-8000-000000000002").t, Date.parse("2026-11-20T09:00:10.500Z") / 1000);
    const usage = own.filter((r): r is UsageRecord => r.type === "usage");
    assert.deepEqual(
      usage.map((u) => [u.response, u.model, u.input, u.cacheRead, u.output, u.turn]),
      [["resp_1", "gpt-5.5", 200, 1000, 80, "turn-1"]],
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
        Date.parse("2026-11-20T09:00:00Z") / 1000,
        Date.parse("2026-11-21T08:00:07Z") / 1000,
        null,
      ],
    );
    assert.deepEqual(
      got.coverage.map((c) => [path.basename(path.dirname(c.locator)), c.agent, c.malformed.count]),
      [
        ["20", "", 0],
        ["21", "", 0],
        ["20", SUB, 0],
      ],
    );
    assert.deepEqual(records([FORK]).got.sessions.get(FORK)!.fork, {
      session: M,
      t: Date.parse("2026-11-22T10:00:00Z") / 1000,
    });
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
      ["call", "mcp__pharo__class_get", true, `codex:${M}/turn-1`, undefined],
    );
    const sub = found<ResolveAnswer>(resolve(`codex:${M}/${SUB}/msg_s2`));
    assert.deepEqual([sub.type, sub.who], ["message", "subagent"]);
    const turn = found(show(`codex:${M}/call_patch1`)) as TurnAnswer;
    assert.deepEqual(
      turn.items.map((i) => i.ref),
      [
        "msg_u1",
        "call_sh1",
        "call_mcp1",
        "call_mcp2",
        "call_patch1",
        "call_exec1",
        "exec-11111111-0000-4000-8000-000000000001",
        "exec-11111111-0000-4000-8000-000000000002",
        "msg_a1",
      ],
    );
    assert.equal((resolve(`codex:${M}/call_none`) as Missing).error, "no-record");
  });

  test("count their calls, the exec tool's own among them, and their failures", () => {
    const pharo = found<CallsAnswer>(calls({ all: true, tools: ["mcp__pharo*"] }));
    assert.deepEqual(
      pharo.calls!.map((c) => [c.ref, c.error ?? false]),
      [
        [`codex:${M}/exec-11111111-0000-4000-8000-000000000001`, false],
        [`codex:${M}/call_mcp2`, false],
        [`codex:${M}/call_mcp1`, true],
      ],
    );
    const failed = found<CallsAnswer>(calls({ all: true, failed: true }));
    assert.deepEqual(
      failed.calls!.map((c) => c.tool),
      ["exec_command", "exec_command", "apply_patch", "mcp__pharo__class_get"],
    );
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
