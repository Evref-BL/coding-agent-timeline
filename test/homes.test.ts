// Several homes of Claude Code read as one: what the command line and the MCP
// server answer of two homes, an excluded third and a second host is compared
// with a manifest written by hand, whatever the order the homes are given in,
// cold and warm, as transcripts grow, move and go.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, describe, test } from "node:test";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import type { PageData } from "../lib/data.ts";
import type { FollowAnswer } from "../lib/page-server.ts";
import type { CallsAnswer } from "../lib/work.ts";
import type { Missing, ResolveAnswer, SearchAnswer, SessionLine, SessionsAnswer } from "../lib/access.ts";
import type { HomeRead } from "../lib/sources.ts";
import { Rollout, meta, write as rollout } from "./fixture/codex.ts";
import { homeIn } from "./fixture/env.ts";
import { folderOf, put, session } from "./fixture/make.ts";
import type { Line } from "./fixture/make.ts";

const BIN = path.join(import.meta.dirname, "..", "bin", "coding-agent-timeline.ts");
const NODE = ["--experimental-strip-types", "--disable-warning=ExperimentalWarning", "--conditions=timeline-source"];

const id = (n: number) => `${(0xab000000 + n).toString(16)}-0000-4000-8000-${String(n).padStart(12, "0")}`;
/** The sessions of the manifest, by what each is there for. */
const MAIN = id(1), // in the first home, with a subagent
  SAME = id(2), // a transcript copied whole to the second home
  APART = id(3), // one history gone on by itself in each home
  FORK = id(4), // of MAIN, in the second home
  OTHER = id(5), // in the second home, of another project named shop
  SPARE = id(6), // in the home nobody asked for
  LATER = id(7); // written while the store is warm
const THREAD = "019b0000-0000-7000-8000-00000000c0de";
/** What only the excluded home holds. */
const SENTINEL = "kumquat";

/** A call the manifest knows: its session, its subagent, its seconds, whether
 * it failed, and the homes whose transcript of the session holds it. */
interface Known {
  session: string;
  agent?: string;
  secs: number;
  failed?: true;
  homes: ("first" | "second" | "codex")[];
}
const KNOWN: Record<string, Known> = {
  toolu_main1: { session: MAIN, secs: 1, homes: ["first"] },
  toolu_main2: { session: MAIN, secs: 5, failed: true, homes: ["first"] },
  toolu_main3: { session: MAIN, secs: 40, homes: ["first"] },
  toolu_sub1: { session: MAIN, agent: "agent-counter", secs: 2, homes: ["first"] },
  toolu_same1: { session: SAME, secs: 3, failed: true, homes: ["first", "second"] },
  toolu_apart1: { session: APART, secs: 1, homes: ["first", "second"] },
  toolu_apart2: { session: APART, secs: 7, homes: ["first"] },
  toolu_apart3: { session: APART, secs: 9, failed: true, homes: ["second"] },
  toolu_fork1: { session: FORK, secs: 4, homes: ["second"] },
  toolu_other1: { session: OTHER, secs: 6, failed: true, homes: ["second"] },
  call_thread1: { session: THREAD, secs: 8, homes: ["codex"] },
};
/** The one call two transcripts of its session tell differently. */
const TOLD_APART = "toolu_apart4";

let tmp: string, env: Record<string, string>, first: string, second: string, spare: string, shop: string;
const gone = () => path.join(tmp, "gone");
const file = (home: string, cwd: string, session: string) =>
  path.join(home, "projects", folderOf(cwd), `${session}.jsonl`);

