// Two ways of working compared over a page's data: a person's turns, what
// each took, and the medians of two groups with their intervals.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { FOLLOW_UP, compare, personTurns } from "../lib/comparison.ts";
import type { CompareData } from "../lib/comparison.ts";

// A prompt of session s at t, of kind k, ended at e.
const prompt = (s: number, t: number, k: number, e: number, extra: object = {}) => ({
  id: "",
  s,
  t,
  e,
  k,
  x: "",
  br: "",
  tk: [0, 0, 0, 0, 0],
  m: "",
  c: 0,
  ...extra,
});
// A call: its start, seconds, session, flags (1 a subagent's, 2 failed, 8
// asks the person) and prompt.
const call = (t: number, secs: number, s: number, flags: number, p: number) => [t, secs * 10, 0, s, flags, 0, 0, p];
const session = (p = 0, host?: string) => ({ id: `s${p}`, title: "", p, entry: "cli", a: 0, b: 0, cost: 0, host });
const data = (o: Record<string, unknown>) =>
  ({ sessions: [session()], projects: ["shop"], prompts: [], calls: [], ...o }) as unknown as CompareData;

describe("a person's turns", () => {
  const d = data({
    prompts: [
      prompt(0, 0, 0, 50, { tk: [10, 5, 80, 5, 2], c: 1, sc: 0.25, cx: 95, m: "opus" }),
      // A notification, which goes on the turn before it.
      prompt(0, 60, 4, 70, { tk: [1, 1, 0, 0, 1], c: 0.1 }),
      // A prompt that made no request, as /clear.
      prompt(0, 200, 1, 230),
      prompt(0, 300, 1, 310, { tk: [1, 1, 0, 0, 1], c: 0.2 }),
    ],
    calls: [
      // The agent asks the person, who answers 20 s later.
      call(10, 20, 0, 8, 0),
      // A subagent's call fails.
      call(12, 1, 0, 3, 0),
      // A call that ends after the agent's last message.
      call(300, 15, 0, 0, 3),
    ].flat(),
  });
  const turns = personTurns(d);

  test("run from a person's prompt to their next, the others between included", () => {
    assert.deepEqual(
      turns.map((t) => t.prompts),
      [[0, 1], [3]],
    );
    const [first] = turns;
    assert.equal(first.cost, 1.1);
    assert.equal(first.tokens, 102);
    assert.equal(first.requests, 3);
    assert.equal(first.context, 95);
    assert.equal(first.cached, 80 / 96);
    assert.equal(first.subagents, true);
    assert.equal(first.failed, 1);
  });

  test("count the agent's time without the person's answers, and the person's reply before", () => {
    const [first, last] = turns;
    // 50 s to its last message, 20 of them waiting; then 10 s on the notification.
    assert.equal(first.agent, 40);
    assert.equal(first.waits, 20);
    assert.equal(first.reply, null);
    // From the end of the turn before, which made no request, and to the end of its call.
    assert.equal(last.reply, 70);
    assert.equal(last.agent, 15);
  });
});

test("a turn's cost is unknown where a model it used has no price, and subagents tell by their calls", () => {
  const d = data({
    prompts: [
      prompt(0, 0, 0, 10, { tk: [1, 1, 0, 0, 2], c: 0.5, mr: { "claude-opus-5-5": 1, "local-model": 1 } }),
      prompt(0, 20, 0, 30, { tk: [1, 1, 0, 0, 1], c: 0.5, m: "<synthetic>" }),
    ],
    // A subagent's call, on a model so cheap its cost rounds to nothing.
    calls: call(22, 1, 0, 1, 1),
  });
  const [first, second] = personTurns(d, (m) => m.startsWith("claude-"));
  assert.equal(first.cost, null);
  assert.equal(second.cost, 0.5);
  assert.deepEqual([first.subagents, second.subagents], [false, true]);
  // A turn still running is left out.
  const c = compare(
    d,
    () => true,
    () => false,
    0,
    () => true,
    (s, t) => t >= 20,
  );
  assert.equal(c.groups[0].turns, 1);
});

