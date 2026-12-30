// What cost answers: the model requests in a scope priced by kind, counted
// by who made them or as asked, each response once however many parts it
// was written in, a fork's copies left to the session they are of, and the
// fresh start of each agent only where its first request is.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { isMissing, resolve, search, show, stamp } from "../lib/access.ts";
import { ArgumentError } from "../lib/errors.ts";
import { cost } from "../lib/spend.ts";
import type { CostAnswer, CostOptions, CostRow, RequestRow } from "../lib/spend.ts";
import { localHour, localZone } from "../lib/time.ts";
import { folderOf, put, session, text } from "./fixture/make.ts";
import { makeCountsOnly } from "./fixture/codex.ts";
import { homeIn, useEnv, withEnv } from "./fixture/env.ts";

const A = "cccc0001-0000-4000-8000-000000000001",
  K = "cccc0002-0000-4000-8000-000000000002",
  B = "cccc0003-0000-4000-8000-000000000003",
  C = "cccc0004-0000-4000-8000-000000000004",
  D = "cccc0005-0000-4000-8000-000000000005",
  E = "cccc0006-0000-4000-8000-000000000006",
  G = "cccc0007-0000-4000-8000-000000000007";
const T = (h: number, m = 0, s = 0) =>
  `2026-12-01T${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}.000Z`;
const at = (h: number, m = 0) => Date.parse(T(h, m)) / 1000;

let tmp: string;

// Opus 4.5: $5 a million input tokens, $25 output, $0.50 read from the
// cache; a write costs 1.25 times input for five minutes, twice for an hour.
const usage = (i: number, o: number, cr: number, cw: number, cw1h = 0) => ({
  usage: {
    input_tokens: i,
    output_tokens: o,
    cache_read_input_tokens: cr,
    cache_creation_input_tokens: cw,
    ...(cw1h && { cache_creation: { ephemeral_1h_input_tokens: cw1h, ephemeral_5m_input_tokens: cw - cw1h } }),
  },
});

