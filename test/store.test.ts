// The store of what the transcripts hold: it gives each session's records as
// a read of every session by its host's reader does, whichever sessions are
// asked for and whatever changed since; it reads again only what changed and
// what depends on it; and one that is damaged, of another shape or held by
// another command costs time alone. Then what the MCP server keeps of it in
// memory: it answers as the command line does without a store, and stays
// within its bounds.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, afterEach, before, beforeEach, describe, mock, test } from "node:test";
import type { Given } from "../lib/ask.ts";
import { readAll, stored } from "../lib/discovery.ts";
import { READERS } from "../lib/hosts/index.ts";
import { toolResult } from "../lib/mcp.ts";
import type { HostName, Session, SessionSource, SourceReader, SourceRecord } from "../lib/sources.ts";
import { packageVersion } from "../lib/package-version.ts";
import {
  CACHE_ENV,
  closeStore,
  forgetKept,
  keepReads,
  kept,
  lean,
  setBounds,
  storeFile,
  storeName,
} from "../lib/store.ts";
import { TELEMETRY_ENV } from "../lib/telemetry.ts";
import { CODEX, Rollout, meta, write } from "./fixture/codex.ts";
import { makeFixture, session } from "./fixture/make.ts";
import type { Line } from "./fixture/make.ts";

process.env.TZ = "Europe/Paris";
const BIN = path.join(import.meta.dirname, "..", "bin", "coding-agent-timeline.ts");
const A = "aaaa1111-0000-4000-8000-000000000001";
// A fork of A, and another whose copies of A's records say its own id.
const B = "bbbb2222-0000-4000-8000-000000000002";
const F = "ffff6666-0000-4000-8000-000000000006";

let tmp: string, env: Record<string, string>, shop: string;
const saved: Record<string, string | undefined> = {};
const readers = { ...READERS };
// Each session's transcript the readers read, as often as they read it.
let reads: string[] = [];

before(() => {
  tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "timeline-kept-")));
  env = makeFixture(tmp);
  shop = path.join(env.HOME, "work", "shop");
  const own: Record<string, string> = { CLAUDE_CODE_SESSION_ID: "", [CACHE_ENV]: path.join(tmp, "store") };
  for (const k of [
    "CLAUDE_CONFIG_DIR",
    "CODEX_HOME",
    "COPILOT_HOME",
    "HOME",
    "USERPROFILE",
    "XDG_CACHE_HOME",
    ...Object.keys(own),
  ]) {
    saved[k] = process.env[k];
    process.env[k] = own[k] ?? env[k];
  }
  for (const host of Object.keys(READERS) as HostName[]) {
    const reader: SourceReader = readers[host];
    READERS[host] = {
      ...reader,
      read: (sources: SessionSource[], onRecord, select, ...rest) => {
        for (const s of sources) reads.push(`${s.host}:${s.id}`);
        return reader.read(sources, onRecord, select, ...rest);
      },
    };
  }
});
after(() => {
  keepReads(false);
  closeStore();
  Object.assign(READERS, readers);
  for (const [k, v] of Object.entries(saved))
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  fs.rmSync(tmp, { recursive: true, force: true });
});
beforeEach(() => {
  closeStore();
  setBounds();
  fs.rmSync(path.join(tmp, "store"), { recursive: true, force: true });
  reads = [];
});

/** The server's answers to questions asked together. */
async function together(questions: [string, Given][]): Promise<string[]> {
  const got = await Promise.all(
    questions.map(([name, given]) => toolResult(name as "calls", given, { cwd: shop, current: "" })),
  );
  return got.map((r) => (r.content[0] as { text: string }).text);
}

/** The fixture's machine, with the options Node runs with, such as those
 * that read TypeScript, and the store there, else none. */
const machine = (store = "off") => ({
  ...env,
  PATH: process.env.PATH ?? "",
  NODE_OPTIONS: process.env.NODE_OPTIONS ?? "",
  CLAUDE_CODE_SESSION_ID: "",
  [CACHE_ENV]: store,
});

