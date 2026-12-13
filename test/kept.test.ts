// What the MCP server keeps of the sessions it read: calls made together, or
// one after another, read each transcript once and answer as the command
// line does; a transcript that grew is read again, with those after it only,
// one that could not be read is read again, one that is gone makes it
// forget; and what is kept stays within its bounds.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, beforeEach, describe, mock, test } from "node:test";
import type { Given } from "../lib/ask.ts";
import { discoverAll } from "../lib/discovery.ts";
import { READERS } from "../lib/hosts/index.ts";
import { KEEP, forget, keepReads, kept } from "../lib/kept.ts";
import { toolResult } from "../lib/mcp.ts";
import type { HostName, SessionSource, SourceReader } from "../lib/sources.ts";
import { CODEX, Rollout } from "./fixture/codex.ts";
import { makeFixture, session } from "./fixture/make.ts";

process.env.TZ = "Europe/Paris";
const BIN = path.join(import.meta.dirname, "..", "bin", "coding-agent-timeline.ts");
const A = "aaaa1111-0000-4000-8000-000000000001";
// A fork of A, and another whose copies of A's records say its own id.
const B = "bbbb2222-0000-4000-8000-000000000002";
const F = "ffff6666-0000-4000-8000-000000000006";

let tmp: string, env: Record<string, string>, shop: string;
const saved: Record<string, string | undefined> = {};
const readers = { ...READERS };
// Each session's transcript the readers read, as often as they read it: not
// the reads of only the lines that hold some calls' ids.
let reads: string[] = [];

before(() => {
  tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "timeline-kept-")));
  env = makeFixture(tmp);
  shop = path.join(env.HOME, "work", "shop");
  for (const k of ["CLAUDE_CONFIG_DIR", "CODEX_HOME", "HOME", "XDG_CACHE_HOME", "CLAUDE_CODE_SESSION_ID"]) {
    saved[k] = process.env[k];
    process.env[k] = k === "CLAUDE_CODE_SESSION_ID" ? "" : env[k];
  }
  for (const host of Object.keys(READERS) as HostName[]) {
    const reader: SourceReader = readers[host];
    READERS[host] = {
      ...reader,
      read: (sources: SessionSource[], onRecord, select, ...rest) => {
        for (const s of sources)
          if (reader.files(s).some((f) => typeof select?.(f) !== "function")) reads.push(`${s.host}:${s.id}`);
        return reader.read(sources, onRecord, select, ...rest);
      },
    };
  }
});
after(() => {
  keepReads(false);
  Object.assign(READERS, readers);
  for (const [k, v] of Object.entries(saved))
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  fs.rmSync(tmp, { recursive: true, force: true });
});
beforeEach(() => {
  keepReads();
  forget();
  reads = [];
});

/** The server's answers to questions asked together. */
async function together(questions: [string, Given][]): Promise<string[]> {
  const got = await Promise.all(
    questions.map(([name, given]) => toolResult(name as "calls", given, { cwd: shop, current: "" })),
  );
  return got.map((r) => (r.content[0] as { text: string }).text);
}

/** The command line's answer to the same question. */
function cli(args: string[]): string {
  const r = spawnSync(process.execPath, ["--conditions=timeline-source", BIN, ...args], {
    cwd: shop,
    encoding: "utf8",
    // The fixture's machine, with the options Node runs with, such as those
    // that read TypeScript.
    env: {
      ...env,
      PATH: process.env.PATH ?? "",
      NODE_OPTIONS: process.env.NODE_OPTIONS ?? "",
      CLAUDE_CODE_SESSION_ID: "",
    },
  });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.trim();
}

