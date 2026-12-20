// The build, run as its users run it, on the fixture's machine. What it
// writes is to stay what test/fixture/expected/ holds, which the Python build
// it replaced wrote first. A change meant to change it rewrites them:
// UPDATE_EXPECTED=1 npm test.
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { readData } from "../lib/data.ts";
import { session, text, write } from "./fixture/make.ts";
import {
  EXPECTED,
  FORGES,
  ROOT,
  alone,
  expect,
  parse,
  run,
  scripts,
  setUpBuild,
  stable,
  tmp,
  unpack,
  machine,
} from "./fixture/build.ts";
import type { Data } from "./fixture/build.ts";

setUpBuild();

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
        const provider = chat?.attributes.find((a: { key: string }) => a.key === "gen_ai.provider.name")?.value
          .stringValue;
        return `${service} ${provider ?? ""}`.trim();
      }),
  );
  assert.ok(named.has("claude-code anthropic") && named.has("codex openai"), [...named].join(", "));
  expect(r.log, "local", "build.log");
  const [packed, rest, policy] = unpack(r.page!);
  assert.equal(packed, r.data);
  assert.equal(rest, fs.readFileSync(path.join(ROOT, "dist", "template.html"), "utf8"));
  // The page runs its own script, loads nothing from elsewhere, and reaches
  // the service it shares with only.
  const script = /<script type="module">([^]*?)<\/script>/.exec(rest)![1];
  const hash = crypto.createHash("sha256").update(script).digest("base64");
  assert.equal(
    policy,
    `default-src 'none'; script-src 'sha256-${hash}'; style-src 'unsafe-inline'; img-src data:; connect-src https://timeline.evref-bl.workers.dev; base-uri 'none'; form-action 'none'`,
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
    .say(
      "2026-11-05T10:11:00.000Z",
      [{ type: "tool_use", id: "toolu_p02", name: "Read", input: { file_path: path.join(cwd, "a.md") } }],
      { ...usage(0), sidechain: true },
    )
    .result("2026-11-05T10:11:01.000Z", "toolu_p02", [text("a")], false, { isSidechain: true })
    .say("2026-11-05T10:12:00.000Z", [text("Found.")], { ...usage(1000), sidechain: true });
  write(path.join(config, "projects", "-x-work-lab", `${sid}.jsonl`), s.lines);
  write(path.join(config, "projects", "-x-work-lab", sid, "subagents", "agent-long.jsonl"), sub.lines);
  const r = run([], { env: alone(config) });
  assert.equal(r.status, 0, r.log);
  const data = parse(r.data);
  assert.deepEqual(
    data.prompts.map((p) => [p.tk[1], p.tk[4], (p.sc ?? 0) > 0]),
    [
      [1100, 3, true],
      [10, 1, false],
    ],
  );
  // Its call after the next prompt is in that turn too.
  assert.deepEqual(
    Array.from({ length: data.calls.length / 8 }, (_, i) => [data.tools[data.calls[i * 8 + 5]], data.calls[i * 8 + 7]]),
    [
      ["Agent", 0],
      ["Read", 0],
    ],
  );
  // Its prompt, and its request in the turn whose figures hold it.
  assert.deepEqual(data.agents, [[0, 0, "agent-long"]]);
  assert.deepEqual(data.callAgents, [0, 1]);
  assert.deepEqual(
    data.agentPrompts.map((p) => [p.g, p.x]),
    [[0, "Look long"]],
  );
  assert.deepEqual(
    data.agentRequests!.map(([, g, j, , o, , , , k]) => [g, j, o, k]),
    [
      [0, 0, 0, 0],
      [0, 0, 1000, 0],
    ],
  );
});

