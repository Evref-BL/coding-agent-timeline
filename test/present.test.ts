// What happens now: the events the live page is told, made of transcripts as
// they grow, of both hosts, and of what a plugin tells.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, before, beforeEach, test } from "node:test";
import { chooseClaudeHomes, tailOf } from "../lib/discovery.ts";
import { claude } from "../lib/hosts/claude.ts";
import { codex } from "../lib/hosts/codex.ts";
import { QUIET, apply, nothing, runs, running, standing } from "../lib/now.ts";
import type { Event, Now } from "../lib/now.ts";
import { Asking, CALLS_KEPT, Recorder, Transcripts } from "../lib/present.ts";
import type { SourceRecord } from "../lib/sources.ts";
import type { Plugin } from "../lib/types.ts";
import * as pharo from "../plugins/pharo.ts";
import { LiveMachine, QUERY } from "./fixture/live.ts";
import type { LiveAgent } from "./fixture/live.ts";
import { setEnv } from "./fixture/env.ts";

let dir: string,
  machine: LiveMachine,
  recorder: Recorder,
  transcripts: Transcripts,
  asking: Asking,
  undo: () => void,
  t: number;
/** What a page that was sent every event holds. */
let page: Now;

before(() => {
  process.env.TZ = "Europe/Paris";
});
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "cat-present-"));
  t = Date.now() - 60_000;
  machine = new LiveMachine(dir, () => t);
  undo = setEnv(machine.env);
  open();
});
afterEach(() => {
  undo();
  fs.rmSync(dir, { recursive: true, force: true });
});

/** Starts to look, as the server does for a page that opens. */
function open(plugin: Plugin = machine.plugin): void {
  recorder = new Recorder([plugin]);
  transcripts = new Transcripts(recorder);
  asking = new Asking(recorder, [plugin]);
  page = nothing();
}

/** Looks `after` seconds later, and answers the events, which the page
 * applied to what it held. */
async function look(after = 1): Promise<Event[]> {
  t += after * 1000;
  // Sessions are looked for less often than read: here, each time.
  (transcripts as unknown as { found: number }).found = 0;
  transcripts.look(t / 1000);
  await asking.ask(
    () => t / 1000,
    () => {},
  );
  const events = JSON.parse(JSON.stringify(recorder.take())) as Event[];
  for (const e of events) apply(page, e);
  assert.deepEqual(page, JSON.parse(JSON.stringify(recorder.now)), "the page holds what the server does");
  return events;
}
const kinds = (events: Event[]) => events.map((e) => e.is);
const agentOf = (a: LiveAgent) => page.actors[a.id];
const isNow = (a: LiveAgent) => standing(agentOf(a), running(page).get(a.id) ?? [], t / 1000);

