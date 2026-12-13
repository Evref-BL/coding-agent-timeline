// The build, run as its users run it, on the fixture's machine. What it
// writes is to stay what test/fixture/expected/ holds, which the Python build
// it replaced wrote first. A change meant to change it rewrites them:
// UPDATE_EXPECTED=1 npm test.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { pathToFileURL } from "node:url";
import zlib from "node:zlib";
import { readData } from "../lib/data.ts";
import type { PageData } from "../lib/data.ts";
import { KINDS, callReader, kindOf, waitsForUser } from "../lib/calls.ts";
import { opener } from "../lib/terminal.ts";
import { compare } from "../lib/text.ts";
import { errorReason } from "../lib/hosts/claude.ts";
import { requestsOf } from "../lib/build/turns.ts";
import { gitlabConnects, readGithub } from "../lib/forges.ts";
import { makeFixture, session, text, write } from "./fixture/make.ts";

const ROOT = path.resolve(import.meta.dirname, "..");
const BIN = path.join(ROOT, "bin", "coding-agent-timeline.ts");
const STUBS = path.join(ROOT, "test", "fixture", "bin");
const EXPECTED = path.join(ROOT, "test", "fixture", "expected");
const UPDATE = process.env.UPDATE_EXPECTED === "1";

const LOCAL = { author: "Test Author", plugins: ["pharo"] };
const FORGES = { ...LOCAL, github: { user: "tester" }, gitlab: { host: "gitlab.example.com" } };
// gh and glab are scripts here, which Windows does not run as commands.
const scripts =
  process.platform === "win32" && "the gh and glab of the fixture are scripts, which Windows runs only through a shell";

/** The data of a page as this version's build writes it: the fields older
 * pages may lack, and a report's parts. */
type Data = PageData &
  Required<Pick<PageData, "agents" | "callAgents" | "agentPrompts" | "compactions" | "apiErrors" | "prices">> &
  Required<Pick<PageData, "evidence" | "depth" | "left" | "span">>;
const parse = (text: string | null): Data => JSON.parse(text!);

let tmp: string, machine: Record<string, string>, fixtureGitlabHost: string;
const fixtureGitlab = net.createServer();
const fixtureSockets = new Set<net.Socket>();
fixtureGitlab.on("connection", (socket) => {
  fixtureSockets.add(socket);
  socket.on("close", () => fixtureSockets.delete(socket));
  socket.destroy();
});
before(async () => {
  tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "coding-agent-timeline-")));
  fs.mkdirSync(path.join(tmp, "machine"));
  machine = makeFixture(path.join(tmp, "machine"));
  // What runs in this process keeps the forges' answers here, not in the
  // user's cache.
  process.env.XDG_CACHE_HOME = path.join(tmp, "cache");
  await new Promise<void>((resolve) => fixtureGitlab.listen(0, "127.0.0.1", resolve));
  const address = fixtureGitlab.address();
  assert.ok(address && typeof address !== "string");
  fixtureGitlabHost = `127.0.0.1:${address.port}`;
});
after(async () => {
  for (const socket of fixtureSockets) socket.destroy();
  await new Promise<void>((resolve, reject) => fixtureGitlab.close((error) => (error ? reject(error) : resolve())));
  fs.rmSync(tmp, { recursive: true, force: true });
});

/** The environment that reads the Claude Code sessions under `config` alone,
 * no Codex thread. */
const alone = (config: string) => ({ CLAUDE_CONFIG_DIR: config, CODEX_HOME: path.join(tmp, "no-codex") });

/** Runs the CLI, or `bin`, in a folder holding `config` (none for null), a
 * new one unless `dir` names one, and answers what it printed and wrote. */
function run(
  args: string[],
  {
    config = LOCAL,
    env = {},
    dir = fs.mkdtempSync(path.join(tmp, "folder-")),
    bin = BIN,
  }: { config?: object | string | null; env?: Record<string, string>; dir?: string; bin?: string } = {},
) {
  if (config !== null)
    fs.writeFileSync(path.join(dir, "config.json"), typeof config === "string" ? config : JSON.stringify(config));
  const r = spawnSync(process.execPath, [bin, ...args], {
    cwd: dir,
    encoding: "utf8",
    // What the forges answered is kept in a cache of the run's folder, so
    // that one run's answers are not another's.
    env: {
      ...process.env,
      ...machine,
      XDG_CACHE_HOME: path.join(dir, ".cache"),
      PATH: STUBS + path.delimiter + process.env.PATH,
      FIXTURE_FORGES: path.join(ROOT, "test", "fixture", "forges.json"),
      HTTPS_PROXY: `http://${fixtureGitlabHost}`,
      HTTP_PROXY: `http://${fixtureGitlabHost}`,
      NO_PROXY: "",
      FORCE_HYPERLINK: "",
      ...env,
    },
  });
  const read = (f: string) => (fs.existsSync(path.join(dir, f)) ? fs.readFileSync(path.join(dir, f), "utf8") : null);
  // Where the file system keeps no creation time, the build says so. A
  // page's size moves with the template and the length of the machine's
  // paths; the page itself is compared whole.
  const log = r.stderr
    .split("\n")
    .filter((l) => !l.startsWith("no creation time for "))
    .join("\n")
    .replaceAll(dir + path.sep, "")
    .replace(/ \(\d+(?:\.\d+)? MB\)$/gm, " (… MB)");
  return {
    dir,
    status: r.status,
    stdout: r.stdout,
    stderr: r.stderr,
    log,
    last: log.trim().split("\n").at(-1)!,
    data: read(".data.json"),
    page: read("timeline.html"),
    spans: read(path.join("spans", "host.jsonl")),
  };
}

/** What run answers. */
type RunResult = ReturnType<typeof run>;

/** The data as the expected files hold it: without when it was built. */
function stable(text: string | null): string {
  const data: Partial<PageData> = parse(text);
  delete data.built;
  // A report's facts about the machine building it.
  for (const x of data.evidence ?? [])
    if (x.title === "This machine") x.facts = x.facts!.map(([l, v]) => [l, l === "Agent" ? v : "…"]);
  return JSON.stringify(data, null, 1) + "\n";
}

function expect(got: string | null, ...file: string[]) {
  const f = path.join(EXPECTED, ...file);
  if (UPDATE) fs.writeFileSync(f, got!);
  else assert.equal(got, fs.readFileSync(f, "utf8"), `${path.relative(ROOT, f)} differs`);
}

/** The data packed in a page, the page without it or its policy, and the
 * policy. */
function unpack(page: string): [data: string, rest: string, policy: string] {
  const [head, rest] = page.split('<script type="text/plain" id="data">');
  const end = rest.indexOf("</script>");
  const policy = /<meta http-equiv="Content-Security-Policy" content="([^"]*)">/.exec(head)![1];
  return [
    zlib.gunzipSync(Buffer.from(rest.slice(0, end), "base64")).toString("utf8"),
    `${head.replace(policy, "/*POLICY*/")}<script type="text/plain" id="data">/*DATA*/${rest.slice(end)}`,
    policy,
  ];
}

test("the page, its data and the spans stay what they were", () => {
  const r = run(["--spans"]);
  assert.equal(r.status, 0, r.log);
  expect(stable(r.data), "local", "data.json");
  // A Codex call's arguments name the folder it ran in, on the test's
  // machine, with its separators, escaped twice.
  const at = (p: string) => JSON.stringify(JSON.stringify(p).slice(1, -1)).slice(1, -1);
  const literal = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const under = new RegExp(`${literal(at(tmp))}((?:${literal(at(path.sep))}[\\w.-]+)*)`, "g");
  const spans = r.spans!.replace(under, (_, rest: string) => "/tmp" + rest.split(at(path.sep)).join("/"));
  expect(spans.replaceAll(tmp, "/tmp"), "local", "host.jsonl");
  // Each host's spans name it, and its models' provider.
  const named = new Set(
    r
      .spans!.trim()
      .split("\n")
      .map((l) => JSON.parse(l).resourceSpans[0])
      .map((rs) => {
        const service = rs.resource.attributes.find((a: { key: string }) => a.key === "service.name").value.stringValue;
        const chat = rs.scopeSpans[0].spans.find((x: { name: string }) => x.name.startsWith("chat"));
        const provider = chat?.attributes.find((a: { key: string }) => a.key === "gen_ai.provider.name").value
          .stringValue;
        return `${service} ${provider ?? ""}`.trim();
      }),
  );
  assert.ok(named.has("claude-code anthropic") && named.has("codex openai"), [...named].join(", "));
  expect(r.log, "local", "build.log");
  const [packed, rest, policy] = unpack(r.page!);
  assert.equal(packed, r.data);
  assert.equal(rest, fs.readFileSync(path.join(ROOT, "dist", "template.html"), "utf8"));
  // The page runs its own script, and loads nothing from elsewhere.
  const script = /<script type="module">([^]*?)<\/script>/.exec(rest)![1];
  const hash = crypto.createHash("sha256").update(script).digest("base64");
  assert.equal(
    policy,
    `default-src 'none'; script-src 'sha256-${hash}'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'`,
  );
});

test("the forges add their pull requests, merge requests and releases", { skip: scripts }, () => {
  const r = run([], { config: FORGES });
  assert.equal(r.status, 0, r.log);
  expect(stable(r.data), "forges", "data.json");
  expect(r.log, "forges", "build.log");
});

test("a pull request no answer names is its session's by time, and says so", { skip: scripts }, () => {
  // The same machine, the address #7's gh pr create answered cut from it,
  // as a command's own pipe can, and its command as given; each transcript
  // last changed when it was.
  const cut = (name: string, command: string) => {
    const config = path.join(tmp, name),
      src = machine.CLAUDE_CONFIG_DIR;
    // Transcripts are read in the order they were made, which a copy on
    // Linux takes anew: each is copied in the order its own was made, else a
    // fork read before its session would own the records it copied.
    const born = (f: string) => fs.statSync(path.join(src, f)).birthtimeMs;
    for (const f of fs
      .readdirSync(src, { recursive: true, encoding: "utf8" })
      .filter((f) => fs.statSync(path.join(src, f)).isFile())
      .sort((x, y) => born(x) - born(y))) {
      fs.mkdirSync(path.dirname(path.join(config, f)), { recursive: true });
      fs.cpSync(path.join(src, f), path.join(config, f), { preserveTimestamps: true });
    }
    for (const f of fs.readdirSync(config, { recursive: true, encoding: "utf8" }))
      if (f.endsWith(".jsonl")) {
        const file = path.join(config, f),
          { atime, mtime } = fs.statSync(file);
        fs.writeFileSync(
          file,
          fs
            .readFileSync(file, "utf8")
            .replaceAll(
              JSON.stringify("https://github.com/example/shop/pull/7\n"),
              JSON.stringify("Warning: 1 change\n"),
            )
            .replaceAll(JSON.stringify("gh pr create --fill"), JSON.stringify(command)),
        );
        fs.utimesSync(file, atime, mtime);
      }
    return parse(run([], { config: FORGES, env: { CLAUDE_CONFIG_DIR: config } }).data);
  };
  const pr = (d: Data, n: number) => d.prs.find((p) => p.n === n && p.r === "example/shop")!;
  const named = parse(run([], { config: FORGES }).data);
  // The session is on main and #7 opened from prices: a gh pr create naming
  // no branch opens the one it is on, so not #7; naming prices, #7; naming
  // another repository, none of shop's.
  const onMain = cut("on-main", "gh pr create --fill"),
    headed = cut("headed", "gh pr create --fill --head prices"),
    elsewhere = cut("elsewhere", "gh pr create --fill --head prices -R example/tea");
  assert.deepEqual([pr(named, 7).by, pr(headed, 7).by], ["address", "time"]);
  assert.deepEqual([pr(headed, 7).s, pr(headed, 7).k], [pr(named, 7).s, pr(named, 7).k]);
  assert.deepEqual([pr(onMain, 7).by, pr(onMain, 7).s], [undefined, -1]);
  assert.deepEqual([pr(elsewhere, 7).by, pr(elsewhere, 7).s], [undefined, -1]);
  // gh after a here-document, or in a substitution, opens it all the same;
  // words in quotes open nothing.
  const afterText = cut("after-text", "cat > b.md <<'EOF'\nit's ready\nEOF\ngh pr create -F b.md --head prices"),
    substituted = cut("substituted", 'url="$(gh pr create --fill --head prices 2>&1 | tail -1)"'),
    quoted = cut("quoted", 'echo "gh pr create --fill --head prices"');
  assert.deepEqual([pr(afterText, 7).by, pr(substituted, 7).by, pr(quoted, 7).by], ["time", "time", undefined]);
  // The host's own record names #8, and no turn.
  assert.deepEqual([pr(named, 8).by, pr(named, 8).k], ["host", -1]);
});

