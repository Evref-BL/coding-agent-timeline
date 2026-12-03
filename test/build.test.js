// The build, run as its users run it, on the fixture's machine. What it
// writes is to stay what test/fixture/expected/ holds, which the Python build
// it replaced wrote first. A change meant to change it rewrites them:
// UPDATE_EXPECTED=1 npm test.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import zlib from "node:zlib";
import { makeFixture } from "./fixture/make.js";

const ROOT = path.resolve(import.meta.dirname, "..");
const BIN = path.join(ROOT, "bin", "coding-agent-timeline.js");
const STUBS = path.join(ROOT, "test", "fixture", "bin");
const EXPECTED = path.join(ROOT, "test", "fixture", "expected");
const UPDATE = process.env.UPDATE_EXPECTED === "1";

const LOCAL = { author: "Test Author", plugins: ["pharo"] };
const FORGES = { ...LOCAL, github: { user: "tester" }, gitlab: { host: "gitlab.example.com" } };
// gh and glab are scripts here, which Windows does not run as commands.
const scripts = process.platform === "win32" && "the gh and glab of the fixture are scripts, which Windows runs only through a shell";

let tmp, machine;
before(() => {
  tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "coding-agent-timeline-")));
  fs.mkdirSync(path.join(tmp, "machine"));
  machine = makeFixture(path.join(tmp, "machine"));
});
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

/** Runs the CLI in a folder holding `config` (none for null), a new one
 * unless `dir` names one, and answers what it printed and wrote. */
function run(args, { config = LOCAL, env = {}, dir = fs.mkdtempSync(path.join(tmp, "folder-")) } = {}) {
  if (config !== null) fs.writeFileSync(path.join(dir, "config.json"), typeof config === "string" ? config : JSON.stringify(config));
  const r = spawnSync(process.execPath, [BIN, ...args], { cwd: dir, encoding: "utf8",
    env: { ...process.env, ...machine, PATH: STUBS + path.delimiter + process.env.PATH, ...env } });
  const read = (f) => (fs.existsSync(path.join(dir, f)) ? fs.readFileSync(path.join(dir, f), "utf8") : null);
  // Where the file system keeps no creation time, the build says so.
  const log = r.stderr.split("\n").filter((l) => !l.startsWith("no creation time for ")).join("\n").replaceAll(dir + path.sep, "");
  return { dir, status: r.status, stdout: r.stdout, log, last: log.trim().split("\n").at(-1),
    data: read(".data.json"), page: read("timeline.html"), spans: read(path.join("spans", "host.jsonl")) };
}

/** The data as the expected files hold it: without when it was built. */
function stable(text) {
  const data = JSON.parse(text);
  delete data.built;
  return JSON.stringify(data, null, 1) + "\n";
}

function expect(got, ...file) {
  const f = path.join(EXPECTED, ...file);
  if (UPDATE) fs.writeFileSync(f, got);
  else assert.equal(got, fs.readFileSync(f, "utf8"), `${path.relative(ROOT, f)} differs`);
}

/** The data packed in a page, and the page without it. */
function unpack(page) {
  const [head, rest] = page.split('<script type="text/plain" id="data">');
  const end = rest.indexOf("</script>");
  return [zlib.gunzipSync(Buffer.from(rest.slice(0, end), "base64")).toString("utf8"),
    `${head}<script type="text/plain" id="data">/*DATA*/${rest.slice(end)}`];
}

test("the page, its data and the spans stay what they were", () => {
  const r = run(["--spans"]);
  assert.equal(r.status, 0, r.log);
  expect(stable(r.data), "local", "data.json");
  expect(r.spans, "local", "host.jsonl");
  expect(r.log, "local", "build.log");
  const [packed, rest] = unpack(r.page);
  assert.equal(packed, r.data);
  assert.equal(rest, fs.readFileSync(path.join(ROOT, "template.html"), "utf8"));
});

test("the forges add their pull requests, merge requests and releases", { skip: scripts }, () => {
  const r = run([], { config: FORGES });
  assert.equal(r.status, 0, r.log);
  expect(stable(r.data), "forges", "data.json");
  expect(r.log, "forges", "build.log");
});

test("--no-github leaves the forges out", () => {
  const r = run(["--no-github"], { config: FORGES });
  assert.equal(r.status, 0, r.log);
  assert.equal(stable(r.data), stable(run([]).data));
});

test("--reuse makes the page again from the last data, reading nothing else", () => {
  const first = run([]);
  fs.rmSync(path.join(first.dir, "timeline.html"));
  const again = run(["--reuse"], { dir: first.dir, env: { CLAUDE_CONFIG_DIR: path.join(tmp, "nowhere"), PATH: "" } });
  assert.equal(again.status, 0, again.log);
  assert.match(again.log, /^wrote timeline\.html \(\d+\.\d MB\)\n$/);
  assert.equal(unpack(again.page)[0], first.data);
});