for (const reader of [claude, codex]) {
  const { host } = reader;
  const start = (title?: string) => (host === "claude" ? machine.claude("shop", title) : machine.codex("shop"));
  const shell = (command: string): [string, unknown] =>
    host === "claude" ? ["Bash", { command }] : ["exec_command", { cmd: command }];

  test(`${host}: a turn, line by line: a prompt, a call, its answer, the last words`, async () => {
    const a = start();
    a.prompt("Fix the price list");
    assert.deepEqual(kinds(await look()), ["actor", "actor", "said", "works"]);
    assert.equal(agentOf(a).name, "Fix the price list");
    assert.equal(agentOf(a).project, "shop");
    assert.deepEqual(
      [agentOf(a).said!.who, agentOf(a).said!.text, isNow(a)],
      ["person", "Fix the price list", "works"],
    );
    assert.deepEqual(await look(), [], "nothing was added");

    a.call("c1", ...shell("npm test"));
    const made = t / 1000;
    assert.deepEqual(kinds(await look()), ["call"]);
    const call = page.calls[`${a.id}/c1`];
    assert.deepEqual([call.detail, call.t, call.end, runs(call)], ["npm test", made, null, true]);

    a.answer("c1", "Error: 2 of 40 tests failed", true);
    const ended = t / 1000;
    assert.deepEqual(kinds(await look()), ["answer"]);
    assert.deepEqual([page.calls[call.id].end, page.calls[call.id].ok], [ended, false]);
    assert.match(page.calls[call.id].why!, /tests failed/);

    a.done("Two tests still fail.");
    assert.deepEqual(kinds(await look()).at(-1), "rests");
    assert.deepEqual([isNow(a), agentOf(a).rested!.how, agentOf(a).said!.who], ["rests", "done", "self"]);
  });

  test(`${host}: a subagent has its parent's task, works, and answers`, async () => {
    const a = start();
    a.prompt("Look at the prices");
    await look();
    const sub = a.subagent("c1", "Find the totals", "Find where the totals are summed, and say in which file.");
    const events = await look();
    assert.equal(agentOf(sub).session, a.id);
    // Named by the call that started it; Codex's by the nickname it gives.
    assert.equal(agentOf(sub).name, host === "claude" ? "Find the totals" : "Euclid");
    assert.deepEqual([agentOf(sub).said!.who, agentOf(sub).said!.from], ["agent", a.id]);
    assert.ok(events.some((e) => e.is === "tied" && e.to === sub.id));
    sub.call("s1", ...shell("rg total"));
    await look();
    assert.equal(running(page).get(sub.id)!.length, 1);
    sub.answer("s1", "src/cart.ts");
    sub.done("In src/cart.ts.");
    a.ended("c1", sub, "In src/cart.ts.");
    await look();
    assert.deepEqual([isNow(sub), isNow(a)], ["rests", "works"]);
    // It leaves after a while; its session, which works on, stays.
    a.say("I read it now.");
    await look(200);
    assert.deepEqual([agentOf(sub).left, agentOf(a).left], [true, false]);
  });

  test(`${host}: a transcript's tail gives the records a whole read does`, () => {
    const a = start();
    a.prompt("Fix the price list");
    a.call("c0", ...shell("ls"));
    const source = reader.discover().find((s) => s.id === a.session)!;
    const tail = tailOf(source, { id: "", locator: a.file, run: null }, 1 << 20)!;
    const got: SourceRecord[] = [];
    const more = () =>
      tail.more(
        (r) => got.push(r),
        () => {},
      );
    more();
    for (let i = 1; i < 6; i++) {
      t += 1000;
      a.answer(`c${i - 1}`, `answer ${i}`, i % 2 === 0);
      more();
      a.call(`c${i}`, ...shell(`echo ${i}`));
      more();
    }
    a.done("Done.");
    more();
    const whole: SourceRecord[] = [];
    reader.read([source], (r) => whole.push(r));
    const said = (records: SourceRecord[]) =>
      records.flatMap((r) =>
        r.type === "call"
          ? [["call", r.t, r.id, r.name, r.input]]
          : r.type === "result"
            ? [["result", r.t, r.call, r.outcome]]
            : r.type === "message"
              ? [["message", r.t, r.role, r.kind, r.text]]
              : [],
      );
    assert.ok(said(got).length >= 13);
    assert.deepEqual(said(got), said(whole));
  });
}

test("a line half written waits for its end", async () => {
  const a = machine.claude("shop");
  a.prompt("Fix it");
  await look();
  const line = JSON.stringify({
    type: "assistant",
    uuid: "u9",
    sessionId: a.session,
    timestamp: new Date(t).toISOString(),
    message: { id: "m9", role: "assistant", content: [{ type: "text", text: "Né" }], usage: {} },
  });
  const bytes = Buffer.from(line + "\n");
  // Cut inside the é, which takes two bytes.
  const at = bytes.indexOf(0xc3) + 1;
  fs.appendFileSync(a.file, bytes.subarray(0, at));
  assert.deepEqual(await look(), []);
  fs.appendFileSync(a.file, bytes.subarray(at));
  await look();
  assert.equal(agentOf(a).said!.text, "Né");
});

