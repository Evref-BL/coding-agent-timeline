// What each request read before it, where transcripts are written in odd
// orders: a fork whose parent is gone, a response written in parts with
// results between them, a subagent's notification, and Codex, which writes
// a request's usage after its response and a long thread in several files.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { isMissing, resolve } from "../lib/access.ts";
import { cost } from "../lib/spend.ts";
import type { CostAnswer, RequestRow } from "../lib/spend.ts";
import { session, text } from "./fixture/make.ts";
import { Rollout, meta, write } from "./fixture/codex.ts";

const T = (h: number, m = 0, s = 0) =>
  `2026-12-01T${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}.000Z`;
const folderOf = (cwd: string) => cwd.replace(/[^a-zA-Z0-9]/g, "-");
const usage = {
  usage: { input_tokens: 10, output_tokens: 100, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
};

let tmp: string;
const saved = { ...process.env };

/** Writes a transcript last changed when its last record was. */
function put(file: string, lines: readonly unknown[]): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, lines.map((l) => JSON.stringify(l) + "\n").join(""));
  const times = lines.map((l) => (l as { timestamp?: string }).timestamp).filter((t) => t !== undefined);
  const last = new Date(times.sort().at(-1)!);
  fs.utimesSync(file, last, last);
}

/** The requests in `place`, the earliest first: who made each, its trigger
 * and gap; and whether every `after` opens. */
function requests(place: string) {
  process.env.HOME = path.join(tmp, place, "home");
  process.env.CLAUDE_CONFIG_DIR = path.join(tmp, place, "claude");
  process.env.CODEX_HOME = path.join(tmp, place, "codex");
  const got = cost({ all: true, by: ["request"], order: "time" }) as CostAnswer<RequestRow>;
  for (const r of got.rows!) if (r.after) assert.ok(!isMissing(resolve(r.after)), `${r.trigger}: ${r.after}`);
  return got.rows!.map((r) => [r.agent ? "subagent" : "agent", r.trigger, r.gap ?? null]);
}

