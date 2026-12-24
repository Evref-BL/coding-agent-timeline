// The agents' commands, on made-up transcripts: whose words a search finds,
// its limits and counts, the references show and resolve take back, forks,
// subagents, what is blanked, what is said of what cannot be found, and the
// bounds of what is printed. Each test reads sessions of its own folders, so
// that none depends on another. The keys are made here, not written out, so
// that no scanner takes this file for one holding secrets.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, describe, test } from "node:test";
import {
  MIN_SIZE,
  isMissing,
  numbered,
  parseQuery,
  parseRef,
  personPrompt,
  resolve,
  search,
  sessions,
  show,
} from "../lib/access.ts";
import type {
  Hit,
  Item,
  Missing,
  OutlineAnswer,
  ResolveAnswer,
  SearchAnswer,
  SessionLine,
  SessionsAnswer,
  TurnAnswer,
  UnreadableLine,
} from "../lib/access.ts";
import { BuildError } from "../lib/errors.ts";
import { folderOf, makeFixture, put, session, text, write } from "./fixture/make.ts";
import { withEnv } from "./fixture/env.ts";

process.env.TZ = "Europe/Paris";
const BIN = path.join(import.meta.dirname, "..", "bin", "coding-agent-timeline.ts");

const random = (n: number, chars = "aZ3kQ9xP2mW7vB5nR8tL4yD6") =>
  Array.from({ length: n }, (_, i) => chars[(i * 7 + (i >> 2)) % chars.length]).join("");
const GITHUB = "ghp_" + random(36),
  ANTHROPIC = "sk-ant-api03-" + random(40);

// The fixture's sessions, and this file's own, in folders named as Claude
// Code names them, after the folder each started in.
const A = "aaaa1111-0000-4000-8000-000000000001",
  B = "bbbb2222-0000-4000-8000-000000000002",
  F = "ffff6666-0000-4000-8000-000000000006",
  P1 = "1111aaaa-0000-4000-8000-0000000000a1",
  P2 = "2222bbbb-0000-4000-8000-0000000000b2",
  P3 = "3333cccc-0000-4000-8000-0000000000c3",
  P4 = "4444dddd-0000-4000-8000-0000000000d4",
  R = "5555eeee-0000-4000-8000-0000000000e5";
/** A session id of this file's own, the start of each its own. */
const sid = (n: number) => `${(0xc0de0000 + n).toString(16)}-0000-4000-8000-${String(n).padStart(12, "0")}`;
const ref = (id: string, ...rest: string[]) => [`claude:${id}`, ...rest].join("/");

let tmp: string, home: string, proj: string, projects: string, codexHome: string, copilotHome: string;
const transcript = (cwd: string, id: string) => path.join(projects, folderOf(cwd), `${id}.jsonl`);
const at = (...parts: string[]) => path.join(home, ...parts);

/** A session's transcript in the folder it started in. */
const putIn = (cwd: string, id: string, lines: Parameters<typeof write>[1]) => {
  fs.mkdirSync(cwd, { recursive: true });
  put(transcript(cwd, id), lines);
};

const minute = (base: string, i: number, k = 0) => new Date(Date.parse(base) + i * 3000 + k * 1000).toISOString();

before(() => {
  tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "coding-agent-timeline-access-")));
  fs.mkdirSync(path.join(tmp, "machine"));
  const env = makeFixture(path.join(tmp, "machine"));
  projects = path.join(env.CLAUDE_CONFIG_DIR, "projects");
  process.env.CLAUDE_CONFIG_DIR = env.CLAUDE_CONFIG_DIR;
  // The fixture's other hosts' sessions are their own tests': these read
  // Claude Code's alone. Antigravity keeps its own in the home folder.
  process.env.CODEX_HOME = path.join(tmp, "no-codex");
  process.env.COPILOT_HOME = path.join(tmp, "no-copilot");
  process.env.HOME = process.env.USERPROFILE = path.join(tmp, "no-home");
  codexHome = env.CODEX_HOME;
  copilotHome = env.COPILOT_HOME;
  home = env.HOME;
  proj = at("proj");
  for (const d of ["proj/sub", "proj/deeper/nowhere", "proj-old", "empty/inner"])
    fs.mkdirSync(at(d), { recursive: true });

  // P1: the person's words beside what the host adds, a call that prints a
  // key, and a subagent.
  const p1 = session(P1, proj)
    .prompt("2026-11-10T09:00:00.000Z", "<system-reminder>The quince rule</system-reminder>\nBake the marmalade tart")
    .say("2026-11-10T09:00:05.000Z", [text("The marmalade tart is in the oven.")])
    .call("2026-11-10T09:00:06.000Z", "toolu_p101", "Bash", { command: `oven --key ${ANTHROPIC} --marmalade` })
    .result("2026-11-10T09:00:07.000Z", "toolu_p101", `marmalade baked with ${ANTHROPIC}`)
    .prompt("2026-11-10T09:01:00.000Z", "Caveat: the marmalade quince is the host's.", { isMeta: true })
    .prompt("2026-11-10T09:02:00.000Z", `Push it with ${GITHUB} to the marmalade repo`)
    .call("2026-11-10T09:02:05.000Z", "toolu_p102", "Agent", { description: "Count jars", prompt: "Count the jars" })
    .result("2026-11-10T09:03:00.000Z", "toolu_p102", [text("Three marmalade jars.")], false, {
      toolUseResult: { status: "completed", agentId: "p1sub" },
    })
    .call("2026-11-10T09:03:05.000Z", "toolu_p103", "Read", { file_path: "missing.md" })
    .result("2026-11-10T09:03:06.000Z", "toolu_p103", "File does not exist: marmalade", true)
    .prompt("2026-11-10T09:04:00.000Z", "This session is being continued: the marmalade summary.", {
      isCompactSummary: true,
    })
    .prompt(
      "2026-11-10T09:05:00.000Z",
      "<task-notification>\n<summary>The marmalade build completed</summary>\n</task-notification>",
      { origin: { kind: "task-notification" } },
    )
    .prompt("2026-11-10T09:06:00.000Z", "<command-name>/review</command-name>\n<command-args>marmalade</command-args>")
    .raw({ type: "custom-title", customTitle: `Marmalade with ${GITHUB}`, sessionId: P1 });
  put(transcript(proj, P1), p1.lines);
  const sub = session(P1, proj, { tag: "s" })
    .prompt("2026-11-10T09:02:10.000Z", "Count the jars of marmalade", { isSidechain: true })
    .call("2026-11-10T09:02:20.000Z", "toolu_p1s1", "Glob", { pattern: "jars/*" }, { sidechain: true })
    .result("2026-11-10T09:02:21.000Z", "toolu_p1s1", "jars/a jars/b jars/c", false, { isSidechain: true })
    .say("2026-11-10T09:02:50.000Z", [text("Three marmalade jars.")], { sidechain: true });
  put(path.join(projects, folderOf(proj), P1, "subagents", "agent-p1sub.jsonl"), sub.lines);

  // P2, in a folder under proj: words at the start of words, and phrases.
  const p2 = session(P2, path.join(proj, "sub"))
    .prompt("2026-11-11T09:00:00.000Z", "Display it")
    .prompt("2026-11-11T09:01:00.000Z", "Playback works")
    .prompt("2026-11-11T09:02:00.000Z", "press the play button");
  put(transcript(path.join(proj, "sub"), P2), p2.lines);

  // P3, in a folder whose name starts as proj's: not under it.
  put(
    transcript(at("proj-old"), P3),
    session(P3, at("proj-old")).prompt("2026-11-12T09:00:00.000Z", "marmalade elsewhere").lines,
  );

  // P4: many matching prompts, a day each, for the limits and the times.
  let p4 = session(P4, proj);
  for (let d = 1; d <= 12; d++)
    p4 = p4.prompt(`2026-11-${String(d).padStart(2, "0")}T12:00:00.000Z`, `the jam item ${d}`);
  put(transcript(proj, P4), p4.lines);

  // R: a session that wrote its history again, its ids the same.
  const r = session(R, proj).prompt("2026-11-13T09:00:00.000Z", "repeat the apricot jam");
  put(transcript(proj, R), [...r.lines, ...r.lines]);
});
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

/** An answer that is no Missing. */
function found<T extends object>(a: object): T {
  assert.ok(!isMissing(a), JSON.stringify(a));
  return a as T;
}
const find = (query: string, o: Partial<Parameters<typeof search>[0]> = {}) =>
  found<SearchAnswer>(search({ query, cwd: proj, ...o }));
const kinds = (hits: Hit[]) => hits.map((h) => `${h.who}:${h.kind}`);
const said = (a: SearchAnswer) => a.hits.map((h) => h.excerpt);
const listed = (a: SessionsAnswer) => a.sessions as SessionLine[];

/** Runs the command line in `cwd`: its status, its JSON answer, and what it
 * wrote to stderr. */
function run(args: string[], cwd = proj, env: Record<string, string> = {}) {
  const r = spawnSync(process.execPath, [BIN, ...args], {
    cwd,
    encoding: "utf8",
    env: { ...process.env, CLAUDE_CODE_SESSION_ID: "", ...env },
  });
  return {
    status: r.status,
    json: r.stdout ? (JSON.parse(r.stdout) as object) : null,
    stdout: r.stdout,
    stderr: r.stderr,
  };
}

