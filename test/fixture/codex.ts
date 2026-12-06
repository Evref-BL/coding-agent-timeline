// Codex threads as Codex writes them, for the tests: rollouts of JSON lines,
// most compressed with zstd, under <codex home>/sessions/YYYY/MM/DD/.
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";

type Rec = Record<string, unknown>;

export const CODEX = {
  /** The main thread, in two rollouts, the first compressed. */
  main: "019a0000-0000-7000-8000-00000000c0de",
  /** Its subagent, a thread of its own. */
  sub: "019a0000-0000-7000-8000-0000000005ab",
  /** A fork of the main thread, in another folder. */
  fork: "019a0000-0000-7000-8000-00000000f0f0",
};

/** A rollout's lines: each item with its time and ordinal. */
class Rollout {
  readonly lines: Rec[] = [];
  ordinal: number;
  constructor(first = 0) {
    this.ordinal = first;
  }
  add(t: string, type: string, payload: Rec): this {
    this.lines.push({ timestamp: t, ordinal: this.ordinal++, type, payload });
    return this;
  }
  item(t: string, payload: Rec): this {
    return this.add(t, "response_item", payload);
  }
  event(t: string, payload: Rec): this {
    return this.add(t, "event_msg", payload);
  }
  user(t: string, text: string, id?: string): this {
    return this.item(t, { type: "message", role: "user", content: [{ type: "input_text", text }], ...(id && { id }) });
  }
  agent(t: string, text: string, id?: string): this {
    return this.item(t, {
      type: "message",
      role: "assistant",
      phase: "final_answer",
      content: [{ type: "output_text", text }],
      ...(id && { id }),
    });
  }
  call(t: string, id: string, name: string, args: unknown, namespace?: string): this {
    return this.item(t, {
      type: "function_call",
      call_id: id,
      id: `fc_${id}`,
      name,
      ...(namespace && { namespace }),
      arguments: JSON.stringify(args),
    });
  }
  output(t: string, id: string, output: unknown): this {
    return this.item(t, { type: "function_call_output", call_id: id, output });
  }
}

const meta = (id: string, t: string, cwd: string, more: Rec = {}): Rec => ({
  id,
  session_id: id,
  timestamp: t,
  cwd,
  originator: "Codex Desktop",
  cli_version: "0.173.0",
  source: "vscode",
  history_mode: "paginated",
  ...more,
});