describe("a turn's work", () => {
  const TK = { tk: [1, 1, 0, 0, 1] };
  // A call of tool 1 with detail 1, at t, of these seconds and flags, in prompt p.
  const work = (t: number, secs: number, flags: number, p: number) => [t, secs * 10, 0, 0, flags, 1, 1, p];
  const d = data({
    checkKinds: ["test", "build", "lint", "types"],
    prompts: [prompt(0, 0, 0, 90, TK), prompt(0, 100, 0, 200, TK)],
    calls: [
      // An edit, then a test that passed.
      work(10, 1, 16, 0),
      work(20, 1, 32, 0),
      // A call fails and is made again, nothing edited between.
      work(110, 1, 2, 1),
      work(120, 1, 2 | 1024, 1),
      // Two slow calls at once: 50 seconds, not 80.
      work(130, 40, 0, 1),
      work(140, 40, 0, 1),
    ].flat(),
  });

  test("says what came of it, whether it made a failed call again, and its slow time once", () => {
    const [a, b] = personTurns(d);
    assert.deepEqual([a.outcome, a.edited, a.loop], ["verified", true, false]);
    assert.deepEqual([b.outcome, b.edited, b.loop, b.slow], ["unedited", false, true, 50]);
  });

  test("is not read from a page built before the work's flags", () => {
    const [a] = personTurns({ ...d, checkKinds: undefined });
    assert.deepEqual([a.outcome, a.edited, a.loop], [null, null, null]);
  });
});

describe("two groups compared", () => {
  // Six sessions of cheap turns, six of dear ones, and the second group's
  // four turns of another session.
  const sessions = Array.from({ length: 13 }, (_, i) => session(i < 6 ? 0 : 1, i === 12 ? "codex" : undefined));
  const prompts = sessions.map((_, s) =>
    prompt(s, 100 * s, 0, 100 * s + 10, { tk: [0, 0, 0, 0, 1], c: s < 6 ? 1 + s / 100 : 10 + s / 100, m: "m" }),
  );
  const now = 100 * 86400;
  const merged = (ws: number[], m: number, extra: object = {}) => ({ ws, m, rq: 1, co: 2, ad: 100, de: 0, ...extra });
  const d = data({
    sessions,
    projects: ["shop", "lab"],
    prompts,
    prs: [
      merged([0], 0, { lt: 1 }),
      // Worked on by both groups.
      merged([0, 6], 0, { lt: 0 }),
      // Still in its days.
      merged([6], now - FOLLOW_UP + 1),
      // Not merged, or with no request on it: no unit.
      { ws: [6], rq: 1, co: 9, ad: 1, de: 0 },
      merged([6], 0, { rq: undefined }),
    ],
  });
  const c = compare(
    d,
    (s) => s < 6,
    (s) => s >= 6,
    now,
  );

  test("says what each holds", () => {
    const [a, b] = c.groups;
    assert.deepEqual([a.sessions, a.turns, a.prs], [6, 6, 2]);
    assert.deepEqual([b.sessions, b.turns, b.prs], [7, 7, 2]);
    assert.deepEqual(a.projects, [["shop", 1]]);
    assert.deepEqual(b.hosts, [
      ["claude", 0.86],
      ["codex", 0.14],
    ]);
    assert.deepEqual(a.lasting, { settled: 2, lasted: 1, waiting: 0 });
    assert.deepEqual(b.lasting, { settled: 1, lasted: 0, waiting: 1 });
  });

  test("marks apart only the measures whose intervals share no value", () => {
    assert.equal(c.turn.cost.apart, true);
    assert.ok(c.turn.cost.a!.high! < c.turn.cost.b!.low!);
    assert.equal(c.turn.requests.apart, false);
    // None ran subagents: a share of 0, its interval from 0.
    assert.equal(c.turn.subagents.a!.mid, 0);
    assert.equal(c.turn.subagents.a!.low, 0);
    assert.ok(c.turn.subagents.a!.high! > 0.3);
    // A reply needs a turn before it in the same session: none here.
    assert.equal(c.turn.reply.a, null);
  });

  test("gives no interval under six units", () => {
    assert.equal(c.pr.cost.a!.n, 2);
    assert.equal(c.pr.cost.a!.low, null);
    assert.equal(c.pr.cost.a!.enough, false);
    assert.equal(c.pr.cost.apart, false);
    assert.equal(c.pr.size.a!.mid, 2);
  });

  test("keeps work by its time, as a split does", () => {
    const split = compare(
      d,
      (_, t) => t < 600,
      (_, t) => t >= 600,
      now,
    );
    assert.equal(split.groups[0].turns, 6);
    assert.equal(split.groups[1].turns, 7);
    // The pull requests merged at 0 are the first side's.
    assert.equal(split.groups[0].prs, 2);
    assert.equal(split.groups[1].prs, 1);
  });
});
