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
import { isMissing } from "../lib/access.ts";
import { BuildError } from "../lib/errors.ts";
import { branchMoves, calls, changeKind, events, placeOf, prs, toolMatcher } from "../lib/work.ts";
import type { CallsAnswer, CallsOptions, EventsAnswer, PrsAnswer } from "../lib/work.ts";
import { session, text } from "./fixture/make.ts";

const A = "aaaa0001-0000-4000-8000-000000000001",
  K = "aaaa0002-0000-4000-8000-000000000002",
  B = "aaaa0003-0000-4000-8000-000000000003";
const ref = (id: string, ...rest: string[]) => [`claude:${id}`, ...rest].join("/");
const T = (h: number, m = 0, s = 0) =>
  `2026-12-01T${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}.000Z`;
const at = (h: number, m = 0) => Date.parse(T(h, m)) / 1000;

let tmp: string, home: string, projects: string, repo: string;
const saved = { HOME: process.env.HOME, CLAUDE_CONFIG_DIR: process.env.CLAUDE_CONFIG_DIR };
const folderOf = (cwd: string) => cwd.replace(/[^a-zA-Z0-9]/g, "-");

/** Writes a transcript last changed when its last record was. */
function put(file: string, lines: readonly unknown[]): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, lines.map((l) => JSON.stringify(l) + "\n").join(""));
  const times = lines.map((l) => (l as { timestamp?: string }).timestamp).filter((t) => t !== undefined);
  const last = new Date(times.sort().at(-1)!);
  fs.utimesSync(file, last, last);
}

const got = (o: CallsOptions = {}) => {
  const a = calls({ all: true, ...o });
  assert.ok(!isMissing(a), JSON.stringify(a));
  return a as CallsAnswer;
};

before(() => {
  tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "coding-agent-timeline-work-")));
  home = path.join(tmp, "home");
  process.env.HOME = home;
  process.env.CLAUDE_CONFIG_DIR = path.join(home, ".claude");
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
    .call(T(9, 0, 5), "toolu_a1", "Bash", { command: "grep -rn parse lib/" })
    .result(T(9, 0, 7), "toolu_a1", "lib/x.ts:1: parse")
    .call(T(9, 1), "toolu_a2", "LSP", { operation: "findReferences", filePath: "lib/x.ts" })
    .result(T(9, 1, 1), "toolu_a2", "2 references")
    .call(T(9, 2), "toolu_a3", "Read", { file_path: "missing.md" })
    .result(T(9, 2, 1), "toolu_a3", "File does not exist", true)
    .call(T(9, 3), "toolu_a4", "Agent", { description: "Look", prompt: "Look around" })
    .result(T(9, 6), "toolu_a4", [text("Done.")], false, { toolUseResult: { status: "completed", agentId: "look" } })
    .prompt(T(11), "Write the guidance")
    .call(T(11, 0, 5), "toolu_a5", "Edit", {
      file_path: path.join(repo, "CLAUDE.md"),
      old_string: "a",
      new_string: "b",
    })
    .result(T(11, 0, 6), "toolu_a5", "ok")
    .call(T(11, 0, 8), "toolu_a6", "Edit", {
      file_path: path.join(repo, "CLAUDE.md"),
      old_string: "b",
      new_string: "c",
    })
    .result(T(11, 0, 9), "toolu_a6", "ok")
    .call(T(11, 1), "toolu_a7", "Edit", { file_path: path.join(repo, "AGENTS.md"), old_string: "x", new_string: "y" })
    .result(T(11, 1, 1), "toolu_a7", "String to replace not found", true)
    .call(T(11, 2), "toolu_a8", "Write", { file_path: path.join(repo, ".mcp.json"), content: "{}" })
    .result(T(11, 2, 1), "toolu_a8", "ok");
  put(path.join(projects, folderOf(repo), `${A}.jsonl`), a.lines);
  const sub = session(A, repo, { tag: "s" })
    .prompt(T(9, 3, 10), "Look around", { isSidechain: true })
    .call(T(9, 3, 20), "toolu_s1", "Bash", { command: "rg parse" }, { sidechain: true })
    .result(T(9, 3, 30), "toolu_s1", "x", false, { isSidechain: true })
    .say(T(9, 5), [text("Done.")], { sidechain: true });
  put(path.join(projects, folderOf(repo), A, "subagents", "agent-look.jsonl"), sub.lines);

  // K: a fork of A, its copies keeping A's ids, then a call of its own, on
  // version 2.2.0.
  const k = session(K, repo, { version: "2.2.0" })
    .raw(...a.lines.slice(0, 3))
    .prompt(T(14), "Go on")
    .call(T(14, 0, 5), "toolu_k1", "lsp", { operation: "hover" })
    .result(T(14, 0, 6), "toolu_k1", "a type");
  put(path.join(projects, folderOf(repo), `${K}.jsonl`), k.lines);

  // B: another project, a day later.
  const b = session(B, path.join(home, "other"), { version: "2.2.0" })
    .prompt("2026-12-02T09:00:00.000Z", "Hello")
    .call("2026-12-02T09:00:05.000Z", "toolu_b1", "mcp__plugin_pharo_x__evaluate", { code: "3 + 4" })
    .result("2026-12-02T09:00:06.000Z", "toolu_b1", "7");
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