before(() => {
  tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "coding-agent-timeline-cost-")));
  const home = path.join(tmp, "home");
  const projects = path.join(home, ".claude", "projects"),
    repo = path.join(home, "repo"),
    other = path.join(home, "other");

  // A: two requests of its own, the first written in two parts, $2.01 and
  // $2.00; a subagent's two, $1.46 and $0.65.
  const a = session(A, repo)
    .prompt(T(9), "Find the parser")
    .say(
      T(9, 0, 4),
      [text("Looking."), { type: "tool_use", id: "toolu_a1", name: "Agent", input: { description: "Look" } }],
      usage(2000, 20_000, 1_000_000, 100_000, 100_000),
    )
    .result(T(9, 5), "toolu_a1", [text("Done.")], false, { toolUseResult: { status: "completed", agentId: "look" } })
    .say(T(9, 6), [text("Found it.")], usage(0, 40_000, 2_000_000, 0));
  put(path.join(projects, folderOf(repo), `${A}.jsonl`), a.lines);
  const sub = session(A, repo, { tag: "s" })
    .prompt(T(9, 1), "Look around", { isSidechain: true })
    .say(T(9, 1, 5), [text("Reading.")], { ...usage(2000, 8000, 0, 200_000), sidechain: true })
    .say(T(9, 2), [text("Done.")], { ...usage(0, 8000, 400_000, 40_000), sidechain: true });
  put(path.join(projects, folderOf(repo), A, "subagents", "agent-look.jsonl"), sub.lines);

  // K: a fork of A, its copies of A's first request A's, then one of its own
  // at 14:00, $1.00.
  const k = session(K, repo)
    .raw(...a.lines.slice(0, 3))
    .prompt(T(14), "Go on")
    .say(T(14, 0, 5), [text("Going.")], usage(0, 40_000, 0, 0));
  put(path.join(projects, folderOf(repo), `${K}.jsonl`), k.lines);

  // B: another project, on a model with no price.
  const b = session(B, other)
    .prompt(T(16), "Hello")
    .say(T(16, 0, 5), [text("Hi.")], { ...usage(100, 100, 0, 0), model: "gpt-5.5-codex" });
  put(path.join(projects, folderOf(other), `${B}.jsonl`), b.lines);

  // Elsewhere, C: a subagent its first turn started, $1.00, which answers
  // after the second prompt, $2.00; and a request too small for a cent.
  const elsewhere = path.join(tmp, "elsewhere", ".claude", "projects"),
    par = path.join(home, "parallel");
  const c = session(C, par)
    .prompt(T(10), "Look long")
    .say(
      T(10, 0, 4),
      [{ type: "tool_use", id: "toolu_c1", name: "Agent", input: { description: "Long" } }],
      usage(0, 40_000, 0, 0),
    )
    .result(T(10, 0, 5), "toolu_c1", [text("Started.")], false, {
      toolUseResult: { status: "async_launched", agentId: "long" },
    })
    .prompt(T(10, 10), "Something else")
    .say(T(10, 10, 4), [text("Sure.")], usage(10, 10, 0, 0));
  put(path.join(elsewhere, folderOf(par), `${C}.jsonl`), c.lines);
  const long = session(C, par, { tag: "s" })
    .prompt(T(10, 0, 6), "Look long", { isSidechain: true })
    .say(T(10, 12), [text("Found.")], { ...usage(0, 80_000, 0, 0), sidechain: true });
  put(path.join(elsewhere, folderOf(par), C, "subagents", "agent-long.jsonl"), long.lines);

  // In Paris's clock change, D: a request at 2:30 in summer time, and one at
  // 2:30 again an hour later, in winter time.
  const d = session(D, par)
    .prompt("2026-10-25T00:20:00.000Z", "Over the change")
    .say("2026-10-25T00:30:00.000Z", [text("One.")], usage(0, 40_000, 0, 0))
    .say("2026-10-25T01:30:00.000Z", [text("Two.")], usage(0, 40_000, 0, 0));
  put(path.join(tmp, "clock", ".claude", "projects", folderOf(par), `${D}.jsonl`), d.lines);

  // In triggers, E: what each request read before it. Its agent's requests
  // read a prompt, a subagent's report, a notification after a failed
  // request, and a compaction; its subagent's, its task, a follow-up, and
  // nothing.
  const one = usage(0, 4000, 0, 0);
  const e = session(E, par)
    .prompt(T(11), "Start")
    .call(T(11, 0, 4), "toolu_e1", "Agent", { description: "Help" }, one)
    .result(T(11, 1), "toolu_e1", [text("Helped.")], false, { toolUseResult: { status: "completed", agentId: "help" } })
    .say(T(11, 1, 5), [text("Thanks.")], one)
    .prompt(
      T(11, 20),
      '<task-notification>\n<summary>Background command "npm test" completed</summary>\n</task-notification>',
      {
        origin: { kind: "task-notification" },
      },
    )
    .raw({
      type: "system",
      subtype: "api_error",
      uuid: "cccc0006-x1",
      sessionId: E,
      timestamp: T(11, 20, 1),
      level: "error",
      error: { message: "Overloaded" },
      retryAttempt: 1,
      maxRetries: 10,
      retryInMs: 500,
    })
    .say(T(11, 20, 5), [text("Tests pass.")], one)
    .raw({
      type: "system",
      subtype: "compact_boundary",
      uuid: "cccc0006-x2",
      sessionId: E,
      timestamp: T(11, 30),
      level: "info",
      content: "Conversation compacted",
      compactMetadata: { trigger: "auto", preTokens: 160_000 },
    })
    .prompt(T(11, 30, 1), "This session is being continued from a previous conversation.", {
      isCompactSummary: true,
      turnOrigin: "host_synthetic",
    })
    .say(T(11, 30, 5), [text("Going on.")], one)
    .prompt(
      T(11, 40),
      "<system-reminder>\nA session you started finished a turn.\n</system-reminder>\n\n<side-sessions-event>None of the sessions you started is working now.</side-sessions-event>",
      { turnOrigin: "host_synthetic" },
    )
    .say(T(11, 40, 5), [text("Noted.")], one);
  put(path.join(tmp, "triggers", ".claude", "projects", folderOf(par), `${E}.jsonl`), e.lines);
  const help = session(E, par, { tag: "s" })
    .prompt(T(11, 0, 5), "Help", { isSidechain: true })
    .say(T(11, 0, 6), [text("On it.")], { ...one, sidechain: true })
    .prompt(T(11, 0, 30), "Also the tests", { isSidechain: true, origin: { kind: "coordinator" } })
    .say(T(11, 0, 40), [text("And the tests.")], { ...one, sidechain: true })
    .say(T(11, 0, 50), [text("Done.")], { ...one, sidechain: true });
  put(path.join(tmp, "triggers", ".claude", "projects", folderOf(par), E, "subagents", "agent-help.jsonl"), help.lines);
});

