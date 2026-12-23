// The live page's server: what it answers, to whom, what it tells a page as
// agents work, and that it stops when no page looks; and its bundle, which
// is apart from the timeline's.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { serveLive } from "../lib/live.ts";
import type { LiveOptions } from "../lib/live.ts";
import { apply, nothing } from "../lib/now.ts";
import type { Now, Word } from "../lib/now.ts";
import type { Served } from "../lib/serve.ts";
import { coreBuild, liveBuild } from "../scripts/build-page.ts";
import type { Plugin } from "../lib/types.ts";
import { LiveMachine } from "./fixture/live.ts";
import { setEnv } from "./fixture/env.ts";

let dir: string, machine: LiveMachine, undo: () => void, served: Served | null, asked: number;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "cat-live-"));
  machine = new LiveMachine(dir);
  undo = setEnv(machine.env);
  served = null;
  asked = 0;
});
afterEach(async () => {
  await served?.close();
  undo();
  fs.rmSync(dir, { recursive: true, force: true });
});

const serve = async (o: LiveOptions = {}) => {
  const { plugin: stores } = machine;
  const plugin = { ...stores, now: () => (asked++, stores.now!()) };
  served = await serveLive({ port: 0, every: 20, cwd: dir, beside: [plugin], ...o });
  const { origin, hash } = new URL(served.url);
  return { origin, key: hash.replace("#key=", "") };
};

/** Waits until it holds: 10 seconds at most. */
async function until(holds: () => boolean, what: string): Promise<void> {
  for (const from = Date.now(); !holds(); await new Promise((done) => setTimeout(done, 10)))
    if (Date.now() - from > 10_000) assert.fail(what);
}

/** A page that looks: what it holds, and `until` it holds what is asked. */
function looks(url: string) {
  let now: Now = nothing(),
    text = "";
  const words: Word[] = [];
  let ended!: () => void;
  const end = new Promise<void>((done) => (ended = done));
  const request = http.get(url, (response) => {
    response.setEncoding("utf8");
    response.on("data", (chunk: string) => {
      const parts = (text += chunk).split("\n\n");
      text = parts.pop()!;
      for (const part of parts) {
        const data = /^data: (.*)$/m.exec(part);
        if (!data) continue;
        const word = JSON.parse(data[1]) as Word;
        words.push(word);
        if (word.now) ({ now } = word);
        for (const e of word.events ?? []) apply(now, e);
      }
    });
    response.on("close", ended);
  });
  request.on("error", ended);
  return {
    words,
    end,
    now: () => now,
    until: (holds: (now: Now) => unknown) => until(() => Boolean(holds(now)), "the page was not told"),
    close: () => request.destroy(),
  };
}

test("the live page is for anyone on the machine, what it shows for who has its key", async () => {
  const { origin, key } = await serve();
  for (const [at, type] of [
    ["/", /html/],
    ["/live.js", /javascript/],
    ["/live.css", /css/],
  ] as const) {
    const got = await fetch(origin + at);
    assert.equal(got.status, 200, at);
    assert.match(got.headers.get("content-type")!, type);
    assert.match(got.headers.get("content-security-policy")!, /default-src 'none'/);
    assert.ok(!(await got.text()).includes(key));
  }
  for (const at of ["/events", "/events?key=wrong", "/timeline/claude%3Ax/events", "/timeline/claude%3Ax/data?key=no"])
    assert.equal((await fetch(origin + at)).status, 403, at);
  for (const at of ["/viewer.js", "/data", "/timeline/", "/timeline/%E0/events", "/live/state.ts", "/../package.json"])
    assert.equal((await fetch(origin + at)).status, 404, at);
  assert.equal((await fetch(origin, { method: "POST" })).status, 405);
  assert.equal(new URL(origin).hostname, "127.0.0.1");
  // No one asked for what happens: nothing was looked at.
  assert.equal(asked, 0);
});

test("a page is sent the state as it opens, then each change", async () => {
  const a = machine.claude("shop", "Round the totals");
  a.prompt("Round the totals to the cent");
  a.call("c1", "Bash", { command: "npm test" });
  const { origin, key } = await serve();
  const page = looks(`${origin}/events?key=${key}`);
  try {
    await page.until((now) => now.calls[`${a.id}/c1`]);
    // All of it came at once: a page opens on what is, not on its making.
    assert.equal(page.words.length, 1);
    assert.deepEqual(page.words[0].hosts, ["Claude Code", "Codex"]);
    assert.equal(page.now().actors[a.id].name, "Round the totals");
    a.answer("c1", "ok");
    const b = machine.codex("lab");
    b.prompt("Explain the failing build");
    await page.until((now) => now.calls[`${a.id}/c1`].ok && now.actors[b.id]?.works);
    assert.ok(page.words.slice(1).every((w) => w.now === undefined));
    // A second page opens on the same.
    const other = looks(`${origin}/events?key=${key}`);
    await other.until((now) => now.actors[b.id]);
    assert.deepEqual(other.now(), page.now());
    other.close();
  } finally {
    page.close();
  }
});

test("a plugin that is slow, or never answers, holds up nothing", async () => {
  machine.database("orders");
  const a = machine.claude("shop");
  a.prompt("Count the orders");
  const { plugin: stores } = machine,
    never: Plugin = { NAME: "never", LABEL: "Never", now: () => new Promise(() => {}) },
    slow: Plugin = {
      ...stores,
      now: async () => {
        await new Promise((done) => setTimeout(done, 1500));
        return stores.now!();
      },
    };
  const { origin, key } = await serve({ beside: [never, slow] });
  const from = Date.now(),
    page = looks(`${origin}/events?key=${key}`);
  try {
    await page.until((now) => now.actors[a.id]?.works);
    a.call("c1", "Bash", { command: "npm test" });
    await page.until((now) => now.calls[`${a.id}/c1`]);
    a.answer("c1", "ok");
    await page.until((now) => now.calls[`${a.id}/c1`].ok);
    assert.ok(Date.now() - from < 1400, `${Date.now() - from} ms`);
    assert.deepEqual(page.now().resources, {});
    // What the slow one tells comes when it does.
    await page.until((now) => now.resources["stores/databases/orders"]);
  } finally {
    page.close();
  }
});

