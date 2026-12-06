// The agents' commands, on made-up transcripts: whose words a search finds,
// its limits and counts, the references show and resolve take back, forks,
// subagents, what is blanked, and what is said of what cannot be found. The
// keys are made here, not written out, so that no scanner takes this file
// for one holding secrets.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, describe, test } from "node:test";
import { isMissing, parseQuery, parseRef, resolve, search, sessions, show } from "../lib/access.ts";
import type {
  Hit,
  Missing,
  OutlineAnswer,
  ResolveAnswer,
  SearchAnswer,
  SessionsAnswer,
  TurnAnswer,
} from "../lib/access.ts";
import { makeFixture, session, text, write } from "./fixture/make.ts";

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
const ref = (sid: string, ...rest: string[]) => [`claude:${sid}`, ...rest].join("/");

let tmp: string, home: string, proj: string, projects: string;
const folderOf = (cwd: string) => cwd.replace(/[^a-zA-Z0-9]/g, "-");
const transcript = (cwd: string, sid: string) => path.join(projects, folderOf(cwd), `${sid}.jsonl`);

/** Writes a transcript last changed when its last record was, as a host's is. */
function put(file: string, lines: Parameters<typeof write>[1]): void {
  write(file, lines);
  const times = lines.map((l) => (l as { timestamp?: string }).timestamp).filter((t) => t !== undefined);
  const last = new Date(times.sort().at(-1)!);
  fs.utimesSync(file, last, last);
}

before(() => {
  tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "coding-agent-timeline-access-")));
  fs.mkdirSync(path.join(tmp, "machine"));
  const env = makeFixture(path.join(tmp, "machine"));
  projects = path.join(env.CLAUDE_CONFIG_DIR, "projects");
  process.env.CLAUDE_CONFIG_DIR = env.CLAUDE_CONFIG_DIR;
  home = env.HOME;
  proj = path.join(home, "proj");
  for (const d of ["proj/sub", "proj/deeper/nowhere", "proj-old"])
    fs.mkdirSync(path.join(home, d), { recursive: true });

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
    transcript(path.join(home, "proj-old"), P3),
    session(P3, path.join(home, "proj-old")).prompt("2026-11-12T09:00:00.000Z", "marmalade elsewhere").lines,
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

/** Runs the command line in `cwd`: its status, its JSON answer, and what it
 * wrote to stderr. */
function run(args: string[], cwd = proj) {
  const r = spawnSync(process.execPath, [BIN, ...args], { cwd, encoding: "utf8", env: { ...process.env } });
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
    const sub = find("marmalade", { who: ["subagent"] }).hits;
    assert.deepEqual(
      sub.map((h) => [h.kind, h.subagent, h.ref]),
      [
        ["text", "agent-p1sub", ref(P1, "agent-p1sub", "1111aaaa-s006")],
        ["task", "agent-p1sub", ref(P1, "agent-p1sub", "1111aaaa-s001")],
      ],
    );
    assert.ok(sub.every((h) => h.title.startsWith("Marmalade with ")));
  });

  test("matches each word at the start of a word, in any case and order, and a phrase as written", () => {
    const said = (q: string) => find(q).hits.map((h) => h.excerpt);
    assert.deepEqual(said("play"), ["press the play button", "Playback works"]);
    assert.deepEqual(said("button PLAY"), ["press the play button"]);
    assert.deepEqual(said('"the play"'), ["press the play button"]);
    assert.deepEqual(said('"play the"'), []);
    assert.deepEqual(said("lay"), []);
    assert.deepEqual(
      parseQuery('"a  phrase" word').map((t) => t.raw),
      [["a", "phrase"], ["word"]],
    );
  });

  test("answers the newest hits first, as many as the limit, and counts the others", () => {
    const a = find("item", { limit: 3 });
    assert.deepEqual(
      a.hits.map((h) => h.excerpt),
      ["the jam item 12", "the jam item 11", "the jam item 10"],
    );
    assert.equal(a.more, 9);
    const range = find("item", { since: Date.UTC(2026, 10, 3) / 1000, until: Date.UTC(2026, 10, 5) / 1000 });
    assert.deepEqual(
      range.hits.map((h) => h.excerpt),
      ["the jam item 4", "the jam item 3"],
    );
    assert.equal(range.more, 0);
  });

  test("counts once a record a session wrote twice", () => {
    assert.equal(find("apricot").hits.length, 1);
  });

  test("looks in the sessions started in the current folder or under it, else in the nearest above", () => {
    const a = find("marmalade");
    assert.deepEqual(a.scope, { dir: proj, sessions: 4 });
    assert.ok(!a.hits.some((h) => h.excerpt.includes("elsewhere")));
    const deeper = find("item", { cwd: path.join(proj, "deeper", "nowhere"), limit: 1 });
    assert.deepEqual(deeper.scope, { dir: proj, sessions: 4 });
    const all = find("marmalade", { all: true, cwd: path.join(home, "proj-old") });
    const every = found<SessionsAnswer>(sessions({ all: true, limit: 100 }));
    assert.deepEqual(all.scope, { all: true, sessions: every.scope.sessions });
    assert.ok(all.hits.some((h) => h.excerpt === "marmalade elsewhere"));
    const one = find("marmalade", { session: P1.slice(0, 8) });
    assert.deepEqual(one.scope, { session: ref(P1), sessions: 1 });
    assert.deepEqual(find("marmalade", { project: "proj-old" }).scope, { project: "proj-old", sessions: 1 });
  });

  test("blanks keys in what it prints", () => {
    const [hit] = find("push").hits;
    assert.equal(hit.excerpt, "Push it with [redacted secret] to the marmalade repo");
    assert.equal(hit.title, "Marmalade with [redacted secret]");
    const [baked] = find("baked", { who: ["tool"] }).hits;
    assert.equal(baked.excerpt, "marmalade baked with [redacted secret]");
  });

  test("cuts an excerpt around the match, on one line", () => {
    const [long] = found<SearchAnswer>(search({ query: "catalogue", all: true })).hits;
    assert.ok(long.excerpt.length <= 202, long.excerpt);
    assert.ok(long.excerpt.startsWith("Write the catalogue: 🍵 tea,"));
    assert.ok(long.excerpt.endsWith("…"));
  });
});