test("--no-github leaves the forges out", () => {
  const r = run(["--no-github"], { config: FORGES });
  assert.equal(r.status, 0, r.log);
  assert.equal(stable(r.data), stable(run([]).data));
});

test("--reuse makes the page again from the last data, reading nothing else", () => {
  const first = run([]);
  fs.rmSync(path.join(first.dir, "timeline.html"));
  const again = run(["--reuse"], { dir: first.dir, env: { ...alone(path.join(tmp, "nowhere")), PATH: "" } });
  assert.equal(again.status, 0, again.log);
  assert.match(again.log, /^wrote timeline\.html \(… MB\)\n$/);
  assert.equal(unpack(again.page!)[0], first.data);
});

test("--reuse says what in the last data the page would read wrong, and writes the page all the same", async (t) => {
  const forges = () => parse(fs.readFileSync(path.join(EXPECTED, "forges", "data.json"), "utf8"));
  const reuse = (blob: string) => {
    const dir = fs.mkdtempSync(path.join(tmp, "folder-"));
    fs.writeFileSync(path.join(dir, ".data.json"), blob);
    return run(["--reuse"], { dir });
  };
  await t.test("a field the page reads wrong", () => {
    const data = forges();
    data.sessions[0].id = "no id";
    const r = reuse(JSON.stringify(data));
    assert.equal(r.status, 0, r.log);
    assert.equal(
      r.log,
      ".data.json is not what the page reads, which may show it wrong: run it without --reuse to build it again:\n" +
        "  sessions[0].id: expected a session id: letters, digits, _ and -\n" +
        "wrote timeline.html (… MB)\n",
    );
    assert.equal(unpack(r.page!)[0], JSON.stringify(data));
  });
  await t.test("text that is not a string, which the page shows empty", () => {
    const data = forges();
    Object.assign(data.details, { 1: 5 });
    const r = reuse(JSON.stringify(data));
    assert.equal(r.status, 0, r.log);
    assert.equal(
      r.log,
      ".data.json holds text that is not a string, which the page shows empty: run it without --reuse to build it again:\n" +
        "  details[1]: Invalid input: expected string, received number\n" +
        "wrote timeline.html (… MB)\n",
    );
    assert.equal(parse(unpack(r.page!)[0]).details[1], "");
  });
  await t.test("no JSON", () => {
    const r = reuse('{"v":2,');
    assert.equal(r.status, 1, r.log);
    assert.equal(r.log.trim(), ".data.json is not JSON: run it without --reuse");
    assert.equal(r.page, null);
  });
});

test("records holding what the transcripts never write are read as empty, and the page is written", () => {
  const config = path.join(tmp, "odd"),
    cwd = path.join(machine.HOME, "work", "lab"),
    sid = "0dd00000-0000-4000-8000-00000000000a";
  // A tool's input, a tool's name, a command, a model, a token count, a
  // folder, a branch, a title and times that are not what Claude Code writes.
  const s = session(sid, cwd)
    .prompt("2026-11-05T10:00:00.000Z", "Look at the odd records")
    .call("2026-11-05T10:00:05.000Z", "toolu_o01", "Skill", { skill: 5 })
    .result("2026-11-05T10:00:06.000Z", "toolu_o01", "Loaded")
    .call("2026-11-05T10:00:07.000Z", "toolu_o02", 7 as unknown as string, {})
    .result("2026-11-05T10:00:08.000Z", "toolu_o02", "Done")
    .call("2026-11-05T10:00:09.000Z", "toolu_o03", "Bash", { command: ["git", "commit"] })
    .result("2026-11-05T10:00:10.000Z", "toolu_o03", "[main 1234567] x")
    .say("2026-11-05T10:00:12.000Z", [text("Done.")], {
      model: 5 as unknown as string,
      usage: { input_tokens: "100", output_tokens: 20 },
    })
    .raw(
      {
        type: "user",
        uuid: "0dd00000-u9",
        sessionId: sid,
        timestamp: "2026-11-05T10:01:00.000Z",
        cwd: 5,
        gitBranch: 4,
        entrypoint: {},
        version: 3,
        message: { role: "user", content: "And another" },
      },
      { type: "custom-title", customTitle: 5, sessionId: sid },
      {
        type: "user",
        uuid: "0dd00000-u10",
        sessionId: sid,
        timestamp: "noon",
        message: { role: "user", content: "?" },
      },
      { type: "system", subtype: "api_error", uuid: "0dd00000-u11", sessionId: sid, timestamp: 12 },
      { type: "pr-link", sessionId: sid, prUrl: "https://github.com/example/shop/pull/7", timestamp: "later" },
    );
  write(path.join(config, "projects", "-x-work-lab", `${sid}.jsonl`), s.lines);
  const r = run([], { env: alone(config) });
  assert.equal(r.status, 0, r.log);
  assert.match(r.log, /^wrote timeline\.html \(… MB\)$/m);
  assert.doesNotMatch(r.log, /page reads|not a string/);
  const data = parse(r.data);
  assert.deepEqual(Object.keys(readData(data)), ["data"]);
  const call = (i: number) => [data.tools[data.calls[i * 8 + 5]], data.details[data.calls[i * 8 + 6]]];
  assert.deepEqual(
    [call(0), call(1)],
    [
      ["Skill", ""],
      ["?", ""],
    ],
  );
  assert.deepEqual(
    [data.sessions[0].title, data.prompts.map((p) => p.br), data.prompts[0].m, data.prompts[0].tk],
    ["", ["main", ""], "claude-opus-4-5-20251101", [0, 20, 0, 0, 4]],
  );
});

test("a subagent still at work when the next prompt comes counts in the turn that started it", () => {
  const config = path.join(tmp, "parallel"),
    cwd = path.join(machine.HOME, "work", "lab"),
    sid = "0dd00000-0000-4000-8000-00000000000b";
  const usage = (o: number) => ({ usage: { input_tokens: 0, output_tokens: o } });
  const s = session(sid, cwd)
    .prompt("2026-11-05T10:00:00.000Z", "Look long")
    .say(
      "2026-11-05T10:00:04.000Z",
      [{ type: "tool_use", id: "toolu_p01", name: "Agent", input: { description: "Long" } }],
      usage(100),
    )
    .result("2026-11-05T10:00:05.000Z", "toolu_p01", [text("Started.")], false, {
      toolUseResult: { status: "async_launched", agentId: "long" },
    })
    .prompt("2026-11-05T10:10:00.000Z", "Something else")
    .say("2026-11-05T10:10:04.000Z", [text("Sure.")], usage(10));
  const sub = session(sid, cwd, { tag: "s" })
    .prompt("2026-11-05T10:00:06.000Z", "Look long", { isSidechain: true })
    .say("2026-11-05T10:12:00.000Z", [text("Found.")], { ...usage(1000), sidechain: true });
  write(path.join(config, "projects", "-x-work-lab", `${sid}.jsonl`), s.lines);
  write(path.join(config, "projects", "-x-work-lab", sid, "subagents", "agent-long.jsonl"), sub.lines);
  const r = run([], { env: alone(config) });
  assert.equal(r.status, 0, r.log);
  const data = parse(r.data);
  assert.deepEqual(
    data.prompts.map((p) => [p.tk[1], p.tk[4], (p.sc ?? 0) > 0]),
    [
      [1100, 2, true],
      [10, 1, false],
    ],
  );
  // It made no call, and is a subagent all the same: its prompt, and its
  // request in the turn whose figures hold it.
  assert.deepEqual(data.agents, [[0, 0, "agent-long"]]);
  assert.deepEqual(data.callAgents, [0]);
  assert.deepEqual(
    data.agentPrompts.map((p) => [p.g, p.x]),
    [[0, "Look long"]],
  );
  assert.deepEqual(
    data.agentRequests!.map(([, g, j, , o, , , , k]) => [g, j, o, k]),
    [[0, 0, 1000, 0]],
  );
});

test("when GitLab does not answer, its last answer is taken again", { skip: scripts }, () => {
  const first = run([], { config: FORGES });
  const again = run([], { config: FORGES, dir: first.dir, env: { FIXTURE_GITLAB: "down" } });
  assert.equal(again.status, 0, again.log);
  assert.match(again.log, /^GitLab unreachable: the merge requests of \d{4}-\d\d-\d\d again$/m);
  assert.equal(stable(again.data), stable(first.data));
});

test("when GitLab does not answer, the answer a version before kept in the folder is taken", { skip: scripts }, () => {
  const first = run([], { config: FORGES });
  const kept = JSON.parse(
    fs.readFileSync(path.join(first.dir, ".cache", "coding-agent-timeline", "forges.json"), "utf8"),
  );
  const dir = fs.mkdtempSync(path.join(tmp, "folder-"));
  fs.writeFileSync(path.join(dir, ".gitlab.json"), JSON.stringify(Object.values(kept.gitlab)[0]));
  const again = run([], { config: FORGES, dir, env: { FIXTURE_GITLAB: "down" } });
  assert.equal(again.status, 0, again.log);
  assert.match(again.log, /^GitLab unreachable: the merge requests of \d{4}-\d\d-\d\d again$/m);
  assert.equal(stable(again.data), stable(first.data));
});