test("a call a plugin tells first is the transcript's, once it is written", async () => {
  machine.database("orders");
  const a = machine.codex("shop");
  a.prompt("Count the orders");
  await look();
  machine.asked("orders", a, "q1", "query");
  let events = await look();
  const told = events.find((e) => e.is === "call")!.call;
  assert.deepEqual([told.uses, told.actor, runs(told)], ["stores/databases/orders", a.id, true]);
  a.call("q1", QUERY, { sql: "select count(*)" });
  // The host writes it with the time it was made.
  events = await look();
  assert.ok(events.some((e) => e.is === "same" && e.id === told.id));
  const call = page.calls[`${a.id}/q1`];
  assert.equal(call.uses, "stores/databases/orders");
  assert.equal(Object.keys(page.calls).length, 1);
  machine.answered("orders", "q1");
  a.answer("q1", "12");
  await look();
  assert.deepEqual([page.calls[call.id].ok, page.resources["stores/databases/orders"].sessions], [true, [a.id]]);

  // One a transcript told before its plugin did is tied to its resource.
  a.call("q2", QUERY, { sql: "select 1" });
  await look();
  assert.equal(page.calls[`${a.id}/q2`].uses, null);
  machine.asked("orders", a, "q2", "query");
  await look();
  assert.equal(page.calls[`${a.id}/q2`].uses, "stores/databases/orders");
  assert.equal(Object.keys(page.calls).length, 2);

  // How it ended is the transcript's word, a failure too.
  machine.answered("orders", "q2");
  a.answer("q2", "Error: no such table", true);
  await look();
  assert.equal(page.calls[`${a.id}/q2`].ok, false);
});

for (const host of ["claude", "codex"] as const)
  for (const [first, then] of [
    ["orders", "prices"],
    ["prices", "orders"],
  ])
    for (const together of [true, false])
      for (const seen of ["before", "after"] as const)
        test(`${host}: of two calls of one message, on ${first} then ${then}, ${together ? "run at once" : "one after the other"}, told ${seen} their transcript, each has its own`, async () => {
          machine.database("orders");
          machine.database("prices");
          const a = machine[host]("shop"),
            uses = (id: string) => page.calls[`${a.id}/${id}`].uses;
          a.prompt("Count both");
          await look();
          const [q1, q2] = [`stores/databases/${first}`, `stores/databases/${then}`];
          const written = () => {
            a.call("q1", QUERY, { sql: "select 1", database: first });
            a.call("q2", QUERY, { sql: "select 1", database: then });
          };
          if (seen === "after") written();
          machine.asked(first, a, "q1", "query");
          if (together) machine.asked(then, a, "q2", "query");
          await look();
          if (seen === "before") {
            // The host dates them as the model made them.
            t -= 1000;
            written();
            t += 1000;
            await look();
          }
          assert.deepEqual([uses("q1"), uses("q2")], [q1, together ? q2 : null]);
          await look(5);
          machine.answered(first, "q1");
          if (!together) machine.asked(then, a, "q2", "query");
          await look(5);
          machine.answered(then, "q2");
          a.answer("q1", "1");
          a.answer("q2", "1");
          await look();
          assert.deepEqual([uses("q1"), uses("q2")], [q1, q2]);
          assert.equal(Object.keys(page.calls).length, 2);
        });

for (const reported of ["tool_call", "evaluate"])
  test(`a forwarded evaluation appears once when the image reports ${reported}`, async () => {
    const a = machine.claude("shop");
    a.prompt("Count the pears");
    const host = "mcp__pharo__tool_call";
    a.call("c1", host, { image: "pears", name: "evaluate", arguments: { code: "1" } });
    a.call("c2", "mcp__pharo__evaluate", { image: "pears", code: "2" });
    a.call("c3", "mcp__pharo__image_call", { image: "pears", tool: "evaluate", arguments: { code: "3" } });
    // The image reports the call through tool_call last, at the same time.
    const running = (tool: string) => ({ tool, started: new Date(t).toISOString(), running: true as const });
    const images = pharo.imagesNow([
      {
        name: "shop-pears",
        running: true,
        sessions: [{ id: a.session, calls: [running("evaluate"), running("evaluate"), running(reported)] }],
      },
    ]);
    open({ ...pharo, now: () => Promise.resolve(images) });
    await look();
    assert.deepEqual(
      Object.values(page.calls).map((c) => [c.name, c.tool, c.uses]),
      [
        [host, "pharo · evaluate", "pharo/images/shop-pears"],
        ["mcp__pharo__evaluate", "pharo · evaluate", "pharo/images/shop-pears"],
        ["mcp__pharo__image_call", "pharo · evaluate", "pharo/images/shop-pears"],
      ],
    );
  });

