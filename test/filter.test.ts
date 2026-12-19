// The filter: its fields read from a page's data, the queries it reads and
// what it says of those it cannot, and the commands keeping the sessions
// that pass it, on this machine and on a page of it alike.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, describe, test } from "node:test";
import { sessions } from "../lib/access.ts";
import type { SessionLine, SessionsAnswer } from "../lib/access.ts";
import { ArgumentError } from "../lib/errors.ts";
import { FIELDS, FilterError, facetsOf, parseFilter, passes } from "../lib/filter.ts";
import type { FilterData } from "../lib/filter.ts";
import { writePage } from "../lib/build.ts";
import { page } from "../lib/page.ts";
import type { PageAnswer } from "../lib/page.ts";
import { readPageFile } from "../lib/page-file.ts";
import { cost } from "../lib/spend.ts";
import type { CostAnswer } from "../lib/spend.ts";

// gh is a script here, which Windows does not run as a command.
const scripts =
  process.platform === "win32" && "the gh of the fixture is a script, which Windows runs only through a shell";
import { calls } from "../lib/work.ts";
import type { CallsAnswer } from "../lib/work.ts";
import { makeFixture } from "./fixture/make.ts";

// Three sessions: Claude Code's with a subagent, a compaction and two models;
// Codex's with a failed call; and one that called nothing.
const turn = (s: number, extra: object) => ({
  s,
  t: 0,
  e: 1,
  k: 0,
  x: "",
  br: "",
  tk: [0, 0, 0, 0, 0],
  m: "",
  c: 0,
  ...extra,
});
// A call: session, flags (1 a subagent's, 2 failed) and tool.
const call = (s: number, flags: number, tool: number) => [0, 10, 0, s, flags, tool, 0, -1];
const DATA = {
  t0: 1796169600,
  checkKinds: ["test", "build", "lint", "types"],
  projects: ["shop", "lab"],
  sessions: [
    { id: "aaaa1111", title: "Cart total", p: 0, entry: "cli", a: 0, b: 9, cost: 2.5 },
    {
      id: "0000c0de",
      uid: "codex-thread-0000c0de",
      host: "codex",
      title: "Keyboard",
      p: 0,
      entry: "vscode",
      a: 0,
      b: 9,
      cost: 0.4,
      np: 3,
      f: 0,
    },
    { id: "bbbb2222", title: "Notes", p: 1, entry: "cli", a: 0, b: 9, cost: 0 },
  ],
  prompts: [
    turn(0, { br: "main", tk: [0, 1200, 0, 0, 1], cx: 300000, mr: { "claude-opus-5-5": 3, "claude-haiku-5-5": 1 } }),
    turn(0, { k: 4, br: "fix", tk: [0, 1300, 0, 0, 1], cx: 400000 }),
    turn(1, { m: "gpt-5.5", tk: [0, 1500, 0, 0, 1], cx: 800000 }),
    turn(2, { m: "claude-opus-5-5" }),
  ],
  tools: ["Bash", "Agent", "Read", "exec_command"],
  details: ["", "lib/cart.ts", "~/notes/todo.md", "src/restore.ts"],
  calls: [call(0, 0, 0), call(0, 0, 1), call(0, 1, 2), call(1, 2, 3), call(1, 0, 3)].flat(),
  // Cart total reads lib/cart.ts and, in its subagent, a note; Keyboard
  // edits lib/cart.ts and searches src/restore.ts.
  touches: [0, 1, 0, 2, 2, 0, 4, 1, 2, 4, 3, 1],
  agents: [
    [0, 1],
    [2, -1],
  ],
  callAgents: [0, 0, 1, 0, 0],
  compactions: [[5, 0, 0, 160000]],
  repos: ["shop/cart"],
  commits: [[1, 0, "abc", "fix", 0, 0]],
  prs: [{ r: "shop/cart", s: 1 }],
  apiErrors: [[1, 1, 1, 0, "error"]],
} as unknown as FilterData;

const facets = facetsOf(DATA);
const kept = (query: string) =>
  DATA.sessions.filter((_, i) => passes(parseFilter(query)!, facets[i])).map((s) => s.title);
const wrong = (query: string) => {
  try {
    parseFilter(query);
  } catch (e) {
    assert.ok(e instanceof FilterError, String(e));
    return e.message;
  }
  assert.fail(`${query} read`);
};