test("a second build asks GitHub only what can still change, and --refresh all again", { skip: scripts }, () => {
  const log = path.join(tmp, "forges-again.log");
  const asked = () =>
    fs
      .readFileSync(log, "utf8")
      .split("\n")
      .filter(Boolean)
      .map((l) => JSON.parse(l) as string[])
      .filter((a) => a[0] === "gh" && a[1] === "api" && a[2] === "graphql");
  const searches = (a: string[][]) => a.flatMap((x) => x.filter((f) => f.startsWith("q=")));
  const first = run([], { config: FORGES, env: { FIXTURE_LOG: log } });
  const once = asked().length;
  assert.ok(searches(asked()).length > 1);
  // Within fifteen minutes, nothing.
  const again = run([], { config: FORGES, dir: first.dir, env: { FIXTURE_LOG: log } });
  assert.equal(asked().length, once);
  assert.equal(stable(again.data), stable(first.data));
  // Later, one search of what was updated since, in place of the weeks
  // still open, and the releases.
  const file = path.join(first.dir, ".cache", "coding-agent-timeline", "forges.json");
  type Kept = {
    github: {
      searches: Record<string, { at: number; seen?: number; final: boolean }>;
      releases: Record<string, { at: number }>;
    };
  };
  const earlier = (hours: number) => {
    const all = JSON.parse(fs.readFileSync(file, "utf8")) as Kept;
    for (const x of Object.values(all.github.searches)) {
      x.at -= hours * 3600;
      if (x.seen) x.seen -= hours * 3600;
    }
    for (const x of Object.values(all.github.releases)) x.at -= hours * 3600;
    fs.writeFileSync(file, JSON.stringify(all));
    return all;
  };
  const all = earlier(1);
  const open = Object.values(all.github.searches).filter((x) => !x.final);
  assert.ok(open.length && open.length < Object.keys(all.github.searches).length);
  const later = run([], { config: FORGES, dir: first.dir, env: { FIXTURE_LOG: log } });
  const asked2 = asked().slice(once);
  // From an hour before the weeks were last known current.
  const from =
    Math.min(
      ...Object.entries(all.github.searches)
        .filter(([q]) => q.includes(".."))
        .map(([, x]) => x.seen!),
    ) - 3600;
  assert.deepEqual(searches(asked2), [
    `q=author:tester is:pr updated:>=${new Date(from * 1000).toISOString().slice(0, 19)}Z`,
  ]);
  assert.ok(asked2.some((a) => a.some((f) => f.includes("releases("))));
  assert.equal(stable(later.data), stable(first.data));
  // What changed on GitHub since, in a week still open and in one that
  // could change no more: the search of what was updated brings both, as
  // --refresh does.
  const changed = path.join(tmp, "forges-changed.json");
  const now = new Date().toISOString();
  const was = JSON.parse(fs.readFileSync(path.join(ROOT, "test", "fixture", "forges.json"), "utf8")) as {
    github: { prs: Record<string, unknown>[] };
  };
  fs.writeFileSync(
    changed,
    JSON.stringify({
      ...was,
      github: {
        ...was.github,
        prs: was.github.prs
          .map((p) =>
            p.number === 8
              ? { ...p, state: "MERGED", mergedAt: now, closedAt: now, updatedAt: now }
              : p.number === 3
                ? { ...p, title: "Sell coffee and tea", updatedAt: now }
                : p,
          )
          .concat([
            // A pull request new in a week kept, between the two it holds.
            {
              ...was.github.prs[0],
              id: "PR_kwDOshop009",
              number: 9,
              url: "https://github.com/example/shop/pull/9",
              createdAt: "2026-11-02T09:10:00Z",
              state: "OPEN",
              mergedAt: null,
              closedAt: null,
              title: "Add a basket",
              updatedAt: now,
            },
          ]),
      },
    }),
  );
  earlier(1);
  const before2 = asked().length;
  const updated = run([], { config: FORGES, dir: first.dir, env: { FIXTURE_LOG: log, FIXTURE_FORGES: changed } });
  const one = new Set(searches(asked().slice(before2)));
  assert.equal(one.size, 1);
  assert.match([...one][0], /updated:>=/);
  const whole = run(["--refresh"], { config: FORGES, env: { FIXTURE_FORGES: changed } });
  assert.equal(stable(updated.data), stable(whole.data));
  assert.notEqual(stable(updated.data), stable(first.data));
  // A repository GitHub does not show for a while keeps the releases kept.
  const hidden = path.join(tmp, "forges-no-releases.json");
  const forges = JSON.parse(fs.readFileSync(path.join(ROOT, "test", "fixture", "forges.json"), "utf8")) as {
    github: { releases: Record<string, unknown> };
  };
  fs.writeFileSync(hidden, JSON.stringify({ ...forges, github: { ...forges.github, releases: {} } }));
  const kept = JSON.parse(fs.readFileSync(file, "utf8")) as Kept;
  for (const x of Object.values(kept.github.releases)) x.at -= 3600;
  fs.writeFileSync(file, JSON.stringify(kept));
  const shown = run([], { config: FORGES, dir: first.dir, env: { FIXTURE_LOG: log, FIXTURE_FORGES: hidden } });
  assert.equal(stable(shown.data), stable(updated.data));
  // --refresh: every search again.
  const before = asked().length;
  const fresh = run(["--refresh"], { config: FORGES, dir: first.dir, env: { FIXTURE_LOG: log } });
  assert.equal(new Set(searches(asked().slice(before))).size, new Set(searches(asked().slice(0, once))).size);
  assert.equal(stable(fresh.data), stable(first.data));
});

test(
  "GitHub reads releases through the requested range and extends the cache for an earlier range",
  { skip: scripts },
  () => {
    const dir = fs.mkdtempSync(path.join(tmp, "release-range-"));
    const served = path.join(dir, "forges.json"),
      log = path.join(dir, "gh.log");
    const names = ["XDG_CACHE_HOME", "PATH", "FIXTURE_FORGES", "FIXTURE_LOG"];
    const was = Object.fromEntries(names.map((name) => [name, process.env[name]]));
    const fixture = JSON.parse(fs.readFileSync(path.join(ROOT, "test", "fixture", "forges.json"), "utf8")) as {
      github: { releases: Record<string, unknown[]> };
    };
    fixture.github.releases["example/shop"] = Array.from({ length: 23 }, (_, i) => {
      const date =
        i < 12
          ? `2026-11-${String(12 - i).padStart(2, "0")}`
          : new Date(Date.UTC(2026, 9, 43 - i)).toISOString().slice(0, 10);
      return {
        tag_name: `v${13 - i}`,
        published_at: `${date}T12:00:00Z`,
        html_url: `https://github.com/example/shop/releases/tag/v${13 - i}`,
        author: { login: "tester" },
      };
    });
    fs.writeFileSync(served, JSON.stringify(fixture));
    Object.assign(process.env, {
      XDG_CACHE_HOME: path.join(dir, "cache"),
      PATH: STUBS + path.delimiter + was.PATH,
      FIXTURE_FORGES: served,
      FIXTURE_LOG: log,
    });
    const asked = () =>
      fs
        .readFileSync(log, "utf8")
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line) as string[])
        .filter((args) => args[0] === "gh" && args.some((arg) => arg.includes("releases(first:10")));
    try {
      assert.equal(readGithub("2026-11-01", [], "tester")[1].length, 12);
      assert.equal(asked().length, 2);
      assert.ok(asked().every((args) => args.some((arg) => arg.includes("releases(first:10"))));
      assert.equal(readGithub("2026-11-01", [], "tester")[1].length, 12);
      assert.equal(asked().length, 2);
      assert.equal(readGithub("2026-10-01", [], "tester")[1].length, 23);
      assert.equal(asked().length, 5);
    } finally {
      for (const name of names)
        if (was[name] === undefined) delete process.env[name];
        else process.env[name] = was[name];
    }
  },
);

test(
  "the search of what was updated goes by GitHub's clock, and gives way to asking weeks whole",
  { skip: scripts },
  () => {
    const dir = fs.mkdtempSync(path.join(tmp, "updated-"));
    const log = path.join(dir, "gh.log"),
      file = path.join(dir, "coding-agent-timeline", "forges.json"),
      served = path.join(dir, "forges.json");
    const names = [
      "PATH",
      "XDG_CACHE_HOME",
      "FIXTURE_LOG",
      "FIXTURE_FORGES",
      "FIXTURE_GITHUB_SKEW",
      "FIXTURE_GITHUB_UPDATED",
    ];
    const was = Object.fromEntries(names.map((n) => [n, process.env[n]]));
    // GitHub's clock three hours behind this machine's.
    const skew = -3 * 3600;
    Object.assign(process.env, {
      PATH: STUBS + path.delimiter + was.PATH,
      XDG_CACHE_HOME: dir,
      FIXTURE_LOG: log,
      FIXTURE_FORGES: served,
      FIXTURE_GITHUB_SKEW: String(skew),
    });
    type Kept = { at: number; seen: number; whole: number; final: boolean; prs: { id: string; url: string }[] };
    type Pr = { id: string; number: number; url: string; state: string; repository: { nameWithOwner: string } };
    try {
      const fixture = JSON.parse(fs.readFileSync(path.join(ROOT, "test", "fixture", "forges.json"), "utf8")) as {
        github: { prs: Pr[] };
      };
      const serve = (change: (p: Pr) => Pr) =>
        fs.writeFileSync(
          served,
          JSON.stringify({ ...fixture, github: { ...fixture.github, prs: fixture.github.prs.map(change) } }),
        );
      const build = (refresh = false) => readGithub("2026-11-01", [], "tester", false, refresh)[0];
      // The searches asked since the last call.
      const asked = () => {
        const lines = fs.existsSync(log) ? fs.readFileSync(log, "utf8").split("\n").filter(Boolean) : [];
        fs.rmSync(log, { force: true });
        return lines.flatMap((l) =>
          (JSON.parse(l) as string[]).filter((f) => f.startsWith("q=")).map((f) => f.slice(2)),
        );
      };
      const kept = () =>
        (JSON.parse(fs.readFileSync(file, "utf8")) as { github: { searches: Record<string, Kept> } }).github.searches;
      const age = (s: number, whole = s) => {
        const all = JSON.parse(fs.readFileSync(file, "utf8")) as { github: { searches: Record<string, Kept> } };
        for (const k of Object.values(all.github.searches)) {
          k.at -= s;
          k.seen -= s;
          k.whole -= whole;
        }
        fs.writeFileSync(file, JSON.stringify(all));
      };
      const github = () => Date.now() / 1000 + skew;
      const week8 = () =>
        Object.keys(kept()).find((q) => {
          const m = /created:(\S+)\.\.(\S+)/.exec(q);
          return m && m[1] <= "2026-11-02" && "2026-11-02" <= m[2];
        })!;
      serve((p) => p);
      build();
      asked();
      // What GitHub's clock said is kept, not this machine's.
      for (const k of Object.values(kept())) assert.ok(Math.abs(k.seen - github()) < 60, `${k.seen} ${github()}`);
      // An hour later, #8 merged: one search from an hour before GitHub last
      // answered, and its week can change no more.
      age(3600);
      const from = Math.min(...Object.values(kept()).map((k) => k.seen)) - 3600;
      const t = new Date(github() * 1000).toISOString();
      serve((p) => (p.number === 8 ? { ...p, state: "MERGED", mergedAt: t, closedAt: t, updatedAt: t } : p));
      assert.equal(build().find((p) => p.number === 8)!.state, "MERGED");
      assert.deepEqual(asked(), [`author:tester is:pr updated:>=${new Date(from * 1000).toISOString().slice(0, 19)}Z`]);
      assert.equal(kept()[week8()].final, true);
      assert.ok(Math.abs(kept()[week8()].seen - github()) < 60);
      // Reopened in its repository, renamed: its copy replaced, not doubled.
      age(3600);
      serve((p) =>
        p.number === 8
          ? {
              ...p,
              url: "https://github.com/example/store/pull/8",
              repository: { nameWithOwner: "example/store" },
              updatedAt: new Date(github() * 1000).toISOString(),
            }
          : p,
      );
      build();
      assert.deepEqual(
        kept()
          [week8()].prs.filter((p) => p.id === "PR_kwDOshop008")
          .map((p) => p.url),
        ["https://github.com/example/store/pull/8"],
      );
      assert.equal(kept()[week8()].final, false);
      assert.deepEqual(build(), build(true));
      asked();
      // A week asked whole more than a week ago is asked whole again, open or
      // not, though the search of what was updated serves.
      age(3600, 8 * 86400);
      build();
      const all = Object.keys(kept());
      assert.deepEqual(new Set(asked().filter((q) => !q.includes("updated:"))), new Set(all));
      // More than 1000 updated: the open weeks asked whole.
      age(3600);
      process.env.FIXTURE_GITHUB_UPDATED = "1001";
      const open = Object.keys(kept()).filter((q) => !kept()[q].final);
      build();
      delete process.env.FIXTURE_GITHUB_UPDATED;
      const again = asked();
      assert.match(again[0], /updated:>=/);
      assert.deepEqual(new Set(again.slice(1)), new Set(open));
      // Kept more than a week: no search of what was updated, every week whole.
      age(8 * 86400);
      build();
      assert.deepEqual(new Set(asked()), new Set(all));
    } finally {
      for (const n of names)
        if (was[n] === undefined) delete process.env[n];
        else process.env[n] = was[n];
    }
  },
);