/** Runs `f` on the sessions written in `config`: C alone elsewhere, D alone
 * in clock, E alone in triggers. */
function under<T>(config: "elsewhere" | "clock" | "triggers", f: () => T): T {
  return withEnv({ CLAUDE_CONFIG_DIR: path.join(tmp, config, ".claude") }, f);
}
const elsewhere = <T>(f: () => T) => under("elsewhere", f);

useEnv(() => homeIn(path.join(tmp, "home")));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

/** What cost answers, rows of R: CostRow, or RequestRow by request. */
const got = <R = CostRow>(o: CostOptions = {}) => {
  const a = cost({ all: true, ...o });
  assert.ok(!isMissing(a), JSON.stringify(a));
  return a as CostAnswer<R>;
};

test("prices each request by kind, and counts the sessions' own agents apart from their subagents", () => {
  const a = got({ until: at(12) });
  assert.deepEqual(a.total, {
    sessions: 1,
    requests: 4,
    cost: 6.12,
    costs: { input: 0.02, cacheWrite: 1.5, cacheWrite1h: 1, cacheRead: 1.7, output: 1.9 },
    tokens: { input: 4000, cacheWrite: 240_000, cacheWrite1h: 100_000, cacheRead: 3_400_000, output: 76_000 },
    context: { mean: 936_000, max: 2_000_000 },
    agents: 2,
    fresh: 3.47,
  });
  assert.deepEqual(
    a.rows!.map((r) => [r.who, r.requests, r.cost, r.agents, r.fresh]),
    [
      ["agent", 2, 4.01, 1, 2.01],
      ["subagent", 2, 2.11, 1, 1.46],
    ],
  );
  // A kind with no tokens is left out.
  assert.deepEqual(a.rows![1].costs, { input: 0.01, cacheWrite: 1.5, cacheRead: 0.2, output: 0.4 });
});

test("counts by agent, turn, session, model or time, the costliest first", () => {
  const byAgent = got({ until: at(12), by: ["agent"] });
  assert.deepEqual(
    byAgent.rows!.map((r) => [r.agent, r.cost]),
    [
      [`claude:${A}`, 4.01],
      [`claude:${A}/agent-look`, 2.11],
    ],
  );
  // A subagent's requests are in the turn of the call that started it.
  const byTurn = got({ until: at(12), by: ["turn"] });
  assert.deepEqual(
    byTurn.rows!.map((r) => [r.turn!.split("/").length, r.requests, r.cost]),
    [[2, 4, 6.12]],
  );
  assert.ok(byTurn.rows![0].turn!.startsWith(`claude:${A}/`));
  const twice = got({ by: ["session", "who"] });
  assert.deepEqual(
    twice.rows!.map((r) => [r.session, r.who, r.cost]),
    [
      [`claude:${A}`, "agent", 4.01],
      [`claude:${A}`, "subagent", 2.11],
      [`claude:${K}`, "agent", 1],
      [`claude:${B}`, "agent", 0],
    ],
  );
  assert.deepEqual(
    got({ by: ["hour"] }).rows!.map((r) => r.requests),
    [4, 1, 1],
  );
});

test("keeps whose requests were asked for, and those of the time asked for", () => {
  const subs = got({ who: "subagent" });
  assert.deepEqual(
    subs.rows!.map((r) => [r.who, r.cost]),
    [["subagent", 2.11]],
  );
  // From 9:06: A's last request, which is no fresh start.
  const late = got({ since: at(9, 6), until: at(12) });
  assert.deepEqual([late.total!.requests, late.total!.cost, late.total!.fresh], [1, 2, undefined]);
});