// A background subagent's work after the next prompt, from a turn: in
// which prompt its calls and requests count, each by its tokens out.
const longWork = (
  name: string,
  sid: string,
  main: (s: ReturnType<typeof session>) => void,
  from: string,
  turn?: string,
) => {
  const config = path.join(tmp, name),
    cwd = path.join(machine.HOME, "work", "lab");
  const usage = (o: number) => ({ usage: { input_tokens: 0, output_tokens: o } });
  const s = session(sid, cwd);
  main(s);
  const sub = session(sid, cwd, { tag: "s" })
    .prompt(from, "Look long", { isSidechain: true, ...(turn && { promptId: turn }) })
    .say(
      "2026-11-05T10:40:00.000Z",
      [{ type: "tool_use", id: "toolu_l02", name: "Read", input: { file_path: path.join(cwd, "a.md") } }],
      { ...usage(1000), sidechain: true },
    )
    .result("2026-11-05T10:40:01.000Z", "toolu_l02", [text("a")], false, { isSidechain: true });
  write(path.join(config, "projects", "-x-work-lab", `${sid}.jsonl`), s.lines);
  write(path.join(config, "projects", "-x-work-lab", sid, "subagents", "agent-long.jsonl"), sub.lines);
  const r = run([], { env: alone(config) });
  assert.equal(r.status, 0, r.log);
  const data = parse(r.data);
  const read = Array.from({ length: data.calls.length / 8 }, (_, i) => i).find(
    (i) => data.tools[data.calls[i * 8 + 5]] === "Read",
  )!;
  return {
    call: data.prompts[data.calls[read * 8 + 7]].x,
    requests: data.agentRequests!.filter((q) => q[4] === 1000).map((q) => data.prompts[q[8]!].x),
  };
};
const spawn = (s: ReturnType<typeof session>, at: string) =>
  s
    .say(at, [{ type: "tool_use", id: "toolu_l01", name: "Agent", input: { description: "Long" } }], {
      usage: { input_tokens: 0, output_tokens: 100 },
    })
    .result(at, "toolu_l01", [text("Started.")], false, {
      toolUseResult: { status: "async_launched", agentId: "long" },
    });

test("a subagent a turn its host opened started counts in the person's turn it is in", () => {
  const got = longWork(
    "host-turn",
    "0dd00000-0000-4000-8000-00000000000c",
    (s) => {
      s.prompt("2026-11-05T10:00:00.000Z", "First ask", { promptId: "p1" });
      s.prompt("2026-11-05T10:05:00.000Z", "The wakeup fired.", { isMeta: true, promptId: "h2" });
      spawn(s, "2026-11-05T10:05:04.000Z");
      s.prompt("2026-11-05T10:10:00.000Z", "Something else", { promptId: "p3" });
    },
    "2026-11-05T10:05:06.000Z",
  );
  assert.deepEqual(got, { call: "First ask", requests: ["First ask"] });
});

test("a subagent counts in the person's prompt of two that open its turn at once", () => {
  const got = longWork(
    "same-time",
    "0dd00000-0000-4000-8000-00000000000d",
    (s) => {
      s.prompt("2026-11-05T10:00:00.000Z", "First ask", { promptId: "p1" });
      s.prompt("2026-11-05T10:05:00.000Z", "<task-notification><summary>done</summary></task-notification>", {
        promptId: "p2",
      });
      s.prompt("2026-11-05T10:05:00.000Z", "Now look long", { promptId: "p2" });
      spawn(s, "2026-11-05T10:05:04.000Z");
      s.prompt("2026-11-05T10:10:00.000Z", "Something else", { promptId: "p3" });
    },
    "2026-11-05T10:05:06.000Z",
  );
  assert.deepEqual(got, { call: "Now look long", requests: ["Now look long"] });
});

test("a subagent of a turn before the session's first prompt counts in the prompt before its work", () => {
  const got = longWork(
    "continued",
    "0dd00000-0000-4000-8000-00000000000e",
    (s) => {
      s.prompt("2026-11-05T10:00:00.000Z", "First ask", { promptId: "n1" });
      s.prompt("2026-11-05T10:30:00.000Z", "Second ask", { promptId: "n2" });
    },
    "2026-11-05T09:59:00.000Z",
    "old",
  );
  assert.deepEqual(got, { call: "Second ask", requests: ["Second ask"] });
});