test("when GitLab refuses the connection, merge requests are skipped quickly", { skip: scripts }, async () => {
  const log = path.join(tmp, "gitlab-down.log");
  const server = net.createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const port = address.port;
  server.close();
  const start = Date.now();
  const r = run([], {
    config: { ...FORGES, gitlab: { host: `127.0.0.1:${port}` } },
    env: { FIXTURE_LOG: log, GLAB_API_PROTOCOL: "http", NO_PROXY: "127.0.0.1" },
  });
  assert.ok(Date.now() - start < 5000);
  assert.equal(r.status, 0, r.log);
  assert.match(r.log, /^GitLab unreachable \(could not connect to GitLab\): merge requests skipped$/m, r.log);
  assert.ok(
    fs
      .readFileSync(log, "utf8")
      .trim()
      .split("\n")
      .every((line) => !(JSON.parse(line) as string[]).at(-1)?.startsWith("merge_requests?")),
  );
  const data = parse(r.data);
  assert.deepEqual(
    data.prs.map((p) => `${p.r}#${p.n}`),
    ["example/shop#11", "example/shop#12", "example/shop#10", "example/shop#8", "example/shop#7", "example/tea#3"],
  );
  assert.deepEqual(
    data.releases.map((x) => x.g),
    ["v1.0"],
  );
});

test("a slow but reachable GitLab can still answer", { skip: scripts }, async () => {
  const server = net.createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const r = run([], {
    config: { ...FORGES, gitlab: { host: `127.0.0.1:${address.port}` } },
    env: { FIXTURE_GITLAB_DELAY: "1200", GLAB_API_PROTOCOL: "http", NO_PROXY: "127.0.0.1" },
  });
  await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  assert.equal(r.status, 0, r.log);
  assert.doesNotMatch(r.log, /^GitLab unreachable/m);
  assert.ok(parse(r.data).prs.some((pr) => pr.gl === 1));
});

test("GitLab reachability checks only the connection", async () => {
  const noProxy = process.env.NO_PROXY,
    noProxyLower = process.env.no_proxy;
  process.env.NO_PROXY = process.env.no_proxy = "127.0.0.1";
  const server = net.createServer();
  try {
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    assert.equal(gitlabConnects(`127.0.0.1:${address.port}`), true);
    await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
    assert.equal(gitlabConnects("127.0.0.1:1"), false);
  } finally {
    if (noProxy === undefined) delete process.env.NO_PROXY;
    else process.env.NO_PROXY = noProxy;
    if (noProxyLower === undefined) delete process.env.no_proxy;
    else process.env.no_proxy = noProxyLower;
  }
});

test("without gh, GitHub is left out", { skip: scripts }, () => {
  // A PATH with git and the fixture's glab, and no gh.
  const bin = fs.mkdtempSync(path.join(tmp, "bin-"));
  const git = process.env
    .PATH!.split(path.delimiter)
    .map((d) => path.join(d, "git"))
    .find((p) => fs.existsSync(p));
  fs.symlinkSync(git!, path.join(bin, "git"));
  fs.symlinkSync(path.join(STUBS, "glab"), path.join(bin, "glab"));
  fs.symlinkSync(process.execPath, path.join(bin, "node"));
  const r = run([], { config: FORGES, env: { PATH: bin } });
  assert.equal(r.status, 0, r.log);
  assert.match(r.log, /^gh is not installed: GitHub's pull requests and releases skipped$/m);
  assert.deepEqual(
    parse(r.data).prs.map((p) => `${p.r}!${p.n}`),
    ["sub/lab!3", "sub/lab!4"],
  );
});

test("a folder with no config.json takes git's own author", () => {
  const r = run([], {
    config: null,
    env: { GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "user.name", GIT_CONFIG_VALUE_0: "Test Author" },
  });
  assert.equal(r.status, 0, r.log);
  assert.deepEqual(parse(r.data).commits, parse(run([]).data).commits);
});

test("--since bounds the commits, before config.json's `since`", () => {
  const subjects = (r: RunResult) => parse(r.data).commits.map((c) => c[3]);
  assert.deepEqual(subjects(run([], { config: { ...LOCAL, since: "2026-11-03" } })), [
    "Note the quince season",
    "Load the parser",
    "Add the runner",
  ]);
  assert.deepEqual(subjects(run(["--since", "2026-11-04"], { config: { ...LOCAL, since: "2026-11-03" } })), [
    "Add the runner",
  ]);
});

test("what the CLI says when it cannot build", async (t) => {
  const cases: [args: string[], config: object | string, said: string | RegExp][] = [
    [["--since", "2026-13-01"], LOCAL, '--since is to be a day such as 2026-10-01, not "2026-13-01"'],
    [[], { ...LOCAL, since: "yesterday" }, 'config.json: `since` is to be a day such as 2026-10-01, not "yesterday"'],
    [["--reuse"], LOCAL, "no data to reuse yet: run it without --reuse first"],
    [[], "{ author: ", /^config\.json: .*JSON/],
    [[], "[1]", "config.json is to hold an object"],
    [[], { author: 3 }, "config.json: `author` is to be a string"],
    [
      [],
      { github: { user: "<your GitHub login>" } },
      "config.json: `github.user` still holds the example's <your GitHub login>: put yours, or remove it",
    ],
    [[], { ...LOCAL, plugins: ["nope"] }, 'config.json names the plugin "nope", and plugins/nope.ts does not exist'],
    [
      [],
      { ...LOCAL, plugins: ["../x"] },
      'config.json: the plugin "../x" is to be a plugin\'s file name in plugins/, such as "pharo"',
    ],
    [[], { ...LOCAL, plugins: ["pharo", "pharo"] }, 'config.json names the plugin "pharo" twice'],
    [
      ["report", "--session", "cccc", "--plugin", "pharo", "--plugin", "pharo"],
      LOCAL,
      '--plugin names the plugin "pharo" twice',
    ],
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
    const r = run([], { env: alone(path.join(tmp, "nowhere")) });
    assert.equal(r.status, 1);
    assert.equal(r.last, `no sessions in ${path.join(tmp, "nowhere", "projects")} or ${path.join(tmp, "no-codex")}`);
  });
  // A mistake in the arguments answers in one line; --help gives the usage.
  await t.test("an option it does not know", () => {
    const r = run(["--bogus"]);
    assert.equal(r.status, 2);
    assert.match(r.log, /^coding-agent-timeline: [^\n]*--bogus[^\n]*; --help says more\n$/);
  });
  await t.test("a filter it cannot read", () => {
    const r = run(["sessions", "--all", "--filter", "duration:>2x"]);
    assert.equal(r.status, 2);
    assert.match(r.log, /^coding-agent-timeline: [^\n]*write one such as duration:>2h; --help says more\n$/);
  });
  await t.test("--help", () => {
    const r = run(["--help"]);
    assert.equal(r.status, 0);
    assert.match(r.stdout, /^usage: coding-agent-timeline /);
    assert.match(r.stdout, /--no-github/);
    assert.equal(r.page, null);
  });
});

// --- A session's report ------------------------------------------------------

/** The data of the page `file` a run wrote. */
const evidenceFile = () => path.join(tmp, "machine", "evidence.json");
const reportData = (r: RunResult, file: string) => parse(unpack(fs.readFileSync(path.join(r.dir, file), "utf8"))[0]);

test("report lists the recent sessions, the last active first", () => {
  const r = run(["report"], { config: null });
  assert.equal(r.status, 0, r.log);
  expect(r.stdout, "report", "list.txt");
  assert.deepEqual(fs.readdirSync(r.dir), []);
});

test("a report holds one session, with each call's arguments and answer", () => {
  const r = run(["report", "--session", "cccc", "--plugin", "pharo", "--evidence", evidenceFile()], { config: null });
  assert.equal(r.status, 0, r.log);
  assert.deepEqual(fs.readdirSync(r.dir), ["report-cccc3333.html"]);
  const [packed, rest] = unpack(fs.readFileSync(path.join(r.dir, "report-cccc3333.html"), "utf8"));
  assert.equal(rest, fs.readFileSync(path.join(ROOT, "dist", "template.html"), "utf8"));
  expect(stable(packed), "report", "data.json");
  expect(r.log, "report", "build.log");
  const data = parse(packed);
  assert.deepEqual(
    data.sessions.map((s) => s.id),
    ["cccc3333"],
  );
  assert.equal(data.depth.args.length, data.calls.length / 8);
  assert.equal(data.depth.answers.length, data.calls.length / 8);
  assert.deepEqual([data.repos, data.commits, data.prs, data.releases], [[], [], [], []]);
});

test("a report takes config.json's plugins, unless --plugin names others", () => {
  const plugins = (r: RunResult) => Object.keys(reportData(r, "report-cccc3333.html").plugins);
  assert.deepEqual(plugins(run(["report", "--session", "cccc"])), ["pharo"]);
  assert.deepEqual(plugins(run(["report", "--session", "cccc"], { config: null })), []);
});

test("a fork's report holds its own records, not those it copied", () => {
  // B copied A's first records; F's copies name F, and their uuids are A's.
  const forks: [string, string[]][] = [
    ["bbbb2222", ["Fix the totals \ufffd", "Rename the list"]],
    ["ffff6666", ["Another way to list the prices"]],
  ];
  for (const [id, prompts] of forks) {
    const r = run(["report", "--session", id], { config: null });
    assert.equal(r.status, 0, r.log);
    const data = reportData(r, `report-${id}.html`);
    assert.deepEqual(
      data.sessions.map((s) => s.id),
      [id],
    );
    assert.deepEqual(
      data.prompts.map((p) => p.x),
      prompts,
    );
  }
});

test("an answer is what the call answered, failed, in parts or by a subagent", () => {
  const data = reportData(run(["report", "--session", "aaaa"], { config: null }), "report-aaaa1111.html");
  const answers = new Map(data.depth.args.map((a, i) => [JSON.stringify(a), data.depth.answers[i]]));
  assert.equal(answers.get(JSON.stringify({ command: "npm test" })), 'Exit code 1\nnpm error Missing script: "test"');
  assert.equal(
    answers.get(JSON.stringify({ description: "Look around", prompt: "Find the totals" })),
    "The totals are in prices.md.",
  );
  assert.equal(answers.get(JSON.stringify({ pattern: "total" })), "prices.md");
  assert.equal(answers.get(JSON.stringify({ url: "https://example.com/tea" })), null);
});

test("--session latest is the session last active, and --out names the page", () => {
  const r = run(["report", "--session", "latest", "--out", path.join("reports", "mine.html")], { config: null });
  assert.equal(r.status, 0, r.log);
  // Of any host: here a Codex fork.
  assert.deepEqual(
    reportData(r, path.join("reports", "mine.html")).sessions.map((s) => [s.id, s.host]),
    [["0000f0f0", "codex"]],
  );
});

test("a Codex thread's report holds its own records, named by its short id or the end of its id", () => {
  for (const spec of ["0000c0de", "codex:0000c0de", "codex:019a0000-0000-7000-8000-00000000c0de"]) {
    const r = run(["report", "--session", spec], { config: null });
    assert.equal(r.status, 0, r.log);
    const data = reportData(r, "report-0000c0de.html");
    assert.deepEqual(
      data.sessions.map((s) => [s.id, s.host]),
      [["0000c0de", "codex"]],
    );
    assert.ok(data.prompts.some((p) => p.x === "Now ask a helper to check the marmalade"));
    assert.equal(data.depth.args.length, data.calls.length / 8);
    // A call's id, which its reference names.
    assert.ok(data.callIds!.includes("call_spawn1"));
  }
  // The start of a Claude session's id is not the end of a Codex thread's.
  assert.equal(run(["report", "--session", "claude:0000c0de"], { config: null }).status, 1);
});