describe("search", () => {
  test("finds the person's words, never what the host put before them", () => {
    const hits = find("marmalade").hits;
    assert.deepEqual(kinds(hits).sort(), ["agent:text", "user:command", "user:human", "user:human"].sort());
    const tart = hits.find((h) => h.excerpt.includes("tart") && h.who === "user")!;
    assert.equal(tart.excerpt, "Bake the marmalade tart");
    assert.equal(tart.ref, ref(P1, "1111aaaa-u001"));
    // The reminder's words are the host's: no one's prompt holds them.
    assert.deepEqual(find("quince rule", { who: ["user"] }).hits, []);
  });

  test("finds what the host adds only when asked, and never the person's words as the host's", () => {
    const host = find("marmalade", { who: ["host"] }).hits;
    assert.deepEqual(kinds(host).sort(), ["host:context", "host:notification", "host:summary"]);
    assert.deepEqual(find("tart", { who: ["host"] }).hits, []);
    assert.deepEqual(kinds(find("marmalade", { kinds: ["summary"] }).hits), ["host:summary"]);
    assert.deepEqual(kinds(find("marmalade", { who: ["user"], kinds: ["command"] }).hits), ["user:command"]);
  });

  test("finds a tool's results, with its tool, and a subagent's words, marked", () => {
    const tool = find("marmalade", { who: ["tool"] }).hits;
    assert.deepEqual(
      tool.map((h) => [h.kind, h.tool, h.ref]),
      [
        ["error", "Read", ref(P1, "toolu_p103")],
        ["result", "Agent", ref(P1, "toolu_p102")],
        ["result", "Bash", ref(P1, "toolu_p101")],
      ],
    );
    const a = find("marmalade", { who: ["subagent"] });
    assert.deepEqual(
      a.hits.map((h) => [h.kind, h.subagent, h.ref]),
      [
        ["text", "agent-p1sub", ref(P1, "agent-p1sub", "1111aaaa-s006")],
        ["task", "agent-p1sub", ref(P1, "agent-p1sub", "1111aaaa-s001")],
      ],
    );
    // Each hit's session is said once, by the reference its own starts with.
    assert.deepEqual(a.sessions, { [ref(P1)]: { project: "proj", title: "Marmalade with [redacted secret]" } });
  });

  test("matches each word at the start of a word, in any case and order, and a phrase as written", () => {
    const words = (q: string) => said(find(q));
    assert.deepEqual(words("play"), ["press the play button", "Playback works"]);
    assert.deepEqual(words("button PLAY"), ["press the play button"]);
    assert.deepEqual(words('"the play"'), ["press the play button"]);
    assert.deepEqual(words('"play the"'), []);
    assert.deepEqual(words("lay"), []);
    assert.deepEqual(
      parseQuery('"a  phrase" word').map((t) => t.raw),
      [["a", "phrase"], ["word"]],
    );
  });

  test("leaves out no line its matching would take, whatever the case of its letters", () => {
    const dir = at("unicode");
    putIn(
      dir,
      sid(1),
      session(sid(1), dir)
        .prompt("2026-11-01T09:00:00.000Z", "Book a flight to İstanbul")
        .say("2026-11-01T09:00:05.000Z", [text("The flight to İstanbul is booked.")])
        .ran("2026-11-01T09:00:06.000Z", "toolu_u1", "Bash", { command: "book" }, "booked: İstanbul, seat 4K")
        .say("2026-11-01T09:00:08.000Z", [text("At 300 K the ſtate is fine.")]).lines,
    );
    const q = (query: string) => kinds(find(query, { cwd: dir, who: ["user", "agent", "tool"] }).hits).sort();
    assert.deepEqual(q("İstanbul"), ["agent:text", "tool:result", "user:human"]);
    assert.deepEqual(q("state"), ["agent:text"]);
    assert.deepEqual(q("300 k"), ["agent:text"]);
  });

  test("answers the newest hits first, as many as the limit, and counts the others", () => {
    const a = find("item", { limit: 3 });
    assert.deepEqual(said(a), ["the jam item 12", "the jam item 11", "the jam item 10"]);
    assert.equal(a.more, 9);
    const range = find("item", { since: Date.UTC(2026, 10, 3) / 1000, until: Date.UTC(2026, 10, 5) / 1000 });
    assert.deepEqual(said(range), ["the jam item 4", "the jam item 3"]);
    assert.equal(range.more, 0);
  });

  test("counts once a record a session wrote twice", () => {
    assert.equal(find("apricot").hits.length, 1);
  });

  test("looks in the sessions started in the current folder or under it, else in the nearest above", () => {
    const a = find("marmalade");
    assert.deepEqual(a.scope, { dir: proj, sessions: 4 });
    assert.ok(!said(a).some((e) => e.includes("elsewhere")));
    const deeper = find("item", { cwd: path.join(proj, "deeper", "nowhere"), limit: 1 });
    assert.deepEqual(deeper.scope, { dir: proj, sessions: 4 });
    const all = find("marmalade", { all: true, cwd: at("proj-old") });
    const every = found<SessionsAnswer>(sessions({ all: true, limit: 1000 }));
    assert.deepEqual(all.scope, { all: true, sessions: every.scope.sessions });
    assert.ok(said(all).includes("marmalade elsewhere"));
    const one = find("marmalade", { session: P1.slice(0, 8) });
    assert.deepEqual(one.scope, { session: ref(P1), sessions: 1 });
    assert.deepEqual(find("marmalade", { project: "proj-old" }).scope, { project: "proj-old", sessions: 1 });
  });

  test("chooses the folder from the sessions started there, whatever the time asked for", () => {
    const shop = at("w", "shop"),
      other = at("w", "other");
    putIn(shop, sid(2), session(sid(2), shop).prompt("2026-11-01T09:00:00.000Z", "apple pie in the shop").lines);
    putIn(other, sid(3), session(sid(3), other).prompt("2026-12-01T09:00:00.000Z", "apple tart elsewhere").lines);
    const since = new Date("2026-11-15T00:00:00").getTime() / 1000;
    const a = find("apple", { cwd: shop, since });
    assert.deepEqual([a.scope, a.hits], [{ dir: shop, sessions: 0 }, []]);
    const l = found<SessionsAnswer>(sessions({ cwd: shop, since }));
    assert.deepEqual([l.scope, l.sessions], [{ dir: shop, sessions: 0 }, []]);
    assert.deepEqual(said(find("apple", { cwd: shop })), ["apple pie in the shop"]);
  });

  test("never looks above the folder under the home folder, and in it only at what started there", () => {
    withEnv({ HOME: home, USERPROFILE: home }, () => {
      putIn(home, sid(4), session(sid(4), home).prompt("2026-11-01T09:00:00.000Z", "a quick question at home").lines);
      const none = find("marmalade", { cwd: at("empty", "inner") });
      assert.equal(none.hits.length, 0);
      assert.deepEqual(none.scope.sessions, 0);
      assert.match(none.scope.note!, /no session started in .*inner or under it: --all looks in every session/);
      const there = find("question", { cwd: home });
      assert.deepEqual([there.scope, said(there)], [{ dir: home, sessions: 1 }, ["a quick question at home"]]);
      assert.deepEqual(find("marmalade", { cwd: home }).hits, []);
    });
  });

  test("finds a project whose folder name the host cut", () => {
    const deep = at("work", "a-very-long-folder-name-for-a-worktree".repeat(3), "the-checkout-under-review".repeat(3));
    const name = path.basename(deep);
    fs.mkdirSync(deep, { recursive: true });
    const folder = `${folderOf(deep).slice(0, 200)}-1a2b3c`;
    put(
      path.join(projects, folder, `${sid(5)}.jsonl`),
      session(sid(5), deep).prompt("2026-11-01T09:00:00.000Z", "fix the plum bug").lines,
    );
    const a = find("plum", { project: name });
    assert.deepEqual([a.scope.sessions, said(a)], [1, ["fix the plum bug"]]);
  });

  test("leaves out the current turn of the session asking, and keeps its earlier ones", () => {
    const dir = at("asking");
    putIn(dir, sid(6), session(sid(6), dir).prompt("2026-11-01T09:00:00.000Z", "First: the plover bug").lines);
    const asking = session(sid(7), dir)
      .prompt("2026-12-05T08:00:00.000Z", "Earlier here: plover notes")
      .prompt("2026-12-05T09:00:00.000Z", "What did I say about the plover?");
    const sub = session(sid(7), dir, { tag: "s" }).prompt(
      "2026-12-05T09:00:10.000Z",
      "Find what was said of the plover",
      {
        isSidechain: true,
      },
    );
    putIn(dir, sid(7), asking.lines);
    put(path.join(projects, folderOf(dir), sid(7), "subagents", "agent-look.jsonl"), sub.lines);
    const a = find("plover", { cwd: dir, current: sid(7), who: ["user", "subagent"] });
    assert.deepEqual(said(a), ["Earlier here: plover notes", "First: the plover bug"]);
    assert.deepEqual([a.scope.current, a.more], [ref(sid(7)), 0]);
    const cli = run(["search", "plover"], dir, { CLAUDE_CODE_SESSION_ID: sid(7) });
    assert.deepEqual(said(cli.json as SearchAnswer), ["Earlier here: plover notes", "First: the plover bug"]);
  });

  test("blanks keys in what it prints, whole before it is cut", () => {
    const [hit] = find("push").hits;
    assert.equal(hit.excerpt, "Push it with [redacted secret] to the marmalade repo");
    const [baked] = find("baked", { who: ["tool"] }).hits;
    assert.equal(baked.excerpt, "marmalade baked with [redacted secret]");
    const dir = at("secrets");
    putIn(
      dir,
      sid(8),
      session(sid(8), dir)
        .prompt("2026-11-01T09:00:00.000Z", "run it")
        .call("2026-11-01T09:00:01.000Z", "toolu_k1", "Bash", { command: "./deploy" })
        .result(
          "2026-11-01T09:00:02.000Z",
          "toolu_k1",
          `token ${GITHUB}${" ".repeat(1964)}deploy finished` + " log".repeat(400),
        ).lines,
    );
    const a = find("deploy finished", { cwd: dir, who: ["tool"] });
    assert.ok(!JSON.stringify(a).includes(GITHUB.slice(4, 24)), JSON.stringify(a));
    assert.match(a.hits[0].excerpt, /^token \[redacted secret\] deploy finished log/);
  });

  test("cuts an excerpt around the match, on one line, an ellipsis where it was cut", () => {
    const [long] = found<SearchAnswer>(search({ query: "catalogue", all: true })).hits;
    assert.ok(JSON.stringify(long.excerpt).length - 2 <= 200, long.excerpt);
    assert.ok(long.excerpt.startsWith("Write the catalogue: 🍵 tea,"));
    assert.ok(long.excerpt.endsWith("…"));
    const dir = at("long");
    putIn(
      dir,
      sid(9),
      session(sid(9), dir).prompt(
        "2026-11-01T09:00:00.000Z",
        "word ".repeat(200) + "the heron flew" + " on".repeat(100),
      ).lines,
    );
    const [mid] = find("heron", { cwd: dir }).hits;
    assert.match(mid.excerpt, /^….*the heron flew.*…$/);
  });

  test("returns a record a fork copied as the fork's where the session that wrote it is gone", () => {
    const dir = at("forks");
    const parent = sid(10);
    const a = session(parent, dir)
      .prompt("2026-11-01T09:00:00.000Z", "decide the quince policy")
      .say("2026-11-01T09:00:05.000Z", [text("The quince policy is settled.")]);
    putIn(dir, parent, a.lines);
    const forks = [11, 12, 13, 14, 15, 16].map(sid);
    forks.forEach((f, i) =>
      putIn(dir, f, [
        ...a.lines,
        ...session(f, dir, { tag: "f" }).prompt(`2026-11-0${i + 2}T09:00:00.000Z`, "next").lines,
      ]),
    );
    const whole = find("quince", { cwd: dir }).hits;
    assert.equal(whole.length, 2);
    assert.ok(whole.every((h) => h.ref.startsWith(ref(parent) + "/") && h.copy === undefined));
    const file = transcript(dir, parent);
    fs.renameSync(file, file + ".gone");
    try {
      const gone = find("quince", { cwd: dir });
      assert.deepEqual(
        gone.hits.map((h) => h.ref),
        whole.map((h) => h.ref),
      );
      assert.ok(gone.hits.every((h) => h.copy !== undefined && forks.map((f) => ref(f)).includes(h.copy)));
      assert.deepEqual(gone.sessions[ref(parent)].title, "decide the quince policy");
      const missing = resolve(ref(parent)) as Missing;
      assert.equal(missing.copies!.length, 5);
      assert.match(missing.message, /6 forks hold copies of some of its records/);
    } finally {
      fs.renameSync(file + ".gone", file);
    }
  });

  test("names its records by references show and resolve take back, even those written without an id", () => {
    const dir = at("nouuid");
    const lines = session(sid(17), dir)
      .prompt("2026-11-01T09:00:00.000Z", "first prompt about kiwis")
      .say("2026-11-01T09:00:05.000Z", [text("Kiwis are green.")])
      .lines.map((l) => {
        const c = { ...(l as Record<string, unknown>) };
        delete c.uuid;
        return c;
      });
    putIn(dir, sid(17), lines);
    const a = find("kiwis", { cwd: dir });
    assert.equal(a.hits.length, 2);
    for (const h of a.hits) {
      assert.doesNotThrow(() => parseRef(h.ref));
      assert.ok(!isMissing(resolve(h.ref)), h.ref);
    }
  });
});