test("answers each side of a time apart", () => {
  const a = got({ split: at(12) });
  assert.equal(a.split, stamp(at(12)));
  assert.deepEqual([a.before!.sessions, a.before!.requests, a.before!.cost], [1, 4, 6.12]);
  assert.deepEqual([a.after!.sessions, a.after!.requests, a.after!.cost], [2, 2, 1]);
});

test("lists the models with no price, their requests counted, at no cost", () => {
  const a = got({ all: false, project: "other" });
  assert.deepEqual(a.unpriced, { "gpt-5.5-codex": 1 });
  assert.deepEqual(
    [a.total!.requests, a.total!.cost, a.total!.noPrice, a.total!.tokens],
    [1, 0, 1, { input: 100, output: 100 }],
  );
  // A request with a price is no request without one.
  assert.equal(got({ until: at(12) }).total!.noPrice, undefined);
});

test("holds the requests made in a window, or the turns started in it, whole", () => {
  // A's turn starts at 9:00; its requests run to 9:06.
  const made = got({ since: at(8), until: at(9, 3) });
  assert.deepEqual([made.total!.requests, made.total!.cost], [3, 4.12]);
  assert.deepEqual(made.window, {
    basis: "requests",
    zone: localZone(),
    since: stamp(at(8)),
    until: stamp(at(9, 3)),
  });
  const started = got({ since: at(8), until: at(9, 3), basis: "turns" });
  assert.deepEqual([started.total!.requests, started.total!.cost, started.window.basis], [4, 6.12, "turns"]);
  assert.equal(got({ since: at(9, 5), until: at(12), basis: "turns" }).total!.requests, 0);
  assert.equal(got({ since: at(9, 5), until: at(12) }).total!.requests, 1);
  assert.throws(
    () => cost({ all: true, basis: "days" }),
    (e) => e instanceof ArgumentError && e.arg === "basis",
  );
});

test("keeps a subagent's requests in the turn that started it, after the next prompt", () => {
  const byTurn = elsewhere(() => got({ by: ["turn"] }));
  assert.deepEqual(
    byTurn.rows!.map((r) => [r.requests, r.cost]),
    [
      [2, 3],
      [1, 0],
    ],
  );
  // From 10:05, the second turn alone; its prompt's time does not take the
  // subagent's late request.
  assert.equal(elsewhere(() => got({ since: at(10, 5), basis: "turns" })).total!.requests, 1);
  assert.equal(elsewhere(() => got({ since: at(10, 5) })).total!.requests, 2);
});

test("lists requests one by one, each with a reference show opens", () => {
  const a = got<RequestRow>({ until: at(12), by: ["request"] });
  assert.deepEqual(
    a.rows!.map((r) => r.cost),
    [2.01, 2, 1.46, 0.65],
  );
  const [top, , sub] = a.rows!;
  assert.deepEqual(
    [top.fresh, top.agent, top.context, top.model],
    [true, undefined, 1_102_000, "claude-opus-4-5-20251101"],
  );
  assert.match(top.response!, /^msg_/);
  assert.equal(sub.agent, `claude:${A}/agent-look`);
  assert.equal(sub.turn, top.turn);
  for (const r of a.rows!) {
    const found = resolve(r.request);
    assert.ok(!isMissing(found), JSON.stringify(found));
    assert.equal(found.type, "message");
  }
  // A request too small for a cent keeps what it cost.
  const small = elsewhere(() => got<RequestRow>({ by: ["request"], order: "time" }));
  assert.deepEqual(
    small.rows!.map((r) => r.cost),
    [1, 0.0003, 2],
  );
  assert.ok(small.rows!.every((r, k) => k === 0 || r.t >= small.rows![k - 1].t));
  assert.throws(
    () => cost({ all: true, by: ["request", "day"] }),
    (e) => e instanceof ArgumentError && e.arg === "by",
  );
});

test("sums the rows a limit leaves out, which add up to the total", () => {
  const a = got({ until: at(12), by: ["request"], limit: 1 });
  assert.equal(a.more, 3);
  assert.deepEqual(a.rest, { requests: 3, cost: 4.11, tokens: 2_698_000 });
  assert.equal(a.rows![0].cost + a.rest!.cost, a.total!.cost);
  assert.equal(got({ by: ["session"] }).rest, undefined);
});