test("the page's path is a link that opens it, where the terminal shows links", () => {
  const r = run(["report", "--session", "cccc"], { config: null, env: { FORCE_HYPERLINK: "1" } });
  assert.equal(r.status, 0, r.log);
  const page = path.join(r.dir, "report-cccc3333.html");
  // The log as printed: the test's folder is in the path and in its URL.
  assert.ok(r.stderr.includes(`wrote \x1b]8;;${pathToFileURL(page).href}\x1b\\${page}\x1b]8;;\x1b\\ (`), r.stderr);
  assert.match(run(["report", "--session", "cccc"], { config: null }).last, /^wrote report-cccc3333\.html \(… MB\)$/);
});

test("--open opens the page written with the system's opener, or says it cannot", { skip: scripts }, async () => {
  const log = path.join(tmp, "opened.log"),
    [command] = opener("page.html");
  const report = run(["report", "--session", "cccc", "--open"], { config: null, env: { FIXTURE_LOG: log } });
  assert.equal(report.status, 0, report.log);
  const page = path.join(report.dir, "report-cccc3333.html");
  const opened = run(["open", page, "--open"], { config: null, env: { FIXTURE_LOG: log } });
  assert.equal(opened.status, 0, opened.log);
  // The opener runs on once the command is done: its lines come after.
  const lines = () => (fs.existsSync(log) ? fs.readFileSync(log, "utf8").split("\n").filter(Boolean) : []);
  for (let i = 0; i < 400 && lines().length < 2; i++) await new Promise((done) => setTimeout(done, 25));
  assert.deepEqual(
    lines()
      .map((l): string[] => JSON.parse(l))
      .sort(compare),
    [
      [command, page],
      [command, path.join(opened.dir, "opened-report-cccc3333.html")],
    ].sort(compare),
  );
  // Where no opener runs, the page is written all the same.
  const none = run(["report", "--session", "cccc", "--open"], {
    config: null,
    env: { PATH: fs.mkdtempSync(path.join(tmp, "no-opener-")) },
  });
  assert.equal(none.status, 0, none.log);
  assert.equal(none.last, `cannot open the page: ${command} did not start; open it in a browser`);
  assert.ok(fs.existsSync(path.join(none.dir, "report-cccc3333.html")));
});

test("the recent sessions and latest go by last activity, not by when a transcript last changed", () => {
  const config = path.join(tmp, "renamed"),
    cwd = path.join(machine.HOME, "work", "lab");
  const transcript = (sid: string) => path.join(config, "projects", "-x-work-lab", `${sid}.jsonl`);
  const active = "a1a1a1a1-0000-4000-8000-000000000001",
    renamed = "b2b2b2b2-0000-4000-8000-000000000002";
  write(transcript(active), session(active, cwd).prompt("2026-11-05T10:00:00.000Z", "Still at work").lines);
  write(transcript(renamed), session(renamed, cwd).prompt("2026-11-04T10:00:00.000Z", "Done yesterday").lines);
  // A transcript changes as its session writes to it, and the renamed one
  // again today, with no activity.
  fs.utimesSync(transcript(active), new Date("2026-11-05T10:00:00Z"), new Date("2026-11-05T10:00:00Z"));
  fs.utimesSync(transcript(renamed), new Date(), new Date());
  const env = alone(config);
  const list = run(["report"], { config: null, env });
  assert.equal(list.status, 0, list.log);
  assert.deepEqual(
    list.stdout
      .split("\n")
      .filter((l) => /^ {2}\w{8} /.test(l))
      .map((l) => l.trim().slice(0, 8)),
    ["a1a1a1a1", "b2b2b2b2"],
  );
  const latest = run(["report", "--session", "latest"], { config: null, env });
  assert.equal(latest.status, 0, latest.log);
  assert.deepEqual(fs.readdirSync(latest.dir), ["report-a1a1a1a1.html"]);
});

test(
  "a report on a session whose transcript cannot be read says why, and the list shows it",
  { skip: process.platform === "win32" || process.getuid?.() === 0 },
  () => {
    const config = path.join(tmp, "locked"),
      sid = "c3c3c3c3-0000-4000-8000-000000000003";
    const transcript = path.join(config, "projects", "-x-work-lab", `${sid}.jsonl`);
    write(transcript, session(sid, path.join(machine.HOME, "work", "lab")).prompt("2026-11-05T10:00:00Z", "Hi").lines);
    fs.chmodSync(transcript, 0);
    try {
      const env = alone(config);
      const report = run(["report", "--session", "c3c3"], { config: null, env });
      assert.equal(report.status, 1, report.log);
      assert.equal(report.last, `session ${sid} could not be read: EACCES`);
      const list = run(["report"], { config: null, env });
      assert.equal(list.status, 0, list.log);
      assert.match(list.stdout, /^ {2}c3c3c3c3 .* {2}could not be read: EACCES$/m);
    } finally {
      fs.chmodSync(transcript, 0o644);
    }
  },
);

test("--from and --to narrow a report to what ran between them, cut at its edges", () => {
  // The fixture's machine is in Paris: C ran from 15:00 to 15:32 there.
  const r = run(["report", "--session", "cccc", "--from", "15:01", "--to", "2026-11-03T15:10:30"], { config: null });
  assert.equal(r.status, 0, r.log);
  const data = reportData(r, "report-cccc3333.html");
  assert.deepEqual(data.span, [60, 630]);
  assert.deepEqual(
    data.sessions.map((s) => [s.a, s.b]),
    [[60, 630]],
  );
  assert.deepEqual(
    data.prompts.map((p) => [p.t, p.e, p.aa]),
    [[60, 630, undefined]],
  );
  assert.deepEqual(
    data.calls.filter((_, i) => i % 8 === 0),
    [60, 120, 180, 240, 600],
  );
  type Args = { code?: string; name?: string; classes?: string[]; class?: string };
  assert.deepEqual(
    (data.depth.args as Args[]).map((a) => a.code ?? a.name ?? a.classes?.[0] ?? a.class),
    ['| a | "sum" a := 3 + 4.\n a', "Parser", "ParserTest", "1 + 1", "lab-dev"],
  );
  assert.deepEqual(data.failMsgs, ["Error: MessageNotUnderstood: Parser>>tokens"]);
  assert.deepEqual([data.compactions, data.apiErrors], [[], []]);
  // The requests in range only, in its turn; the turn's totals count all.
  assert.ok(data.requests!.length > 0);
  for (const [t, , k] of data.requests!) assert.ok(t >= 60 && t <= 630 && k === 0, `${t}, ${k}`);
  assert.ok(data.requests!.length < data.prompts[0].tk[4]);
  assert.match(r.log, /^session cccc3333: 1 prompt, 5 tool calls, from 15:01 to 2026-11-03T15:10:30$/m);
});

test("--from alone or --to alone spans to the session's end, or from its start, with a margin", () => {
  const from = run(["report", "--session", "cccc", "--from", "15:01"], { config: null });
  assert.equal(from.status, 0, from.log);
  const data = reportData(from, "report-cccc3333.html");
  assert.deepEqual([data.sessions[0].a, data.sessions[0].b, data.span], [60, 1920, [60, 1980]]);
  const to = run(["report", "--session", "cccc", "--to", "2026-11-03T15:10:30"], { config: null });
  assert.equal(to.status, 0, to.log);
  assert.deepEqual(reportData(to, "report-cccc3333.html").span, [-60, 630]);
  // A report 0.2.0 and 0.3.0 made so holds no time for that end: open gives
  // it the same.
  const sent = path.join(tmp, "open-ended.html");
  data.span[1] = null as unknown as number;
  fs.writeFileSync(
    sent,
    `<script type="text/plain" id="data">${zlib.gzipSync(JSON.stringify(data)).toString("base64")}</script>`,
  );
  const o = run(["open", sent, "--out", "seen.html"], { config: null });
  assert.equal(o.status, 0, o.log);
  assert.deepEqual(parse(unpack(fs.readFileSync(path.join(o.dir, "seen.html"), "utf8"))[0]).span, [60, 1980]);
});

test("the main agent's compactions and the API's errors keep their numbers and codes, not their text", () => {
  const r = run([]);
  assert.equal(r.status, 0, r.log);
  const data = parse(r.data);
  // A's compaction, not its subagent's; C's, asked for; the Codex thread's,
  // which says no size. A's errors, its subagent's among them, and C's.
  assert.deepEqual(data.compactions, [
    [901, 0, 0, 168000],
    [105090, 5, 1, 120000],
    [169206, 3, 0, 0],
  ]);
  assert.deepEqual(data.apiErrors, [
    [43, 0, 1, 10, "ENOTFOUND"],
    [320, 0, 2, 10, "529"],
    [105630, 5, 1, 10, "ECONNRESET"],
  ]);
  assert.equal(r.data!.includes("The words of the compacted turn"), false);
  assert.equal(r.data!.includes("private host"), false);
  // A report narrowed to them keeps them.
  const w = run(["report", "--session", "cccc", "--from", "15:11", "--to", "15:21"], { config: null });
  assert.equal(w.status, 0, w.log);
  const report = reportData(w, "report-cccc3333.html");
  assert.deepEqual([report.compactions, report.apiErrors], [[[690, 0, 1, 120000]], [[1230, 0, 1, 10, "ECONNRESET"]]]);
});

test("each call says which subagent made it, and each subagent the call that started it", () => {
  const r = run([]);
  assert.equal(r.status, 0, r.log);
  const data = parse(r.data),
    call = (i: number, f: number) => data.calls[i * 8 + f];
  assert.equal(data.callAgents.length, data.calls.length / 8);
  // A's subagent, started by the Agent call whose answer names its transcript.
  assert.deepEqual(
    data.agents.map(([s, c]) => [data.sessions[s].id, data.tools[call(c, 5)], data.details[call(c, 6)]]),
    [
      ["aaaa1111", "Agent", "Look around"],
      ["0000c0de", "spawn_agent", "Check the marmalade"],
    ],
  );
  assert.deepEqual(
    data.callAgents.flatMap((a, i) => (a ? [[a - 1, data.tools[call(i, 5)]]] : [])),
    [
      [0, "Grep"],
      [1, "exec_command"],
    ],
  );
  // A subagent's calls are those flagged as a subagent's, and no others.
  data.callAgents.forEach((a, i) => assert.equal(Boolean(a), Boolean(call(i, 4) & 1)));
  // What it was told, and its answer: what it wrote after its last call.
  assert.deepEqual(
    data.agentPrompts.map(({ g, x, a, am }) => [g, x, a, am]),
    [
      [0, "Find the totals", "The totals are in prices.md.", undefined],
      [1, "Check the marmalade", "Marmalade is listed.", undefined],
    ],
  );
  // Its prompt is not the user's.
  assert.equal(
    data.prompts.some((p) => p.x === "Find the totals"),
    false,
  );
});

