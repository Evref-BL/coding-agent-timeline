// What cost answers: the model requests in a scope priced by kind, counted
// by who made them or as asked, each response once however many parts it
// was written in, a fork's copies left to the session they are of, and the
// fresh start of each agent only where its first request is.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { isMissing, stamp } from "../lib/access.ts";
import { ArgumentError } from "../lib/errors.ts";
import { cost } from "../lib/spend.ts";
import type { CostAnswer, CostOptions } from "../lib/spend.ts";
import { session, text } from "./fixture/make.ts";
import { makeCountsOnly } from "./fixture/codex.ts";

const A = "cccc0001-0000-4000-8000-000000000001",
  K = "cccc0002-0000-4000-8000-000000000002",
  B = "cccc0003-0000-4000-8000-000000000003";
const T = (h: number, m = 0, s = 0) =>
  `2026-12-01T${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}.000Z`;
const at = (h: number, m = 0) => Date.parse(T(h, m)) / 1000;

let tmp: string;
const saved = {
  HOME: process.env.HOME,
  USERPROFILE: process.env.USERPROFILE,
  CLAUDE_CONFIG_DIR: process.env.CLAUDE_CONFIG_DIR,
  CODEX_HOME: process.env.CODEX_HOME,
};
const folderOf = (cwd: string) => cwd.replace(/[^a-zA-Z0-9]/g, "-");

/** Writes a transcript last changed when its last record was. */
function put(file: string, lines: readonly unknown[]): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, lines.map((l) => JSON.stringify(l) + "\n").join(""));
  const times = lines.map((l) => (l as { timestamp?: string }).timestamp).filter((t) => t !== undefined);
  const last = new Date(times.sort().at(-1)!);
  fs.utimesSync(file, last, last);
}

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
  process.env.HOME = home;
  process.env.USERPROFILE = home;
  process.env.CLAUDE_CONFIG_DIR = path.join(home, ".claude");
  process.env.CODEX_HOME = path.join(home, ".codex");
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
});

after(() => {
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  fs.rmSync(tmp, { recursive: true, force: true });
});

const got = (o: CostOptions = {}) => {
  const a = cost({ all: true, ...o });
  assert.ok(!isMissing(a), JSON.stringify(a));
  return a as CostAnswer;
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
  const byTurn = got({ until: at(12), by: ["turn"] });
  assert.equal(byTurn.rows!.length, 2);
  assert.ok(byTurn.rows!.every((r) => r.turn!.startsWith(`claude:${A}/`)));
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
  assert.deepEqual([a.total!.requests, a.total!.cost, a.total!.tokens], [1, 0, { input: 100, output: 100 }]);
});

test("says how much of the output was reasoning, where the host says", () => {
  const was = process.env.CODEX_HOME;
  process.env.CODEX_HOME = path.join(tmp, "codex-counts");
  try {
    const orchard = path.join(tmp, "home", "orchard");
    fs.mkdirSync(orchard, { recursive: true });
    makeCountsOnly(process.env.CODEX_HOME, orchard);
    const a = got({ all: false, project: "orchard" });
    assert.deepEqual(
      [a.total!.requests, a.total!.tokens, a.total!.reasoning, a.total!.cost],
      [3, { input: 12_400, cacheRead: 291_000, output: 1250 }, 130, 0.45],
    );
    // A host that does not say has none.
    assert.equal(got({ all: false, project: "repo" }).total!.reasoning, undefined);
  } finally {
    process.env.CODEX_HOME = was;
  }
});

test("says what a dimension or a whose it does not take is", () => {
  assert.throws(() => cost({ all: true, by: ["tool"] }), ArgumentError);
  assert.throws(() => cost({ all: true, by: ["who", "model", "day"] }), ArgumentError);
  assert.throws(() => cost({ all: true, who: "user" }), ArgumentError);
});