test("ranks the rows by tokens, which need no price, or as asked", () => {
  assert.deepEqual(
    got({ by: ["session"], order: "input" }).rows!.map((r) => r.session),
    [`claude:${A}`, `claude:${B}`, `claude:${K}`],
  );
  assert.deepEqual(
    got({ by: ["session"] }).rows!.map((r) => r.session),
    [`claude:${A}`, `claude:${K}`, `claude:${B}`],
  );
  assert.throws(
    () => cost({ all: true, order: "size" }),
    (e) => e instanceof ArgumentError && e.arg === "order",
  );
});

test("keeps a session's, a subagent's or a turn's requests alone", () => {
  const of = (ref: string, o: CostOptions = {}) => {
    const a = cost({ of: ref, ...o });
    assert.ok(!isMissing(a), JSON.stringify(a));
    return a as CostAnswer;
  };
  const sub = of(`claude:${A}/agent-look`);
  assert.deepEqual([sub.total!.requests, sub.total!.cost], [2, 2.11]);
  assert.deepEqual([of(`claude:${A}`).total!.requests, of(`claude:${A}`).total!.cost], [4, 6.12]);
  const turn = got({ until: at(12), by: ["turn"] }).rows![0].turn!;
  assert.equal(of(turn).total!.requests, 4);
  // A turn by its prompt's number, as show takes it.
  assert.equal(of(`claude:${A}/#1`).total!.requests, 4);
  // One it cannot find is answered as show answers it, not as no request.
  const none = cost({ of: `claude:${A}/nosuchturn1` });
  assert.ok(isMissing(none) && none.error === "no-record", JSON.stringify(none));
  // A request is no turn: the answer names its turn.
  const request = got<RequestRow>({ until: at(12), by: ["request"] }).rows![0].request;
  assert.throws(
    () => cost({ of: request }),
    (e) => e instanceof ArgumentError && e.arg === "of" && /not a message's/.test(e.message),
  );
  assert.equal(got({ of: `claude:${A}` }).total!.requests, 4);
  assert.throws(
    () => cost({ project: "repo", of: `claude:${A}` }),
    (e) => e instanceof ArgumentError && e.arg === "project",
  );
  assert.throws(
    () => cost({ of: "not a reference" }),
    (e) => e instanceof ArgumentError && e.arg === "of",
  );
});

test("tells what each request read before it, each in one trigger", () => {
  const rows = under("triggers", () => got<RequestRow>({ by: ["request"], order: "time" })).rows!;
  assert.deepEqual(
    rows.map((r) => [r.agent ? "subagent" : "agent", r.trigger, r.gap ?? null, r.retries ?? 0, r.estimated ?? false]),
    [
      ["agent", "prompt", null, 0, false],
      ["subagent", "task", null, 0, false],
      ["subagent", "follow-up", 34, 0, false],
      ["subagent", "none", 10, 0, false],
      ["agent", "subagent", 61, 0, false],
      ["agent", "notification", 1140, 1, false],
      // The compaction's own request, which the transcript does not count,
      // and the request that reads its summary.
      ["agent", "compaction", 595, 0, true],
      ["agent", "compaction", 5, 0, false],
      ["agent", "notification", 600, 0, false],
    ],
  );
  // What each read last of its trigger opens, but nothing; the request that
  // made a summary, estimated, reads no record of the transcript.
  for (const r of rows) {
    if (r.trigger === "none" || r.estimated) assert.equal(r.after, undefined);
    else assert.ok(!isMissing(under("triggers", () => resolve(r.after!))), `${r.trigger}: ${r.after}`);
  }
  // Counted by trigger, the rows add up to the total, which says how much
  // of it is estimated.
  const by = under("triggers", () => got({ by: ["trigger"] }));
  assert.equal(by.rows!.length, 7);
  assert.equal(
    by.rows!.reduce((n, r) => n + r.requests, 0),
    by.total!.requests,
  );
  assert.equal(by.total!.estimated?.requests, 1);
  assert.deepEqual(by.rows!.find((r) => r.trigger === "compaction")!.estimated, by.total!.estimated);
  // Each trigger asked alone keeps the requests its row counts.
  for (const r of by.rows!)
    assert.deepEqual(
      [r.trigger, under("triggers", () => got({ triggers: [r.trigger!] })).total!.requests],
      [r.trigger, r.requests],
    );
  assert.equal(
    under("triggers", () => got({ triggers: ["prompt,notification"] })).total!.requests,
    by.rows!.filter((r) => r.trigger === "prompt" || r.trigger === "notification").reduce((n, r) => n + r.requests, 0),
  );
  // A's agent reads its subagent's report; the subagent goes on after its
  // task with nothing new.
  assert.deepEqual(
    got({ until: at(12), by: ["trigger", "who"] }).rows!.map((r) => [r.trigger, r.who, r.requests, r.cost]),
    [
      ["prompt", "agent", 1, 2.01],
      ["subagent", "agent", 1, 2],
      ["task", "subagent", 1, 1.46],
      ["none", "subagent", 1, 0.65],
    ],
  );
});

