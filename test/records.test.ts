// Records files: what the timeline writes as them gives the same page and
// answers as the transcripts; and a file another tool wrote, from part of
// what a host keeps, is answered as far as it goes, what it does not tell
// said to be unknown.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, beforeEach, describe, test } from "node:test";
import { answer } from "../lib/ask.ts";
import type { CommandName, Given } from "../lib/ask.ts";
import { build } from "../lib/build.ts";
import { discoverAll, readAll } from "../lib/discovery.ts";
import { BuildError } from "../lib/errors.ts";
import { exportRecords } from "../lib/export-records.ts";
import type { RecordsAnswer } from "../lib/export-records.ts";
import { readPage } from "../lib/page-source.ts";
import { recordsLine } from "../lib/record-format.ts";
import { findRecords } from "../lib/records.ts";
import type { SourceRecord } from "../lib/sources.ts";
import { RECORDS_SCHEMA, recordsSchemaText } from "../scripts/data-schema.ts";
import { makeFixture } from "./fixture/make.ts";
import { homes, useEnv, withEnv } from "./fixture/env.ts";

process.env.TZ = "Europe/Paris";
const ROOT = path.join(import.meta.dirname, "..");
const BIN = path.join(ROOT, "bin", "coding-agent-timeline.ts");
const T = 1796119200;

let tmp: string, env: Record<string, string>, dir: string;

before(() => {
  tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "timeline-records-")));
  env = makeFixture(tmp);
});
useEnv(() => ({ ...homes(env), CLAUDE_CODE_SESSION_ID: "" }));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(tmp, "files-"));
});

/** What a command answers of the records files in `dir`. */
const ask = async (name: CommandName, given: Given = {}): Promise<any> =>
  JSON.parse(JSON.stringify(await answer(name, given, { cwd: tmp, records: dir })));

const head = (more: object = {}) => ({
  type: "session",
  contract: "1.0",
  producer: { name: "test" },
  host: "my-agent",
  id: "s1",
  covers: ["message", "call", "result"],
  ...more,
});
/** Writes a file of these lines in `dir`. */
function write(lines: (object | string)[], name = "s1.jsonl"): string {
  const file = path.join(dir, name);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, lines.map((l) => (typeof l === "string" ? l : JSON.stringify(l)) + "\n").join(""));
  return file;
}
const asks = (t: number, text: string, more: object = {}) => ({ type: "message", t, role: "user", text, ...more });
/** The records a read of the files hands on. */
function recordsOf(): SourceRecord[] {
  const got: SourceRecord[] = [];
  readAll(findRecords(dir).sources, (r) => void got.push(r));
  return got;
}