after(() => {
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  fs.rmSync(tmp, { recursive: true, force: true });
});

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
    assert.deepEqual(a.total, { sessions: 3, turns: 4, calls: 11, failed: 2, secs: 200 });
    assert.equal(a.calls![0].args, "3 + 4");
  });

  test("keeps the calls of the tools named, in any case, * for any end; of the words their arguments hold; whose", () => {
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
    assert.throws(() => calls({ by: ["colour"] }), BuildError);
    assert.throws(() => calls({ by: ["day", "tool", "week"] }), BuildError);
  });

  test("answers each side of a time apart, with its sessions and turns", () => {
    const a = got({ tools: ["lsp", "bash"], split: at(10, 30) });
    assert.equal(a.split?.slice(0, 16), "2026-12-01T11:30");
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

  test("tool names match in any case, a star at the end for any end", () => {
    const m = toolMatcher(["Bash", "mcp__pharo*"])!;
    assert.ok(m("bash") && m("mcp__pharo__evaluate") && m("MCP__PHAROS"));
    assert.ok(!m("Read"));
    assert.equal(toolMatcher([]), null);
  });
});

describe("events", () => {
  const all = (o = {}) => events(o) as EventsAnswer;

  test("tells the plugins installed and updated, the host's versions, what was written and the tags", () => {
    assert.deepEqual(
      all().events.map((e) => [e.kind, e.what, e.ref ?? "", e.n ?? 1]),
      [
        ["host", "Claude Code 2.2.0 (cli)", ref(K), 1],
        ["release", "tagged repo v1.0.0", "", 1],
        ["config", "wrote ~/repo/.mcp.json", ref(A, "toolu_a8"), 1],
        ["guidance", "wrote ~/repo/CLAUDE.md", ref(A, "toolu_a5"), 2],
        ["plugin", "installed lsp@local 7.0.2", "", 1],
        ["host", "Claude Code 2.1.0 (cli)", ref(A), 1],
        ["plugin", "updated pharo@x to 1.9.1", "", 1],
        ["plugin", "installed pharo@x", "", 1],
      ],
    );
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
  const was = { config: "", path: "", cache: undefined as string | undefined };
  let root: string, shop: string, bin: string, log: string;
  const ghRuns = () => (fs.existsSync(log) ? fs.readFileSync(log, "utf8").split("\n").filter(Boolean).length : 0);
  const answer = (o: Parameters<typeof prs>[0] = {}) => {
    const a = prs({ all: true, ...o });
    assert.ok(!isMissing(a), JSON.stringify(a));
    return a as PrsAnswer;
  };

  before(() => {
    was.config = process.env.CLAUDE_CONFIG_DIR!;
    was.path = process.env.PATH!;
    was.cache = process.env.XDG_CACHE_HOME;
    root = path.join(tmp, "prs");
    process.env.CLAUDE_CONFIG_DIR = path.join(root, ".claude");
    process.env.XDG_CACHE_HOME = path.join(root, "cache");
    shop = path.join(root, "shop");
    fs.mkdirSync(shop, { recursive: true });
    const g = (...args: string[]) =>
      execFileSync("git", ["-c", "user.name=T", "-c", "user.email=t@example.com", ...args], { cwd: shop });
    g("init", "-q", "-b", "main");
    g("remote", "add", "origin", "https://github.com/example/shop.git");
    g("commit", "-q", "--allow-empty", "-m", "one");
    // On feature-x from 10:00 to 13:00.
    const z = "0".repeat(40);
    const move = (t: number, from: string, to: string) =>
      `${z} ${z} T <t@example.com> ${t} +0000\tcheckout: moving from ${from} to ${to}\n`;
    fs.writeFileSync(
      path.join(shop, ".git", "logs", "HEAD"),
      move(at(10), "main", "feature-x") + move(at(13), "feature-x", "main"),
    );
    const gone = path.join(root, "gone-wt"),
      lost = path.join(root, "lost");
    // The workspace above the checkout is no checkout, as the session's
    // folder: its calls act in the checkout by path, cd or git -C.
    const s = session(S, root)
      .prompt(T(10, 30), "Add the feature")
      .call(T(10, 31), "toolu_p1", "Edit", {
        file_path: path.join(shop, "lib", "x.ts"),
        old_string: "a",
        new_string: "b",
      })
      .result(T(10, 31, 1), "toolu_p1", "ok")
      .call(T(10, 32), "toolu_p2", "Bash", { command: `cd ${shop} && npm test` })
      .result(T(10, 32, 5), "toolu_p2", "1 failing", true)
      .call(T(10, 40), "toolu_p3", "Bash", { command: "gh pr create --repo example/shop --fill" })
      .result(T(10, 40, 2), "toolu_p3", "https://github.com/example/shop/pull/7\n")
      .prompt(T(11), "Another feature, in a worktree")
      .call(T(11, 0, 5), "toolu_p4", "Bash", { command: `git -C ${shop} worktree add --detach ${gone}` })
      .result(T(11, 0, 6), "toolu_p4", "")
      .call(T(11, 0, 8), "toolu_p5", "Bash", { command: `cd ${gone} && git checkout -b feature-y` })
      .result(T(11, 0, 9), "toolu_p5", "")
      .call(T(11, 10), "toolu_p6", "Write", { file_path: path.join(gone, "y.ts"), content: "y" })
      .result(T(11, 10, 1), "toolu_p6", "ok")
      .call(T(11, 20), "toolu_p7", "Write", { file_path: path.join(lost, "z.ts"), content: "z" })
      .result(T(11, 20, 1), "toolu_p7", "ok")
      .prompt(T(13, 30), "Back on main")
      .call(T(13, 31), "toolu_p8", "Edit", {
        file_path: path.join(shop, "README.md"),
        old_string: "a",
        new_string: "b",
      })
      .result(T(13, 31, 1), "toolu_p8", "ok");
    put(path.join(root, ".claude", "projects", folderOf(root), `${S}.jsonl`), s.lines);

    // A gh that answers from a file, and logs each run.
    bin = path.join(root, "bin");
    log = path.join(root, "gh.log");
    fs.mkdirSync(bin);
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
    fs.writeFileSync(
      path.join(bin, "gh"),
      `#!/usr/bin/env node
const fs = require("fs");
fs.appendFileSync(${JSON.stringify(log)}, "run\\n");
const q = (process.argv.find((a) => a.startsWith("query=")) || "").slice(6);
const list = JSON.parse(fs.readFileSync(${JSON.stringify(forge)}, "utf8"));
const data = {};
for (const m of q.matchAll(/(r\\d+):repository\\(owner:"([^"]+)",name:"([^"]+)"\\)\\{pullRequests/g))
  data[m[1]] = list[m[2] + "/" + m[3]] ? { pullRequests: { nodes: list[m[2] + "/" + m[3]] } } : null;
for (const m of q.matchAll(/(p\\d+):repository\\(owner:"([^"]+)",name:"([^"]+)"\\)\\{pullRequest\\(number:(\\d+)\\)/g)) {
  const pr = (list[m[2] + "/" + m[3]] || []).find((p) => p.number === Number(m[4]));
  data[m[1]] = pr && { pullRequest: { state: pr.state, reviews: { totalCount: 1 }, commits: { nodes: [{ commit: { statusCheckRollup: { contexts: { totalCount: 2, nodes: [{ conclusion: "SUCCESS" }, { conclusion: "FAILURE" }] } } } }] } } };
}
process.stdout.write(JSON.stringify({ data }));
`,
    );
    fs.chmodSync(path.join(bin, "gh"), 0o755);
  });

  after(() => {
    process.env.CLAUDE_CONFIG_DIR = was.config;
    process.env.PATH = was.path;
    if (was.cache === undefined) delete process.env.XDG_CACHE_HOME;
    else process.env.XDG_CACHE_HOME = was.cache;
  });

  test("lists each pull request with the calls on its branch, in the checkout each acted in", (t) => {
    if (process.platform === "win32") return t.skip("the fake gh is a script");
    process.env.PATH = bin + path.delimiter + was.path;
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
    // The write in a folder gone, which no command put on a branch.
    assert.equal(a.unplaced, 1);
    // Kept: asked again, the forge is not.
    const runs = ghRuns();
    answer();
    assert.equal(ghRuns(), runs);
    assert.deepEqual(
      answer({ state: "merged" }).prs.map((p) => p.pr),
      ["example/shop#7"],
    );
  });

  test("says which repositories the forge could not be asked about", () => {
    process.env.PATH = path.join(root, "nowhere");
    process.env.XDG_CACHE_HOME = path.join(root, "cache-empty");
    const a = answer();
    assert.deepEqual(a.unasked, ["example/shop"]);
    // What a session created is listed all the same.
    assert.deepEqual(
      a.prs.map((p) => [p.pr, p.state ?? null]),
      [["example/shop#7", null]],
    );
    process.env.XDG_CACHE_HOME = path.join(root, "cache");
  });

  test("reads where a call acts: its file, its folder, where its command goes", () => {
    const cwd = path.resolve("/w");
    assert.equal(placeOf("Edit", { file_path: "lib/x.ts" }, cwd), path.join(cwd, "lib", "x.ts"));
    assert.equal(placeOf("Grep", { pattern: "x", path: "/r/src" }, cwd), path.resolve("/r/src"));
    assert.equal(placeOf("Bash", { command: "cd sources/a && npm test" }, cwd), path.join(cwd, "sources", "a"));
    assert.equal(placeOf("Bash", { command: "git -C ../b status" }, cwd), path.resolve(cwd, "../b"));
    assert.equal(placeOf("Bash", { command: "npm test; cd elsewhere" }, cwd), cwd);
    assert.equal(placeOf("mcp__pharo__evaluate", { code: "1" }, cwd), cwd);
  });

  test("reads the branches a command puts folders on", () => {
    const cwd = path.resolve("/w");
    const moves = (c: string) => branchMoves(c, cwd).map((m) => [path.relative(cwd, m.dir), m.branch]);
    assert.deepEqual(moves("git -C sources/a worktree add -b fix-x ../../wt/x origin/main"), [
      [path.join("wt", "x"), "fix-x"],
    ]);
    assert.deepEqual(moves("git worktree add wt/y existing-branch"), [[path.join("wt", "y"), "existing-branch"]]);
    assert.deepEqual(moves("git worktree add --detach wt/z origin/main"), []);
    assert.deepEqual(moves("cd wt/z && git checkout -b fix-z"), [[path.join("wt", "z"), "fix-z"]]);
    assert.deepEqual(moves("git switch -c fix-w && git push"), [["", "fix-w"]]);
    assert.deepEqual(moves("git switch topic"), [["", "topic"]]);
    assert.deepEqual(moves("git checkout -- lib/x.ts"), []);
    assert.deepEqual(moves("git checkout origin/main"), []);
    assert.deepEqual(moves("git checkout README.md"), []);
  });
});