// Questions of calls and cost, as the server takes them and as the command
// line does.
const QUESTIONS: [string, Given, string[]][] = [
  ["calls", { all: true, by: ["tool"] }, ["calls", "--all", "--by", "tool"]],
  [
    "calls",
    { all: true, failed: true, by: ["pattern", "tool"] },
    ["calls", "--all", "--failed", "--by", "pattern", "--by", "tool"],
  ],
  ["cost", { all: true, by: ["trigger"] }, ["cost", "--all", "--by", "trigger"]],
  ["cost", { all: true, by: ["request"], limit: 10 }, ["cost", "--all", "--by", "request", "--limit", "10"]],
  ["calls", { since: "2026-11-02", by: ["session"] }, ["calls", "--since", "2026-11-02", "--by", "session"]],
];
const asked = QUESTIONS.map(([name, given]) => [name, given] as [string, Given]);
const lines = () => QUESTIONS.map(([, , line]) => cli(line));

// Other questions: listings, which show the calls' arguments, filters, and
// scopes other than the questions' above, a fork's alone among them.
const OTHERS: [string, Given, string[]][] = [
  ["calls", { all: true }, ["calls", "--all"]],
  ["calls", { all: true, tool: ["Bash"], args: ["git"] }, ["calls", "--all", "--tool", "Bash", "--args", "git"]],
  ["calls", { all: true, who: "subagent", by: ["tool"] }, ["calls", "--all", "--who", "subagent", "--by", "tool"]],
  ["calls", {}, ["calls"]],
  ["calls", { session: B }, ["calls", "--session", B]],
  ["cost", { session: F, by: ["trigger"] }, ["cost", "--session", F, "--by", "trigger"]],
  ["cost", { project: "shop", by: ["session"] }, ["cost", "--project", "shop", "--by", "session"]],
];

/** A session's transcript, in the fixture's Claude projects. */
const transcript = (id: string) =>
  fs
    .readdirSync(path.join(env.CLAUDE_CONFIG_DIR, "projects"), { recursive: true, encoding: "utf8" })
    .map((f) => path.join(env.CLAUDE_CONFIG_DIR, "projects", f))
    .find((f) => path.basename(f) === `${id}.jsonl`)!;

/** Runs `change` on a file, then puts the file back as it was. */
async function changing(file: string, change: () => Promise<void>): Promise<void> {
  const bytes = fs.readFileSync(file),
    st = fs.statSync(file);
  try {
    await change();
  } finally {
    fs.writeFileSync(file, bytes);
    fs.chmodSync(file, st.mode);
    fs.utimesSync(file, st.atime, st.mtime);
  }
}

/** The sessions of a host from `id` on, in the order its reader reads them:
 * those a read of `id` again reads again. */
function fromOn(host: HostName, id: string): Set<string> {
  const list = READERS[host].order(discoverAll().filter((s) => s.host === host));
  return new Set(list.slice(list.findIndex((s) => s.id === id)).map((s) => `${host}:${s.id}`));
}

/** Appends a turn to a Claude Code session's transcript. */
function grow(id: string, eol = "\n", tag = "grown"): void {
  const more = session(id, shop, { tag })
    .prompt("2026-11-02T13:00:00.000Z", "Check the tea prices again")
    .call("2026-11-02T13:00:05.000Z", `toolu_${tag}1`, "Bash", { command: "grep tea prices.md" })
    .result("2026-11-02T13:00:06.000Z", `toolu_${tag}1`, "Exit code 1", true);
  fs.appendFileSync(transcript(id), more.lines.map((l) => JSON.stringify(l) + eol).join(""));
}

/** How often each session's transcript was read. */
const counted = () => {
  const n = new Map<string, number>();
  for (const id of reads) n.set(id, (n.get(id) ?? 0) + 1);
  return n;
};