before(() => {
  tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "coding-agent-timeline-homes-")));
  [first, second, spare] = ["first", "second", "spare"].map((d) => path.join(tmp, d));
  shop = path.join(tmp, "a", "shop");
  const elsewhere = path.join(tmp, "b", "shop");
  for (const d of [shop, elsewhere]) fs.mkdirSync(d, { recursive: true });

  const day = "2026-12-01T";
  const main = session(MAIN, shop)
    .prompt(`${day}09:00:00.000Z`, "Weigh the pears")
    .ran(`${day}09:00:10.000Z`, "toolu_main1", "Bash", { command: "ls" }, "pears")
    .ran(`${day}09:00:20.000Z`, "toolu_main2", "Read", { file_path: "gone.md" }, "File does not exist.", {
      secs: 5,
      failed: true,
    });
  const shared = [...main.lines];
  main
    .call(`${day}09:01:00.000Z`, "toolu_main3", "Agent", { description: "Count", prompt: "Count the pears" })
    .result(`${day}09:01:40.000Z`, "toolu_main3", "Four pears.", false, {
      toolUseResult: { status: "completed", agentId: "counter" },
    });
  put(file(first, shop, MAIN), main.lines);
  put(
    path.join(first, "projects", folderOf(shop), MAIN, "subagents", "agent-counter.jsonl"),
    session(MAIN, shop, { tag: "s" })
      .prompt(`${day}09:01:01.000Z`, "Count the pears", { isSidechain: true, agentId: "counter" })
      .ran(`${day}09:01:05.000Z`, "toolu_sub1", "Bash", { command: "wc -l pears" }, "4", {
        secs: 2,
        sidechain: true,
        extra: { agentId: "counter" },
      }).lines,
  );

  // The same transcript, whole, in both.
  const same = session(SAME, shop)
    .prompt(`${day}10:00:00.000Z`, "Weigh the plums")
    .ran(`${day}10:00:10.000Z`, "toolu_same1", "Read", { file_path: "plums.md" }, "File does not exist.", {
      secs: 3,
      failed: true,
    });
  put(file(first, shop, SAME), same.lines);
  put(file(second, shop, SAME), same.lines);

  // One history copied, then gone on in each; and one record told apart.
  const start = session(APART, shop)
    .prompt(`${day}11:00:00.000Z`, "Weigh the quinces")
    .ran(`${day}11:00:10.000Z`, "toolu_apart1", "Bash", { command: "scale" }, "ready");
  const goneOn = (tag: string) => {
    const s = session(APART, shop, { tag });
    s.lines.push(...start.lines);
    return s;
  };
  put(
    file(first, shop, APART),
    goneOn("x")
      .ran(`${day}11:01:00.000Z`, "toolu_apart2", "Bash", { command: "scale quinces" }, "7 kg", { secs: 7 })
      .ran(`${day}11:02:00.000Z`, TOLD_APART, "Bash", { command: "scale one" }, "1 kg").lines,
  );
  put(
    file(second, shop, APART),
    goneOn("y")
      .ran(`${day}11:01:30.000Z`, "toolu_apart3", "Bash", { command: "scale all" }, "Exit code 1\nno scale", {
        secs: 9,
        failed: true,
      })
      .ran(`${day}11:02:00.000Z`, TOLD_APART, "Bash", { command: "scale two" }, "2 kg").lines,
  );

  // A fork, in the second home: the parent's records as it had them, then its own.
  const fork = session(FORK, shop);
  fork.lines.push(...shared);
  fork
    .prompt(`${day}12:00:00.000Z`, "Weigh the pears again")
    .ran(`${day}12:00:10.000Z`, "toolu_fork1", "Bash", { command: "scale pears" }, "5 kg", { secs: 4 });
  put(file(second, shop, FORK), fork.lines);

  put(
    file(second, elsewhere, OTHER),
    session(OTHER, elsewhere)
      .prompt(`${day}13:00:00.000Z`, "Weigh the figs")
      .ran(`${day}13:00:10.000Z`, "toolu_other1", "Read", { file_path: "figs.md" }, "File does not exist.", {
        secs: 6,
        failed: true,
      }).lines,
  );
  put(
    file(spare, shop, SPARE),
    session(SPARE, shop)
      .prompt(`${day}14:00:00.000Z`, `Weigh the ${SENTINEL}s`)
      .ran(`${day}14:00:10.000Z`, "toolu_spare1", "Read", { file_path: `${SENTINEL}.md` }, "File does not exist.", {
        failed: true,
      }).lines,
  );

  const codex = path.join(tmp, "home", ".codex");
  const at = `${day}15:00:00.000Z`;
  rollout(
    codex,
    THREAD,
    at,
    new Rollout(THREAD)
      .add(at, "session_meta", meta(THREAD, at, shop))
      .add(`${day}15:00:01.000Z`, "turn_context", { turn_id: "turn-1", cwd: shop, model: "gpt-5.5" })
      .event(`${day}15:00:01.000Z`, { type: "task_started", turn_id: "turn-1" })
      .user(`${day}15:00:02.000Z`, "Weigh the apples", "msg_u1")
      .call(`${day}15:00:10.000Z`, "call_thread1", "exec_command", { cmd: "scale apples" })
      .output(`${day}15:00:18.000Z`, "call_thread1", "Process exited with code 0\nOutput:\n3 kg").lines,
    false,
  );
  // The first home is the one Claude Code uses here.
  env = {
    ...(homeIn(path.join(tmp, "home")) as Record<string, string>),
    CLAUDE_CONFIG_DIR: first,
    XDG_CACHE_HOME: path.join(tmp, "cache"),
    PATH: process.env.PATH ?? "",
    TZ: "UTC",
    CLAUDE_CODE_SESSION_ID: "",
  };
});
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

