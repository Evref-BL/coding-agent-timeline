// The probes' generated pages, scripts/probe/generate.ts: the same seed and
// size give the same data, which keeps to the contract, in its orders and
// with references that agree.
import assert from "node:assert/strict";
import { test } from "node:test";
import { CALL, pageData, readData, type PageData } from "../lib/data.ts";
import { generate } from "../scripts/probe/generate.ts";

const SEEDS = [1, 2];
const made = (seed: number) => generate({ sessions: 60, seed, days: 3 });

/** Asserts that each of `xs` comes after the one before it, or with it. */
function ordered<T>(what: string, xs: T[], key: (x: T) => number[]) {
  for (let i = 1; i < xs.length; i++) {
    const a = key(xs[i - 1]),
      b = key(xs[i]);
    const k = a.findIndex((x, j) => x !== b[j]);
    assert.ok(k < 0 || a[k] < b[k], `${what} ${i - 1} and ${i} are out of order: ${a.join(",")} then ${b.join(",")}`);
  }
}

/** The calls, each as its 8 integers. */
const callsOf = (d: PageData) =>
  Array.from({ length: d.calls.length / CALL.size }, (_, i) => d.calls.slice(i * CALL.size, (i + 1) * CALL.size));

test("a seed and a size give the same data each time, and another seed other data", () => {
  const data = generate({ sessions: 40, seed: 3 });
  assert.deepEqual(generate({ sessions: 40, seed: 3 }), data);
  assert.notDeepEqual(generate({ sessions: 40, seed: 4 }), data);
  assert.equal(data.sessions.length, 40);
});

test("the generated data keeps to the contract, which names each of its fields", () => {
  for (const seed of SEEDS) {
    const data = made(seed);
    const r = readData(data);
    assert.deepEqual([r.problems, r.warnings], [undefined, undefined], `seed ${seed}`);
    assert.deepEqual(pageData.parse(data), data, `seed ${seed}`);
  }
});

test("the generated data is in the orders the contract states", () => {
  for (const seed of SEEDS) {
    const d = made(seed);
    ordered("sessions", d.sessions, (s) => [s.a]);
    d.sessions.forEach((s, i) => assert.ok(s.f == null || s.f < i, `session ${i} comes before its source`));
    ordered("prompts", d.prompts, (p) => [p.s, p.t]);
    ordered("calls", callsOf(d), (c) => [c[CALL.start]]);
    ordered("subagents' prompts", d.agentPrompts!, (p) => [p.t]);
    ordered("compactions", d.compactions!, (c) => [c[0]]);
    ordered("API errors", d.apiErrors!, (e) => [e[0]]);
  }
});

test("the generated data's references agree with each other", () => {
  for (const seed of SEEDS) {
    const d = made(seed),
      calls = callsOf(d),
      failed = new Set(Array.from({ length: d.fails.length / 4 }, (_, i) => d.fails[i * 4]));
    calls.forEach((c, i) => {
      const session = c[CALL.session],
        prompt = c[CALL.prompt],
        agent = d.callAgents![i];
      if (prompt >= 0) assert.equal(d.prompts[prompt].s, session, `call ${i}'s prompt is of another session`);
      assert.equal(!!(c[CALL.flags] & 1), agent > 0, `call ${i} is a subagent's by its flags only`);
      if (agent > 0) assert.equal(d.agents![agent - 1][0], session, `call ${i}'s subagent is of another session`);
      assert.equal(!!(c[CALL.flags] & 2), failed.has(i), `call ${i} failed by its flags or its fails only`);
    });
    d.agents!.forEach(([session, call], g) =>
      assert.equal(calls[call][CALL.session], session, `subagent ${g} was started by another session's call`),
    );
    for (const [what, list] of [
      ["commit", d.commits.map((c) => [c[4], c[5]])],
      ["pull request", d.prs.map((p) => [p.s, p.k])],
    ] as const)
      list.forEach(([s, k], i) => {
        assert.equal(s < 0, k < 0, `${what} ${i} has a session and no turn, or a turn and no session`);
        if (k >= 0) assert.equal(d.prompts[k].s, s, `${what} ${i}'s turn is of another session`);
      });
    assert.ok(
      d.commits.some((c) => c[4] < 0),
      "a commit outside any session",
    );
    assert.ok(
      d.prs.some((p) => p.s < 0),
      "a pull request outside any session",
    );
  }
});