test("when GitLab does not answer, its last answer is taken again", { skip: scripts }, () => {
  const first = run([], { config: FORGES });
  const again = run([], { config: FORGES, dir: first.dir, env: { FIXTURE_GITLAB: "down" } });
  assert.equal(again.status, 0, again.log);
  assert.match(again.log, /^GitLab unreachable: the merge requests of \d{4}-\d\d-\d\d again$/m);
  assert.equal(stable(again.data), stable(first.data));
});

test("when GitLab never answered, its merge requests are left out", { skip: scripts }, () => {
  const r = run([], { config: FORGES, env: { FIXTURE_GITLAB: "down" } });
  assert.equal(r.status, 0, r.log);
  assert.match(r.log, /^GitLab unreachable \(dial tcp: connect: connection refused\): merge requests skipped$/m);
  const data = JSON.parse(r.data);
  assert.deepEqual(data.prs.map((p) => `${p.r}#${p.n}`), ["example/shop#7", "example/shop#8", "example/tea#3"]);
  assert.deepEqual(data.releases.map((x) => x.g), ["v1.0"]);
});

test("without gh, GitHub is left out", { skip: scripts }, () => {
  // A PATH with git and the fixture's glab, and no gh.
  const bin = fs.mkdtempSync(path.join(tmp, "bin-"));
  const git = process.env.PATH.split(path.delimiter).map((d) => path.join(d, "git")).find((p) => fs.existsSync(p));
  fs.symlinkSync(git, path.join(bin, "git"));
  fs.symlinkSync(path.join(STUBS, "glab"), path.join(bin, "glab"));
  fs.symlinkSync(process.execPath, path.join(bin, "node"));
  const r = run([], { config: FORGES, env: { PATH: bin } });
  assert.equal(r.status, 0, r.log);
  assert.match(r.log, /^gh is not installed: GitHub's pull requests and releases skipped$/m);
  assert.deepEqual(JSON.parse(r.data).prs.map((p) => `${p.r}!${p.n}`), ["sub/lab!3", "sub/lab!4"]);
});

test("a folder with no config.json takes git's own author", () => {
  const r = run([], { config: null, env: { GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "user.name", GIT_CONFIG_VALUE_0: "Test Author" } });
  assert.equal(r.status, 0, r.log);
  assert.deepEqual(JSON.parse(r.data).commits, JSON.parse(run([]).data).commits);
});

test("--since bounds the commits, before config.json's `since`", () => {
  const subjects = (r) => JSON.parse(r.data).commits.map((c) => c[3]);
  assert.deepEqual(subjects(run([], { config: { ...LOCAL, since: "2026-11-03" } })), ["Load the parser", "Add the runner"]);
  assert.deepEqual(subjects(run(["--since", "2026-11-04"], { config: { ...LOCAL, since: "2026-11-03" } })), ["Add the runner"]);
});

test("what the CLI says when it cannot build", async (t) => {
  const cases = [
    [["--since", "2026-13-01"], LOCAL, '--since is to be a day such as 2026-10-01, not "2026-13-01"'],
    [[], { ...LOCAL, since: "yesterday" }, 'config.json: `since` is to be a day such as 2026-10-01, not "yesterday"'],
    [["--reuse"], LOCAL, "no data to reuse yet: run it without --reuse first"],
    [[], "{ author: ", /^config\.json: .*JSON/],
    [[], "[1]", "config.json is to hold an object"],
    [[], { author: 3 }, "config.json: `author` is to be a string"],
    [[], { github: { user: "<your GitHub login>" } }, "config.json: `github.user` still holds the example's <your GitHub login>: put yours, or remove it"],
    [[], { ...LOCAL, plugins: ["nope"] }, 'config.json names the plugin "nope", and plugins/nope.js does not exist'],
    [[], { ...LOCAL, plugins: ["../x"] }, 'config.json: the plugin "../x" is to be a plugin\'s file name in plugins/, such as "pharo"'],
    [[], { ...LOCAL, plugins: ["pharo", "pharo"] }, 'config.json names the plugin "pharo" twice'],
    [[], { plugins: ["pharo"] }, "config.json names no author, and git has no user.name or user.email"],
  ];
  for (const [args, config, said] of cases) {
    await t.test(said.toString(), () => {
      const r = run(args, { config });
      assert.equal(r.status, 1, r.log);
      if (typeof said === "string") assert.equal(r.last, said);
      else assert.match(r.last, said);
      assert.equal(r.page, null);
    });
  }
  await t.test("no sessions", () => {
    const r = run([], { env: { CLAUDE_CONFIG_DIR: path.join(tmp, "nowhere") } });
    assert.equal(r.status, 1);
    assert.equal(r.last, `no Claude Code sessions in ${path.join(tmp, "nowhere", "projects")}`);
  });
  await t.test("an option it does not know", () => {
    const r = run(["--bogus"]);
    assert.equal(r.status, 2);
    assert.match(r.log, /^usage: coding-agent-timeline .*\ncoding-agent-timeline: .*--bogus.*; --help says more\n$/);
  });
  await t.test("--help", () => {
    const r = run(["--help"]);
    assert.equal(r.status, 0);
    assert.match(r.stdout, /^usage: coding-agent-timeline /);
    assert.match(r.stdout, /--no-github/);
    assert.equal(r.page, null);
  });
});