describe("references", () => {
  test("are spelled from the host, the session's id and the record's own", () => {
    const lines = fs.readFileSync(transcript(proj, P1), "utf8").split("\n").filter(Boolean);
    const records = lines.map((l) => JSON.parse(l) as { uuid?: string; message?: { content?: unknown } });
    const uuid = records.find((o) => JSON.stringify(o.message?.content ?? "").includes("Bake the"))!.uuid!;
    assert.equal(find("tart", { who: ["user"] }).hits[0].ref, `claude:${P1}/${uuid}`);
    assert.deepEqual(parseRef(`claude:${P1}/agent-p1sub/x`), {
      host: "claude",
      session: P1,
      rest: ["agent-p1sub", "x"],
    });
    assert.deepEqual(parseRef(P1).host, "claude");
    assert.equal(parseRef("codex:x").host, "codex");
    assert.throws(() => parseRef("cursor:x"), /no host "cursor": a reference starts with claude, codex/);
    assert.throws(() => parseRef("claude:a b"), /is no reference/);
  });

  test("survive the session going on and other sessions coming", () => {
    const dir = at("growing");
    const s = sid(18);
    putIn(
      dir,
      s,
      session(s, dir)
        .prompt("2026-11-01T09:00:00.000Z", "Plant the fennel")
        .say("2026-11-01T09:00:05.000Z", [text("The fennel is planted.")]).lines,
    );
    const before = find("fennel", { cwd: dir }).hits.map((h) => h.ref);
    const more = session(s, dir, { tag: "n" })
      .prompt("2026-11-20T09:00:00.000Z", "More fennel, later")
      .say("2026-11-20T09:00:05.000Z", [text("Later fennel.")]);
    fs.appendFileSync(transcript(dir, s), more.lines.map((l) => JSON.stringify(l) + "\n").join(""));
    putIn(dir, sid(19), session(sid(19), dir).prompt("2026-11-21T09:00:00.000Z", "fennel again").lines);
    const after = find("fennel", { cwd: dir, limit: 50 }).hits.map((h) => h.ref);
    for (const r of before) assert.ok(after.includes(r), r);
    for (const r of before) assert.equal(found<TurnAnswer>(show(r)).ref, r);
  });

  test("of a record a fork copied name its parent, which show and resolve answer", () => {
    // B's copies of A's records kept A's session id.
    const copy = found<TurnAnswer>(show(ref(B, "aaaa1111-u001")));
    assert.equal(copy.ref, ref(A, "aaaa1111-u001"));
    assert.equal(copy.session.ref, ref(A));
    // A's own record, read where it is: no copy is named.
    assert.equal(copy.copy, undefined);
    assert.equal(found<ResolveAnswer>(resolve(ref(B, "toolu_a01"))).ref, ref(A, "toolu_a01"));
    // Searched together, a copy is never a hit of its own.
    const hits = found<SearchAnswer>(search({ query: '"price list"', all: true, who: ["user"] })).hits;
    assert.deepEqual(
      hits.map((h) => h.ref),
      [ref(A, "aaaa1111-u001")],
    );
  });

  test("of a record a fork copied under its own id name its parent too", () => {
    assert.equal(found<ResolveAnswer>(resolve(ref(F, "aaaa1111-u001"))).ref, ref(A, "aaaa1111-u001"));
    const own = found<SearchAnswer>(search({ query: "price", session: F, who: ["user"] })).hits;
    assert.deepEqual(
      own.map((h) => h.excerpt),
      ["Another way to list the prices"],
    );
  });

  test("of a subagent open what it was told, did and answered", () => {
    const a = found<TurnAnswer>(show(ref(P1, "agent-p1sub")));
    assert.equal(a.ref, ref(P1, "agent-p1sub", "1111aaaa-s001"));
    assert.deepEqual(
      a.items.map((i) => [i.ref, i.who, i.kind ?? i.call, i.at ?? false]),
      [
        ["agent-p1sub/1111aaaa-s001", "subagent", "task", true],
        ["agent-p1sub/toolu_p1s1", "subagent", "Glob", false],
        ["agent-p1sub/1111aaaa-s006", "subagent", "text", false],
      ],
    );
    // The call that started it names it; a record named without it is found.
    const call = found<TurnAnswer>(show(ref(P1, "toolu_p102"))).items.find((i) => i.at)!;
    assert.equal(call.subagent, "agent-p1sub");
    assert.equal(found<ResolveAnswer>(resolve(ref(P1, "toolu_p1s1"))).ref, ref(P1, "agent-p1sub", "toolu_p1s1"));
    assert.equal(found<ResolveAnswer>(resolve(ref(P1, "agent-p1sub"))).type, "subagent");
  });
});

