// Copilot's sessions, read through the same boundary as Claude Code's: found
// from their folders, read into the same records, and answered by the same
// commands.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, describe, test } from "node:test";
import { resolve, search, sessions, show } from "../lib/access.ts";
import type { Missing, OutlineAnswer, ResolveAnswer, SearchAnswer, SessionsAnswer, TurnAnswer } from "../lib/access.ts";
import { kindOf, KINDS } from "../lib/calls.ts";
import { narrowed, stored } from "../lib/discovery.ts";
import { touchesOf } from "../lib/files.ts";
import { copilot, forgetScans } from "../lib/hosts/copilot.ts";
import type {
  CallRecord,
  CompactionRecord,
  MessageRecord,
  ResultRecord,
  SessionSource,
  SourceRecord,
  TurnRecord,
  UsageRecord,
} from "../lib/sources.ts";
import { cost } from "../lib/spend.ts";
import { CACHE_ENV } from "../lib/store.ts";
import type { CostAnswer, CostRow } from "../lib/spend.ts";
import { calls } from "../lib/work.ts";
import type { CallsAnswer } from "../lib/work.ts";
import { COPILOT, Events, makeCopilot } from "./fixture/copilot.ts";

process.env.TZ = "Europe/Paris";
const { main: M, sub: SUB, old: OLD } = COPILOT;
const HOMES = ["HOME", "USERPROFILE", "CLAUDE_CONFIG_DIR", "CODEX_HOME", "COPILOT_HOME"] as const;
const saved = Object.fromEntries(HOMES.map((k) => [k, process.env[k]]));
let tmp: string, shop: string, lab: string;

before(() => {
  tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "timeline-copilot-")));
  const work = path.join(tmp, "work");
  shop = path.join(work, "shop");
  lab = path.join(work, "lab");
  fs.mkdirSync(shop, { recursive: true });
  fs.mkdirSync(lab, { recursive: true });
  // This machine has Copilot's sessions alone.
  Object.assign(process.env, {
    HOME: tmp,
    USERPROFILE: tmp,
    CLAUDE_CONFIG_DIR: path.join(tmp, "claude"),
    CODEX_HOME: path.join(tmp, "codex"),
    COPILOT_HOME: path.join(tmp, "copilot"),
  });
  makeCopilot(process.env.COPILOT_HOME!, work);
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

/** The records of the sessions `ids`, as read. */
function records(ids: string[], select?: Parameters<typeof copilot.read>[2]) {
  const out: SourceRecord[] = [];
  const got = copilot.read(
    copilot.discover().filter((s) => ids.includes(s.id)),
    (r) => out.push(r),
    select,
  );
  return { out, got };
}
const of = <T extends SourceRecord["type"]>(out: SourceRecord[], type: T) =>
  out.filter((r): r is Extract<SourceRecord, { type: T }> => r.type === type);