test("a call of another server's tool of the same name is not the plugin's", async () => {
  machine.database("orders");
  const a = machine.claude("shop");
  a.prompt("Count the orders");
  a.call("c1", "mcp__library__query", { text: "select count" });
  machine.asked("orders", a, "q1", "query");
  await look();
  assert.equal(page.calls[`${a.id}/c1`].uses, null);
  assert.equal(Object.keys(page.calls).length, 2);
});

test("where the calls do not say which resource each uses, none is given another's", async () => {
  machine.database("orders");
  machine.database("prices");
  const a = machine.claude("shop"),
    uses = () => Object.values(page.calls).map((c) => c.uses);
  a.prompt("Count both");
  a.call("q1", QUERY, { sql: "select 1" });
  a.call("q2", QUERY, { sql: "select 1" });
  await look();
  machine.asked("prices", a, "q2", "query");
  await look();
  assert.deepEqual(uses(), [null, null], "either may be the one told");
  machine.asked("orders", a, "q1", "query");
  await look();
  assert.deepEqual(uses(), [null, null]);
  for (const [id, on] of [
    ["q1", "orders"],
    ["q2", "prices"],
  ]) {
    machine.answered(on, id);
    a.answer(id, "1");
  }
  await look(10);
  // Both on one: which is which changes nothing.
  a.call("q3", QUERY, { sql: "select 1" });
  a.call("q4", QUERY, { sql: "select 1" });
  machine.asked("orders", a, "q3", "query");
  machine.asked("orders", a, "q4", "query");
  await look();
  assert.deepEqual(uses(), [null, null, "stores/databases/orders", "stores/databases/orders"]);
});

test("a plugin's call whose end is not known is as old as it is, and what left is not told again", async () => {
  const a = machine.claude("shop");
  a.prompt("Count the orders");
  await look();
  const at = t / 1000,
    told = (calls: { t: number; end?: number }[]): Plugin => ({
      ...machine.plugin,
      now: () =>
        Promise.resolve({
          databases: [
            {
              name: "orders",
              running: true,
              sessions: [a.session],
              calls: calls.map((c) => ({ session: a.session, tool: "query", running: false, ...c })),
            },
          ],
        }),
    });
  open(told([{ t: at - 3 * 86400 }, { t: at - 60 }]));
  await look();
  assert.deepEqual(
    Object.values(page.calls).map((c) => [c.t, c.lost]),
    [[at - 60, true]],
  );
  assert.equal(page.resources["stores/databases/orders"].last, at - 60);

  // More than are kept: those past them go once.
  open(told(Array.from({ length: CALLS_KEPT + 40 }, (_, i) => ({ t: at - 600 + i, end: at - 599 + i }))));
  await look();
  await look();
  assert.equal(Object.keys(page.calls).length, CALLS_KEPT);
  assert.deepEqual(await look(), []);
});

test("a plugin that no longer answers leaves nothing said to go on", async () => {
  machine.database("orders");
  const a = machine.codex("shop");
  a.prompt("Count the orders");
  await look();
  machine.asked("orders", a, "q1", "query");
  await look();
  const { plugin } = machine;
  let hears = false;
  open({ ...plugin, now: () => (hears ? plugin.now!() : new Promise(() => {})) });
  hears = true;
  await look();
  const [call] = Object.values(page.calls);
  assert.ok(runs(call));
  hears = false;
  void look();
  await new Promise(setImmediate);
  void look(5);
  await new Promise(setImmediate);
  assert.ok(runs(recorder.now.calls[call.id]), "it may be slow");
  void look(10);
  await new Promise(setImmediate);
  void look();
  await new Promise(setImmediate);
  assert.deepEqual([recorder.now.calls[call.id].lost, Object.keys(recorder.now.resources)], [true, []]);
});