test("it looks while a page does, and a while after; then it holds and does nothing", async () => {
  const { origin, key } = await serve({ linger: 100 });
  const page = looks(`${origin}/events?key=${key}`);
  await until(() => asked > 3, "it does not look");
  page.close();
  await new Promise((done) => setTimeout(done, 400));
  const then = asked;
  await new Promise((done) => setTimeout(done, 300));
  assert.equal(asked, then);
  // What happened meanwhile is there for the next page.
  const a = machine.claude("shop");
  a.prompt("Make the import faster");
  const next = looks(`${origin}/events?key=${key}`);
  await next.until((now) => now.actors[a.id]?.works);
  next.close();
});

test("its key and port are the same when it is started again, and it ends cleanly", async () => {
  const first = await serve();
  const page = looks(`${first.origin}/events?key=${first.key}`);
  await until(() => asked > 0, "it does not look");
  const port = Number(new URL(first.origin).port);
  await served!.close();
  await page.end;
  await assert.rejects(fetch(first.origin));
  const again = await serve({ port });
  assert.deepEqual(again, first);
  // Only its user reads it.
  if (process.platform !== "win32") {
    const kept = fs.readdirSync(path.join(dir, "cache"), { recursive: true, encoding: "utf8" });
    const file = kept.find((f) => f.endsWith("live.key"))!;
    assert.equal(fs.statSync(path.join(dir, "cache", file)).mode & 0o777, 0o600);
  }
});

/** The command itself: what it printed, once it did or ended. */
async function command(args: string[]) {
  const child = spawn(
    process.execPath,
    [path.resolve(import.meta.dirname, "../bin/coding-agent-timeline.ts"), ...args],
    {
      cwd: dir,
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  let out = "";
  for (const stream of [child.stdout, child.stderr])
    stream.setEncoding("utf8").on("data", (chunk: string) => (out += chunk));
  let code: number | null | undefined;
  child.once("close", (c) => (code = c));
  await until(() => code !== undefined || /#key=\S+\s/.test(out), "the command says nothing");
  return { child, out: () => out, code: () => code };
}

test("the command prints its address, and ends as it is told while a page looks", async () => {
  const running = await command(["live", "--port", "0"]);
  const url = /http:\S+/.exec(running.out())![0];
  const page = looks(url.replace("/#key=", "/events?key="));
  await until(() => page.words.length > 0, "the page was not told");
  // Another on the same port says why it cannot.
  const { port } = new URL(url);
  const second = await command(["live", "--port", port]);
  assert.equal(second.code(), 1);
  assert.match(second.out(), new RegExp(port));
  running.child.kill("SIGTERM");
  await page.end;
  await until(() => running.code() !== undefined, "it does not end");
  // Windows ends a process without telling it.
  if (process.platform !== "win32") assert.equal(running.code(), 0, running.out());
});

test("an option that the command took while it served the timeline says where it went", async () => {
  const since = await command(["live", "--since", "2026-12-18"]);
  assert.equal(since.code(), 2);
  assert.match(since.out(), /page --follow takes it/);
  const other = await command(["live", "--nope"]);
  assert.equal(other.code(), 2);
  assert.match(other.out(), /--nope is not an option of live/);
});

test("a session's timeline is served beside it, with the same key", async () => {
  const a = machine.claude("shop", "Round the totals");
  a.prompt("Round the totals to the cent");
  a.call("c1", "Bash", { command: "npm test" });
  a.answer("c1", "ok");
  const { origin, key } = await serve();
  const at = `${origin}/timeline/${encodeURIComponent(a.id)}`;
  assert.match(await (await fetch(`${at}/`)).text(), /<html/);
  for (let i = 0; i < 100; i++) {
    const got = (await (await fetch(`${at}/data?key=${key}`)).json()) as { data: { sessions: unknown[] } | null };
    if (got.data) return assert.equal(got.data.sessions.length, 1);
    await new Promise((done) => setTimeout(done, 100));
  }
  assert.fail("its timeline was not built");
});

test("the live page's bundle holds none of the timeline's, and the timeline's none of it", async () => {
  const files = (result: { metafile?: { inputs: object } }) => Object.keys(result.metafile!.inputs);
  const live = files(await liveBuild());
  assert.ok(live.includes("live/main.tsx") && live.includes("lib/now.ts"));
  assert.deepEqual(
    live.filter((f) => /^(page|browser|share)\//.test(f)),
    [],
  );
  const timeline = files(await coreBuild());
  assert.ok(timeline.includes("page/draw.ts"));
  assert.deepEqual(
    timeline.filter((f) => f.startsWith("live/") || f === "lib/now.ts"),
    [],
  );
  // And so what is written of each: a word of the other's is not there.
  const dist = (file: string) => fs.readFileSync(path.resolve(import.meta.dirname, "../dist", file), "utf8");
  const [own, theirs] = ["Only what touches", "Search everything"];
  assert.ok(dist("live.js").includes(own) && !dist("live.js").includes(theirs));
  assert.ok(dist("template.html").includes(theirs));
  for (const file of ["viewer.js", "follow.js", "template.html"]) assert.ok(!dist(file).includes(own), file);
});
