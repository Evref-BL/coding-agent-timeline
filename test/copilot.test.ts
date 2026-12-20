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

  test("tell each task once, whichever call its copy names", () => {
    const id = "7c0b100b-0000-4000-8000-00000000000b";
    const root = path.join(tmp, "copies");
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
    const said = (t: string, call: string, msg: string, content: string) =>
      [t, "a-1", call, "user.message", { messageId: msg, content }] as const;
    const e = new Events()
      .add("2026-11-06T13:00:00.000Z", "session.start", { sessionId: id, context: { cwd: shop } })
      .user("2026-11-06T13:00:01.000Z", "int-8", "Run the tests")
      .add("2026-11-06T13:00:01.100Z", "assistant.turn_start", { turnId: "0" })
      .add(...task("2026-11-06T13:00:02.000Z", "am-1", "call_t1", "int-8", "Run the tests"))
      .add("2026-11-06T13:00:03.000Z", "subagent.started", { toolCallId: "call_t1" }, { agentId: "a-1" })
      .user("2026-11-06T13:05:00.000Z", "int-9", "Again")
      .add("2026-11-06T13:05:00.100Z", "assistant.turn_start", { turnId: "1" })
      // The same task again, from a second call.
      .add(...task("2026-11-06T13:05:01.000Z", "am-2", "call_t2", "int-9", "Run the tests"))
      .add("2026-11-06T13:05:02.000Z", "subagent.started", { toolCallId: "call_t2" }, { agentId: "a-1" })
      // The subagent's copies: one under no call, one under the first call.
      .add(
        "2026-11-06T13:05:03.000Z",
        "user.message",
        { messageId: "um-1", content: "Run the tests" },
        { agentId: "a-1" },
      )
      .sub(...said("2026-11-06T13:05:04.000Z", "call_t1", "um-2", "Run the tests"))
      // The same message twice, which is no copy.
      .sub(...said("2026-11-06T13:05:05.000Z", "call_t2", "um-3", "Continue"))
      .sub(...said("2026-11-06T13:05:06.000Z", "call_t2", "um-4", "Continue"))
      // Under a call never started, then the same words from a call.
      .sub(...said("2026-11-06T13:05:07.000Z", "call_x", "um-5", "Read the lexer"))
      .user("2026-11-06T13:10:00.000Z", "int-10", "The lexer now")
      .add("2026-11-06T13:10:00.100Z", "assistant.turn_start", { turnId: "2" })
      .add(...task("2026-11-06T13:10:01.000Z", "am-3", "call_t3", "int-10", "Read the lexer"))
      .add("2026-11-06T13:10:02.000Z", "subagent.started", { toolCallId: "call_t3" }, { agentId: "a-1" });
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, e.lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
    const out: SourceRecord[] = [];
    copilot.read(copilot.discover(root), (r) => out.push(r));
    const turnOf = (call: string) => of(out, "call").find((r) => r.id === call)?.turn;
    const told = of(out, "message").filter((r) => r.agent === "a-1" && r.role === "user");
    assert.deepEqual(
      told.map((r) => [r.text, r.turn]),
      [
        ["Run the tests", turnOf("call_t1")],
        ["Run the tests", turnOf("call_t2")],
        ["Continue", turnOf("call_t2")],
        ["Continue", turnOf("call_t2")],
        ["Read the lexer", turnOf("call_t2")],
        ["Read the lexer", turnOf("call_t3")],
      ],
    );
  });

  test("tell each task in its own turn, and once where its copy is written first in that turn", () => {
    const id = "7c0b100c-0000-4000-8000-00000000000c";
    const root = path.join(tmp, "copies-first");
    const file = path.join(root, "session-state", id, "events.jsonl");
    let e = new Events().add("2026-11-06T13:00:00.000Z", "session.start", { sessionId: id, context: { cwd: shop } });
    const at = (n: number, s: number) =>
      new Date(Date.parse("2026-11-06T13:00:00.000Z") + n * 300000 + s * 1000).toISOString();
    const said = (n: number, s: number, call: string | null, messageId: string, content: string) => {
      e =
        call === null
          ? e.add(at(n, s), "user.message", { messageId, content }, { agentId: "a-1" })
          : e.sub(at(n, s), "a-1", call, "user.message", { messageId, content });
    };
    // Each turn: its prompt, the call giving the task, what the subagent
    // says before the start, then the start.
    const turn = (n: number, task: string, before: [call: string | null, text: string][]) => {
      e = e
        .user(at(n, 1), `int-${n}`, `Prompt ${n}`)
        .add(at(n, 1.1), "assistant.turn_start", { turnId: `${n}` })
        .add(at(n, 2), "assistant.message", {
          messageId: `am-${n}`,
          content: "",
          toolRequests: [{ toolCallId: `c${n}`, name: "task", arguments: { prompt: task }, type: "function" }],
          interactionId: `int-${n}`,
        });
      before.forEach(([call, content], k) => said(n, 3 + k / 10, call, `um-${n}-${k}`, content));
      e = e.add(at(n, 4), "subagent.started", { toolCallId: `c${n}` }, { agentId: "a-1" });
    };
    turn(1, "X", []);
    turn(2, "Y", []);
    // The start written again; the first task's copy under no call, though
    // a second task was given, and the second's.
    e = e.add(at(2, 4.5), "subagent.started", { toolCallId: "c2" }, { agentId: "a-1" });
    said(2, 5, null, "um-x", "X");
    said(2, 6, "c2", "um-y", "Y");
    // A copy before its start, but in another turn: under the first call,
    // and under none, whose turn is the subagent's last.
    turn(3, "Z", [["c1", "Z"]]);
    turn(4, "W", [[null, "W"]]);
    // A copy after another message under its own call, before its start;
    // then the same words again.
    turn(5, "V", [
      ["c5", "Other"],
      ["c5", "V"],
    ]);
    said(5, 4.5, "c5", "um-v", "V");
    // A message in one turn, and a task of the same words in the next.
    said(5, 5, null, "um-u", "U");
    turn(6, "U", []);
    // Two tasks of the same words in one turn, and one copy before both.
    turn(7, "T", [["c7", "T"]]);
    e = e
      .add(at(7, 5), "assistant.message", {
        messageId: "am-7b",
        content: "",
        toolRequests: [{ toolCallId: "c7b", name: "task", arguments: { prompt: "T" }, type: "function" }],
        interactionId: "int-7",
      })
      .add(at(7, 6), "subagent.started", { toolCallId: "c7b" }, { agentId: "a-1" });
    // Other words before a start; the same words under a call never
    // started; and under one, then the copy under the task's own call.
    turn(8, "S", [["c8", "Hello"]]);
    turn(9, "R", [["cx", "R"]]);
    turn(10, "Q", []);
    said(10, 5, "cy", "um-q1", "Q");
    said(10, 6, "c10", "um-q2", "Q");
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, e.lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
    const out: SourceRecord[] = [];
    copilot.read(copilot.discover(root), (r) => out.push(r));
    const turnOf = (n: number) => of(out, "call").find((r) => r.id === `c${n}`)?.turn;
    const told = of(out, "message").filter((r) => r.agent === "a-1" && r.role === "user");
    assert.deepEqual(
      told.map((r) => [r.text, r.turn]),
      [
        ["X", turnOf(1)],
        ["Y", turnOf(2)],
        ["Z", turnOf(1)],
        ["Z", turnOf(3)],
        ["W", turnOf(3)],
        ["W", turnOf(4)],
        ["Other", turnOf(5)],
        ["V", turnOf(5)],
        ["V", turnOf(5)],
        ["U", turnOf(5)],
        ["U", turnOf(6)],
        ["T", turnOf(7)],
        ["T", turnOf(7)],
        ["Hello", turnOf(8)],
        ["S", turnOf(8)],
        ["R", turnOf(9)],
        ["R", turnOf(9)],
        ["Q", turnOf(10)],
        ["Q", turnOf(10)],
      ],
    );
    assert.equal(new Set(Array.from({ length: 10 }, (_, k) => turnOf(k + 1))).size, 10);
    assert.deepEqual(
      told.filter((r) => r.text === "Q").map((r) => r.id),
      [null, "um-q1"],
    );
  });

  test("read a subagent's records alike whatever the selection, and tell each task once", () => {
    const at = (n: number, s: number) =>
      new Date(Date.parse("2026-11-06T13:00:00.000Z") + n * 300000 + s * 1000).toISOString();
    const ask = (call: string, prompt: string, interactionId: string) => ({
      messageId: `am-${call}`,
      content: "Asking",
      toolRequests: [{ toolCallId: call, name: "task", arguments: { prompt }, type: "function" }],
      interactionId,
    });
    const grep = (messageId: string, call: string) => ({
      messageId,
      content: "",
      toolRequests: [{ toolCallId: call, name: "grep", arguments: { pattern: "zzz" }, type: "function" }],
    });
    const start = (call: string, agent = "a-1") => [{ toolCallId: call }, { agentId: agent }] as const;
    const req = (messageId: string, call: string, name: string) => ({
      messageId,
      content: "",
      toolRequests: [{ toolCallId: call, name, arguments: {}, type: "function" }],
    });
    const zzz = (call: string) => ({ toolCallId: call, success: true, result: { content: "zzz" } });
    const exec = (call: string, toolName = "task") => ({ toolCallId: call, toolName, arguments: { prompt: "Task B" } });
    const first = (e: Events) =>
      e
        .user(at(1, 1), "int-1", "P1")
        .add(at(1, 2), "assistant.message", ask("c1", "Task A", "int-1"))
        .add(at(1, 3), "subagent.started", ...start("c1"));
    const shapes: Record<string, (e: Events) => Events> = {
      // A checkpoint's copy of a request, after the start.
      checkpoint: (e) =>
        first(e)
          .user(at(2, 1), "int-2", "P2")
          .add(at(2, 2), "assistant.message", ask("c2", "Task B", "int-2"))
          .add(at(2, 3), "subagent.started", ...start("c2"))
          .sub(at(2, 3.5), "a-1", "c2", "user.message", { messageId: "um-b", content: "Task B" })
          .add(at(2, 5), "assistant.message", ask("c2", "Task B", "int-2"), { checkpoint: true })
          .user(at(3, 1), "int-3", "P3")
          .sub(at(2, 6), "a-1", "c2", "assistant.message", grep("am-s3", "g3")),
      // A request shown as it was written, in the turn before its own.
      shown: (e) =>
        first(e)
          .user(at(2, 1), "int-2", "P2")
          .add(at(2, 2), "assistant.message", ask("c2", "Task B", "int-2"), { ephemeral: true })
          .user(at(2, 2.5), "int-3", "Queued")
          .add(at(2, 3), "assistant.message", ask("c2", "Task B", "int-3"))
          .add(at(2, 4), "subagent.started", ...start("c2"))
          .user(at(3, 1), "int-4", "P4")
          .sub(at(2, 6), "a-1", "c2", "assistant.message", grep("am-s3", "g3")),
      // A subagent's subagent, given a task in a later turn, then another.
      nested: (e) =>
        first(e)
          .user(at(2, 1), "int-2", "P2")
          .sub(at(1, 4), "a-1", "c1", "assistant.message", {
            ...ask("c3", "Task N", "int-1"),
            interactionId: undefined,
          })
          .add(at(1, 5), "subagent.started", { toolCallId: "c3" }, { agentId: "a-2" })
          .sub(at(1, 6), "a-1", "c1", "assistant.message", {
            ...ask("c4", "Task M", "int-1"),
            interactionId: undefined,
          })
          .add(at(1, 7), "subagent.started", { toolCallId: "c4" }, { agentId: "a-2" })
          .sub(at(1, 8), "a-2", "c4", "assistant.message", grep("am-n", "gn")),
      // A request written again, in a later turn.
      twice: (e) =>
        e
          .user(at(1, 1), "int-1", "P1")
          .add(at(1, 2), "assistant.message", ask("c1", "Task A", "int-1"))
          .user(at(2, 1), "int-2", "P2")
          .add(at(2, 2), "assistant.message", ask("c1", "Task A", "int-2"))
          .add(at(2, 3), "subagent.started", ...start("c1"))
          .sub(at(2, 4), "a-1", "c1", "assistant.message", grep("am-s2", "g2")),
      // Two tasks asked before any prompt, the second started after one.
      unprompted: (e) =>
        e
          .add(at(1, 0.2), "assistant.message", ask("c1", "Task A", "int-1"))
          .add(at(1, 0.3), "subagent.started", ...start("c1"))
          .add(at(1, 0.4), "assistant.message", ask("c2", "Task B", "int-1"))
          .user(at(1, 1), "int-1", "P1")
          .add(at(1, 2), "subagent.started", ...start("c2"))
          .user(at(2, 1), "int-2", "P2")
          .sub(at(1, 6), "a-1", "c2", "assistant.message", grep("am-s2", "g2")),
      // A start by a call never written, then an event under no call.
      unwritten: (e) =>
        first(e)
          .user(at(2, 1), "int-2", "P2")
          .add(at(2, 2), "subagent.started", ...start("cz"))
          .add(at(2, 3), "assistant.message", grep("am-s9", "g9"), { agentId: "a-1" }),
      // The older format: a subagent named by its call, with no start.
      older: (e) =>
        e
          .user(at(1, 1), "int-1", "P1")
          .add(at(1, 2), "assistant.message", ask("c1", "Task A", "int-1"))
          .user(at(2, 1), "int-2", "P2")
          .add(at(1, 4), "assistant.message", { ...grep("am-o", "go"), parentToolCallId: "c1" }),
      // A call an execution names, whose request only a checkpoint copies.
      executedCopied: (e) =>
        first(e)
          .user(at(2, 1), "int-2", "P2")
          .add(at(2, 2), "tool.execution_start", {
            toolCallId: "c2",
            toolName: "task",
            arguments: { prompt: "Task B" },
          })
          .add(at(2, 2.5), "assistant.message", ask("c2", "Task B", "int-2"), { checkpoint: true })
          .add(at(2, 3), "subagent.started", ...start("c2"))
          .user(at(3, 1), "int-3", "P3")
          .sub(at(2, 6), "a-1", "c2", "assistant.message", grep("am-s3", "g3")),
      // A subagent whose events name no call; one started before its call,
      // in the turn before; one asked and started before any prompt.
      agentOnly: (e) =>
        e
          .user(at(1, 1), "int-1", "P1")
          .add(at(1, 2), "assistant.message", ask("c1", "Task A", "int-1"))
          .user(at(2, 1), "int-2", "P2")
          .add(at(2, 2), "subagent.started", ...start("c1"))
          .add(at(2, 3), "assistant.message", grep("am-s1", "g1"), { agentId: "a-1" }),
      startedFirst: (e) =>
        e
          .user(at(1, 1), "int-1", "P1")
          .add(at(1, 2), "subagent.started", ...start("c1"))
          .user(at(2, 1), "int-2", "P2")
          .add(at(2, 2), "assistant.message", ask("c1", "Task A", "int-2"))
          .sub(at(2, 3), "a-1", "c1", "assistant.message", grep("am-s1", "g1"))
          .add(at(2, 4), "assistant.message", grep("am-s2", "g2"), { agentId: "a-1" }),
      beforeAny: (e) =>
        e
          .add(at(1, 0.2), "assistant.message", ask("c1", "Task A", "int-1"))
          .add(at(1, 0.3), "subagent.started", ...start("c1"))
          .user(at(1, 1), "int-1", "P1")
          .user(at(2, 1), "int-2", "P2")
          .sub(at(1, 0.5), "a-1", "c1", "assistant.message", grep("am-s1", "g1")),
      // Executions whose request is shown only, untimed, or after them.
      executedShown: (e) =>
        first(e)
          .add(at(1, 4), "assistant.message", ask("c2", "Task B", "int-1"), { ephemeral: true })
          .add(at(1, 5), "tool.execution_start", {
            toolCallId: "c2",
            toolName: "task",
            arguments: { prompt: "Task B" },
          }),
      executedUntimed: (e) =>
        first(e)
          .add(at(1, 4), "assistant.message", ask("c2", "Task B", "int-1"), { timestamp: undefined })
          .add(at(1, 5), "tool.execution_start", {
            toolCallId: "c2",
            toolName: "task",
            arguments: { prompt: "Task B" },
          }),
      executedFirst: (e) =>
        first(e)
          .add(at(1, 4), "tool.execution_start", {
            toolCallId: "c2",
            toolName: "task",
            arguments: { prompt: "Task B" },
          })
          .add(at(1, 5), "assistant.message", ask("c2", "Task B", "int-1")),
      // No subagent: a call executed twice, its request only copied, and
      // its result.
      executedTwice: (e) =>
        e
          .user(at(1, 1), "int-1", "P1")
          .add(
            at(1, 2),
            "assistant.message",
            {
              ...grep("am-x", "x"),
              toolRequests: [{ toolCallId: "x", name: "bash", arguments: {}, type: "function" }],
            },
            { checkpoint: true },
          )
          .add(at(1, 3), "tool.execution_start", { toolCallId: "x", toolName: "grep", arguments: { pattern: "a" } })
          .add(at(1, 4), "tool.execution_start", { toolCallId: "x", toolName: "view", arguments: { pattern: "zzz" } })
          .add(at(1, 5), "tool.execution_complete", { toolCallId: "x", success: true, result: { content: "zzz" } }),
      // Work before any prompt: a subagent's, whose own call was asked
      // after; one started before its call, asked in the first turn; one
      // in the older format.
      nullSplit: (e) =>
        e
          .add(at(1, 0.2), "subagent.started", ...start("c1"))
          .user(at(1, 1), "int-1", "P1")
          .sub(at(1, 2), "a-1", "c1", "assistant.message", ask("c2", "Task N", "int-1"))
          .user(at(2, 1), "int-2", "P2")
          .sub(at(1, 3), "a-1", "c2", "assistant.message", grep("am-n1", "g1"))
          .add(at(1, 4), "subagent.started", ...start("c2", "a-2"))
          .sub(at(1, 5), "a-2", "c2", "assistant.message", grep("am-n2", "g2"))
          .sub(at(1, 6), "a-1", "c1", "assistant.message", grep("am-n3", "g3")),
      startBeforePrompt: (e) =>
        e
          .add(at(1, 0.5), "subagent.started", ...start("c1"))
          .user(at(1, 1), "int-1", "P1")
          .add(at(1, 2), "assistant.message", ask("c1", "Task A", "int-1"))
          .sub(at(1, 3), "a-1", "c1", "assistant.message", grep("am-s1", "g1"))
          .add(at(1, 4), "assistant.message", grep("am-s2", "g2"), { agentId: "a-1" }),
      olderUnprompted: (e) =>
        e
          .add(at(1, 0.5), "assistant.message", ask("c1", "Task A", "int-1"))
          .user(at(1, 1), "int-1", "P1")
          .add(at(1, 4), "assistant.message", { ...grep("am-o", "go"), parentToolCallId: "c1" }),
      // Two subagents started by one call, each in its own turn, before
      // the call is written.
      twoAgents: (e) =>
        e
          .user(at(1, 1), "int-1", "P1")
          .add(at(1, 2), "subagent.started", ...start("c1"))
          .user(at(2, 1), "int-2", "P2")
          .add(at(2, 2), "subagent.started", ...start("c1", "a-2"))
          .add(at(2, 3), "assistant.message", ask("c1", "Task A", "int-2"))
          .sub(at(2, 4), "a-1", "c1", "assistant.message", grep("am-t1", "g1"))
          .sub(at(2, 5), "a-2", "c1", "assistant.message", grep("am-t2", "g2")),
      // A last line being written: a start, or an event that names its call.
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
      // No subagent: executions of a call whose first is untimed, or shown
      // only.
      execUntimedFirst: (e) =>
        e
          .user(at(1, 1), "int-1", "P1")
          .add(at(1, 4), "tool.execution_start", exec("c2", "bash"), { timestamp: undefined })
          .add(at(1, 5), "tool.execution_start", exec("c2"))
          .add(at(1, 6), "tool.execution_complete", zzz("c2")),
      execShownFirst: (e) =>
        e
          .user(at(1, 1), "int-1", "P1")
          .add(at(1, 4), "tool.execution_start", exec("c2", "bash"), { ephemeral: true })
          .add(at(1, 5), "tool.execution_start", exec("c2"))
          .add(at(1, 6), "tool.execution_complete", zzz("c2")),
      // An untimed start, whose task's result names its subagent.
      startUntimed: (e) =>
        e
          .user(at(1, 1), "int-1", "P1")
          .add(at(1, 2), "assistant.message", ask("c1", "Task A", "int-1"))
          .add(at(1, 3), "subagent.started", { toolCallId: "c1" }, { agentId: "a-1", timestamp: undefined })
          .add(at(1, 4), "tool.execution_complete", zzz("c1")),
      // No subagent: a call asked as one tool and executed as another; one
      // only an untimed execution names.
      execNamedOtherwise: (e) =>
        e
          .user(at(1, 1), "int-1", "P1")
          .add(at(1, 2), "assistant.message", req("am-y1", "y", "bash"))
          .add(at(1, 3), "tool.execution_start", { toolCallId: "y", toolName: "grep" })
          .add(at(1, 4), "tool.execution_complete", zzz("y")),
      execUntimedOnly: (e) =>
        e
          .user(at(1, 1), "int-1", "P1")
          .add(at(1, 3), "tool.execution_start", { toolCallId: "y", toolName: "grep" }, { timestamp: undefined })
          .add(at(1, 4), "tool.execution_complete", zzz("y")),
      // No subagent: a call asked twice; one whose copy comes first.
      askedTwice: (e) =>
        e
          .user(at(1, 1), "int-1", "P1")
          .add(at(1, 2), "assistant.message", req("am-y1", "y", "bash"))
          .add(at(1, 3), "assistant.message", req("am-y2", "y", "grep"))
          .add(at(1, 4), "tool.execution_complete", zzz("y")),
      copiedFirst: (e) =>
        e
          .user(at(1, 1), "int-1", "P1")
          .add(at(1, 2), "assistant.message", req("am-y1", "y", "bash"), { checkpoint: true })
          .add(at(1, 3), "assistant.message", req("am-y2", "y", "grep"))
          .add(at(1, 4), "tool.execution_complete", zzz("y")),
      // A subagent's request counted after the next prompt, and a
      // compaction.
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
      // No subagent: a call whose copy, written later, says otherwise.
      copiedLater: (e) =>
        e
          .user(at(1, 1), "int-1", "P1")
          .add(at(1, 2), "assistant.message", {
            ...grep("am-y", "y"),
            toolRequests: [{ toolCallId: "y", name: "bash", arguments: {}, type: "function" }],
          })
          .add(at(1, 3), "assistant.message", { ...grep("am-y2", "y") }, { checkpoint: true })
          .add(at(1, 4), "tool.execution_complete", { toolCallId: "y", success: true, result: { content: "zzz" } }),
      // Task calls only an execution names.
      executed: (e) =>
        e
          .user(at(1, 1), "int-1", "P1")
          .add(at(1, 2), "tool.execution_start", { toolCallId: "c1", toolName: "task", arguments: { prompt: "A" } })
          .add(at(1, 3), "subagent.started", ...start("c1"))
          .user(at(2, 1), "int-2", "P2")
          .add(at(2, 2), "tool.execution_start", { toolCallId: "c2", toolName: "task", arguments: { prompt: "B" } })
          .add(at(2, 3), "subagent.started", ...start("c2"))
          .user(at(3, 1), "int-3", "P3")
          .sub(at(2, 6), "a-1", "c2", "assistant.message", grep("am-s3", "g3")),
      // A start before its call, never written again.
      early: (e) =>
        first(e)
          .user(at(2, 1), "int-2", "P2")
          .add(at(2, 1.5), "subagent.started", ...start("c2"))
          .add(at(2, 2), "assistant.message", ask("c2", "Task B", "int-2"))
          .user(at(3, 1), "int-3", "P3")
          .sub(at(2, 6), "a-1", "c2", "assistant.message", grep("am-s3", "g3")),
      // A turn opened between a call and its start, first or later.
      between: (e) =>
        first(e)
          .user(at(2, 1), "int-2", "P2")
          .add(at(2, 2), "assistant.message", ask("c2", "Task B", "int-2"))
          .user(at(2, 2.5), "int-3", "Queued")
          .add(at(2, 3), "subagent.started", ...start("c2"))
          .sub(at(2, 4), "a-1", "c2", "assistant.message", grep("am-s2", "g2")),
      betweenFirst: (e) =>
        e
          .user(at(1, 1), "int-1", "P1")
          .add(at(1, 2), "assistant.message", ask("c1", "Task A", "int-1"))
          .user(at(1, 2.5), "int-2", "Queued")
          .add(at(1, 3), "subagent.started", ...start("c1"))
          .sub(at(1, 4), "a-1", "c1", "assistant.message", grep("am-s2", "g2")),
      // The first task's copy under no call before its start; two tasks in
      // one turn, the second's copy under the first's call before its start.
      copies: (e) =>
        e
          .user(at(1, 1), "int-1", "P1")
          .add(at(1, 2), "assistant.message", ask("c1", "Task A", "int-1"))
          .add(at(1, 2.5), "user.message", { messageId: "um-a", content: "Task A" }, { agentId: "a-1" })
          .add(at(1, 3), "subagent.started", ...start("c1"))
          .add(at(1, 4), "assistant.message", ask("c2", "Task B", "int-1"))
          .sub(at(1, 4.5), "a-1", "c1", "user.message", { messageId: "um-b", content: "Task B" })
          .add(at(1, 5), "subagent.started", ...start("c2")),
      // An earlier task's words under a later call, then that task's copy.
      later: (e) =>
        first(e)
          .user(at(2, 1), "int-2", "P2")
          .add(at(2, 2), "assistant.message", ask("c2", "Task B", "int-2"))
          .add(at(2, 3), "subagent.started", ...start("c2"))
          .sub(at(2, 4), "a-1", "c2", "user.message", { messageId: "um-a2", content: "Task A" })
          .sub(at(2, 5), "a-1", "c1", "user.message", { messageId: "um-a1", content: "Task A" }),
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
      // The call an execution names counts once.
      if (name === "executedCopied") assert.equal(of(full, "call").filter((r) => r.id === "c2").length, 1);
      // A subagent's late event is in its start's turn, in none where its
      // call was asked before any prompt; one under no call, in the turn of
      // its last start by a call written; one named by its call, in that
      // call's.
      if (name === "unprompted") assert.equal(turnOf("g2"), null);
      if (name === "unwritten") assert.equal(turnOf("g9"), "int-1");
      if (name === "older") assert.equal(turnOf("go"), "int-1");
      if (name === "nullSplit") assert.deepEqual(["c2", "g1", "g2", "g3"].map(turnOf), [null, null, null, null]);
      if (name === "olderUnprompted") assert.equal(turnOf("go"), null);
      if (name === "twoAgents") assert.deepEqual([turnOf("g1"), turnOf("g2")], ["int-1", "int-2"]);
      if (name === "startBeforePrompt") assert.deepEqual([turnOf("g1"), turnOf("g2")], [null, null]);
      if (name === "usage")
        assert.deepEqual(
          of(full, "usage").map((r) => [r.response, r.turn]),
          [
            ["req-s", "int-1"],
            ["svc-s", "int-2"],
          ],
        );
      if (name.startsWith("unterminated"))
        assert.equal(
          of(full, "message").find((r) => r.agent === "a-1" && r.role === "user")?.turn ?? turnOf("go"),
          "int-1",
        );
      const taskTurn = of(full, "message").find((r) => r.agent === "a-1" && r.role === "user")?.turn;
      if (name === "startedFirst")
        assert.deepEqual([turnOf("g1"), turnOf("g2"), taskTurn], ["int-1", "int-1", "int-1"]);
      if (name === "beforeAny") assert.deepEqual([turnOf("g1"), taskTurn], [null, null]);
      if (name === "agentOnly") assert.deepEqual([turnOf("g1"), taskTurn], ["int-1", "int-1"]);
      // Each call counts once, at what a read takes first.
      for (const [shape, call, line] of [
        ["executedShown", "c2", 6],
        ["executedUntimed", "c2", 6],
        ["executedFirst", "c2", 6],
        ["executedTwice", "x", 4],
        ["execUntimedFirst", "c2", 4],
        ["execShownFirst", "c2", 4],
      ] as const)
        if (name === shape)
          assert.deepEqual(
            of(full, "call")
              .filter((r) => r.id === call)
              .map((r) => r.line),
            [line],
          );
      if (name === "executedTwice") assert.deepEqual(of(full, "result")[0]?.tool, "grep");
      // A result names its call's tool as the last request read says.
      if (name === "askedTwice" || name === "copiedFirst") assert.deepEqual(of(full, "result")[0]?.tool, "grep");
      if (name === "execNamedOtherwise") assert.deepEqual(of(full, "result")[0]?.tool, "bash");
      if (name === "execUntimedOnly") assert.deepEqual(of(full, "result")[0]?.tool, "grep");
      if (name === "startUntimed") assert.equal(of(full, "result")[0]?.subagent, "a-1");
      if (name === "execUntimedFirst" || name === "execShownFirst")
        assert.deepEqual(of(full, "result")[0]?.tool, "task");
      told[name] = of(full, "message")
        .filter((r) => !!r.agent && r.role === "user")
        .map((r) => [r.text, r.turn === turnOf("c1") ? "c1" : r.turn === turnOf("c2") ? "c2" : r.turn]);
    }
    assert.deepEqual(told.copies, [
      ["Task A", "c1"],
      ["Task B", "c1"],
    ]);
    assert.deepEqual(told.later, [
      ["Task A", "c1"],
      ["Task B", "c2"],
      ["Task A", "c2"],
    ]);
    assert.deepEqual(told.checkpoint, [
      ["Task A", "c1"],
      ["Task B", "c2"],
    ]);
    // A subagent works in its call's turn, though a turn opens before its
    // start; and is given a task asked before any prompt, or by a call only
    // an execution names, which counts once.
    assert.deepEqual(told.between, [
      ["Task A", "c1"],
      ["Task B", "c2"],
    ]);
    assert.deepEqual(
      told.unprompted.map(([text]) => text),
      ["Task A", "Task B"],
    );
    assert.deepEqual(told.executedCopied, [
      ["Task A", "c1"],
      ["Task B", "c2"],
    ]);
    assert.deepEqual(
      told.nested.map(([text]) => text),
      ["Task A", "Task N", "Task M"],
    );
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

  test("give a read narrowed to some subagents the full read's records of those, and a full read all", () => {
    const id = "7c0b100f-0000-4000-8000-00000000000f";
    const root = path.join(tmp, "narrowed");
    const file = path.join(root, "session-state", id, "events.jsonl");
    const at = (s: number) => new Date(Date.parse("2026-11-06T13:00:00.000Z") + s * 1000).toISOString();
    const ask = (call: string, name = "task") => ({
      messageId: `am-${call}`,
      content: "",
      toolRequests: [{ toolCallId: call, name, arguments: { prompt: "Task" }, type: "function" }],
    });
    // A call one subagent executes, then the main agent; one a subagent
    // asks and the main agent executes; a subagent another asked for,
    // started and working after the next prompt is written.
    const yard = path.join(path.dirname(shop), "yard");
    const e = new Events()
      .add(at(0), "session.start", {
        sessionId: id,
        copilotVersion: "1.0.0",
        context: { cwd: shop, branch: "main-br" },
        selectedModel: "gpt-6",
        reasoningEffort: "high",
      })
      .user(at(1), "int-1", "P1")
      .add(at(2), "assistant.message", ask("c1"))
      .add(at(3), "subagent.started", { toolCallId: "c1" }, { agentId: "a-1" })
      .add(at(4), "assistant.message", ask("c2"))
      .add(at(5), "subagent.started", { toolCallId: "c2" }, { agentId: "a-2" })
      .sub(at(6), "a-2", "c2", "tool.execution_start", { toolCallId: "g1", toolName: "grep" })
      .add(at(7), "tool.execution_start", { toolCallId: "g1", toolName: "grep" })
      .add(at(8), "tool.execution_complete", { toolCallId: "g1", success: true, result: { content: "zzz" } })
      .sub(at(9), "a-2", "c2", "assistant.message", ask("g2", "grep"))
      .add(at(10), "tool.execution_start", { toolCallId: "g2", toolName: "grep" })
      .sub(at(11), "a-2", "c2", "assistant.message", ask("c3"))
      .user(at(60), "int-2", "P2")
      .add(at(12), "subagent.started", { toolCallId: "c3" }, { agentId: "a-3" })
      .sub(at(13), "a-3", "c3", "assistant.message", ask("g3", "grep"))
      .usage(at(14), "req-3", "gpt-6-luna", 100, 10, 0, { agentId: "a-3" })
      // A call the main agent executes before a subagent's request for it
      // is written; a task call a subagent only executes, whose subagent
      // works after the next prompt; a subagent the file does not say it
      // started.
      .add(at(17), "tool.execution_start", { toolCallId: "g5", toolName: "grep" })
      .sub(at(16), "a-1", "c1", "assistant.message", ask("g5", "grep"))
      .sub(at(18), "a-1", "c1", "tool.execution_start", { toolCallId: "c6", toolName: "task" })
      .add(at(20), "subagent.started", { toolCallId: "c6" }, { agentId: "a-5" })
      // Subagents' own folders, branches, models and efforts, and their own
      // starts and resumes, which are not the main agent's.
      .add(at(21), "session.resume", { context: { cwd: lab, branch: "" }, reasoningEffort: null }, { agentId: "a-5" })
      .sub(at(21), "a-5", "c6", "assistant.message", ask("g6", "grep"))
      .add(at(22), "assistant.message", { ...ask("g7", "grep"), parentToolCallId: "c7" })
      .add(
        at(22),
        "session.start",
        {
          copilotVersion: "9.9.9",
          context: { cwd: lab, branch: "two" },
          selectedModel: "gpt-6-two",
          reasoningEffort: null,
        },
        { agentId: "a-2" },
      )
      .add(at(23), "session.model_change", { newModel: "gpt-6-sub", reasoningEffort: "low" }, { agentId: "a-1" })
      .add(at(24), "session.context_changed", { cwd: lab, branch: "sub-br" }, { agentId: "a-1" })
      .sub(at(25), "a-1", "c1", "assistant.message", ask("g8", "grep"))
      .usage(at(26), "req-1", "", 10, 1, 0, { agentId: "a-1" })
      // A model the main agent changes to, with no effort.
      .add(at(27), "session.model_change", { newModel: "gpt-6-mini", reasoningEffort: null })
      .add(at(27), "assistant.message", ask("g9", "grep"))
      .usage(at(28), "req-m", "", 10, 1, 0)
      // More work for that subagent, told where it works; a subagent
      // started next, told where the main agent works.
      .add(at(29), "assistant.message", ask("c9"))
      .add(at(30), "subagent.started", { toolCallId: "c9" }, { agentId: "a-1" })
      .add(at(31), "assistant.message", ask("c10"))
      .sub(at(31), "a-1", "c1", "assistant.message", { messageId: "am-n", content: "Noted" })
      .add(at(33), "subagent.started", { toolCallId: "c10" }, { agentId: "a-6" })
      // A subagent another subagent started, which starts where that one
      // works, and changes its model only.
      .sub(at(34), "a-1", "c1", "assistant.message", ask("c12"))
      .add(at(36), "subagent.started", { toolCallId: "c12" }, { agentId: "a-8" })
      .add(at(36), "session.model_change", { newModel: "gpt-6-eight" }, { agentId: "a-8" })
      .sub(at(37), "a-8", "c12", "assistant.message", ask("g12", "grep"))
      .usage(at(38), "req-8", "", 10, 1, 0, { agentId: "a-8" })
      // A subagent whose own event is written before its start.
      .add(at(39), "session.start", { context: { cwd: lab }, selectedModel: "sx" }, { agentId: "a-9" })
      .add(at(40), "assistant.message", ask("c13"))
      .add(at(41), "subagent.started", { toolCallId: "c13" }, { agentId: "a-9" })
      // What the main agent moves to, which subagents started before do
      // not, one given more work since too.
      .add(at(42), "session.context_changed", { cwd: yard, branch: "yb" })
      .add(at(43), "session.model_change", { newModel: "gpt-6-late", reasoningEffort: "max" })
      .add(at(44), "assistant.message", ask("c11"))
      .add(at(45), "subagent.started", { toolCallId: "c11" }, { agentId: "a-3" })
      .sub(at(46), "a-3", "c11", "assistant.message", ask("g10", "grep"))
      .usage(at(47), "req-3b", "", 10, 1, 0, { agentId: "a-3" })
      .usage(at(48), "req-9", "", 10, 1, 0, { agentId: "a-9" })
      .usage(at(49), "req-2", "", 10, 1, 0, { agentId: "a-2" })
      .usage(at(50), "req-5", "", 10, 1, 0, { agentId: "a-5" })
      // Subagents another subagent starts by a call it only executes, and
      // by one it asks for once the start is written.
      .sub(at(51), "a-1", "c1", "tool.execution_start", { toolCallId: "c14", toolName: "task" })
      .add(at(52), "subagent.started", { toolCallId: "c14" }, { agentId: "a-10" })
      .usage(at(53), "req-10", "", 10, 1, 0, { agentId: "a-10" })
      .add(at(54), "subagent.started", { toolCallId: "c15" }, { agentId: "a-11" })
      .sub(at(54), "a-1", "c1", "assistant.message", ask("c15"))
      .usage(at(56), "req-11", "", 10, 1, 0, { agentId: "a-11" })
      // A subagent that moved before its start, started by another.
      .add(at(57), "session.context_changed", { cwd: yard }, { agentId: "a-12" })
      .sub(at(57), "a-1", "c1", "assistant.message", ask("c16"))
      .add(at(59), "subagent.started", { toolCallId: "c16" }, { agentId: "a-12" })
      .sub(at(59), "a-12", "c16", "assistant.message", ask("g16", "grep"))
      // One a subagent of the older format starts, with the folder it moved
      // to and the main agent's model, by a request written after the start.
      .add(at(62), "session.context_changed", { cwd: lab, branch: "old-br", parentToolCallId: "c7" })
      .add(at(62), "subagent.started", { toolCallId: "c17" }, { agentId: "a-13" })
      .sub(at(62), "a-13", "c17", "assistant.message", ask("g17", "grep"))
      .add(at(65), "assistant.message", { ...ask("c17"), parentToolCallId: "c7" })
      .sub(at(65), "a-13", "c17", "assistant.message", ask("g18", "grep"))
      .usage(at(68), "req-13", "", 10, 1, 0, { agentId: "a-13" })
      // Ones subagents start that their own start and resume moved.
      .sub(at(68), "a-2", "c2", "assistant.message", ask("c18"))
      .add(at(71), "subagent.started", { toolCallId: "c18" }, { agentId: "a-14" })
      .sub(at(71), "a-14", "c18", "assistant.message", ask("g19", "grep"))
      .usage(at(74), "req-14", "", 10, 1, 0, { agentId: "a-14" })
      .sub(at(74), "a-5", "c6", "assistant.message", ask("c19"))
      .add(at(77), "subagent.started", { toolCallId: "c19" }, { agentId: "a-15" })
      .usage(at(77), "req-15", "", 10, 1, 0, { agentId: "a-15" })
      // One whose start is written before the request, and its subagent's
      // moves before it, of the call that started it: it starts where the
      // request was made, which a move after does not change.
      .add(at(78), "subagent.started", { toolCallId: "c20" }, { agentId: "a-16" })
      .usage(at(78), "req-16a", "", 10, 1, 0, { agentId: "a-16" })
      .add(at(79), "session.context_changed", { cwd: yard, branch: "a1-yb" }, { agentId: "a-1" })
      .add(at(79), "session.model_change", { newModel: "gpt-6-a1", reasoningEffort: "medium" }, { agentId: "a-1" })
      .sub(at(79), "a-1", "c1", "assistant.message", ask("c20"))
      .sub(at(82), "a-16", "c20", "assistant.message", ask("g20", "grep"))
      .usage(at(85), "req-16", "", 10, 1, 0, { agentId: "a-16" })
      .add(at(85), "session.context_changed", { cwd: lab, branch: "a1-back" }, { agentId: "a-1" })
      .sub(at(85), "a-16", "c20", "assistant.message", ask("g21", "grep"))
      // One whose subagent moves between its request and its start.
      .sub(at(88), "a-1", "c1", "assistant.message", ask("c21"))
      .add(at(88), "session.context_changed", { cwd: yard, branch: "a1-last" }, { agentId: "a-1" })
      .add(at(91), "subagent.started", { toolCallId: "c21" }, { agentId: "a-17" })
      .sub(at(91), "a-17", "c21", "assistant.message", ask("g22", "grep"))
      // Two a call starts, the first naming its model, before the call's
      // request is written, from a place the main agent moved from.
      .add(at(94), "subagent.started", { toolCallId: "c22", model: "gpt-6-start" }, { agentId: "a-18" })
      .add(at(94), "subagent.started", { toolCallId: "c22" }, { agentId: "a-19" })
      .add(at(95), "session.context_changed", { cwd: yard, branch: "m-late" })
      .add(at(96), "assistant.message", ask("c22"))
      .sub(at(97), "a-18", "c22", "assistant.message", ask("g23", "grep"))
      .sub(at(97), "a-19", "c22", "assistant.message", ask("g24", "grep"))
      .usage(at(98), "req-18", "", 10, 1, 0, { agentId: "a-18" })
      // One whose call is requested twice after its start, by a subagent
      // that moved in between: the last request is where it starts.
      .add(at(100), "subagent.started", { toolCallId: "c23" }, { agentId: "a-20" })
      .sub(at(100), "a-1", "c1", "assistant.message", ask("c23"))
      .add(at(101), "session.context_changed", { cwd: lab, branch: "a1-again" }, { agentId: "a-1" })
      .sub(at(101), "a-1", "c1", "assistant.message", { ...ask("c23"), messageId: "am-c23b" })
      .sub(at(104), "a-20", "c23", "assistant.message", ask("g25", "grep"))
      // Ones started by calls a subagent only executes, before their starts
      // and after, moving in between.
      .sub(at(106), "a-1", "c1", "tool.execution_start", { toolCallId: "c24", toolName: "task" })
      .add(at(107), "session.context_changed", { cwd: yard, branch: "a1-x" }, { agentId: "a-1" })
      .add(at(108), "subagent.started", { toolCallId: "c24" }, { agentId: "a-21" })
      .sub(at(108), "a-21", "c24", "assistant.message", ask("g26", "grep"))
      .add(at(110), "subagent.started", { toolCallId: "c25" }, { agentId: "a-22" })
      .add(at(110), "session.context_changed", { cwd: lab, branch: "a1-y" }, { agentId: "a-1" })
      .sub(at(111), "a-1", "c1", "tool.execution_start", { toolCallId: "c25", toolName: "task" })
      .sub(at(113), "a-22", "c25", "assistant.message", ask("g27", "grep"))
      // One whose call is requested before its start and again after.
      .sub(at(115), "a-1", "c1", "assistant.message", ask("c26"))
      .add(at(117), "subagent.started", { toolCallId: "c26" }, { agentId: "a-23" })
      .add(at(117), "session.context_changed", { cwd: yard, branch: "a1-z" }, { agentId: "a-1" })
      .sub(at(117), "a-1", "c1", "assistant.message", { ...ask("c26"), messageId: "am-c26b" })
      .sub(at(120), "a-23", "c26", "assistant.message", ask("g28", "grep"))
      // One whose own model is written before its start names another: the
      // last written counts.
      .add(at(122), "assistant.message", ask("c27"))
      .add(at(122), "session.model_change", { newModel: "gpt-6-own" }, { agentId: "a-24" })
      .add(at(123), "subagent.started", { toolCallId: "c27", model: "gpt-6-named" }, { agentId: "a-24" })
      .usage(at(124), "req-24", "", 10, 1, 0, { agentId: "a-24" })
      // One configured after its start, then changing its own model; its
      // start written again changes neither.
      .add(at(125), "assistant.message", ask("c28"))
      .add(at(126), "subagent.started", { toolCallId: "c28", model: "gpt-6-named" }, { agentId: "a-25" })
      .add(
        at(126),
        "subagent.configured",
        { model: "gpt-6-conf", multiTurn: false, reasoningEffort: "low" },
        { agentId: "a-25" },
      )
      .usage(at(127), "req-25", "", 10, 1, 0, { agentId: "a-25" })
      .add(at(128), "session.model_change", { newModel: "gpt-6-own" }, { agentId: "a-25" })
      .usage(at(128), "req-25b", "", 10, 1, 0, { agentId: "a-25" })
      .add(at(129), "assistant.message", ask("c29"))
      .add(at(130), "subagent.started", { toolCallId: "c29", model: "gpt-6-named" }, { agentId: "a-26" })
      .add(at(130), "subagent.configured", { model: "gpt-6-conf", multiTurn: true }, { agentId: "a-26" })
      .add(at(131), "subagent.started", { toolCallId: "c29", model: "gpt-6-named" }, { agentId: "a-26" })
      .usage(at(131), "req-26", "", 10, 1, 0, { agentId: "a-26" })
      // Given more work by a start naming a model before its call is
      // written.
      .add(at(133), "subagent.started", { toolCallId: "c30", model: "gpt-6-again" }, { agentId: "a-26" })
      .usage(at(134), "req-26b", "", 10, 1, 0, { agentId: "a-26" })
      .add(at(135), "assistant.message", ask("c30"))
      // And starts one, which starts with what it was configured with.
      .sub(at(136), "a-26", "c30", "assistant.message", ask("c32"))
      .add(at(136), "subagent.started", { toolCallId: "c32" }, { agentId: "a-28" })
      .usage(at(136), "req-28", "", 10, 1, 0, { agentId: "a-28" })
      // One whose call's request is written again, the same message, after
      // the main agent moved.
      .add(at(137), "assistant.message", ask("c31"))
      .add(at(138), "subagent.started", { toolCallId: "c31" }, { agentId: "a-27" })
      .add(at(139), "session.context_changed", { cwd: lab, branch: "m-copy" })
      .add(at(140), "assistant.message", ask("c31"))
      .sub(at(141), "a-27", "c31", "assistant.message", ask("g29", "grep"));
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
    const where = (r: { cwd: string | null; branch: string | null }) => [path.basename(r.cwd!), r.branch];
    assert.deepEqual(
      of(full, "call")
        .filter((r) => r.name === "grep")
        .map((r) => [r.id, r.line, r.agent, r.turn, ...where(r)]),
      [
        ["g1", 7, "a-2", "int-1", "shop", "main-br"],
        ["g2", 10, "a-2", "int-1", "shop", "main-br"],
        ["g3", 15, "a-3", "int-1", "shop", "main-br"],
        ["g5", 18, "a-1", "int-1", "shop", "main-br"],
        ["g6", 22, "a-5", "int-1", "lab", null],
        ["g7", 23, "c7", "int-2", "shop", "main-br"],
        ["g8", 27, "a-1", "int-1", "lab", "sub-br"],
        ["g9", 30, "", "int-2", "shop", "main-br"],
        ["g12", 40, "a-8", "int-1", "lab", "sub-br"],
        ["g10", 49, "a-3", "int-2", "shop", "main-br"],
        ["g16", 63, "a-12", "int-1", "yard", "sub-br"],
        ["g17", 66, "a-13", "int-2", "lab", "old-br"],
        ["g18", 68, "a-13", "int-2", "lab", "old-br"],
        ["g19", 72, "a-14", "int-1", "lab", "two"],
        ["g20", 82, "a-16", "int-2", "yard", "a1-yb"],
        ["g21", 85, "a-16", "int-2", "yard", "a1-yb"],
        ["g22", 89, "a-17", "int-1", "lab", "a1-back"],
        ["g23", 94, "a-18", "int-2", "yard", "m-late"],
        ["g24", 95, "a-19", "int-2", "yard", "m-late"],
        ["g25", 101, "a-20", "int-2", "lab", "a1-again"],
        ["g26", 105, "a-21", "int-1", "lab", "a1-again"],
        ["g27", 109, "a-22", "int-2", "lab", "a1-y"],
        ["g28", 114, "a-23", "int-1", "yard", "a1-z"],
        ["g29", 140, "a-27", "int-2", "yard", "m-late"],
      ],
    );
    assert.deepEqual(
      of(full, "usage").map((r) => [r.response, r.model, r.effort ?? null]),
      [
        ["req-3", "gpt-6-luna", "high"],
        ["req-1", "gpt-6-sub", "low"],
        ["req-m", "gpt-6-mini", null],
        ["req-8", "gpt-6-eight", "low"],
        ["req-3b", "gpt-6", "high"],
        ["req-9", "sx", null],
        ["req-2", "gpt-6-two", null],
        ["req-5", "gpt-6", null],
        ["req-10", "gpt-6-sub", "low"],
        ["req-11", "gpt-6-sub", "low"],
        ["req-13", "gpt-6-late", "max"],
        ["req-14", "gpt-6-two", null],
        ["req-15", "gpt-6", null],
        ["req-16a", "gpt-6-sub", "low"],
        ["req-16", "gpt-6-a1", "medium"],
        ["req-18", "gpt-6-start", "max"],
        ["req-24", "gpt-6-named", "max"],
        ["req-25", "gpt-6-conf", "low"],
        ["req-25b", "gpt-6-own", "low"],
        ["req-26", "gpt-6-conf", null],
        ["req-26b", "gpt-6-again", null],
        ["req-28", "gpt-6-again", null],
      ],
    );
    assert.deepEqual(
      of(full, "message")
        .filter((r) => r.role === "user" && r.agent)
        .map((r) => [r.agent, ...where(r)]),
      [
        ["a-1", "shop", "main-br"],
        ["a-2", "shop", "main-br"],
        ["a-3", "shop", "main-br"],
        ["a-1", "lab", "sub-br"],
        ["a-6", "shop", "main-br"],
        ["a-8", "lab", "sub-br"],
        ["a-9", "lab", "main-br"],
        ["a-3", "shop", "main-br"],
        ["a-11", "lab", "sub-br"],
        ["a-12", "yard", "sub-br"],
        ["a-13", "lab", "old-br"],
        ["a-14", "lab", "two"],
        ["a-15", "lab", null],
        ["a-16", "lab", "sub-br"],
        ["a-17", "lab", "a1-back"],
        ["a-18", "yard", "yb"],
        ["a-19", "yard", "yb"],
        ["a-20", "yard", "a1-last"],
        ["a-23", "lab", "a1-y"],
        ["a-24", "yard", "m-late"],
        ["a-25", "yard", "m-late"],
        ["a-26", "yard", "m-late"],
        ["a-28", "yard", "m-late"],
        ["a-27", "yard", "m-late"],
      ],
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
    e.add(at(16), "assistant.message", ask("c4"))
      .add(at(17), "subagent.started", { toolCallId: "c4" }, { agentId: "a-4" })
      .sub(at(18), "a-4", "c4", "assistant.message", ask("g4", "grep"));
    write();
    const g4 = (s: SessionSource) =>
      read([s])
        .map((r) => JSON.parse(r) as SourceRecord)
        .filter((r) => r.type === "call" && r.id === "g4").length;
    assert.deepEqual([g4(src), g4(narrowed(src, src.subagents[0]))], [1, 0]);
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

  test("take a start written before the call that made it once that call is known", () => {
    const id = "7c0b1009-0000-4000-8000-000000000009";
    const root = path.join(tmp, "early-start");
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
      // The second start, written before the call that made it, then again.
      .add("2026-11-06T13:05:00.500Z", "subagent.started", { toolCallId: "call_t2" }, { agentId: "a-1" })
      .add(...task("2026-11-06T13:05:01.000Z", "am-2", "call_t2", "int-9", "Read the lexer"))
      .add("2026-11-06T13:05:02.000Z", "subagent.started", { toolCallId: "call_t2" }, { agentId: "a-1" })
      // An event of its that names no call.
      .add("2026-11-06T13:05:02.500Z", "assistant.message", grep("words", "am-s9", "call_g9"), { agentId: "a-1" })
      .sub("2026-11-06T13:05:03.000Z", "a-1", "call_t2", "assistant.message", grep("lexer", "am-s2", "call_g2"))
      // The first task's last event, written after the second start.
      .sub("2026-11-06T13:00:05.000Z", "a-1", "call_t1", "assistant.message", grep("tokens", "am-s3", "call_g3"));
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, e.lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
    const out: SourceRecord[] = [];
    copilot.read(copilot.discover(root), (r) => out.push(r));
    const turnOf = (call: string) => of(out, "call").find((r) => r.id === call)?.turn;
    assert.deepEqual(
      ["call_g1", "call_g2", "call_g3", "call_g9"].map(turnOf),
      ["call_t1", "call_t2", "call_t1", "call_t2"].map(turnOf),
    );
    assert.notEqual(turnOf("call_t1"), turnOf("call_t2"));
    // Each task is told, from its start, in its turn.
    const told = of(out, "message").filter((r) => r.agent === "a-1" && r.kind === "task");
    assert.deepEqual(
      told.map((r) => [r.text, r.turn]),
      [
        ["Read the parser", turnOf("call_t1")],
        ["Read the lexer", turnOf("call_t2")],
      ],
    );
  });

  test("tell a task once that the subagent wrote before its start was taken", () => {
    const id = "7c0b100a-0000-4000-8000-00000000000a";
    const root = path.join(tmp, "early-told");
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
      // The second start, written before the call that made it, then again.
      .add("2026-11-06T13:05:00.500Z", "subagent.started", { toolCallId: "call_t2" }, { agentId: "a-1" })
      .sub("2026-11-06T13:05:00.700Z", "a-1", "call_t2", "user.message", {
        messageId: "um-e1",
        content: "Read the lexer",
      })
      .add(...task("2026-11-06T13:05:01.000Z", "am-2", "call_t2", "int-9", "Read the lexer"))
      .add("2026-11-06T13:05:02.000Z", "subagent.started", { toolCallId: "call_t2" }, { agentId: "a-1" })
      // An event of its that names no call.
      .add("2026-11-06T13:05:02.500Z", "assistant.message", grep("words", "am-s9", "call_g9"), { agentId: "a-1" })
      .sub("2026-11-06T13:05:03.000Z", "a-1", "call_t2", "assistant.message", grep("lexer", "am-s2", "call_g2"))
      // The first task's last event, written after the second start.
      .sub("2026-11-06T13:00:05.000Z", "a-1", "call_t1", "assistant.message", grep("tokens", "am-s3", "call_g3"));
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, e.lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
    const out: SourceRecord[] = [];
    copilot.read(copilot.discover(root), (r) => out.push(r));
    // Written before its call, it is in the turn being read: once.
    const lexer = of(out, "message").filter((r) => r.agent === "a-1" && r.text === "Read the lexer");
    const turnOf = (call: string) => of(out, "call").find((r) => r.id === call)?.turn;
    assert.deepEqual(
      lexer.map((r) => r.turn),
      [turnOf("call_t2")],
    );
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