test("a page built before the work's flags gives no outcome", () => {
  const old = facetsOf({ ...DATA, checkKinds: undefined } as unknown as FilterData);
  assert.ok(Number.isNaN(old[0].outcome));
});

describe("a session's fields", () => {
  test("are read from a page's data, text in lower case and names written one way", () => {
    assert.deepEqual(facets[0], {
      host: "claude-code",
      app: "cli",
      project: "shop",
      title: "cart total",
      model: ["claude-haiku-5-5", "claude-opus-5-5"],
      tool: ["agent", "bash", "read"],
      file: ["read:lib/cart.ts", "read:~/notes/todo.md"],
      branch: ["fix", "main"],
      prompts: 1,
      calls: 3,
      failed: 0,
      outcome: "unedited",
      subagents: 1,
      compactions: 1,
      cost: 2.5,
      start: 1796169600,
      end: 1796169609,
      duration: 9,
      worktime: 1,
      waiting: 0,
      repo: ["shop/cart"],
      commits: 1,
      prs: 0,
      output: 2500,
      context: 400000,
      errors: 0,
      fork: false,
      id: "aaaa1111",
    });
    assert.deepEqual(facets[1], {
      host: "codex",
      app: "vscode",
      project: "shop",
      title: "keyboard",
      model: ["gpt-5-5"],
      tool: ["exec_command"],
      file: ["edit:lib/cart.ts", "search:src/restore.ts"],
      branch: [],
      prompts: 3,
      calls: 2,
      failed: 1,
      outcome: "unedited",
      subagents: 0,
      compactions: 0,
      cost: 0.4,
      start: 1796169600,
      end: 1796169609,
      duration: 9,
      worktime: 1,
      waiting: 0,
      repo: ["shop/cart"],
      commits: 0,
      prs: 1,
      output: 1500,
      context: 800000,
      errors: 1,
      fork: true,
      id: ["0000c0de", "codex-thread-0000c0de"],
    });
  });

  test("count a subagent only where it made a call, as the page does", () => {
    assert.equal(facets[2].subagents, 0);
  });

  test("each have a name of their own and a help", () => {
    assert.equal(new Set(FIELDS.map((f) => f.name)).size, FIELDS.length);
    for (const f of FIELDS) assert.match(f.help, /\w/, f.name);
    assert.deepEqual(
      Object.keys(facets[0]),
      FIELDS.map((f) => f.name),
    );
  });

  test("round a local time of day to its whole minute for every operator", () => {
    const start = new Date(2026, 11, 1, 12, 0).getTime() / 1000;
    const at = (query: string, value: number) => passes(parseFilter(query)!, { start: value });
    const minute = '"2026-12-01 12:00"';
    assert.equal(at(`start:${minute}`, start), true);
    assert.equal(at(`start:${minute}`, start + 59), true);
    assert.equal(at(`start:${minute}`, start + 60), false);
    assert.equal(at(`start:>${minute}`, start + 59), false);
    assert.equal(at(`start:>${minute}`, start + 60), true);
    assert.equal(at(`start:>=${minute}`, start), true);
    assert.equal(at(`start:>=${minute}`, start - 1), false);
    assert.equal(at(`start:<${minute}`, start - 1), true);
    assert.equal(at(`start:<${minute}`, start), false);
    assert.equal(at(`start:<=${minute}`, start + 59), true);
    assert.equal(at(`start:<=${minute}`, start + 60), false);
    const second = '"2026-12-01 12:00:07"';
    assert.equal(at(`start:${second}`, start + 7), true);
    assert.equal(at(`start:${second}`, start + 8), false);
  });
});