describe("a call by its time and tool", () => {
  const C = "mcp__plugin_pharo-agent_pharo__class_get";
  let id: string;
  before(() => {
    const dir = at("same-second");
    id = sid(90);
    const s = session(id, dir)
      .prompt("2026-11-05T09:00:00.000Z", "Look at both classes")
      .call("2026-11-05T09:00:10.300Z", "toolu_q2", C, { name: "B" })
      .call("2026-11-05T09:00:10.100Z", "toolu_q1", C, { name: "A" })
      .call("2026-11-05T09:00:10.500Z", "toolu_q3", "Read", { file_path: "a.md" })
      .result("2026-11-05T09:00:11.000Z", "toolu_q1", "A")
      .result("2026-11-05T09:00:11.100Z", "toolu_q2", "B")
      .result("2026-11-05T09:00:11.200Z", "toolu_q3", "a");
    putIn(dir, id, s.lines);
  });

  test("is named by resolve as a page without call ids names it", () => {
    const page = (r: string) => found<ResolveAnswer>(resolve(r)).page;
    assert.equal(page(ref(id, "toolu_q1")), ref(id, "@2026-11-05T09:00:10Z", "class_get"));
    assert.equal(page(ref(id, "toolu_q2")), ref(id, "@2026-11-05T09:00:10Z", "class_get#2"));
    assert.equal(page(ref(id, "toolu_q3")), ref(id, "@2026-11-05T09:00:10Z", "Read"));
    assert.equal(page(ref(P1, "toolu_p1s1")), ref(P1, "agent-p1sub", "@2026-11-10T09:02:20Z", "Glob"));
    assert.equal(page(ref(id)), undefined);
  });

  test("opens in show and resolve, which name it by its id", () => {
    assert.equal(found<ResolveAnswer>(resolve(ref(id, "@2026-11-05T09:00:10Z", "class_get"))).ref, ref(id, "toolu_q1"));
    assert.equal(
      found<ResolveAnswer>(resolve(ref(id, "@2026-11-05T09:00:10.000Z", "class_get#2"))).ref,
      ref(id, "toolu_q2"),
    );
    const a = found<TurnAnswer>(show(ref(id, "@2026-11-05T09:00:10Z", "class_get#2")));
    assert.equal(a.ref, ref(id, "toolu_q2"));
    assert.equal(a.items.find((i) => i.at)?.ref, "toolu_q2");
    assert.equal(
      found<ResolveAnswer>(resolve(ref(P1, "agent-p1sub", "@2026-11-10T09:02:20Z", "Glob"))).ref,
      ref(P1, "agent-p1sub", "toolu_p1s1"),
    );
  });

  test("is counted as the page counts it: in its session, by its agent, each call once", () => {
    const dir = at("same-second-turns");
    const id2 = sid(91);
    const w = session(id2, dir)
      .prompt("2026-11-05T10:00:00.000Z", "Grep twice")
      .ran("2026-11-05T10:00:09.100Z", "toolu_t1", "Grep", { pattern: "a" }, "a", { secs: 0.1 })
      .prompt("2026-11-05T10:00:09.300Z", "Now the other")
      .call("2026-11-05T10:00:09.500Z", "toolu_t2", "Grep", { pattern: "s" }, { sidechain: true })
      .ran("2026-11-05T10:00:09.800Z", "toolu_t3", "Grep", { pattern: "b" }, "b", { secs: 0.1 })
      .call("2026-11-05T10:00:20.000Z", "toolu_t4", "mcp__srv__get__all", {})
      .call("2026-11-05T10:00:21.000Z", "toolu_t5", "mcp__srv__do it", {})
      .call("2026-11-05T10:00:22.000Z", "toolu_t6", "mcp__srv__", {})
      .call("2026-11-05T10:00:23.000Z", "toolu_t7", null as unknown as string, {});
    // The transcript writes its first call again.
    const again = w.lines.find((l) => JSON.stringify(l).includes("toolu_t1") && JSON.stringify(l).includes("tool_use"));
    putIn(dir, id2, [...w.lines, again!]);
    const page = (r: string) => found<ResolveAnswer>(resolve(r)).page;
    const second = ref(id2, "@2026-11-05T10:00:09Z", "Grep#2");
    assert.equal(page(ref(id2, "toolu_t3")), second);
    assert.equal(found<ResolveAnswer>(resolve(second)).ref, ref(id2, "toolu_t3"));
    assert.equal(page(ref(id2, "toolu_t2")), undefined, "an inline sidechain's call the page names by none");
    assert.equal(page(ref(id2, "toolu_t4")), ref(id2, "@2026-11-05T10:00:20Z", "all"));
    assert.equal(page(ref(id2, "toolu_t5")), ref(id2, "@2026-11-05T10:00:21Z", "do%20it"));
    assert.equal(found<ResolveAnswer>(resolve(ref(id2, "@2026-11-05T10:00:21Z", "do%20it"))).ref, ref(id2, "toolu_t5"));
    assert.equal(page(ref(id2, "toolu_t6")), undefined, "a tool with no name of its own");
    assert.equal(page(ref(id2, "toolu_t7")), ref(id2, "@2026-11-05T10:00:23Z", "%3F"));
    assert.equal(found<ResolveAnswer>(resolve(ref(id2, "@2026-11-05T10:00:23Z", "%3F"))).ref, ref(id2, "toolu_t7"));
  });

  test("opens a call of a session that is gone from the forks that copied it", () => {
    const gone = path.join(projects, "-Users-x-work-shop", `${A}.jsonl`);
    const kept = gone + ".kept";
    fs.renameSync(gone, kept);
    try {
      const a = found<ResolveAnswer>(resolve(ref(A, "@2026-11-02T09:00:04Z", "Read")));
      assert.deepEqual([a.ref, a.copy, a.page], [ref(A, "toolu_a01"), ref(B), ref(A, "@2026-11-02T09:00:04Z", "Read")]);
      assert.equal((resolve(ref(A, "@2026-11-02T09:00:04Z", "Read#2")) as Missing).error, "absent");
    } finally {
      fs.renameSync(kept, gone);
    }
  });

  test("says when no call is of that tool at that time, and what the form is", () => {
    const m = resolve(ref(id, "@2026-11-05T09:00:10Z", "class_get#3")) as Missing;
    assert.equal(m.error, "no-record");
    assert.match(m.message, /holds no call 3 of class_get started at 2026-11-05T10:00:10\+01:00/);
    assert.equal((resolve(ref(id, "@2026-11-05T09:00:11Z", "Read")) as Missing).error, "no-record");
    assert.equal((resolve(ref(id, "agent-x", "@2026-11-05T09:00:10Z", "Read")) as Missing).error, "no-record");
    for (const bad of [
      "@2026-11-05/Read",
      "@2026-11-05T09:00:10Z",
      "a/b/@2026-11-05T09:00:10Z/Read",
      "@2026-11-05T09:00:10Z/Read#0",
    ])
      assert.throws(
        () => parseRef(`claude:${id}/${bad}`),
        /a call by its time is host:session\[\/agent\]\/@TIME\/TOOL/,
      );
  });
});

/** A turn of many calls, each answering a long log, and a subagent of many
 * calls; each ends with the agent's final answer. */
function busy(): { dir: string; id: string } {
  const dir = at("busy"),
    id = sid(20);
  let s = session(id, dir).prompt("2026-11-01T09:00:00.000Z", "Build every package and report which fail");
  for (let i = 0; i < 40; i++)
    s = s
      .call(minute("2026-11-01T09:01:00.000Z", i), `toolu_b${i}`, "mcp__ci__run", { q: "y".repeat(90), n: i })
      .result(
        minute("2026-11-01T09:01:00.000Z", i, 1),
        `toolu_b${i}`,
        `log of ${i}\n` + "compiling module\n".repeat(1200),
      );
  s = s
    .call("2026-11-01T09:10:00.000Z", "toolu_bA", "Agent", { description: "Audit", prompt: "Audit every file" })
    .result("2026-11-01T09:30:00.000Z", "toolu_bA", [text("Three files leak a key.")], false, {
      toolUseResult: { status: "completed", agentId: "aud" },
    })
    .say("2026-11-01T09:31:00.000Z", [text("FINAL: packages 3 and 7 fail.")]);
  putIn(dir, id, s.lines);
  let sub = session(id, dir, { tag: "s" }).prompt("2026-11-01T09:10:01.000Z", "Audit every file", {
    isSidechain: true,
  });
  for (let i = 0; i < 40; i++)
    sub = sub
      .call(
        minute("2026-11-01T09:11:00.000Z", i),
        `toolu_s${i}`,
        "Read",
        { file_path: `src/f${i}.ts` },
        { sidechain: true },
      )
      .result(minute("2026-11-01T09:11:00.000Z", i, 1), `toolu_s${i}`, `contents of f${i}`, false, {
        isSidechain: true,
      });
  sub = sub.say("2026-11-01T09:29:59.000Z", [text("SUBFINAL: three files leak a key.")], { sidechain: true });
  put(path.join(projects, folderOf(dir), id, "subagents", "agent-aud.jsonl"), sub.lines);
  return { dir, id };
}