/** Writes a rollout, compressed where `zst`. */
function write(root: string, id: string, t: string, lines: Rec[], zst: boolean): string {
  const day = t.slice(0, 10).split("-");
  const dir = path.join(root, "sessions", ...day);
  fs.mkdirSync(dir, { recursive: true });
  const name = `rollout-${t.slice(0, 19).replace(/:/g, "-")}-${id}.jsonl${zst ? ".zst" : ""}`;
  const text = Buffer.from(lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
  const file = path.join(dir, name);
  fs.writeFileSync(file, zst ? zlib.zstdCompressSync(text) : text);
  // Last changed when its last line was written.
  const at = new Date(lines.at(-1)!.timestamp as string);
  fs.utimesSync(file, at, at);
  return file;
}

/** Codex's threads on a machine whose projects are under `work`, kept in
 * `root`: the main thread in shop, its subagent and a fork in lab. */
export function makeCodex(root: string, work: string): void {
  const shop = path.join(work, "shop"),
    lab = path.join(work, "lab");
  const M = CODEX.main;
  const a = new Rollout()
    .add("2026-11-20T09:00:00.000Z", "session_meta", meta(M, "2026-11-20T09:00:00.000Z", shop))
    .item("2026-11-20T09:00:00.100Z", {
      type: "message",
      role: "developer",
      content: [{ type: "input_text", text: "<permissions instructions>sandboxed</permissions instructions>" }],
      id: "msg_dev1",
    })
    .user("2026-11-20T09:00:00.200Z", "<environment_context>\n  <cwd>shop</cwd>\n</environment_context>", "msg_env1")
    .add("2026-11-20T09:00:01.000Z", "turn_context", { turn_id: "turn-1", cwd: shop, model: "gpt-5.5" })
    .event("2026-11-20T09:00:01.000Z", { type: "task_started", turn_id: "turn-1" })
    .user("2026-11-20T09:00:01.100Z", "Add the plum jam to the price list", "msg_u1")
    .call("2026-11-20T09:00:03.000Z", "call_sh1", "exec_command", { cmd: "git status", workdir: "repo" })
    .output("2026-11-20T09:00:04.000Z", "call_sh1", "Chunk ID: 1\nProcess exited with code 0\nOutput:\nclean")
    .call("2026-11-20T09:00:05.000Z", "call_mcp1", "class_get", { name: "Jam" }, "mcp__pharo__")
    .event("2026-11-20T09:00:05.900Z", {
      type: "item_completed",
      turn_id: "turn-1",
      completed_at_ms: Date.parse("2026-11-20T09:00:05.900Z"),
      item: { type: "McpToolCall", id: "call_mcp1", server: "pharo", tool: "class_get", status: "failed", error: {} },
    })
    .output("2026-11-20T09:00:06.000Z", "call_mcp1", [{ type: "text", text: "no class Jam" }])
    // Codex may write a call's item before the call.
    .event("2026-11-20T09:00:06.400Z", {
      type: "item_completed",
      turn_id: "turn-1",
      completed_at_ms: Date.parse("2026-11-20T09:00:06.400Z"),
      item: {
        type: "McpToolCall",
        id: "call_mcp2",
        server: "pharo",
        tool: "class_list",
        status: "completed",
        result: {},
      },
    })
    .call("2026-11-20T09:00:06.200Z", "call_mcp2", "class_list", {}, "mcp__pharo__")
    .output("2026-11-20T09:00:06.500Z", "call_mcp2", [{ type: "text", text: "Jar Lid" }])
    .item("2026-11-20T09:00:07.000Z", {
      type: "custom_tool_call",
      call_id: "call_patch1",
      id: "ctc_patch1",
      name: "apply_patch",
      input: "*** Begin Patch\n*** Update File: prices.md\n+- plum jam: 4\n*** End Patch",
    })
    .item("2026-11-20T09:00:07.500Z", {
      type: "custom_tool_call_output",
      call_id: "call_patch1",
      output: "Exit code: 1\nOutput:\npatch rejected",
    })
    .item("2026-11-20T09:00:08.000Z", { type: "custom_tool_call", call_id: "call_exec1", name: "exec", input: "run()" })
    .event("2026-11-20T09:00:10.000Z", {
      type: "item_completed",
      turn_id: "turn-1",
      completed_at_ms: Date.parse("2026-11-20T09:00:10.000Z"),
      item: {
        type: "McpToolCall",
        id: "exec-11111111-0000-4000-8000-000000000001",
        server: "pharo",
        tool: "method_get",
        arguments: { selector: "price" },
        result: { content: [{ type: "text", text: "price ^ 4" }] },
        status: "completed",
        duration: { secs: 1, nanos: 500000000 },
      },
    })
    .event("2026-11-20T09:00:11.000Z", {
      type: "item_completed",
      turn_id: "turn-1",
      started_at_ms: Date.parse("2026-11-20T09:00:10.500Z"),
      completed_at_ms: Date.parse("2026-11-20T09:00:11.000Z"),
      item: {
        type: "CommandExecution",
        id: "exec-11111111-0000-4000-8000-000000000002",
        command: ["/bin/zsh", "-lc", "git -C lib log --oneline"],
        cwd: shop,
        exit_code: 128,
        status: "completed",
        aggregated_output: "fatal: not a git repository",
        duration: { secs: 0, nanos: 500000000 },
      },
    })
    .item("2026-11-20T09:00:12.000Z", {
      type: "custom_tool_call_output",
      call_id: "call_exec1",
      output: [{ type: "input_text", text: "done" }],
    })
    .agent("2026-11-20T09:00:13.000Z", "The plum jam is on the list.", "msg_a1")
    .add("2026-11-20T09:00:13.100Z", "token_usage_record", {
      response_id: "resp_1",
      turn_id: "turn-1",
      model: "gpt-5.5",
      usage: { input_tokens: 1200, cached_input_tokens: 1000, cache_write_input_tokens: 0, output_tokens: 80 },
    })
    .event("2026-11-20T09:00:13.200Z", { type: "task_complete", turn_id: "turn-1" })
    .add("2026-11-20T09:01:00.000Z", "turn_context", { turn_id: "turn-2", cwd: shop, model: "gpt-5.5" })
    .event("2026-11-20T09:01:00.000Z", { type: "task_started", turn_id: "turn-2" })
    .user("2026-11-20T09:01:00.100Z", "Now ask a helper to check the marmalade", "msg_u2")
    .call("2026-11-20T09:01:01.000Z", "call_spawn1", "spawn_agent", { message: "Check the marmalade" })
    .output("2026-11-20T09:01:02.000Z", "call_spawn1", JSON.stringify({ agent_id: CODEX.sub }))
    .call("2026-11-20T09:01:03.000Z", "call_sh2", "exec_command", { cmd: "git push", workdir: "." })
    .output("2026-11-20T09:01:04.000Z", "call_sh2", "Chunk ID: 2\nProcess exited with code 1\nOutput:\nrejected")
    .user("2026-11-20T09:01:15.000Z", "<subagent_notification>Euclid finished</subagent_notification>", "msg_n1")
    .agent("2026-11-20T09:01:20.000Z", "The helper is on it.", "msg_a2")
    .user("2026-11-20T09:01:30.000Z", "And the quince too", "msg_u3")
    .agent("2026-11-20T09:01:40.000Z", "Quince checked.", "msg_a3")
    .event("2026-11-20T09:01:41.000Z", { type: "task_complete", turn_id: "turn-2" });
  write(root, M, "2026-11-20T09:00:00.000Z", a.lines, true);

  // The thread goes on in a second rollout, which writes its last two lines
  // again, and holds messages without ids, as older Codex wrote them.
  const last = a.lines.slice(-2);
  const b = new Rollout((last[0].ordinal as number) + 2);
  // Each rollout starts with the thread's session_meta, at an ordinal the
  // rollout before used.
  const page = [
    {
      timestamp: "2026-11-21T08:00:00.000Z",
      ordinal: (last[0].ordinal as number) - 1,
      type: "session_meta",
      payload: meta(M, "2026-11-20T09:00:00.000Z", shop),
    },
    ...last,
  ];
  b.add("2026-11-21T08:00:01.000Z", "turn_context", { turn_id: "turn-3", cwd: shop, model: "gpt-5.5" })
    .event("2026-11-21T08:00:01.000Z", { type: "task_started", turn_id: "turn-3" })
    .user("2026-11-21T08:00:01.100Z", "Sort the damson list")
    .agent("2026-11-21T08:00:05.000Z", "Sorted the damsons.")
    .add("2026-11-21T08:00:06.000Z", "compacted", {
      message: "Summary: jams priced, damsons sorted.",
      replacement_history: [],
    })
    .event("2026-11-21T08:00:07.000Z", { type: "task_complete", turn_id: "turn-3" });
  write(root, M, "2026-11-21T08:00:00.000Z", [...page, ...b.lines], false);

  const s = new Rollout()
    .add(
      "2026-11-20T09:01:02.000Z",
      "session_meta",
      meta(CODEX.sub, "2026-11-20T09:01:02.000Z", shop, {
        source: {
          subagent: {
            thread_spawn: { parent_thread_id: M, depth: 1, agent_nickname: "Euclid", agent_role: "explorer" },
          },
        },
        agent_nickname: "Euclid",
        agent_role: "explorer",
        thread_source: "subagent",
      }),
    )
    .event("2026-11-20T09:01:02.100Z", { type: "task_started", turn_id: "turn-s1" })
    .user("2026-11-20T09:01:02.200Z", "Check the marmalade", "msg_s1")
    .call("2026-11-20T09:01:05.000Z", "call_sub1", "exec_command", { cmd: "rg marmalade", workdir: "." })
    .output("2026-11-20T09:01:06.000Z", "call_sub1", "Process exited with code 0\nOutput:\nprices.md")
    .agent("2026-11-20T09:01:10.000Z", "Marmalade is listed.", "msg_s2");
  write(root, CODEX.sub, "2026-11-20T09:01:02.000Z", s.lines, false);

  const f = new Rollout()
    .add(
      "2026-11-22T10:00:00.000Z",
      "session_meta",
      meta(CODEX.fork, "2026-11-22T10:00:00.000Z", lab, { forked_from_id: M }),
    )
    .event("2026-11-22T10:00:01.000Z", { type: "task_started", turn_id: "turn-f1" })
    .user(
      "2026-11-22T10:00:01.100Z",
      "# Context from my IDE setup:\n\n## Active file: jam.md\n\n## My request for Codex:\nTry the jam in the lab",
      "msg_f1",
    )
    .agent("2026-11-22T10:00:03.000Z", "Lab jam ready.", "msg_f2");
  write(root, CODEX.fork, "2026-11-22T10:00:00.000Z", f.lines, true);

  fs.writeFileSync(
    path.join(root, "session_index.jsonl"),
    [
      { id: M, thread_name: "Price the jams", updated_at: "2026-11-20T09:02:00Z" },
      { id: M, thread_name: "Price the jams and damsons", updated_at: "2026-11-21T08:01:00Z" },
    ]
      .map((l) => JSON.stringify(l))
      .join("\n") + "\n",
  );
}