test("leaves out the asking session's current turn, and only it", () => {
  // Asked from C's second turn, at 10:10: its first turn's subagent answers
  // at 10:12 and stays in.
  const asked = elsewhere(() => got({ current: C, by: ["turn"], basis: "turns" }));
  assert.deepEqual(
    asked.rows!.map((r) => [r.requests, r.cost]),
    [[2, 3]],
  );
  assert.equal(elsewhere(() => got({ current: C })).total!.requests, 2);
});

test("ranks the cache writes as the rows count them, an hour's apart", () => {
  const writes = (order: string) =>
    got<RequestRow>({ until: at(12), by: ["request"], order }).rows!.map((r) => [
      r.tokens.cacheWrite ?? 0,
      r.tokens.cacheWrite1h ?? 0,
    ]);
  assert.deepEqual(writes("cacheWrite"), [
    [200_000, 0],
    [40_000, 0],
    [0, 100_000],
    [0, 0],
  ]);
  assert.deepEqual(writes("cacheWrite1h")[0], [0, 100_000]);
});

test("splits and counts by time at each turn's start, on turns", () => {
  const split = got({ basis: "turns", split: at(9, 3) });
  assert.deepEqual([split.before!.requests, split.after!.requests], [4, 2]);
  assert.deepEqual(
    got({ basis: "turns", by: ["day"] }).rows!.map((r) => r.requests),
    [6],
  );
});

test("orders hours by when they were, the hour a clock change repeats included", () => {
  withEnv({ TZ: "Europe/Paris" }, () =>
    assert.deepEqual(
      under("clock", () => got({ by: ["hour"] })).rows!.map((r) => [r.hour, r.requests]),
      [
        ["2026-10-25T02+02:00", 1],
        ["2026-10-25T02+01:00", 1],
      ],
    ),
  );
});

test("names an hour with its offset, so a clock change's repeated hour is two", () => {
  assert.ok(got({ by: ["hour"] }).rows!.every((r) => /T\d\d[+-]\d\d:\d\d$/.test(r.hour!)));
  // 1:30 on 1 Nov 2026, before and after the clocks go back.
  withEnv({ TZ: "America/New_York" }, () =>
    assert.deepEqual(
      [Date.parse("2026-11-01T05:30:00Z") / 1000, Date.parse("2026-11-01T06:30:00Z") / 1000].map(localHour),
      ["2026-11-01T01-04:00", "2026-11-01T01-05:00"],
    ),
  );
});

test("says how much of the output was reasoning, where the host says", () => {
  const codex = path.join(tmp, "codex-counts");
  withEnv({ CODEX_HOME: codex }, () => {
    const orchard = path.join(tmp, "home", "orchard");
    fs.mkdirSync(orchard, { recursive: true });
    makeCountsOnly(codex, orchard);
    const a = got({ all: false, project: "orchard" });
    assert.deepEqual(
      [a.total!.requests, a.total!.tokens, a.total!.reasoning, a.total!.cost],
      [3, { input: 12_400, cacheRead: 291_000, output: 1250 }, 130, 0.45],
    );
    // A host that does not say has none.
    assert.equal(got({ all: false, project: "repo" }).total!.reasoning, undefined);
  });
});