describe("this machine's sessions, written as records files", () => {
  test("give the same page and answers as their transcripts", async () => {
    const wrote = exportRecords({ all: true, out: dir }) as RecordsAnswer;
    const own = discoverAll();
    assert.ok(wrote.sessions > 5);
    assert.deepEqual([...new Set(own.map((s) => s.host))].sort(), ["antigravity", "claude", "codex", "copilot"]);
    const page = async (records?: string) => {
      const out = path.join(tmp, `${records ? "records" : "own"}.html`);
      const sessions = new Set(findRecords(dir).sources.map((s) => s.id));
      await build({ dir: tmp, out, records, page: { sessions, window: [null, null], id: "p" } });
      const d = readPage(out).data;
      // The fixture's temporary folder is one by its host's folder alone.
      assert.equal(d.records, records && true);
      delete d.records;
      return { ...d, built: "", projects: d.projects.map((p) => p.replace("Probe · ", "")) };
    };
    assert.deepEqual(await page(dir), await page());
    for (const [name, given] of [
      ["cost", { by: ["session", "model"], limit: 100 }],
      ["cost", { by: ["request"], limit: 1000 }],
      ["cost", { by: ["effort"] }],
      ["calls", { limit: 1000 }],
      ["calls", { by: ["pattern"] }],
      ["search", { words: ["the"], who: ["all"], limit: 1000 }],
    ] as [CommandName, Given][]) {
      const { scope: _, ...got } = await ask(name, given);
      const { scope: __, ...want } = JSON.parse(JSON.stringify(await answer(name, { ...given, all: true }, {})));
      assert.deepEqual(got, want, name);
    }
  });

  test("hold each request once, no copy, and follow the contract", () => {
    exportRecords({ all: true, out: dir });
    const partial: [string, string, string[]][] = [];
    for (const { locator } of findRecords(dir).sources) {
      const lines = fs
        .readFileSync(locator, "utf8")
        .trimEnd()
        .split("\n")
        .map((l) => recordsLine.parse(JSON.parse(l)));
      assert.equal(lines[0].type, "session");
      if (lines[0].type === "session" && lines[0].partial) partial.push([lines[0].host, lines[0].id, lines[0].partial]);
      const responses = lines.flatMap((l) => (l.type === "usage" && l.response ? [l.response] : []));
      assert.equal(new Set(responses).size, responses.length);
    }
    // A type is partial where the file holds some of it and its source does
    // not tell it whole: the usage of a Copilot that kept its subagent's, and
    // the starts of calls, which no host notes of every one.
    assert.deepEqual(partial, [
      ["copilot", "7c0b1001-0000-4000-8000-000000000001", ["usage"]],
      ["claude", "aaaa1111-0000-4000-8000-000000000001", ["start"]],
    ]);
  });

  test("in a window, hold only the records in it, and start and end with them", async () => {
    const linesOf = (locator: string) =>
      fs
        .readFileSync(locator, "utf8")
        .trimEnd()
        .split("\n")
        .map((l) => recordsLine.parse(JSON.parse(l)));
    exportRecords({ all: true, out: dir });
    // The longest session, cut in its middle.
    const [whole] = findRecords(dir)
      .sources.map(({ locator }) => linesOf(locator))
      .sort((a, b) => b.length - a.length);
    const times = whole.flatMap((l) => (l.type === "session" ? [] : [l.t])).sort((a, b) => a - b);
    const since = times[Math.floor(times.length / 2)];
    const until = times.at(-1)!;
    fs.rmSync(dir, { recursive: true, force: true });
    exportRecords({ all: true, out: dir, since, until });
    const files = findRecords(dir).sources.map(({ locator }) => linesOf(locator));
    assert.ok(files.length > 0);
    for (const [head, ...rest] of files) {
      assert.ok(rest.length > 0, "a session with none in the window has no file");
      assert.ok(rest.every((l) => l.type !== "session" && l.t >= since && l.t < until));
      if (head.type !== "session") throw new Error("no head");
      const at = rest.flatMap((l) => (l.type === "session" ? [] : [l.t]));
      assert.deepEqual([head.start, head.end], [Math.min(...at), Math.max(...at)]);
    }
    const cut = files.find(
      ([head]) => head.type === "session" && whole[0].type === "session" && head.id === whole[0].id,
    );
    assert.ok(cut && cut.length < whole.length);
    // Its prompts keep their numbers in the whole session, which #N names.
    const prompts = (lines: typeof whole) =>
      lines.flatMap((l) =>
        l.type === "message" &&
        !l.agent &&
        l.role === "user" &&
        ["human", "command", "shell"].includes(l.kind ?? "human")
          ? [l]
          : [],
      );
    const numbers = new Map(
      prompts(whole)
        .sort((a, b) => a.t - b.t)
        .map((l, i) => [l.id, i + 1]),
    );
    assert.ok(
      prompts(whole).every((l) => l.n === undefined),
      "a whole session's file numbers none",
    );
    const kept = prompts(cut);
    assert.ok(kept.length > 0 && kept.every((l) => l.n === numbers.get(l.id)));
    assert.ok(kept[0].n! > 1, "the window starts after the session's first prompt");
    if (whole[0].type !== "session") throw new Error("no head");
    const ref = `${whole[0].host}:${whole[0].id}/#${kept[0].n}`;
    assert.equal((await ask("resolve", { ref })).ref, `${whole[0].host}:${whole[0].id}/${kept[0].id}`);
    // Written again whole, a file that holds part of a session keeps them.
    const again = path.join(tmp, "again");
    exportRecords({ records: dir, out: again });
    const id = whole[0].id;
    const rewritten = findRecords(again)
      .sources.map(({ locator }) => linesOf(locator))
      .find(([head]) => head.type === "session" && head.id === id)!;
    assert.deepEqual(
      prompts(rewritten).map((l) => l.n),
      kept.map((l) => l.n),
    );
    // And so does a page of them.
    const out = path.join(tmp, "window.html");
    await build({
      dir: tmp,
      out,
      records: dir,
      page: { sessions: new Set([whole[0].id]), window: [null, null], id: "w" },
    });
    assert.equal(readPage(out).data.prompts.find((p) => p.id === kept[0].id)?.n, kept[0].n);
  });

  test("are written by the command for its user alone, the sessions in scope only", (t) => {
    const run = (...args: string[]) =>
      spawnSync(process.execPath, ["--conditions=timeline-source", BIN, "records", ...args], {
        cwd: tmp,
        env: { ...process.env, ...env },
        encoding: "utf8",
      });
    const r = run("--project", "shop", "--out", dir);
    assert.equal(r.status, 0, r.stderr);
    const got = JSON.parse(r.stdout) as RecordsAnswer;
    const { sources } = findRecords(dir);
    assert.equal(got.sessions, sources.length);
    assert.ok(got.sessions > 0 && got.sessions < discoverAll().length);
    if (process.platform !== "win32") assert.equal(fs.statSync(sources[0].locator).mode & 0o777, 0o600);
    assert.match(run("--all").stderr, /--out is to name the folder/);
    assert.equal(run("--all", "--since", "soon", "--out", dir).status, 2);
    t.diagnostic(`${got.records} records`);
  });
});

