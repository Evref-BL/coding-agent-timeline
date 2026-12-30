// What calls, events and prs answer: the calls listed, filtered and
// counted, either side of a time; what changed on the machine, from the
// plugin registry, the sessions and the repositories they worked in; and the
// pull requests the calls worked on, through the branch of the checkout each
// acted in.
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { argsFound, isMissing, parseQuery, stamp } from "../lib/access.ts";
import { readPart, writePart } from "../lib/forge-cache.ts";
import { BuildError } from "../lib/errors.ts";
import { secretsRedactor } from "../lib/redact.ts";
import { opener, placeOf, scriptEvents } from "../lib/shell.ts";
import {
  branchMoves,
  calls,
  changeKind,
  events,
  forgeFacts,
  prs,
  prsFeed,
  revertTarget,
  toolMatcher,
} from "../lib/work.ts";
import { discoverAll, readAll } from "../lib/discovery.ts";
import { readTranscripts } from "../lib/transcripts.ts";
import { callReader } from "../lib/calls.ts";
import type { CallsAnswer, CallsOptions, EventsAnswer, PrLine, PrsAnswer } from "../lib/work.ts";
import { ALREADY_OPEN, couldOpen, openedWhileRan } from "../lib/forges.ts";
import { cost } from "../lib/spend.ts";
import type { CostAnswer } from "../lib/spend.ts";
import { folderOf, put, session, text } from "./fixture/make.ts";
import { Rollout, meta, write } from "./fixture/codex.ts";
import { silentAt, touching } from "./fixture/touching.ts";
import { homeIn, useEnv, withEnv } from "./fixture/env.ts";
import type { Env } from "./fixture/env.ts";

const A = "aaaa0001-0000-4000-8000-000000000001",
  K = "aaaa0002-0000-4000-8000-000000000002",
  B = "aaaa0003-0000-4000-8000-000000000003";
const ref = (id: string, ...rest: string[]) => [`claude:${id}`, ...rest].join("/");
const T = (h: number, m = 0, s = 0) =>
  `2026-12-01T${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}.000Z`;
const at = (h: number, m = 0) => Date.parse(T(h, m)) / 1000;
/** An Edit's arguments: in `file`, `from` made `to`. */
const edit = (file: string, from = "a", to = "b") => ({ file_path: file, old_string: from, new_string: to });

let tmp: string, home: string, projects: string, repo: string;

/** A gh, in the bin folder of `root`, that answers GraphQL from the forge in
 * its forge.json, by repository: the pull requests, the last updated first,
 * a page at a time, and each one's checks and reviews, none where
 * FAKE_GH_DETAILS is "none"; it logs each query, one a line, to its gh.log,
 * and fails those FAKE_GH_FAIL_ONCE and FAKE_GH_FAIL_PAGES say. */
function fakeGh(root: string): void {
  const dir = path.join(root, "bin"),
    forge = path.join(root, "forge.json"),
    log = path.join(root, "gh.log");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, "gh"),
    `#!/usr/bin/env node
const fs = require("fs");
const q = (process.argv.find((a) => a.startsWith("query=")) || "").slice(6);
fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify(q) + "\\n");
// A query not answered: the first of all where FAKE_GH_FAIL_ONCE names a
// file not made yet, which it makes; every later page where FAKE_GH_FAIL_PAGES.
const once = process.env.FAKE_GH_FAIL_ONCE;
if (once && !fs.existsSync(once)) { fs.writeFileSync(once, ""); process.exit(1); }
if (process.env.FAKE_GH_FAIL_PAGES && q.includes(",after:")) process.exit(1);
const list = JSON.parse(fs.readFileSync(${JSON.stringify(forge)}, "utf8"));
const updated = (p) => p.updatedAt || p.closedAt || p.createdAt;
const data = {};
for (const m of q.matchAll(/(r\\d+):repository\\(owner:"([^"]+)",name:"([^"]+)"\\)\\{pullRequests\\(first:(\\d+)(?:,after:"(\\d+)")?/g)) {
  const all = list[m[2] + "/" + m[3]];
  if (!all) { data[m[1]] = null; continue; }
  const sorted = [...all].sort((a, b) => updated(b).localeCompare(updated(a)));
  const from = m[5] ? Number(m[5]) : 0, to = from + Number(m[4]);
  data[m[1]] = { pullRequests: { pageInfo: { hasNextPage: to < sorted.length, endCursor: String(to) },
    nodes: sorted.slice(from, to).map((p) => ({ ...p, updatedAt: updated(p) })) } };
}
for (const m of process.env.FAKE_GH_DETAILS === "none" ? [] : q.matchAll(/(p\\d+):repository\\(owner:"([^"]+)",name:"([^"]+)"\\)\\{pullRequest\\(number:(\\d+)\\)/g)) {
  const pr = (list[m[2] + "/" + m[3]] || []).find((p) => p.number === Number(m[4]));
  data[m[1]] = pr && { pullRequest: { state: pr.state, reviews: { totalCount: 1 }, commits: { nodes: [{ commit: { statusCheckRollup: { contexts: { totalCount: 2, nodes: [{ conclusion: "SUCCESS" }, { conclusion: "FAILURE" }] } } } }] } } };
}
for (const m of q.matchAll(/(f\\d+):repository\\(owner:"([^"]+)",name:"([^"]+)"\\)\\{pullRequest\\(number:(\\d+)\\)/g)) {
  const pr = (list[m[2] + "/" + m[3]] || []).find((p) => p.number === Number(m[4]));
  const files = pr && (pr.files || []), refs = pr && (pr.refs || []);
  data[m[1]] = pr && { pullRequest: { state: pr.state, mergedAt: pr.mergedAt, additions: pr.additions || 0,
    deletions: pr.deletions || 0, changedFiles: files.length, files: { nodes: files.map((path) => ({ path })) },
    timelineItems: { nodes: refs.map((r) => ({ source: { number: Number(r.split("#")[1]), repository: { nameWithOwner: r.split("#")[0] } } })) } } };
}
process.stdout.write(JSON.stringify({ data }));
`,
  );
  fs.chmodSync(path.join(dir, "gh"), 0o755);
}

// The fake gh is a script, which Windows does not run as a command.
const scripts = process.platform === "win32" && "the fake gh is a script";

/** The environment of the tests of pull requests on the machine in `root`:
 * its sessions, its cache, and the fake gh in its bin folder. */
const machine = (root: string): Env => ({
  CLAUDE_CONFIG_DIR: path.join(root, ".claude"),
  XDG_CACHE_HOME: path.join(root, "cache"),
  PATH: path.join(root, "bin") + path.delimiter + process.env.PATH,
});

/** A checkout in `dir` of example/`name` on GitHub, with one commit on main;
 * answers git run in it. */
function checkout(dir: string, name: string) {
  fs.mkdirSync(dir, { recursive: true });
  const g = (...args: string[]) =>
    execFileSync("git", ["-c", "user.name=T", "-c", "user.email=t@example.com", ...args], { cwd: dir });
  g("init", "-q", "-b", "main");
  g("remote", "add", "origin", `https://github.com/example/${name}.git`);
  g("commit", "-q", "--allow-empty", "-m", "one");
  return g;
}

const z = "0".repeat(40);
/** A line of a reflog: what HEAD did at `t`, a time or seconds. */
const reflogLine = (t: string | number, what: string) =>
  `${z} ${z} T <t@example.com> ${typeof t === "string" ? Date.parse(t) / 1000 : t} +0000\t${what}\n`;

/** Writes the reflog of the checkout in `dir`: each move a time, the branch
 * it left and the one it went to. */
function reflog(dir: string, ...moves: [string | number, string, string][]): void {
  fs.mkdirSync(path.join(dir, ".git", "logs"), { recursive: true });
  fs.writeFileSync(
    path.join(dir, ".git", "logs", "HEAD"),
    moves.map(([t, from, to]) => reflogLine(t, `checkout: moving from ${from} to ${to}`)).join(""),
  );
}

const got = (o: CallsOptions = {}) => {
  const a = calls({ all: true, ...o });
  assert.ok(!isMissing(a), JSON.stringify(a));
  return a as CallsAnswer;
};

before(() => {
  tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "coding-agent-timeline-work-")));
  home = path.join(tmp, "home");
});
// git, below, reads its configuration in this home too.
useEnv(() => homeIn(home));
before(() => {
  projects = path.join(home, ".claude", "projects");
  repo = path.join(home, "repo");
  fs.mkdirSync(repo, { recursive: true });
  const g = (...args: string[]) =>
    execFileSync("git", ["-c", "user.name=T", "-c", "user.email=t@example.com", ...args], {
      cwd: repo,
      env: { ...process.env, GIT_COMMITTER_DATE: "2026-12-01T12:00:00Z", GIT_AUTHOR_DATE: "2026-12-01T12:00:00Z" },
    });
  g("init", "-q");
  g("commit", "-q", "--allow-empty", "-m", "one");
  g("tag", "-a", "v1.0.0", "-m", "v1.0.0");

  // A: its own calls, a subagent's, a failed one, guidance and settings
  // written, on host version 2.1.0.
  const a = session(A, repo)
    .prompt(T(9), "Find the parser")
    .ran(T(9, 0, 5), "toolu_a1", "Bash", { command: "grep -rn parse lib/" }, "lib/x.ts:1: parse", { secs: 2 })
    .ran(T(9, 1), "toolu_a2", "LSP", { operation: "findReferences", filePath: "lib/x.ts" }, "2 references")
    .ran(T(9, 2), "toolu_a3", "Read", { file_path: "missing.md" }, "File does not exist", { failed: true })
    .call(T(9, 3), "toolu_a4", "Agent", { description: "Look", prompt: "Look around" })
    .result(T(9, 6), "toolu_a4", [text("Done.")], false, { toolUseResult: { status: "completed", agentId: "look" } })
    .prompt(T(11), "Write the guidance")
    .ran(T(11, 0, 5), "toolu_a5", "Edit", edit(path.join(repo, "CLAUDE.md")), "ok")
    .ran(T(11, 0, 8), "toolu_a6", "Edit", edit(path.join(repo, "CLAUDE.md"), "b", "c"), "ok")
    .call(T(11, 1), "toolu_a7", "Edit", edit(path.join(repo, "AGENTS.md"), "x", "y"))
    .result(T(11, 1, 1), "toolu_a7", "String to replace not found", true)
    .ran(T(11, 2), "toolu_a8", "Write", { file_path: path.join(repo, ".mcp.json"), content: "{}" }, "ok");
  put(path.join(projects, folderOf(repo), `${A}.jsonl`), a.lines);
  const sub = session(A, repo, { tag: "s" })
    .prompt(T(9, 3, 10), "Look around", { isSidechain: true })
    .ran(T(9, 3, 20), "toolu_s1", "Bash", { command: "rg parse" }, "x", { sidechain: true, secs: 10 })
    .say(T(9, 5), [text("Done.")], { sidechain: true });
  put(path.join(projects, folderOf(repo), A, "subagents", "agent-look.jsonl"), sub.lines);

  // K: a fork of A, its copies keeping A's ids, then a call of its own, on
  // version 2.2.0.
  const k = session(K, repo, { version: "2.2.0" })
    .raw(...a.lines.slice(0, 3))
    .prompt(T(14), "Go on")
    .ran(T(14, 0, 5), "toolu_k1", "lsp", { operation: "hover" }, "a type");
  put(path.join(projects, folderOf(repo), `${K}.jsonl`), k.lines);

  // B: another project, a day later.
  const b = session(B, path.join(home, "other"), { version: "2.2.0" })
    .prompt("2026-12-02T09:00:00.000Z", "Hello")
    .ran("2026-12-02T09:00:05.000Z", "toolu_b1", "mcp__plugin_pharo_x__evaluate", { code: "3 + 4" }, "7");
  put(path.join(projects, folderOf(path.join(home, "other")), `${B}.jsonl`), b.lines);

  fs.mkdirSync(path.join(home, ".claude", "plugins"), { recursive: true });
  fs.writeFileSync(
    path.join(home, ".claude", "plugins", "installed_plugins.json"),
    JSON.stringify({
      version: 2,
      plugins: {
        "lsp@local": [{ scope: "user", version: "7.0.2", installedAt: T(10, 30), lastUpdated: T(10, 30) }],
        "pharo@x": [{ scope: "user", version: "1.9.1", installedAt: "2026-11-01T08:00:00.000Z", lastUpdated: T(8) }],
      },
    }),
  );
});

after(() => fs.rmSync(tmp, { recursive: true, force: true }));