describe("what the MCP server keeps", () => {
  test("reads each transcript once for calls made together, and answers as the command line does", async () => {
    const answers = await together(asked);
    assert.deepEqual(answers, lines());
    const n = counted();
    assert.ok(n.size >= 5, `${n.size} sessions read`);
    for (const [id, times] of n) assert.equal(times, 1, id);
    assert.ok(n.has(`claude:${A}`));
    assert.ok(
      [...n.keys()].some((id) => id.startsWith("codex:")),
      "a Codex thread is read too",
    );
    // Asked again, one by one, they read nothing.
    reads = [];
    for (const q of asked) assert.equal((await together([q]))[0], answers[asked.indexOf(q)]);
    assert.deepEqual(reads, []);
    assert.ok(kept().bytes > 0);
  });

  test("answers other questions as the command line does, then from what it kept", async () => {
    await together(asked);
    const others = OTHERS.map(([name, given]) => [name, given] as [string, Given]);
    const answers = await together(others);
    const theirs = OTHERS.map(([, , line]) => cli(line));
    assert.deepEqual(answers, theirs);
    assert.match(answers[0], /"args":"[^"]/, "the listing shows the calls' arguments");
    reads = [];
    for (const q of others) assert.equal((await together([q]))[0], theirs[others.indexOf(q)]);
    assert.deepEqual(reads, []);
  });

  test("keeps what scopes of the same sessions read, each apart", async () => {
    const scopes = OTHERS.slice(3).map(([name, given]) => [name, given] as [string, Given]);
    for (const q of [...scopes, ...asked]) await together([q]);
    reads = [];
    for (const q of [...scopes, ...asked]) await together([q]);
    assert.deepEqual(reads, []);
  });

  test("lists the arguments of a call that has no id, as the command line does", async () => {
    const N = "9999aaaa-0000-4000-8000-000000000009";
    const file = path.join(path.dirname(transcript(A)), `${N}.jsonl`);
    const s = session(N, shop, { tag: "noid" })
      .prompt("2026-11-06T09:00:00.000Z", "List the jams")
      .say("2026-11-06T09:00:01.000Z", [{ type: "tool_use", name: "Bash", input: { command: "ls jams" } }])
      .prompt("2026-11-06T09:01:00.000Z", "Thanks");
    fs.writeFileSync(file, s.lines.map((l) => JSON.stringify(l) + "\n").join(""));
    try {
      const line = ["calls", "--session", N];
      const theirs = cli(line);
      assert.match(theirs, /"args":"ls jams"/);
      assert.equal((await together([["calls", { session: N }]]))[0], theirs);
      keepReads(true, KEEP, 1);
      assert.equal((await together([["calls", { session: N }]]))[0], theirs);
    } finally {
      fs.rmSync(file);
    }
  });

  test("opens a turn at a tool's result, whatever the question selects, as the command line does", async () => {
    const N = "9999bbbb-0000-4000-8000-000000000009";
    const file = path.join(path.dirname(transcript(A)), `${N}.jsonl`);
    const s = session(N, shop, { tag: "opened" })
      .prompt("2026-11-06T09:00:00.000Z", "Read the notes", { promptId: "n1" })
      .call("2026-11-06T09:00:01.000Z", "toolu_n1", "Read", { file_path: "notes.md" })
      .result("2026-11-06T09:10:00.000Z", "toolu_n1", "the notes ".repeat(300), false, { promptId: "n2" })
      .call("2026-11-06T09:20:00.000Z", "toolu_n2", "Bash", { command: "ls" })
      .result("2026-11-06T09:20:01.000Z", "toolu_n2", "notes.md", false, { promptId: "n2" });
    fs.writeFileSync(file, s.lines.map((l) => JSON.stringify(l) + "\n").join(""));
    try {
      const split = "2026-11-06T09:15:00Z";
      const theirs = cli(["calls", "--session", N, "--tool", "Bash", "--split", split]);
      // The second turn opened before the split, at the Read's result.
      const turns = (answer: string) => {
        const a = JSON.parse(answer) as { before: { turns: number }; after: { turns: number } };
        return [a.before.turns, a.after.turns];
      };
      assert.deepEqual(turns(theirs), [2, 0]);
      for (const warm of [false, true]) {
        if (warm) await together([["calls", { session: N }]]);
        else forget();
        assert.equal((await together([["calls", { session: N, tool: ["Bash"], split }]]))[0], theirs);
      }
    } finally {
      fs.rmSync(file);
    }
  });

  test("opens a fork's turn at its result in the turn it was forked in, as the command line does", async () => {
    const P = "9999cccc-0000-4000-8000-00000000000c",
      K = "9999dddd-0000-4000-8000-00000000000d";
    const dir = path.dirname(transcript(A));
    const p = session(P, shop, { tag: "parent" })
      .prompt("2026-11-06T09:00:00.000Z", "Build it", { promptId: "p1" })
      .call("2026-11-06T09:00:01.000Z", "toolu_p1", "Bash", { command: "npm run build", run_in_background: true });
    // K's copies of P's records keep P's id; its first own record is the
    // build's result, still in P's turn.
    const k = session(K, shop, { tag: "fork" })
      .raw(...p.lines)
      .result("2026-11-06T09:05:00.000Z", "toolu_p1", "built", false, { promptId: "p1" })
      .prompt("2026-11-06T09:30:00.000Z", "Read the log", { promptId: "k2" })
      .call("2026-11-06T09:30:01.000Z", "toolu_k2", "Read", { file_path: "build.log" })
      .result("2026-11-06T09:30:02.000Z", "toolu_k2", "log", false, { promptId: "k2" });
    const files = [path.join(dir, `${P}.jsonl`), path.join(dir, `${K}.jsonl`)];
    fs.writeFileSync(files[0], p.lines.map((l) => JSON.stringify(l) + "\n").join(""));
    fs.writeFileSync(files[1], k.lines.map((l) => JSON.stringify(l) + "\n").join(""));
    try {
      const theirs = cli(["calls", "--session", K, "--tool", "Read", "--by", "tool"]);
      // K's turns: the one it was forked in, opened at the build's result,
      // which the question leaves, and its next.
      assert.equal((JSON.parse(theirs) as { total: { turns: number } }).total.turns, 2);
      for (const warm of [false, true]) {
        if (warm) await together([["calls", { session: K }]]);
        else forget();
        assert.equal((await together([["calls", { session: K, tool: ["Read"], by: ["tool"] }]]))[0], theirs);
      }
    } finally {
      for (const f of files) fs.rmSync(f);
    }
  });

  for (const [id, eol] of [
    [A, "\n"],
    [B, "\r\n"],
    [F, "\n"],
  ])
    test(`reads again a transcript that grew, ${id === A ? "a forked session's" : id === B ? "a fork's" : "a fork's whose copies name it"}, with those after it only, and answers as the command line does`, async () => {
      const before = await together(asked);
      await changing(transcript(id), async () => {
        grow(id, eol);
        reads = [];
        const grown = await together(asked);
        assert.ok(reads.includes(`claude:${id}`), reads.join());
        const after = fromOn("claude", id);
        for (const read of reads) assert.ok(after.has(read), `${read} is before ${id}`);
        assert.deepEqual(grown, lines());
        assert.notDeepEqual(grown, before);
      });
    });

  test("answers as the command line does when a session and its fork both grew", async () => {
    await together(asked);
    await changing(transcript(A), () =>
      changing(transcript(B), async () => {
        grow(A, "\n", "ga");
        grow(B, "\r\n", "gb");
        assert.deepEqual(await together(asked), lines());
      }),
    );
  });

  test("answers as the command line does while the sessions a fork copied cannot be read, and after", async () => {
    // The questions, and one of the fork alone, which reads those it copied
    // for its sake only.
    const questions = [...QUESTIONS, OTHERS[5]];
    const ask = () => together(questions.map(([name, given]) => [name, given] as [string, Given]));
    const theirs = () => questions.map(([, , line]) => cli(line));
    await ask();
    await changing(transcript(A), () =>
      changing(transcript(B), async () => {
        fs.chmodSync(transcript(A), 0o000);
        fs.chmodSync(transcript(B), 0o000);
        assert.deepEqual(await ask(), theirs());
        fs.chmodSync(transcript(A), 0o644);
        fs.chmodSync(transcript(B), 0o644);
        assert.deepEqual(await ask(), theirs());
      }),
    );
  });

  test("reads again a Codex thread that grew, with those after it only, and answers as the command line does", async () => {
    const before = await together(asked);
    const file = fs
      .readdirSync(path.join(env.CODEX_HOME, "sessions"), { recursive: true, encoding: "utf8" })
      .map((f) => path.join(env.CODEX_HOME, "sessions", f))
      .filter((f) => f.includes(CODEX.main) && f.endsWith(".jsonl"))
      .sort()
      .at(-1)!;
    const last = JSON.parse(fs.readFileSync(file, "utf8").trim().split("\n").at(-1)!) as {
      timestamp: string;
      ordinal: number;
    };
    const at = (s: number) => new Date(Date.parse(last.timestamp) + s * 1000).toISOString();
    const more = new Rollout(CODEX.main, last.ordinal + 1)
      .event(at(60), { type: "task_started", turn_id: "turn-grown" })
      .user(at(61), "Count the jams again")
      .call(at(62), "call_grown", "shell", { command: ["wc", "-l", "jams.md"] })
      .output(at(63), "call_grown", "Exit code: 1\nwc: jams.md: No such file");
    await changing(file, async () => {
      fs.appendFileSync(file, more.lines.map((l) => JSON.stringify(l) + "\n").join(""));
      reads = [];
      const grown = await together(asked);
      assert.ok(reads.includes(`codex:${CODEX.main}`), reads.join());
      const after = fromOn("codex", CODEX.main);
      for (const read of reads) assert.ok(after.has(read), `${read} is before the thread that grew`);
      assert.deepEqual(grown, lines());
      assert.notDeepEqual(grown, before);
    });
  });

  test("answers as the command line does while the thread a Codex fork copied cannot be read, and after", async () => {
    await together(asked);
    const pages = fs
      .readdirSync(path.join(env.CODEX_HOME, "sessions"), { recursive: true, encoding: "utf8" })
      .map((f) => path.join(env.CODEX_HOME, "sessions", f))
      .filter((f) => f.includes(CODEX.main) && /\.jsonl(\.zst)?$/.test(f));
    const back = pages.map((f) => [f, fs.statSync(f)] as const);
    try {
      for (const f of pages) fs.chmodSync(f, 0o000);
      assert.deepEqual(await together(asked), lines());
      for (const [f, st] of back) fs.chmodSync(f, st.mode);
      assert.deepEqual(await together(asked), lines());
    } finally {
      for (const [f, st] of back) fs.chmodSync(f, st.mode);
    }
  });

  test("reads again a transcript that could not be read, once it can", async () => {
    const file = transcript(F);
    await changing(file, async () => {
      fs.chmodSync(file, 0o000);
      assert.deepEqual(await together(asked), lines());
      fs.chmodSync(file, 0o644);
      reads = [];
      assert.deepEqual(await together(asked), lines());
      assert.ok(reads.includes(`claude:${F}`), reads.join());
    });
  });

  test("forgets what it kept when a transcript is gone", async () => {
    await together(asked);
    const file = transcript(F),
      away = path.join(tmp, "away.jsonl");
    fs.renameSync(file, away);
    try {
      reads = [];
      assert.deepEqual(await together(asked), lines());
      assert.ok(reads.includes(`claude:${A}`), "what it kept is read again");
    } finally {
      fs.renameSync(away, file);
    }
  });

  test("keeps no more than its bound, and answers the same", async () => {
    for (const bound of [1, 20_000]) {
      forget();
      keepReads(true, bound);
      assert.deepEqual(await together(asked), lines());
      assert.ok(kept().bytes <= bound, `${kept().bytes} bytes kept`);
      assert.deepEqual(await together(asked), lines());
    }
    keepReads(false);
    assert.deepEqual(kept(), { runs: 0, bytes: 0 });
  });

  test("keeps nothing of a read of more transcripts than its bound, and answers the same", async () => {
    keepReads(true, KEEP, 1);
    assert.deepEqual(await together(asked), lines());
    assert.deepEqual(kept(), { runs: 0, bytes: 0 });
  });

  test("forgets what it kept after some time without a question", async () => {
    mock.timers.enable({ apis: ["setTimeout"] });
    try {
      await together(asked.slice(0, 1));
      assert.ok(kept().bytes > 0);
      mock.timers.tick(10 * 60_000);
      assert.deepEqual(kept(), { runs: 0, bytes: 0 });
    } finally {
      mock.timers.reset();
    }
  });
});