test("each request is on its own lane, in its turn, and they add up to their turns' totals", () => {
  const r = run([]);
  assert.equal(r.status, 0, r.log);
  const data = parse(r.data);
  const requests = data.requests ?? [],
    agentRequests = data.agentRequests ?? [];
  const all = [...requests, ...agentRequests];
  // Every request of a turn, the subagents' as well, once.
  assert.equal(
    all.length,
    data.prompts.reduce((n, p) => n + p.tk[4], 0),
  );
  // Their tokens of each kind: input, output, read from the cache, written to it.
  ([3, 4, 5, 6] as const).forEach((f, k) =>
    assert.equal(
      all.reduce((n, q) => n + q[f], 0),
      data.prompts.reduce((n, p) => n + (p.tk[k] ?? 0), 0),
    ),
  );
  // A turn costs its main agent's requests and its subagents'.
  data.prompts.forEach((p, i) => {
    const own = requests.filter((q) => q[2] === i).reduce((c, q) => c + (q[7] ?? 0), 0);
    assert.ok(Math.abs(own + (p.sc ?? 0) - p.c) < 0.002, `turn ${i}: ${own} + ${p.sc ?? 0} is not ${p.c}`);
  });
  // A main agent's request is in a turn of its session, after its prompt.
  for (const [t, s, k] of requests) {
    assert.equal(data.prompts[k].s, s);
    assert.ok(data.prompts[k].t <= t);
  }
  // A subagent's, in a prompt of its subagent.
  for (const [, g, j] of agentRequests) assert.equal(data.agentPrompts[j].g, g);
  assert.ok(agentRequests.length > 0);
  // In time order.
  for (const list of [requests, agentRequests]) list.forEach((q, i) => assert.ok(i === 0 || list[i - 1][0] <= q[0]));
});

test("a subagent's request is in the prompt sent before it, to the fraction of a second, as its context is", () => {
  const sid = "s1",
    t0 = 1_000_000;
  const read = {
    usage: new Map([["m1", [sid, t0 + 100.2, 10, 5, 0, 0, 0, 0, "claude-haiku-4-5-20251001", false, 0]]]),
    usageAgent: new Map([["m1", "a"]]),
    subPrompts: new Map([
      ["p1", { sid, agent: "a", t: t0 + 0.3 }],
      ["p2", { sid, agent: "a", t: t0 + 100.7 }],
    ]),
  };
  const { agentRequests } = requestsOf(
    read as never,
    { sidx: new Map([[sid, 0]]), t0, inWin: () => true } as never,
    { shownAt: () => -1, heldBy: () => -1 } as never,
    { agents: [[0, "a"]], aidx: new Map([[`${sid}\0a`, 0]]) } as never,
    [
      { g: 0, t: 0, x: "first", n: 1 },
      { g: 0, t: 100, x: "second", n: 2 },
    ],
  );
  assert.deepEqual(
    agentRequests.map(([t, g, j]) => [t, g, j]),
    [[100, 0, 0]],
  );
});

test("records named by their place in a thread are each their thread's, as a fork's and its parent's", () => {
  const r = run([]);
  assert.equal(r.status, 0, r.log);
  const data = parse(r.data);
  // The fork's first prompt and its parent's second have no id, at the same
  // place in their threads: each keeps its own.
  const said = (x: string) =>
    data.prompts.filter((p) => p.x.endsWith(x)).map((p) => [data.sessions[p.s].host, data.sessions[p.s].f != null]);
  assert.deepEqual(said("Try the jam in the lab"), [["codex", true]]);
  assert.deepEqual(said("Now ask a helper to check the marmalade"), [["codex", false]]);
  // And so do two web searches, which Codex gives no id.
  const searches = data.calls.filter((_, i) => i % 8 === 5).filter((t) => data.tools[t] === "web_search");
  assert.equal(searches.length, 2);
});

test("a question, a plan's approval and an offer wait for the user's answer; other calls do not", () => {
  assert.equal(waitsForUser("AskUserQuestion", { questions: [] }), true);
  assert.equal(waitsForUser("ExitPlanMode", {}), true);
  assert.equal(waitsForUser("mcp__ccd_directory__propose_branch", {}), true);
  assert.equal(waitsForUser("mcp__ccd_session__start_session", { initiation: "offer", title: "x" }), true);
  assert.equal(waitsForUser("mcp__ccd_session__start_session", { initiation: "user_asked" }), false);
  assert.equal(waitsForUser("Bash", { command: "read answer" }), false);
  // Codex's question.
  assert.equal(waitsForUser("request_user_input", { questions: [{ question: "Which?" }] }), true);
});

test("Codex's agent tools are of the agents' kind, and say what they tell or ask", () => {
  for (const name of ["spawn_agent", "send_input", "resume_agent", "wait_agent", "close_agent"])
    assert.equal(KINDS[kindOf(name)].n, KINDS[kindOf("Agent")].n, name);
  const { detailOf } = callReader([]);
  assert.equal(detailOf("spawn_agent", { message: "Check the marmalade" }), "Check the marmalade");
  assert.equal(detailOf("spawn_agent", { items: [{ type: "text", text: "Check the quince" }] }), "Check the quince");
  assert.equal(detailOf("request_user_input", { questions: [{ id: "q", question: "Which jam?" }] }), "Which jam?");
});

test("an API error's reason is its HTTP status or its connection's code, never its message", () => {
  assert.equal(errorReason({ status: 529, message: "Overloaded" }), "529");
  assert.equal(errorReason({ connection: { code: "ECONNRESET", message: "socket closed" } }), "ECONNRESET");
  assert.equal(errorReason({ connection: { code: "a code with words" } }), "error");
  assert.equal(errorReason({ status: 42 }), "error");
  assert.equal(errorReason("Connection error."), "error");
  assert.equal(errorReason(null), "error");
});

test("--keep leaves the other parts out of a report, and the page says which", () => {
  const keep = (parts: string): [Data, string] => {
    const r = run(["report", "--session", "cccc", "--keep", parts], { config: null });
    assert.equal(r.status, 0, r.log);
    return [reportData(r, "report-cccc3333.html"), r.log];
  };
  const [some, log] = keep("details, FAILS");
  assert.deepEqual(some.left, ["prompts", "answers", "titles", "branches", "depth"]);
  assert.deepEqual(
    some.prompts.map((p) => [p.x, p.a, p.br]),
    [["", undefined, ""]],
  );
  assert.deepEqual(
    some.sessions.map((s) => s.title),
    ["Session cccc3333"],
  );
  assert.equal(some.depth, undefined);
  assert.equal(some.details[1], "lab-dev");
  assert.equal(some.failMsgs[0], "Error: MessageNotUnderstood: Parser>>tokens");
  assert.match(log, /^kept: the calls, details, fails; left out: prompts, answers, titles, branches, depth$/m);
  const [none] = keep("none");
  assert.deepEqual(none.left, ["prompts", "answers", "titles", "branches", "details", "fails", "depth"]);
  assert.ok([...none.details, ...none.failPats, ...none.failMsgs].every((x) => x === ""));
  assert.equal(none.calls.length, some.calls.length);
  const [all] = keep("all");
  assert.deepEqual(all.left, []);
  assert.equal(all.depth.args.length, all.calls.length / 8);
});

test("a report holds the evidence it is given, its logs only when kept", () => {
  const report = (keep: string) => {
    const r = run(["report", "--session", "cccc", "--evidence", evidenceFile(), "--keep", keep], { config: null });
    assert.equal(r.status, 0, r.log);
    return reportData(r, "report-cccc3333.html");
  };
  const titles = (data: Data) => data.evidence.map((x) => [x.source ?? "", x.title]);
  const facts = report("details");
  assert.deepEqual(titles(facts), [
    ["", "This machine"],
    ["lab-tools", "Versions"],
  ]);
  assert.deepEqual(facts.evidence[1].facts![1], ["Image", "~/.lab/images/dev/dev.image"]);
  assert.ok(facts.left.includes("logs"));
  assert.deepEqual(titles(report("logs")), [
    ["", "This machine"],
    ["lab-tools", "Versions"],
    ["lab-tools", "Debug log"],
  ]);
});

test("a tool makes its own report command, its evidence read for the session's range", async () => {
  assert.deepEqual(Object.keys(await import("@evref-bl/coding-agent-timeline")), ["report"]);
  const bin = path.join(tmp, "lab-report.mjs");
  fs.writeFileSync(
    bin,
    `import { report } from ${JSON.stringify(pathToFileURL(path.join(ROOT, "lib", "index.ts")).href)};
process.exitCode = await report(process.argv.slice(2), { command: "lab report", plugins: "pharo", evidence: [
  ({ cwd, start, end, resources }) => ({ source: "lab-tools", sections: [{ title: "Range", facts: [["Folder", cwd],
    ["From", new Date(start * 1000).toISOString()], ["To", new Date(end * 1000).toISOString()], ["Runs", 2],
    ["Images", JSON.stringify(resources)]] }] }),
  () => { throw new Error("the lab is closed\\nand more"); },
  [() => ({ source: "lab-tools", sections: [{ title: "Broken", facts: "none", text: "a log" }] })],
  null,
  () => { throw Object.create(null); },
  { source: "lab-tools", title: "Secrets", facts: [["API_KEY", "q8Zr2Lm9Xw4Tp7VnB3kC"], ["password", "hunter2xyz"]],
    sections: [{ source: "lab-db", title: "Database", facts: [["Engine", "sqlite"]] }] },
] });\n`,
  );
  // In a folder whose config.json is another tool's.
  const r = run(["--session", "cccc", "--from", "15:01", "--to", "15:10", "--keep", "none"], {
    config: '{"since": "last week"}',
    bin,
  });
  assert.equal(r.status, 0, r.log);
  const data = reportData(r, "report-cccc3333.html");
  assert.deepEqual(Object.keys(data.plugins), ["pharo"]);
  assert.deepEqual(data.evidence.slice(1), [
    {
      source: "lab-tools",
      title: "Range",
      facts: [
        ["Folder", path.join("~", "work", "lab")],
        ["From", "2026-11-03T14:01:00.000Z"],
        ["To", "2026-11-03T14:10:00.000Z"],
        ["Runs", "2"],
        ["Images", '{"pharo":{"images":["lab-dev"]}}'],
      ],
    },
    { title: "Evidence", facts: [["Not read", "the lab is closed"]] },
    {
      source: "lab-tools",
      title: "Evidence",
      facts: [
        [
          "Not read",
          "evidence is to be {source, sections}, each section {title, facts: [[label, value]]} or {title, text}",
        ],
      ],
    },
    { title: "Evidence", facts: [["Not read", "it threw what says nothing"]] },
    // A value whose label names a secret is blanked; a section keeps its own source.
    {
      source: "lab-tools",
      title: "Secrets",
      facts: [
        ["API_KEY", "[redacted secret]"],
        ["password", "[redacted secret]"],
      ],
    },
    { source: "lab-db", title: "Database", facts: [["Engine", "sqlite"]] },
  ]);
  assert.match(r.log, /^evidence not read from lab-tools: evidence is to be/m);
  assert.deepEqual(
    data.left,
    ["prompts", "answers", "titles", "branches", "details", "fails", "depth"],
    "no logs were given",
  );
  assert.match(r.log, /^evidence from lab-tools: Range$/m);

  assert.match(run(["--help"], { config: null, bin }).stdout, /\(default: pharo\)/);
  const list = run([], { config: null, bin });
  assert.match(list.stdout, /^Build one's report: lab report --session <id>$/m);
  const wrong = run(["--since", "2026-11-01"], { config: null, bin });
  assert.equal(wrong.status, 2);
  assert.match(wrong.log, /^lab report: no option --since; --help says more$/m);
});

test("a tool names the folder its reports go to, made if missing, and --out still names the page", () => {
  const bin = path.join(tmp, "lab-folder.mjs"),
    folder = path.join(tmp, "lab-reports", "new");
  fs.writeFileSync(
    bin,
    `import { report } from ${JSON.stringify(pathToFileURL(path.join(ROOT, "lib", "index.ts")).href)};
process.exitCode = await report(process.argv.slice(2), { command: "lab report", folder: process.env.LAB_REPORTS });\n`,
  );
  const env = { LAB_REPORTS: folder };
  const r = run(["--session", "cccc", "--keep", "none"], { config: null, bin, env });
  assert.equal(r.status, 0, r.log);
  assert.deepEqual(fs.readdirSync(r.dir), []);
  assert.deepEqual(fs.readdirSync(folder), ["report-cccc3333.html"]);
  assert.equal(r.last, `wrote ${path.join(folder, "report-cccc3333.html")} (… MB)`);
  const out = run(["--session", "cccc", "--keep", "none", "--out", "mine.html"], { config: null, bin, env });
  assert.equal(out.status, 0, out.log);
  assert.deepEqual(fs.readdirSync(out.dir), ["mine.html"]);
  assert.deepEqual(fs.readdirSync(folder), ["report-cccc3333.html"]);
  // Without it, the current folder, as before.
  const here = run(["--session", "cccc", "--keep", "none"], { config: null, bin });
  assert.equal(here.status, 0, here.log);
  assert.deepEqual(fs.readdirSync(here.dir), ["report-cccc3333.html"]);
  assert.ok(
    run(["--help"], { config: null, bin, env })
      .stdout.replace(/\s+/g, " ")
      .includes(`as report-<id>.html in ${folder}.`),
  );
});

test("a report blanks secrets and emails, and writes the home folder ~", () => {
  const config = path.join(tmp, "secrets"),
    cwd = path.join(machine.HOME, "work", "lab"),
    env = path.join(cwd, ".env");
  const sid = "eeee9999-0000-4000-8000-000000000009",
    token = "ghp_" + "a1B2c3D4e5F6".repeat(3);
  const s = session(sid, cwd)
    .prompt("2026-11-05T10:00:00.000Z", `Push with ${token}, then mail jane.doe@example.org`)
    .call("2026-11-05T10:00:05.000Z", "toolu_s01", "Bash", { command: `cat ${env}` })
    .result("2026-11-05T10:00:06.000Z", "toolu_s01", `GITHUB_TOKEN=${token}\nDB_PASSWORD=hunter22`)
    .say("2026-11-05T10:00:10.000Z", [text(`Read ${env}.`)]);
  write(path.join(config, "projects", "-x-work-lab", `${sid}.jsonl`), s.lines);
  const r = run(["report", "--session", "latest"], { config: null, env: alone(config) });
  assert.equal(r.status, 0, r.log);
  const packed = unpack(fs.readFileSync(path.join(r.dir, "report-eeee9999.html"), "utf8"))[0];
  for (const secret of [token, "jane.doe@", "hunter22", machine.HOME, JSON.stringify(machine.HOME).slice(1, -1)])
    assert.ok(!packed.includes(secret), secret);
  const data = parse(packed),
    home = env.replace(machine.HOME, "~");
  assert.deepEqual(
    data.prompts.map((p) => [p.x, p.a]),
    [["Push with [redacted secret], then mail [redacted email]", `Read ${home}.`]],
  );
  assert.deepEqual(data.details, ["", `cat ${home}`]);
  assert.deepEqual(data.depth, {
    args: [{ command: `cat ${home}` }],
    answers: ["GITHUB_TOKEN=[redacted secret]\nDB_PASSWORD=[redacted secret]"],
  });
  assert.match(r.log, /^blanked: 4 strings shaped like a secret, an email or a name; the home folder reads ~$/m);
});

test("report says it cannot write the page where --out names a folder, or a file as one", () => {
  for (const out of [".", path.join(ROOT, "package.json", "report.html")]) {
    const r = run(["report", "--session", "cccc", "--out", out], { config: null });
    assert.equal(r.status, 1, r.log);
    assert.match(r.last, /^cannot write the page: /);
  }
});

test("report reads an evidence file in UTF-16, as Windows PowerShell 5.1 redirects it", () => {
  const file = path.join(tmp, "evidence-utf16.json");
  fs.writeFileSync(
    file,
    Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(fs.readFileSync(evidenceFile(), "utf8"), "utf16le")]),
  );
  const r = run(["report", "--session", "cccc", "--evidence", file], { config: null });
  assert.equal(r.status, 0, r.log);
  assert.deepEqual(
    reportData(r, "report-cccc3333.html")
      .evidence.slice(1)
      .map((x) => x.title),
    ["Versions", "Debug log"],
  );
});

