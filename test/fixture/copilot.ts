// Copilot sessions as the Copilot agent writes them, for the tests: events,
// one JSON object a line, in <copilot home>/session-state/<id>/events.jsonl,
// with workspace.yaml beside them; an older CLI's in <id>.jsonl.
import fs from "node:fs";
import path from "node:path";
import "./no-store.ts";

type Rec = Record<string, unknown>;

export const COPILOT = {
  /** A session of VS Code's agent host, with a subagent. */
  main: "7c0b1001-0000-4000-8000-000000000001",
  /** Its subagent, as Copilot names it. */
  sub: "explore-c0b1-1",
  /** A session an older CLI wrote, which counts no tokens. */
  old: "7c0b1002-0000-4000-8000-000000000002",
};

/** A session's events, each with its time, id and the event before it. */
export class Events {
  readonly lines: Rec[] = [];
  private n = 0;
  add(t: string, type: string, data: Rec, more: Rec = {}): this {
    const id = `ev-${++this.n}`;
    this.lines.push({ type, data, id, timestamp: t, parentId: this.n > 1 ? `ev-${this.n - 1}` : null, ...more });
    return this;
  }
  /** What a subagent did at `t`, which Copilot wrote in the file later. */
  sub(t: string, agent: string, call: string, type: string, data: Rec): this {
    return this.add(
      new Date(Date.parse(t) + 2000).toISOString(),
      type,
      { ...data, parentToolCallId: call },
      { agentId: agent, occurredAt: t },
    );
  }
  user(t: string, interaction: string, content: string, more: Rec = {}): this {
    return this.add(t, "user.message", {
      content,
      transformedContent: `<reminder>Today is a day.</reminder>\n${content}`,
      messageId: `um-${this.n + 1}`,
      source: "user",
      interactionId: interaction,
      ...more,
    });
  }
  usage(t: string, apiCallId: string, model: string, input: number, output: number, cacheRead: number, more: Rec = {}) {
    return this.add(
      t,
      "session.usage_record",
      { usage: { apiCallId, model, inputTokens: input, outputTokens: output, cacheReadTokens: cacheRead, ...more } },
      more.agentId ? { agentId: more.agentId } : {},
    );
  }
}

/** A call as an agent's message asks for it. */
const ask = (toolCallId: string, name: string, args: Rec, more: Rec = {}): Rec => ({
  toolCallId,
  name,
  arguments: args,
  type: "function",
  ...more,
});

/** Writes a session's events, and its workspace.yaml where given; last
 * changed when its last event was written. */
function write(root: string, id: string, lines: Rec[], yaml: string | null): string {
  const dir = path.join(root, "session-state");
  let file: string;
  if (yaml === null) {
    fs.mkdirSync(dir, { recursive: true });
    file = path.join(dir, `${id}.jsonl`);
  } else {
    fs.mkdirSync(path.join(dir, id), { recursive: true });
    file = path.join(dir, id, "events.jsonl");
    fs.writeFileSync(path.join(dir, id, "workspace.yaml"), yaml);
  }
  fs.writeFileSync(file, lines.map((l) => (typeof l === "string" ? l : JSON.stringify(l))).join("\n") + "\n");
  const at = new Date(lines.at(-1)!.timestamp as string);
  fs.utimesSync(file, at, at);
  return file;
}

/** Copilot's sessions on a machine whose projects are under `work`, kept in
 * `root`: one in shop, with a subagent and a compaction, and an older one in
 * lab. */