before(() => {
  tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "coding-agent-timeline-triggers-")));
  const repo = path.join(tmp, "repo");

  // A fork, K, of A, which is gone: K's copies of A's requests count, with
  // what they read; K's own first request has no gap across them.
  const A = "dddd0001-0000-4000-8000-000000000001",
    K = "dddd0002-0000-4000-8000-000000000002";
  const a = session(A, repo)
    .prompt(T(9), "Find the parser")
    .say(T(9, 0, 4), [text("Looking."), { type: "tool_use", id: "toolu_a1", name: "Read", input: {} }], usage)
    .result(T(9, 5), "toolu_a1", [text("Done.")])
    .say(T(9, 6), [text("Found it.")], usage);
  const k = session(K, repo)
    .raw(...a.lines)
    .prompt(T(14), "Go on")
    .say(T(14, 0, 5), [text("Going.")], usage);
  put(path.join(tmp, "fork", "claude", "projects", folderOf(repo), `${K}.jsonl`), k.lines);

  // B: a response in three parts, a result and a queued prompt between its
  // second and third; and a subagent told of its background shell's end.
  const B = "dddd0003-0000-4000-8000-000000000003";
  const base = (t: string, side = false) => ({
    sessionId: B,
    timestamp: t,
    cwd: repo,
    gitBranch: "main",
    entrypoint: "cli",
    version: "2.1.0",
    ...(side && { isSidechain: true }),
  });
  const part = (uuid: string, t: string, block: unknown) => ({
    type: "assistant",
    uuid,
    ...base(t),
    requestId: "req_R1",
    message: { id: "msg_R1", model: "claude-opus-4-5-20251101", role: "assistant", content: [block], ...usage },
  });
  const result = (uuid: string, t: string, id: string) => ({
    type: "user",
    uuid,
    ...base(t),
    message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: "a" }] },
  });
  const b = session(B, repo)
    .prompt(T(9), "Go")
    .raw(
      part("dddd0003-p1", T(9, 0, 1), text("Two reads.")),
      part("dddd0003-p2", T(9, 0, 2), { type: "tool_use", id: "toolu_1", name: "Read", input: {} }),
      result("dddd0003-r1", T(9, 0, 3), "toolu_1"),
      {
        type: "attachment",
        uuid: "dddd0003-q1",
        ...base(T(9, 0, 3)),
        attachment: { type: "queued_command", prompt: "Also this" },
      },
      part("dddd0003-p3", T(9, 0, 4), { type: "tool_use", id: "toolu_2", name: "Read", input: {} }),
      result("dddd0003-r2", T(9, 0, 5), "toolu_2"),
    )
    .say(T(9, 0, 10), [text("Read both.")], usage)
    .call(T(9, 1), "toolu_3", "Agent", { description: "Help" }, usage)
    .result(T(9, 1, 1), "toolu_3", [text("Started.")], false, {
      toolUseResult: { status: "async_launched", agentId: "help" },
    });
  put(path.join(tmp, "parts", "claude", "projects", folderOf(repo), `${B}.jsonl`), b.lines);
  const help = session(B, repo, { tag: "s" })
    .prompt(T(9, 1, 1), "Help", { isSidechain: true })
    .call(
      T(9, 1, 2),
      "toolu_s1",
      "Bash",
      { command: "npm test", run_in_background: true },
      { ...usage, sidechain: true },
    )
    .result(T(9, 1, 3), "toolu_s1", "Command running in background with ID: b1", false, { isSidechain: true })
    .raw({
      type: "attachment",
      uuid: "dddd0003-sq1",
      ...base(T(9, 2), true),
      attachment: {
        type: "queued_command",
        prompt: '<task-notification>\n<summary>Background command "npm test" completed</summary>\n</task-notification>',
        origin: { kind: "task-notification" },
      },
    })
    .say(T(9, 2, 5), [text("Tests pass.")], { ...usage, sidechain: true });
  put(path.join(tmp, "parts", "claude", "projects", folderOf(repo), B, "subagents", "agent-help.jsonl"), help.lines);

  // Codex: M reads a call's output and then runs a web search in the next
  // response, written before its count; its subagent's thread spans two
  // files, a later instruction in the second.
  const codex = path.join(tmp, "codex", "codex"),
    cwd = path.join(tmp, "codex", "home", "w");
  fs.mkdirSync(cwd, { recursive: true });
  const M = "019a0000-0000-7000-8000-00000000000d",
    SUB = "019a0000-0000-7000-8000-00000000000e";
  const counter = () => {
    let total = 0;
    return (r: Rollout, t: string, n: number) => {
      total += n;
      r.event(t, {
        type: "token_count",
        info: {
          total_token_usage: { total_tokens: total },
          last_token_usage: {
            input_tokens: n - 10,
            cached_input_tokens: 0,
            output_tokens: 10,
            reasoning_output_tokens: 0,
            total_tokens: n,
          },
          model_context_window: 258400,
        },
      });
    };
  };
  const cm = counter();
  const m = new Rollout(M).add(T(9), "session_meta", meta(M, T(9), cwd));
  m.add(T(9, 0, 1), "turn_context", { turn_id: "turn-1", cwd, model: "gpt-5.5" })
    .event(T(9, 0, 1), { type: "task_started", turn_id: "turn-1" })
    .user(T(9, 0, 2), "First", "msg_u1")
    .call(T(9, 0, 3), "call_1", "exec_command", { cmd: "ls" });
  cm(m, T(9, 0, 4), 1000);
  m.output(T(9, 0, 5), "call_1", "Process exited with code 0\nOutput:\nx");
  m.item(T(9, 0, 6), {
    type: "web_search_call",
    id: "ws_1",
    status: "completed",
    action: { type: "search", query: "x" },
  });
  m.call(T(9, 0, 7), "call_spawn", "spawn_agent", { message: "Help" });
  cm(m, T(9, 0, 8), 1100);
  m.output(T(9, 0, 9), "call_spawn", JSON.stringify({ agent_id: SUB }));
  m.agent(T(9, 0, 10), "Started.", "msg_a1");
  cm(m, T(9, 0, 11), 1200);
  m.event(T(9, 0, 12), { type: "task_complete", turn_id: "turn-1" });
  write(codex, M, T(9), m.lines, false);
  const cs = counter();
  const subMeta = () =>
    meta(SUB, T(9, 0, 9), cwd, {
      source: { subagent: { thread_spawn: { parent_thread_id: M, depth: 1, agent_nickname: "Euclid" } } },
      agent_nickname: "Euclid",
      thread_source: "subagent",
    });
  const s = new Rollout(SUB).add(T(9, 0, 9), "session_meta", subMeta());
  s.event(T(9, 0, 9), { type: "task_started", turn_id: "turn-s1" })
    .user(T(9, 0, 10), "Help", "msg_s1")
    .agent(T(9, 0, 11), "Helping.", "msg_s2");
  cs(s, T(9, 0, 12), 500);
  s.event(T(9, 0, 13), { type: "task_complete", turn_id: "turn-s1" });
  write(codex, SUB, T(9, 0, 9), s.lines, false);
  const last = s.lines.slice(-2);
  const s2 = new Rollout(SUB, (last[0].ordinal as number) + 2);
  const head = [
    { timestamp: T(9, 10), ordinal: (last[0].ordinal as number) - 1, type: "session_meta", payload: subMeta() },
    ...last,
  ];
  s2.event(T(9, 10, 1), { type: "task_started", turn_id: "turn-s2" })
    .user(T(9, 10, 2), "Also this", "msg_s3")
    .agent(T(9, 10, 3), "Did it.", "msg_s4");
  cs(s2, T(9, 10, 12), 600);
  s2.event(T(9, 10, 13), { type: "task_complete", turn_id: "turn-s2" });
  write(codex, SUB, T(9, 10), [...head, ...s2.lines], false);
});

after(() => {
  for (const k of ["HOME", "CLAUDE_CONFIG_DIR", "CODEX_HOME"] as const)
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  fs.rmSync(tmp, { recursive: true, force: true });
});

test("a fork whose parent is gone: its copies keep what they read, and its own first request no gap across them", () => {
  assert.deepEqual(requests("fork"), [
    ["agent", "prompt", null],
    ["agent", "tool", 356],
    ["agent", "prompt", null],
  ]);
});

test("a response in parts reads nothing written between them; the next reads it all, and one after it nothing; a subagent's notification is one", () => {
  assert.deepEqual(requests("parts"), [
    ["agent", "prompt", null],
    ["agent", "prompt", 9],
    ["agent", "none", 50],
    ["subagent", "task", null],
    ["subagent", "notification", 63],
  ]);
});

test("Codex: a web search is part of its own request, and a thread in two files is one", () => {
  assert.deepEqual(requests("codex"), [
    ["agent", "prompt", null],
    ["agent", "tool", 4],
    ["agent", "subagent", 3],
    ["subagent", "task", null],
    ["subagent", "follow-up", 600],
  ]);
});