describe("show", () => {
  test("opens the turn around a record: its prompt, the agent's words, the calls and their results", () => {
    const a = found<TurnAnswer>(show(ref(A, "toolu_a05")));
    assert.equal(a.turn, "aaaa1111-u001");
    assert.equal(a.t, "2026-11-02T10:00:40+01:00");
    assert.deepEqual(a.session, { ref: ref(A), project: "shop", title: "Price list" });
    assert.deepEqual(
      a.items.map((i) => i.kind ?? i.call),
      ["human", "text", "Read", "Edit", "Bash", "Bash", "Bash", "Read", "text"],
    );
    const failed = a.items.find((i) => i.at)!;
    assert.deepEqual(
      [failed.ref, failed.t, failed.call, failed.args, failed.error, failed.result],
      ["toolu_a05", "10:00:40", "Bash", "npm test", true, 'Exit code 1\nnpm error Missing script: "test"'],
    );
    assert.equal(a.left, undefined);
  });

  test("keeps within the size asked, the prompt, the record and the final answer always", () => {
    const { id } = busy();
    for (const size of [600, 1500, 4000, 20000]) {
      const a = found<TurnAnswer>(show(ref(id, "toolu_b20"), { size }));
      const json = JSON.stringify(a);
      assert.ok(json.length <= Math.max(size, 1500), `${size}: ${json.length}`);
      assert.equal(a.items[0].kind, "human");
      assert.ok(a.items.some((i) => i.at && i.ref === "toolu_b20"));
      assert.match(a.items.at(-1)!.text!, /^FINAL: packages 3 and 7 fail\.$/);
      assert.ok(a.left!.chars! > 0);
      assert.equal((a.left!.before ?? 0) + (a.left!.after ?? 0) + a.items.length, 43);
    }
    const sub = found<TurnAnswer>(show(ref(id, "agent-aud"), { size: 2000 }));
    assert.equal(sub.items[0].kind, "task");
    assert.equal(sub.items.at(-1)!.text, "SUBFINAL: three files leak a key.");
  });

  test("never shows less of a text for a larger size", () => {
    const { id } = busy();
    const shown = (size: number) => {
      const a = found<TurnAnswer>(show(ref(id, "toolu_b20"), { size }));
      return new Map(a.items.map((i: Item) => [i.ref, (i.text ?? "").length + (i.result ?? "").length]));
    };
    let last = shown(400);
    for (let size = 500; size <= 30000; size += 700) {
      const now = shown(size);
      for (const [r, n] of last) assert.ok((now.get(r) ?? -1) >= n, `${size}: ${r} ${now.get(r)} < ${n}`);
      last = now;
    }
  });

  test("gives the arguments of the call named whole, where their short form does not, and the size that does", () => {
    const dir = at("whole"),
      id = sid(921),
      command = `cd ${"/deep".repeat(40)}\nmake "all" KEY=${GITHUB}\n${"echo step\n".repeat(400)}`,
      edits = [{ from: "a", to: "b" }];
    let s = session(id, dir)
      .prompt("2026-11-01T09:00:00.000Z", "Build")
      .ran("2026-11-01T09:00:01.000Z", "toolu_w1", "Bash", { command: "make a\nmake b", description: "Build" }, "done")
      .ran(
        "2026-11-01T09:00:03.000Z",
        "toolu_w2",
        "Bash",
        { command, description: "Build it all" },
        "log\n".repeat(900),
      )
      .ran("2026-11-01T09:00:05.000Z", "toolu_w3", "mcp__x__edit", { file: "a".repeat(200), edits, n: 2 }, "ok")
      .ran("2026-11-01T09:00:07.000Z", "toolu_w4", "Bash", { command: "ls" }, "a")
      .ran("2026-11-01T09:00:09.000Z", "toolu_w5", "mcp__x__get", { name: "b" }, "ok");
    for (let i = 0; i < 200; i++)
      s = s.ran(
        minute("2026-11-01T09:01:00.000Z", i),
        `toolu_v${i}`,
        "Bash",
        { command: `cat ${i}` },
        "text ".repeat(60),
      );
    putIn(dir, id, s.lines);
    const named = (call: string, size?: number) => {
      const a = found<TurnAnswer>(show(ref(id, call), size ? { size } : {}));
      assert.ok(JSON.stringify(a).length <= (size ?? 4000));
      assert.ok(a.items.every((i) => i.at || i.input === undefined));
      return { a, item: a.items.find((i) => i.at)! };
    };
    assert.deepEqual(named("toolu_w1").item.input, { command: "make a\nmake b", description: "Build" });
    // What is no text stays what it is.
    assert.deepEqual(named("toolu_w3").item.input, { file: "a".repeat(200), edits, n: 2 });
    // The short form shows it whole.
    assert.equal(named("toolu_w4").item.input, undefined);
    assert.equal(named("toolu_w5").item.input, undefined);
    // Too long for the usual size: cut there, whole at the size it says.
    const cut = named("toolu_w2");
    const input = (x: typeof cut) => x.item.input as { command: string; description: string };
    assert.ok(input(cut).command.endsWith("…") && input(cut).command.length > 1000);
    assert.equal(input(cut).description, "Build it all");
    const whole = named("toolu_w2", cut.a.left!.size);
    assert.equal(input(whole).command, command.replace(GITHUB, "[redacted secret]"));
    assert.equal(whole.item.result, "log\n".repeat(900));
    assert.equal(whole.a.left!.size, undefined);
    // A larger size never shows less, of the arguments either.
    let last = new Map<string, number>();
    for (let size = 1000; size <= 20000; size += 500) {
      const now = new Map(
        named("toolu_w2", size).a.items.map((i) => [i.ref, JSON.stringify([i.text, i.input, i.result]).length]),
      );
      for (const [r, n] of last) assert.ok((now.get(r) ?? -1) >= n, `${size}: ${r} ${now.get(r)} < ${n}`);
      last = now;
    }
  });

  test("keeps within the size a call of many arguments, given as one text where they do not fit apart", () => {
    const dir = at("many"),
      id = sid(922);
    const args = (n: number, of: (i: number) => unknown) =>
      Object.fromEntries(Array.from({ length: n }, (_, i) => [`field${i}`, of(i)]));
    const texts = args(200, (i) => `${i} `.padEnd(80, "pear ")),
      numbers = args(500, (i) => i);
    putIn(
      dir,
      id,
      session(id, dir)
        .prompt("2026-11-02T09:00:00.000Z", "Save them all")
        .ran("2026-11-02T09:00:01.000Z", "toolu_m1", "mcp__x__save", texts, "ok")
        .ran("2026-11-02T09:00:03.000Z", "toolu_m2", "mcp__x__save", numbers, "ok")
        .say("2026-11-02T09:00:05.000Z", [text("Saved.")]).lines,
    );
    for (const [call, input] of [
      ["toolu_m1", texts],
      ["toolu_m2", numbers],
    ] as const) {
      let last = 0,
        whole = 0;
      for (const size of [1000, 2000, 4000, 8000, 16000]) {
        const a = found<TurnAnswer>(show(ref(id, call), { size }));
        assert.ok(JSON.stringify(a).length <= size, `${call} at ${size}: ${JSON.stringify(a).length}`);
        const item = a.items.find((i) => i.at)!;
        assert.equal(item.result, "ok");
        const n = JSON.stringify(item.input).length;
        if (size === 1000) assert.match(item.input as string, /^\{"field0":.*…$/);
        assert.ok(n > last || n === JSON.stringify(input).length, `${call} at ${size}: ${n} after ${last}`);
        last = n;
        whole ||= a.left?.size ?? 0;
      }
      const a = found<TurnAnswer>(show(ref(id, call), { size: whole }));
      assert.deepEqual(a.items.find((i) => i.at)!.input, input);
    }
  });

  test("cuts the texts to the size asked, and counts what it left out", () => {
    const a = found<TurnAnswer>(show(ref(A, "toolu_a05"), { size: 600 }));
    assert.equal(a.items[0].kind, "human");
    assert.ok(a.items.some((i) => i.at));
    assert.equal(a.left!.before! + (a.left!.after ?? 0) + a.items.length, 9);
    const [hit] = found<SearchAnswer>(search({ query: "catalogue", all: true })).hits;
    const long = found<TurnAnswer>(show(hit.ref, { size: 500 }));
    assert.ok(long.left!.chars! > 0);
    assert.ok(long.items[0].text!.endsWith("…"));
  });

  test("blanks keys in prompts, arguments and results", () => {
    const a = JSON.stringify(show(ref(P1, "toolu_p101")));
    assert.ok(!a.includes(ANTHROPIC) && !a.includes(GITHUB), a);
    assert.match(a, /oven --key \[redacted secret\] --marmalade/);
    assert.match(a, /marmalade baked with \[redacted secret\]/);
  });

  test("lists a session's turns, by their prompts, and its subagents", () => {
    const a = found<OutlineAnswer>(show(ref(P1)));
    assert.deepEqual(
      a.items.map((i) => [i.who, i.kind]),
      [
        ["user", "human"],
        ["user", "human"],
        ["host", "notification"],
        ["user", "command"],
      ],
    );
    assert.equal(a.items[0].ref, "1111aaaa-u001");
    assert.equal(a.items[0].t, "10:00:00");
    assert.equal(a.turns, 4);
    assert.deepEqual(a.subagents, ["agent-p1sub"]);
    assert.equal(a.title, "Marmalade with [redacted secret]");
    // Less than the fewest characters show prints is that many.
    const small = found<OutlineAnswer>(show(ref(P1), { size: 300 }));
    assert.ok(JSON.stringify(small).length <= MIN_SIZE);
    assert.deepEqual(small, found<OutlineAnswer>(show(ref(P1), { size: MIN_SIZE })));
    assert.equal(small.items.length + (small.left?.turns ?? 0), 4);
  });
});

describe("titles", () => {
  test("are each session's one title, blanked whole, then cut", () => {
    const dir = at("titled");
    const s = sid(21);
    putIn(
      dir,
      s,
      session(s, dir)
        .prompt("2026-11-01T09:00:00.000Z", `Please push the release branch now using ${GITHUB} thanks`)
        .say("2026-11-01T09:00:05.000Z", [text("Pushed.")])
        .prompt("2026-11-01T10:00:00.000Z", "Second topic: the pricing page").lines,
    );
    const title = "Please push the release branch now using [redacted secret] thanks";
    const line = listed(found<SessionsAnswer>(sessions({ cwd: dir }))).find((x) => x.ref === ref(s))!;
    const hits = find("pricing", { cwd: dir });
    const later = `${s.slice(0, 8)}-u003`;
    assert.deepEqual(
      [
        line.title,
        hits.sessions[ref(s)].title,
        found<TurnAnswer>(show(ref(s, later))).session.title,
        found<OutlineAnswer>(show(ref(s))).title,
        found<ResolveAnswer>(resolve(ref(s, later))).title,
      ],
      [title, title, title, title, title],
    );
  });
});

describe("sessions", () => {
  test("lists the scope's sessions, the last active first, with their size and subagents", () => {
    const a = found<SessionsAnswer>(sessions({ cwd: proj }));
    assert.deepEqual(a.sessions.map((s) => s.ref).sort(), [P1, P2, P4, R].map((s) => ref(s)).sort());
    const p1 = listed(a).find((s) => s.ref === ref(P1))!;
    assert.deepEqual([p1.turns, p1.subagents, p1.title], [4, 1, "Marmalade with [redacted secret]"]);
    assert.equal(listed(a).find((s) => s.ref === ref(R))!.turns, 1);
    const all = found<SessionsAnswer>(sessions({ all: true, limit: 2 }));
    assert.deepEqual([all.sessions.length, all.more], [2, all.scope.sessions - 2]);
    const every = listed(found<SessionsAnswer>(sessions({ all: true, limit: 1000 })));
    assert.equal(every.length, all.scope.sessions);
    assert.equal(every.find((s) => s.ref === ref(B))!.fork, ref(A));
  });

  test("ends a session at its last record with a time, not at a title the host added since", () => {
    const dir = at("titled");
    const s = sid(24);
    const lines = session(s, dir)
      .prompt("2026-10-21T09:00:00.000Z", "price the figs")
      .say("2026-10-21T09:00:05.000Z", [text("The figs are priced.")]).lines;
    // The host names the session weeks later: a line with no time.
    putIn(dir, s, [...lines, { type: "custom-title", customTitle: "Figs", sessionId: s }]);
    const later = new Date("2026-12-10T09:00:00.000Z");
    fs.utimesSync(transcript(dir, s), later, later);
    const line = listed(found<SessionsAnswer>(sessions({ cwd: dir }))).find((x) => x.ref === ref(s))!;
    const ended = Date.parse("2026-10-21T09:00:05.000Z");
    assert.equal(Date.parse(line.end), ended);
    const december = Date.parse("2026-12-01") / 1000;
    assert.deepEqual(found<SessionsAnswer>(sessions({ cwd: dir, since: december })).sessions, []);
    // A read of its prompts alone, as show and search make, ends it there too.
    assert.equal(Date.parse(found<OutlineAnswer>(show(ref(s))).end!), ended);
    assert.equal(found<SearchAnswer>(search({ query: "figs", cwd: dir, since: december })).scope.sessions, 0);
  });

  test("lists a transcript that cannot be read, marked, and resolve says so", (t) => {
    if (process.getuid?.() === 0) return t.skip("root reads every file");
    if (process.platform === "win32") return t.skip("Windows reads a file whatever its mode");
    const dir = at("locked");
    const s = sid(22);
    putIn(dir, s, session(s, dir).prompt("2026-11-01T09:00:00.000Z", "locked away").lines);
    putIn(dir, sid(23), session(sid(23), dir).prompt("2026-11-02T09:00:00.000Z", "readable").lines);
    const file = transcript(dir, s);
    fs.chmodSync(file, 0o000);
    try {
      const a = found<SessionsAnswer>(sessions({ cwd: dir }));
      const line = a.sessions.find((x) => x.ref === ref(s)) as UnreadableLine;
      assert.equal(line.unreadable, "EACCES");
      assert.equal(a.sessions.length, 2);
      const r = resolve(ref(s, `${s.slice(0, 8)}-u001`)) as Missing;
      assert.deepEqual(
        [r.error, r.message],
        ["unreadable", `the transcript of session ${s} is here and cannot be read: EACCES`],
      );
    } finally {
      fs.chmodSync(file, 0o644);
    }
  });
});

describe("what cannot be found", () => {
  test("says why: not on this machine, ambiguous, or no such record", () => {
    const gone = resolve("claude:9999aaaa-0000-4000-8000-000000000999") as Missing;
    assert.equal(gone.error, "absent");
    assert.match(gone.message, /no transcript of session 9999aaaa-.* on this machine: the oldest here/);
    const many = resolve("claude:a") as Missing;
    assert.deepEqual([many.error, many.candidates!.length], ["ambiguous", 2]);
    assert.equal((resolve(ref(P1, "nope")) as Missing).error, "no-record");
    assert.match((show(ref(P1, "agent-nobody")) as Missing).message, /holds no record or subagent agent-nobody/);
    assert.match((show(ref(P1, "agent-nobody", "x")) as Missing).message, /has no subagent agent-nobody/);
  });

  test("reads a record of a session that is gone from the forks that copied it", () => {
    const gone = path.join(projects, "-Users-x-work-shop", `${A}.jsonl`);
    const kept = gone + ".kept";
    fs.renameSync(gone, kept);
    try {
      const a = found<ResolveAnswer>(resolve(ref(A, "aaaa1111-u001")));
      assert.deepEqual([a.ref, a.copy], [ref(A, "aaaa1111-u001"), ref(B)]);
      const s = resolve(ref(A)) as Missing;
      assert.deepEqual([s.error, s.copies], ["absent", [ref(B)]]);
    } finally {
      fs.renameSync(kept, gone);
    }
  });

  test("names as forks only the sessions that copied records, not those that name the session", () => {
    const dir = at("quotes");
    const GONE = "9999bbbb-0000-4000-8000-000000000999";
    putIn(
      dir,
      sid(24),
      session(sid(24), dir)
        .prompt("2026-11-01T09:00:00.000Z", `What did session ${GONE} decide?`)
        .call("2026-11-01T09:00:01.000Z", "toolu_q1", "Bash", {
          command: `coding-agent-timeline resolve claude:${GONE}`,
        })
        .result("2026-11-01T09:00:02.000Z", "toolu_q1", "absent").lines,
    );
    for (const r of [ref(GONE), ref(GONE, "toolu_77")]) {
      const m = resolve(r) as Missing;
      assert.deepEqual([m.error, m.copies], ["absent", undefined]);
    }
  });

  test("throws a BuildError for whose words are none, and takes a plural for one", () => {
    assert.throws(() => search({ query: "x", cwd: proj, who: ["nobody"] }), BuildError);
    assert.deepEqual(kinds(find("tart", { who: ["users"] }).hits), ["user:human"]);
  });
});

describe("the command line", () => {
  test("prints one line of JSON, and status 1 for what cannot be found", () => {
    const ok = run(["search", "tart", "--who", "user"]);
    assert.equal(ok.status, 0, ok.stderr);
    assert.equal(ok.stdout.trim().split("\n").length, 1);
    assert.equal((ok.json as SearchAnswer).hits.length, 1);
    const gone = run(["resolve", "claude:9999aaaa-0000-4000-8000-000000000999"]);
    assert.equal(gone.status, 1);
    assert.equal((gone.json as Missing).error, "absent");
  });

  test("answers a mistake in its arguments with status 2 and a line saying what to do", () => {
    for (const [args, says] of [
      [["search"], /search takes the words to look for/],
      [["search", "x", "--who", "nobody"], /who takes user, agent, subagent, tool, host or all, not "nobody"/],
      [["search", "x", "--who", "user", "--kind", "summary"], /kind summary is host's, not user's/],
      [["search", "x", "--all", "--project", "p"], /--all and --project each say where to look/],
      [["search", "x", "--limit", "0"], /--limit takes a whole number/],
      [["search", "x", "--since", "yesterday"], /--since takes a day/],
      [["search", "x", "--since", "2026-02-30"], /--since takes a day/],
      [["search", "x", "--until", "2026-11-01T25:00"], /--until takes a day/],
      [["sessions", "--session", P1], /--session is not an option of sessions/],
      [["show"], /show takes one reference/],
      [["resolve", "not a ref"], /is no reference/],
      [["show", "x", "--who", "user"], /--who is not an option of show/],
      [["calls", "--by", "colour"], /--by takes tool, .*failure, pattern, check, not "colour"/],
      [["calls", "--page", "missing.html"], /missing\.html: no such file/],
      [["calls", "--args", "--watch"], /--args takes a value: for one that starts with a dash, write --args=VALUE/],
      [["calls", "--project", "proj", "--session", P1], /--project and --session each say where to look/],
    ] as const) {
      const r = run([...args]);
      assert.equal(r.status, 2, `${args.join(" ")}: ${r.stderr}`);
      assert.match(r.stderr, says);
      assert.equal(r.stderr.trim().split("\n").length, 1, r.stderr);
      assert.equal(r.stdout, "");
    }
  });

  test("takes --all beside --session, which looks everywhere already, and on events, which are every project's", () => {
    const r = run(["search", "item", "--all", "--session", ref(P1)]);
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(r.json, run(["search", "item", "--session", ref(P1)]).json);
    const e = run(["events", "--all"]);
    assert.equal(e.status, 0, e.stderr);
    assert.deepEqual(e.json, run(["events"]).json);
  });

  test("takes plural and listed values of --who, and a day for --until includes it", () => {
    const r = run(["search", "item", "--who", "users,agents", "--since", "2026-11-03", "--until", "2026-11-04"]);
    assert.deepEqual(said(r.json as SearchAnswer), ["the jam item 4", "the jam item 3"]);
  });

  test("takes an argument holding spaces as a phrase, as a shell passes one in quotes", () => {
    const dir = at("phrases");
    putIn(
      dir,
      sid(25),
      session(sid(25), dir)
        .prompt("2026-11-01T09:00:00.000Z", "open the pull request")
        .prompt("2026-11-01T09:01:00.000Z", "the request to pull the image failed").lines,
    );
    assert.deepEqual(said(run(["search", "pull request"], dir).json as SearchAnswer), ["open the pull request"]);
    assert.equal((run(["search", "pull", "request"], dir).json as SearchAnswer).hits.length, 2);
  });
});

describe("turns and scopes", () => {
  test("a session's newest hits are kept, however many it holds", () => {
    const dir = at("kumquats");
    const id = sid(30);
    let s = session(id, dir);
    // As many as make the newest arrive before the last trim of the list.
    for (let i = 1; i <= 24; i++) s = s.prompt(minute("2026-11-25T09:00:00.000Z", i), `kumquat number ${i}`);
    putIn(dir, id, s.lines);
    assert.deepEqual(said(find("kumquat", { cwd: dir, limit: 2 })), ["kumquat number 24", "kumquat number 23"]);
  });

  test("a result written after the next prompt is in its call's turn", () => {
    const dir = at("late");
    const id = sid(31);
    const s = session(id, dir)
      .prompt("2026-11-25T10:00:00.000Z", "Start the slow build", { promptId: "lp1" })
      .call("2026-11-25T10:00:05.000Z", "toolu_late", "Bash", { command: "make slow" })
      .prompt("2026-11-25T10:01:00.000Z", "Meanwhile, the docs", { promptId: "lp2" })
      .result("2026-11-25T10:05:00.000Z", "toolu_late", "slow build done", false, { promptId: "lp1" });
    putIn(dir, id, s.lines);
    const a = found<TurnAnswer>(show(ref(id, "toolu_late")));
    assert.ok(a.items.some((i) => i.result === "slow build done"));
    assert.equal(a.turn, "lp1");
  });

  test("a turn is named by the host's id for it, which opens it, and listed by its prompt", () => {
    const dir = at("prompted");
    const id = sid(32);
    const s = session(id, dir)
      .prompt("2026-11-25T11:00:00.000Z", "Plant the fennel", { promptId: "p-1" })
      .say("2026-11-25T11:00:05.000Z", [text("The fennel is planted.")])
      .prompt("2026-11-25T12:00:00.000Z", "Water the fennel", { promptId: "p-2" });
    putIn(
      dir,
      id,
      s.lines.map((l) => (typeof l === "object" && l.type === "assistant" ? { ...l, promptId: "p-1" } : l)),
    );
    const o = found<OutlineAnswer>(show(ref(id)));
    assert.deepEqual(
      o.items.map((i) => [i.ref, i.text]),
      [
        ["p-1", "Plant the fennel"],
        ["p-2", "Water the fennel"],
      ],
    );
    const [hit] = found<SearchAnswer>(search({ query: "plant", cwd: dir, who: ["user"] })).hits;
    assert.equal(found<ResolveAnswer>(resolve(hit.ref)).type, "turn");
    const turn = found<TurnAnswer>(show(ref(id, "p-1")));
    assert.ok(turn.items.some((i) => i.text === "The fennel is planted."));
    assert.equal(found<ResolveAnswer>(resolve(ref(id, "p-2"))).type, "turn");
  });

  test("a background subagent's words after its caller's next prompt are found and shown", () => {
    const dir = at("background");
    const id = sid(33);
    const T = (i: number) => new Date(Date.UTC(2026, 10, 25, 13, 0, i)).toISOString();
    const main = session(id, dir)
      .prompt(T(0), "Review the module in the background", { promptId: "b1" })
      .call(T(1), "toolu_bg", "Agent", { prompt: "Review", run_in_background: true })
      .result(T(2), "toolu_bg", "started", false, { promptId: "b1", toolUseResult: { agentId: "b01", isAsync: true } })
      .prompt(T(10), "Meanwhile, fix the typo", { promptId: "b2" });
    putIn(dir, id, main.lines);
    const bg = session(id, dir, { tag: "b" })
      .prompt(T(3), "Review", { isSidechain: true, promptId: "b1" })
      .say(T(4), [text("first finding: walrus")], { sidechain: true });
    const later = session(id, dir, { tag: "c" })
      .say(T(11), [text("second finding: walrus")], { sidechain: true })
      .lines.map((l) => ({ ...(l as Record<string, unknown>), promptId: "b2" }));
    put(path.join(projects, folderOf(dir), id, "subagents", "agent-b01.jsonl"), [...bg.lines, ...later]);
    const hits = found<SearchAnswer>(search({ query: "walrus", cwd: dir, who: ["subagent"] })).hits;
    assert.equal(hits.length, 2);
    for (const h of hits) {
      const own = h.ref.slice(ref(id).length + 1);
      assert.ok(
        found<TurnAnswer>(show(h.ref)).items.some((i) => i.ref === own),
        h.ref,
      );
      assert.equal(found<ResolveAnswer>(resolve(h.ref)).ref, h.ref);
    }
  });

  test("a fork's copies of every turn name its parent, and stand for it once it is gone", () => {
    const dir = at("copies");
    const [p, f] = [sid(34), sid(35)];
    const parent = session(p, dir)
      .prompt("2026-11-25T14:00:00.000Z", "first turn about otters")
      .say("2026-11-25T14:00:05.000Z", [text("Otters noted.")])
      .prompt("2026-11-25T15:00:00.000Z", "second turn about beavers")
      .say("2026-11-25T15:00:05.000Z", [text("Beavers noted.")]);
    putIn(dir, p, parent.lines);
    putIn(dir, f, [
      ...parent.lines,
      ...session(f, dir, { tag: "f" }).prompt("2026-11-25T16:00:00.000Z", "the fork's own").lines,
    ]);
    for (const w of ["otters", "beavers"]) {
      const [h] = found<SearchAnswer>(search({ query: w, cwd: dir, who: ["user"] })).hits;
      assert.ok(h.ref.startsWith(ref(p) + "/"), h.ref);
      assert.equal(found<ResolveAnswer>(resolve(ref(f, h.ref.split("/").at(-1)!))).ref, h.ref);
    }
    fs.renameSync(transcript(dir, p), path.join(tmp, "gone.jsonl"));
    for (const w of ["otters", "beavers"]) {
      const [h] = found<SearchAnswer>(search({ query: w, cwd: dir, who: ["user"] })).hits;
      assert.equal(h.copy, ref(f));
      found<TurnAnswer>(show(h.ref));
      assert.equal(found<ResolveAnswer>(resolve(h.ref)).type, "turn");
    }
  });

  test("a fork's copied turn opens by the host's id for it, in the fork and once its parent is gone", () => {
    const dir = at("copied-turns");
    const [p, f] = [sid(39), sid(40)];
    const parent = session(p, dir)
      .prompt("2026-11-26T12:00:00.000Z", "first turn about herons", { promptId: "h-1" })
      .say("2026-11-26T12:00:05.000Z", [text("Herons noted.")]);
    const lines = parent.lines.map((l) =>
      typeof l === "object" && l.type === "assistant" ? { ...l, promptId: "h-1" } : l,
    );
    putIn(dir, p, lines);
    putIn(dir, f, [
      ...lines,
      ...session(f, dir, { tag: "f" }).prompt("2026-11-26T13:00:00.000Z", "the fork's own", { promptId: "h-2" }).lines,
    ]);
    const noted = (a: TurnAnswer) => a.items.some((i) => i.text === "Herons noted.");
    assert.ok(noted(found<TurnAnswer>(show(ref(f, "h-1")))));
    fs.renameSync(transcript(dir, p), path.join(tmp, "gone-herons.jsonl"));
    assert.ok(noted(found<TurnAnswer>(show(ref(p, "h-1")))));
    assert.ok(noted(found<TurnAnswer>(show(ref(f, "h-1")))));
  });

  test("a turn the host opened with context or a summary opens on its prompt", () => {
    const dir = at("summarised");
    const id = sid(41);
    const s = session(id, dir)
      .prompt("2026-11-26T14:00:00.000Z", "Read this first.", { isMeta: true, promptId: "s-1" })
      .prompt("2026-11-26T14:00:00.500Z", "This session is being continued from a previous conversation.", {
        isCompactSummary: true,
        promptId: "s-1",
      })
      .prompt("2026-11-26T14:00:01.000Z", "Harvest the figs", { promptId: "s-1" })
      .say("2026-11-26T14:00:05.000Z", [text("Figs harvested.")]);
    // More than a turn's answer holds: what it keeps first is its prompt.
    for (let i = 0; i < 12; i++) s.say(minute("2026-11-26T14:00:10.000Z", i), [text(`fig ${i} `.repeat(40))]);
    // A turn of the host's alone opens on what it wrote.
    s.prompt("2026-11-26T15:00:00.000Z", "The figs are ripe.", { isMeta: true, promptId: "s-2" });
    putIn(
      dir,
      id,
      s.lines.map((l) => (typeof l === "object" && l.type === "assistant" ? { ...l, promptId: "s-1" } : l)),
    );
    const o = found<OutlineAnswer>(show(ref(id)));
    assert.deepEqual(
      o.items.map((i) => [i.ref, i.text]),
      [
        ["s-1", "Harvest the figs"],
        ["s-2", "The figs are ripe."],
      ],
    );
    assert.equal(found<ResolveAnswer>(resolve(ref(id, "s-2"))).type, "turn");
    const [hit] = found<SearchAnswer>(search({ query: "harvest", cwd: dir, who: ["user"] })).hits;
    assert.equal(found<ResolveAnswer>(resolve(hit.ref)).type, "turn");
    // The turn's id names its prompt.
    assert.deepEqual(
      [found<ResolveAnswer>(resolve(ref(id, "s-1"))).type, found<ResolveAnswer>(resolve(ref(id, "s-1"))).ref],
      ["turn", hit.ref],
    );
    assert.ok(found<TurnAnswer>(show(ref(id, "s-1"))).items.some((i) => i.text === "Harvest the figs"));
  });

  test("a transcript last changed before --since is not read", () => {
    const dir = at("stale");
    const id = sid(36);
    putIn(
      dir,
      id,
      session(id, dir)
        .prompt("2026-11-26T09:00:00.000Z", "Look out")
        .say("2026-11-26T09:00:05.000Z", [text("quokka sighting")]).lines,
    );
    // Its record says later than its last change, which no host writes.
    fs.utimesSync(transcript(dir, id), new Date("2026-11-01"), new Date("2026-11-01"));
    const since = Date.parse("2026-11-20T00:00:00Z") / 1000;
    // Its prompts say whether the folder has sessions; its agent's words are
    // not read.
    assert.deepEqual(said(find("quokka", { cwd: dir, since })), []);
    assert.deepEqual(said(find("quokka", { cwd: dir })), ["quokka sighting"]);
  });

  test("a project's sessions are those sessions names after it, wherever the host keeps them", () => {
    const dir = at("moved", "here");
    const id = sid(37);
    // Kept under another folder than the one it worked in, as a move leaves it.
    put(
      path.join(projects, "-elsewhere", `${id}.jsonl`),
      session(id, dir).prompt("2026-11-26T10:00:00.000Z", "the moved one").lines,
    );
    const all = listed(found<SessionsAnswer>(sessions({ all: true, limit: 500 }))).find((s) => s.ref === ref(id))!;
    const mine = listed(found<SessionsAnswer>(sessions({ project: all.project, limit: 500 }))).map((s) => s.ref);
    assert.ok(mine.includes(ref(id)), all.project);
  });
});

/** The page's data, as the build wrote it. */
interface Numbered {
  sessions: { uid?: string; host?: string; np?: number }[];
  prompts: { s: number; id?: string; n?: number }[];
  agents: [number, number, string][];
  agentPrompts: { g: number; id?: string; n?: number; x: string }[];
}

/** Checks that show numbers the prompts of `data` as the page does, and
 * names each by its number, with the transcripts of `homes`; how many it
 * checked. */
function numbersAgree(data: Numbered, homes: Record<string, string>): number {
  return withEnv(homes, () => agreeing(data));
}
function agreeing(data: Numbered): number {
  let checked = 0;
  // A session's references start with its host's name.
  const ref = (s: { uid?: string; host?: string }, ...rest: string[]) =>
    [`${s.host ?? "claude"}:${s.uid}`, ...rest].join("/");
  data.sessions.forEach((s, i) => {
    if (!s.uid) return;
    const outline = found<OutlineAnswer>(show(ref(s), { size: 100_000 }));
    const numbers = new Map(data.prompts.filter((p) => p.s === i && p.id).map((p) => [p.id!, p.n]));
    // A turn's number is its prompt's, the message that opens it; a prompt
    // queued in a turn opens none.
    for (const item of outline.items) {
      const turn = found<TurnAnswer>(show(ref(s, item.ref), { size: 100_000 }));
      const opener: Item | undefined = turn.items.find((x) => x.who === "user" && x.kind === item.kind);
      const id: string = opener?.ref.split("/").at(-1) ?? "";
      assert.equal(item.n, numbers.get(id), `${s.uid} ${item.ref}`);
    }
    for (const [id, n] of numbers) {
      if (!n) continue;
      assert.equal(found<TurnAnswer>(show(ref(s, `#${n}`))).ref, found<TurnAnswer>(show(ref(s, id))).ref);
      checked++;
    }
    const missing = show(ref(s, `#${(s.np ?? 0) + 1}`)) as Missing;
    assert.equal(missing.error, "no-record");
    assert.match(missing.message, new RegExp(`it has ${s.np ?? 0}$`));
  });
  data.agentPrompts.forEach((p) => {
    const [i, , agent] = data.agents[p.g];
    const s = data.sessions[i];
    if (!s.uid || !p.n || !agent) return;
    const turn = found<TurnAnswer>(show(ref(s, agent, `#${p.n}`), { size: 100_000 }));
    // A forked subagent's first task has no id of its own: its text names it.
    if (p.id) assert.equal(turn.ref, ref(s, agent, p.id));
    else assert.equal(turn.items.find((x) => x.kind === "task")?.text, p.x);
    checked++;
  });
  return checked;
}

describe("prompt numbers", () => {
  test("number the prompts as the page does, and name a prompt by its number", () => {
    const data = JSON.parse(
      fs.readFileSync(path.join(import.meta.dirname, "fixture", "expected", "local", "data.json"), "utf8"),
    ) as Numbered;
    const checked = numbersAgree(data, {
      CLAUDE_CONFIG_DIR: process.env.CLAUDE_CONFIG_DIR!,
      CODEX_HOME: codexHome,
      COPILOT_HOME: copilotHome,
      HOME: home,
      USERPROFILE: home,
    });
    assert(checked > 5, `only ${checked} prompts checked`);
  });

  test("number as the page does the prompts the host names, a forked subagent's, and none a summary opens", () => {
    const machine = path.join(tmp, "numbers");
    fs.mkdirSync(machine);
    const env = makeFixture(machine);
    const T = (s: number) => new Date(Date.parse("2026-11-25T10:00:00.000Z") + s * 1000).toISOString();
    const write = (dir: string, id: string, lines: Parameters<typeof put>[1], agent = "") => {
      const folder = path.join(env.CLAUDE_CONFIG_DIR, "projects", folderOf(dir));
      fs.mkdirSync(dir, { recursive: true });
      put(agent ? path.join(folder, id, "subagents", `agent-${agent}.jsonl`) : path.join(folder, `${id}.jsonl`), lines);
    };
    const named = "c0de0101-0000-4000-8000-000000000101",
      forked = "c0de0202-0000-4000-8000-000000000202",
      summed = "c0de0303-0000-4000-8000-000000000303";
    // Prompts whose promptId, the turn's id, is not their own.
    write(
      path.join(env.HOME, "named"),
      named,
      session(named, path.join(env.HOME, "named"))
        .prompt(T(0), "Plant the fennel", { promptId: "p-1" })
        .say(T(5), [text("Planted.")])
        .prompt(T(60), "Water the fennel", { promptId: "p-2" })
        .say(T(65), [text("Watered.")]).lines,
    );
    // A subagent forked from the session's agent, whose first task its
    // transcript names only by the call that started it.
    const fork = path.join(env.HOME, "fork");
    write(
      fork,
      forked,
      session(forked, fork)
        .prompt(T(1), "Split the work", { promptId: "p1" })
        .call(T(2), "toolu_f", "Agent", { prompt: "Count the lines" })
        .result(T(30), "toolu_f", [text("42")], false, { promptId: "p1", toolUseResult: { agentId: "f01" } }).lines,
    );
    write(
      fork,
      forked,
      session(forked, fork, { tag: "f" })
        .raw({ type: "fork-context-ref", agentId: "f01", parentSessionId: forked })
        .say(T(3), [text("Counting.")], { sidechain: true })
        .ran(T(4), "toolu_fc1", "Bash", { command: "wc -l" }, "42", { sidechain: true })
        .prompt(T(10), "Also the tests", { isSidechain: true })
        .say(T(12), [text("ok")], { sidechain: true }).lines,
      "f01",
    );
    // A subagent's summary, after a compaction, is not a prompt.
    const summ = path.join(env.HOME, "summ");
    write(
      summ,
      summed,
      session(summed, summ)
        .prompt(T(1), "Go")
        .call(T(2), "toolu_g", "Agent", { prompt: "Work" })
        .result(T(90), "toolu_g", [text("done")], false, { toolUseResult: { agentId: "g01" } }).lines,
    );
    write(
      summ,
      summed,
      session(summed, summ, { tag: "g" })
        .prompt(T(3), "Work", { isSidechain: true })
        .say(T(4), [text("working")], { sidechain: true })
        .ran(T(5), "toolu_gc1", "Bash", { command: "ls" }, "x", { sidechain: true })
        .prompt(T(20), "This session is being continued from a previous conversation.", {
          isSidechain: true,
          isCompactSummary: true,
        })
        .say(T(21), [text("still")], { sidechain: true })
        .prompt(T(40), "And the docs", { isSidechain: true })
        .say(T(41), [text("ok")], { sidechain: true }).lines,
      "g01",
    );
    const out = path.join(machine, "out");
    fs.mkdirSync(out);
    fs.writeFileSync(path.join(out, "config.json"), JSON.stringify({ author: "Test Author" }));
    const r = spawnSync(process.execPath, ["--conditions=timeline-source", BIN, "--since", "2026-11-20"], {
      cwd: out,
      encoding: "utf8",
      env: {
        ...process.env,
        ...env,
        PATH: path.join(import.meta.dirname, "fixture", "bin") + path.delimiter + process.env.PATH,
      },
    });
    assert.equal(r.status, 0, r.stderr);
    const data = JSON.parse(fs.readFileSync(path.join(out, ".data.json"), "utf8").replace(/^[^{]*/, "")) as Numbered;
    const homes = ["CLAUDE_CONFIG_DIR", "CODEX_HOME", "COPILOT_HOME", "HOME", "USERPROFILE"];
    withEnv(Object.fromEntries(homes.map((k) => [k, env[k]])), () => {
      const ns = found<OutlineAnswer>(show(ref(named))).items.map((x) => x.n);
      assert.deepEqual(ns, [1, 2]);
      const told = (sid: string, agent: string) =>
        data.agentPrompts
          .filter((p) => data.sessions[data.agents[p.g][0]].uid === sid && data.agents[p.g][2] === agent)
          .map((p) => [p.n, p.x]);
      assert.deepEqual(told(forked, "agent-f01"), [
        [1, "Count the lines"],
        [2, "Also the tests"],
      ]);
      assert.deepEqual(told(summed, "agent-g01"), [
        [1, "Work"],
        [2, "And the docs"],
      ]);
      assert(agreeing(data) >= 8);
    });
  });
});

test("a prompt is numbered by its id, else its time, from a number its source holds on", () => {
  const message = { type: "message", session: "s", agent: "", role: "user", kind: "human", text: "", copied: false };
  assert.equal(personPrompt({ ...message, id: "u1", t: 2 } as never), "u1");
  assert.equal(personPrompt({ ...message, id: null, t: 2.5 } as never), "2.5");
  assert.equal(personPrompt({ ...message, id: "u1", t: 2, agent: "a1" } as never), null);
  assert.equal(personPrompt({ ...message, id: "u1", t: 2, kind: "notification" } as never), null);
  // A window's first prompt holds its number in the whole session.
  assert.deepEqual(
    [
      ...numbered([
        ["c", 3],
        ["a", 1, 4],
        ["b", 2],
      ]),
    ],
    [
      ["a", 4],
      ["b", 5],
      ["c", 6],
    ],
  );
});