test("tells how hard each request's model was asked to reason, and how much of its output it reasoned in", () => {
  const studio = path.join(tmp, "home", "studio");
  const s = session(G, studio)
    .prompt(T(18), "Think hard")
    .say(T(18, 0, 5), [text("Thought.")], {
      ...usage(100, 1000, 0, 0),
      usage: { ...usage(100, 1000, 0, 0).usage, output_tokens_details: { thinking_tokens: 600 } },
      effort: "xhigh",
    })
    .prompt(T(18, 5), "Now quickly")
    .say(T(18, 5, 5), [text("Done.")], { ...usage(100, 200, 0, 0), effort: "low" });
  put(path.join(tmp, "home", ".claude", "projects", folderOf(studio), `${G}.jsonl`), s.lines);
  const a = got({ all: false, project: "studio", by: ["effort"] });
  assert.deepEqual(
    a.rows!.map((r) => [r.effort, r.requests]),
    [
      ["xhigh", 1],
      ["low", 1],
    ],
  );
  assert.equal(a.total!.reasoning, 600);
  const rows = got<RequestRow>({ all: false, project: "studio", by: ["request"], order: "time" }).rows!;
  assert.deepEqual(
    rows.map((r) => [r.effort, r.reasoning]),
    [
      ["xhigh", 600],
      ["low", undefined],
    ],
  );
});

test("says what a dimension or a whose it does not take is", () => {
  assert.throws(() => cost({ all: true, by: ["tool"] }), ArgumentError);
  assert.throws(() => cost({ all: true, triggers: ["mood"] }), ArgumentError);
  assert.throws(() => cost({ all: true, by: ["who", "model", "day"] }), ArgumentError);
  assert.throws(() => cost({ all: true, who: "user" }), ArgumentError);
});

test("cost names the session and opens the same prompt as search, even for a late subagent", () =>
  elsewhere(() => {
    const found = search({ all: true, query: "Look long", who: ["user"] });
    assert.ok(!isMissing(found));
    const first = found.hits[0].ref;
    for (const by of [["session"], ["turn"], ["who", "turn"]]) {
      const row = got({ by, who: "subagent", since: at(10, 5) }).rows![0];
      assert.deepEqual([row.title, row.prompt, row.ref], ["Look long", "Look long", first]);
      assert.ok(!isMissing(show(row.ref!)));
    }
    const next = got({ by: ["turn"], order: "time" }).rows![1];
    assert.deepEqual([next.title, next.prompt], ["Look long", "Something else"]);
    assert.notEqual(next.ref, first);
  }));

test("list prompts without a word and group costs by the redacted start of each turn", () => {
  const home = path.join(tmp, "starts");
  const repo = path.join(home, "fruit");
  const token = "ghp_" + "Ab1Cd2Ef3Gh4Ij5Kl6Mn7Op8Qr9St0Uv1Wx2";
  const s = session(A, repo)
    .prompt(T(9), "Pick   🍐 early")
    .say(T(9, 1), [text("Ok")], usage(0, 40000, 0, 0))
    .prompt(T(10), "Pick\n🍐 late")
    .say(T(10, 1), [text("Ok")], usage(0, 80000, 0, 0))
    .prompt(T(11), token + " is private")
    .say(T(11, 1), [text("Ok")], usage(0, 40000, 0, 0));
  put(path.join(home, ".claude", "projects", folderOf(repo), A + ".jsonl"), s.lines);
  withEnv(homeIn(home), () => {
    for (const filter of [{ who: ["user"] }, { kinds: ["human"] }]) {
      const list = search({ all: true, ...filter, limit: 2 });
      assert.ok(!isMissing(list));
      assert.equal(list.more, 1);
      assert.deepEqual(
        list.hits.map((h) => h.kind),
        ["human", "human"],
      );
      assert.match(list.hits[0].excerpt, /redacted/);
      assert.equal(list.hits[1].excerpt, "Pick 🍐 late");
    }
    const a = got({ by: ["prompt"], prefix: 6 });
    assert.deepEqual(
      a.rows!.map((r) => [r.prompt, r.cost]),
      [
        ["Pick 🍐", 3],
        ["[redac", 1],
      ],
    );
    assert.equal(got({ by: ["prompt"] }).rows!.length, 3);
    assert.throws(() => got({ prefix: 2 }), /prompt/);
  });
  const a = elsewhere(() => got({ by: ["prompt"], who: "subagent" }));
  assert.deepEqual(
    a.rows!.map((r) => r.prompt),
    ["Look long"],
  );
});