const chosen = (homes: string[]) => homes.flatMap((h) => ["--claude-home", h]);
const run = (args: string[], more: Record<string, string> = {}, cwd = shop) =>
  spawnSync(process.execPath, [...NODE, BIN, ...args], { cwd, encoding: "utf8", env: { ...env, ...more } });
/** What a command prints, with no store of its own to start from where `cold`. */
let caches = 0;
function said(args: string[], cold = false): string {
  const r = run(args, cold ? { XDG_CACHE_HOME: path.join(tmp, `cold-${++caches}`) } : {});
  assert.ok(r.status === 0 || r.stdout, `${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
}
const answered = <T>(args: string[], cold = false) => JSON.parse(said(args, cold)) as T;

const LIST = ["calls", "--all", "--limit", "100"];
const both = () => chosen([first, second]);

/** What an answer says of each call: its session, its seconds, its failure. */
const told = (a: CallsAnswer) =>
  Object.fromEntries(
    a
      .calls!.map((c) => {
        const [, session, agent, call] = /^\w+:([^/]+)(?:\/([^/]+))?\/([^/]+)$/.exec(c.ref)!;
        return [call, { session, ...(agent && { agent }), secs: c.secs, ...(c.error && { failed: true }) }] as const;
      })
      .sort(([x], [y]) => (x < y ? -1 : 1)),
  );
/** The same, of the calls known in the homes `homes`, Codex's always. */
const known = (homes: string[], more: Record<string, Known> = {}) =>
  Object.fromEntries(
    Object.entries<Known>({ ...KNOWN, [TOLD_APART]: { session: APART, secs: 1, homes: ["first", "second"] }, ...more })
      .filter(([, k]) => k.homes.some((h) => h === "codex" || homes.includes(h)))
      .map(
        ([call, { session, agent, secs, failed }]) =>
          [call, { session, ...(agent && { agent }), secs, ...(failed && { failed }) }] as const,
      )
      .sort(([x], [y]) => (x < y ? -1 : 1)),
  );
/** A manifest's totals, summed here and not by what is tested. */
const sums = (of: ReturnType<typeof known>) => ({
  sessions: new Set(Object.values(of).map((k) => k.session)).size,
  calls: Object.keys(of).length,
  failed: Object.values(of).filter((k) => "failed" in k).length,
  secs: Object.values(of).reduce((n, k) => n + k.secs, 0),
});
const totals = ({ total }: CallsAnswer) => {
  const { sessions, calls, failed, secs } = total!;
  return { sessions, calls, failed, secs };
};

describe("Two homes of Claude Code", () => {
  test("are read as the manifest says, each call once, and the other host's work once", () => {
    const got = answered<CallsAnswer>([...LIST, ...both()]);
    assert.deepEqual(told(got), known(["first", "second"]));
    assert.deepEqual(totals(got), sums(known(["first", "second"])));
    assert.deepEqual(got.scope.homes, [
      { home: first, sessions: 3, shared: 2 },
      { home: second, sessions: 4, shared: 2 },
    ]);
    const { sessions } = answered<SessionsAnswer>(["sessions", "--all", ...both()]);
    assert.deepEqual(
      (sessions as SessionLine[]).map((s) => [s.ref, s.copies, s.fork]),
      [
        [`codex:${THREAD}`, undefined, undefined],
        [`claude:${OTHER}`, undefined, undefined],
        [`claude:${FORK}`, undefined, `claude:${MAIN}`],
        [`claude:${APART}`, 2, undefined],
        [`claude:${SAME}`, 2, undefined],
        [`claude:${MAIN}`, undefined, undefined],
      ],
    );
  });

  test("a manifest that counts a shared home twice is no longer what they hold", () => {
    const got = totals(answered<CallsAnswer>([...LIST, ...both()]));
    const [a, b] = [sums(known(["first"])), sums(known(["second"]))];
    assert.notDeepEqual(got, {
      sessions: a.sessions + b.sessions,
      calls: a.calls + b.calls,
      failed: a.failed + b.failed,
      secs: a.secs + b.secs,
    });
  });

  test("answer alike in any order, named twice, by a link, cold and warm", () => {
    const link = path.join(tmp, "link");
    fs.symlinkSync(second, link, "junction");
    for (const command of [LIST, ["sessions", "--all"], ["search", "weigh", "--all"], ["summary", "--all"]]) {
      const cold = said([...command, ...both()], true);
      assert.equal(said([...command, ...both()]), cold);
      assert.equal(said([...command, ...both()]), cold, "warm");
      assert.equal(said([...command, ...chosen([second, first])]), cold, "in the other order");
      assert.equal(said([...command, ...chosen([first, second, link, `${first}${path.sep}`])]), cold, "named again");
    }
    fs.rmSync(link);
  });

  test("keep nothing of theirs in an answer of one, once the store holds all three", () => {
    said([...LIST, ...chosen([first, second, spare])]);
    const alone = said([...LIST, ...chosen([first])]);
    assert.equal(alone, said([...LIST, ...chosen([first])], true));
    assert.deepEqual(told(JSON.parse(alone) as CallsAnswer), known(["first"]));
    for (const args of [
      ["search", SENTINEL, "--all"],
      ["sessions", "--all"],
      LIST,
      ["calls", "--all", "--failed", "--by", "pattern"],
      ["files", "--all"],
      ["cost", "--all"],
      ["summary", "--all"],
      ["show", `claude:${SPARE}`],
      ["resolve", `claude:${SPARE}/toolu_spare1`],
    ]) {
      const out = said([...args, ...both()]);
      // What was asked for is said again; nothing else of it is.
      assert.ok(!out.replaceAll(`"query":"${SENTINEL}"`, "").includes(SENTINEL), out);
      if (args[0] !== "show" && args[0] !== "resolve") assert.ok(!out.includes(SPARE), out);
      else assert.match(out, /"error":"absent".*not among the 2 read/);
    }
  });

  test("leave what Claude Code's one home answers as it was, without the option", () => {
    const got = answered<CallsAnswer>(LIST);
    assert.deepEqual(told(got), known(["first"]));
    assert.equal(got.scope.homes, undefined);
    const { homes, ...scope } = answered<CallsAnswer>([...LIST, ...chosen([first])]).scope;
    assert.deepEqual(scope, got.scope);
    assert.deepEqual(homes, [{ home: first, sessions: 3 }]);
  });

  test("open the evidence of each call that no two transcripts tell apart", () => {
    const { calls } = answered<CallsAnswer>([...LIST, ...both()]);
    for (const { ref } of calls!) {
      const call = ref.split("/").at(-1)!;
      if (call === TOLD_APART) continue;
      const at = answered<ResolveAnswer>(["resolve", ref, ...both()]);
      const { session, homes } = KNOWN[call];
      assert.equal(at.ref, ref);
      const files = [at.file, ...(at.also ?? [])].sort();
      const homeOf = { first, second, codex: path.join(tmp, "home", ".codex") };
      assert.equal(files.length, homes.length, call);
      files.forEach((f, i) => {
        assert.ok(f.startsWith(homeOf[homes[i]] + path.sep), `${call}: ${f}`);
        assert.ok(fs.readFileSync(f, "utf8").includes(call));
      });
      assert.match(said(["show", ref, ...both()]), new RegExp(session.slice(0, 8)));
    }
  });

  test("say so of a record their transcripts tell apart, and open it in one home alone", () => {
    const ref = `claude:${APART}/${TOLD_APART}`;
    const got = answered<Missing>(["resolve", ref, ...both()]);
    assert.equal(got.error, "ambiguous");
    assert.deepEqual(got.files!.sort(), [file(first, shop, APART), file(second, shop, APART)]);
    assert.match(said(["show", ref, ...chosen([first])]), /scale one/);
    assert.match(said(["show", ref, ...chosen([second])]), /scale two/);
  });

  test(
    "open a session that one home's copy cannot give from the other's, and name the file not read",
    { skip: process.platform === "win32" || process.getuid?.() === 0 },
    () => {
      const [a, b] = ["closed", "open"].map((d) => path.join(tmp, d));
      const sid = id(20);
      const lines = session(sid, shop)
        .prompt("2026-12-03T09:00:00.000Z", "Weigh the figs")
        .ran("2026-12-03T09:00:10.000Z", "toolu_two1", "Bash", { command: "scale" }, "2 kg").lines;
      for (const home of [a, b]) put(file(home, shop, sid), lines);
      put(
        path.join(b, "projects", folderOf(shop), sid, "subagents", "agent-two.jsonl"),
        session(sid, shop, { tag: "s" }).prompt("2026-12-03T09:00:11.000Z", "Weigh one", {
          isSidechain: true,
          agentId: "two",
        }).lines,
      );
      const [shut, whole] = [file(a, shop, sid), file(b, shop, sid)];
      const page = answered<ResolveAnswer>(["resolve", `claude:${sid}/toolu_two1`, ...chosen([b])]).page!;
      fs.chmodSync(shut, 0);
      try {
        for (const ref of ["", "/#1", "/toolu_two1", "/agent-two", page.slice(`claude:${sid}`.length)].map(
          (r) => `claude:${sid}${r}`,
        ))
          for (const homes of [
            [a, b],
            [b, a],
          ]) {
            const { unreadable, ...rest } = answered<ResolveAnswer>(["resolve", ref, ...chosen(homes)]);
            assert.deepEqual(rest, answered<ResolveAnswer>(["resolve", ref, ...chosen([b])]), ref);
            assert.deepEqual(unreadable, [shut], ref);
            const shown = answered<{ unreadable?: string[] }>(["show", ref, ...chosen(homes)]);
            assert.deepEqual(shown, { ...answered<object>(["show", ref, ...chosen([b])]), unreadable: [shut] }, ref);
          }
        const out = path.join(tmp, "half-read.html");
        const made = run(["report", "--session", sid, "--out", out, ...chosen([a, b])]);
        assert.equal(made.status, 0, made.stderr);
        assert.match(made.stderr, /not read: 1 transcript \(EACCES\)/);
        const list = run(["report", ...chosen([a, b])]);
        assert.match(list.stdout, /Weigh the figs/);
        assert.doesNotMatch(list.stdout, /could not be read/);
        fs.chmodSync(whole, 0);
        for (const ref of [`claude:${sid}`, `claude:${sid}/toolu_two1`]) {
          const none = answered<Missing>(["show", ref, ...chosen([a, b])]);
          assert.deepEqual([none.error, none.files?.toSorted()], ["unreadable", [shut, whole].sort()], ref);
        }
      } finally {
        for (const f of [shut, whole]) fs.chmodSync(f, 0o644);
      }
    },
  );

  test("keep a project's and a folder's scope", () => {
    const here = answered<CallsAnswer>(["calls", "--limit", "100", ...both()]);
    const { toolu_other1: _, ...rest } = known(["first", "second"]);
    assert.deepEqual(told(here), rest, "the folder's, not the other project of its name");
    assert.equal(totals(answered(["calls", "--project", "shop", ...both()])).calls, Object.keys(rest).length + 1);
  });

  test("name one that is missing or is no home, and answer from the others", () => {
    const empty = path.join(tmp, "empty");
    fs.mkdirSync(empty);
    const got = answered<CallsAnswer>([...LIST, ...chosen([gone(), empty, first])]);
    assert.deepEqual(told(got), known(["first"]));
    const errors = Object.fromEntries(got.scope.homes!.map((h: HomeRead) => [path.basename(h.home), h.error]));
    assert.equal(errors.first, undefined);
    assert.match(errors.gone!, /absent/);
    assert.match(errors.empty!, /no projects folder/);
    const none = answered<Missing>(["show", `claude:${OTHER}`, ...chosen([gone(), first])]);
    assert.equal(none.error, "absent");
    assert.match(none.message, /gone \(absent/);
  });

  test("are refused beside what says where the sessions are itself, or as no value", () => {
    const wrong = (args: string[], says: RegExp) => {
      const r = run(args);
      assert.equal(r.status, 2, r.stdout);
      assert.match(r.stderr, says);
    };
    wrong([...LIST, "--page", "x.html", ...both()], /--claude-home and --page each say where/);
    wrong([...LIST, "--records", "x", ...both()], /--claude-home and --records each say where/);
    wrong(["open", "x.html", ...both()], /--claude-home is not open's/);
    wrong([...LIST, "--claude-home"], /--claude-home takes a home/);
    wrong([...LIST, "--claude-home", "--failed"], /--claude-home takes a home/);
    wrong([...LIST, "--claude-home="], /--claude-home takes a home/);
  });

  test("answer the MCP server's tools as they do the command line", async () => {
    const client = new Client({ name: "test", version: "0" });
    await client.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: [...NODE, BIN, "mcp", ...chosen([second, first])],
        cwd: shop,
        env,
        stderr: "pipe",
      }),
    );
    try {
      const asked = async (name: string, args: Record<string, unknown>) =>
        ((await client.callTool({ name, arguments: args })) as { content: { text: string }[] }).content[0].text;
      for (let time = 0; time < 2; time++) {
        assert.equal(await asked("calls", { all: true, limit: 100 }), said([...LIST, ...both()]));
        assert.equal(await asked("sessions", { all: true }), said(["sessions", "--all", ...both()]));
        assert.equal(
          await asked("search", { words: "weigh", all: true }),
          said(["search", "weigh", "--all", ...both()]),
        );
        assert.equal(await asked("summary", { all: true }), said(["summary", "--all", ...both()]));
        for (const ref of [
          `claude:${MAIN}/agent-counter/toolu_sub1`,
          `claude:${APART}/${TOLD_APART}`,
          `claude:${SPARE}`,
        ])
          for (const tool of ["show", "resolve"])
            assert.equal(await asked(tool, { ref }), said([tool, ref, ...both()]), `${tool} ${ref}`);
      }
      // One that grows while the server keeps what it read.
      const grown = file(second, shop, FORK),
        was = fs.readFileSync(grown);
      const more = session(FORK, shop, { tag: "g" }).ran("2026-12-01T12:01:00.000Z", "toolu_fork2", "Bash", {}, "ok");
      fs.appendFileSync(grown, more.lines.map((l: Line) => JSON.stringify(l) + "\n").join(""));
      const got = JSON.parse(await asked("calls", { all: true, limit: 100 })) as CallsAnswer;
      assert.deepEqual(
        told(got),
        known(["first", "second"], { toolu_fork2: { session: FORK, secs: 1, homes: ["second"] } }),
      );
      fs.writeFileSync(grown, was);
    } finally {
      await client.close();
    }
  });

  test("are read again as their transcripts grow, move and go", () => {
    const now = (more: Record<string, Known>, without: string[] = []) => {
      const warm = said([...LIST, ...both()]);
      assert.equal(warm, said([...LIST, ...both()], true), "as without a store");
      assert.deepEqual(
        told(JSON.parse(warm) as CallsAnswer),
        Object.fromEntries(
          Object.entries(known(["first", "second"], more)).filter(([, k]) => !without.includes(k.session)),
        ),
      );
    };
    const later = session(LATER, shop)
      .prompt("2026-12-02T09:00:00.000Z", "Weigh the grapes")
      .ran("2026-12-02T09:00:10.000Z", "toolu_later1", "Bash", {}, "1 kg");
    const at = file(first, shop, LATER),
      moved = file(second, shop, LATER);
    const one = { toolu_later1: { session: LATER, secs: 1, homes: ["first"] } } satisfies Record<string, Known>;
    put(at, later.lines);
    now(one);
    later.ran("2026-12-02T09:01:10.000Z", "toolu_later2", "Bash", {}, "2 kg", { secs: 2, failed: true });
    put(at, later.lines);
    const two = {
      ...one,
      toolu_later2: { session: LATER, secs: 2, failed: true, homes: ["first"] },
    } satisfies Record<string, Known>;
    now(two);
    fs.renameSync(at, moved);
    now(two);
    fs.rmSync(moved);
    now({});
    // A copy that goes leaves the other's history.
    const copy = file(first, shop, SAME),
      held = fs.readFileSync(copy);
    fs.rmSync(copy);
    now({});
    fs.writeFileSync(copy, held);
    now({});
  });

  test("give a page, a report and records files what they hold", () => {
    const { homes, page, ...holds } = answered<{ page: string; calls: number; sessions: number; homes: HomeRead[] }>([
      "page",
      "--all",
      ...both(),
    ]);
    const all = known(["first", "second"]);
    assert.deepEqual([holds.sessions, holds.calls], [sums(all).sessions, sums(all).calls]);
    assert.equal(homes.length, 2);
    assert.ok(!fs.readFileSync(page, "utf8").includes(SENTINEL));
    assert.equal(answered<CallsAnswer>([...LIST, "--page", page]).total!.calls, sums(all).calls);

    const out = path.join(tmp, "records");
    const wrote = answered<{ sessions: number; homes: HomeRead[] }>(["records", "--all", "--out", out, ...both()]);
    assert.equal(wrote.sessions, sums(all).sessions);
    assert.deepEqual(told(answered<CallsAnswer>([...LIST, "--records", out])), all);

    const built = path.join(tmp, "built");
    fs.mkdirSync(built);
    fs.writeFileSync(path.join(built, "config.json"), JSON.stringify({ author: "nobody" }));
    const r = run(["--no-github", ...chosen([first, second, gone()])], {}, built);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stderr, /gone is not read whole: absent/);
    const report = path.join(tmp, "report.html");
    assert.equal(run(["report", "--session", OTHER, "--out", report]).status, 1);
    assert.equal(run(["report", "--session", OTHER, "--out", report, ...both()]).status, 0);
  });

  test("are those of the page that follows, which its own thread reads", async () => {
    const cli = spawn(
      process.execPath,
      [...NODE, BIN, "page", "--follow", "--all", "--no-github", "--port", "0"].concat([
        "--since",
        "2026-12-01",
        ...both(),
      ]),
      { cwd: shop, env },
    );
    try {
      const url = await new Promise<URL>((done, fail) => {
        let out = "";
        cli.stdout.on("data", (chunk) => {
          out += String(chunk);
          const at = /http:\S+/.exec(out);
          if (at) done(new URL(at[0]));
        });
        cli.once("exit", (code) => fail(new Error(`it stopped: ${code}`)));
      });
      const headers = { authorization: `Bearer ${url.hash.replace("#key=", "")}` };
      const events = await fetch(`${url.origin}/events?key=${url.hash.replace("#key=", "")}`);
      const reader = events.body!.getReader();
      let data: PageData | null = null;
      while ((data?.sessions.length ?? 0) < 6) {
        await reader.read();
        ({ data } = (await (await fetch(`${url.origin}/data`, { headers })).json()) as FollowAnswer);
      }
      await reader.cancel();
      assert.deepEqual([...data!.callIds!].sort(), Object.keys(known(["first", "second"])).sort());
    } finally {
      cli.removeAllListeners("exit");
      cli.kill();
    }
  });

  test("answer a search with each message once, by the words of one that no other holds", () => {
    const hits = answered<SearchAnswer>(["search", "weigh", "--all", "--who", "user", "--limit", "50", ...both()]).hits;
    assert.equal(hits.length, 6, "one for each prompt: the fork's own, and its parent's once");
  });
});