describe("calls", () => {
  test("lists the calls newest first, each with its reference, arguments, seconds and outcome", () => {
    const a = got({ limit: 4 });
    assert.deepEqual(
      a.calls!.map((c) => [c.ref, c.tool, c.secs, c.error ?? false, c.subagent ?? ""]),
      [
        [ref(B, "toolu_b1"), "mcp__plugin_pharo_x__evaluate", 1, false, ""],
        [ref(K, "toolu_k1"), "lsp", 1, false, ""],
        [ref(A, "toolu_a8"), "Write", 1, false, ""],
        [ref(A, "toolu_a7"), "Edit", 1, true, ""],
      ],
    );
    assert.equal(a.more, 7);
    // A fork's copies of its parent's calls count once, as its parent's.
    // The hosts noted no start: how long each waited is not known, not 0.
    const starts = { known: 0, unknown: 11, overlapped: 10, alone: 10, aloneSecs: 20 };
    assert.deepEqual(a.total, { sessions: 3, turns: 4, calls: 11, failed: 2, secs: 200, ran: 190, starts });
    assert.equal(a.calls![0].args, "3 + 4");
  });

  test("keeps the calls of the tools named, in any case, * for any characters; of the words their arguments hold; whose", () => {
    const tools = (o: CallsOptions) => got(o).calls!.map((c) => c.ref.split("/").at(-1));
    assert.deepEqual(tools({ tools: ["LSP"] }), ["toolu_k1", "toolu_a2"]);
    assert.deepEqual(tools({ tools: ["mcp__plugin_pharo*"] }), ["toolu_b1"]);
    assert.deepEqual(tools({ tools: ["bash"], args: ["grep", "rg"] }), ["toolu_s1", "toolu_a1"]);
    assert.deepEqual(tools({ tools: ["bash"], args: ["grep parse"] }), ["toolu_a1"]);
    assert.deepEqual(tools({ who: "subagent" }), ["toolu_s1"]);
    assert.deepEqual(tools({ failed: true }), ["toolu_a7", "toolu_a3"]);
    assert.equal(got({ tools: ["bash"], who: "subagent" }).calls![0].subagent, "agent-look");
    assert.throws(() => calls({ who: "someone" }), BuildError);
  });

  test("counts by one or two dimensions: times in order, the others the most first", () => {
    const a = got({ by: ["day", "tool"] });
    assert.deepEqual(
      a.rows!.map((r) => [r.day, r.tool, r.calls]),
      [
        ["2026-12-01", "Edit", 3],
        ["2026-12-01", "Bash", 2],
        ["2026-12-01", "Agent", 1],
        ["2026-12-01", "LSP", 1],
        ["2026-12-01", "lsp", 1],
        ["2026-12-01", "Read", 1],
        ["2026-12-01", "Write", 1],
        ["2026-12-02", "mcp__plugin_pharo_x__evaluate", 1],
      ],
    );
    const p = got({ by: ["project"] });
    assert.deepEqual(
      p.rows!.map((r) => [r.project, r.calls, r.failed]),
      [
        ["repo", 10, 2],
        ["other", 1, 0],
      ],
    );
    assert.equal(got({ by: ["tool"], limit: 2 }).more, 6);
    // Whose: the sessions' own agents and their subagents, as cost counts.
    assert.deepEqual(
      got({ by: ["who"] }).rows!.map((r) => [r.who, r.calls]),
      [
        ["agent", 10],
        ["subagent", 1],
      ],
    );
    assert.deepEqual(
      got({ by: ["agent"], who: "subagent" }).rows!.map((r) => [r.agent, r.calls]),
      [[ref(A, "agent-look"), 1]],
    );
    assert.throws(() => calls({ by: ["colour"] }), BuildError);
    assert.throws(() => calls({ by: ["day", "tool", "week"] }), BuildError);
  });

  test("says why each call failed, and counts by failure class and pattern, each pattern with its newest call", () => {
    assert.deepEqual(
      got({ failed: true }).calls!.map((c) => [c.failure, c.message]),
      [
        ["domain", "String to replace not found"],
        ["domain", "File does not exist"],
      ],
    );
    assert.deepEqual(
      got({ by: ["failure"] }).rows!.map((r) => [r.failure, r.calls, r.failed]),
      [
        ["ok", 9, 0],
        ["domain", 2, 2],
      ],
    );
    assert.deepEqual(
      got({ by: ["class", "pattern"] }).rows!.map((r) => [r.failure, r.pattern, r.calls, r.example]),
      [
        ["ok", "ok", 9, undefined],
        ["domain", "File does not exist", 1, ref(A, "toolu_a3")],
        ["domain", "String to replace not found", 1, ref(A, "toolu_a7")],
      ],
    );
  });

  test("answers each side of a time apart, with its sessions and turns", () => {
    const a = got({ tools: ["lsp", "bash"], split: at(10, 30) });
    assert.equal(a.split, stamp(at(10, 30)));
    assert.deepEqual(
      [a.before!.sessions, a.before!.turns, a.before!.rows.map((r) => [r.tool, r.calls])],
      [
        1,
        1,
        [
          ["Bash", 2],
          ["LSP", 1],
        ],
      ],
    );
    assert.deepEqual(
      [a.after!.sessions, a.after!.turns, a.after!.rows.map((r) => [r.tool, r.calls])],
      [3, 3, [["lsp", 1]]],
    );
  });

  test("keeps what was made in the time asked for", () => {
    const a = got({ since: at(10), until: at(12) });
    assert.deepEqual(
      a.calls!.map((c) => c.ref.split("/").at(-1)),
      ["toolu_a8", "toolu_a7", "toolu_a6", "toolu_a5"],
    );
    assert.equal(a.total!.turns, 1);
  });

  test("leaves out the current turn of the session asking, and keeps its earlier ones", () => {
    const all = got().total!,
      asking = got({ current: A }).total!;
    // A's last turn: its four edits and writes.
    assert.deepEqual([all.calls - asking.calls, all.turns - asking.turns], [4, 1]);
    assert.ok(got({ current: ref(A) }).calls!.every((c) => !c.ref.endsWith("toolu_a8")));
    assert.deepEqual(got({ current: K }).total!.calls, all.calls - 1);
  });

  test("tool names match in any case, a star anywhere for any characters", () => {
    const m = toolMatcher(["Bash", "mcp__pharo*"])!;
    assert.ok(m("bash") && m("mcp__pharo__evaluate") && m("MCP__PHAROS"));
    assert.ok(!m("Read"));
    assert.equal(toolMatcher([]), null);
    const names = [
      "mcp__a__image_delete",
      "mcp__a__image_list",
      "mcp__b.c__image_delete",
      "image_delete",
      "Bash",
      "BashOutput",
    ];
    const found = (...given: string[]) => names.filter(toolMatcher(given)!);
    assert.deepEqual(found("*image_delete"), [names[0], names[2], names[3]]);
    assert.deepEqual(found("mcp__*__IMAGE_*"), names.slice(0, 3));
    assert.deepEqual(found("*a__image*list*,bash"), [names[1], "Bash"]);
    assert.deepEqual(found("mcp__bxc*"), []);
    assert.deepEqual(found("*"), names);
  });

  test("a tool's name is matched as a whole, however many stars, in no time", () => {
    // Every name of up to five letters, against patterns with stars anywhere.
    const words = (n: number, of: string[]): string[] =>
      n ? ["", ...words(n - 1, of).flatMap((w) => of.map((c) => c + w))] : [""];
    const names = [...new Set(words(5, ["a", "b"]))].filter(Boolean);
    for (const given of new Set(words(4, ["a", "b", "*"]))) {
      if (!given) continue;
      const m = toolMatcher([given])!,
        re = new RegExp(`^${given.replaceAll("*", ".*")}$`);
      assert.deepEqual(
        names.filter(m),
        names.filter((n) => re.test(n)),
        given,
      );
    }
    const from = performance.now();
    assert.ok(!toolMatcher([`${"*_".repeat(8)}*absent`])!("mcp__plugin_demo_demo__list_inventory_entries"));
    assert.ok(performance.now() - from < 1000);
  });

  test("a tool asked for that no call is of is said, with the tools of a like name", () => {
    const none = got({ tools: ["evaluate"] });
    assert.equal(none.total!.calls, 0);
    assert.equal(none.note, "no call read here is of a tool named evaluate; like it: mcp__plugin_pharo_x__evaluate");
    assert.equal(got({ tools: ["weather*"] }).note, "no call read here is of a tool named weather*");
    // One of two is found: the other is said all the same.
    const one = got({ tools: ["*evaluate", "weather"] });
    assert.deepEqual([one.total!.calls, one.note], [1, "no call read here is of a tool named weather"]);
    // The tool is there, and the arguments leave its calls out.
    assert.equal(got({ tools: ["Bash"], args: ["marmalade"] }).note, undefined);
  });

  describe("of long commands", () => {
    const L = "aaaa0009-0000-4000-8000-000000000009",
      key = "ghp_" + "aZ3kQ9xP2mW7vB5nR8tL4yD6".repeat(2).slice(0, 36);
    // Both start alike, and what they run is far in, at the start of a line.
    const start = `S=/work/${"deep/".repeat(30)}scratch; export KEY=${key}\n`;
    let long: string;
    const rows = (o: CallsOptions) =>
      withEnv({ CLAUDE_CONFIG_DIR: path.join(long, ".claude") }, () => got({ tools: ["Bash"], ...o }).calls!);
    before(() => {
      long = path.join(tmp, "long");
      const lines = session(L, long)
        .prompt(T(9), "Test it")
        .ran(
          T(9, 1),
          "toolu_l1",
          "Bash",
          { command: `${start}docker run --rm users-tests all`, description: "Run the users' tests" },
          "ok",
        )
        .ran(
          T(9, 2),
          "toolu_l2",
          "Bash",
          { command: `${start}\tmake deploy\n# users are told ${"later ".repeat(40)}` },
          "ok",
        )
        .ran(T(9, 3), "toolu_l3", "Bash", { command: "ls C:\\Temp" }, "ok")
        .ran(T(9, 4), "toolu_l4", "Bash", { command: `${start}open ${"w".repeat(96)}1 now` }, "ok")
        .ran(T(9, 5), "toolu_l5", "Bash", { command: `${start}open ${"w".repeat(150)}2 now` }, "ok")
        .ran(T(9, 6), "toolu_l6", "Bash", { command: "./weigh" }, `${"x".repeat(270)} ${key}`, { failed: true }).lines;
      put(path.join(long, ".claude", "projects", folderOf(long), `${L}.jsonl`), lines);
    });

    test("full lists the whole command with line breaks, blanking secrets before display", () => {
      const [c] = rows({ args: ["make"], full: true });
      assert.equal(
        c.args,
        start.replace(key, "[redacted secret]") + "\tmake deploy\n# users are told " + "later ".repeat(40),
      );
      assert.ok(rows({ args: ["make"] })[0].args.length <= 120);
      assert.throws(() => rows({ full: true, by: ["tool"] }), /individual calls/);
    });

    test("finds a word that starts a line of its arguments, and a path's backslashes", () => {
      const ids = (args: string) => rows({ args: [args] }).map((c) => c.ref.split("/").at(-1));
      assert.deepEqual(ids("docker"), ["toolu_l1"]);
      assert.deepEqual(ids("make"), ["toolu_l2"]);
      assert.deepEqual(ids("ndocker"), []);
      assert.deepEqual(ids("C:\\Temp"), ["toolu_l3"]);
    });

    test("shows a long word whole where it fits, else its start", () => {
      const word = `${"w".repeat(96)}1`;
      const [l4] = rows({ args: [word] });
      assert.ok(l4.args.includes(word) && l4.args.length <= 120, l4.args);
      const [l5] = rows({ args: [`${"w".repeat(150)}2`] });
      assert.match(l5.args, /^…w{100,}…$/);
    });

    test("shows a piece around each word where they are far apart, so that commands that start alike differ", () => {
      const scale = (kind: string) =>
        `cd /work/${"deep/".repeat(12)}scales && export OUT="/work/out" LOG="/work/log" && ./weigh.sh --kind ${kind} --unit gram`;
      const shown = (command: string, words: string) =>
        argsFound(secretsRedactor(), "Bash", { command }, [parseQuery(words)]);
      const rows = ["pears", "plums", "apples"].map((k) => shown(scale(k), "cd weigh"));
      rows.forEach((r, i) =>
        assert.match(r, new RegExp(`^cd /work/.* … .*weigh\\.sh --kind ${["pears", "plums", "apples"][i]}`)),
      );
      // Each word is shown, whatever stands between them, in the width of any row.
      const fill = ['say "a" "b" ', '"'.repeat(9) + " ", "plain words ", "🍵 tea "];
      for (const f of fill)
        for (const n of [2, 3, 4, 5]) {
          const words = Array.from({ length: n }, (_, i) => `word${i}`);
          const command = f.repeat(30) + words.map((w) => w + " " + f.repeat(40)).join("");
          const row = shown(command, words.join(" "));
          for (const w of words) assert.ok(row.includes(w), `${w} of ${n}: ${row}`);
          assert.ok(JSON.stringify(row).length - 2 <= 120, row);
        }
      // More words than there is room for: the rarest first.
      const many = Array.from({ length: 11 }, (_, i) => `w${String.fromCharCode(97 + i)}`);
      const command = [...many, ...many].map((w) => `${w} ${"x ".repeat(80)}`).join("") + "last one";
      assert.match(shown(command, [...many, "last"].join(" ")), /last one$/);
      // A word that a piece does not hold is shown by its start.
      const long = "v".repeat(100);
      assert.match(shown(`cd ${"x ".repeat(100)}${long} ok`, `cd ${long}`), /^cd .* … v{40,}…$/);
    });

    test("blanks what a failed call said before it is cut", () => {
      const [l6] = rows({ failed: true });
      assert.match(l6.message!, /^x{270} /);
      assert.ok(!l6.message!.includes(key.slice(0, 8)), l6.message);
    });

    test("shows the arguments where the words are, secrets blanked, and what the agent said it is for", () => {
      const [l1] = rows({ args: ["docker"] });
      assert.match(l1.args, /^….*docker run --rm users-tests all$/);
      assert.ok(l1.args.length <= 120 && !l1.args.includes(key), l1.args);
      assert.equal(l1.about, "Run the users' tests");
      // The words where the most of them are together, not the first of one.
      assert.match(rows({ args: ["users deploy"] })[0].args, /make deploy # users are told/);
      // Words that the description alone holds.
      assert.match(rows({ args: ['"the users\' tests"'] })[0].args, /Run the users' tests/);
      // With no words, and where the start shows them, the start.
      assert.match(rows({}).at(-1)!.args, /^S=\/work/);
      assert.equal(rows({ args: ["ls"] })[0].args, "ls C:\\Temp");
      assert.equal(rows({ args: ["ls"] })[0].about, undefined);
    });
  });
});

/** What events answers where it lists the changes. */
const told = (a: ReturnType<typeof events>) => a as EventsAnswer & Required<Pick<EventsAnswer, "events">>;

describe("events", () => {
  const all = (o = {}, answer?: Parameters<typeof events>[1]) => told(events(o, answer));

  test("tells the plugins installed and updated, the host's versions, what was written and the tags", () => {
    assert.deepEqual(
      all().events.map((e) => [e.kind, e.what, e.ref ?? "", e.n ?? 1]),
      [
        ["host", "Claude Code 2.2.0 (cli)", ref(K), 1],
        ["release", "tagged repo v1.0.0", "", 1],
        ["config", `wrote ${path.join("~", "repo", ".mcp.json")}`, ref(A, "toolu_a8"), 1],
        ["guidance", `wrote ${path.join("~", "repo", "CLAUDE.md")}`, ref(A, "toolu_a5"), 2],
        ["plugin", "installed lsp@local 7.0.2", "", 1],
        ["host", "Claude Code 2.1.0 (cli)", ref(A), 1],
        ["plugin", "updated pharo@x to 1.9.1", "", 1],
        ["plugin", "installed pharo@x", "", 1],
      ],
    );
  });

  test("tells a tag once where two clones of one name hold it", () => {
    const clone = path.join(home, "elsewhere", "repo"),
      X = "eeee9999-0000-4000-8000-000000000001",
      file = path.join(projects, folderOf(clone), `${X}.jsonl`);
    execFileSync("git", ["clone", "-q", repo, clone]);
    put(file, session(X, clone).prompt(T(15), "Look here").lines);
    try {
      assert.deepEqual(
        all({ kinds: ["release"] }).events.map((e) => e.what),
        ["tagged repo v1.0.0"],
      );
    } finally {
      fs.rmSync(path.dirname(file), { recursive: true });
      fs.rmSync(path.dirname(clone), { recursive: true });
    }
  });

  test("looks into no folder that does not answer, and names it", (t) => {
    if (process.platform === "win32") return t.skip("nothing is asked on Windows");
    // As the answer shows it: from ~ in the account's home.
    const own = process.platform === "darwin" ? os.userInfo().homedir : os.homedir();
    const shown = repo.startsWith(own + path.sep) ? "~" + repo.slice(own.length) : repo;
    const [a, touched] = touching(repo, () => all({ kinds: ["release"] }, silentAt(repo)));
    assert.deepEqual([a.events, a.unanswered, touched], [[], [shown], []]);
    const b = all({ kinds: ["release"] }, (dirs) => new Map(dirs.map((d) => [d, true])));
    assert.deepEqual([b.events.map((e) => e.what), b.unanswered], [["tagged repo v1.0.0"], undefined]);
  });

  test("keeps the kinds and the time asked for, and as many as asked", () => {
    assert.deepEqual(
      all({ kinds: ["plugin"], since: at(9) }).events.map((e) => e.what),
      ["installed lsp@local 7.0.2"],
    );
    const two = all({ limit: 2 });
    assert.equal(two.events.length, 2);
    assert.equal(two.more, 6);
    assert.throws(() => events({ kinds: ["weather"] }), BuildError);
    // A version first run before the time asked for was not first run in it.
    assert.deepEqual(all({ kinds: ["host"], since: Date.parse("2026-12-02T00:00:00Z") / 1000 }).events, []);
    assert.deepEqual(
      all({ kinds: ["host"], since: at(13) }).events.map((e) => e.what),
      ["Claude Code 2.2.0 (cli)"],
    );
  });

  test("tells settings from guidance by the path written", () => {
    assert.equal(changeKind("/h/.claude/settings.json"), "config");
    assert.equal(changeKind("/h/.claude/settings.local.json"), "config");
    assert.equal(changeKind("/w/.mcp.json"), "config");
    assert.equal(changeKind("/w/AGENTS.md"), "guidance");
    assert.equal(changeKind("/w/.claude/pharo.AGENTS.md"), "guidance");
    assert.equal(changeKind("/h/.claude/projects/-w/memory/a-fact.md"), "guidance");
    assert.equal(changeKind("/w/.claude/skills/x/SKILL.md"), "guidance");
    assert.equal(changeKind("/w/notes/a.md"), null);
    assert.equal(changeKind("C:\\w\\CLAUDE.md"), "guidance");
  });
});

describe("prs", () => {
  const S = "bbbb0001-0000-4000-8000-000000000001";
  let root: string, shop: string, log: string;
  const ghRuns = () => (fs.existsSync(log) ? fs.readFileSync(log, "utf8").split("\n").filter(Boolean).length : 0);
  const answer = (o: Parameters<typeof prs>[0] = {}) => {
    const a = prs({ all: true, ...o });
    assert.ok(!isMissing(a), JSON.stringify(a));
    return a as PrsAnswer;
  };
  /** The places prs asks about at once, batch by batch, of the sessions in
   * `other`, with no gh. */
  const askedIn = (other: string) => {
    const batches: string[][] = [];
    withEnv({ CLAUDE_CONFIG_DIR: path.join(other, ".claude"), PATH: path.join(root, "nowhere") }, () =>
      prs({ all: true }, (dirs) => {
        batches.push(dirs);
        return new Map(dirs.map((d) => [d, true]));
      }),
    );
    return batches;
  };

  before(() => {
    root = path.join(tmp, "prs");
    shop = path.join(root, "shop");
    checkout(shop, "shop");
    // On feature-x from 10:00 to 13:00.
    reflog(shop, [at(10), "main", "feature-x"], [at(13), "feature-x", "main"]);
    const gone = path.join(root, "gone-wt"),
      lost = path.join(root, "lost");
    // The workspace above the checkout is no checkout, as the session's
    // folder: its calls act in the checkout by path, cd or git -C.
    const s = session(S, root)
      .prompt(T(10, 30), "Add the feature")
      .ran(T(10, 31), "toolu_p1", "Edit", edit(path.join(shop, "lib", "x.ts")), "ok")
      .ran(T(10, 32), "toolu_p2", "Bash", { command: `cd ${shop} && npm test` }, "1 failing", { secs: 5, failed: true })
      // A later step of its command failing, the call opened #7 all the same.
      .call(T(10, 40), "toolu_p3", "Bash", {
        command: "gh pr create --repo example/shop --fill && gh pr edit --add-label ready",
      })
      .result(T(10, 40, 2), "toolu_p3", "https://github.com/example/shop/pull/7\nlabel not found", true)
      // A script turns the issue number from another repository into a
      // pull URL. A complete answer from the forge rules that URL out.
      .call(T(10, 41), "toolu_issue", "Bash", {
        command:
          "gh pr create --repo example/shop --body 'Fixes example/other#93' && echo https://github.com/example/shop/pull/93",
      })
      .result(T(10, 41, 2), "toolu_issue", "https://github.com/example/shop/pull/93")
      .call(T(10, 42), "toolu_mixed", "Bash", { command: "gh pr create --repo example/shop --fill && cat notes" })
      .result(T(10, 42, 2), "toolu_mixed", "See https://github.com/example/shop/pull/94 for example/other#94")
      .prompt(T(11), "Another feature, in a worktree")
      .ran(T(11, 0, 5), "toolu_p4", "Bash", { command: `git -C ${shop} worktree add --detach ${gone}` }, "")
      .ran(T(11, 0, 8), "toolu_p5", "Bash", { command: `cd ${gone} && git checkout -b feature-y` }, "")
      .ran(T(11, 10), "toolu_p6", "Write", { file_path: path.join(gone, "y.ts"), content: "y" }, "ok")
      .ran(T(11, 19), "toolu_p9", "Bash", { command: `cd ${lost} && git status` }, "")
      .ran(T(11, 20), "toolu_p7", "Write", { file_path: path.join(lost, "z.ts"), content: "z" }, "ok")
      .ran(T(11, 21), "toolu_p10", "Write", { file_path: path.join(root, "scratch", "s.ts"), content: "s" }, "ok")
      .prompt(T(13, 30), "Back on main")
      .ran(T(13, 31), "toolu_p8", "Edit", edit(path.join(shop, "README.md")), "ok")
      // On main: a word that could name a file.
      .call(T(13, 40), "toolu_p11", "Bash", { command: `git -C ${shop} checkout feature-z` })
      .result(T(13, 40, 1), "toolu_p11", "error: pathspec 'feature-z' did not match", true);
    put(path.join(root, ".claude", "projects", folderOf(root), `${S}.jsonl`), s.lines);

    // A gh that answers from a file, and logs each run.
    log = path.join(root, "gh.log");
    const forge = path.join(root, "forge.json");
    fs.writeFileSync(
      forge,
      JSON.stringify({
        "example/shop": [
          {
            number: 8,
            title: "Feature Y",
            url: "https://github.com/example/shop/pull/8",
            state: "OPEN",
            createdAt: T(11, 15),
            mergedAt: null,
            closedAt: null,
            headRefName: "feature-y",
          },
          {
            number: 7,
            title: "Feature X",
            url: "https://github.com/example/shop/pull/7",
            state: "MERGED",
            createdAt: T(10, 40),
            mergedAt: T(12),
            closedAt: T(12),
            headRefName: "feature-x",
          },
          {
            number: 6,
            title: "Release",
            url: "https://github.com/example/shop/pull/6",
            state: "MERGED",
            createdAt: T(9),
            mergedAt: T(9, 5),
            closedAt: T(9, 5),
            headRefName: "main",
          },
        ],
      }),
    );
    fakeGh(root);
  });
  useEnv(() => machine(root));

  test("lists each pull request with the calls on its branch, in the checkout each acted in", { skip: scripts }, () => {
    const a = answer();
    assert.deepEqual(
      a.prs.map((p) => [p.pr, p.state, p.calls, p.failed, p.secs, p.turns, p.created ?? null]),
      [
        // The branch made, then the file written, in the worktree since removed.
        ["example/shop#8", "open", 2, 0, 2, 1, null],
        // The edit of a file new to the checkout, the tests, and the worktree
        // added from it, in the next turn.
        ["example/shop#7", "merged", 3, 1, 7, 2, ref(S, "toolu_p3")],
      ],
    );
    const seven = a.prs[1];
    assert.deepEqual(
      [seven.branch, seven.sessions, seven.checks, seven.reviews],
      ["feature-x", [ref(S)], { runs: 2, failed: 1 }, 1],
    );
    // What places them: the commands in the worktree, of the repository it
    // was added from; the checkout's reflog.
    assert.deepEqual(
      a.prs.map((p) => [p.pr, p.evidence, p.named ?? 0, p.weak ?? 0]),
      [
        ["example/shop#8", { command: 2 }, 0, 0],
        ["example/shop#7", { reflog: 3 }, 0, 0],
      ],
    );
    // The calls in a folder gone that git ran in, which no command put on a
    // branch; not the write in a folder gone that was no checkout.
    assert.equal(a.unplaced, 2);
    // Kept: asked again, the forge is not.
    const runs = ghRuns();
    answer();
    assert.equal(ghRuns(), runs);
    assert.deepEqual(
      answer({ state: "merged" }).prs.map((p) => p.pr),
      ["example/shop#7"],
    );
  });

  test("looks into no place that does not answer, and names it", { skip: scripts }, () => {
    const [a, touched] = touching(shop, () => prs({ all: true }, silentAt(shop)) as PrsAnswer);
    assert.deepEqual([a.unanswered, touched], [[shop], []]);
    // The calls in the checkout are on no branch known; the worktree added
    // from it is of a repository known by its branch's name alone.
    assert.deepEqual(
      a.prs.map((p) => [p.pr, p.calls, p.evidence ?? null, p.named ?? 0, p.created ?? null]),
      [
        ["example/shop#8", 2, { command: 2 }, 2, null],
        ["example/shop#7", 0, null, 0, ref(S, "toolu_p3")],
      ],
    );
    // A folder gone that does not answer is not taken for gone: its calls
    // are on no branch known.
    const gone = path.join(root, "gone-wt");
    const [b, inGone] = touching(root, () => prs({ all: true }, silentAt(gone)) as PrsAnswer);
    assert.deepEqual(
      [b.unanswered, inGone.filter((p) => p.startsWith(gone)), b.prs.map((p) => [p.pr, p.calls])],
      [[gone], [], [["example/shop#7", 3]]],
    );
  });

  test("asks at once every place it will look into, where git runs in a here-document too", (t) => {
    if (process.platform === "win32") return t.skip("nothing is asked on Windows");
    const S2 = "bbbb0002-0000-4000-8000-000000000002";
    const other = path.join(tmp, "prs-here"),
      wt = path.join(other, "wt-q"),
      out = path.join(other, "out");
    // Git and gh run elsewhere than the call's folder, its place.
    const s = session(S2, other)
      .prompt(T(10, 30), "A worktree")
      .call(T(10, 31), "toolu_h1", "Bash", {
        command: `bash <<'EOF'\ngit -C ${shop} worktree add -b feat-q ${wt}\nEOF`,
      })
      .result(T(10, 31, 1), "toolu_h1", "")
      .call(T(10, 40), "toolu_h2", "Bash", { command: `bash <<'EOF'\ncd ${out} && gh pr create --fill\nEOF` })
      .result(T(10, 40, 2), "toolu_h2", "https://github.com/example/shop/pull/9");
    put(path.join(other, ".claude", "projects", folderOf(other), `${S2}.jsonl`), s.lines);
    const batches = askedIn(other);
    // The places are asked in one go: the checkout the worktree is added
    // from and where gh ran with the call's own.
    const places = batches.find((b) => b.includes(other)) ?? [];
    assert.ok(
      [shop, out].every((p) => places.includes(p)),
      JSON.stringify(batches),
    );
  });

  test("follows a script a call wrote, redirected before cat, to a file named in two words", (t) => {
    if (process.platform === "win32") return t.skip("nothing is asked on Windows");
    const S3 = "bbbb0003-0000-4000-8000-000000000003";
    const other = path.join(tmp, "prs-script"),
      wt = path.join(other, "wt-s"),
      file = path.join(other, "my s.sh");
    const s = session(S3, other)
      .prompt(T(11, 0), "A script")
      .call(T(11, 1), "toolu_s1", "Bash", {
        command: `> "${file}" cat <<'EOF'\ngit -C ${shop} worktree add -b feat-s ${wt}\nEOF`,
      })
      .result(T(11, 1, 1), "toolu_s1", "")
      .ran(T(11, 2), "toolu_s2", "Bash", { command: `bash "${file}"` }, "");
    put(path.join(other, ".claude", "projects", folderOf(other), `${S3}.jsonl`), s.lines);
    const batches = askedIn(other);
    // The script, once run, adds a worktree from the checkout: it is asked.
    assert.ok(
      batches.some((b) => b.includes(shop)),
      JSON.stringify(batches),
    );
  });

  test("says which repositories the forge could not be asked about", () => {
    const a = withEnv({ PATH: path.join(root, "nowhere"), XDG_CACHE_HOME: path.join(root, "cache-empty") }, answer);
    assert.deepEqual(a.unasked, ["example/shop"]);
    // With no forge even a constructed address must not count as creation.
    assert.deepEqual(
      a.prs.map((p) => [p.pr, p.state ?? null]),
      [["example/shop#7", null]],
    );
  });

  test("says how many pull requests the forge gave no checks or reviews of", { skip: scripts }, () => {
    const a = withEnv({ XDG_CACHE_HOME: path.join(root, "cache-unchecked"), FAKE_GH_DETAILS: "none" }, answer);
    assert.deepEqual(
      a.prs.map((p) => [p.pr, p.checks ?? null]),
      [
        ["example/shop#8", null],
        ["example/shop#7", null],
      ],
    );
    assert.equal(a.unchecked, 2);
  });

  const pr = (number: number, createdAt: string, repo = "shop") => ({
    number,
    createdAt,
    state: "OPEN",
    url: `https://github.com/example/${repo}/pull/${number}`,
  });
  const create = "gh pr create --repo example/shop --fill";
  const ago = (seconds: number) => new Date(Date.now() - seconds * 1000).toISOString();

  for (const offline of [false, true]) {
    test(`a creation newer than the ${offline ? "offline" : "fresh"} list still counts`, { skip: scripts }, () => {
      const dir = path.join(root, offline ? "offline" : "fresh");
      fakeGh(dir);
      const file = path.join(dir, ".claude", "projects", folderOf(dir), `${S}.jsonl`);
      const now = Date.now() / 1000;
      const first = pr(1, ago(4000)),
        second = pr(2, ago(30));
      const s = session(S, dir)
        .prompt(ago(4100), "Open the changes")
        .ran(first.createdAt, "toolu_first", "Bash", { command: create }, first.url);
      const forge = path.join(dir, "forge.json");
      withEnv(machine(dir), () => {
        put(file, s.lines);
        fs.writeFileSync(forge, JSON.stringify({ "example/shop": [first] }));
        assert.deepEqual(
          answer().prs.map((p) => p.pr),
          ["example/shop#1"],
        );
        s.ran(second.createdAt, "toolu_second", "Bash", { command: create }, second.url);
        put(file, s.lines);
        fs.writeFileSync(forge, JSON.stringify({ "example/shop": [first, second] }));
        const kept = readPart<{ repos: Record<string, { at: number }> }>("prs")!;
        kept.repos["example/shop"].at = now - (offline ? 3600 : 60);
        assert.ok(writePart("prs", kept));
        const a = offline ? withEnv({ PATH: path.join(dir, "nowhere") }, answer) : answer();
        assert.deepEqual(a.cached, offline ? ["example/shop"] : undefined);
        assert.deepEqual(
          a.prs.map((p) => [p.pr, p.state]),
          [
            ["example/shop#2", undefined],
            ["example/shop#1", "open"],
          ],
        );
        assert.equal(answer({ refresh: true }).prs[0].state, "open");
      });
    });
  }

  test("a partial list rules out only addresses within its reach", { skip: scripts }, () => {
    const dir = path.join(root, "partial");
    fakeGh(dir);
    const first = pr(1, ago(600)),
      last = ago(300);
    const s = session(S, dir)
      .prompt(ago(700), "Open changes")
      .ran(first.createdAt, "toolu_earlier", "Bash", { command: create }, first.url)
      .ran(
        ago(500),
        "toolu_other",
        "Bash",
        { command: create.replace("shop", "other") },
        "https://github.com/example/shop/pull/998",
      )
      .ran(ago(60), "toolu_absent", "Bash", { command: create }, "https://github.com/example/shop/pull/999");
    put(path.join(dir, ".claude", "projects", folderOf(dir), `${S}.jsonl`), s.lines);
    const list = [first, ...Array.from({ length: 100 }, (_, i) => pr(i + 2, last))];
    fs.writeFileSync(path.join(dir, "forge.json"), JSON.stringify({ "example/shop": list }));
    const a = withEnv({ ...machine(dir), FAKE_GH_FAIL_PAGES: "1" }, answer);
    assert.deepEqual(a.partial, [{ repo: "example/shop", since: stamp(Date.parse(last) / 1000) }]);
    assert.deepEqual(
      a.prs.map((p) => p.pr),
      ["example/shop#1"],
    );
  });

  for (const rename of [false, true]) {
    test(
      `a confirmed address counts ${rename ? "after a rename" : "for each creation in a command"}`,
      { skip: scripts },
      () => {
        const dir = path.join(root, rename ? "rename" : "several");
        fakeGh(dir);
        const shopPr = pr(1, T(10, 1)),
          docsPr = pr(5, T(10, 1), "docs");
        const command = rename ? create.replace("shop", "old") : create + " && gh pr create -R example/docs --fill";
        const s = session(S, dir)
          .prompt(T(10), "Open changes")
          .ran(T(10, 1), "toolu_open", "Bash", { command }, rename ? shopPr.url : shopPr.url + "\n" + docsPr.url);
        put(path.join(dir, ".claude", "projects", folderOf(dir), `${S}.jsonl`), s.lines);
        fs.writeFileSync(
          path.join(dir, "forge.json"),
          JSON.stringify({ "example/shop": [shopPr], "example/docs": [docsPr] }),
        );
        const a = withEnv(machine(dir), answer);
        assert.deepEqual(
          a.prs
            .filter((p) => p.createdBy === "address")
            .map((p) => p.pr)
            .sort(),
          rename ? ["example/shop#1"] : ["example/docs#5", "example/shop#1"],
        );
      },
    );
  }

  test("reads where a call acts: its file, its folder, where its command goes", () => {
    const cwd = path.resolve("/w");
    assert.equal(placeOf("Edit", { file_path: "lib/x.ts" }, cwd), path.join(cwd, "lib", "x.ts"));
    assert.equal(placeOf("Grep", { pattern: "x", path: "/r/src" }, cwd), path.resolve("/r/src"));
    assert.equal(placeOf("Bash", { command: "cd sources/a && npm test" }, cwd), path.join(cwd, "sources", "a"));
    assert.equal(placeOf("Bash", { command: "git -C ../b status" }, cwd), path.resolve(cwd, "../b"));
    assert.equal(placeOf("Bash", { command: "npm test; cd elsewhere" }, cwd), cwd);
    // However it spells cd, pushd or -C, quoted in parts or escaped.
    for (const command of [`c""d /x && ls`, `pu'sh'd /x; ls`, `git -""C /x status`, String.raw`c\d /x && ls`])
      assert.equal(placeOf("Bash", { command }, cwd), path.resolve("/x"), command);
    assert.equal(placeOf("mcp__pharo__evaluate", { code: "1" }, cwd), cwd);
    assert.equal(placeOf("LSP", { operation: "hover", filePath: "lib/y.ts" }, cwd), path.join(cwd, "lib", "y.ts"));
    assert.equal(placeOf("Bash", { command: "pushd sources/b && make" }, cwd), path.join(cwd, "sources", "b"));
    assert.equal(placeOf("Bash", { command: "FORCE=1 git -c core.pager=cat -C c log" }, cwd), path.join(cwd, "c"));
    // git log's own -C, after its verb, finds copies: it goes nowhere.
    assert.equal(placeOf("Bash", { command: "git log -C src" }, cwd), cwd);
  });

  test("finds where the command that opens a pull request runs", () => {
    const cwd = path.resolve("/w");
    assert.deepEqual(opener("cat > /tmp/b.md <<'EOF'\nbody\nEOF\ncd repo && gh pr create -F /tmp/b.md", cwd), {
      words: ["gh", "pr", "create", "-F", "/tmp/b.md"],
      at: path.join(cwd, "repo"),
      moved: false,
    });
    assert.deepEqual(opener("git -C /other push && gh pr create --fill", cwd)?.at, cwd);
    assert.equal(opener("grep 'gh pr create' notes.md", cwd), null);
    // Set up by a variable's command, through a wrapper, in a function's
    // body or a script bash -c is given, it runs.
    const head = (c: string) => opener(c, cwd)?.words.slice(0, 4);
    assert.deepEqual(head("GH_TOKEN=$(gh auth token --user me) gh pr create --fill"), ["gh", "pr", "create", "--fill"]);
    assert.deepEqual(head("rtk gh pr create --fill"), ["gh", "pr", "create", "--fill"]);
    assert.deepEqual(head("env -u X timeout 30s gh pr create --fill"), ["gh", "pr", "create", "--fill"]);
    assert.deepEqual(head('pr() { gh pr create --repo "o/$1" --fill; }\npr big'), ["gh", "pr", "create", "--repo"]);
    assert.deepEqual(head("if gh pr create --fill; then echo ok; fi"), ["gh", "pr", "create", "--fill"]);
    assert.deepEqual(head("bash -lc 'cd sub && gh pr create --fill'"), ["gh", "pr", "create", "--fill"]);
    assert.equal(opener("bash -lc 'cd sub && gh pr create --fill'", cwd)?.at, path.join(cwd, "sub"));
    assert.equal(opener("echo gh pr create", cwd), null);
    // A body in a here-document, in a $(…) in quotes, is no command, however
    // many quotes it holds.
    const body =
      'gh pr create --title "T" --body "$(cat <<\'EOF\'\nIt\'s "done": `gh pr create` ran.\nEOF\n)" --head x';
    assert.deepEqual(opener(body, cwd)?.words.slice(-2), ["--head", "x"]);
    // A script the command writes, then runs, runs it too.
    const script = "cat > /tmp/open.sh <<'EOF'\ncd \"$1\" && gh pr create --fill\nEOF\nbash /tmp/open.sh big";
    assert.deepEqual(head(script), ["gh", "pr", "create", "--fill"]);
    assert.equal(opener("cat > /tmp/open.sh <<'EOF'\ngh pr create --fill\nEOF", cwd), null);
    // The text a shell reads is read as code: its comments left out, its
    // own here-documents input.
    const fed = opener("bash <<'EOF'\ncd sub # don't run twice\ngh pr create --fill\nEOF", cwd);
    assert.deepEqual([fed?.words.slice(0, 3), fed?.at], [["gh", "pr", "create"], path.join(cwd, "sub")]);
    assert.equal(opener("bash <<'O'\ncat > /tmp/l.sh <<'E'\ngh pr create\nE\nO", cwd), null);
    assert.deepEqual(
      branchMoves("bash <<'EOF'\n# don't touch main\ngit checkout -b feat\nEOF", cwd).map((m) => m.branch),
      ["feat"],
    );
    // A here-document ends at its word alone on a line; an escaped
    // backslash continues no line.
    assert.equal(opener("cat <<EOF\n  EOF\ngh pr create\nEOF", cwd), null);
    assert.deepEqual(head("echo a\\\\\ngh pr create --fill"), ["gh", "pr", "create", "--fill"]);
    // A subshell's cd is its own; a wrapped git checkout moves the branch,
    // a checkout of files does not.
    assert.equal(opener("(cd /elsewhere && make) && gh pr create --fill", cwd)?.at, cwd);
    assert.equal(opener("rtk git checkout -b feat && gh pr create --fill", cwd)?.moved, true);
    assert.equal(opener("git checkout -- a.ts && gh pr create --fill", cwd)?.moved, false);
    assert.deepEqual(head("bash -c -- 'gh pr create --fill'"), ["gh", "pr", "create", "--fill"]);
    assert.deepEqual(head("function f { gh pr create --fill; }; f"), ["gh", "pr", "create", "--fill"]);
  });

  test("takes a pull request as opened while a call ran, a clock hours off or not", () => {
    assert.ok(openedWhileRan(100, 99, 99));
    assert.ok(openedWhileRan(102, 90, 100));
    assert.ok(!openedWhileRan(103, 90, 100));
    // A machine whose clock was an hour behind the forge's, asked for.
    assert.ok(!openedWhileRan(3600 + 95, 90, 100));
    assert.ok(openedWhileRan(3600 + 95, 90, 100, true));
    assert.ok(!openedWhileRan(95, 90, 100, true));
    assert.ok(!openedWhileRan(1800 + 95, 90, 100, true));
    assert.ok(!openedWhileRan(15 * 3600 + 95, 90, 100, true));
    // A call of an hour spans every hour: none is told apart.
    assert.ok(!openedWhileRan(3 * 3600, 90, 3600, true));
  });

  test("reads which pull request a command could have opened", () => {
    assert.ok(couldOpen("gh pr create --fill", "example/big", "x"));
    assert.ok(couldOpen("gh pr create --repo Example/Big --head x", "example/big", "x"));
    assert.ok(couldOpen("gh pr create -R https://github.com/example/big -H x", "example/big", "x"));
    assert.ok(!couldOpen("gh pr create --repo example/other --fill", "example/big", "x"));
    assert.ok(!couldOpen("gh pr create --head=y --fill", "example/big", "x"));
    assert.ok(!couldOpen("glab mr create --source-branch y", "group/big", "x"));
    // A value can follow a short flag in its word; a dry run opens nothing.
    assert.ok(!couldOpen("gh pr create -Rexample/other --fill", "example/big", "x"));
    assert.ok(!couldOpen("gh pr create -Hy --fill", "example/big", "x"));
    assert.ok(!couldOpen("gh pr create --dry-run --head x", "example/big", "x"));
    // gh's and glab's own answers say a pull request is open already;
    // another tool's "already exists" does not.
    assert.ok(ALREADY_OPEN.test('a pull request for branch "x" into branch "main" already exists:'));
    assert.ok(ALREADY_OPEN.test("Another open merge request already exists for this source branch: !4"));
    assert.ok(!ALREADY_OPEN.test('label with name "ready" already exists; use `--force` to update it'));
    // Only the opening command's own flags count.
    assert.ok(couldOpen("cp -R tpl out && curl -H a: x && gh pr create --fill", "example/big", "x"));
    assert.ok(couldOpen("gh pr create --fill && gh pr view -R example/other", "example/big", "x"));
    assert.ok(couldOpen("gh pr create --head me:x --repo https://github.com/example/big.git/", "example/big", "x"));
    assert.ok(couldOpen("gh pr create -R github.com/example/big --fill", "example/big", "x"));
    assert.ok(couldOpen('GH_TOKEN="$(gh auth token)" gh pr create \\\n  --head x', "example/big", "x"));
    // glab's -H names a repository, -s the branch.
    assert.ok(couldOpen("glab mr create -H fork/big -s x", "group/big", "x"));
    assert.ok(couldOpen("glab mr create --fill", "group/big", null));
    // Naming no branch, it opens the one it is on, unless it goes to another first.
    assert.ok(couldOpen("gh pr create --fill", "example/big", "x", "x"));
    assert.ok(!couldOpen("gh pr create --fill", "example/big", "x", "main"));
    assert.ok(couldOpen("gh pr create --fill", "example/big", "x", "HEAD"));
    assert.ok(couldOpen("git switch -c x && git push -u origin x && gh pr create --fill", "example/big", "x", "main"));
    assert.ok(couldOpen("gh pr create --head x", "example/big", "x", "main"));
    assert.ok(!couldOpen("echo gh pr list", "example/big", "x"));
    // A variable's or a command's value names no repository or branch.
    assert.ok(couldOpen('gh pr create --head "$(git branch --show-current)" --fill', "example/big", "x", "main"));
    assert.ok(couldOpen('gh pr create -R "$REPO" --head $B', "example/big", "x", "main"));
    assert.ok(!couldOpen("gh pr create --head 'not$x'", "example/big", "x", "main"));
    // In quotes or a comment, it opens nothing; in a subshell, it does.
    assert.ok(!couldOpen('echo "gh pr create --fill"', "example/big", "x"));
    assert.ok(!couldOpen("# gh pr create --fill\nls", "example/big", "x"));
    assert.ok(couldOpen('URL="$(gh pr create --head x)"', "example/big", "x", "main"));
    assert.ok(couldOpen("(cd sub && gh pr create --head x)", "example/big", "x", "main"));
    assert.ok(couldOpen("# Open it, it's ready\ngh pr create --title 'Fix' --head x", "example/big", "x", "main"));
    // In a command substitution, its words are read all the same.
    assert.ok(couldOpen("url=$(gh pr create --repo example/big --head x 2>&1 | tail -1)", "example/big", "x", "main"));
    assert.ok(couldOpen("n=`gh pr create --head x`", "example/big", "x", "main"));
    assert.ok(!couldOpen("url=$(gh pr create --head y)", "example/big", "x", "main"));
    // A here-document's text is input: its quotes and words are none of the
    // command's.
    const heredoc = (text: string, open: string) => `git commit -F - <<'EOF'\n${text}\nEOF\n${open}`;
    assert.ok(couldOpen(heredoc("A session's report", "gh pr create --fill 2>&1 | tail -1"), "example/big", "x"));
    assert.ok(!couldOpen(heredoc("gh pr create --head y", "echo done"), "example/big", "x"));
    assert.ok(couldOpen("cat > b.md <<EOF\nit's done\nEOF\ngh pr create -F b.md --head x", "example/big", "x"));
  });

  test("reads the branches a command puts folders on", () => {
    const cwd = path.resolve("/w");
    const moves = (c: string) =>
      branchMoves(c, cwd).map((m) => [
        path.relative(cwd, m.dir),
        m.branch,
        ...(m.from === undefined ? [] : [path.relative(cwd, m.from)]),
      ]);
    // A worktree, from the checkout it is added from.
    assert.deepEqual(moves("git -C sources/a worktree add -b fix-x ../../wt/x origin/main"), [
      [path.join("wt", "x"), "fix-x", path.join("sources", "a")],
    ]);
    assert.deepEqual(moves("git worktree add wt/y existing-branch"), [[path.join("wt", "y"), "existing-branch", ""]]);
    assert.deepEqual(moves("git worktree add --detach wt/z origin/main"), [[path.join("wt", "z"), null, ""]]);
    // A review at a branch's tip is on its branch.
    assert.deepEqual(moves("git worktree add --detach wt/r topic"), [[path.join("wt", "r"), "topic", ""]]);
    assert.deepEqual(moves("git worktree add -d wt/v"), [[path.join("wt", "v"), null, ""]]);
    // git's own default: the branch named as the folder.
    assert.deepEqual(moves("git worktree add ../hotfix"), [[path.join("..", "hotfix"), "hotfix", ""]]);
    // worktree add's --orphan is a flag; checkout's names the new branch.
    assert.deepEqual(moves("git worktree add --orphan -b feat ../feat"), [[path.join("..", "feat"), "feat", ""]]);
    assert.deepEqual(moves("git checkout --orphan gh-pages"), [["", "gh-pages"]]);
    // ~ is the home folder, in -C as in the folder added.
    assert.deepEqual(branchMoves("git -C ~/big worktree add -b x ~/wt", cwd), [
      { dir: path.join(os.homedir(), "wt"), branch: "x", from: path.join(os.homedir(), "big") },
    ]);
    // $PWD and $(pwd) are the shell's folder, cd followed, not git's -C.
    assert.deepEqual(moves("cd sources && git -C a worktree add -b fix-p $PWD/wt/p origin/main"), [
      [path.join("sources", "wt", "p"), "fix-p", path.join("sources", "a")],
    ]);
    assert.deepEqual(moves('git worktree add -b fix-q "$(pwd)/wt/q" && git -C ${PWD}/wt/q switch -c fix-r'), [
      [path.join("wt", "q"), "fix-q", ""],
      [path.join("wt", "q"), "fix-r"],
    ]);
    assert.deepEqual(branchMoves("git -C $HOME/big worktree add -b y ${HOME}/wt", cwd), [
      { dir: path.join(os.homedir(), "wt"), branch: "y", from: path.join(os.homedir(), "big") },
    ]);
    // A word runs on across its quotes; in single quotes, $PWD is as written.
    assert.deepEqual(moves('git worktree add -b fix-s "$PWD"/../wt-s 2>&1 | tail -1'), [
      [path.join("..", "wt-s"), "fix-s", ""],
    ]);
    assert.deepEqual(branchMoves("git worktree add -b fix-t '$PWD/wt-t'", cwd), [
      { dir: path.resolve(cwd, "\\$PWD", "wt-t"), branch: "fix-t", from: cwd },
    ]);
    // A here-document's lines are text, not commands that move a folder,
    // unless a shell reads them, or the command writes and then runs them.
    assert.deepEqual(moves("git commit -F - <<'EOF'\nWhy git checkout main failed\nEOF\ngit checkout fix-u"), [
      ["", "fix-u"],
    ]);
    assert.deepEqual(moves("cat > s.sh <<'X'\ngit checkout fix-v\nX"), []);
    // A script it writes and runs is read where it runs (scriptEvents).
    assert.deepEqual(moves('cat > "$S/s.sh" <<\'X\'\ngit checkout fix-v\nX\nchmod +x "$S/s.sh" && "$S/s.sh" 2>&1'), []);
    assert.deepEqual(moves("bash -s <<'X'\ngit checkout fix-w\nX"), [["", "fix-w"]]);
    // The scripts a command writes and runs, in order, from the folder each
    // runs in, with the variables it set.
    const home = os.homedir();
    assert.deepEqual(scriptEvents("cat > ~/s.sh <<'X'\ngit checkout fix-x\nX\nchmod +x ~/s.sh && echo written", cwd), [
      { write: path.join(home, "s.sh"), text: "git checkout fix-x" },
    ]);
    assert.deepEqual(scriptEvents('cat > "$T/s.sh" <<X\nls\nX', cwd), []);
    assert.deepEqual(
      scriptEvents(
        'S=/tmp/x && cd t && cat <<\'X\' > s.sh\nls\nX\ntee -a "$S/u.sh" >/dev/null <<X\nls\nX\nbash -e s.sh; "$S"/u.sh 2>&1 | tail; source ~/v.sh; make',
        cwd,
      ),
      [
        { write: path.join(cwd, "t", "s.sh"), text: "ls" },
        { write: path.resolve("/tmp/x/u.sh"), text: "ls" },
        { run: path.join(cwd, "t", "s.sh"), at: path.join(cwd, "t") },
        { run: path.resolve("/tmp/x/u.sh"), at: path.join(cwd, "t") },
        { run: path.join(home, "v.sh"), at: path.join(cwd, "t") },
      ],
    );
    // A comment, and a << in quotes or arithmetic, are no command and no
    // here-document; a here-string is none either.
    assert.deepEqual(moves("# Don't push yet\ngit checkout -b fix-y && echo 'ok'"), [["", "fix-y"]]);
    assert.deepEqual(moves('git commit -m "Fix cout << endl"\ngit checkout -b fix-z'), [["", "fix-z"]]);
    assert.deepEqual(moves("echo $((1<<n)) && python3 -c 'print(1<<n)'\ngit checkout -b fix-a"), [["", "fix-a"]]);
    assert.deepEqual(moves('grep x <<< "$s"\ngit checkout -b fix-b'), [["", "fix-b"]]);
    // Redirections and pipes end no folder and name no branch.
    assert.deepEqual(moves("git checkout fix-c 2>&1 | tail -1"), [["", "fix-c"]]);
    assert.deepEqual(moves("git switch fix-d >/dev/null 2>&1"), [["", "fix-d"]]);
    assert.deepEqual(moves("git worktree add ../wt-e 2>&1 | tail -1"), [[path.join("..", "wt-e"), "wt-e", ""]]);
    assert.equal(placeOf("Bash", { command: "pushd /x >/dev/null && git status" }, cwd), path.resolve("/x"));
    // Another variable is a folder nobody knows: no checkout it came from.
    assert.deepEqual(branchMoves("git -C $SRC worktree add -b z wt", cwd), [
      { dir: path.resolve(cwd, "$SRC", "wt"), branch: "z" },
    ]);
    // Staging files moves nothing.
    assert.deepEqual(moves("git add lib/x.ts lib/y.ts lib/z"), []);
    assert.deepEqual(moves("git worktree list"), []);
    assert.deepEqual(moves("cd wt/z && git checkout -b fix-z"), [[path.join("wt", "z"), "fix-z"]]);
    assert.deepEqual(moves("git switch -c fix-w && git push"), [["", "fix-w"]]);
    assert.deepEqual(moves("git switch topic"), [["", "topic"]]);
    assert.deepEqual(moves("git checkout -- lib/x.ts"), []);
    assert.deepEqual(moves("git checkout origin/main"), []);
    assert.deepEqual(moves("git checkout README.md"), []);
    assert.deepEqual(moves("git -c core.hooksPath=/dev/null checkout -b q"), [["", "q"]]);
    assert.deepEqual(moves("GIT_TRACE=1 git switch -c r"), [["", "r"]]);
    assert.deepEqual(moves("pushd wt/p && git checkout -b p"), [[path.join("wt", "p"), "p"]]);
    // A file of the folder is no branch, whatever its name.
    const here = fs.mkdtempSync(path.join(tmp, "moves-"));
    fs.writeFileSync(path.join(here, "Makefile"), "");
    assert.deepEqual(branchMoves("git checkout Makefile", here), []);
    assert.deepEqual(branchMoves("git checkout topic", here), [{ dir: here, branch: "topic" }]);
  });
});

describe("prs, what each pull request took and whether it lasted", { skip: scripts }, () => {
  // Two weeks and more before any run of the tests: every merge has had
  // its time to be followed up.
  const N = (h: number, m = 0, s = 0) =>
    `2026-11-10T${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}.000Z`;
  const E = "eeee0001-0000-4000-8000-000000000001";
  let root: string, mill: string;
  const opus = (input: number, output: number) => ({ usage: { input_tokens: input, output_tokens: output } });

  before(() => {
    root = path.join(tmp, "prs-effort");
    mill = path.join(root, "mill");
    checkout(mill, "mill");
    // On fix-b from 9:00, fix-a from 10:00, main from 11:00.
    reflog(mill, [N(9), "main", "fix-b"], [N(10), "fix-b", "fix-a"], [N(11), "fix-a", "main"]);
    // The session works from the folder above the checkout, which is none.
    const s = session(E, root)
      .prompt(N(9, 30), "Make B")
      .ran(N(9, 31), "toolu_e1", "Edit", edit(path.join(mill, "b.ts")), "ok", opus(900_000, 10_000))
      .prompt(N(10, 10), "Fix A")
      .ran(N(10, 11), "toolu_e2", "Edit", edit(path.join(mill, "a.ts")), "ok", { ...opus(1000, 100), secs: 10 })
      .ran(N(10, 12), "toolu_e3", "Bash", { command: `cd ${mill} && npm test` }, "ok", { ...opus(2000, 100), secs: 30 })
      // A request that makes no call goes with the call whose result it read.
      .say(N(10, 13), [text("Tests pass.")], opus(3000, 50))
      // A question asked from no checkout: its request goes with no pull
      // request, its wait with the one the turn was on.
      .call(N(10, 14), "toolu_e4", "AskUserQuestion", { questions: [{ question: "Open it?" }] }, opus(500, 20))
      .result(N(10, 16), "toolu_e4", "Yes")
      // The person came back to it after four minutes.
      .prompt(N(10, 20), "Open it")
      .call(N(10, 20, 30), "toolu_e5", "Bash", { command: `cd ${mill} && gh pr create --fill` }, opus(400, 30))
      .result(N(10, 20, 40), "toolu_e5", "https://github.com/example/mill/pull/1")
      // An answer to a prompt reads no call's result: on none.
      .prompt(N(10, 30), "Thanks")
      .say(N(10, 30, 10), [text("You're welcome.")], opus(100, 10))
      // A compaction, whose request its transcript does not count: on none.
      .raw({
        type: "system",
        subtype: "compact_boundary",
        uuid: "eeee5555-c1",
        sessionId: E,
        timestamp: N(10, 40),
        compactMetadata: { trigger: "manual", preTokens: 3000, durationMs: 5000 },
      })
      .prompt(N(10, 40), "This session is being continued from a previous conversation.", { isCompactSummary: true });
    put(path.join(root, ".claude", "projects", folderOf(root), `${E}.jsonl`), s.lines);
    const forge = path.join(root, "forge.json");
    const pr = (number: number, title: string, branch: string, created: string, merged: string | null, extra = {}) => ({
      number,
      title,
      url: `https://github.com/example/mill/pull/${number}`,
      state: merged ? "MERGED" : "OPEN",
      createdAt: created,
      mergedAt: merged,
      closedAt: merged,
      headRefName: branch,
      ...extra,
    });
    fs.writeFileSync(
      forge,
      JSON.stringify({
        "example/mill": [
          pr(5, "Make B", "fix-b", N(9, 40), N(9, 50), { additions: 3, deletions: 1, files: ["b.ts"] }),
          pr(1, "Fix A", "fix-a", N(10, 20, 35), N(10, 50), {
            additions: 10,
            deletions: 2,
            files: ["a.ts", "README.md"],
            refs: ["example/mill#2", "example/mill#3", "example/mill#4", "example/mill#6"],
          }),
          // Refers to #1 and changes a file of it: a follow-up.
          pr(2, "Fix the fix", "fix-a2", N(11, 30), N(12), { files: ["a.ts"] }),
          // Reverts #1, as git titles a squashed one.
          pr(3, 'Revert "Fix A (#1)"', "revert-1", N(12, 30), N(13), { files: ["a.ts", "README.md"] }),
          // Refers to #1, changes none of its files.
          pr(4, "Docs", "docs", N(11, 40), N(12, 10), { files: ["docs.md"] }),
          // Changes a file of #1, but opened before it merged.
          pr(6, "Parallel", "par", N(10, 30), N(11, 45), { files: ["a.ts"] }),
          // Reverts #5 a month after its merge: #5 had lasted.
          pr(7, 'Revert "Make B"', "revert-b", "2026-12-10T09:00:00.000Z", "2026-12-10T10:00:00.000Z", {
            files: ["b.ts"],
          }),
        ],
      }),
    );
    fakeGh(root);
  });
  useEnv(() => machine(root));

  test("places each request, and splits the turns' time among the pull requests", () => {
    const a = prs({ all: true }) as PrsAnswer;
    assert.ok(!isMissing(a), JSON.stringify(a));
    const one = a.prs.find((p) => p.pr === "example/mill#1")!,
      five = a.prs.find((p) => p.pr === "example/mill#5")!;
    // The edit's, the tests', the answer after them and gh pr create's.
    assert.deepEqual(
      [one.requests, one.worktime, one.person, five.requests, five.worktime, five.person],
      [
        4,
        // 60 s to the edit, 10 in it, 50 to the tests, 30 in them, 30 to
        // the answer; then 30 s to gh pr create, 10 in it.
        220,
        // The question waited 2 min; the person came back after 4.
        { waits: 120, replies: 240 },
        1,
        61,
        { waits: 0, replies: 0 },
      ],
    );
    // Placed and unplaced add up to what cost answers, the compaction's
    // request too, estimated, on none.
    const c = cost({ all: true }) as CostAnswer;
    assert.ok(a.spend);
    assert.deepEqual(
      [a.spend.placed.requests, a.spend.unplaced.requests, a.spend.placed.requests + a.spend.unplaced.requests],
      [5, 3, c.total!.requests],
    );
    assert.equal(c.total!.estimated?.requests, 1);
    assert.equal(Math.round((a.spend.placed.cost + a.spend.unplaced.cost) * 100), Math.round(c.total!.cost * 100));
    // Where the spend on none went: by session, the costliest first, the
    // sessions' own adding up to it.
    const where = a.spend.unplaced.sessions!;
    assert.ok(where.length > 0);
    assert.deepEqual(
      where.map((w) => w.cost),
      where.map((w) => w.cost).sort((x, y) => y - x),
    );
    assert.equal(
      where.reduce((n, w) => n + w.requests, 0),
      a.spend.unplaced.requests,
    );
    assert.ok(where.every((w) => /^(claude|codex):/.test(w.session) && "project" in w));
    assert.equal(one.cost! + five.cost!, a.spend.placed.cost);
    assert.deepEqual(Object.keys(five.costs!), ["input", "output"]);
    // The costliest first.
    assert.deepEqual(
      (prs({ all: true, order: "cost" }) as PrsAnswer).prs.map((p) => p.pr),
      ["example/mill#5", "example/mill#1"],
    );
    assert.throws(() => prs({ all: true, order: "price" }), /takes active, cost, worktime, size/);
  });

  test("reads the same from another read, as it goes, as from its own read", () => {
    const found = discoverAll();
    // All the sessions, and all but the one changed first.
    const second = found.map((s) => s.updated).sort((a, b) => a - b)[1];
    for (const o of [{ all: true }, { all: true, since: second }]) {
      const feed = prsFeed(o, found);
      const read = readAll(found, feed.onRecord);
      const own = prs(o) as PrsAnswer,
        fed = feed.figures(read.sessions);
      assert.ok(own.prs.length > 0);
      // A page shows neither the checks nor the reviews, which prs asks for.
      const linesOf = (list: PrLine[]) =>
        new Map(list.map((l) => [l.pr, { ...l, checks: undefined, reviews: undefined }]));
      assert.deepEqual(linesOf([...fed.figures.values()].map((f) => f.line)), linesOf(own.prs));
      assert.deepEqual(fed.spend, own.spend);
    }
  });

  test("says its size, and whether it was reverted or followed up", () => {
    const a = prs({ all: true }) as PrsAnswer;
    assert.deepEqual(
      a.prs.map((p) => [p.pr, p.additions, p.deletions, p.files, p.reverted ?? null, p.followedUp ?? null, p.lasted]),
      [
        ["example/mill#1", 10, 2, 2, "example/mill#3", ["example/mill#2"], false],
        ["example/mill#5", 3, 1, 1, null, null, true],
      ],
    );
    assert.deepEqual(a.summary?.outcome, { n: 2, lasted: 1, reverted: 1, followedUp: 0, waiting: 0, unknown: 0 });
    assert.equal(a.summary?.effort?.n, 2);
  });
});

describe("prs, the model's time before a call, and a window's edge", { skip: scripts }, () => {
  const N = (m: number, sec = 0) => `2026-11-10T10:${String(m).padStart(2, "0")}:${String(sec).padStart(2, "0")}.000Z`;
  const C = "eeee0002-0000-4000-8000-000000000002",
    X = "019a0000-0000-7000-8000-0000000000aa";
  let root: string;

  before(async () => {
    root = path.join(tmp, "prs-before-a-call");
    const mill = path.join(root, "mill");
    checkout(mill, "mill");
    // On fix-a from 9:00, fix-c from 10:03.
    reflog(mill, ["2026-11-10T09:00:00Z", "main", "fix-a"], [N(3), "fix-a", "fix-c"]);
    // Claude Code writes one response a line per block: it thinks for 5 s,
    // writes a file for 55 s, then answers.
    const usage = (input: number, output: number, id: string) => ({
      id,
      usage: { input_tokens: input, output_tokens: output },
    });
    const c = session(C, mill)
      .prompt(N(0), "Write A")
      .say(N(0, 5), [{ type: "thinking", thinking: "plan", signature: "x" }], usage(1000, 800, "R1"))
      .say(
        N(1),
        [
          {
            type: "tool_use",
            id: "toolu_w",
            name: "Write",
            input: { file_path: path.join(mill, "a.ts"), content: "x" },
          },
        ],
        usage(1000, 800, "R1"),
      )
      .result(N(1, 0).replace(".000Z", ".500Z"), "toolu_w", "File created")
      .say(N(1, 10), [text("Written.")], usage(1200, 20, "R2"));
    put(path.join(root, ".claude", "projects", folderOf(mill), `${C}.jsonl`), c.lines);
    // Codex writes a request's usage after its call: 20 s to the call, 5 s
    // in it, 15 s to the answer.
    const r = new Rollout(X).add(N(5), "session_meta", meta(X, N(5), mill));
    const used = (t: string, id: string) =>
      r.add(t, "token_usage_record", {
        response_id: id,
        turn_id: "turn-1",
        model: "gpt-5.5",
        usage: { input_tokens: 1000, cached_input_tokens: 0, output_tokens: 100, reasoning_output_tokens: 0 },
      });
    r.add(N(5), "turn_context", { turn_id: "turn-1", cwd: mill, model: "gpt-5.5" })
      .event(N(5), { type: "task_started", turn_id: "turn-1" })
      .user(N(5, 1), "Fix C")
      .call(N(5, 20), "call_1", "exec_command", { cmd: "npm test", workdir: mill });
    used(N(5, 20).replace(".000Z", ".100Z"), "resp_1");
    r.output(N(5, 25), "call_1", "ok").agent(N(5, 40), "Done.");
    used(N(5, 40).replace(".000Z", ".100Z"), "resp_2");
    r.event(N(5, 41), { type: "task_complete", turn_id: "turn-1" });
    write(path.join(root, ".codex"), X, N(5), r.lines, false);
    const forge = path.join(root, "forge.json");
    const pr = (number: number, branch: string) => ({
      number,
      title: `Fix ${number}`,
      url: `https://github.com/example/mill/pull/${number}`,
      state: "OPEN",
      createdAt: N(10),
      mergedAt: null,
      closedAt: null,
      headRefName: branch,
    });
    fs.writeFileSync(forge, JSON.stringify({ "example/mill": [pr(1, "fix-a"), pr(2, "fix-c")] }));
    fakeGh(root);
  });
  useEnv(() => ({ ...machine(root), CODEX_HOME: path.join(root, ".codex") }));

  test("the time the model takes to write a call is the call's pull request's, in either host", () => {
    const a = prs({ all: true }) as PrsAnswer;
    assert.ok(!isMissing(a), JSON.stringify(a));
    assert.deepEqual(
      ["example/mill#1", "example/mill#2"].map((k) => a.prs.find((p) => p.pr === k)?.worktime),
      [70, 40.1],
    );
  });

  test("a response cut by the window's start counts as cost counts it", () => {
    // Between the response's thinking and its call.
    const since = Date.parse(N(0, 30)) / 1000;
    const a = prs({ all: true, since }) as PrsAnswer,
      c = cost({ all: true, since }) as CostAnswer;
    assert.ok(a.spend);
    assert.deepEqual(
      [a.spend.placed.requests + a.spend.unplaced.requests, a.spend.placed.cost + a.spend.unplaced.cost],
      [c.total!.requests, c.total!.cost],
    );
  });

  test("the build's read gives prs a Codex thread's later rollouts too", () => {
    // A thread in two rollouts, a request in each.
    const Y = "019a0000-0000-7000-8000-0000000000bb",
      mill = path.join(tmp, "prs-before-a-call", "mill");
    const P = (m: number, sec = 0) =>
      `2026-11-10T11:${String(m).padStart(2, "0")}:${String(sec).padStart(2, "0")}.000Z`;
    const used = (r: Rollout, at: string, id: string, turn: string) =>
      r.add(at, "token_usage_record", {
        response_id: id,
        turn_id: turn,
        model: "gpt-5.5",
        usage: { input_tokens: 1000, cached_input_tokens: 0, output_tokens: 100, reasoning_output_tokens: 0 },
      });
    const a = new Rollout(Y).add(P(0), "session_meta", meta(Y, P(0), mill));
    a.add(P(0), "turn_context", { turn_id: "turn-1", cwd: mill, model: "gpt-5.5" })
      .event(P(0), { type: "task_started", turn_id: "turn-1" })
      .user(P(0, 1), "One");
    used(a, P(0, 5), "resp_y1", "turn-1");
    a.agent(P(0, 6), "One done.").event(P(0, 7), { type: "task_complete", turn_id: "turn-1" });
    write(process.env.CODEX_HOME!, Y, P(0), a.lines, false);
    const last = a.lines.at(-1)!;
    const b = new Rollout(Y, (last.ordinal as number) + 2);
    b.add(P(5), "turn_context", { turn_id: "turn-2", cwd: mill, model: "gpt-5.5" })
      .event(P(5), { type: "task_started", turn_id: "turn-2" })
      .user(P(5, 1), "Two");
    used(b, P(5, 5), "resp_y2", "turn-2");
    b.agent(P(5, 6), "Two done.").event(P(5, 7), { type: "task_complete", turn_id: "turn-2" });
    const first = {
      timestamp: P(5),
      ordinal: (last.ordinal as number) - 1,
      type: "session_meta",
      payload: meta(Y, P(0), mill),
    };
    write(process.env.CODEX_HOME!, Y, P(5), [first, last, ...b.lines], false);
    const found = discoverAll();
    const feed = prsFeed({ all: true }, found);
    const read = readTranscripts(found, callReader([]), { also: feed.onRecord });
    assert.deepEqual(feed.figures(read.sessions).spend, (prs({ all: true }) as PrsAnswer).spend);
  });
});

describe("prs, by what places each call", { skip: scripts }, () => {
  const A = "dddd0001-0000-4000-8000-000000000001",
    B = "dddd0002-0000-4000-8000-000000000002",
    C = "dddd0003-0000-4000-8000-000000000003",
    D = "dddd0004-0000-4000-8000-000000000004",
    E = "dddd0005-0000-4000-8000-000000000005",
    G = "dddd0006-0000-4000-8000-000000000006",
    H = "dddd0007-0000-4000-8000-000000000007",
    K = "dddd0008-0000-4000-8000-000000000008",
    U = "dddd0009-0000-4000-8000-000000000009";
  let root: string;
  const pr = (repo: string, number: number, headRefName: string, head: string | null = repo) => ({
    number,
    title: `PR ${number}`,
    url: `https://github.com/${repo}/pull/${number}`,
    state: "MERGED",
    createdAt: T(9, 50),
    mergedAt: T(13),
    closedAt: T(13),
    headRefName,
    headRepository: head === null ? null : { nameWithOwner: head },
  });

  before(() => {
    root = path.join(tmp, "prs3");
    const projects = path.join(root, ".claude", "projects");
    const repo = (name: string, branch: string, origin: string) => {
      const dir = path.join(root, name);
      fs.mkdirSync(dir, { recursive: true });
      execFileSync("git", ["init", "-q", "-b", branch], { cwd: dir });
      execFileSync("git", ["remote", "add", "origin", `https://github.com/${origin}.git`], { cwd: dir });
      return dir;
    };
    // big, on main; nolog, on headless with no reflog; fork, a fork's
    // checkout, on forked from 9:00, on elsewhere from 12:30.
    const big = repo("big", "main", "example/big");
    const nolog = repo("nolog", "headless", "example/big");
    const fork = repo("fork", "main", "example/fork");
    // late, whose reflog starts at 9:00, leaving early; fork2, another fork,
    // on unknown from 9:00.
    const late = repo("late", "main", "example/big");
    const fork2 = repo("fork2", "main", "example/fork2");
    reflog(late, [at(9), "early", "main"], [at(9, 30), "main", "early"], [at(10), "early", "main"]);
    reflog(fork2, [at(9), "main", "unknown"]);
    fs.writeFileSync(path.join(fork2, ".git", "HEAD"), "ref: refs/heads/unknown\n");
    reflog(fork, [at(9), "main", "forked"], [at(12, 30), "forked", "elsewhere"]);
    fs.writeFileSync(path.join(fork, ".git", "HEAD"), "ref: refs/heads/elsewhere\n");
    const gone = path.join(root, "gone-shared");

    // A: a worktree added from big on a branch two repositories have, since
    // removed.
    const a = session(A, big)
      .prompt(T(10), "Shared")
      .ran(T(10, 1), "toolu_a1", "Bash", { command: `git worktree add -b shared ${gone}` }, "")
      .ran(T(10, 5), "toolu_a2", "Write", { file_path: path.join(gone, "s.ts"), content: "s" }, "ok");
    put(path.join(projects, folderOf(big), `${A}.jsonl`), a.lines);
    // B and C: in the checkout with no reflog; C names the pull request.
    const b = session(B, nolog)
      .prompt(T(11), "Headless")
      .ran(T(11, 1), "toolu_b1", "Edit", edit(path.join(nolog, "a.ts")), "ok")
      // A list names none of its pull requests in particular.
      .call(T(11, 2), "toolu_b2", "Bash", { command: "gh pr list --json url" })
      .result(
        T(11, 2, 1),
        "toolu_b2",
        '[{"url":"https://github.com/example/big/pull/21"},{"url":"https://github.com/example/big/pull/22"}]',
      );
    put(path.join(projects, folderOf(nolog), `${B}.jsonl`), b.lines);
    const c = session(C, nolog)
      .prompt(T(11, 10), "Headless again")
      .ran(T(11, 11), "toolu_c1", "Edit", edit(path.join(nolog, "b.ts")), "ok")
      .call(T(11, 20), "toolu_c2", "Bash", { command: "gh pr view 21 --json url" })
      .result(T(11, 20, 1), "toolu_c2", '{"url":"https://github.com/Example/Big/pull/21"}');
    put(path.join(projects, folderOf(nolog), `${C}.jsonl`), c.lines);
    // D: in the fork's checkout, whose pull request is upstream; then on a
    // branch another fork's pull request has too.
    const d = session(D, fork)
      .prompt(T(12), "Forked")
      .ran(T(12, 1), "toolu_d1", "Edit", edit(path.join(fork, "f.ts")), "ok")
      .ran(T(12, 35), "toolu_d2", "Edit", edit(path.join(fork, "g.ts")), "ok");
    put(path.join(projects, folderOf(fork), `${D}.jsonl`), d.lines);
    // G: in late before its reflog, on the branch its first move left, and
    // on it again after; H: only before.
    const g = session(G, late)
      .prompt(T(8, 20), "Early")
      .ran(T(8, 30), "toolu_g1", "Edit", edit(path.join(late, "e.ts")), "ok")
      .ran(T(9, 40), "toolu_g2", "Edit", edit(path.join(late, "e.ts"), "b", "c"), "ok");
    put(path.join(projects, folderOf(late), `${G}.jsonl`), g.lines);
    const h = session(H, late)
      .prompt(T(8, 35), "Early too")
      .ran(T(8, 40), "toolu_h1", "Edit", edit(path.join(late, "f.ts")), "ok");
    put(path.join(projects, folderOf(late), `${H}.jsonl`), h.lines);
    // K: a worktree added from big with git's own branch, the folder's name,
    // then checked out on a pull request's branch, which the host records;
    // removed since.
    const review = path.join(root, "review-12");
    const k = session(K, review, { branch: "feature-12" })
      .prompt(T(12, 40), "Review")
      .ran(T(12, 41), "toolu_k1", "Bash", { command: `git -C ${big} worktree add ${review} && gh pr checkout 25` }, "")
      .ran(T(12, 45), "toolu_k2", "Edit", edit(path.join(review, "r.ts")), "ok");
    put(path.join(projects, folderOf(review), `${K}.jsonl`), k.lines);
    // U: in another fork, whose pull request's head GitHub no longer names.
    const u = session(U, fork2)
      .prompt(T(12, 50), "Unknown")
      .ran(T(12, 51), "toolu_u1", "Edit", edit(path.join(fork2, "u.ts")), "ok");
    put(path.join(projects, folderOf(fork2), `${U}.jsonl`), u.lines);
    // E: creates the other repository's pull request of the shared branch.
    const elsewhere = path.join(root, "else");
    const e = session(E, elsewhere)
      .prompt(T(9, 54), "Other")
      .call(T(9, 55), "toolu_e1", "Bash", { command: "gh pr create --repo example/other --fill" })
      .result(T(9, 55, 1), "toolu_e1", "https://github.com/example/other/pull/5\n");
    put(path.join(projects, folderOf(elsewhere), `${E}.jsonl`), e.lines);

    const forge = path.join(root, "forge.json");
    fs.writeFileSync(
      forge,
      JSON.stringify({
        "example/big": [
          pr("example/big", 20, "shared"),
          pr("example/big", 21, "headless"),
          pr("example/big", 22, "forked", "example/fork"),
          pr("example/big", 23, "elsewhere", "someone/big"),
          pr("example/big", 24, "early"),
          pr("example/big", 25, "feature-12"),
          pr("example/big", 26, "unknown", null),
          pr("example/big", 27, "review-12"),
        ],
        "example/fork2": [],
        "example/other": [{ ...pr("example/other", 5, "shared"), createdAt: T(9, 55) }],
        "example/fork": [],
      }),
    );
    fakeGh(root);
  });
  useEnv(() => machine(root));

  test("names what places the calls, and those resting on one weak clue", () => {
    const a = prs({ all: true }) as PrsAnswer;
    assert.ok(!isMissing(a), JSON.stringify(a));
    assert.deepEqual(
      a.prs
        .map((p) => [p.pr, p.calls, p.evidence ?? null, p.named ?? 0, p.weak ?? 0] as const)
        .sort((x, y) => x[0].localeCompare(y[0])),
      [
        // The worktree's, of the repository it was added from, not the
        // other's of the same branch.
        ["example/big#20", 1, { command: 1 }, 0, 0],
        // The checkout's branch now: B's calls rest on it alone; C named the
        // pull request, in another case.
        ["example/big#21", 4, { head: 4 }, 0, 2],
        // The fork's, upstream; not another fork's of the same branch.
        ["example/big#22", 1, { reflog: 1 }, 0, 0],
        // Before late's reflog: H's call rests on it alone; G's call on the
        // reflog backs G's.
        ["example/big#24", 3, { head: 2, reflog: 1 }, 0, 1],
        // The host's record of the folder, not the branch git first gave it.
        ["example/big#25", 1, { host: 1 }, 0, 0],
        // Of a fork, by the branch's name, as GitHub names no head.
        ["example/big#26", 1, { reflog: 1 }, 1, 1],
        ["example/other#5", 0, null, 0, 0],
      ],
    );
  });
});

describe("prs, in harder cases", () => {
  const P = "cccc0001-0000-4000-8000-000000000001",
    N = "cccc0002-0000-4000-8000-000000000002",
    R = "cccc0003-0000-4000-8000-000000000003",
    F = "cccc0004-0000-4000-8000-000000000004",
    D = "cccc0005-0000-4000-8000-000000000005";
  let root: string, big: string, log: string;
  const queries = () => (fs.existsSync(log) ? fs.readFileSync(log, "utf8").split("\n").filter(Boolean) : []);
  const answer = (o: Parameters<typeof prs>[0] = {}) => {
    const a = prs({ all: true, ...o });
    assert.ok(!isMissing(a), JSON.stringify(a));
    return a as PrsAnswer;
  };
  const pr = (number: number, headRefName: string, createdAt: string, end: string | null, updatedAt?: string) => ({
    number,
    title: `PR ${number}`,
    url: `https://github.com/example/big/pull/${number}`,
    state: end ? "MERGED" : "OPEN",
    createdAt,
    mergedAt: end,
    closedAt: end,
    headRefName,
    ...(updatedAt && { updatedAt }),
  });

  before(() => {
    root = path.join(tmp, "prs2");
    const projects2 = path.join(root, ".claude", "projects");
    big = path.join(root, "big");
    const wt = path.join(root, "big-wt");
    const git = checkout(big, "big");
    git("worktree", "add", "-q", "-b", "fc", wt);
    // big: on old-one from 9:00 to 9:30, on again from 10:00 to 13:00, on
    // later now.
    reflog(
      big,
      [at(9), "main", "old-one"],
      [at(9, 30), "old-one", "main"],
      [at(10), "main", "again"],
      [at(13), "again", "later"],
    );
    fs.writeFileSync(path.join(big, ".git", "HEAD"), "ref: refs/heads/later\n");
    // big-wt: made again at 14:00, on fc; a folder of that place was made
    // at 11:30 on fa, and removed.
    fs.writeFileSync(
      path.join(big, ".git", "worktrees", "big-wt", "logs", "HEAD"),
      reflogLine(at(14), "reset: moving to HEAD"),
    );
    const nested = path.join(big, ".claude", "worktrees", "wt");

    const p = session(P, big)
      .prompt(T(8, 45), "Start")
      // In big-wt's place before any folder was there: on no branch, not on
      // the branch a command put it on later.
      .ran(T(8, 46), "toolu_c00", "Write", { file_path: path.join(wt, "early.ts"), content: "e" }, "ok")
      // Before the first move: on main, not on the branch big is on now.
      .ran(T(8, 50), "toolu_c0", "Edit", edit(path.join(big, "c.ts")), "ok")
      .ran(T(9, 10), "toolu_c1", "Edit", edit(path.join(big, "a.ts")), "ok")
      .ran(T(10, 10), "toolu_c2", "Edit", edit(path.join(big, "b.ts")), "ok")
      // Within the hour after #160 merged.
      .ran(T(10, 50), "toolu_c3", "Edit", edit(path.join(big, "b.ts"), "b", "c"), "ok")
      .prompt(T(12), "Go on")
      .ran(T(12, 10), "toolu_c4", "Edit", edit(path.join(big, "b.ts"), "c", "d"), "ok")
      .ran(T(12, 20), "toolu_c5", "Read", { file_path: path.join(big, "b.ts") }, "d")
      .call(T(12, 25), "toolu_c6", "Bash", { command: "gh pr create --fill" })
      .result(
        T(12, 25, 1),
        "toolu_c6",
        'a pull request for branch "again" into branch "main" already exists:\nhttps://github.com/example/big/pull/999',
        true,
      );
    // The read written again, in a record of its own, as a host that sends
    // a message again does.
    const read = structuredClone(p.lines.find((l) => JSON.stringify(l).includes('"toolu_c5","name"'))!) as {
      uuid: string;
      message: { id: string };
    };
    read.uuid = "cccc0001-again";
    read.message.id = "msg_again";
    put(path.join(projects2, folderOf(big), `${P}.jsonl`), [...p.lines, read]);

    // N: in a worktree in big's own folder, removed since; the host records
    // the branch it made.
    const n = session(N, nested, { branch: "nested" })
      .prompt(T(11), "Nested")
      .ran(T(11, 0, 5), "toolu_n1", "Bash", { command: "git checkout -b nested" }, "")
      .ran(T(11, 5), "toolu_n2", "Write", { file_path: path.join(nested, "n.ts"), content: "n" }, "ok");
    put(path.join(projects2, folderOf(nested), `${N}.jsonl`), n.lines);

    // R: big-wt on fa, removed, then made again on fc.
    const r = session(R, big)
      .prompt(T(11, 30), "Two worktrees")
      .ran(T(11, 30, 5), "toolu_r1", "Bash", { command: `git worktree add ${wt} -b fa` }, "")
      .ran(T(11, 35), "toolu_r2", "Write", { file_path: path.join(wt, "x.ts"), content: "x" }, "ok")
      .ran(T(12, 40), "toolu_r3", "Bash", { command: `git worktree add ${wt} -b fc` }, "")
      .ran(T(14, 5), "toolu_r4", "Write", { file_path: path.join(wt, "y.ts"), content: "y" }, "ok");
    put(path.join(projects2, folderOf(big), `${R}.jsonl`), r.lines);

    // D: a worktree beside big named through $PWD, removed since, and a
    // pull request whose address the command's own pipe cut from its answer.
    const dollar = path.join(root, "dollar-wt");
    const d = session(D, big)
      .prompt(T(13), "Dollar")
      .call(T(13, 0, 1), "toolu_d1", "Bash", { command: `cd ${big} && git worktree add -b dollar $PWD/../dollar-wt` })
      .result(T(13, 0, 2), "toolu_d1", "")
      .ran(T(13, 0, 10), "toolu_d2", "Write", { file_path: path.join(dollar, "d.ts"), content: "d" }, "ok")
      .call(T(13, 0, 20), "toolu_d3", "Bash", { command: `cd ${dollar} && gh pr create --fill 2>&1 | tail -1` })
      .result(T(13, 0, 40), "toolu_d3", "  - See gh event listen --help for other event types.")
      // Its gh pr create failing behind the pipe while a bot opens another
      // branch's: on dollar, it could not have opened it.
      .call(T(13, 5), "toolu_d4", "Bash", { command: `cd ${dollar} && gh pr create --fill 2>&1 | tail -1` })
      .result(T(13, 5, 2), "toolu_d4", 'a pull request for branch "dollar" already exists')
      // Run again, it finds #166 open, and tail -1 leaves its address alone,
      // while a bot opens a pull request of the same branch: an answer that
      // names one it did not open makes it the opener of none.
      .call(T(13, 10), "toolu_d5", "Bash", { command: `cd ${dollar} && gh pr create --fill 2>&1 | tail -1` })
      .result(T(13, 10, 2), "toolu_d5", "https://github.com/example/big/pull/166\n");
    put(path.join(projects2, folderOf(big), `${D}.jsonl`), d.lines);

    // F: a failed read, then many calls; and a memory written on Windows.
    let f = session(F, path.join(root, "else"))
      .prompt(T(14, 40), "Many")
      .ran(T(14, 50), "toolu_f0", "Read", { file_path: "missing.md" }, "File does not exist", { failed: true });
    for (let i = 0; i < 30; i++) f = f.ran(T(15, i), `toolu_f${i + 1}`, "Bash", { command: `echo ${i}` }, String(i));
    f = f
      .call(T(16), "toolu_fw", "Write", {
        file_path: "C:\\Users\\x\\.claude\\projects\\-w\\memory\\fact.md",
        content: "a fact",
      })
      .result(T(16, 0, 1), "toolu_fw", "ok");
    put(path.join(projects2, folderOf(path.join(root, "else")), `${F}.jsonl`), f.lines);

    const fillers = Array.from({ length: 150 }, (_, i) =>
      pr(200 + i, `filler-${i}`, T(15), null, `2026-12-01T16:${String(i % 60).padStart(2, "0")}:00.000Z`),
    );
    // Updated between 10:20 and 11:05, after #160 and #1.
    const mids = Array.from({ length: 100 }, (_, i) =>
      pr(400 + i, `mid-${i}`, T(10), null, new Date(Date.parse(T(10, 20)) + i * 27_000).toISOString()),
    );
    const forge = path.join(root, "forge.json");
    fs.writeFileSync(
      forge,
      JSON.stringify({
        "example/big": [
          ...fillers,
          ...mids,
          pr(1, "old-one", T(8, 30), T(9, 20)),
          pr(160, "again", T(9, 50), T(10, 15)),
          pr(161, "again", T(12, 30), null, T(12, 30)),
          pr(162, "nested", T(11, 10), null, T(11, 10)),
          pr(163, "fa", T(11, 40), T(12, 50)),
          pr(164, "fc", T(14, 10), null, T(14, 10)),
          pr(165, "later", T(8), null, T(8)),
          pr(166, "dollar", T(13, 0, 30), null, T(13, 0, 30)),
          // A bot's, opened in the same seconds from another branch.
          pr(167, "bot", T(13, 0, 30), null, T(13, 0, 30)),
          pr(168, "bot-2", T(13, 5, 1), null, T(13, 5, 1)),
          pr(169, "dollar", T(13, 10, 1), null, T(13, 10, 1)),
        ],
      }),
    );
    log = path.join(root, "gh.log");
    fakeGh(root);
  });
  useEnv(() => machine(root));

  test("finds each call's pull request, however many came after it, and wherever its worktree was", (t) => {
    if (process.platform === "win32") return t.skip("the fake gh is a script");
    const a = answer({ limit: 20 });
    assert.deepEqual(
      a.prs
        .map((p) => [p.pr, p.calls, [...p.sessions].sort((x, y) => x.localeCompare(y))] as const)
        .sort((x, y) => x[0].localeCompare(y[0])),
      [
        // A page back: 150 pull requests were updated after it. The edit
        // before big's first move was on main, not on the branch big is on now.
        ["example/big#1", 1, [ref(P)]],
        // Its own, and the one in the hour after it merged.
        ["example/big#160", 2, [ref(P)]],
        // The branch's next, open after the first merged: the read written
        // twice counts once, and the failed gh pr create created nothing;
        // with R's commands, which ran in big.
        ["example/big#161", 5, [ref(P), ref(R)]],
        // The worktree in big's own folder, removed: its branch, not big's.
        ["example/big#162", 2, [ref(N)]],
        // The folder before it was made again, then after.
        ["example/big#163", 1, [ref(R)]],
        ["example/big#164", 1, [ref(R)]],
        // D's first command ran in big, on later then.
        ["example/big#165", 1, [ref(D)]],
        // In a worktree named through $PWD, since removed.
        ["example/big#166", 4, [ref(D)]],
      ].sort((x, y) => (x[0] as string).localeCompare(y[0] as string)),
    );
    // What places each: the reflog, before it a command, in a folder removed
    // the host's record. The removed worktree's repository is known by its
    // branch's name alone, and nothing else of N backs it.
    assert.deepEqual(
      a.prs.map((p) => [p.pr, p.evidence, p.named ?? 0, p.weak ?? 0] as const).sort((x, y) => x[0].localeCompare(y[0])),
      [
        ["example/big#1", { reflog: 1 }, 0, 0],
        ["example/big#160", { reflog: 2 }, 0, 0],
        ["example/big#161", { reflog: 5 }, 0, 0],
        ["example/big#162", { host: 2 }, 2, 2],
        ["example/big#163", { command: 1 }, 0, 0],
        ["example/big#164", { reflog: 1 }, 0, 0],
        ["example/big#165", { reflog: 1 }, 0, 0],
        ["example/big#166", { command: 4 }, 0, 0],
      ],
    );
    // No answer names #166: its gh pr create ran when GitHub says it opened.
    const made = a.prs.find((p) => p.pr === "example/big#166")!;
    assert.deepEqual([made.created?.endsWith("toolu_d3"), made.createdBy], [true, "time"]);
    // One call opens one: the bots' are not D's.
    assert.deepEqual(
      a.prs.filter((p) => ["example/big#167", "example/big#168", "example/big#169"].includes(p.pr)),
      [],
    );
    // Three pages of pull requests, back to #1, and one of details.
    assert.equal(queries().filter((q) => q.includes("pullRequests(")).length, 3);
    assert.equal(a.unplaced, undefined);

    // The summary is of every pull request kept, the two listed or not.
    const s = answer({ limit: 2 }).summary!;
    assert.equal(s.prs, 8);
    assert.equal((s.open ?? 0) + (s.merged ?? 0) + (s.closed ?? 0), 8);
    assert.deepEqual([s.merge!.n, s.merge!.merged, s.merge!.open], [8, s.merged ?? 0, s.open ?? 0]);
    assert.equal(s.work!.n, 8);
    assert.equal(s.work!.calls.median, 1.5);
    assert.ok(s.work!.calls.interval);
    // Checks only of those listed, the only ones asked for.
    assert.ok((s.checks?.n ?? 0) <= 2);

    // The session asking leaves out its current turn.
    const asking = answer({ limit: 20, current: P }).prs.find((p) => p.pr === "example/big#161")!;
    assert.deepEqual([asking.calls, asking.sessions], [2, [ref(R)]]);
  });

  test("asks the forge again once what it kept is old, only what changed since, but the details of a pull request merged", (t) => {
    if (process.platform === "win32") return t.skip("the fake gh is a script");
    const lists = (qs: string[]) => qs.filter((q) => q.includes("pullRequests(")).length;
    const start = queries().length;
    const first = inCache("cache-again", {}, () => answer({ limit: 20 }));
    const cold = lists(queries().slice(start));
    const before = queries().length;
    inCache("cache-again", {}, () => answer({ limit: 20 }));
    assert.equal(queries().length, before);
    const file = path.join(root, "cache-again", "coding-agent-timeline", "forges.json");
    const all = JSON.parse(fs.readFileSync(file, "utf8")) as {
      prs: { repos: Record<string, { at: number }>; details: Record<string, { at: number }> };
    };
    for (const r of Object.values(all.prs.repos)) r.at -= 3600;
    for (const d of Object.values(all.prs.details)) d.at -= 3600;
    fs.writeFileSync(file, JSON.stringify(all));
    // What changed since, ten minutes before the latest it kept, by
    // GitHub's clock; the rest as kept.
    assert.deepEqual(inCache("cache-again", {}, () => answer({ limit: 20 })).prs, first.prs);
    const asked = queries().slice(before);
    assert.ok(lists(asked) < cold, `${lists(asked)} of ${cold}`);
    assert.match(asked.find((q) => q.includes("pullRequests(")) ?? "", /pullRequests\(first:20,/);
    const details = asked.find((q) => q.includes("pullRequest(number:")) ?? "";
    // The open ones, not those merged.
    assert.deepEqual(
      [...details.matchAll(/pullRequest\(number:(\d+)\)/g)].map((m) => Number(m[1])).sort((x, y) => x - y),
      [161, 162, 164, 165, 166],
    );
  });

  test("asks the forge further back for a question further back than what it kept", { skip: scripts }, () =>
    inCache("cache-reach", {}, () => {
      const before = queries().length;
      // From noon, two pages reach back to the mids.
      assert.deepEqual(
        answer({ limit: 20, since: at(12) })
          .prs.map((p) => p.pr)
          .includes("example/big#1"),
        false,
      );
      assert.equal(
        queries()
          .slice(before)
          .filter((q) => q.includes("pullRequests(")).length,
        2,
      );
      const all = answer({ limit: 20 }).prs.map((p) => p.pr);
      assert.ok(all.includes("example/big#1") && all.includes("example/big#160"), all.join(" "));
    }),
  );

  test("a question not as far back as what it kept leaves the kept answer whole", { skip: scripts }, () => {
    const whole = inCache("cache-narrow", {}, () => answer({ limit: 20 }));
    const file = path.join(root, "cache-narrow", "coding-agent-timeline", "forges.json");
    type Kept = { prs: { repos: Record<string, { at: number; reach: number | null; newest?: number }> } };
    const all = JSON.parse(fs.readFileSync(file, "utf8")) as Kept;
    // Kept a day ago: what changed since is more than a question from noon
    // asks.
    const big = all.prs.repos["example/big"];
    big.at -= 86_400;
    big.newest = (big.newest ?? 0) - 86_400;
    fs.writeFileSync(file, JSON.stringify(all));
    inCache("cache-narrow", {}, () => answer({ limit: 20, since: at(12) }));
    const after = (JSON.parse(fs.readFileSync(file, "utf8")) as Kept).prs.repos["example/big"];
    assert.deepEqual([after.at, after.reach, after.newest], [big.at, big.reach, big.newest]);
    // The whole question then asks what changed since, and answers the same.
    assert.deepEqual(inCache("cache-narrow", {}, () => answer({ limit: 20 })).prs, whole.prs);
  });

  /** What `f` answers with the cache in `dir` of root, and `env` set. */
  const inCache = <T>(dir: string, env: Env, f: () => T): T =>
    withEnv({ XDG_CACHE_HOME: path.join(root, dir), ...env }, f);
  const bigPrs = (a: PrsAnswer) => a.prs.map((p) => p.pr).filter((p) => p.startsWith("example/big#"));

  test("asks once more a query GitHub did not answer", { skip: scripts }, () => {
    const whole = inCache("cache-whole", {}, () => answer({ limit: 200 }));
    const before = queries().length;
    const again = inCache("cache-retry", { FAKE_GH_FAIL_ONCE: path.join(root, "failed-once") }, () =>
      answer({ limit: 200 }),
    );
    assert.deepEqual(bigPrs(again), bigPrs(whole));
    assert.equal(again.partial, undefined);
    const asked = queries().slice(before);
    assert.equal(asked[0], asked[1]);
  });

  test("names a repository GitHub answered in part, and adds what it kept", { skip: scripts }, () => {
    const whole = inCache("cache-part", {}, () => answer({ limit: 200 }));
    // Nothing kept: the first page alone, named.
    const cold = inCache("cache-part-cold", { FAKE_GH_FAIL_PAGES: "1" }, () => answer({ limit: 200 }));
    assert.deepEqual(
      cold.partial?.map((p) => p.repo),
      ["example/big"],
    );
    assert.ok(cold.partial![0].since > "2026");
    assert.ok(bigPrs(cold).length < bigPrs(whole).length);
    // Asked again, failing: what was kept fills it, named all the same.
    const kept = inCache("cache-part", { FAKE_GH_FAIL_PAGES: "1" }, () => answer({ limit: 200, refresh: true }));
    assert.deepEqual(bigPrs(kept), bigPrs(whole));
    assert.deepEqual(
      kept.partial?.map((p) => p.repo),
      ["example/big"],
    );
  });

  test("takes an answer the page cap stopped while it is fresh, and names it", { skip: scripts }, () => {
    const file = path.join(root, "cache-capped", "coding-agent-timeline", "forges.json");
    const whole = inCache("cache-capped", {}, () => answer({ limit: 200 }));
    const all = JSON.parse(fs.readFileSync(file, "utf8")) as {
      prs: { repos: Record<string, { reach?: number | null; capped?: boolean }> };
    };
    // As if twenty pages had reached back to the last of them only.
    const reach = Date.parse("2026-12-30T00:00:00Z") / 1000;
    Object.assign(all.prs.repos["example/big"], { reach, capped: true });
    fs.writeFileSync(file, JSON.stringify(all));
    const before = queries().length;
    const capped = inCache("cache-capped", {}, () => answer({ limit: 200 }));
    assert.equal(
      queries()
        .slice(before)
        .filter((q) => q.includes("pullRequests(")).length,
      0,
    );
    assert.deepEqual(bigPrs(capped), bigPrs(whole));
    assert.deepEqual(capped.partial, [{ repo: "example/big", since: stamp(reach) }]);
  });

  test("lists a failed call with its arguments, however many calls came after it", () => {
    const a = calls({ all: true, failed: true, limit: 1 }) as CallsAnswer;
    assert.deepEqual(
      a.calls!.map((c) => [c.ref, c.args]),
      [[ref(F, "toolu_f0"), "missing.md"]],
    );
  });

  test("tells a memory written on Windows", () => {
    assert.deepEqual(
      told(events({ kinds: ["guidance"] })).events.map((e) => [e.what, e.ref]),
      [["wrote C:\\Users\\x\\.claude\\projects\\-w\\memory\\fact.md", ref(F, "toolu_fw")]],
    );
  });
});

test("a revert reverts one pull request: the last merged of its title, else the one its number names", () => {
  const pr = (number: number, title: string, day: number) => ({
    number,
    title,
    mergedAt: `2026-11-${String(day).padStart(2, "0")}T12:00:00Z`,
  });
  const target = (list: ReturnType<typeof pr>[]) => revertTarget(list.at(-1)!, list)?.number ?? null;
  // The same title twice: the later.
  assert.equal(target([pr(3, "Update README", 1), pr(9, "Update README", 5), pr(10, 'Revert "Update README"', 6)]), 9);
  // A title that ends in a number itself, and a squashed revert's.
  assert.equal(target([pr(5, "Port fix", 1), pr(20, "Port fix (#5)", 3), pr(21, 'Revert "Port fix (#5)"', 4)]), 20);
  assert.equal(target([pr(1, "Fix A", 1), pr(3, 'Revert "Fix A (#1)" (#3)', 2)]), 1);
  // Merged after the revert, or no revert.
  assert.equal(target([pr(4, "Later", 9), pr(3, 'Revert "Later"', 2)]), null);
  assert.equal(target([pr(1, "Fix A", 1), pr(2, "Fix B", 2)]), null);
});

describe("prs asks GitHub again only what may have changed", { skip: scripts }, () => {
  const F = "eeee0003-0000-4000-8000-000000000003";
  const ago = (hours: number) => new Date(Date.now() - hours * 3600_000).toISOString();
  let root: string, forge: string, log: string;
  const pr = (number: number, branch: string, created: string, merged: string, extra = {}) => ({
    number,
    title: `Fix ${number}`,
    url: `https://github.com/example/mill/pull/${number}`,
    state: "MERGED",
    createdAt: created,
    mergedAt: merged,
    closedAt: merged,
    headRefName: branch,
    files: ["a.ts"],
    ...extra,
  });
  // Ages what is kept by an hour, as if asked an hour ago.
  const age = () => {
    const file = path.join(root, "cache", "coding-agent-timeline", "forges.json");
    const all = JSON.parse(fs.readFileSync(file, "utf8")) as {
      prs: { repos: Record<string, { at: number }>; facts: Record<string, { at: number }> };
    };
    for (const x of [...Object.values(all.prs.repos), ...Object.values(all.prs.facts)]) x.at -= 3600;
    fs.writeFileSync(file, JSON.stringify(all));
  };
  // How many times GitHub was asked the facts of pull request n.
  const askedOf = (n: number) =>
    fs
      .readFileSync(log, "utf8")
      .split("\n")
      .filter((q) => q.includes(`pullRequest(number:${n})`) && q.includes("timelineItems")).length;

  before(() => {
    root = path.join(tmp, "prs-asks-again");
    const mill = path.join(root, "mill");
    checkout(mill, "mill");
    reflog(mill, [Math.round(Date.now() / 1000) - 80 * 3600, "main", "fix-a"]);
    const s = session(F, mill)
      .prompt(ago(72), "Fix A")
      .ran(ago(71.9), "toolu_g1", "Edit", edit(path.join(mill, "a.ts")), "ok", { secs: 360 });
    put(path.join(root, ".claude", "projects", folderOf(mill), `${F}.jsonl`), s.lines);
    forge = path.join(root, "forge.json");
    log = path.join(root, "gh.log");
    // Merged two days ago: what follows it may still come.
    fs.writeFileSync(forge, JSON.stringify({ "example/mill": [pr(1, "fix-a", ago(70), ago(48))] }));
    fakeGh(root);
  });
  useEnv(() => machine(root));

  test("a merged pull request's facts are asked again once a pull request that may follow it up merged", () => {
    const one = () => (prs({ all: true }) as PrsAnswer).prs.find((p) => p.pr === "example/mill#1")!;
    assert.equal(one().followedUp, undefined);
    assert.equal(askedOf(1), 1);
    // An hour later, nothing changed: GitHub is not asked again.
    age();
    one();
    assert.equal(askedOf(1), 1);
    // A pull request that refers to it merged since: it is.
    fs.writeFileSync(
      forge,
      JSON.stringify({
        "example/mill": [
          pr(1, "fix-a", ago(70), ago(48), { refs: ["example/mill#2"] }),
          pr(2, "fix-b", ago(40), ago(0.5)),
        ],
      }),
    );
    age();
    assert.deepEqual(one().followedUp, ["example/mill#2"]);
    assert.equal(askedOf(1), 2);
  });
});

test("asks GitHub no more once a batch of facts got no answer", { skip: scripts }, () => {
  const dir = path.join(tmp, "facts-unanswered"),
    log = path.join(dir, "gh.log");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "gh"), `#!/bin/sh\necho asked >> ${JSON.stringify(log)}\nexit 1\n`);
  fs.chmodSync(path.join(dir, "gh"), 0o755);
  // Two batches: the first is asked, then once more, and the second not.
  const keys = Array.from({ length: 51 }, (_, i) => `example/mill#${i + 1}`);
  const got = withEnv({ PATH: dir + path.delimiter + process.env.PATH }, () =>
    forgeFacts(keys, { repos: {}, details: {}, facts: {} }, false),
  );
  assert.deepEqual(
    [got.facts.size, got.unsized.length, fs.readFileSync(log, "utf8").split("\n").length - 1],
    [0, 51, 2],
  );
});