test("what is not written is not known, and no end is made up", async () => {
  const a = machine.claude("shop");
  a.prompt("Run the tests");
  a.call("c1", "Bash", { command: "npm test" });
  await look();
  // Its host was stopped: the call never ends, and in time nobody knows.
  await look(600);
  assert.equal(isNow(a), "works");
  await look(3100);
  assert.deepEqual([isNow(a), agentOf(a).left], ["unknown", false]);
  assert.deepEqual([page.calls[`${a.id}/c1`].end, page.calls[`${a.id}/c1`].lost], [null, false]);
  // It is said for a while, to a page opened then too; then it leaves.
  const seen = page;
  open();
  await look();
  assert.deepEqual([isNow(a), agentOf(a).left], ["unknown", false]);
  assert.deepEqual(Object.keys(page.calls), Object.keys(seen.calls));
  await look(QUIET.session);
  assert.deepEqual([agentOf(a).left, page.calls[`${a.id}/c1`].lost], [true, true]);
  // Prompted again, its call is lost: how it ended was never written.
  t += 1000;
  a.prompt("Again, please");
  await look();
  assert.deepEqual([page.calls[`${a.id}/c1`].end, page.calls[`${a.id}/c1`].lost, isNow(a)], [null, true, "works"]);
});

test("a question to the person is waited for, and a stop is told as one", async () => {
  const a = machine.claude("shop");
  a.prompt("Which one?");
  a.call("c1", "AskUserQuestion", { questions: [{ question: "Red or blue?" }] });
  await look();
  assert.equal(isNow(a), "asks");
  a.prompt("[Request interrupted by user]");
  await look();
  assert.deepEqual([isNow(a), agentOf(a).rested!.how, page.calls[`${a.id}/c1`].lost], ["rests", "stopped", true]);
});

for (const host of ["claude", "codex"] as const)
  test(`${host}: a question waits for its answer for a day, on a page opened later too`, async () => {
    const other = machine[host]("shop");
    other.prompt("Read it");
    other.done("Read.");
    const a = machine[host]("shop");
    a.prompt("Which one?");
    const [tool, input] = host === "claude" ? ["AskUserQuestion", {}] : ["request_user_input", {}];
    a.call("c1", tool, { ...input, questions: [{ question: "Red or blue?" }] });
    await look();
    for (const after of [62 * 60, 9 * 3600]) {
      await look(after);
      assert.deepEqual([isNow(a), agentOf(a).left], ["asks", false]);
      open();
      await look();
      assert.deepEqual([isNow(a), agentOf(a).left], ["asks", false]);
      assert.equal(agentOf(other), undefined);
    }
    // The person answers.
    t += 1000;
    a.answer("c1", "Red");
    await look();
    assert.equal(isNow(a), "works");
    a.call("c2", tool, { ...input, questions: [{ question: "Which red?" }] });
    await look(25 * 3600);
    await look(QUIET.session);
    assert.equal(agentOf(a).left, true);
    open();
    assert.deepEqual(await look(), []);
  });

test("a session whose subagent alone writes is there on a page opened later", async () => {
  const a = machine.claude("shop");
  a.prompt("Ask another");
  const sub = a.subagent("s1", "Read it all", "Read all of it, and say what it holds.");
  for (let i = 0; i < 4; i++) {
    t += 1800_000;
    sub.say(`Part ${i} is read.`);
  }
  await look();
  assert.deepEqual(Object.keys(page.actors).sort(), [a.id, sub.id].sort());
  assert.deepEqual([isNow(sub), agentOf(a).left], ["works", false]);
});

