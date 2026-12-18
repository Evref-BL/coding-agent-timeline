// Codex threads as Codex writes them, for the tests: rollouts of JSON lines,
// most compressed with zstd, under <codex home>/sessions/YYYY/MM/DD/.
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import "./no-store.ts";

type Rec = Record<string, unknown>;

export const CODEX = {
  /** The main thread, in two rollouts, the first compressed. */
  main: "019a0000-0000-7000-8000-00000000c0de",
  /** Its subagent, a thread of its own. */
  sub: "019a0000-0000-7000-8000-0000000005ab",
  /** A fork of the main thread, in another folder, which copied its first
   * turn. */
  fork: "019a0000-0000-7000-8000-00000000f0f0",
  /** The subagent's own subagent. */
  sub2: "019a0000-0000-7000-8000-0000000005a2",
  /** A subagent Codex started itself, naming its parent outside its source. */
  guard: "019a0000-0000-7000-8000-00000000a7d0",
  /** A thread of May, its tokens in its counts only. */
  counts: "019a0000-0000-7000-8000-00000000c047",
};

/** A rollout's lines: each item with its time and ordinal. */
export class Rollout {
  readonly lines: Rec[] = [];
  ordinal: number;
  readonly thread: string;
  constructor(thread: string, first = 0) {
    this.thread = thread;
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
  /** An item Codex keeps of a call, completed at `t`, in its key order. */
  done(t: string, turn: string, item: Rec, started?: string): this {
    return this.event(t, {
      type: "item_completed",
      thread_id: this.thread,
      turn_id: turn,
      item,
      ...(started && { started_at_ms: Date.parse(started) }),
      completed_at_ms: Date.parse(t),
    });
  }
}

/** A rollout's first item: the thread, its folder and its host. */
export const meta = (id: string, t: string, cwd: string, more: Rec = {}): Rec => ({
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
export function write(root: string, id: string, t: string, lines: Rec[], zst: boolean): string {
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
export function makeCodex(root: string, work: string, quince = "1a2b3c4d5e"): void {
  const shop = path.join(work, "shop"),
    lab = path.join(work, "lab");
  const M = CODEX.main;
  const a = new Rollout(M)
    .add("2026-11-03T09:00:00.000Z", "session_meta", meta(M, "2026-11-03T09:00:00.000Z", shop))
    .item("2026-11-03T09:00:00.100Z", {
      type: "message",
      role: "developer",
      content: [{ type: "input_text", text: "<permissions instructions>sandboxed</permissions instructions>" }],
      id: "msg_dev1",
    })
    .user("2026-11-03T09:00:00.200Z", "<environment_context>\n  <cwd>shop</cwd>\n</environment_context>", "msg_env1")
    .add("2026-11-03T09:00:01.000Z", "turn_context", { turn_id: "turn-1", cwd: shop, model: "gpt-5.5", effort: "high" })
    .event("2026-11-03T09:00:01.000Z", { type: "task_started", turn_id: "turn-1" })
    .user("2026-11-03T09:00:01.100Z", "Add the plum jam to the price list", "msg_u1")
    .call("2026-11-03T09:00:03.000Z", "call_sh1", "exec_command", { cmd: "git status", workdir: "repo" })
    .output("2026-11-03T09:00:04.000Z", "call_sh1", "Chunk ID: 1\nProcess exited with code 0\nOutput:\nclean")
    .call("2026-11-03T09:00:05.000Z", "call_mcp1", "class_get", { name: "Jam" }, "mcp__pharo__")
    .done("2026-11-03T09:00:05.900Z", "turn-1", {
      type: "McpToolCall",
      id: "call_mcp1",
      server: "pharo",
      tool: "class_get",
      status: "failed",
      error: {},
    })
    .output("2026-11-03T09:00:06.000Z", "call_mcp1", [{ type: "text", text: "no class Jam" }])
    // Codex may write a call's item before the call, and most often names an
    // MCP server's namespace without the trailing separator.
    .done("2026-11-03T09:00:06.400Z", "turn-1", {
      type: "McpToolCall",
      id: "call_mcp2",
      server: "pharo",
      tool: "class_list",
      status: "completed",
      result: {},
    })
    .call("2026-11-03T09:00:06.200Z", "call_mcp2", "class_list", {}, "mcp__pharo")
    .output("2026-11-03T09:00:06.500Z", "call_mcp2", [{ type: "text", text: "Jar Lid" }])
    .item("2026-11-03T09:00:07.000Z", {
      type: "custom_tool_call",
      call_id: "call_patch1",
      id: "ctc_patch1",
      name: "apply_patch",
      input: "*** Begin Patch\n*** Update File: prices.md\n+- plum jam: 4\n*** End Patch",
    })
    .item("2026-11-03T09:00:07.500Z", {
      type: "custom_tool_call_output",
      call_id: "call_patch1",
      output: "Exit code: 1\nOutput:\npatch rejected",
    })
    .item("2026-11-03T09:00:08.000Z", { type: "custom_tool_call", call_id: "call_exec1", name: "exec", input: "run()" })
    .done("2026-11-03T09:00:10.000Z", "turn-1", {
      type: "McpToolCall",
      id: "exec-11111111-0000-4000-8000-000000000001",
      server: "pharo",
      tool: "method_get",
      arguments: { selector: "price" },
      result: { content: [{ type: "text", text: "price ^ 4" }] },
      status: "completed",
      duration: { secs: 1, nanos: 500000000 },
    })
    .done(
      "2026-11-03T09:00:11.000Z",
      "turn-1",
      {
        type: "CommandExecution",
        id: "exec-11111111-0000-4000-8000-000000000002",
        command: ["/bin/zsh", "-lc", "git -C lib log --oneline"],
        cwd: shop,
        exit_code: 128,
        status: "completed",
        aggregated_output: "fatal: not a git repository",
        duration: { secs: 0, nanos: 500000000 },
      },
      "2026-11-03T09:00:10.500Z",
    )
    .item("2026-11-03T09:00:12.000Z", {
      type: "custom_tool_call_output",
      call_id: "call_exec1",
      output: [{ type: "input_text", text: "done" }],
    })
    .agent("2026-11-03T09:00:13.000Z", "The plum jam is on the list.", "msg_a1")
    .add("2026-11-03T09:00:13.100Z", "token_usage_record", {
      response_id: "resp_1",
      turn_id: "turn-1",
      model: "gpt-5.5",
      usage: {
        input_tokens: 1200,
        cached_input_tokens: 1000,
        cache_write_input_tokens: 0,
        output_tokens: 80,
        reasoning_output_tokens: 30,
      },
    })
    .event("2026-11-03T09:00:13.200Z", { type: "task_complete", turn_id: "turn-1" })
    .add("2026-11-03T09:01:00.000Z", "turn_context", { turn_id: "turn-2", cwd: shop, model: "gpt-5.5" })
    .event("2026-11-03T09:01:00.000Z", { type: "task_started", turn_id: "turn-2" })
    // Most prompts have no id: their place in the thread names them.
    .user("2026-11-03T09:01:00.100Z", "Now ask a helper to check the marmalade")
    // Codex names its own tools in a namespace too.
    .call(
      "2026-11-03T09:01:01.000Z",
      "call_spawn1",
      "spawn_agent",
      { message: "Check the marmalade" },
      "multi_agent_v1",
    )
    .output("2026-11-03T09:01:02.000Z", "call_spawn1", JSON.stringify({ agent_id: CODEX.sub }))
    .call("2026-11-03T09:01:03.000Z", "call_sh2", "exec_command", { cmd: "git push", workdir: "." })
    .output("2026-11-03T09:01:04.000Z", "call_sh2", "Chunk ID: 2\nProcess exited with code 1\nOutput:\nrejected")
    .user("2026-11-03T09:01:05.000Z", "<heartbeat>still working</heartbeat>", "msg_hb1")
    // Web searches, which Codex writes with no id and answers in place.
    .item("2026-11-03T09:01:06.000Z", {
      type: "web_search_call",
      status: "completed",
      action: { type: "search", queries: ["quince season"] },
    })
    .item("2026-11-03T09:01:06.500Z", {
      type: "web_search_call",
      status: "completed",
      action: { type: "open_page", url: "https://example.org/quince" },
    })
    // Calls that failed, each as Codex says so.
    .call("2026-11-03T09:01:07.000Z", "call_in1", "write_stdin", { session_id: 2, chars: "y\n" })
    .output("2026-11-03T09:01:07.500Z", "call_in1", "Chunk ID: 3\nProcess exited with code 2\nOutput:\nno")
    .call("2026-11-03T09:01:08.000Z", "call_in2", "write_stdin", { session_id: 9, chars: "" })
    .output("2026-11-03T09:01:08.500Z", "call_in2", "write_stdin failed: Unknown process id 9")
    .item("2026-11-03T09:01:09.000Z", {
      type: "custom_tool_call",
      call_id: "call_patch2",
      name: "apply_patch",
      input: "*** Begin Patch\n*** End Patch",
    })
    .item("2026-11-03T09:01:09.500Z", {
      type: "custom_tool_call_output",
      call_id: "call_patch2",
      output: JSON.stringify({ output: "rejected", metadata: { exit_code: 1, duration_seconds: 0 } }),
    })
    .item("2026-11-03T09:01:10.000Z", {
      type: "custom_tool_call",
      call_id: "call_patch3",
      name: "apply_patch",
      input: "*** Begin Patch\n*** End Patch",
    })
    .item("2026-11-03T09:01:10.500Z", {
      type: "custom_tool_call_output",
      call_id: "call_patch3",
      output: "apply_patch verification failed: no such file",
    })
    .call("2026-11-03T09:01:10.600Z", "call_commit1", "exec_command", {
      cmd: "git commit -am 'Note the quince season'",
    })
    .output(
      "2026-11-03T09:01:10.800Z",
      "call_commit1",
      `Chunk ID: 4\nProcess exited with code 0\nOutput:\n[main ${quince.slice(0, 7)}] Note the quince season\n`,
    )
    .item("2026-11-03T09:01:11.000Z", { type: "custom_tool_call", call_id: "call_exec2", name: "exec", input: "go()" })
    .done("2026-11-03T09:01:11.500Z", "turn-2", {
      type: "McpToolCall",
      id: "exec-11111111-0000-4000-8000-000000000003",
      server: "pharo",
      tool: "class_remove",
      arguments: { name: "Quince" },
      result: { content: [{ type: "text", text: "Quince is referenced" }], isError: true },
      status: "completed",
    })
    .item("2026-11-03T09:01:12.000Z", {
      type: "custom_tool_call_output",
      call_id: "call_exec2",
      output: [
        { type: "input_text", text: "Script failed" },
        { type: "input_text", text: "Error: Quince is referenced" },
      ],
    })
    .call("2026-11-03T09:01:13.000Z", "call_sh3", "exec_command", { cmd: "sleep 60" })
    .output("2026-11-03T09:01:13.500Z", "call_sh3", "aborted by user")
    .user(
      "2026-11-03T09:01:15.000Z",
      `<subagent_notification>\n${JSON.stringify({ agent_path: CODEX.sub, status: { completed: "Marmalade is listed." } })}\n</subagent_notification>`,
      "msg_n1",
    )
    .agent("2026-11-03T09:01:20.000Z", "The helper is on it.", "msg_a2")
    .user("2026-11-03T09:01:30.000Z", "And the quince too", "msg_u3")
    .agent("2026-11-03T09:01:40.000Z", "Quince checked.", "msg_a3")
    .event("2026-11-03T09:01:41.000Z", { type: "task_complete", turn_id: "turn-2" });
  write(root, M, "2026-11-03T09:00:00.000Z", a.lines, true);

  // The thread goes on in a second rollout, which writes its last two lines
  // again, and holds messages without ids, as older Codex wrote them.
  const last = a.lines.slice(-2);
  const b = new Rollout(M, (last[0].ordinal as number) + 2);
  // Each rollout starts with the thread's session_meta, at an ordinal the
  // rollout before used.
  const page = [
    {
      timestamp: "2026-11-04T08:00:00.000Z",
      ordinal: (last[0].ordinal as number) - 1,
      type: "session_meta",
      payload: meta(M, "2026-11-03T09:00:00.000Z", shop),
    },
    ...last,
  ];
  b.add("2026-11-04T08:00:01.000Z", "turn_context", { turn_id: "turn-3", cwd: shop, model: "gpt-5.5" })
    .event("2026-11-04T08:00:01.000Z", { type: "task_started", turn_id: "turn-3" })
    .user("2026-11-04T08:00:01.100Z", "Sort the damson list")
    .agent("2026-11-04T08:00:05.000Z", "Sorted the damsons.")
    .add("2026-11-04T08:00:06.000Z", "compacted", {
      message: "Summary: jams priced, damsons sorted.",
      replacement_history: [],
    })
    .agent("2026-11-04T08:00:06.500Z", "Compacted the damsons.", "msg_late1")
    .event("2026-11-04T08:00:07.000Z", { type: "task_complete", turn_id: "turn-3" });
  write(root, M, "2026-11-04T08:00:00.000Z", [...page, ...b.lines], false);

  const s = new Rollout(CODEX.sub)
    .add(
      "2026-11-03T09:01:02.000Z",
      "session_meta",
      meta(CODEX.sub, "2026-11-03T09:01:02.000Z", shop, {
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
    .event("2026-11-03T09:01:02.100Z", { type: "task_started", turn_id: "turn-s1" })
    .user("2026-11-03T09:01:02.200Z", "Check the marmalade", "msg_s1")
    .call("2026-11-03T09:01:05.000Z", "call_sub1", "exec_command", { cmd: "rg marmalade", workdir: "." })
    .output("2026-11-03T09:01:06.000Z", "call_sub1", "Process exited with code 0\nOutput:\nprices.md")
    .agent("2026-11-03T09:01:10.000Z", "Marmalade is listed.", "msg_s2");
  write(root, CODEX.sub, "2026-11-03T09:01:02.000Z", s.lines, false);

  // The subagent's own subagent, and one Codex started to review a call.
  const s2 = new Rollout(CODEX.sub2)
    .add(
      "2026-11-03T09:01:07.000Z",
      "session_meta",
      meta(CODEX.sub2, "2026-11-03T09:01:07.000Z", shop, {
        source: { subagent: { thread_spawn: { parent_thread_id: CODEX.sub, depth: 2, agent_nickname: "Noether" } } },
      }),
    )
    .user("2026-11-03T09:01:07.100Z", "Count the marmalade jars", "msg_t1")
    .agent("2026-11-03T09:01:08.000Z", "Twelve jars.", "msg_t2");
  write(root, CODEX.sub2, "2026-11-03T09:01:07.000Z", s2.lines, false);
  const g = new Rollout(CODEX.guard)
    .add(
      "2026-11-03T09:01:12.500Z",
      "session_meta",
      meta(CODEX.guard, "2026-11-03T09:01:12.500Z", shop, {
        source: { subagent: { other: "guardian" } },
        parent_thread_id: M,
      }),
    )
    .user("2026-11-03T09:01:12.600Z", "Review the sleep command", "msg_g1");
  write(root, CODEX.guard, "2026-11-03T09:01:12.500Z", g.lines, false);

  // A fork starts with the lines it copied of its parent's, here its first
  // turn, at their ordinals, written anew at the time of the fork, an item
  // naming the fork's thread, an output written out longer; its own lines go
  // on from there.
  const f = new Rollout(CODEX.fork).add(
    "2026-11-05T10:00:00.000Z",
    "session_meta",
    meta(CODEX.fork, "2026-11-05T10:00:00.000Z", lab, { forked_from_id: M }),
  );
  const turn1 = a.lines.slice(
    1,
    a.lines.findIndex((l) => (l.payload as Rec).turn_id === "turn-2"),
  );
  turn1.forEach((l, i) => {
    const at = new Date(Date.parse("2026-11-05T10:00:00.000Z") + i).toISOString();
    const p = l.payload as Rec;
    f.lines.push({
      ...l,
      timestamp: at,
      payload:
        p.type === "item_completed"
          ? { ...p, thread_id: CODEX.fork, completed_at_ms: Date.parse(at) }
          : p.call_id === "call_sh1" && p.type === "function_call_output"
            ? { ...p, output: `${p.output as string}\n(working tree clean)` }
            : p,
    });
  });
  f.ordinal = (turn1.at(-1)!.ordinal as number) + 1;
  f.item("2026-11-05T10:00:00.900Z", {
    type: "message",
    role: "developer",
    content: [{ type: "input_text", text: "<collaboration_mode>lab</collaboration_mode>" }],
    id: "msg_fdev",
  })
    .event("2026-11-05T10:00:01.000Z", { type: "task_started", turn_id: "turn-f1" })
    .user(
      "2026-11-05T10:00:01.100Z",
      // At the place of its parent's next prompt, which has no id either.
      "# Context from my IDE setup:\n\n## Active file: jam.md\n\n## My request for Codex:\nTry the jam in the lab",
    )
    .agent("2026-11-05T10:00:03.000Z", "Lab jam ready.", "msg_f2");
  write(root, CODEX.fork, "2026-11-05T10:00:00.000Z", f.lines, true);

  fs.writeFileSync(
    path.join(root, "session_index.jsonl"),
    [
      { id: M, thread_name: "Price the jams", updated_at: "2026-11-03T09:02:00Z" },
      { id: M, thread_name: "Price the jams and damsons", updated_at: "2026-11-04T08:01:00Z" },
    ]
      .map((l) => JSON.stringify(l))
      .join("\n") + "\n",
  );
}

/** A thread Codex began before it recorded each request's usage, in
 * `root`: its tokens in its counts, one a repeat, one an estimate of the
 * context, until a turn whose request Codex records, then counts, unless
 * not `updated`, where it is opened again the next day instead; a call the
 * user stopped, its output written half an hour later. */
export function makeCountsOnly(root: string, cwd: string, updated = true): string {
  const id = CODEX.counts;
  const count = (t: string, total: number, last: Rec | null) =>
    r.event(t, {
      type: "token_count",
      info: last && {
        total_token_usage: { total_tokens: total },
        last_token_usage: last,
        model_context_window: 258_400,
      },
    });
  const r = new Rollout(id).add("2026-05-04T08:00:00.000Z", "session_meta", meta(id, "2026-05-04T08:00:00.000Z", cwd));
  r.add("2026-05-04T08:00:01.000Z", "turn_context", { turn_id: "turn-1", cwd, model: "gpt-5.4", effort: "high" })
    .event("2026-05-04T08:00:01.000Z", { type: "task_started", turn_id: "turn-1" })
    .user("2026-05-04T08:00:01.100Z", "Weigh the damsons");
  count("2026-05-04T08:00:01.200Z", 0, null);
  r.call("2026-05-04T08:00:05.000Z", "call_wait1", "exec_command", { cmd: "sleep 600" });
  count("2026-05-04T08:00:05.100Z", 3200, {
    input_tokens: 3000,
    cached_input_tokens: 1000,
    output_tokens: 200,
    reasoning_output_tokens: 120,
    total_tokens: 3200,
  });
  count("2026-05-04T08:00:05.200Z", 3200, {
    input_tokens: 3000,
    cached_input_tokens: 1000,
    output_tokens: 200,
    reasoning_output_tokens: 120,
    total_tokens: 3200,
  });
  r.output("2026-05-04T08:30:00.000Z", "call_wait1", "aborted by user after 2.5s")
    .event("2026-05-04T08:30:00.100Z", { type: "turn_aborted", turn_id: "turn-1" })
    .add("2026-05-04T08:31:00.000Z", "turn_context", { turn_id: "turn-2", cwd, model: "gpt-5.5" })
    .event("2026-05-04T08:31:00.000Z", { type: "task_started", turn_id: "turn-2" })
    .user("2026-05-04T08:31:00.100Z", "And the plums");
  count("2026-05-04T08:31:09.000Z", 304_200, {
    input_tokens: 300_000,
    cached_input_tokens: 290_000,
    output_tokens: 1000,
    reasoning_output_tokens: 0,
    total_tokens: 301_000,
  });
  r.agent("2026-05-04T08:31:10.000Z", "Plums weighed.");
  count("2026-05-04T08:31:10.100Z", 310_000, {
    input_tokens: 0,
    cached_input_tokens: 0,
    output_tokens: 0,
    reasoning_output_tokens: 0,
    total_tokens: 0,
  });
  r.event("2026-05-04T08:31:10.200Z", { type: "task_complete", turn_id: "turn-2" });
  if (!updated) {
    // The thread opened again the next day: a count, no request.
    count("2026-05-05T09:00:00.000Z", 310_000, null);
    count("2026-05-05T09:00:00.100Z", 310_000, {
      input_tokens: 0,
      cached_input_tokens: 0,
      output_tokens: 0,
      reasoning_output_tokens: 0,
      total_tokens: 0,
    });
    write(root, id, "2026-05-04T08:00:00.000Z", r.lines, true);
    return id;
  }
  // Codex updated: it records each request's usage, then counts it.
  r.add("2026-05-04T08:40:00.000Z", "turn_context", { turn_id: "turn-3", cwd, model: "gpt-5.5" })
    .event("2026-05-04T08:40:00.000Z", { type: "task_started", turn_id: "turn-3" })
    .user("2026-05-04T08:40:00.100Z", "And the pears")
    .add("2026-05-04T08:40:04.000Z", "token_usage_record", {
      response_id: "resp_pears",
      turn_id: "turn-3",
      model: "gpt-5.5",
      usage: { input_tokens: 400, cached_input_tokens: 0, output_tokens: 50, reasoning_output_tokens: 10 },
    });
  const pears = {
    input_tokens: 400,
    cached_input_tokens: 0,
    output_tokens: 50,
    reasoning_output_tokens: 10,
    total_tokens: 450,
  };
  count("2026-05-04T08:40:04.100Z", 310_450, pears);
  r.event("2026-05-04T08:40:05.000Z", { type: "task_complete", turn_id: "turn-3" });
  write(root, id, "2026-05-04T08:00:00.000Z", r.lines, true);
  return id;
}