describe("a filter", () => {
  test("is nothing when empty", () => {
    assert.equal(parseFilter(""), null);
    assert.equal(parseFilter("  "), null);
  });

  test("keeps the sessions whose fields match, a list where one of its values does", () => {
    assert.deepEqual(kept("host:codex"), ["Keyboard"]);
    assert.deepEqual(kept("tool:Agent"), ["Cart total"]);
    assert.deepEqual(kept("model:haiku"), ["Cart total"]);
    assert.deepEqual(kept("branch:fix"), ["Cart total"]);
  });

  test("joins its terms with AND, OR, NOT, - and parentheses, AND where none is written", () => {
    assert.deepEqual(kept("project:shop AND failed:>0"), ["Keyboard"]);
    assert.deepEqual(kept("project:shop failed:>0"), ["Keyboard"]);
    assert.deepEqual(kept("host:codex OR project:lab"), ["Keyboard", "Notes"]);
    assert.deepEqual(kept("NOT host:codex"), ["Cart total", "Notes"]);
    assert.deepEqual(kept("-host:claude"), ["Keyboard"]);
    assert.deepEqual(kept("(host:codex OR subagents:>0) AND NOT cost:<1"), ["Cart total"]);
  });

  test("compares numbers, and takes ranges", () => {
    assert.deepEqual(kept("cost:>1"), ["Cart total"]);
    assert.deepEqual(kept("calls:[2 TO 3]"), ["Cart total", "Keyboard"]);
    assert.deepEqual(kept("prompts:3"), ["Keyboard"]);
  });

  test("reads local times, durations, tokens, flags and ids", () => {
    assert.deepEqual(kept("start:2026-12-02"), ["Cart total", "Keyboard", "Notes"]);
    assert.deepEqual(kept("start:2026-12"), ["Cart total", "Keyboard", "Notes"]);
    assert.deepEqual(kept('start:"2026-12-02 01:00"'), ["Cart total", "Keyboard", "Notes"]);
    assert.deepEqual(kept("start:>=2026-12-02"), ["Cart total", "Keyboard", "Notes"]);
    assert.deepEqual(kept("start:>2026-12-02"), []);
    assert.deepEqual(kept("start:<2026-12-02"), []);
    assert.deepEqual(kept("start:<=2026-12-02"), ["Cart total", "Keyboard", "Notes"]);
    assert.deepEqual(kept('start:["2026-12-02" TO "2026-12-02"]'), ["Cart total", "Keyboard", "Notes"]);
    assert.deepEqual(kept("duration:>2s"), ["Cart total", "Keyboard", "Notes"]);
    assert.deepEqual(kept('duration:>"0.1min"'), ["Cart total", "Keyboard", "Notes"]);
    assert.deepEqual(kept('duration:>"0.1m"'), ["Cart total", "Keyboard", "Notes"]);
    assert.deepEqual(kept('duration:>"0.0001h"'), ["Cart total", "Keyboard", "Notes"]);
    assert.deepEqual(kept('duration:>"0.0001d"'), ["Cart total", "Keyboard", "Notes"]);
    assert.deepEqual(kept("duration:>1min"), []);
    assert.deepEqual(kept('duration:>"1.5s"'), ["Cart total", "Keyboard", "Notes"]);
    assert.deepEqual(kept("context:>500k"), ["Keyboard"]);
    assert.deepEqual(kept('context:>"0.5M"'), ["Keyboard"]);
    assert.deepEqual(kept("fork:true"), ["Keyboard"]);
    assert.deepEqual(kept("fork:false"), ["Cart total", "Notes"]);
    assert.deepEqual(kept("id:codex-thread-0000c0de"), ["Keyboard"]);
    assert.deepEqual(kept("commits:1"), ["Cart total"]);
    assert.deepEqual(kept("prs:1"), ["Keyboard"]);
    assert.deepEqual(kept('repo:"shop/cart"'), ["Cart total", "Keyboard"]);
  });

  test("takes a number as the number, not as digits a number holds", () => {
    // 2.5 holds a 2, and 0.4 a 0.
    assert.deepEqual(kept("cost:2"), []);
    assert.deepEqual(kept("cost:0"), ["Notes"]);
    assert.deepEqual(kept("cost:2.5"), ["Cart total"]);
  });

  test("matches text in part and in any case, quoted or not, a pattern whole", () => {
    assert.deepEqual(kept('title:"CART tot"'), ["Cart total"]);
    assert.deepEqual(kept("TOOL:bash"), ["Cart total"]);
    assert.deepEqual(kept("project:ho"), ["Cart total", "Keyboard"]);
    assert.deepEqual(kept("project:/^LAB$/"), ["Notes"]);
    assert.deepEqual(kept("title:true"), []);
  });

  test("looks for a word alone in every field of text, each written its way", () => {
    assert.deepEqual(kept("cart"), ["Cart total", "Keyboard"]);
    assert.deepEqual(kept("opus-5.5"), ["Cart total", "Notes"]);
    assert.deepEqual(kept("5.5"), ["Cart total", "Keyboard", "Notes"]);
    assert.deepEqual(kept("-codex"), ["Cart total", "Notes"]);
  });

  test("takes a model's or a host's name as people write it", () => {
    for (const name of ["opus-5.5", '"Opus 5.5"', "claude-opus-5-5", "OPUS_5_5"])
      assert.deepEqual(kept(`model:${name}`), ["Cart total", "Notes"], name);
    assert.deepEqual(kept("model:5.5"), ["Cart total", "Keyboard", "Notes"]);
    assert.deepEqual(kept("model:gpt-5.5"), ["Keyboard"]);
    assert.deepEqual(kept('host:"Claude Code"'), ["Cart total", "Notes"]);
    assert.deepEqual(kept("host:claude"), ["Cart total", "Notes"]);
  });

  test("takes a tool's name as the page names it, and as the host does", () => {
    const data = {
      ...DATA,
      tools: ["github · create_issue", "pharo · evaluate", "connector · search"],
      calls: [call(0, 0, 0), call(1, 0, 1), call(2, 0, 2)].flat(),
      callAgents: [0, 0, 0],
    } as FilterData;
    const named = facetsOf(data);
    const by = (query: string) =>
      data.sessions.filter((_, i) => passes(parseFilter(query)!, named[i])).map((s) => s.title);
    assert.deepEqual(by("tool:mcp__github__create_issue"), ["Cart total"]);
    assert.deepEqual(by('tool:"github · create_issue"'), ["Cart total"]);
    assert.deepEqual(by("tool:mcp__github"), ["Cart total"]);
    assert.deepEqual(by("tool:mcp__plugin_pharo-agent_pharo__evaluate"), ["Keyboard"]);
    assert.deepEqual(by("tool:mcp__0a1b2c3d-1111-4222-8333-444455556666__search"), ["Notes"]);
  });

  test("takes a file by its path or its end, as files --file does, written as it is", () => {
    assert.deepEqual(kept("file:lib/cart.ts"), ["Cart total", "Keyboard"]);
    assert.deepEqual(kept("file:cart.ts"), ["Cart total", "Keyboard"]);
    assert.deepEqual(kept("file:./lib/cart.ts"), ["Cart total", "Keyboard"]);
    assert.deepEqual(kept('file:"lib/cart.ts"'), ["Cart total", "Keyboard"]);
    assert.deepEqual(kept("file:lib//./cart.ts"), ["Cart total", "Keyboard"]);
    assert.deepEqual(kept("file:lib\\cart.ts"), ["Cart total", "Keyboard"]);
    // From a folder's start, and in the case written.
    assert.deepEqual(kept("file:art.ts"), []);
    assert.deepEqual(kept("file:store.ts"), []);
    assert.deepEqual(kept("file:restore.ts"), ["Keyboard"]);
    assert.deepEqual(kept("file:Lib/Cart.ts"), []);
    // A whole path is that file alone.
    assert.deepEqual(kept("file:~/notes/todo.md"), ["Cart total"]);
    assert.deepEqual(kept("file:/notes/todo.md"), []);
    // The touch named first, in any of its forms.
    assert.deepEqual(kept("file:edit:lib/cart.ts"), ["Keyboard"]);
    assert.deepEqual(kept("file:Edited:cart.ts"), ["Keyboard"]);
    assert.deepEqual(kept("file:read:cart.ts"), ["Cart total"]);
    assert.deepEqual(kept("file:search:cart.ts"), []);
    // A pattern, tested on the path; and a path in a group, among terms.
    assert.deepEqual(kept("file:/^src\\//"), ["Keyboard"]);
    // Every session the pattern matches, whatever its flags.
    assert.deepEqual(kept("file:/CART/gi"), ["Cart total", "Keyboard"]);
    assert.deepEqual(kept("(file:lib/cart.ts) -host:codex"), ["Cart total"]);
    // file: in another field's quoted value or pattern is that value's.
    assert.deepEqual(kept('title:"cart file:x" OR file:todo.md'), ["Cart total"]);
    assert.deepEqual(kept("title:/file:x/ OR title:'a file:b' OR file:'lib/cart.ts'"), ["Cart total", "Keyboard"]);
    assert.deepEqual(kept("NOT file:edit:cart.ts AND calls:>0"), ["Cart total"]);
    // A page built before the data held the files cannot tell: no session.
    const older = facetsOf({ ...DATA, touches: undefined } as FilterData);
    assert.deepEqual(
      older.map((f) => passes(parseFilter("file:cart.ts")!, f)),
      [false, false, false],
    );
  });

  test("says what is wrong with one it cannot read", () => {
    assert.match(wrong("hots:codex"), /^has no field "hots": the fields are host, app, .*, id$/);
    assert.match(wrong("host:"), /^gives host no value: write one after the colon/);
    assert.match(wrong("cost:a lot"), /^gives cost no number: write one such as cost:>2/);
    assert.match(wrong("start:tomorrow"), /write one such as start:>=2026-12-01/);
    assert.match(wrong("duration:lots"), /write one such as duration:>2h/);
    assert.match(wrong("output:2bananas"), /write one such as output:>500k/);
    assert.match(wrong("fork:yes"), /write fork:true or fork:false/);
    assert.match(wrong("host:(codex"), /^does not read at character 6: write field:value/);
    assert.match(wrong("branch:feature/x"), /a value that holds a space or a \/ in quotes$/);
    assert.match(wrong("host:codex AND"), /^does not read: .*each followed by a term/);
    assert.match(wrong("()"), /^has empty parentheses/);
    assert.match(wrong("host:codex ()"), /^has empty parentheses/);
    assert.match(wrong("title:>abc"), /^compares title, which is text: only numbers compare/);
    assert.match(wrong("title:[a TO b]"), /^does not read at character/);
    assert.match(wrong("title:/c++/"), /^does not read at character 7: .*regular expression/);
    assert.match(wrong("file:./"), /^gives file no file: write one such as file:lib\/store.ts/);
    assert.match(wrong("file:edit:"), /^gives file no file/);
    assert.match(wrong("file:>2"), /^compares file, which is text/);
    assert.match(wrong("file:/c++/"), /^does not read at character 6: .*regular expression/);
    for (const q of ['cost:>"1"', "cost:<1e3", "cost:>0x10", "cost:>Infinity", "cost:/1/"])
      assert.match(wrong(q), /^gives cost no number/, q);
  });
});