test("what is kept is bounded, however long a session works", async () => {
  const a = machine.claude("shop");
  a.prompt("Read all of it");
  for (let i = 0; i < 3 * CALLS_KEPT; i++) {
    a.call(`c${i}`, "Read", { file_path: `src/${i}.ts` });
    a.answer(`c${i}`, "ok");
    if (i % 50 === 0) await look();
  }
  await look();
  assert.equal(Object.keys(page.calls).length, CALLS_KEPT);
  // At rest for long it leaves, and once its calls go, all of it.
  a.done("Read.");
  await look(3600);
  assert.equal(agentOf(a).left, true);
  // It comes back as it is prompted again.
  t += 1000;
  a.prompt("Once more");
  await look();
  assert.deepEqual([agentOf(a).left, isNow(a)], [false, "works"]);
});

for (const host of ["claude", "codex"] as const)
  test(`${host}: a subagent that left is followed no more, once its calls go too`, async () => {
    const a = machine[host]("shop"),
      input = host === "claude" ? ["Read", { file_path: "src/cart.ts" }] : ["exec_command", { cmd: "ls" }];
    a.prompt("Ask others");
    let sub!: LiveAgent;
    for (let i = 0; i < 12; i++) {
      sub = a.subagent(`s${i}`, `Part ${i}`, `Read part ${i} of it, and say what it holds.`);
      await look();
      sub.done("Read.");
      a.ended(`s${i}`, sub, "Read.");
      await look();
      // Its session makes enough calls for its own to go before it leaves.
      for (let j = 0; j < CALLS_KEPT; j++) {
        a.call(`c${i}_${j}`, input[0] as string, input[1]);
        a.answer(`c${i}_${j}`, "ok");
      }
      await look(50);
    }
    await look();
    // Its session, and those that ended within the last minutes.
    assert.ok(transcripts.size <= 5, `${transcripts.size} are followed`);
    assert.ok(Object.keys(page.actors).length <= 8);
    // One that left is followed again once it is written.
    await look(300);
    t += 1000;
    assert.ok(!agentOf(sub) || agentOf(sub).left);
    sub.prompt("Read it again");
    await look();
    assert.deepEqual([agentOf(sub).left, isNow(sub)], [false, "works"]);
  });

test("a session copied to another home read is followed where it goes on, and is one", async () => {
  const other = path.join(dir, "other"),
    a = machine.claude("shop"),
    copy = path.join(other, path.relative(path.join(machine.root, ".claude"), a.file));
  const to = (from: string, file: string) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.copyFileSync(from, file);
    fs.utimesSync(file, t / 1000, t / 1000);
  };
  chooseClaudeHomes([path.join(machine.root, ".claude"), other]);
  try {
    a.prompt("Fix the price list");
    a.call("c1", "Bash", { command: "npm test" });
    to(a.file, copy);
    t += 1000;
    a.answer("c1", "ok");
    await look();
    assert.deepEqual(Object.keys(page.actors), [a.id]);
    assert.equal(transcripts.size, 1);
    assert.deepEqual(
      Object.values(page.calls).map((c) => c.ok),
      [true],
    );
    // It goes on in the copy.
    const was = fs.readFileSync(a.file);
    a.call("c2", "Bash", { command: "npm run lint" });
    to(a.file, copy);
    fs.writeFileSync(a.file, was);
    fs.utimesSync(a.file, t / 1000 - 5, t / 1000 - 5);
    await look();
    assert.deepEqual(Object.keys(page.actors), [a.id]);
    assert.equal(transcripts.size, 1);
    assert.deepEqual(Object.keys(page.calls).sort(), [`${a.id}/c1`, `${a.id}/c2`]);
    // A copy made after the session's records holds them as its own: the
    // session began with its first transcript.
    t += 10_000;
    fs.copyFileSync(copy, `${copy}.new`);
    fs.renameSync(`${copy}.new`, copy);
    fs.utimesSync(copy, t / 1000, t / 1000);
    open();
    await look();
    assert.deepEqual(Object.keys(page.calls).sort(), [`${a.id}/c1`, `${a.id}/c2`]);
  } finally {
    chooseClaudeHomes(null);
  }
});