describe("references", () => {
  test("are spelled from the host, the session's id and the record's own", () => {
    const lines = fs.readFileSync(transcript(proj, P1), "utf8").split("\n").filter(Boolean);
    const said = lines.map((l) => JSON.parse(l) as { uuid?: string; message?: { content?: unknown } });
    const uuid = said.find((o) => JSON.stringify(o.message?.content ?? "").includes("Bake the"))!.uuid!;
    assert.equal(find("tart", { who: ["user"] }).hits[0].ref, `claude:${P1}/${uuid}`);
    assert.deepEqual(parseRef(`claude:${P1}/agent-p1sub/x`), {
      host: "claude",
      session: P1,
      rest: ["agent-p1sub", "x"],
    });
    assert.deepEqual(parseRef(P1).host, "claude");
    assert.throws(() => parseRef("codex:x"), /no host "codex"/);
    assert.throws(() => parseRef("claude:a b"), /is no reference/);
  });

  test("survive the session going on and other sessions coming", () => {
    const before = find("marmalade").hits.map((h) => h.ref);
    const more = session(P1, proj, { tag: "n" })
      .prompt("2026-11-20T09:00:00.000Z", "More marmalade, later")
      .say("2026-11-20T09:00:05.000Z", [text("Later marmalade.")]);
    fs.appendFileSync(transcript(proj, P1), more.lines.map((l) => JSON.stringify(l) + "\n").join(""));
    const newer = "6666ffff-0000-4000-8000-0000000000f6";
    put(transcript(proj, newer), session(newer, proj).prompt("2026-11-21T09:00:00.000Z", "marmalade again").lines);
    const after = find("marmalade", { limit: 50 }).hits.map((h) => h.ref);
    for (const r of before) assert.ok(after.includes(r), r);
    for (const r of before) assert.equal(found<TurnAnswer>(show(r)).ref, r);
  });

  test("of a record a fork copied name its parent, which show and resolve answer", () => {
    // B's copies of A's records kept A's session id.
    const copy = found<TurnAnswer>(show(ref(B, "aaaa1111-u001")));
    assert.equal(copy.ref, ref(A, "aaaa1111-u001"));
    assert.equal(copy.session.ref, ref(A));
    assert.equal(found<ResolveAnswer>(resolve(ref(B, "toolu_a01"))).ref, ref(A, "toolu_a01"));
    // Searched together, a copy is never a hit of its own.
    const hits = found<SearchAnswer>(search({ query: '"price list"', all: true, who: ["user"] })).hits;
    assert.deepEqual(
      hits.map((h) => h.ref),
      [ref(A, "aaaa1111-u001")],
    );
  });

  test(
    "of a record a fork copied under its own id name its parent too",
    { todo: "#51: a fork read alone gives the same records as read with its folder" },
    () => {
      assert.equal(found<ResolveAnswer>(resolve(ref(F, "aaaa1111-u001"))).ref, ref(A, "aaaa1111-u001"));
      const own = found<SearchAnswer>(search({ query: "price", session: F, who: ["user"] })).hits;
      assert.deepEqual(
        own.map((h) => h.excerpt),
        ["Another way to list the prices"],
      );
    },
  );

  test("of a subagent open what it was told, did and answered", () => {
    const a = found<TurnAnswer>(show(ref(P1, "agent-p1sub")));
    assert.equal(a.ref, ref(P1, "agent-p1sub", "1111aaaa-s001"));
    assert.deepEqual(
      a.items.map((i) => [i.who, i.kind ?? i.call, i.at ?? false]),
      [
        ["subagent", "task", true],
        ["subagent", "Glob", false],
        ["subagent", "text", false],
      ],
    );
    // The call that started it names it; a record named without it is found.
    const call = found<TurnAnswer>(show(ref(P1, "toolu_p102"))).items.find((i) => i.at)!;
    assert.equal(call.subagent, ref(P1, "agent-p1sub"));
    assert.equal(found<ResolveAnswer>(resolve(ref(P1, "toolu_p1s1"))).ref, ref(P1, "agent-p1sub", "toolu_p1s1"));
    assert.equal(found<ResolveAnswer>(resolve(ref(P1, "agent-p1sub"))).type, "subagent");
  });
});