/** The command line's answer to the same question, with no store. */
function cli(args: string[]): string {
  const r = spawnSync(process.execPath, ["--conditions=timeline-source", BIN, ...args], {
    cwd: shop,
    encoding: "utf8",
    env: machine(),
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
    fs.chmodSync(file, st.mode);
    fs.writeFileSync(file, bytes);
    fs.utimesSync(file, st.atime, st.mtime);
  }
}

/** Appends a turn to a Claude Code session's transcript. */
function grow(id: string, eol = "\n", tag = "grown"): void {
  const more = session(id, shop, { tag })
    .prompt("2026-11-02T13:00:00.000Z", "Check the tea prices again")
    .call("2026-11-02T13:00:05.000Z", `toolu_${tag}1`, "Bash", { command: "grep tea prices.md" })
    .result("2026-11-02T13:00:06.000Z", `toolu_${tag}1`, "Exit code 1", true);
  append(transcript(id), more.lines.map((l) => JSON.stringify(l) + eol).join(""));
}

/** Appends to a file some hours ago: one that changed just now is of a
 * session still running, which the store does not keep. */
function append(file: string, text: string): void {
  const was = fs.statSync(file).mtimeMs / 1000;
  fs.appendFileSync(file, text);
  fs.utimesSync(file, was + 60, was + 60);
}

/** Writes a Claude Code session beside the others, as of its last record. */
function add(id: string, lines: Line[], eol = "\n"): string {
  const file = path.join(path.dirname(transcript(A)), `${id}.jsonl`);
  fs.writeFileSync(file, lines.map((l) => JSON.stringify(l) + eol).join(""));
  const t = Date.parse((lines.at(-1) as { timestamp: string }).timestamp) / 1000;
  fs.utimesSync(file, t, t);
  return file;
}

/** What a session gives: its records, in order, and what it is. */
type Gives = Map<string, { records: string[]; session: string }>;
const plain = (s: Session | undefined) =>
  JSON.stringify(s && { ...s, source: s.source?.locator ?? null, cwds: [...s.cwds] });
function gathered(sources: SessionSource[]) {
  const of = new Map<string, string>(),
    records = new Map(sources.map((s) => [s.id, [] as string[]]));
  for (const s of sources) for (const f of readers[s.host].files(s)) of.set(f, s.id);
  return {
    onRecord: (r: SourceRecord) => records.get(of.get(r.locator)!)!.push(JSON.stringify(r)),
    gives: (sessions: Map<string, Session>): Gives =>
      new Map([...records].map(([id, list]) => [id, { records: list, session: plain(sessions.get(id)) }] as const)),
  };
}

/** What a host's sessions are and hold, as its reader reads them all. */
function readerSays(host: HostName): Gives {
  const all = readers[host].discover(readers[host].home()),
    g = gathered(all);
  return g.gives(readers[host].read(all, (r) => g.onRecord(lean(r))).sessions);
}

/** The same from the store, of the sessions `ids` take, else of all. */
function storeSays(host: HostName, ids?: string[]): Gives {
  const all = readers[host].discover(readers[host].home()).filter((s) => !ids || ids.includes(s.id)),
    g = gathered(all);
  const got = stored(READERS[host], all, g.onRecord) ?? READERS[host].read(all, (r) => g.onRecord(lean(r)));
  return g.gives(got.sessions);
}

const HOSTS = Object.keys(READERS) as HostName[];
/** Fails where the store gives anything of any session that its reader does
 * not, asked for them together and then, unless only `together`, one by
 * one. */
function same(what: string, together = false): void {
  for (const host of HOSTS) {
    const theirs = readerSays(host);
    assert.ok(theirs.size > 1, `${theirs.size} ${host} sessions`);
    assert.deepEqual(storeSays(host), theirs, `${what}: ${host}`);
    if (!together)
      for (const [id, gives] of theirs)
        assert.deepEqual(storeSays(host, [id]).get(id), gives, `${what}: ${host} ${id}`);
  }
}
/** The sessions read for themselves since, once each. */
function readSince(act: () => void): string[] {
  reads = [];
  act();
  return [...new Set(reads)].sort();
}
const askAll = () => {
  for (const host of HOSTS) storeSays(host);
};

/** How often each session's transcript was read. */
const counted = () => {
  const n = new Map<string, number>();
  for (const id of reads) n.set(id, (n.get(id) ?? 0) + 1);
  return n;
};

describe("the store", () => {
  test("gives each session's records as its reader does, then without reading a transcript", () => {
    same("first");
    assert.deepEqual(
      readSince(() => askAll()),
      [],
    );
    closeStore();
    assert.deepEqual(
      readSince(() => same("opened again")),
      [],
    );
  });

  test("gives a session asked for alone first as a read of them all does", () => {
    for (const host of HOSTS)
      for (const [id, gives] of readerSays(host)) {
        closeStore();
        fs.rmSync(path.join(tmp, "store"), { recursive: true, force: true });
        assert.deepEqual(storeSays(host, [id]).get(id), gives, `${host} ${id}`);
      }
  });

  test("tells a copy whose session holds not the first record of the one it copied", () => {
    const P = "9999eeee-0000-4000-8000-00000000000a",
      K = "9999eeee-0000-4000-8000-00000000000b";
    const p = session(P, shop, { tag: "long" })
      .prompt("2026-11-06T09:00:00.000Z", "List the jams")
      .call("2026-11-06T09:00:01.000Z", "toolu_l1", "Bash", { command: "ls jams" })
      .result("2026-11-06T09:00:02.000Z", "toolu_l1", "fig\nplum")
      .prompt("2026-11-06T09:01:00.000Z", "Count them")
      .call("2026-11-06T09:01:01.000Z", "toolu_l2", "Bash", { command: "ls jams | wc -l" });
    // K holds P's records from its second prompt on, with its own id.
    const from = p.lines.findIndex((l) => JSON.stringify(l).includes("Count them"));
    const k = session(K, shop, { tag: "late" })
      .raw(...p.lines.slice(from).map((l) => ({ ...(l as object), sessionId: K })))
      .prompt("2026-11-06T10:00:00.000Z", "Count them again")
      .call("2026-11-06T10:00:01.000Z", "toolu_l3", "Bash", { command: "ls jams | wc -l" });
    const files = [add(P, p.lines), add(K, k.lines)];
    try {
      const calls = (g: Gives) =>
        g.get(K)!.records.filter((r) => r.includes('"type":"call"') && !/"copied":true/.test(r));
      assert.equal(calls(readerSays("claude")).length, 1, "the copied call is P's");
      assert.deepEqual(storeSays("claude", [K]).get(K), readerSays("claude").get(K));
    } finally {
      for (const f of files) fs.rmSync(f);
    }
  });

  for (const [id, eol] of [
    [A, "\n"],
    [B, "\r\n"],
    [F, "\n"],
  ])
    test(`reads again a transcript that grew, ${id === A ? "a forked session's" : id === B ? "a fork's" : "a fork's whose copies name it"}, with those that share its records only`, async () => {
      askAll();
      await changing(transcript(id), async () => {
        grow(id, eol);
        const again = readSince(askAll);
        assert.ok(again.includes(`claude:${id}`), again.join());
        // B and F both copied A, the first of the three, then B: one that
        // grew changes nothing of those before it.
        const after = [A, B, F].slice([A, B, F].indexOf(id));
        for (const read of again)
          assert.ok(
            after.some((x) => read === `claude:${x}`),
            read,
          );
        same("grown");
      });
      same("put back");
    });

  test("gives a line once its end is written", async () => {
    askAll();
    await changing(transcript(B), async () => {
      const line = JSON.stringify(
        session(B, shop, { tag: "cut" }).prompt("2026-11-02T14:00:00.000Z", "And the figs").lines[0],
      );
      append(transcript(B), line.slice(0, 40));
      same("half a line");
      append(transcript(B), line.slice(40));
      same("no newline yet");
      append(transcript(B), "\n");
      same("a whole line");
    });
  });

  test("reads again a transcript written anew, shorter or as long as it was", async () => {
    askAll();
    await changing(transcript(A), async () => {
      const bytes = fs.readFileSync(transcript(A), "utf8");
      const lines = bytes.split("\n");
      fs.writeFileSync(transcript(A), lines.slice(0, Math.ceil(lines.length / 2)).join("\n") + "\n");
      fs.utimesSync(transcript(A), 1.79e9, 1.79e9);
      same("half of it");
      fs.writeFileSync(transcript(A), bytes.replaceAll("2026-11-01T", "2026-10-31T"));
      fs.utimesSync(transcript(A), 1.79e9 + 60, 1.79e9 + 60);
      same("other times");
    });
    same("put back");
  });

  test("gives a fork's copies as its own once the session it copied is gone, and forgets that one", () => {
    askAll();
    const file = transcript(A),
      away = path.join(tmp, "away.jsonl");
    fs.renameSync(file, away);
    try {
      same("without it");
      const db = new DatabaseSync(storeFile()!, { readOnly: true });
      for (const table of ["entry", "session"])
        assert.equal(db.prepare(`SELECT count(*) AS n FROM ${table} WHERE locator = ?`).get(file)!.n, 0, table);
      assert.equal(db.prepare("SELECT count(*) AS n FROM part WHERE entry NOT IN (SELECT id FROM entry)").get()!.n, 0);
      assert.equal(db.prepare("SELECT count(*) AS n FROM key WHERE file NOT IN (SELECT id FROM file)").get()!.n, 0);
      db.close();
    } finally {
      fs.renameSync(away, file);
    }
    same("with it again");
  });

  test("reads a transcript that could not be read once it can, and needs not read one it kept", async () => {
    const theirs = readerSays("claude");
    await changing(transcript(A), async () => {
      fs.chmodSync(transcript(A), 0o000);
      // Those that copied it still say when it ran.
      same("unreadable", true);
      fs.chmodSync(transcript(A), 0o644);
      same("readable");
      // Its forks, read without it meanwhile, are read again with it.
      closeStore();
      fs.rmSync(path.join(tmp, "store"), { recursive: true });
      askAll();
      await changing(transcript(B), async () => {
        fs.chmodSync(transcript(A), 0o000);
        grow(B);
        askAll();
        fs.chmodSync(transcript(A), 0o644);
        same("readable again");
      });
      askAll();
      fs.chmodSync(transcript(A), 0o000);
      assert.deepEqual(storeSays("claude"), theirs);
    });
  });

  test("keeps no session that changed in the last minutes", async () => {
    await changing(transcript(B), async () => {
      const now = Date.now() / 1000;
      fs.utimesSync(transcript(B), now, now);
      askAll();
      assert.deepEqual(readSince(askAll), [`claude:${B}`]);
      same("running");
    });
  });

  test("gives what sessions are without their records", () => {
    const of = (onRecord: ((r: SourceRecord) => void) | null) =>
      HOSTS.flatMap((host) => {
        const all = READERS[host].discover(READERS[host].home());
        const { sessions } = readAll(all, onRecord, () => false, { lean: true });
        return all.map((s) => plain(sessions.get(s.id)));
      });
    const cold = of(null);
    assert.deepEqual(of(null), cold);
    assert.deepEqual(
      of(() => {}),
      cold,
    );
  });

  test("leaves out what a result that succeeded says, unless it names a pull request or a commit, or opens an MCP tool's answer", () => {
    const N = "9999ffff-0000-4000-8000-000000000009";
    const url = "https://github.com/acme/shop/pull/12";
    const s = session(N, shop, { tag: "lean" })
      .prompt("2026-11-06T09:00:00.000Z", "Open it")
      .call("2026-11-06T09:00:01.000Z", "toolu_a", "Bash", { command: "cat jams" })
      .result("2026-11-06T09:00:02.000Z", "toolu_a", "fig, plum")
      .call("2026-11-06T09:00:03.000Z", "toolu_b", "Bash", { command: "gh pr create" })
      .result("2026-11-06T09:00:04.000Z", "toolu_b", url)
      .call("2026-11-06T09:00:05.000Z", "toolu_c", "Bash", { command: "false" })
      .result("2026-11-06T09:00:06.000Z", "toolu_c", "Exit code 1", true)
      .call("2026-11-06T09:00:07.000Z", "toolu_d", "mcp__lab__test_run", { classes: ["JamTest"] })
      .result("2026-11-06T09:00:08.000Z", "toolu_d", "Ran 2 tests (2 passed).\nJamTest>>#testFig")
      .call("2026-11-06T09:00:09.000Z", "toolu_e", "Bash", { command: "npm test" })
      .result(
        "2026-11-06T09:00:10.000Z",
        "toolu_e",
        "Command was moved to the background (ID: b1).\nOutput is in b1.log",
      )
      .call("2026-11-06T09:00:11.000Z", "toolu_f", "Bash", { command: "npm test" })
      .result(
        "2026-11-06T09:00:12.000Z",
        "toolu_f",
        "Command did not complete within its 120s timeout and was moved to the background (ID: b2).\nOutput is in b2.log",
      );
    const file = add(N, s.lines);
    try {
      const { records } = storeSays("claude", [N]).get(N)!;
      const said = records
        .map((r) => JSON.parse(r) as SourceRecord)
        .flatMap((r) => (r.type === "result" ? [r.content] : []));
      assert.deepEqual(said, [
        null,
        url,
        "Exit code 1",
        "Ran 2 tests (2 passed).",
        "Command was moved to the background (ID: b1).",
        "Command did not complete within its 120s timeout and was moved to the background (ID: b2).",
      ]);
      assert.ok(
        records.some((r) => r.includes("cat jams")),
        "a call keeps its arguments",
      );
    } finally {
      fs.rmSync(file);
    }
  });

  test("is its user's file alone, and none where it is off", { skip: process.platform === "win32" }, () => {
    askAll();
    for (const f of [storeFile()!, `${storeFile()!}-wal`])
      if (fs.existsSync(f)) assert.equal(fs.statSync(f).mode & 0o777, 0o600, f);
    const was = process.env[CACHE_ENV];
    try {
      process.env[CACHE_ENV] = "off";
      assert.equal(storeFile(), null);
      same("off");
      assert.deepEqual(
        fs.readdirSync(path.join(tmp, "store")).filter((f) => !f.startsWith("sessions-")),
        [],
      );
    } finally {
      process.env[CACHE_ENV] = was;
    }
  });

  test("makes anew a store of another shape, and one that is no database", () => {
    askAll();
    closeStore();
    const db = new DatabaseSync(storeFile()!);
    db.exec("PRAGMA user_version = 1");
    db.close();
    same("another shape");
    closeStore();
    for (const f of fs.readdirSync(path.join(tmp, "store"))) fs.rmSync(path.join(tmp, "store", f));
    fs.writeFileSync(storeFile()!, "no database ".repeat(1000));
    same("no database");
    closeStore();
    assert.deepEqual(readSince(askAll), []);
  });

  for (const [what, damage] of [
    ["a part that does not read", "UPDATE part SET records = x'1f8b0800'"],
    [
      "a part that is another session's",
      "UPDATE part SET records = (SELECT records FROM part ORDER BY entry DESC LIMIT 1)",
    ],
    ["a part that is gone", "DELETE FROM part"],
  ])
    test(`says that the store is damaged at ${what}, and reads the transcripts the next time`, () => {
      askAll();
      const db = new DatabaseSync(storeFile()!);
      db.exec(damage);
      db.close();
      assert.throws(askAll, /damaged/);
      same("after it");
    });

  for (const [what, damage] of [
    ["a session that does not read", "UPDATE entry SET sessions = '[{'"],
    ["a table that is gone", "DROP TABLE share"],
  ])
    test(`reads on without a store damaged at ${what}, and makes it anew`, () => {
      askAll();
      closeStore();
      const db = new DatabaseSync(storeFile()!);
      db.exec(damage);
      db.close();
      same(what);
      closeStore();
      same("made anew");
      assert.deepEqual(readSince(askAll), []);
    });

  test("makes anew a store that was removed while it is open", (t) => {
    if (process.platform === "win32") return t.skip("Windows removes no open file");
    askAll();
    // With the files SQLite keeps beside it left, as of a process that runs.
    const other = new DatabaseSync(storeFile()!);
    try {
      other.prepare("SELECT count(*) FROM entry").get();
      fs.rmSync(storeFile()!);
      same("removed under an open one");
      assert.deepEqual(readSince(askAll), []);
    } finally {
      other.close();
    }
  });

  test("makes anew a store that was removed but for its log", () => {
    const dir = path.join(tmp, "store");
    askAll();
    closeStore();
    fs.rmSync(storeFile()!);
    for (const beside of ["-wal", "-shm"]) fs.writeFileSync(`${storeFile()!}${beside}`, "left by another");
    same("removed, its log left");
    closeStore();
    assert.ok(fs.readdirSync(dir).includes(path.basename(storeFile()!)));
    assert.deepEqual(readSince(askAll), []);
  });

  test("keeps files with numbers as large as those Windows gives", () => {
    const statSync = fs.statSync;
    const large = mock.method(fs, "statSync", (...args: Parameters<typeof statSync>) => {
      const st = statSync(...args) as fs.Stats;
      st.ino += 2 ** 60;
      return st;
    });
    try {
      same("large numbers");
      closeStore();
      assert.deepEqual(readSince(askAll), []);
    } finally {
      large.mock.restore();
    }
  });

  test("reads on without keeping while another command writes the store", async () => {
    setBounds({ wait: 50 });
    askAll();
    closeStore();
    const other = new DatabaseSync(storeFile()!);
    try {
      other.exec("BEGIN IMMEDIATE");
      same("held");
      await changing(transcript(B), async () => {
        grow(B);
        same("held, and one that grew");
        other.exec("ROLLBACK");
        closeStore();
        same("let go");
        assert.deepEqual(readSince(askAll), []);
      });
    } finally {
      other.close();
    }
  });

  test("removes the stores of other versions once none has used them for days, whenever it opens its own", () => {
    const dir = path.join(tmp, "store");
    fs.mkdirSync(dir, { recursive: true });
    const days = (n: number) => Date.now() / 1000 - n * 86400;
    for (const [name, at] of [
      ["sessions-0.1.0.db", days(9)],
      ["sessions-0.1.0.db-wal", days(9)],
      ["sessions-0.1.0.db-shm", days(9)],
      ["sessions-0.1.0.db-journal", days(9)],
      // One whose last writes are in its log only.
      ["sessions-0.2.0.db", days(9)],
      ["sessions-0.2.0.db-wal", days(1)],
      ["sessions-0.1.1-next.2.db", days(1)],
      ["sessions-0.1.1-next.2.db-shm", days(9)],
      // What SQLite kept beside a store that is gone, and of one that may
      // be made anew meanwhile; and of another database.
      ["sessions-0.3.0.db-wal", days(9)],
      ["sessions-0.3.0.db-shm", days(9)],
      ["sessions-0.3.0.db-journal", days(4)],
      ["sessions-0.4.0.db-wal", days(1)],
      ["notes.db-wal", days(9)],
      ["sessions.txt", days(9)],
    ] as [string, number][]) {
      fs.writeFileSync(path.join(dir, name), "");
      fs.utimesSync(path.join(dir, name), at, at);
    }
    const others = () =>
      fs
        .readdirSync(dir)
        .filter((f) => !f.startsWith(path.basename(storeFile()!)))
        .sort();
    askAll();
    assert.deepEqual(others(), [
      "notes.db-wal",
      "sessions-0.1.1-next.2.db",
      "sessions-0.1.1-next.2.db-shm",
      "sessions-0.2.0.db",
      "sessions-0.2.0.db-wal",
      "sessions-0.4.0.db-wal",
      "sessions.txt",
    ]);
    // And when this one is opened again, once the other is unused for days;
    // this one, unused as long, is kept.
    fs.utimesSync(path.join(dir, "sessions-0.1.1-next.2.db"), days(4), days(4));
    const own = storeFile()!;
    closeStore();
    for (const f of [own, `${own}-wal`]) if (fs.existsSync(f)) fs.utimesSync(f, days(9), days(9));
    const ino = fs.statSync(own).ino;
    askAll();
    assert.equal(fs.statSync(own).ino, ino);
    assert.deepEqual(others(), [
      "notes.db-wal",
      "sessions-0.2.0.db",
      "sessions-0.2.0.db-wal",
      "sessions-0.4.0.db-wal",
      "sessions.txt",
    ]);
  });

  test("reads a first time in small batches as at once, and goes on from what one that stopped kept", () => {
    setBounds({ read: 1 });
    same("a session at a time");
    closeStore();
    fs.rmSync(path.join(tmp, "store"), { recursive: true });
    const reader = READERS.claude;
    let left = 2;
    READERS.claude = {
      ...reader,
      read: (...args) => {
        if (left-- === 0) throw new Error("stopped");
        return reader.read(...args);
      },
    };
    try {
      assert.throws(() => storeSays("claude"), /stopped/);
    } finally {
      READERS.claude = reader;
    }
    closeStore();
    const all = readerSays("claude").size;
    assert.equal(readSince(() => same("gone on")).filter((r) => r.startsWith("claude:")).length, all - 2);
  });

  test("takes what telemetry counts of a compaction once it is there, and as it is then", () => {
    const X = "9999eeee-0000-4000-8000-00000000000c";
    const at = (t: string) => ({ sessionId: X, timestamp: `2026-11-06T09:${t}.000Z`, cwd: shop });
    const file = add(
      X,
      session(X, shop, { tag: "compacted" })
        .prompt("2026-11-06T09:00:00.000Z", "Sort the jams")
        .call("2026-11-06T09:00:01.000Z", "toolu_c1", "Bash", { command: "ls jams" })
        .raw({
          ...at("10:00"),
          type: "system",
          subtype: "compact_boundary",
          uuid: "compacted-1",
          compactMetadata: { trigger: "auto", preTokens: 5000, durationMs: 20000 },
        })
        .raw({
          ...at("10:01"),
          type: "user",
          uuid: "compacted-2",
          isCompactSummary: true,
          message: { role: "user", content: "The jams are sorted" },
        }).lines,
    );
    const telemetry = path.join(tmp, "compactions.jsonl");
    const count = (output: number) => {
      const of = {
        "event.name": "api_request",
        query_source: "compact",
        "session.id": X,
        request_id: "req_C",
        "event.timestamp": "2026-11-06T09:09:58.000Z",
        model: "claude-opus-4-5",
        input_tokens: 777,
        output_tokens: output,
      };
      const attributes = Object.entries(of).map(([key, v]) => ({
        key,
        value: typeof v === "number" ? { intValue: String(v) } : { stringValue: v },
      }));
      fs.writeFileSync(
        telemetry,
        `${JSON.stringify({ resourceLogs: [{ scopeLogs: [{ logRecords: [{ attributes }] }] }] })}\n`,
      );
    };
    const was = process.env[TELEMETRY_ENV];
    try {
      same("no telemetry");
      count(888);
      process.env[TELEMETRY_ENV] = telemetry;
      closeStore();
      same("telemetry");
      assert.match(storeSays("claude").get(X)!.records.join(), /"output":888/);
      count(999);
      closeStore();
      same("telemetry that changed");
      assert.match(storeSays("claude").get(X)!.records.join(), /"output":999/);
      assert.deepEqual(readSince(askAll), []);
    } finally {
      if (was === undefined) delete process.env[TELEMETRY_ENV];
      else process.env[TELEMETRY_ENV] = was;
      fs.rmSync(file);
    }
  });

  test("tells whose the records of a fork of a fork are while those it copied go and come back", () => {
    const [G, M, K] = ["aaaa", "bbbb", "cccc"].map((x) => `019b0000-0000-7000-8000-00000000${x}`);
    const turn = (r: Rollout, day: string, n: number) =>
      r
        .add(`${day}T09:0${n}:00.000Z`, "turn_context", { turn_id: `t${n}`, cwd: "/w", model: "gpt-5.5" })
        .event(`${day}T09:0${n}:00.000Z`, { type: "task_started", turn_id: `t${n}` })
        .user(`${day}T09:0${n}:01.000Z`, `Prompt ${n}`, `u${n}`)
        .call(`${day}T09:0${n}:02.000Z`, `call_${n}`, "exec_command", { cmd: `ls ${n}` })
        .output(`${day}T09:0${n}:03.000Z`, `call_${n}`, "Process exited with code 0");
    const made: string[] = [];
    let from: Rollout | undefined;
    for (const [i, id] of [G, M, K].entries()) {
      const t = `2026-11-0${i + 1}T08:00:00.000Z`;
      const r = new Rollout(id).add(t, "session_meta", meta(id, t, "/w", from && { forked_from_id: from.thread }));
      if (from) r.lines.push(...from.lines.slice(1).map((l) => ({ ...l, timestamp: t })));
      r.ordinal = r.lines.length;
      from = turn(r, t.slice(0, 10), i + 1);
      made.push(write(env.CODEX_HOME, id, t, r.lines, false));
      const at = Date.parse(t) / 1000 + 7200;
      fs.utimesSync(made[i], at, at);
    }
    const away = (i: number) => path.join(tmp, `away-${i}`);
    try {
      same("all there");
      for (const i of [0, 1]) {
        fs.renameSync(made[i], away(i));
        same(`without ${i}`);
        fs.renameSync(away(i), made[i]);
        same(`with ${i} again`);
      }
      assert.deepEqual(readSince(askAll), []);
    } finally {
      for (const f of made) fs.rmSync(f, { force: true });
    }
  });

  test("reads again the thread Codex gave a name, and no other", async () => {
    askAll();
    const index = path.join(env.CODEX_HOME, "session_index.jsonl");
    await changing(index, async () => {
      fs.appendFileSync(
        index,
        `${JSON.stringify({ id: CODEX.fork, thread_name: "The shelves", updated_at: "2026-12-01T00:00:00Z" })}\n`,
      );
      assert.deepEqual(readSince(askAll), [`codex:${CODEX.fork}`]);
      same("named");
    });
  });

  test("gives sessions two files hold under one id as their reader does", async () => {
    const X = "9999eeee-0000-4000-8000-00000000000d";
    const first = add(X, session(X, shop, { tag: "one" }).prompt("2026-11-06T09:00:00.000Z", "Weigh the figs").lines);
    const dir = path.join(path.dirname(first), "..", "-another-worktree");
    fs.mkdirSync(dir);
    const second = path.join(dir, `${X}.jsonl`);
    const more = session(X, "/w/other", { tag: "two" })
      .raw({ type: "custom-title", customTitle: "The figs", sessionId: X })
      .prompt("2026-11-06T10:00:00.000Z", "Weigh them again");
    fs.writeFileSync(second, more.lines.map((l) => `${JSON.stringify(l)}\n`).join(""));
    fs.utimesSync(second, Date.parse("2026-11-06T10:00:00Z") / 1000, Date.parse("2026-11-06T10:00:00Z") / 1000);
    try {
      const both = () => assert.deepEqual(storeSays("claude", [X]), new Map([[X, readerSays("claude").get(X)!]]));
      same("two files", true);
      both();
      append(
        second,
        `${JSON.stringify(session(X, "/w/other", { tag: "three" }).prompt("2026-11-06T10:30:00.000Z", "And the plums").lines[0])}\n`,
      );
      both();
      same("one grew", true);
    } finally {
      fs.rmSync(dir, { recursive: true });
      fs.rmSync(first);
    }
  });

  test("answers for the others when a transcript goes while it is read, or cannot be", async () => {
    askAll();
    await changing(transcript(A), async () => {
      grow(A);
      fs.chmodSync(transcript(A), 0o000);
      const [theirs, ours] = [readerSays("claude"), storeSays("claude", [F])];
      assert.deepEqual(ours.get(F), theirs.get(F));
      const keysOf = READERS.claude.keysOf!;
      // Gone between the listing and the reading of its keys.
      READERS.claude.keysOf = (file, from) => {
        if (file === transcript(A)) throw Object.assign(new Error("gone"), { code: "ENOENT", syscall: "open" });
        return keysOf(file, from);
      };
      try {
        assert.deepEqual(storeSays("claude", [F]).get(F), theirs.get(F));
      } finally {
        READERS.claude.keysOf = keysOf;
      }
    });
  });

  test("finds the uuid of a record at the end of its line", () => {
    const X = "9999eeee-0000-4000-8000-00000000000e",
      Y = "9999eeee-0000-4000-8000-00000000000f";
    // The fields in another order, so that the uuid's is the last.
    const last = (l: Line) => {
      const { uuid, ...rest } = l as { uuid: string };
      return { ...rest, uuid } as unknown as Line;
    };
    const x = session(X, shop, { tag: "end" }).prompt("2026-11-06T09:00:00.000Z", "Sort the plums").lines.map(last);
    const y = session(Y, shop, { tag: "end2" }).prompt("2026-11-06T10:00:00.000Z", "Sort them again").lines;
    const files = [add(X, x), add(Y, [...x, ...y])];
    try {
      same("at the end");
    } finally {
      for (const f of files) fs.rmSync(f);
    }
  });

  test("reads for a command asked while it hands on records without the store", () => {
    const all = READERS.claude.discover(READERS.claude.home());
    let first = true,
      inner = 0,
      outer = 0;
    const n = [...readerSays("claude").values()].reduce((k, g) => k + g.records.length, 0);
    readAll(
      all,
      () => {
        outer++;
        if (!first) return;
        first = false;
        readAll(all, () => inner++, undefined, { lean: true });
      },
      undefined,
      { lean: true },
    );
    assert.deepEqual([outer, inner], [n, n]);
  });

  test("answers two commands that make it at once as none does", async () => {
    const dir = path.join(tmp, "both");
    const line = ["cost", "--all", "--by", "session"];
    const run = () =>
      new Promise<string>((resolve, reject) => {
        const p = spawn(process.execPath, ["--conditions=timeline-source", BIN, ...line], {
          cwd: shop,
          env: machine(dir),
        });
        let out = "",
          err = "";
        p.stdout.on("data", (d: Buffer) => (out += d.toString()));
        p.stderr.on("data", (d: Buffer) => (err += d.toString()));
        p.on("close", (code) => (code === 0 ? resolve(out.trim()) : reject(new Error(err))));
      });
    const theirs = cli(line);
    assert.deepEqual(await Promise.all([run(), run(), run()]), [theirs, theirs, theirs]);
    assert.equal(await run(), theirs);
  });
});

describe("what the MCP server keeps in memory", () => {
  beforeEach(() => {
    // With no store, so that what is not in memory is read again.
    process.env[CACHE_ENV] = "off";
    keepReads();
  });
  afterEach(() => {
    keepReads(false);
    process.env[CACHE_ENV] = path.join(tmp, "store");
  });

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
        else forgetKept();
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
        else forgetKept();
        assert.equal((await together([["calls", { session: K, tool: ["Read"], by: ["tool"] }]]))[0], theirs);
      }
    } finally {
      for (const f of files) fs.rmSync(f);
    }
  });

  test("reads again a transcript that grew, and answers as the command line does", async () => {
    const before = await together(asked);
    await changing(transcript(A), async () => {
      grow(A);
      const grown = await together(asked);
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
    await changing(transcript(A), () =>
      changing(transcript(B), async () => {
        for (const id of [A, B]) fs.chmodSync(transcript(id), 0o000);
        assert.deepEqual(await ask(), theirs());
        for (const id of [A, B]) fs.chmodSync(transcript(id), 0o644);
        const read = theirs();
        assert.deepEqual(await ask(), read);
        // What it kept of them stands while they are as they were.
        for (const id of [A, B]) fs.chmodSync(transcript(id), 0o000);
        assert.deepEqual(await ask(), read);
      }),
    );
  });

  test("reads again a Codex thread that grew, with those that copied it only, and answers as the command line does", async () => {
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
      append(file, more.lines.map((l) => JSON.stringify(l) + "\n").join(""));
      reads = [];
      const grown = await together(asked);
      assert.ok(reads.includes(`codex:${CODEX.main}`), reads.join());
      for (const read of reads) assert.ok(read.startsWith("codex:"), read);
      assert.deepEqual(grown, lines());
      assert.notDeepEqual(grown, before);
    });
  });

  test("answers as the command line does while the thread a Codex fork copied cannot be read, and after", async () => {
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

  test("reads again a transcript that could not be read, once it can", async (t) => {
    if (process.platform === "win32") return t.skip("Windows reads a file whatever its mode");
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
    } finally {
      fs.renameSync(away, file);
    }
  });

  test("reads on a session at work from where it stopped, and gives what its reader does", async () => {
    await changing(transcript(B), async () => {
      // A fork at work: its parent is read for its sake.
      const atWork = () => {
        const now = Date.now() / 1000;
        fs.utimesSync(transcript(B), now, now);
      };
      atWork();
      same("at work", true);
      for (const tag of ["on1", "on2"]) {
        grow(B, "\r\n", tag);
        atWork();
        // F, which shares records with it, depends on its files: read again.
        assert.deepEqual(readSince(askAll), [`claude:${F}`], "what it added is read on, not read again");
        same(`grown ${tag}`, true);
      }
      // Not only grown: read again.
      fs.writeFileSync(transcript(B), fs.readFileSync(transcript(B)).subarray(0, -40));
      atWork();
      assert.deepEqual(readSince(askAll), [`claude:${B}`, `claude:${F}`]);
      same("cut", true);
      // Its last line has no line break: a line being written, until the
      // session stops. Then it is read whole.
      const ago = Date.now() / 1000 - 3600;
      fs.utimesSync(transcript(B), ago, ago);
      assert.deepEqual(readSince(askAll), [`claude:${B}`, `claude:${F}`]);
      same("stopped", true);
    });
  });

  test("keeps no more than its bound, and answers the same", async () => {
    for (const bound of [1, 20_000]) {
      forgetKept();
      keepReads(true, bound);
      assert.deepEqual(await together(asked), lines());
      assert.ok(kept().bytes <= bound, `${kept().bytes} bytes kept`);
      assert.deepEqual(await together(asked), lines());
    }
    keepReads(false);
    assert.deepEqual(kept(), { sessions: 0, bytes: 0 });
  });

  test("forgets what it kept after some time without a question", async () => {
    mock.timers.enable({ apis: ["setTimeout"] });
    try {
      await together(asked.slice(0, 1));
      assert.ok(kept().bytes > 0);
      mock.timers.tick(10 * 60_000);
      assert.deepEqual(kept(), { sessions: 0, bytes: 0 });
    } finally {
      mock.timers.reset();
    }
  });
});

test("a checkout that runs from its sources keeps a store of its own, apart from the release's", () => {
  assert.equal(storeName("1.2.0", null), "sessions-1.2.0.db");
  const one = storeName("1.2.0", "/work/cat"),
    two = storeName("1.2.0", "/work/cat/.worktrees/fix");
  assert.match(one, /^sessions-1\.2\.0\+[\w-]{8}\.db$/);
  assert.notEqual(one, two);
  // These tests run from the sources, in this checkout.
  const was = process.env[CACHE_ENV];
  process.env[CACHE_ENV] = path.join(tmp, "named");
  try {
    assert.equal(path.basename(storeFile()!), storeName(packageVersion(), path.resolve(import.meta.dirname, "..")));
  } finally {
    process.env[CACHE_ENV] = was;
  }
});