// The fixture's machine: Claude Code's sessions and Codex's threads, in
// several projects.
let tmp: string, saved: NodeJS.ProcessEnv;
before(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cat-filter-"));
  saved = { ...process.env };
  Object.assign(process.env, makeFixture(tmp));
});
after(() => {
  process.env = saved;
  fs.rmSync(tmp, { recursive: true, force: true });
});

const listed = (a: SessionsAnswer | object) => {
  assert.ok("sessions" in a && Array.isArray(a.sessions), JSON.stringify(a));
  return (a as SessionsAnswer).sessions.map((s) => (s as SessionLine).ref).sort();
};
const refs = (filter?: string, o: { page?: string; since?: number; cwd?: string } = {}) =>
  listed(
    sessions({
      ...(o.page ? { page: o.page } : { all: true }),
      ...(o.since && { since: o.since }),
      ...(o.cwd && { cwd: o.cwd }),
      ...(filter && { filter }),
      limit: 500,
    }),
  );

describe("the commands", () => {
  test("keep the sessions that pass the filter, and name it in their scope", () => {
    const all = refs(),
      codex = refs("host:codex");
    assert.ok(codex.length && codex.length < all.length);
    assert.ok(codex.every((r) => r.startsWith("codex:")));
    assert.deepEqual(
      refs("host:claude"),
      all.filter((r) => r.startsWith("claude:")),
    );
    const a = sessions({ all: true, filter: "host:codex", limit: 500 }) as SessionsAnswer;
    assert.deepEqual(a.scope, { all: true, filter: "host:codex", sessions: codex.length });
    assert.ok(refs("duration:>1h").length > 0);
  });

  test("join a filter's terms as sets join", () => {
    const codex = new Set(refs("host:codex")),
      failed = new Set(refs("failed:>0")),
      lab = new Set(refs("project:lab"));
    assert.ok(codex.size && failed.size && lab.size);
    const expected = [...new Set([...codex, ...failed])].filter((r) => !lab.has(r)).sort();
    assert.deepEqual(refs("(host:codex OR failed:>0) AND NOT project:lab"), expected);
  });

  test("answer of the sessions that pass alone: calls and cost too", () => {
    const c = (calls({ all: true, filter: "host:codex", limit: 500 }) as CallsAnswer).calls ?? [];
    assert.ok(c.length);
    assert.ok(c.every((x) => x.ref.startsWith("codex:")));
    const k = cost({ all: true, filter: "host:codex" }) as CostAnswer;
    assert.equal(k.scope.filter, "host:codex");
    assert.equal(k.scope.sessions, refs("host:codex").length);
  });

  test("say what is wrong with a filter they cannot read", () => {
    assert.throws(
      () => sessions({ all: true, filter: "hots:codex" }),
      (e: unknown) => e instanceof ArgumentError && e.message.startsWith('filter has no field "hots"'),
    );
  });

  test("keep the same sessions of a page as of this machine, in the time asked for", async () => {
    const filters = [
      "host:codex",
      "failed:>0",
      "calls:>5",
      "tool:Agent OR subagents:>0",
      "model:opus -project:lab",
      "duration:>1h",
      "file:prices.md",
      "file:edit:prices.md -host:codex",
    ];
    for (const since of [undefined, Date.parse("2026-11-04T00:00:00+01:00") / 1000]) {
      const out = path.join(tmp, `page-${since ?? "all"}.html`);
      const written = (await page({ all: true, out, github: false, ...(since && { since }) })) as PageAnswer;
      for (const filter of filters)
        assert.deepEqual(refs(filter, { page: written.page }), refs(filter, { since }), `${filter} since ${since}`);
    }
    // In the window, a session's calls before it count for nothing.
    const since = Date.parse("2026-11-04T00:00:00+01:00") / 1000;
    assert.ok(refs("calls:>5", { since }).length < refs("calls:>5").length);
    // The sessions that edited a file are some of those that touched it.
    const touched = refs("file:prices.md"),
      edited = refs("file:edit:prices.md");
    assert.ok(edited.length && edited.every((r) => touched.includes(r)), `${edited.join()} of ${touched.join()}`);
    assert.ok(touched.length < refs().length);
    // A page built before its data held the files says so, and keeps none.
    const whole = path.join(tmp, "page-all.html"),
      { data } = readPageFile(whole);
    assert.ok(data.touches?.length);
    delete data.touches;
    const older = writePage(tmp, JSON.stringify(data), path.join(tmp, "page-older.html"));
    const answer = sessions({ page: older, filter: "file:prices.md", limit: 500 }) as SessionsAnswer;
    assert.deepEqual([answer.sessions, answer.scope.lacks?.includes("files")], [[], true]);
    const kept = sessions({ page: whole, filter: "file:prices.md", limit: 500 }) as SessionsAnswer;
    assert.equal(kept.scope.lacks?.includes("files"), false);
  });

  test("read repos, commits, pull requests and API errors like the page", { skip: scripts }, async () => {
    const oldPath = process.env.PATH;
    process.env.PATH = [path.join(import.meta.dirname, "fixture", "bin"), oldPath].filter(Boolean).join(path.delimiter);
    process.env.FIXTURE_FORGES = path.resolve(import.meta.dirname, "fixture", "forges.json");
    fs.writeFileSync(
      path.join(tmp, "config.json"),
      JSON.stringify({ author: "Test Author", github: { user: "tester" } }),
    );
    try {
      const written = (await page({ all: true, out: path.join(tmp, "forges.html") })) as PageAnswer;
      for (const filter of ["prs:>0", "commits:0", "errors:>0"]) {
        const fromPage = refs(filter, { page: written.page });
        const fromCommand = refs(filter, { cwd: tmp });
        assert.ok(fromPage.length, `${filter} has fixture sessions`);
        assert.deepEqual(fromCommand, fromPage, filter);
      }
    } finally {
      if (oldPath === undefined) delete process.env.PATH;
      else process.env.PATH = oldPath;
      delete process.env.FIXTURE_FORGES;
    }
  });

  test("read no transcript for the host alone, and keep what a read keeps", () => {
    // Every session read makes calls:>=0 true, as it does not cost:>=0 of
    // one whose host counted no tokens.
    assert.deepEqual(refs("host:codex"), refs("host:codex AND calls:>=0"));
    assert.deepEqual(refs("-host:codex"), refs("-host:codex AND calls:>=0"));
    assert.deepEqual(refs("id:aaaa1111"), refs("id:aaaa1111 AND calls:>=0"));
    assert.ok(refs("-host:codex").length > refs("-host:codex AND cost:>=0").length);
  });
});