describe("show", () => {
  test("opens the turn around a record: its prompt, the agent's words, the calls and their results", () => {
    const a = found<TurnAnswer>(show(ref(A, "toolu_a05")));
    assert.equal(a.turn, ref(A, "aaaa1111-u001"));
    assert.deepEqual(a.session, { ref: ref(A), project: "shop", title: "Price list" });
    assert.deepEqual(
      a.items.map((i) => i.kind ?? i.call),
      ["human", "text", "Read", "Edit", "Bash", "Bash", "Bash", "Read", "text"],
    );
    const failed = a.items.find((i) => i.at)!;
    assert.deepEqual(
      [failed.ref, failed.call, failed.args, failed.error, failed.result],
      [ref(A, "toolu_a05"), "Bash", "npm test", true, 'Exit code 1\nnpm error Missing script: "test"'],
    );
    assert.equal(a.left, undefined);
  });

  test("cuts the texts to the size asked, and counts what it left out", () => {
    const a = found<TurnAnswer>(show(ref(A, "toolu_a05"), { size: 300 }));
    assert.equal(a.items[0].kind, "human");
    assert.ok(a.items.some((i) => i.at));
    assert.ok(a.items.length <= 3);
    assert.ok(a.left!.before! + a.left!.after! === 9 - a.items.length);
    const [hit] = found<SearchAnswer>(search({ query: "catalogue", all: true })).hits;
    const long = found<TurnAnswer>(show(hit.ref, { size: 200 }));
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
        ["user", "human"],
      ],
    );
    assert.equal(a.turns, 5);
    assert.deepEqual(a.subagents, [ref(P1, "agent-p1sub")]);
    assert.equal(a.title, "Marmalade with [redacted secret]");
  });
});

describe("sessions", () => {
  test("lists the scope's sessions, the last active first, with their size and subagents", () => {
    const a = found<SessionsAnswer>(sessions({ cwd: proj }));
    assert.deepEqual(
      a.sessions.map((s) => s.ref).sort(),
      [P1, P2, P4, R, "6666ffff-0000-4000-8000-0000000000f6"].map((s) => ref(s)).sort(),
    );
    const p1 = a.sessions.find((s) => s.ref === ref(P1))!;
    assert.deepEqual([p1.turns, p1.subagents, p1.title], [5, 1, "Marmalade with [redacted secret]"]);
    assert.equal(a.sessions.find((s) => s.ref === ref(R))!.turns, 1);
    const all = found<SessionsAnswer>(sessions({ all: true, limit: 2 }));
    assert.deepEqual([all.sessions.length, all.more], [2, all.scope.sessions - 2]);
    const every = found<SessionsAnswer>(sessions({ all: true, limit: 100 })).sessions;
    assert.equal(every.length, all.scope.sessions);
    const b = every.find((s) => s.ref === ref(B))!;
    assert.equal(b.fork, ref(A));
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
      [["search", "x", "--who", "nobody"], /--who takes user, agent, subagent, tool, host or all, not "nobody"/],
      [["search", "x", "--who", "user", "--kind", "summary"], /--kind summary is host's, not user's/],
      [["search", "x", "--all", "--project", "p"], /--all and --project each say where to look/],
      [["search", "x", "--limit", "0"], /--limit takes a whole number/],
      [["search", "x", "--since", "yesterday"], /--since takes a day/],
      [["show"], /show takes one reference/],
      [["resolve", "not a ref"], /is no reference/],
      [["show", "x", "--who", "user"], /--who is not show's/],
    ] as const) {
      const r = run([...args]);
      assert.equal(r.status, 2, `${args.join(" ")}: ${r.stderr}`);
      assert.match(r.stderr, says);
      assert.equal(r.stdout, "");
    }
  });

  test("takes plural and listed values of --who, and a day for --until includes it", () => {
    const r = run(["search", "item", "--who", "users,agents", "--since", "2026-11-03", "--until", "2026-11-04"]);
    assert.deepEqual(
      (r.json as SearchAnswer).hits.map((h) => h.excerpt),
      ["the jam item 4", "the jam item 3"],
    );
  });
});