export function makeCopilot(root: string, work: string): void {
  const shop = path.join(work, "shop"),
    lab = path.join(work, "lab");
  const M = COPILOT.main,
    SUB = COPILOT.sub;
  const e = new Events()
    .add("2026-11-04T09:30:00.000Z", "session.start", {
      sessionId: M,
      version: 1,
      producer: "copilot-agent",
      copilotVersion: "1.0.111-0",
      startTime: "2026-11-04T09:30:00.000Z",
      selectedModel: "gpt-6-luna",
      reasoningEffort: "medium",
      context: { cwd: shop, gitRoot: shop, branch: "main" },
    })
    .add("2026-11-04T09:30:00.500Z", "hook.start", { hookType: "sessionStart" })
    .user("2026-11-04T09:30:01.000Z", "int-1", "Add the pear jam to the price list")
    .add("2026-11-04T09:30:01.100Z", "assistant.turn_start", { turnId: "0" })
    .add(
      "2026-11-04T09:30:01.200Z",
      "assistant.message_delta",
      { messageId: "am-1", deltaContent: "I will" },
      { ephemeral: true },
    )
    // Copilot writes a request's tokens before the message it answered.
    .usage("2026-11-04T09:30:02.900Z", "req-1", "gpt-6-luna", 12000, 300, 8000, { reasoningTokens: 100 })
    .add("2026-11-04T09:30:03.000Z", "assistant.message", {
      messageId: "am-1",
      content: "I will read the list first.",
      toolRequests: [
        ask("call_view1", "view", { path: "prices.md" }),
        ask("call_bash1", "bash", { command: "git log --oneline -1", description: "Last commit" }),
      ],
      interactionId: "int-1",
      apiCallId: "req-1",
    })
    .add("2026-11-04T09:30:03.200Z", "tool.execution_start", {
      toolCallId: "call_view1",
      toolName: "view",
      arguments: { path: "prices.md" },
    })
    .add("2026-11-04T09:30:03.500Z", "tool.execution_complete", {
      toolCallId: "call_view1",
      success: true,
      result: { content: "- tea: 3\n- total: 3" },
    })
    .add("2026-11-04T09:30:04.000Z", "tool.execution_complete", {
      toolCallId: "call_bash1",
      success: true,
      result: { content: "fatal: no commit" },
      shellExecution: { exitCode: 128 },
    })
    .usage("2026-11-04T09:30:04.900Z", "req-2", "gpt-6-luna", 13000, 120, 12000)
    .add("2026-11-04T09:30:05.000Z", "assistant.message", {
      messageId: "am-2",
      content: "",
      toolRequests: [
        ask("call_task1", "task", {
          description: "Check the prices",
          prompt: "Check that each price in prices.md is a number",
          agent_type: "explore",
        }),
      ],
      interactionId: "int-1",
      apiCallId: "req-2",
    })
    .add(
      "2026-11-04T09:30:06.000Z",
      "subagent.started",
      { toolCallId: "call_task1", agentName: "explore", agentDisplayName: "Explore", model: "claude-sonnet-5" },
      { agentId: SUB },
    )
    // Copilot shows a subagent's requests' tokens as they come, and keeps
    // them out of the file: its end says how many it spent.
    .sub("2026-11-04T09:30:07.000Z", SUB, "call_task1", "assistant.message", {
      messageId: "am-s1",
      content: "",
      toolRequests: [ask("call_grep1", "grep", { pattern: "[0-9]", path: "prices.md" })],
      apiCallId: "req-s1",
    })
    .sub("2026-11-04T09:30:08.000Z", SUB, "call_task1", "tool.execution_complete", {
      toolCallId: "call_grep1",
      success: true,
      result: { content: "prices.md:1:- tea: 3" },
    })
    .sub("2026-11-04T09:30:09.000Z", SUB, "call_task1", "assistant.message", {
      messageId: "am-s2",
      content: "Each price is a number.",
      apiCallId: "req-s2",
    })
    .add(
      "2026-11-04T09:30:12.000Z",
      "subagent.completed",
      { toolCallId: "call_task1", agentName: "explore", totalToolCalls: 1, totalTokens: 7100, durationMs: 6000 },
      { agentId: SUB },
    )
    .add("2026-11-04T09:30:12.100Z", "tool.execution_complete", {
      toolCallId: "call_task1",
      success: true,
      result: { content: "Each price is a number." },
    })
    .add("2026-11-04T09:30:13.000Z", "assistant.message", {
      messageId: "am-3",
      content: "",
      toolRequests: [
        ask("call_mcp1", "pharo-class_get", { name: "Jam" }, { mcpServerName: "pharo", mcpToolName: "class_get" }),
      ],
      interactionId: "int-1",
      apiCallId: "req-3",
    })
    .add("2026-11-04T09:30:13.500Z", "tool.execution_complete", {
      toolCallId: "call_mcp1",
      success: false,
      error: { message: "no class Jam" },
    })
    .add("2026-11-04T09:30:14.000Z", "assistant.message", {
      messageId: "am-4",
      content: "",
      toolRequests: [
        ask("call_edit1", "edit", { path: "prices.md", old_str: "- total: 3", new_str: "- pear jam: 5\n- total: 8" }),
      ],
      interactionId: "int-1",
      apiCallId: "req-4",
    })
    .add("2026-11-04T09:30:14.500Z", "tool.execution_complete", {
      toolCallId: "call_edit1",
      success: true,
      result: { content: "Edited prices.md" },
    })
    .usage("2026-11-04T09:30:14.900Z", "req-5", "gpt-6-luna", 14000, 40, 13000)
    .add("2026-11-04T09:30:15.000Z", "assistant.message", {
      messageId: "am-5",
      content: "The pear jam is on the list.",
      interactionId: "int-1",
      apiCallId: "req-5",
    })
    // A message sent to steer the agent as it works stays in its turn.
    .user("2026-11-04T09:30:15.200Z", "int-1", "Keep the total right", { delivery: "steering" })
    .user("2026-11-04T09:31:00.000Z", "int-2", "Make the list shorter")
    .add("2026-11-04T09:31:02.000Z", "session.compaction_start", {})
    .add("2026-11-04T09:31:05.000Z", "session.compaction_complete", {
      success: true,
      compactionAttemptId: "cmp-1",
      trigger: "threshold",
      preCompactionTokens: 42000,
      summaryContent: "The pear jam was added to the price list.",
      compactionTokensUsed: { inputTokens: 42000, outputTokens: 500, cacheReadTokens: 0, model: "gpt-6-luna" },
      requestId: "gh-cmp-1",
      serviceRequestId: "svc-cmp-1",
    })
    .add("2026-11-04T09:31:06.000Z", "abort", { reason: "user initiated" })
    // A checkpoint's copy of a message is not said again.
    .user("2026-11-04T09:31:07.000Z", "int-2", "Make the list shorter")
    .add("2026-11-04T09:31:08.000Z", "session.title_changed", { title: "Pear jam on the list" });
  // The copy above, marked as a checkpoint's.
  e.lines.at(-2)!.checkpoint = true;
  write(
    root,
    M,
    e.lines,
    [
      `id: ${M}`,
      `cwd: ${shop}`,
      `git_root: ${shop}`,
      "branch: main",
      "client_name: vscode-agent-host",
      "name: Pear jam",
      "user_named: false",
      "created_at: 2026-11-04T09:30:00.000Z",
      "updated_at: 2026-11-04T09:31:08.000Z",
      "",
    ].join("\n"),
  );

  const O = COPILOT.old;
  const old = new Events()
    .add("2026-11-04T16:00:00.000Z", "session.start", {
      sessionId: O,
      version: 1,
      copilotVersion: "0.0.330",
      startTime: "2026-11-04T16:00:00.000Z",
      selectedModel: "gpt-5.5",
      context: { cwd: lab },
    })
    .add("2026-11-04T16:00:01.000Z", "user.message", { content: "Which parser is loaded?", source: "user" })
    .add("2026-11-04T16:00:04.000Z", "assistant.message", {
      messageId: "om-1",
      content: "The parser of the lab.",
      toolRequests: [],
    });
  write(root, O, old.lines, null);
  // A session's folder before its first event, which holds no session yet.
  fs.mkdirSync(path.join(root, "session-state", "7c0b1003-0000-4000-8000-000000000003"), { recursive: true });
}