describe("Copilot's sessions", () => {
  test("are found in their folders, each with the subagents its events name", () => {
    const all = copilot.discover();
    assert.deepEqual(
      all.map((s) => [s.id, s.subagents.map((p) => p.id), s.format.version, path.basename(s.locator)]),
      [
        [OLD, [], "0.0.330", `${OLD}.jsonl`],
        [M, [SUB], "1.0.111-0", "events.jsonl"],
      ],
    );
    // A subagent's events are in its session's file.
    assert.equal(all[1].subagents[0].locator, all[1].locator);
    assert.deepEqual(
      all.map((s) => [copilot.projectOf(s), copilot.mayHaveStartedIn(s, shop), copilot.mayBelongTo(s, "SHOP")]),
      [
        ["lab", false, false],
        ["shop", true, true],
      ],
    );
    // An older Copilot counts no tokens, and this one kept its subagent's
    // to itself: neither's cost is known.
    assert.deepEqual(
      all.map((s) => copilot.covers(s).includes("usage")),
      [false, false],
    );
    assert.deepEqual(copilot.inputs!(all[1]).files, [path.join(path.dirname(all[1].locator), "workspace.yaml")]);
  });

  test("are read as turns, prompts, calls and their results, with the session's place and client", () => {
    const { out, got } = records([M]);
    const s = got.sessions.get(M)!;
    assert.deepEqual(
      [s.cwd, s.client, s.version, s.title, s.project],
      [shop, "vscode-agent-host", "1.0.111-0", "Pear jam on the list", "shop"],
    );
    assert.deepEqual(
      of(out, "turn").map((r: TurnRecord) => [r.id, r.inferred]),
      [
        ["int-1", false],
        ["int-2", false],
      ],
    );
    assert.deepEqual(
      of(out, "message").map((r: MessageRecord) => [r.agent, r.kind, r.turn, r.queued, r.text]),
      [
        ["", "human", "int-1", false, "Add the pear jam to the price list"],
        ["", "text", "int-1", false, "I will read the list first."],
        // What the task call asked, told to the subagent, in its turn.
        [SUB, "task", "int-1", false, "Check that each price in prices.md is a number"],
        [SUB, "text", "int-1", false, "Each price is a number."],
        ["", "text", "int-1", false, "The pear jam is on the list."],
        // A message that steers the agent as it works is in its turn.
        ["", "human", "int-1", true, "Keep the total right"],
        ["", "human", "int-2", false, "Make the list shorter"],
        ["", "summary", "int-2", false, "The pear jam was added to the price list."],
        ["", "interruption", "int-2", false, "Aborted: user initiated"],
      ],
    );
    assert.deepEqual(
      of(out, "call").map((r: CallRecord) => [r.id, r.agent, r.name, r.message, r.branch]),
      [
        ["call_view1", "", "view", "am-1", "main"],
        ["call_bash1", "", "bash", "am-1", "main"],
        ["call_task1", "", "task", "am-2", "main"],
        ["call_grep1", SUB, "grep", "am-s1", "main"],
        ["call_mcp1", "", "mcp__pharo__class_get", "am-3", "main"],
        ["call_edit1", "", "edit", "am-4", "main"],
      ],
    );
    // A failed command's exit code, and a failed tool, say so; the task's
    // result names the subagent it started.
    assert.deepEqual(
      of(out, "result").map((r: ResultRecord) => [r.call, r.tool, r.outcome, r.subagent]),
      [
        ["call_view1", "view", "ok", null],
        ["call_bash1", "bash", "error", null],
        ["call_grep1", "grep", "ok", null],
        ["call_task1", "task", "ok", SUB],
        ["call_mcp1", "mcp__pharo__class_get", "error", null],
        ["call_edit1", "edit", "ok", null],
      ],
    );
    // A subagent's event, written later, is placed when it happened.
    const grep = of(out, "call").find((r) => r.id === "call_grep1")!;
    assert.equal(grep.t, Date.parse("2026-11-04T09:30:07Z") / 1000);
  });

  test("count each request's tokens, the cache's apart, with its model and effort", () => {
    const { out } = records([M]);
    assert.deepEqual(
      of(out, "usage").map((r: UsageRecord) => [
        r.agent,
        r.response?.startsWith("counted:") ? "counted" : r.response,
        r.model,
        r.input,
        r.output,
        r.cacheRead,
        r.cacheWrite,
        r.reasoning,
        r.effort,
      ]),
      [
        ["", "req-1", "gpt-6-luna", 4000, 300, 8000, 0, 100, "medium"],
        ["", "req-2", "gpt-6-luna", 1000, 120, 12000, 0, 0, "medium"],
        ["", "req-5", "gpt-6-luna", 1000, 40, 13000, 0, 0, "medium"],
        // The compaction's own request, by the id Copilot's service gave it.
        ["", "svc-cmp-1", "gpt-6-luna", 42000, 500, 0, 0, 0, "medium"],
      ],
    );
    const [compaction] = of(out, "compaction") as CompactionRecord[];
    assert.deepEqual(
      [compaction.id, compaction.manual, compaction.tokensBefore, compaction.request],
      ["cmp-1", false, 42000, "svc-cmp-1"],
    );
  });

  test("count a compaction's request once, where a usage record counts it too", () => {
    const id = "7c0b1008-0000-4000-8000-000000000008";
    const e = new Events()
      .add("2026-11-06T10:00:00.000Z", "session.start", { sessionId: id, context: { cwd: shop } })
      .user("2026-11-06T10:00:01.000Z", "int-8", "Go on", {})
      .usage("2026-11-06T10:00:02.000Z", "req-c", "gpt-6-luna", 30000, 400, 0, { serviceRequestId: "svc-c" })
      .add("2026-11-06T10:00:03.000Z", "session.compaction_complete", {
        success: true,
        compactionAttemptId: "cmp-8",
        customInstructions: "Keep the prices",
        preCompactionTokens: 30000,
        compactionTokensUsed: { inputTokens: 30000, outputTokens: 400, cacheReadTokens: 0, model: "gpt-6-luna" },
        serviceRequestId: "svc-c",
      });
    const dir = path.join(tmp, "compacted", "session-state", id);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "events.jsonl"), e.lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
    const out: SourceRecord[] = [];
    copilot.read(copilot.discover(path.join(tmp, "compacted")), (r) => out.push(r));
    assert.deepEqual(
      of(out, "usage").map((r) => [r.response, r.input + r.cacheRead, r.output]),
      [["req-c", 30000, 400]],
    );
    // Asked for with words of focus, it names the request its record counts.
    assert.deepEqual(
      of(out, "compaction").map((r) => [r.request, r.manual]),
      [["req-c", true]],
    );
  });

  test("count a session's usage whole only where each subagent that spent tokens has its own", () => {
    const id = "7c0b1007-0000-4000-8000-000000000007";
    const root = path.join(tmp, "spent");
    const file = path.join(root, "session-state", id, "events.jsonl");
    const e = new Events()
      .add("2026-11-06T11:00:00.000Z", "session.start", { sessionId: id, context: { cwd: shop } })
      .user("2026-11-06T11:00:01.000Z", "int-7", "Look around")
      .usage("2026-11-06T11:00:02.000Z", "req-m", "gpt-6-luna", 1000, 10, 0)
      .add("2026-11-06T11:00:03.000Z", "subagent.started", { toolCallId: "call_a" }, { agentId: "a-1" })
      .usage("2026-11-06T11:00:04.000Z", "req-a", "gpt-6-luna", 500, 5, 0, { agentId: "a-1" })
      // Its end, an event of the agent that called it, names it by that call.
      .add("2026-11-06T11:00:05.000Z", "subagent.completed", { toolCallId: "call_a", totalTokens: 505 })
      // A subagent that spent nothing needs no record.
      .add("2026-11-06T11:00:06.000Z", "subagent.started", { toolCallId: "call_b" }, { agentId: "b-1" })
      .add("2026-11-06T11:00:07.000Z", "subagent.failed", { toolCallId: "call_b", totalTokens: 0 }, { agentId: "b-1" });
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const write = () => fs.writeFileSync(file, e.lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
    const covered = () => copilot.covers(copilot.discover(root)[0]).includes("usage");
    write();
    assert.equal(covered(), true);
    // One whose requests' tokens the file does not hold.
    e.add("2026-11-06T11:00:08.000Z", "subagent.started", { toolCallId: "call_c" }, { agentId: "c-1" }).add(
      "2026-11-06T11:00:09.000Z",
      "subagent.failed",
      { toolCallId: "call_c", totalTokens: 900 },
      { agentId: "c-1" },
    );
    write();
    assert.equal(covered(), false);
  });

  test("give a subagent given more work in a later turn that turn", () => {
    const id = "7c0b1008-0000-4000-8000-000000000008";
    const root = path.join(tmp, "retasked");
    const file = path.join(root, "session-state", id, "events.jsonl");
    const task = (t: string, msg: string, call: string, interaction: string, prompt: string) =>
      [
        t,
        "assistant.message",
        {
          messageId: msg,
          content: "",
          toolRequests: [{ toolCallId: call, name: "task", arguments: { prompt }, type: "function" }],
          interactionId: interaction,
        },
      ] as const;
    const grep = (t: string, msg: string, call: string): Record<string, unknown> => ({
      messageId: msg,
      content: "",
      toolRequests: [{ toolCallId: call, name: "grep", arguments: { pattern: t }, type: "function" }],
    });
    const e = new Events()
      .add("2026-11-06T13:00:00.000Z", "session.start", { sessionId: id, context: { cwd: shop } })
      .user("2026-11-06T13:00:01.000Z", "int-8", "Read the parser")
      .add("2026-11-06T13:00:01.100Z", "assistant.turn_start", { turnId: "0" })
      .add(...task("2026-11-06T13:00:02.000Z", "am-1", "call_t1", "int-8", "Read the parser"))
      .add("2026-11-06T13:00:03.000Z", "subagent.started", { toolCallId: "call_t1" }, { agentId: "a-1" })
      .sub("2026-11-06T13:00:04.000Z", "a-1", "call_t1", "assistant.message", grep("parser", "am-s1", "call_g1"))
      .user("2026-11-06T13:05:00.000Z", "int-9", "Now the lexer")
      .add("2026-11-06T13:05:00.100Z", "assistant.turn_start", { turnId: "1" })
      .add(...task("2026-11-06T13:05:01.000Z", "am-2", "call_t2", "int-9", "Read the lexer"))
      .add("2026-11-06T13:05:02.000Z", "subagent.started", { toolCallId: "call_t2" }, { agentId: "a-1" })
      .sub("2026-11-06T13:05:03.000Z", "a-1", "call_t2", "assistant.message", grep("lexer", "am-s2", "call_g2"))
      // The first task's last events, written after the second start: its
      // task as the subagent was told it, and a call.
      .sub("2026-11-06T13:00:03.500Z", "a-1", "call_t1", "user.message", {
        messageId: "um-s1",
        content: "Read the parser",
      })
      .sub("2026-11-06T13:00:05.000Z", "a-1", "call_t1", "assistant.message", grep("tokens", "am-s3", "call_g3"))
      .sub("2026-11-06T13:05:02.500Z", "a-1", "call_t2", "user.message", {
        messageId: "um-s2",
        content: "Read the lexer",
      })
      // A message of the second task that says the first's words again.
      .sub("2026-11-06T13:05:04.000Z", "a-1", "call_t2", "user.message", {
        messageId: "um-s4",
        content: "Read the parser",
      })
      // Each task's words once more, once its copy is read: no copies.
      .sub("2026-11-06T13:05:05.000Z", "a-1", "call_t1", "user.message", {
        messageId: "um-s5",
        content: "Read the lexer",
      })
      .add(
        "2026-11-06T13:05:06.000Z",
        "user.message",
        { messageId: "um-s6", content: "Read the parser" },
        { agentId: "a-1" },
      );
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, e.lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
    const out: SourceRecord[] = [];
    copilot.read(copilot.discover(root), (r) => out.push(r));
    const turnOf = (call: string) => of(out, "call").find((r) => r.id === call)?.turn;
    assert.deepEqual(["call_g1", "call_g2", "call_g3"].map(turnOf), ["call_t1", "call_t2", "call_t1"].map(turnOf));
    assert.notEqual(turnOf("call_t1"), turnOf("call_t2"));
    // Each task is told once, in its turn, and later messages too.
    const told = of(out, "message").filter((r) => r.agent === "a-1" && r.role === "user");
    assert.deepEqual(
      told.map((r) => [r.text, r.turn]),
      [
        ["Read the parser", turnOf("call_t1")],
        ["Read the lexer", turnOf("call_t2")],
        ["Read the parser", turnOf("call_t2")],
        ["Read the lexer", turnOf("call_t1")],
        ["Read the parser", turnOf("call_t2")],
      ],
    );
    // A read that parses only the first task's late call, and a message
    // under no call, places them alike, though it skips the calls that
    // started the subagent.
    const some: SourceRecord[] = [];
    const words = () => (line: Buffer) => line.includes("tokens") || line.includes("um-s6");
    copilot.read(copilot.discover(root), (r) => some.push(r), words);
    const placed = (rs: SourceRecord[]) =>
      [...of(rs, "call"), ...of(rs, "message")]
        .filter((r) => r.id === "call_g3" || r.id === "um-s6")
        .map((r) => [r.id, r.turn]);
    assert.deepEqual(placed(some), [
      ["call_g3", turnOf("call_t1")],
      ["um-s6", turnOf("call_t2")],
    ]);
  });

  test("read a subagent's records alike whatever the selection, and tell each task once", () => {
    const at = (n: number, s: number) =>
      new Date(Date.parse("2026-11-06T13:00:00.000Z") + n * 300000 + s * 1000).toISOString();
    const ask = (call: string, prompt: string, interactionId?: string) => ({
      messageId: `am-${call}`,
      content: "Asking",
      toolRequests: [{ toolCallId: call, name: "task", arguments: { prompt }, type: "function" }],
      ...(interactionId && { interactionId }),
    });
    const grep = (messageId: string, call: string) => ({
      messageId,
      content: "",
      toolRequests: [{ toolCallId: call, name: "grep", arguments: { pattern: "zzz" }, type: "function" }],
    });
    const start = (call: string, agent = "a-1") => [{ toolCallId: call }, { agentId: agent }] as const;
    const first = (e: Events) =>
      e
        .user(at(1, 1), "int-1", "P1")
        .add(at(1, 2), "assistant.message", ask("c1", "Task A", "int-1"))
        .add(at(1, 3), "subagent.started", ...start("c1"));
    // What Copilot writes of subagents: a checkpoint's copies, a fork's
    // too; events forwarded after the next prompt, which name their call
    // or, as Copilot 2 writes them, none; a subagent's subagent, given more
    // work; its usage; a last line still being written.
    const shapes: Record<string, (e: Events) => Events> = {
      checkpoint: (e) =>
        first(e)
          .user(at(2, 1), "int-2", "P2")
          .add(at(2, 2), "assistant.message", ask("c2", "Task B", "int-2"))
          .add(at(2, 3), "subagent.started", ...start("c2"))
          .sub(at(2, 3.5), "a-1", "c2", "user.message", { messageId: "um-b", content: "Task B" })
          .add(at(2, 5), "assistant.message", ask("c2", "Task B", "int-2"), { checkpoint: true })
          .user(at(3, 1), "int-3", "P3")
          .sub(at(2, 6), "a-1", "c2", "assistant.message", grep("am-s3", "g3")),
      agentOnly: (e) =>
        first(e)
          .add(at(1, 4), "user.message", { messageId: "um-a", content: "Task A" }, { agentId: "a-1" })
          .user(at(2, 1), "int-2", "P2")
          .add(at(2, 2), "assistant.message", grep("am-s1", "g1"), { agentId: "a-1", occurredAt: at(1, 5) }),
      nested: (e) =>
        first(e)
          .user(at(2, 1), "int-2", "P2")
          .sub(at(1, 4), "a-1", "c1", "assistant.message", ask("c3", "Task N"))
          .add(at(1, 5), "subagent.started", ...start("c3", "a-2"))
          .sub(at(1, 6), "a-1", "c1", "assistant.message", ask("c4", "Task M"))
          .add(at(1, 7), "subagent.started", ...start("c4", "a-2"))
          .sub(at(1, 8), "a-2", "c4", "assistant.message", grep("am-n", "gn")),
      usage: (e) =>
        first(e)
          .user(at(2, 1), "int-2", "P2")
          .usage(at(1, 5), "req-s", "gpt-6-luna", 100, 10, 0, { agentId: "a-1" })
          .add(at(2, 3), "session.compaction_complete", {
            success: true,
            compactionAttemptId: "cmp-s",
            preCompactionTokens: 100,
            compactionTokensUsed: { inputTokens: 100, outputTokens: 10, cacheReadTokens: 0, model: "gpt-6-luna" },
            serviceRequestId: "svc-s",
          }),
      // A request only a checkpoint copies, as a fork's file holds its
      // parent's, then the call's run.
      forked: (e) =>
        e
          .add(at(1, 0.5), "assistant.message", grep("am-x", "x"), { checkpoint: true })
          .user(at(1, 1), "int-1", "P1")
          .add(at(1, 2), "tool.execution_start", { toolCallId: "x", toolName: "grep", arguments: {} })
          .add(at(1, 3), "tool.execution_complete", { toolCallId: "x", success: true, result: { content: "zzz" } }),
      unterminated: (e) =>
        e
          .user(at(1, 1), "int-1", "P1")
          .add(at(1, 2), "assistant.message", ask("c1", "Task A", "int-1"))
          .user(at(2, 1), "int-2", "P2")
          .add(at(2, 2), "subagent.started", ...start("c1")),
      unterminatedParent: (e) =>
        e
          .user(at(1, 1), "int-1", "P1")
          .add(at(1, 2), "assistant.message", ask("c1", "Task A", "int-1"))
          .user(at(2, 1), "int-2", "P2")
          .add(at(1, 4), "assistant.message", { ...grep("am-o", "go"), parentToolCallId: "c1" }),
    };
    const selections: Record<string, Parameters<typeof copilot.read>[2]> = {
      none: () => false,
      subagents: () => (line) => line.includes('"agentId":"'),
      main: () => (line) => !line.includes('"agentId":"'),
      words: () => (line) => line.includes("zzz"),
    };
    const told: Record<string, [string | null, string | null | undefined][]> = {};
    for (const [name, shape] of Object.entries(shapes)) {
      const id = "7c0b100d-0000-4000-8000-00000000000d";
      const root = path.join(tmp, `selected-${name}`);
      const file = path.join(root, "session-state", id, "events.jsonl");
      const e = shape(new Events().add(at(0, 0), "session.start", { sessionId: id, context: { cwd: shop } }));
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(
        file,
        e.lines.map((l) => JSON.stringify(l)).join("\n") + (name.startsWith("unterminated") ? "" : "\n"),
      );
      const read = (select?: Parameters<typeof copilot.read>[2]) => {
        const out: SourceRecord[] = [];
        copilot.read(copilot.discover(root), (r) => out.push(r), select);
        return out;
      };
      const key = (r: SourceRecord) => `${r.type} ${r.line} ${"id" in r ? r.id : ""}`;
      const full = read();
      const whole = new Map(full.map((r) => [key(r), r]));
      const lines = fs.readFileSync(file).toString().split("\n");
      for (const [how, select] of Object.entries(selections)) {
        const some = read(select);
        // What a selection leaves gives no record: a call, a result or an
        // agent's words.
        const choice = select!(file);
        const left = some.filter(
          (r) =>
            (r.type === "call" || r.type === "result" || (r.type === "message" && r.role === "agent")) &&
            choice !== true &&
            (choice === false || !choice(Buffer.from(lines[r.line - 1]), "response")),
        );
        assert.deepEqual(left, [], `${name}, ${how}: left`);
        assert.deepEqual(
          some.map((r) => [key(r), r]),
          some.map((r) => [key(r), whole.get(key(r))]),
          `${name}, ${how}`,
        );
        // A subagent's task is told whatever the selection.
        const tasks = (rs: SourceRecord[]) => of(rs, "message").filter((r) => !!r.agent && r.role === "user");
        assert.ok(
          tasks(full).every((r) => tasks(some).some((s) => key(s) === key(r))),
          `${name}, ${how}: tasks`,
        );
      }
      const turnOf = (call: string) => of(full, "call").find((r) => r.id === call)?.turn;
      // A subagent's late event is in its start's turn, or in its call's
      // where it names one.
      const late = { checkpoint: "g3", agentOnly: "g1", nested: "gn", unterminatedParent: "go" }[name];
      if (late) assert.equal(turnOf(late), name === "checkpoint" ? "int-2" : "int-1", name);
      if (name === "forked")
        assert.deepEqual(
          of(full, "call").map((r) => [r.id, r.line, r.turn]),
          [["x", 4, "int-1"]],
        );
      if (name === "usage")
        assert.deepEqual(
          of(full, "usage").map((r) => [r.response, r.turn]),
          [
            ["req-s", "int-1"],
            ["svc-s", "int-2"],
          ],
        );
      told[name] = of(full, "message")
        .filter((r) => !!r.agent && r.role === "user")
        .map((r) => [r.text, r.turn]);
    }
    assert.deepEqual(told, {
      checkpoint: [
        ["Task A", "int-1"],
        ["Task B", "int-2"],
      ],
      agentOnly: [["Task A", "int-1"]],
      nested: [
        ["Task A", "int-1"],
        ["Task N", "int-1"],
        ["Task M", "int-1"],
      ],
      usage: [["Task A", "int-1"]],
      forked: [],
      unterminated: [["Task A", "int-1"]],
      unterminatedParent: [],
    });
  });

  test("count once each line a selective read leaves, which does not move the session's time", () => {
    const id = "7c0b100e-0000-4000-8000-00000000000e";
    const root = path.join(tmp, "left-lines");
    const file = path.join(root, "session-state", id, "events.jsonl");
    const ask = (call: string, more: Record<string, unknown> = {}) =>
      [
        "assistant.message",
        {
          messageId: `am-${call}`,
          content: "",
          toolRequests: [{ toolCallId: call, name: "task", arguments: { prompt: "Task" }, type: "function" }],
        },
        more,
      ] as const;
    const e = new Events()
      .add("2026-11-06T13:00:00.000Z", "session.start", { sessionId: id, context: { cwd: shop } })
      .user("2026-11-06T13:00:01.000Z", "int-1", "P1")
      .add("2026-11-06T13:00:02.000Z", ...ask("c1"))
      .add("2026-11-06T13:00:03.000Z", "subagent.started", { toolCallId: "c1" }, { agentId: "a-1" })
      // Left by a read that takes no response: untimed, a copy, later than
      // all else, and a subagent's not handed on.
      .add("2026-11-06T13:00:04.000Z", ...ask("c2", { timestamp: undefined }))
      .add("2026-11-06T13:00:05.000Z", ...ask("c3", { checkpoint: true }))
      .add("2026-11-06T13:09:00.000Z", ...ask("c4"))
      .sub("2026-11-06T13:00:06.000Z", "a-1", "c1", "assistant.message", ask("c5")[1]);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    // And one cut short.
    fs.writeFileSync(
      file,
      [...e.lines.map((l) => JSON.stringify(l)), '{"type":"assistant.message","data":{"messageId":"am-c'].join("\n") +
        "\n",
    );
    const sources = copilot.discover(root).map((s) => narrowed(s, null));
    const read = (select?: Parameters<typeof copilot.read>[2]) => {
      const got = copilot.read(sources, () => {}, select);
      const [cov] = got.coverage;
      const s = [...got.sessions.values()][0];
      return [cov.unwanted, cov.untimed, cov.malformed.count, cov.unread["assistant.message"] ?? 0, s.end];
    };
    const at = (s: number) => Date.parse(`2026-11-06T13:00:0${s}.000Z`) / 1000;
    // The six responses left are counted once each, as left; the session
    // ends at its last line taken.
    assert.deepEqual(
      read(() => false),
      [6, 0, 0, 0, at(1)],
    );
    // All but the latest taken: the subagent's is left as not handed on.
    assert.deepEqual(
      read(() => (line) => !line.includes('"c4"')),
      [2, 1, 1, 1, at(2)],
    );
  });

  test("give a subagent the place and model of its call, and a read narrowed to some subagents the full read's records of those", () => {
    const id = "7c0b100f-0000-4000-8000-00000000000f";
    const root = path.join(tmp, "narrowed");
    const file = path.join(root, "session-state", id, "events.jsonl");
    const at = (s: number) => new Date(Date.parse("2026-11-06T13:00:00.000Z") + s * 1000).toISOString();
    const ask = (call: string, name = "task") => ({
      messageId: `am-${call}`,
      content: "",
      toolRequests: [{ toolCallId: call, name, arguments: { prompt: "Task" }, type: "function" }],
    });
    const yard = path.join(path.dirname(shop), "yard");
    const work = (e: Events, s: number, agent: string, call: string) =>
      e
        .sub(at(s), agent, call, "assistant.message", ask(`g-${agent}`, "grep"))
        .usage(at(s), `req-${agent}`, "", 10, 1, 0, { agentId: agent });
    const e = new Events()
      .add(at(0), "session.start", {
        sessionId: id,
        copilotVersion: "1.0.0",
        context: { cwd: shop, branch: "main-br" },
        selectedModel: "gpt-6",
        reasoningEffort: "high",
      })
      .user(at(1), "int-1", "P1")
      // One with the main agent's place and model; one with the model and
      // effort its configuration names; its own subagent, with those.
      .add(at(2), "assistant.message", ask("c1"))
      .add(at(3), "subagent.started", { toolCallId: "c1" }, { agentId: "a-1" })
      .add(at(4), "assistant.message", ask("c2"))
      .add(at(5), "subagent.started", { toolCallId: "c2" }, { agentId: "a-2" })
      .add(at(5), "subagent.configured", { model: "gpt-6-two", reasoningEffort: "medium" }, { agentId: "a-2" })
      .sub(at(6), "a-2", "c2", "assistant.message", ask("c3"))
      .add(at(7), "subagent.started", { toolCallId: "c3" }, { agentId: "a-3" })
      // One whose configuration, written after its start, names another
      // model than its start.
      .add(at(8), "assistant.message", ask("c4"))
      .add(at(9), "subagent.started", { toolCallId: "c4", model: "gpt-6-start" }, { agentId: "a-4" })
      .add(at(10), "subagent.configured", { model: "gpt-6-conf", reasoningEffort: "low" }, { agentId: "a-4" })
      // One that switches models itself, which changes only its own, and
      // then starts one with those.
      .add(at(10), "session.model_change", { newModel: "gpt-6-fallback", reasoningEffort: "low" }, { agentId: "a-1" })
      .sub(at(10), "a-1", "c1", "assistant.message", ask("c7"))
      .add(at(10), "subagent.started", { toolCallId: "c7" }, { agentId: "a-7" })
      // The main agent moves and changes its model, and starts one there;
      // then the next prompt, and a resume elsewhere.
      .add(at(11), "session.context_changed", { cwd: yard, branch: "yb" })
      .add(at(12), "session.model_change", { newModel: "gpt-6-mini", reasoningEffort: null })
      .add(at(13), "assistant.message", ask("c5"))
      .add(at(14), "subagent.started", { toolCallId: "c5", model: "gpt-6-five" }, { agentId: "a-5" })
      .user(at(20), "int-2", "P2")
      .add(at(21), "session.resume", { context: { cwd: lab, branch: "" }, selectedModel: "gpt-6-r" })
      // A start written again, as a resume may.
      .add(at(21), "subagent.started", { toolCallId: "c2" }, { agentId: "a-2" })
      .add(at(22), "assistant.message", ask("g-main", "grep"))
      .usage(at(22), "req-main", "", 10, 1, 0);
    // Each subagent's work, forwarded after all that.
    for (const [s, agent, call] of [
      [15, "a-1", "c1"],
      [16, "a-2", "c2"],
      [17, "a-3", "c3"],
      [18, "a-4", "c4"],
      [19, "a-5", "c5"],
      [19, "a-7", "c7"],
    ] as const)
      work(e, s, agent, call);
    const write = () => fs.writeFileSync(file, e.lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
    fs.mkdirSync(path.dirname(file), { recursive: true });
    write();
    const read = (sources: SessionSource[], select?: Parameters<typeof copilot.read>[2]) => {
      const out: SourceRecord[] = [];
      copilot.read(sources, (r) => out.push(r), select);
      return out.map((r) => JSON.stringify(r));
    };
    const [src] = copilot.discover(root);
    const full = read([src]).map((r) => JSON.parse(r) as SourceRecord);
    const usage = new Map(of(full, "usage").map((r) => [r.response, r]));
    assert.deepEqual(
      of(full, "call")
        .filter((r) => r.name === "grep")
        .map((r) => {
          const u = usage.get(`req-${r.id!.slice(2)}`)!;
          return [r.id, r.turn, path.basename(r.cwd!), r.branch, u.model, u.effort ?? null];
        }),
      [
        ["g-main", "int-2", "lab", null, "gpt-6-r", null],
        ["g-a-1", "int-1", "shop", "main-br", "gpt-6-fallback", "low"],
        ["g-a-2", "int-1", "shop", "main-br", "gpt-6-two", "medium"],
        ["g-a-3", "int-1", "shop", "main-br", "gpt-6-two", "medium"],
        ["g-a-4", "int-1", "shop", "main-br", "gpt-6-conf", "low"],
        ["g-a-5", "int-1", "yard", "yb", "gpt-6-five", null],
        ["g-a-7", "int-1", "shop", "main-br", "gpt-6-fallback", "low"],
      ],
    );
    // Each subagent's task is told once.
    assert.deepEqual(
      of(full, "message")
        .filter((r) => r.agent && r.role === "user")
        .map((r) => [r.agent, r.turn]),
      ["a-1", "a-2", "a-3", "a-4", "a-7", "a-5"].map((a) => [a, "int-1"]),
    );
    // The session's version and folders are the main agent's.
    const info = copilot.read([src], () => {}).sessions.get(id)!;
    assert.deepEqual([info.version, [...info.cwds].map((c) => path.basename(c))], ["1.0.0", ["shop", "yard", "lab"]]);
    const listed = src.subagents.map((a) => a.id);
    for (const part of [null, ...src.subagents]) {
      const ours = full
        .filter((r) => r.agent === "" || r.agent === part?.id || !listed.includes(r.agent))
        .map((r) => JSON.stringify(r));
      assert.deepEqual(read([narrowed(src, part)]), ours, part?.id ?? "main");
      // And a selection of those.
      const some = read([narrowed(src, part)], () => (line) => line.includes('"grep"'));
      assert.deepEqual(
        some.filter((r) => !ours.includes(r)),
        [],
        part?.id ?? "main",
      );
    }
    // A subagent started since the session was found is read with all,
    // and left by a read narrowed to others.
    e.add(at(30), "assistant.message", ask("c6"))
      .add(at(31), "subagent.started", { toolCallId: "c6" }, { agentId: "a-6" })
      .sub(at(32), "a-6", "c6", "assistant.message", ask("g6", "grep"));
    write();
    const g6 = (s: SessionSource) =>
      read([s])
        .map((r) => JSON.parse(r) as SourceRecord)
        .filter((r) => r.type === "call" && r.id === "g6").length;
    assert.deepEqual([g6(src), g6(narrowed(src, src.subagents[0]))], [1, 0]);
  });

  test("place a subagent's records in a read that leaves its call, as the kept scan of its file tells", () => {
    const id = "7c0b1011-0000-4000-8000-000000000011";
    const root = path.join(tmp, "grown-older");
    const file = path.join(root, "session-state", id, "events.jsonl");
    const was = process.env[CACHE_ENV];
    const kept = path.join(tmp, "kept-older");
    process.env[CACHE_ENV] = kept;
    try {
      // The older format: a subagent named by its call, and no start.
      const e = new Events()
        .add("2026-11-06T13:00:00.000Z", "session.start", { sessionId: id, context: { cwd: shop } })
        .user("2026-11-06T13:00:01.000Z", "int-1", "P1")
        .add("2026-11-06T13:00:02.000Z", "assistant.message", {
          messageId: "am-c1",
          content: "",
          toolRequests: [{ toolCallId: "c1", name: "task", arguments: { prompt: "Task" }, type: "function" }],
        })
        .user("2026-11-06T13:05:00.000Z", "int-2", "P2")
        .add("2026-11-06T13:00:04.000Z", "assistant.message", {
          messageId: "am-o",
          content: "",
          toolRequests: [{ toolCallId: "go", name: "grep", arguments: { pattern: "zzz" }, type: "function" }],
          parentToolCallId: "c1",
        });
      const write = () => fs.writeFileSync(file, e.lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
      const go = () => {
        const out: SourceRecord[] = [];
        copilot.read(
          copilot.discover(root),
          (r) => out.push(r),
          () => (line) => line.includes("zzz"),
        );
        return of(out, "call").find((r) => r.id === "go")?.turn;
      };
      fs.mkdirSync(path.dirname(file), { recursive: true });
      write();
      // What a version of another format kept, unused for days, is deleted.
      fs.mkdirSync(kept, { recursive: true });
      const other = (name: string, days: number) => {
        fs.writeFileSync(path.join(kept, name), "{}");
        const t = Date.now() / 1000 - days * 86400;
        fs.utimesSync(path.join(kept, name), t, t);
      };
      other("copilot-scans.json", 4);
      other("copilot-scans-1.json", 1);
      other("copilot-scans.json.bak", 4);
      assert.equal(go(), "int-1");
      assert.deepEqual(fs.readdirSync(kept).sort(), [
        "copilot-scans-1.json",
        "copilot-scans-2.json",
        "copilot-scans.json.bak",
      ]);
      // The next command, after the file gained lines that name no call;
      // by then, the other format's file is unused for days.
      forgetScans();
      other("copilot-scans-1.json", 4);
      e.user("2026-11-06T13:10:00.000Z", "int-3", "P3");
      write();
      assert.equal(go(), "int-1");
      assert.deepEqual(fs.readdirSync(kept).sort(), ["copilot-scans-2.json", "copilot-scans.json.bak"]);
      // A kept scan that does not say is not taken.
      forgetScans();
      const scansFile = path.join(kept, "copilot-scans-2.json");
      const scans = JSON.parse(fs.readFileSync(scansFile, "utf8")) as {
        files: Record<string, Record<string, unknown>>;
      };
      for (const s of Object.values(scans.files)) delete s.parented;
      fs.writeFileSync(scansFile, JSON.stringify(scans));
      assert.equal(go(), "int-1");
    } finally {
      forgetScans();
      if (was === undefined) delete process.env[CACHE_ENV];
      else process.env[CACHE_ENV] = was;
    }
  });

  test("leave out what is no history: events shown as they happened, a checkpoint's copies", () => {
    const { got } = records([M]);
    const [cov] = got.coverage;
    assert.deepEqual([cov.malformed.count, cov.unknown, cov.untimed], [0, {}, 0]);
    assert.deepEqual(
      [cov.unread["assistant.message_delta"], cov.unread["user.message"], cov.unread["hook.start"]],
      [1, 1, 1],
    );
  });

  test("read an older Copilot's file, whose turns it does not name", () => {
    const { out, got } = records([OLD]);
    assert.deepEqual([got.sessions.get(OLD)!.cwd, got.sessions.get(OLD)!.client], [lab, null]);
    assert.deepEqual(
      out.map((r) => [r.type, "inferred" in r ? r.inferred : "kind" in r ? r.kind : null]),
      [
        ["turn", true],
        ["message", "human"],
        ["message", "text"],
      ],
    );
  });

  test("read the subagent alone where a read is given it alone", () => {
    const [src] = copilot.discover().filter((s) => s.id === M);
    const out: SourceRecord[] = [];
    copilot.read([narrowed(src, null)], (r) => out.push(r));
    assert.ok(out.length > 0 && out.every((r) => r.agent === ""));
    // The store, which keeps a session whole, gives no narrowed read.
    const was = process.env[CACHE_ENV];
    process.env[CACHE_ENV] = path.join(tmp, "kept-whole");
    try {
      assert.notEqual(stored(copilot, [src], null), null);
      assert.equal(stored(copilot, [narrowed(src, null)], null), null);
    } finally {
      forgetScans();
      if (was === undefined) delete process.env[CACHE_ENV];
      else process.env[CACHE_ENV] = was;
    }
  });

  test("say what a line's bytes hold of its calls, a superset of what a read finds", () => {
    const [src] = copilot.discover().filter((s) => s.id === M);
    const lines = fs.readFileSync(src.locator, "utf8").trimEnd().split("\n");
    const said = lines.flatMap((l) => copilot.lineCalls(Buffer.from(l), "response").calls.map((c) => c.id));
    const answered = lines.flatMap((l) => copilot.lineCalls(Buffer.from(l), "result").results);
    const { out } = records([M]);
    for (const r of of(out, "call")) assert.ok(said.includes(r.id), r.id ?? "");
    for (const r of of(out, "result")) assert.ok(answered.includes(r.call!), r.call ?? "");
    // A read of the results alone still names each one's tool.
    const only = records([M], () => (_line, holds) => holds === "result").out;
    assert.deepEqual(
      of(only, "result").map((r) => r.tool),
      ["view", "bash", "grep", "task", "mcp__pharo__class_get", "edit"],
    );
  });

  test("are scanned whole once, then only for what their files gained, between commands too", () => {
    const id = "7c0b1006-0000-4000-8000-000000000006";
    const root = path.join(tmp, "grown");
    const file = path.join(root, "session-state", id, "events.jsonl");
    const was = process.env[CACHE_ENV];
    process.env[CACHE_ENV] = path.join(tmp, "kept");
    const read: number[] = [];
    const readSync = fs.readSync;
    try {
      const e = new Events()
        .add("2026-11-06T12:00:00.000Z", "session.start", { sessionId: id, context: { cwd: shop } })
        .user("2026-11-06T12:00:01.000Z", "int-6", "Read it all ".repeat(2000))
        .add("2026-11-06T12:00:02.000Z", "subagent.started", { toolCallId: "call_a" }, { agentId: "a-1" });
      const write = () => fs.writeFileSync(file, e.lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
      const agents = () => copilot.discover(root)[0].subagents.map((a) => a.id);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      write();
      assert.deepEqual(agents(), ["a-1"]);
      // The next command, which has only what this one kept.
      forgetScans();
      const before = fs.statSync(file).size;
      e.add("2026-11-06T12:00:03.000Z", "subagent.started", { toolCallId: "call_b" }, { agentId: "b-1" });
      write();
      fs.readSync = ((fd: number, buf: NodeJS.ArrayBufferView, offset: number, length: number, position: number) => {
        read.push(position);
        return readSync(fd, buf, offset, length, position);
      }) as typeof fs.readSync;
      assert.deepEqual(agents(), ["a-1", "b-1"]);
      fs.readSync = readSync;
      // Its first line read whole is that of its first event; the rest in
      // one read, from the bytes before where the last scan ended that tell
      // the file only grew.
      assert.deepEqual(
        read.filter((p) => p > 0),
        [before - 4096],
      );
      // A file written anew is scanned whole.
      forgetScans();
      e.lines.splice(2, 1);
      write();
      assert.deepEqual(agents(), ["b-1"]);
      // And so is one written anew that is no shorter.
      forgetScans();
      e.lines.pop();
      e.add("2026-11-06T12:00:03.000Z", "subagent.started", { toolCallId: "call_d" }, { agentId: "d-1" });
      e.add("2026-11-06T12:00:04.000Z", "subagent.started", { toolCallId: "call_c" }, { agentId: "c-1" });
      write();
      assert.deepEqual(agents(), ["d-1", "c-1"]);
    } finally {
      fs.readSync = readSync;
      forgetScans();
      if (was === undefined) delete process.env[CACHE_ENV];
      else process.env[CACHE_ENV] = was;
    }
  });

  test("do not tell how a shell command ended where no exit code says it", () => {
    const id = "7c0b1010-0000-4000-8000-000000000010";
    const shell = (call: string, t: string, done: Record<string, unknown>) =>
      e
        .add(`2026-11-06T10:00:0${t}.000Z`, "tool.execution_start", {
          toolCallId: call,
          toolName: "bash",
          arguments: { command: "npm test" },
        })
        .add(`2026-11-06T10:00:0${t}.500Z`, "tool.execution_complete", { toolCallId: call, ...done });
    const e = new Events()
      .add("2026-11-06T10:00:00.000Z", "session.start", { sessionId: id, context: { cwd: shop } })
      .user("2026-11-06T10:00:01.000Z", "int-10", "Test it");
    shell("call_a", "2", { success: true, result: { content: "ok" }, shellExecution: { exitCode: 0 } });
    shell("call_b", "3", { success: true, result: { content: "still running" } });
    shell("call_c", "4", { success: true, result: { content: "not ok" }, shellExecution: { exitCode: 1 } });
    const dir = path.join(tmp, "runs", "session-state", id);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "events.jsonl"), e.lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
    const out: SourceRecord[] = [];
    copilot.read(copilot.discover(path.join(tmp, "runs")), (r) => out.push(r));
    assert.deepEqual(
      of(out, "result").map((r) => [r.call, r.outcome, r.untold ?? false]),
      [
        ["call_a", "ok", false],
        ["call_b", "ok", true],
        ["call_c", "error", false],
      ],
    );
  });

  test("an MCP call named by its execution alone is a call too", () => {
    const id = "7c0b1009-0000-4000-8000-000000000009";
    const e = new Events()
      .add("2026-11-06T09:00:00.000Z", "session.start", { sessionId: id, context: { cwd: shop } })
      .user("2026-11-06T09:00:01.000Z", "int-9", "Run the check")
      .add("2026-11-06T09:00:02.000Z", "tool.execution_start", {
        toolCallId: "call_x",
        toolName: "pharo-test_run",
        mcpServerName: "pharo",
        mcpToolName: "test_run",
        arguments: JSON.stringify({ package: "Jam" }),
      })
      .add("2026-11-06T09:00:03.000Z", "tool.execution_complete", { toolCallId: "call_x", success: true })
      .add("2026-11-06T09:00:04.000Z", "future.thing", {});
    const dir = path.join(tmp, "one", "session-state", id);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "events.jsonl"), e.lines.map((l) => JSON.stringify(l)).join("\n") + "\nnot json\n");
    const [src] = copilot.discover(path.join(tmp, "one"));
    const out: SourceRecord[] = [];
    const got = copilot.read([src], (r) => out.push(r));
    assert.deepEqual(
      of(out, "call").map((r) => [r.name, r.input, r.message]),
      [["mcp__pharo__test_run", { package: "Jam" }, null]],
    );
    assert.deepEqual(
      [got.coverage[0].unknown, got.coverage[0].malformed.count, copilot.covers(src).includes("usage")],
      [{ "future.thing": 1 }, 1, false],
    );
  });
});