test("open writes a page someone sent into this version's, reading only its data", () => {
  const r = run(["report", "--session", "cccc"], { config: null });
  const file = path.join(r.dir, "report-cccc3333.html"),
    sent = fs.readFileSync(file, "utf8");
  // What a sender may have changed in it: a script of their own, and a
  // policy that lets it run.
  fs.writeFileSync(
    file,
    sent
      .replace("<title>", '<script>alert("sent")</script><title>')
      .replace(/script-src [^;]*;/, "script-src 'unsafe-inline';"),
  );
  const o = run(["open", "report-cccc3333.html"], { config: null, dir: r.dir });
  assert.equal(o.status, 0, o.log);
  assert.equal(o.last, "wrote opened-report-cccc3333.html (… MB)");
  assert.equal(fs.readFileSync(path.join(r.dir, "opened-report-cccc3333.html"), "utf8"), sent);
  const out = run(["open", file, "--out", "seen.html"], { config: null });
  assert.equal(out.status, 0, out.log);
  assert.deepEqual(fs.readdirSync(out.dir), ["seen.html"]);
});

test("what open says of a file that is not a page of the timeline", async (t) => {
  const page = (blob: string) =>
    `<script type="text/plain" id="data">${zlib.gzipSync(blob).toString("base64")}</script>`;
  const files = {
    notes: "<p>notes</p>",
    older: page('{"v":1}'),
    two: page('{"v":2}') + page('{"v":2}'),
    list: page("[2]"),
  };
  for (const [name, html] of Object.entries(files)) fs.writeFileSync(path.join(tmp, `${name}.html`), html);
  const at = (name: string) => path.join(tmp, `${name}.html`);
  const cases: [args: string[], status: number, said: string][] = [
    [["open"], 2, "coding-agent-timeline: open takes the page to open, one file; --help says more"],
    [
      ["open", "a.html", "b.html"],
      2,
      "coding-agent-timeline: open takes the page to open, one file, not 2; --help says more",
    ],
    [["open", "a.html", "--session", "cccc"], 2, "coding-agent-timeline: --session is not open's; --help says more"],
    [["open", "nothing.html"], 1, "nothing.html: no such file"],
    [["open", at("notes")], 1, `${at("notes")} is not a page of the timeline`],
    [["open", at("two")], 1, `${at("two")} is not a page of the timeline`],
    [["open", at("list")], 1, `${at("list")} is not a page of the timeline`],
    [["open", at("older")], 1, `${at("older")} is from another version of the timeline, whose data is v1, not v2`],
  ];
  for (const [args, status, said] of cases) {
    await t.test(said, () => {
      const r = run(args, { config: null });
      assert.equal(r.status, status, r.log);
      assert.equal(r.last, said);
      assert.deepEqual(fs.readdirSync(r.dir), []);
    });
  }
});

test("open refuses a page whose data the page would read wrong, naming the field", async (t) => {
  // What a sender may put in a page: markup where the build writes numbers,
  // hashes, keys and ids, an index out of its list, a link that runs code.
  const MARK = '<b class="injected">x</b>';
  const cases: [what: string, change: (d: Data) => void, field: string][] = [
    ["a count as a string", (d) => Object.assign(d.prs[0], { ad: MARK }), "prs[0].ad"],
    ["a hash with markup", (d) => (d.commits[0][2] = MARK), "commits[0][2]"],
    ["an index out of its list", (d) => (d.calls[3] = d.sessions.length), "calls[3]"],
    ["a request's turn out of its list", (d) => (d.requests![0][2] = d.prompts.length), "requests[0][2]"],
    [
      "a subagent's request's prompt out of its list",
      (d) => (d.agentRequests![0][2] = d.agentPrompts.length),
      "agentRequests[0][2]",
    ],
    [
      "a resource key that is no word",
      (d) => (d.plugins.pharo.resources[0].key = `"${MARK}`),
      "plugins.pharo.resources[0].key",
    ],
    ["a session id that is no id", (d) => (d.sessions[0].id = "aaaa1111; touch pwned"), "sessions[0].id"],
    ["a javascript: URL", (d) => (d.prs[0].u = "javascript:alert(1)"), "prs[0].u"],
    // What would hang the page or throw: a fork's sessions in a loop, a time
    // past what it can draw.
    ["a session forked from itself", (d) => (d.sessions[1].f = 1), "sessions[1].f"],
    ["sessions forked from each other", (d) => [(d.sessions[0].f = 1), (d.sessions[1].f = 0)], "sessions[0].f"],
    ["a time a million years before", (d) => (d.sessions[0].a = -1e12), "sessions[0].a"],
    ["a t0 past the dates a page shows", (d) => (d.t0 = 9007199254740000), "t0"],
  ];
  for (const [what, change, field] of cases) {
    await t.test(what, () => {
      const data = parse(fs.readFileSync(path.join(EXPECTED, "forges", "data.json"), "utf8"));
      change(data);
      const file = path.join(tmp, "sent.html");
      fs.writeFileSync(
        file,
        `<script type="text/plain" id="data">${zlib.gzipSync(JSON.stringify(data)).toString("base64")}</script>`,
      );
      const r = run(["open", file], { config: null });
      assert.equal(r.status, 1, r.log);
      const [said, first, ...rest] = r.log.trim().split("\n");
      assert.equal(said, `${file} is not opened: its data is not what the page reads:`);
      assert.ok(first.startsWith(`  ${field}: `) && first.includes("expected"), first);
      assert.deepEqual(rest, []);
      assert.deepEqual(fs.readdirSync(r.dir), []);
    });
  }
});

test("open writes what it read, and only that: no field the contract does not name, text as text", () => {
  const forges = () => parse(fs.readFileSync(path.join(EXPECTED, "forges", "data.json"), "utf8"));
  const sent = forges();
  Object.assign(sent.sessions[0], { title: 5 });
  // Read as JSON, a __proto__ key is a plugin like any other, which the
  // page would draw.
  const blob = JSON.stringify(sent)
    .replace('"plugins":{', '"plugins":{"__proto__":{"label":"x","kinds":[{"n":"x"}],"resources":"none"},')
    .replace('"sessions":[{', '"sessions":[{"extra":1,');
  const file = path.join(tmp, "proto.html");
  fs.writeFileSync(file, `<script type="text/plain" id="data">${zlib.gzipSync(blob).toString("base64")}</script>`);
  const r = run(["open", file, "--out", "seen.html"], { config: null });
  assert.equal(r.status, 0, r.log);
  assert.equal(
    r.log,
    `${file} holds text that is not a string, which the page shows empty:\n` +
      "  sessions[0].title: Invalid input: expected string, received number\n" +
      "wrote seen.html (… MB)\n",
  );
  const opened = unpack(fs.readFileSync(path.join(r.dir, "seen.html"), "utf8"))[0];
  assert.equal(opened.includes("__proto__"), false);
  assert.equal(opened.includes('"extra"'), false);
  const expected = forges();
  expected.sessions[0].title = "";
  assert.deepEqual(parse(opened), expected);
});