describe("a session's id, read from a transcript,", () => {
  const codex = () => fs.mkdtempSync(path.join(tmp, "codex-"));
  /** A Codex home with a thread of each id. */
  const home = (...ids: string[]) => {
    const at = codex();
    const day = path.join(at, "sessions", "2026", "12", "01");
    fs.mkdirSync(day, { recursive: true });
    ids.forEach((id, i) => {
      const time = new Date((T + i) * 1000).toISOString();
      const line = (type: string, payload: object) => JSON.stringify({ timestamp: time, type, payload }) + "\n";
      fs.writeFileSync(
        path.join(day, `rollout-2026-12-01T10-00-0${i}-0000000${i}-0000-7000-8000-000000000000.jsonl`),
        line("session_meta", { id, timestamp: time, cwd: tmp, originator: "test", cli_version: "1.0.0" }) +
          line("response_item", {
            type: "message",
            role: "user",
            content: [{ type: "input_text", text: `Prompt ${i}` }],
          }),
      );
    });
    return at;
  };
  const write = (at: string) => {
    const none = path.join(at, "none");
    return withEnv(
      { CODEX_HOME: at, CLAUDE_CONFIG_DIR: none, COPILOT_HOME: none, HOME: none, USERPROFILE: none },
      () => exportRecords({ all: true, out: dir }) as RecordsAnswer,
    );
  };

  test("names no file outside the folder written to", () => {
    const victim = path.join(dir, "victim.jsonl");
    fs.writeFileSync(victim, "mine");
    const at = home("../victim", "good");
    const got = write(at);
    assert.deepEqual([got.sessions, got.unnamed], [1, 1]);
    assert.equal(fs.readFileSync(victim, "utf8"), "mine");
    assert.deepEqual(fs.readdirSync(path.join(dir, "codex")), ["good.jsonl"]);
  });

  test("has a file of its own where another differs by case alone", () => {
    write(home("Thread", "thread"));
    assert.deepEqual(fs.readdirSync(path.join(dir, "codex")).length, 2);
    assert.deepEqual(
      findRecords(dir)
        .sources.map((s) => s.id)
        .sort(),
      ["Thread", "thread"],
    );
  });

  test("is written nowhere where --out is a file", () => {
    const file = path.join(dir, "file");
    fs.writeFileSync(file, "");
    assert.throws(() => exportRecords({ all: true, out: file }), BuildError);
  });
});