describe("Copilot's tools", () => {
  test("are of the kinds of Claude Code's, and touch the files they name", () => {
    const kind = (name: string) => KINDS[kindOf(name)].n;
    assert.deepEqual(["bash", "view", "edit", "grep", "task", "web_fetch", "rename_chat"].map(kind), [
      "Shell",
      "Files",
      "Files",
      "Files",
      "Agents",
      "Web",
      "Other",
    ]);
    assert.deepEqual(
      touchesOf("view", { path: "prices.md" }, shop).map((t) => [t.touch, t.path]),
      [["read", path.join(shop, "prices.md")]],
    );
    assert.deepEqual(
      touchesOf("str_replace_editor", { command: "view", path: "/x/a.md" }, null).map((t) => t.touch),
      ["read"],
    );
    assert.deepEqual(
      touchesOf("str_replace_editor", { command: "str_replace", path: "/x/a.md" }, null).map((t) => t.touch),
      ["edit"],
    );
  });
});

describe("the agent commands, on Copilot's sessions", () => {
  test("list them, find their messages and open a subagent's", () => {
    const s = found<SessionsAnswer>(sessions({ all: true }));
    assert.deepEqual(
      s.sessions.map((x) => [x.ref, "title" in x ? x.title : null, "subagents" in x ? x.subagents : undefined]),
      [
        [`copilot:${OLD}`, "Which parser is loaded?", undefined],
        [`copilot:${M}`, "Pear jam on the list", 1],
      ],
    );
    const hits = found<SearchAnswer>(search({ all: true, query: "price", who: ["all"], kinds: [] })).hits;
    assert.ok(hits.some((h) => h.ref === `copilot:${M}/${SUB}/am-s2`));
    const sub = found<ResolveAnswer>(resolve(`copilot:${M}/${SUB}/call_grep1`));
    assert.deepEqual([sub.type, sub.call, sub.turn], ["call", "grep", `copilot:${M}/${SUB}/int-1`]);
    const turn = found(show(`copilot:${M}/call_bash1`)) as TurnAnswer;
    assert.deepEqual(
      turn.items.map((i) => i.ref),
      ["um-3", "am-1", "call_view1", "call_bash1", "call_task1", "call_mcp1", "call_edit1", "am-5", "um-25"],
    );
  });

  test("end a session's outline as its list does, at its subagents' last work", () => {
    const id = "7c0b1012-0000-4000-8000-000000000012";
    const dir = path.join(process.env.COPILOT_HOME!, "session-state", id);
    const e = new Events()
      .add("2026-11-07T13:00:00.000Z", "session.start", { sessionId: id, context: { cwd: shop } })
      .user("2026-11-07T13:00:01.000Z", "int-1", "P1")
      .add("2026-11-07T13:00:02.000Z", "assistant.message", {
        messageId: "am-1",
        content: "",
        toolRequests: [{ toolCallId: "c1", name: "task", arguments: { prompt: "Task" }, type: "function" }],
      })
      .add("2026-11-07T13:00:03.000Z", "subagent.started", { toolCallId: "c1" }, { agentId: "a-1" })
      .add("2026-11-07T13:00:05.000Z", "assistant.message", { messageId: "am-2", content: "Working on it." })
      .sub("2026-11-07T13:09:20.000Z", "a-1", "c1", "assistant.message", { messageId: "am-s", content: "Done." });
    fs.mkdirSync(dir, { recursive: true });
    try {
      fs.writeFileSync(path.join(dir, "events.jsonl"), e.lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
      const line = found<SessionsAnswer>(sessions({ all: true })).sessions.find((x) => x.ref === `copilot:${id}`)!;
      const outline = found(show(`copilot:${id}`)) as OutlineAnswer;
      assert.equal(outline.end, line.end);
      assert.ok(line.end.startsWith("2026-11-07T14:09:2"), line.end);
    } finally {
      fs.rmSync(dir, { recursive: true });
    }
  });

  test("count their calls and failures, and their cost", () => {
    const failed = found<CallsAnswer>(calls({ all: true, failed: true }));
    assert.deepEqual(
      failed.calls!.map((c) => c.ref.split("/").pop()),
      ["call_mcp1", "call_bash1"],
    );
    const spent = found<CostAnswer<CostRow>>(cost({ all: true, by: ["session"] }) as CostAnswer<CostRow>);
    // The subagent's request is not in the file.
    assert.equal(spent.total!.requests, 4);
    assert.ok(spent.total!.cost > 0);
  });
});