test("what report says when it cannot build", async (t) => {
  const cases: [args: string[], status: number, said: string][] = [
    [
      ["report", "--session", "zz"],
      1,
      'no session\'s id starts with "zz": run report without --session to list the recent ones',
    ],
    [
      ["report", "--session", "a"],
      1,
      'several sessions\' ids start with "a": claude:abcd7777-0000-4000-8000-000000000007, claude:aaaa1111-0000-4000-8000-000000000001',
    ],
    [["report", "--since", "2026-11-01"], 2, "coding-agent-timeline: --since is not report's; --help says more"],
    [
      ["--session", "cccc"],
      2,
      "coding-agent-timeline: --session is not an option of the timeline; report takes it; --help says more",
    ],
    [["report", "more"], 2, 'coding-agent-timeline: no command "more"; --help says more'],
    [["reports"], 2, 'coding-agent-timeline: no command "reports"; --help says more'],
    [
      ["report", "--session", "cccc", "--from", "25:00"],
      1,
      '--from is to be a time such as 14:05 or 2026-11-03T14:05, not "25:00"',
    ],
    [
      ["report", "--session", "cccc", "--from", "15:10", "--to", "15:05"],
      1,
      "--to is to come after --from: 15:05 is not after 15:10",
    ],
    [
      ["report", "--session", "cccc", "--from", "15:33"],
      1,
      "session cccc3333 holds no prompt or call between 15:33 and its end",
    ],
    [
      ["report", "--keep", "details"],
      2,
      "coding-agent-timeline: --keep needs --session, which names the session to report; --help says more",
    ],
    [
      ["report", "--session", "cccc", "--keep", "secrets"],
      2,
      'coding-agent-timeline: --keep takes prompts, answers, titles, branches, details, fails, depth, logs, all or none, not "secrets"; --help says more',
    ],
    [
      ["--keep", "all"],
      2,
      "coding-agent-timeline: --keep is not an option of the timeline; report takes it; --help says more",
    ],
    [
      ["report", "--session", "cccc", "--evidence", path.join(ROOT, "package.json")],
      1,
      `--evidence ${path.join(ROOT, "package.json")}: evidence is to be {source, sections}, each section {title, facts: [[label, value]]} or {title, text}`,
    ],
  ];
  for (const [args, status, said] of cases) {
    await t.test(said, () => {
      const r = run(args, { config: null });
      assert.equal(r.status, status, r.log);
      assert.equal(r.last, said);
      assert.deepEqual(fs.readdirSync(r.dir), []);
    });
  }
  await t.test("no sessions", () => {
    const r = run(["report", "--session", "latest"], {
      config: null,
      env: alone(path.join(tmp, "nowhere")),
    });
    assert.equal(r.status, 1);
    assert.equal(r.last, `no sessions in ${path.join(tmp, "nowhere", "projects")} or ${path.join(tmp, "no-codex")}`);
  });
});

/** page's answer, run in a new folder with no config.json, and the data of
 * the page it wrote. */
function pageOf(args: string[], env: Record<string, string> = {}) {
  const cache = path.join(tmp, "cache");
  const r = run(["page", ...args], { config: null, env: { XDG_CACHE_HOME: cache, ...env } });
  assert.equal(r.status, 0, r.stderr);
  const answer = JSON.parse(r.stdout);
  const data = parse(unpack(fs.readFileSync(answer.page, "utf8"))[0]);
  // What the page reads: each index names what is there.
  assert.deepEqual(readData(data).problems, undefined);
  return { r, cache, answer, data };
}

const SESSION_A = "aaaa1111-0000-4000-8000-000000000001",
  SESSION_B = "bbbb2222-0000-4000-8000-000000000002";

test(
  "page writes the sessions in scope outside the folder, opening on them, and answers where",
  { skip: scripts },
  () => {
    const { r, cache, answer, data } = pageOf(["--session", `claude:${SESSION_B}`]);
    // Quiet but for its answer, and nothing in the folder: the page holds prompts.
    assert.equal(r.stderr, "");
    assert.deepEqual(fs.readdirSync(r.dir), []);
    assert.equal(path.dirname(answer.page), path.join(cache, "coding-agent-timeline", "pages"));
    assert.match(path.basename(answer.page), /^session-[0-9a-f]{10}\.html$/);
    assert.equal(answer.open, pathToFileURL(answer.page).href);
    // From the session's first record to its last, a minute wider each side.
    assert.deepEqual(
      [answer.from, answer.to, answer.sessions, answer.turns, answer.calls],
      ["2026-11-02T11:29:00+01:00", "2026-11-02T12:41:20+01:00", 1, 2, 2],
    );
    assert.deepEqual(
      data.sessions.map((s) => s.uid),
      [SESSION_B],
    );
    // It opens on the window, as an export does, and keeps its markers by its scope.
    assert.deepEqual(data.span, [
      Date.parse("2026-11-02T11:29:00+01:00") / 1000 - data.t0,
      Date.parse("2026-11-02T12:41:20+01:00") / 1000 - data.t0,
    ]);
    // Its calls' ids, which the agent's references name; the prices of its
    // own models, not those of the folder's other sessions.
    assert.equal(data.callIds!.filter(Boolean).length, 2);
    assert.deepEqual(
      data.prices.rows.map((row) => row[0]),
      ["claude-opus-4"],
    );
    assert.equal(data.id, `page-${path.basename(answer.page).slice(8, 18)}`);
    assert.equal(data.init, undefined);
    // Built again, it is the same page; another scope makes another.
    assert.equal(pageOf(["--session", `claude:${SESSION_B}`]).answer.page, answer.page);
    assert.notEqual(pageOf(["--session", `claude:${SESSION_A}`]).answer.page, answer.page);
  },
);

test("page cuts the sessions to the window and marks what --mark names", { skip: scripts }, () => {
  const mark = `claude:${SESSION_A}/toolu_a04`;
  const { r, answer, data } = pageOf([
    "--all",
    "--since",
    "2026-11-02T10:00",
    "--until",
    "2026-11-02T10:03",
    "--mark",
    mark,
    "--out",
    "found.html",
  ]);
  assert.equal(answer.page, path.join(r.dir, "found.html"));
  // The address marks it too, so that a page its reader opened already marks
  // it anew.
  assert.equal(answer.open, `${pathToFileURL(answer.page).href}#mark=${encodeURIComponent(mark)}`);
  assert.deepEqual(
    [answer.from, answer.to, answer.sessions, answer.turns, answer.calls],
    ["2026-11-02T10:00:00+01:00", "2026-11-02T10:03:00+01:00", 1, 1, 6],
  );
  assert.deepEqual(
    data.sessions.map((s) => s.uid),
    [SESSION_A],
  );
  assert.equal(data.prompts.length, 1);
  assert.deepEqual(data.init, { markRefs: [mark] });
  assert.ok(data.callIds!.includes("toolu_a04"));
  // A commit is tied to its turn among those the window keeps, after the
  // turns it leaves out; a Codex thread's, by its shell call, too.
  const cut = pageOf(["--project", "shop", "--since", "2026-11-02T10:10"]).data;
  assert.deepEqual(
    cut.commits.filter((c) => c[5] >= 0).map((c) => [c[0], cut.prompts[c[5]].t, cut.sessions[c[4]].host ?? "claude"]),
    [
      [5405, 5400, "claude"],
      [7200, 9540, "claude"],
      [86470, 86460, "codex"],
    ],
  );
});

test("page --repo holds the sessions that worked on its pull requests, and its own alone", { skip: scripts }, () => {
  const { answer, data } = pageOf(["--repo", "shop", "--all"]);
  assert.deepEqual(
    data.sessions.map((s) => s.uid),
    [SESSION_A, "bbbb2222-0000-4000-8000-000000000002", "ffff6666-0000-4000-8000-000000000006"],
  );
  // The session worked on the pull request's branch from its first call:
  // the page opens a minute before that call started.
  assert.deepEqual([answer.from, answer.prs], ["2026-11-02T09:59:04+01:00", 2]);
  assert.deepEqual(data.repos, ["example/shop"]);
  assert.deepEqual(
    data.prs.map((p) => [p.r, p.n]),
    [
      ["example/shop", 8],
      ["example/shop", 7],
    ],
  );
});

test("page holds the pull requests and releases of its own repositories alone", { skip: scripts }, () => {
  const { data } = pageOf(["--project", "lab", "--since", "2026-11-03", "--until", "2026-11-12"]);
  assert.deepEqual(data.repos, ["sub/lab"]);
  // The user's pull request on example/tea, in the window, is not lab's.
  assert.deepEqual(data.prs, []);
  assert.deepEqual(data.releases, []);
});

test("a page reads the pull requests opened before its window and open in it", { skip: scripts }, () => {
  const was = process.env.PATH;
  process.env.PATH = STUBS + path.delimiter + was;
  try {
    const urls = (opened: boolean) => readGithub("2026-11-03", [], "tester", opened)[0].map((p) => p.url);
    const since = [11, 12, 10].map((n) => `https://github.com/example/shop/pull/${n}`);
    assert.deepEqual(urls(false), [...since, "https://github.com/example/tea/pull/3"]);
    // Opened on 11-02: #8 is still open, #7 merged that day.
    assert.deepEqual(urls(true), [
      ...since,
      "https://github.com/example/tea/pull/3",
      "https://github.com/example/shop/pull/8",
    ]);
  } finally {
    process.env.PATH = was;
  }
});

test("page looks from the folder it runs in, and writes each folder a page of its own", { skip: scripts }, () => {
  const config = path.join(tmp, "folders");
  const pages = ["one", "two"].map((name, i) => {
    const cwd = path.join(tmp, "folders-work", name),
      sid = `c0c0c0c${i}-0000-4000-8000-00000000000${i}`;
    fs.mkdirSync(cwd, { recursive: true });
    write(
      path.join(config, "projects", cwd.replace(/[^a-zA-Z0-9]/g, "-"), `${sid}.jsonl`),
      session(sid, cwd)
        .prompt("2026-11-05T10:00:00.000Z", `Work in ${name}`)
        .say("2026-11-05T10:00:05.000Z", [text("Done.")]).lines,
    );
    const r = run(["page"], {
      config: null,
      dir: cwd,
      env: { ...alone(config), XDG_CACHE_HOME: path.join(tmp, "cache") },
    });
    assert.equal(r.status, 0, r.stderr);
    const answer = JSON.parse(r.stdout);
    return { sid, answer, data: parse(unpack(fs.readFileSync(answer.page, "utf8"))[0]) };
  });
  assert.notEqual(pages[0].answer.page, pages[1].answer.page);
  assert.notEqual(pages[0].data.id, pages[1].data.id);
  for (const p of pages)
    assert.deepEqual(
      p.data.sessions.map((s) => s.uid),
      [p.sid],
    );
});

test("what page says when its scope holds nothing to show", { skip: scripts }, async (t) => {
  const cases: [args: string[], said: string][] = [
    [["--project", "nowhere"], "no session in scope"],
    [["--repo", "example/other", "--all"], "no session in scope worked on a pull request of example/other"],
  ];
  for (const [args, said] of cases)
    await t.test(said, () => {
      const r = run(["page", ...args], { config: null, env: { XDG_CACHE_HOME: path.join(tmp, "cache") } });
      assert.equal(r.status, 1, r.log);
      assert.equal(r.stderr, said + "\n");
      assert.deepEqual(fs.readdirSync(r.dir), []);
    });
});

test("what page says of a mistake in its arguments", { skip: scripts }, async (t) => {
  const cases: [args: string[], said: string][] = [
    [["--all", "--plugin", "nosuch"], '--plugin names the plugin "nosuch", and plugins/nosuch.ts does not exist'],
    [["--all", "--repo="], "--repo takes a repository, owner/name or name"],
    [
      ["--all", "--since", "2026-11-03", "--until", "2026-11-02"],
      "--since and --until are to make a window, the first before the second",
    ],
  ];
  for (const [args, said] of cases)
    await t.test(said, () => {
      const r = run(["page", ...args], { config: null, env: { XDG_CACHE_HOME: path.join(tmp, "cache") } });
      assert.equal(r.status, 2, r.log);
      assert.equal(r.last, `coding-agent-timeline: ${said}; --help says more`);
      assert.deepEqual(fs.readdirSync(r.dir), []);
    });
});