describe("a records file another tool wrote", () => {
  test("is the guide's example, read as the guide says", async () => {
    const guide = fs.readFileSync(path.join(ROOT, "docs", "records.md"), "utf8");
    const example = /```json\r?\n([^]*?)```/.exec(guide)![1];
    write(example.trimEnd().split(/\r?\n/));
    const s = await ask("sessions");
    assert.deepEqual(
      [s.sessions[0].ref, s.sessions[0].project, s.sessions[0].turns, s.scope.lacks, s.scope.warnings],
      ["my-agent:s1", "shop", 1, ["usage", "compaction", "api-error", "link"], undefined],
    );
    const c = await ask("calls");
    assert.deepEqual([c.calls[0].ref, c.calls[0].tool, c.calls[0].secs], ["my-agent:s1/c1", "shell", 4.5]);
    const shown = await ask("show", { ref: "my-agent:s1/c1" });
    assert.match(JSON.stringify(shown), /Fix the price list.*npm test.*Fixed\./);
    const where = await ask("resolve", { ref: "my-agent:s1/c1" });
    assert.deepEqual([where.file, where.line], [path.join(dir, "s1.jsonl"), 3]);
  });

  test("has the turns its prompts open, where it tells of none, its subagents' records in their call's", () => {
    write([
      head({ covers: ["message", "call", "result", "usage"] }),
      asks(T, "One", { id: "p1" }),
      { type: "call", t: T + 1, id: "c1", name: "agent", input: {} },
      asks(T + 2, "Also this", { queued: true }),
      asks(T + 10, "Two"),
      { type: "message", t: T + 11, agent: "a1", role: "agent", text: "Looking" },
      { type: "result", t: T + 12, call: "c1", outcome: "ok", subagent: "a1" },
      { type: "usage", t: T + 13, input: 5, output: 1 },
    ]);
    const got = recordsOf();
    assert.deepEqual(
      got.flatMap((r) => (r.type === "turn" ? [[r.id, r.t, r.inferred]] : [])),
      [
        ["p1", T, true],
        ["line-5", T + 10, true],
      ],
    );
    assert.deepEqual(
      got.flatMap((r) => ("turn" in r ? [[r.type, r.agent, r.turn]] : [])),
      [
        ["message", "", "p1"],
        ["call", "", "p1"],
        ["message", "", "p1"],
        ["message", "", "line-5"],
        ["message", "a1", "p1"],
        ["result", "", "line-5"],
        ["usage", "", "line-5"],
      ],
    );
    // Its subagent, which its first line does not name, is one.
    assert.deepEqual(
      findRecords(dir).sources[0].subagents.map((a) => a.id),
      ["a1"],
    );
  });

  test("has an unknown cost, not 0, where it tells of no request", async () => {
    write([head(), asks(T, "One"), { type: "call", t: T + 1, id: "c1", name: "x" }]);
    write(
      [
        head({ id: "s2", covers: ["message", "usage"] }),
        asks(T, "One"),
        { type: "usage", t: T + 1, model: "claude-opus-5-5", input: 1000, output: 10 },
      ],
      "more/s2.jsonl",
    );
    const { scope } = await ask("sessions");
    assert.deepEqual(scope.lacks, [
      "call of 1 session",
      "result of 1 session",
      "usage of 1 session",
      "usage.cacheRead of 1 session",
      "usage.cacheWrite of 1 session",
      "compaction",
      "api-error",
      "link",
    ]);
    for (const [filter, ids] of [
      ["cost:<1", ["my-agent:s2"]],
      ["failed:0", ["my-agent:s1"]],
      ["host:my-agent", ["my-agent:s1", "my-agent:s2"]],
    ] as const) {
      const got = await ask("sessions", { filter });
      assert.deepEqual(got.sessions.map((s: { ref: string }) => s.ref).sort(), ids, filter);
    }
    const c = await ask("compare", { group: "id:s1" });
    assert.deepEqual(
      c.groups.map((g: { turns: number }) => g.turns),
      [1, 1],
    );
    // Each measure is of the turns whose source tells it.
    assert.deepEqual(
      ["cost", "tokens", "cached", "asked", "failed"].map((k) => [c.turn[k].a?.n ?? 0, c.turn[k].b?.n ?? 0]),
      [
        [0, 1],
        [0, 1],
        [0, 0],
        [1, 0],
        [1, 0],
      ],
    );
  });

  test("has no unknown figure counted as 0, in a filter, a comparison or a page's answers", async () => {
    write([
      head({ covers: ["message", "call", "result", "usage"] }),
      asks(T, "One"),
      { type: "call", t: T + 1, id: "c1", name: "x" },
      { type: "result", t: T + 2, call: "c1" },
      { type: "usage", t: T + 3, model: "claude-opus-5-5" },
    ]);
    for (const filter of ["failed:0", "cost:0", "output:0", "context:0", "errors:0", "compactions:0"])
      assert.deepEqual((await ask("sessions", { filter })).sessions, [], filter);
    assert.equal((await ask("sessions", { filter: "calls:1" })).sessions.length, 1);
    const c = await ask("compare", { group: "id:s1" });
    assert.deepEqual(
      ["cost", "tokens", "context", "failed", "agent"].map((k) => c.turn[k].a?.n ?? 0),
      [0, 0, 0, 0, 1],
    );
    // A page made of it says the same.
    const out = path.join(dir, "page.html");
    await ask("page", { out });
    const { scope } = JSON.parse(JSON.stringify(await answer("cost", { page: out }, { cwd: tmp })));
    for (const k of ["result.outcome", "usage.input", "usage.output", "compaction"])
      assert.ok(scope.lacks.includes(k), k);
  });

  test("tells a field that one of its records has", async () => {
    const usage = { type: "usage", input: 1_000_000, output: 10, cacheRead: 0, cacheWrite: 0 };
    write([
      head({ covers: ["message", "call", "result", "usage", "compaction", "api-error", "link"] }),
      asks(T, "One"),
      { ...usage, t: T + 1 },
      { ...usage, t: T + 2, model: "claude-opus-5-5" },
    ]);
    const s = await ask("sessions", { filter: "cost:>1" });
    assert.deepEqual([s.sessions.length, s.scope.lacks], [1, undefined]);
  });

  test("a request before the first turn has no prompt to open or group by", async () => {
    const usage = { type: "usage", model: "claude-opus-5-5", input: 10, output: 1 };
    write([head({ covers: ["message", "usage"] }), { ...usage, t: T }, asks(T + 1, "Later"), { ...usage, t: T + 2 }]);
    const turns = await ask("cost", { by: ["turn"], order: "time" });
    assert.equal(turns.rows.length, 2);
    assert.equal(turns.rows[0].prompt, undefined);
    assert.equal(turns.rows[0].ref, undefined);
    const grouped = await ask("cost", { by: ["prompt"], order: "time" });
    assert.deepEqual(
      grouped.rows.map((r: { prompt: string }) => r.prompt),
      ["", "Later"],
    );
  });

  test("a cost row opens its prompt in the same records file", async () => {
    const usage = { type: "usage", model: "claude-opus-5-5", input: 10, output: 1 };
    write([
      head({ covers: ["message", "usage"] }),
      asks(T, "First", { id: "start" }),
      { ...usage, t: T + 1 },
      asks(T + 2, "Second", { id: "next" }),
      { ...usage, t: T + 3 },
    ]);
    const { rows } = await ask("cost", { by: ["turn"], order: "time" });
    assert.equal(rows[1].ref, "my-agent:s1/next");
    assert.equal((await ask("show", { ref: rows[1].ref, all: true })).items[0].text, "Second");
    const one = await ask("cost", { of: rows[1].ref });
    assert.equal(one.total?.requests, 1, JSON.stringify(one));
  });

  test("has each response as its session's and its agent's own", async () => {
    const usage = { type: "usage", response: "1", model: "claude-opus-5-5", input: 1_000_000, output: 10 };
    const covers = ["message", "call", "result", "usage"];
    write([head({ covers }), asks(T, "One"), { ...usage, t: T + 1 }, { ...usage, t: T + 2, agent: "a1" }]);
    write([head({ covers, id: "s2" }), asks(T, "One"), { ...usage, t: T + 1 }], "s2.jsonl");
    const c = await ask("cost", { by: ["request"] });
    assert.equal(c.total.requests, 3);
    assert.deepEqual(new Set(c.rows.map((r: { response: string }) => r.response)), new Set(["1"]));
    const out = path.join(dir, "page.html");
    await ask("page", { out });
    const d = readPage(out).data;
    assert.ok(d.sessions.every((s) => s.cost > 0));
    assert.equal(
      d.prompts.reduce((n, p) => n + (p.tk?.[4] ?? 0), 0),
      3,
    );
  });

  test("has every call, named by its line where its id names another, its result the last such call's", async () => {
    write([
      head(),
      asks(T, "One"),
      { type: "call", t: T + 1, name: "none" },
      { type: "result", t: T + 3, call: "c0", outcome: "error" },
      { type: "call", t: T + 2, id: "c0", name: "first" },
      { type: "call", t: T + 4, id: "c0", name: "second" },
      { type: "result", t: T + 6, call: "c0", outcome: "ok" },
      { type: "call", t: T + 7, id: "c0", name: "third", agent: "a1" },
      { type: "result", t: T + 10, call: "c0", agent: "a1", outcome: "error" },
    ]);
    const c = await ask("calls");
    assert.deepEqual(
      c.calls.map((x: { ref: string; tool: string; secs?: number; error?: true }) => [x.ref, x.tool, x.secs, x.error]),
      [
        ["my-agent:s1/a1/line-8", "third", 3, true],
        ["my-agent:s1/line-6", "second", 2, undefined],
        ["my-agent:s1/c0", "first", 1, true],
        ["my-agent:s1/line-3", "none", undefined, undefined],
      ],
    );
    assert.equal((await ask("resolve", { ref: "my-agent:s1/line-3" })).call, "none");
    const out = path.join(dir, "page.html");
    await ask("page", { out });
    assert.equal(readPage(out).data.calls.length / 8, 4);
  });

  test("has a record named by its line, however far down it is", async () => {
    write([
      head(),
      ...Array.from({ length: 150 }, (_, i) => asks(T + i, `Prompt ${i}`)),
      { type: "call", t: T + 200, name: "far" },
    ]);
    assert.equal((await ask("resolve", { ref: "my-agent:s1/line-152" })).call, "far");
    assert.equal((await ask("resolve", { ref: "my-agent:s1/line-120" })).line, 120);
  });

  test("has a workflow run's subagents in the turn of the call that started it", () => {
    write([
      head({ covers: ["message", "call", "result"], subagents: [{ id: "w1", run: "r1" }] }),
      asks(T, "One", { id: "p1" }),
      { type: "call", t: T + 1, id: "c1", name: "workflow" },
      { type: "result", t: T + 2, call: "c1", run: "r1" },
      asks(T + 10, "Two", { id: "p2" }),
      { type: "message", t: T + 11, agent: "w1", role: "agent", text: "Working" },
    ]);
    assert.deepEqual(
      recordsOf().flatMap((r) => (r.type === "message" && r.agent ? [r.turn] : [])),
      ["p1"],
    );
  });

  test("tells of the types it holds, whatever its first line covers, and has one it misspells named", async () => {
    write([
      head({ covers: ["message", "usages"] }),
      { type: "turn", t: T, id: "t1" },
      asks(T, "One", { id: "p1" }),
      { type: "usage", t: T + 1, model: "claude-opus-5-5", input: 1, output: 1, cacheRead: 0, cacheWrite: 0 },
    ]);
    const s = await ask("sessions");
    assert.equal(s.sessions[0].turns, 1);
    assert.deepEqual(s.scope.lacks, ["call", "result", "compaction", "api-error", "link"]);
    assert.deepEqual(s.scope.warnings, ['s1.jsonl: covers names "usages", no type of record']);
  });

  test("does not know a type it holds only some of, whatever it covers, and has one it misspells named", async () => {
    write([
      head({ contract: "1.3", covers: ["message", "usage"], partial: ["usage", "usages"] }),
      asks(T, "One"),
      { type: "usage", t: T + 1, model: "claude-opus-5-5", input: 1, output: 1, cacheRead: 0, cacheWrite: 0 },
    ]);
    const s = await ask("sessions");
    assert.deepEqual(s.scope.lacks, ["call", "result", "usage", "compaction", "api-error", "link"]);
    assert.deepEqual(s.scope.warnings, ['s1.jsonl: partial names "usages", no type of record']);
  });

  test("written again, whole or in a window, says what it said: a type it holds told whole, one it calls partial not", async () => {
    const usage = { type: "usage", model: "claude-opus-5-5", input: 1, output: 1, cacheRead: 0, cacheWrite: 0 };
    // A file of an earlier version, whose covers leaves out a type it holds;
    // one that holds part of a type; and one that covers a type it calls
    // partial, and holds none of it.
    write([head({ contract: "1.2", covers: ["message"] }), asks(T, "One"), { ...usage, t: T + 1 }]);
    write(
      [
        head({ contract: "1.3", id: "s2", covers: ["message"], partial: ["usage"] }),
        asks(T, "Two"),
        { ...usage, t: T + 2 },
      ],
      "s2.jsonl",
    );
    write(
      [head({ contract: "1.3", id: "s3", covers: ["message", "usage"], partial: ["usage"] }), asks(T, "Three")],
      "s3.jsonl",
    );
    const lacks = async () => (await ask("sessions")).scope.lacks;
    const before = await lacks();
    assert.ok(before.includes("usage of 2 sessions"), before.join());
    const from = dir;
    const headsOf = (out: string) =>
      findRecords(out)
        .sources.map(({ locator }) => JSON.parse(fs.readFileSync(locator, "utf8").split("\n")[0]))
        .sort((a, b) => String(a.id).localeCompare(String(b.id)))
        .map((h) => [h.id, h.covers, h.partial]);
    // Whole, and in a window that leaves out every request.
    for (const [name, window, partial] of [
      ["whole", {}, ["usage"]],
      ["window", { until: T + 1 }, undefined],
    ] as const) {
      const out = path.join(from, "..", `${name}-${path.basename(from)}`);
      exportRecords({ records: from, out, ...window });
      assert.deepEqual(headsOf(out), [
        ["s1", ["message", "usage"], undefined],
        ["s2", ["message"], partial],
        ["s3", ["message", "usage"], ["usage"]],
      ]);
      dir = out;
      assert.deepEqual(await lacks(), before, name);
    }
  });

  test("has its compactions asked for, the host's own, or neither where it does not say", async () => {
    write([
      head({ covers: ["message", "compaction"] }),
      asks(T, "One"),
      { type: "compaction", t: T + 1 },
      { type: "compaction", t: T + 2, manual: false },
      { type: "compaction", t: T + 3, manual: true },
    ]);
    const out = path.join(dir, "page.html");
    await ask("page", { out });
    assert.deepEqual(
      readPage(out).data.compactions!.map((c) => c[2]),
      [null, 0, 1],
    );
  });

  test("has a check unclear where its result does not tell how its command ended", async () => {
    write([
      head({ covers: ["message", "call", "result"] }),
      asks(T, "Test"),
      { type: "call", t: T + 1, id: "c1", name: "Bash", input: { command: "npm test" } },
      { type: "result", t: T + 2, call: "c1", outcome: "ok", untold: true },
      { type: "call", t: T + 3, id: "c2", name: "Bash", input: { command: "npm test" } },
      { type: "result", t: T + 4, call: "c2", outcome: "ok" },
    ]);
    const c = (await ask("calls", { check: "test" })) as { calls: { result?: string }[] };
    // The last call first.
    assert.deepEqual(
      c.calls.map((x) => x.result),
      ["passed", "unclear"],
    );
  });

  test("is left out where its session has the id of another host's, and says so", async () => {
    write([head({ host: "agent-a" }), asks(T, "One")], "a.jsonl");
    write([head({ host: "agent-b" }), asks(T, "Two")], "b.jsonl");
    const s = await ask("sessions");
    assert.equal(s.sessions.length, 1);
    assert.deepEqual(s.scope.warnings, [
      "b.jsonl is not read: its session has the id of agent-a's in a.jsonl: ids are to differ, whatever the host",
    ]);
  });

  test("keeps a session said to come from itself, its fork left", async () => {
    write([head({ fork: { session: "s2", t: T } }), asks(T, "One")]);
    write([head({ id: "s2", fork: { session: "s1", t: T } }), asks(T + 5, "Two")], "s2.jsonl");
    const s = await ask("sessions");
    assert.equal(s.sessions.length, 2);
    assert.deepEqual(s.scope.warnings, ["s2.jsonl: its fork is left: it makes the session come from itself"]);
    const out = path.join(dir, "page.html");
    await ask("page", { out });
    assert.deepEqual(
      readPage(out).data.sessions.map((x) => x.f),
      [undefined, 0],
    );
  });

  test("is a chat of its day in a scratch workspace, on Windows too", async () => {
    for (const cwd of [
      "/home/x/scratch-workspaces/scratch-2026-12-01-k2",
      "C:\\x\\scratch-workspaces\\scratch-2026-12-01-k2",
    ]) {
      write([head({ cwd }), asks(T, "One")]);
      const out = path.join(dir, "page.html");
      await ask("page", { out });
      assert.deepEqual(readPage(out).data.projects, ["Chat scratch 2026-12-01"], cwd);
    }
  });

  test("may be of any host's name, a property of every object too", async () => {
    write([head({ host: "constructor" }), asks(T, "One")]);
    assert.equal((await ask("sessions", { filter: "host:constructor" })).sessions[0].ref, "constructor:s1");
  });

  test("is found through a link, once, and a link that leads back ends", { skip: process.platform === "win32" }, () => {
    const elsewhere = fs.mkdtempSync(path.join(tmp, "elsewhere-"));
    write([head(), asks(T, "One")]);
    fs.renameSync(path.join(dir, "s1.jsonl"), path.join(elsewhere, "s1.jsonl"));
    fs.symlinkSync(elsewhere, path.join(dir, "linked"));
    fs.symlinkSync(path.join(elsewhere, "s1.jsonl"), path.join(dir, "z.jsonl"));
    fs.symlinkSync(dir, path.join(elsewhere, "back"));
    fs.symlinkSync(path.join(dir, "nowhere"), path.join(dir, "broken.jsonl"));
    const { sources, refused } = findRecords(dir);
    assert.deepEqual([sources.map((s) => s.id), refused], [["s1"], []]);
  });

  test("is read whatever its minor version adds, and refused in another major one", async () => {
    write([
      head({ contract: "1.7", mood: "calm" }),
      asks(T, "One", { kind: "telepathy", mood: "calm" }),
      asks(T + 1, "Two"),
      { type: "dream", t: T + 2 },
    ]);
    write([head({ contract: "2.0", id: "s2" })], "s2.jsonl");
    const s = await ask("sessions");
    assert.deepEqual([s.sessions.length, s.sessions[0].turns], [1, 1]);
    assert.deepEqual(s.scope.warnings, [
      "s2.jsonl is not read: it is written in version 2.0 of the records contract, and this timeline reads 1.x",
    ]);
    assert.deepEqual(
      recordsOf().flatMap((r) => (r.type === "message" ? [r.kind] : [])),
      ["context", "human"],
    );
  });

  test("says which of its lines are not read, and why, and keeps the others", async () => {
    write([
      head(),
      asks(T, "One"),
      "{",
      asks(T * 1000, "In milliseconds"),
      { type: "call", t: T + 1, input: {} },
      asks(T + 5, "Two"),
    ]);
    const s = await ask("sessions");
    assert.equal(s.sessions[0].turns, 2);
    assert.deepEqual(s.scope.warnings, ["s1.jsonl: 3 lines are not read: line 3: it is no JSON"]);
    write([head(), asks(T * 1000, "In milliseconds"), asks(T, "One")]);
    assert.deepEqual((await ask("sessions")).scope.warnings, [
      "s1.jsonl: a line is not read: line 2: t: expected seconds since 1970, not milliseconds",
    ]);
    write([head(), asks(0, "From the session's start"), asks(T, "One")]);
    assert.deepEqual((await ask("sessions")).scope.warnings, [
      "s1.jsonl: a line is not read: line 2: t: expected seconds since 1970, in 2020 or later",
    ]);
    write([head(), { type: "message", role: "user", text: "Whenever" }, asks(T, "One")]);
    assert.match((await ask("sessions")).scope.warnings[0], /^s1\.jsonl: a line is not read: line 2: t: /);
  });

  test("is refused where it holds no session, or one another file holds", async () => {
    write([asks(T, "One")]);
    await assert.rejects(ask("sessions"), /no session in .*: s1\.jsonl is not read: its first line is no "session"/);
    write([head({ host: "My Agent" })]);
    await assert.rejects(ask("sessions"), /host: expected a lower-case word/);
    write([head(), asks(T, "One")]);
    write([head(), asks(T, "One")], "twice.jsonl");
    assert.deepEqual((await ask("sessions")).scope.warnings, [
      "twice.jsonl is not read: s1.jsonl holds its session too",
    ]);
    fs.rmSync(dir, { recursive: true });
    await assert.rejects(ask("sessions"), /which is not there/);
  });
});

test("--records takes a place, and is given once", async () => {
  const run = (...args: string[]) =>
    spawnSync(process.execPath, ["--conditions=timeline-source", BIN, ...args], {
      cwd: tmp,
      env: { ...process.env, ...env },
      encoding: "utf8",
    });
  for (const args of [
    ["--records", ""],
    ["sessions", "--records", " "],
    ["mcp", "--records", ""],
  ]) {
    const r = run(...args);
    assert.deepEqual([r.status, r.stdout], [2, ""], args.join(" "));
    assert.match(r.stderr, /--records takes a folder of records files, or one file/);
  }
  assert.match(run("--records", dir, "--reuse").stderr, /--reuse .* reads no records files/);
  assert.throws(() => findRecords(""), BuildError);
});

test("docs/records.schema.json is the contract's JSON Schema: npm run schema writes it", () => {
  assert.equal(fs.readFileSync(RECORDS_SCHEMA, "utf8"), recordsSchemaText());
});
