// The time a call waited before its host started it, and the time from then
// on: what `calls` answers of made-up transcripts, whose lines are mixed by
// a seeded generator, is compared with deltas worked out here, from the raw
// timestamps of the lines alone.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, describe, test } from "node:test";
import type { ResolveAnswer, TurnAnswer } from "../lib/access.ts";
import { STEPS } from "../lib/retrospective.ts";
import type { CallsAnswer } from "../lib/work.ts";
import { Rollout, meta, write as writeThread } from "./fixture/codex.ts";
import { fixturePath, homeIn } from "./fixture/env.ts";
import { folderOf, put, session, write } from "./fixture/make.ts";
import type { Line } from "./fixture/make.ts";

const BIN = path.join(import.meta.dirname, "..", "bin", "coding-agent-timeline.ts");
const NODE = ["--experimental-strip-types", "--disable-warning=ExperimentalWarning", "--conditions=timeline-source"];

let tmp: string, shop: string, env: Record<string, string>;
before(() => {
  tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "coding-agent-timeline-starts-")));
  shop = path.join(tmp, "shop");
  fs.mkdirSync(shop);
  env = {
    ...(homeIn(path.join(tmp, "home")) as Record<string, string>),
    XDG_CACHE_HOME: path.join(tmp, "cache"),
    PATH: process.env.PATH ?? "",
    TZ: "UTC",
    CLAUDE_CODE_SESSION_ID: "",
  };
});
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

function answered<T>(home: string, args: string[], more: Record<string, string> = {}): T {
  const r = spawnSync(process.execPath, [...NODE, BIN, ...args], {
    cwd: shop,
    encoding: "utf8",
    env: { ...env, CLAUDE_CONFIG_DIR: home, ...more },
    maxBuffer: 2 ** 28,
  });
  assert.ok(r.stdout, `${args.join(" ")}: ${r.stderr}`);
  return JSON.parse(r.stdout) as T;
}
const fileIn = (home: string, sid: string) => path.join(home, "projects", folderOf(shop), `${sid}.jsonl`);

// --- The generator -----------------------------------------------------------

/** Numbers from 0 to 1 that a seed gives, the same each time (mulberry32). */
function seeded(seed: number) {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
}

/** What becomes of a call: a short one, one that waited long and ran fast,
 * one that ran long; and those whose start proves nothing. */
const FATES = [
  "short",
  "waited",
  "long",
  "again",
  "none",
  "two",
  "early",
  "late",
  "other tool",
  "running",
  "cut",
] as const;
type Fate = (typeof FATES)[number];
const TOOLS = ["Bash", "Read", "mcp__scales__weigh"];

const SESSIONS = 120;
const sidOf = (n: number) => `${(0xcd000000 + n).toString(16)}-0000-4000-8000-${String(n).padStart(12, "0")}`;
/** What each call became, by its session and id. */
const fates = new Map<string, Fate>();

/** A session's lines: a prompt, then two to six calls that overlap, the
 * start of each anywhere among them; the last line may be cut. The ids are
 * the same in every session. */
function interleaving(n: number): Line[] {
  const rand = seeded(n);
  const upTo = (max: number) => Math.floor(rand() * max);
  const sid = sidOf(n);
  const from = Date.parse("2026-12-01T00:00:00.000Z") + n * 600_000;
  const at = (ms: number) => new Date(ms).toISOString();
  const prompt = session(sid, shop, { tag: "p" }).prompt(at(from), "Weigh the pears").lines;
  const timed: { line: Line; order: number }[] = [];
  let tail: string | null = null;
  const calls = 2 + upTo(5);
  for (let i = 1; i <= calls; i++) {
    const id = `toolu_${i}`,
      tool = TOOLS[upTo(TOOLS.length)];
    // Each fate comes up, whatever the seeds give.
    let fate = i === 1 ? FATES[n % FATES.length] : FATES[upTo(FATES.length)];
    if (fate === "cut" && tail !== null) fate = "none";
    fates.set(`${sid}/${id}`, fate);
    const asked = from + 1000 + upTo(20_000);
    const wait = fate === "waited" ? 60_000 + upTo(200_000) : upTo(900);
    const ran = fate === "long" ? 60_000 + upTo(200_000) : upTo(900);
    const began = fate === "early" ? asked - 1 - upTo(500) : asked + wait;
    const ended = fate === "early" ? asked + 1 + ran : began + ran;
    const failed = rand() < 0.3;
    const w = (tag: string) => session(sid, shop, { tag: `${tag}${i}-` });
    const add = (lines: Line[], order: number) => timed.push(...lines.map((line) => ({ line, order })));
    add(w("c").call(at(asked), id, tool, { command: `weigh ${i}` }).lines, asked);
    const started = (t: number, name = tool) => w("s").started(at(t), id, name).lines;
    // Before the call's own line, in its place, or after the result.
    const place = [asked - 1, began, ended + 1][upTo(3)];
    if (fate === "cut") {
      // The host was stopped as it wrote the start.
      tail = JSON.stringify(started(began)[0]).slice(0, -20);
      add(w("r").result(at(ended), id, "7 kg", failed).lines, ended);
      continue;
    }
    if (fate !== "none")
      add(started(fate === "late" ? ended + 1 : began, fate === "other tool" ? "Write" : tool), place);
    if (fate === "again") add(started(began), ended + 2);
    if (fate === "two") add(started(began + 1), ended + 2);
    if (fate !== "running") add(w("r").result(at(ended), id, "7 kg", failed).lines, ended);
  }
  timed.sort((a, b) => a.order - b.order);
  return [...prompt, ...timed.map((x) => x.line), ...(tail === null ? [] : [tail])];
}

// --- The expected times ------------------------------------------------------

/** A call as the raw lines tell it, in whole milliseconds. */
interface Raw {
  secs?: number;
  before?: number;
  after?: number;
  failed: boolean;
  tool: string;
  /** Without a start, how long other calls of its session overlap it. */
  overlapped?: number;
}

/** What the lines of a home's transcripts tell of each call, read as text:
 * the file's name, each request's time, its starts' and its result's. */
function walked(home: string): Map<string, Raw> {
  const out = new Map<string, Raw>();
  const dir = path.join(home, "projects", folderOf(shop));
  for (const name of fs.readdirSync(dir)) {
    const asked = new Map<string, { t: number; tool: string }>(),
      ended = new Map<string, { t: number; failed: boolean }>(),
      noted = new Map<string, Set<string>>();
    for (const text of fs.readFileSync(path.join(dir, name), "utf8").split("\n")) {
      let o;
      try {
        o = JSON.parse(text);
      } catch {
        continue;
      }
      const t = Date.parse(o.timestamp);
      if (o.type === "call-started")
        noted.set(o.toolUseId, (noted.get(o.toolUseId) ?? new Set()).add(`${t} ${o.name}`));
      for (const b of Array.isArray(o.message?.content) ? o.message.content : []) {
        if (b.type === "tool_use") asked.set(b.id, { t, tool: b.name });
        if (b.type === "tool_result") ended.set(b.tool_use_id, { t, failed: b.is_error });
      }
    }
    for (const [id, a] of asked) {
      const e = ended.get(id);
      const raw: Raw = { failed: e?.failed ?? false, tool: a.tool, ...(e && { secs: e.t - a.t }) };
      const [only, second] = noted.get(id) ?? [];
      if (only && !second) {
        const [t, tool] = [Number(only.split(" ")[0]), only.split(" ")[1]];
        if (tool === a.tool && t >= a.t && (!e || t <= e.t)) {
          raw.before = t - a.t;
          if (e) raw.after = e.t - t;
        }
      }
      // Counted millisecond by millisecond, over the edges of the others.
      if (e && raw.before === undefined) {
        const others = [...asked].flatMap(([o, x]) => (o !== id && ended.has(o) ? [[x.t, ended.get(o)!.t]] : []));
        const edges = [a.t, e.t, ...others.flat()].filter((t) => t >= a.t && t <= e.t).sort((x, y) => x - y);
        raw.overlapped = edges
          .slice(1)
          .reduce(
            (n, to, i) => n + (others.some(([f, u]) => f <= edges[i] && to <= u && to > edges[i]) ? to - edges[i] : 0),
            0,
          );
      }
      out.set(`${name.slice(0, -6)}/${id}`, raw);
    }
  }
  return out;
}

/** Whether an answer's seconds are `ms`, to the tenth it gives. */
function same(secs: number | undefined, ms: number | undefined, what: string) {
  if (ms === undefined || secs === undefined) return assert.equal(secs, ms, what);
  assert.ok(Math.abs(secs - ms / 1000) <= 0.0501, `${what}: ${secs} s, not ${ms} ms`);
}

/** Compares totals, or a row, with the calls they count. */
function sameTotals(got: NonNullable<CallsAnswer["total"]> | NonNullable<CallsAnswer["rows"]>[number], of: Raw[]) {
  const done = of.filter((r) => r.secs !== undefined);
  const known = done.filter((r) => r.before !== undefined);
  const sum = (k: "secs" | "before" | "after" | "overlapped", list: Raw[]) => list.reduce((n, r) => n + r[k]!, 0);
  assert.equal(got.calls, of.length, "calls");
  assert.equal(got.failed, of.filter((r) => r.failed).length, "failed");
  same(got.secs, sum("secs", done), "seconds");
  assert.equal(got.starts?.known ?? 0, known.length, "known starts");
  assert.equal(got.starts?.unknown ?? 0, done.length - known.length, "unknown starts");
  same(got.starts?.beforeStart, known.length ? sum("before", known) : undefined, "seconds before the starts");
  same(got.starts?.afterStart, known.length ? sum("after", known) : undefined, "seconds after the starts");
  const untold = done.filter((r) => r.before === undefined),
    alone = untold.filter((r) => r.overlapped === 0);
  const some = untold.length > 0;
  same(got.starts?.overlapped, some ? sum("overlapped", untold) : undefined, "seconds others overlap");
  assert.equal(got.starts?.alone, some ? alone.length : undefined, "calls no other overlaps");
  same(got.ran, sum("after", known) + sum("secs", untold) - sum("overlapped", untold), "seconds they ran");
  same(got.starts?.aloneSecs, some ? sum("secs", alone) : undefined, "their seconds");
}

/** Compares the calls listed, and their totals, with those the lines tell. */
function sameCalls(got: CallsAnswer, expected: ReadonlyMap<string, Raw>) {
  assert.deepEqual(
    got.calls!.map((c) => c.ref.replace(/^claude:/, "")).sort(),
    [...expected.keys()].sort(),
    "the calls listed",
  );
  for (const c of got.calls!) {
    const raw = expected.get(c.ref.replace(/^claude:/, ""))!;
    same(c.secs, raw.secs, `${c.ref} until its result`);
    same(c.beforeStart, raw.before, `${c.ref} before its start`);
    same(c.afterStart, raw.after, `${c.ref} after its start`);
    same(c.overlapped, raw.overlapped || undefined, `${c.ref} overlapped`);
    assert.equal(c.error ?? false, raw.failed, c.ref);
  }
  sameTotals(got.total!, [...expected.values()]);
}

const LIST = ["calls", "--all", "--limit", "10000"];

describe("the calls of seeded interleavings", () => {
  let home: string, expected: Map<string, Raw>, got: CallsAnswer;
  before(() => {
    home = path.join(tmp, "seeded");
    for (let n = 0; n < SESSIONS; n++) {
      const lines = interleaving(n);
      write(fileIn(home, sidOf(n)), lines, { changed: "last", eol: "\n" });
      // A cut line has no end.
      if (typeof lines.at(-1) === "string")
        fs.truncateSync(fileIn(home, sidOf(n)), fs.statSync(fileIn(home, sidOf(n))).size - 1);
    }
    expected = walked(home);
    got = answered(home, LIST);
  });
  const mutated = (change: (m: Map<string, Raw>) => void) => {
    const m = new Map([...expected].map(([k, r]) => [k, { ...r }]));
    change(m);
    return m;
  };

  test("hold each fate, and what the generator made of it", () => {
    const proven = new Set<Fate>(["short", "waited", "long", "again", "running"]);
    const count = new Map<Fate, number>();
    for (const [key, fate] of fates) {
      count.set(fate, (count.get(fate) ?? 0) + 1);
      const raw = expected.get(key)!;
      assert.equal(raw.before !== undefined, proven.has(fate), `${key}, ${fate}`);
      if (fate === "waited") assert.ok(raw.before! >= 60_000 && raw.after! < 1000, key);
      if (fate === "long") assert.ok(raw.before! < 1000 && raw.after! >= 60_000, key);
    }
    assert.deepEqual([...count.keys()].sort(), [...FATES].sort());
    assert.ok([...count.values()].every((n) => n >= 10));
  });

  test("are told with the seconds either side of their starts, and with none where no start is proven", () => {
    sameCalls(got, expected);
  });

  test("are counted by tool, the failed and the slow, each with its known and unknown starts", () => {
    const slow = (r: Raw) => (r.secs ?? 0) >= 30_000;
    for (const [flags, keep] of [
      [[], () => true],
      [["--failed"], (r: Raw) => r.failed],
      [["--slow"], slow],
    ] as const) {
      const a = answered<CallsAnswer>(home, [...LIST, "--by", "tool", ...flags]);
      const kept = [...expected].filter(([, r]) => keep(r));
      sameTotals(
        a.total!,
        kept.map(([, r]) => r),
      );
      for (const row of a.rows!) {
        const of = kept.filter(([, r]) => r.tool === row.tool);
        sameTotals(
          row,
          of.map(([, r]) => r),
        );
        // A row of slow calls names the one that ran longest, which opens
        // the evidence; of two that ran as long, the longest.
        const ran = (r: Raw) => r.after ?? (r.secs ?? 0) - (r.overlapped ?? 0);
        const longest = of.reduce((a, b) =>
          (ran(b[1]) - ran(a[1]) || (b[1].secs ?? 0) - (a[1].secs ?? 0)) > 0 ? b : a,
        );
        assert.equal(row.example, flags[0] === "--slow" ? `claude:${longest[0]}` : undefined);
      }
    }
  });

  test("are told apart from two starts swapped, and from a home counted twice", () => {
    const waited = [...fates].find(([, f]) => f === "waited")![0],
      long = [...fates].find(([, f]) => f === "long")![0];
    const swapped = mutated((m) => {
      const a = m.get(waited)!,
        b = m.get(long)!;
      [a.before, a.after, b.before, b.after] = [b.before, b.after, a.before, a.after];
    });
    assert.throws(() => sameCalls(got, swapped), /before its start/);
    const twice = mutated((m) => {
      for (const [k, r] of expected) m.set(`${k}-again`, r);
    });
    assert.throws(() => sameCalls(got, twice), /the calls listed/);
    assert.throws(() => sameTotals(got.total!, [...twice.values()]), /calls/);
  });

  test("are the same with the home given twice, by a link, and from the store", () => {
    const link = path.join(tmp, "link");
    fs.symlinkSync(home, link, "junction");
    const twice = [...LIST, "--claude-home", home, "--claude-home", link];
    sameCalls(answered(home, twice, { XDG_CACHE_HOME: path.join(tmp, "other-cache") }), expected);
    sameCalls(answered(home, twice), expected);
  });

  test("are the same read from records files", () => {
    const out = path.join(tmp, "records");
    answered(home, ["records", "--all", "--out", out]);
    const page = answered<CallsAnswer>(home, ["calls", "--records", out, "--limit", "10000"]);
    sameCalls(page, expected);
  });
});

describe("a call whose start is not known", () => {
  const sid = sidOf(920),
    other = sidOf(921);
  let home: string;
  /** What calls answers of these arguments: each call's seconds, and those
   * that others overlap, by its id. */
  const told = (...args: string[]) => {
    const a = answered<CallsAnswer>(home, ["calls", "--all", ...args]);
    return [
      Object.fromEntries(a.calls!.map((c) => [c.ref.split("/").at(-1), [c.secs, c.overlapped]])),
      a.total!.starts,
    ];
  };
  before(() => {
    home = path.join(tmp, "overlaps");
    const at = (s: number) => new Date(Date.UTC(2026, 11, 10, 9) + s * 1000).toISOString();
    const s = session(sid, shop).prompt(at(-10), "Weigh the plums");
    // Three checks asked at once, whose answers come one after the other,
    // while a scale works for the first 100 seconds.
    s.call(at(0), "toolu_scale", "mcp__scales__weigh", {});
    for (const n of [1, 2, 3]) s.call(at(10), `toolu_check${n}`, "mcp__scales__check", { tray: n });
    s.result(at(100), "toolu_scale", "7 kg");
    for (const n of [1, 2, 3]) s.result(at(100 + n), `toolu_check${n}`, "even");
    // One alone; one whose end no record gives; one that a subagent's
    // start and the wait for it surround.
    s.ran(at(200), "toolu_alone", "mcp__scales__check", { tray: 4 }, "even", { secs: 2 });
    s.call(at(300), "toolu_running", "mcp__scales__weigh", {});
    s.ran(at(310), "toolu_after", "mcp__scales__check", { tray: 5 }, "even", { secs: 3 });
    s.call(at(400), "toolu_agent", "Agent", { prompt: "Weigh one" });
    s.result(at(500), "toolu_agent", "1 kg");
    put(fileIn(home, sid), s.lines);
    put(
      path.join(home, "projects", folderOf(shop), sid, "subagents", "agent-a1.jsonl"),
      session(sid, shop, { tag: "s" })
        .prompt(at(401), "Weigh one", { isSidechain: true, agentId: "a1" })
        .ran(at(410), "toolu_sub", "mcp__scales__check", { tray: 6 }, "even", {
          secs: 4,
          sidechain: true,
          extra: { agentId: "a1" },
        }).lines,
    );
    // Another session's calls, at the same time, overlap none of these.
    put(
      fileIn(home, other),
      session(other, shop)
        .prompt(at(190), "Weigh the pears")
        .ran(at(195), "toolu_other", "mcp__scales__weigh", {}, "7 kg", { secs: 200 }).lines,
    );
  });

  test("says how much of it other calls of its session overlap", () => {
    const checks = {
      toolu_check1: [91, 91],
      toolu_check2: [92, 92],
      toolu_check3: [93, 92],
      toolu_alone: [2, undefined],
      toolu_after: [3, undefined],
      // Its parent's wait for it is no other call.
      toolu_sub: [4, undefined],
    };
    const starts = { known: 0, unknown: 6, overlapped: 275, alone: 3, aloneSecs: 9 };
    // The calls a filter or a time leaves out overlap those kept.
    assert.deepEqual(told("--tool", "mcp__scales__check"), [checks, starts]);
    assert.deepEqual(told("--tool", "mcp__scales__check", "--since", "2026-12-10T09:00:05"), [checks, starts]);
    assert.deepEqual(told("--args", "4")[0], { toolu_alone: [2, undefined] });
    assert.deepEqual(told("--slow"), [
      {
        toolu_scale: [100, 90],
        toolu_check1: [91, 91],
        toolu_check2: [92, 92],
        toolu_check3: [93, 92],
        toolu_other: [200, undefined],
      },
      { known: 0, unknown: 5, overlapped: 365, alone: 1, aloneSecs: 200 },
    ]);
  });

  test("does not count the script that makes it, the wait for that script, nor a question to the person", () => {
    const at = (s: number) => new Date(Date.UTC(2026, 11, 11, 9) + s * 1000).toISOString();
    const codex = path.join(tmp, "nested-codex"),
      claude = path.join(tmp, "nested-claude"),
      thread = "019b0000-0000-7000-8000-00000000cafe";
    const weighs = (id: string, from: number, to: number) =>
      [
        at(to),
        "turn-1",
        {
          type: "McpToolCall",
          id: `exec-${id}`,
          server: "scales",
          tool: "weigh",
          arguments: {},
          status: "completed",
          result: { content: [{ type: "text", text: "7 kg" }] },
        },
        at(from),
      ] as const;
    const r = new Rollout(thread)
      .add(at(0), "session_meta", meta(thread, at(0), shop))
      .add(at(1), "turn_context", { turn_id: "turn-1", cwd: shop, model: "gpt-5.5", effort: "high" })
      .event(at(1), { type: "task_started", turn_id: "turn-1" })
      .user(at(2), "Weigh the pears", "msg_1")
      // A script that makes one call; one that the agent waits for; and one
      // that makes two at once.
      .call(at(10), "call_1", "exec", {})
      .done(...weighs("one", 11, 111))
      .output(at(112), "call_1", "done")
      .call(at(200), "call_2", "exec", {})
      .output(at(210), "call_2", "still running")
      .call(at(211), "call_3", "wait", {})
      .done(...weighs("two", 201, 300))
      .output(at(301), "call_3", "done")
      .call(at(400), "call_4", "exec", {})
      .done(...weighs("three", 401, 441))
      .done(...weighs("four", 411, 451))
      .output(at(452), "call_4", "done");
    writeThread(codex, thread, at(0), r.lines, false);
    // A question that stays open while a subagent works.
    const asking = sidOf(922);
    const s = session(asking, shop).prompt(at(-10), "Weigh the plums");
    s.call(at(500), "toolu_ask", "AskUserQuestion", { questions: [] });
    s.result(at(600), "toolu_ask", "Yes");
    put(fileIn(claude, asking), s.lines);
    put(
      path.join(claude, "projects", folderOf(shop), asking, "subagents", "agent-a1.jsonl"),
      session(asking, shop, { tag: "s" })
        .prompt(at(501), "Weigh one", { isSidechain: true, agentId: "a1" })
        .ran(at(510), "toolu_sub", "mcp__scales__weigh", {}, "7 kg", {
          secs: 50,
          sidechain: true,
          extra: { agentId: "a1" },
        }).lines,
    );
    const asks = (...args: string[]) =>
      answered<CallsAnswer>(claude, ["calls", "--all", ...args], { CODEX_HOME: codex });
    const told = asks("--limit", "50").calls!.map((c) => [c.ref.split("/").at(-1), [c.secs, c.overlapped]]);
    assert.deepEqual(Object.fromEntries(told), {
      "exec-one": [100, undefined],
      "exec-two": [99, undefined],
      "exec-three": [40, 30],
      "exec-four": [40, 30],
      // What the calls it makes take is theirs.
      call_1: [102, 100],
      call_2: [10, 9],
      call_3: [90, 89],
      call_4: [52, 50],
      toolu_ask: [100, 50],
      toolu_sub: [50, undefined],
    });
    const [row, ...others] = asks("--ran", "--by", "tool").rows!;
    assert.deepEqual([row.tool, row.calls, row.ran, others], ["mcp__scales__weigh", 3, 249, []]);
  });

  test("is told so in its rows and either side of a time, which add up to the total", () => {
    const { total, rows } = answered<CallsAnswer>(home, ["calls", "--all", "--by", "tool"]);
    const { before, after } = answered<CallsAnswer>(home, ["calls", "--all", "--split", "2026-12-10T09:02"]);
    for (const parts of [rows!, [before!, after!]])
      for (const k of ["known", "unknown", "overlapped", "alone", "aloneSecs"] as const)
        assert.equal(
          parts.reduce((n, r) => n + (r.starts?.[k] ?? 0), 0),
          total!.starts![k],
          k,
        );
  });
});

describe("the calls that ran long", () => {
  const sid = sidOf(930);
  let home: string;
  before(() => {
    home = path.join(tmp, "ran");
    const at = (s: number) => new Date(Date.UTC(2026, 11, 11, 9) + s * 1000).toISOString();
    const s = session(sid, shop).prompt(at(-10), "Weigh the plums");
    const noted = (t: number, id: string, tool: string, waited: number, ran: number) =>
      s
        .call(at(t), id, tool, {})
        .started(at(t + waited), id, tool)
        .result(at(t + waited + ran), id, "7 kg");
    // export: often and long, but it waits; weigh: seldom, and it works.
    for (const n of [0, 1, 2]) noted(200 * n, `toolu_export${n}`, "mcp__scales__export", 100 + n, 0.5);
    noted(1000, "toolu_weigh", "mcp__scales__weigh", 1, 40);
    // check, with no start noted: one whose time others share, and one alone.
    noted(2000, "toolu_long", "mcp__scales__weigh", 0, 90);
    s.ran(at(2005), "toolu_shared", "mcp__scales__check", {}, "even", { secs: 80 });
    s.ran(at(3000), "toolu_alone", "mcp__scales__check", {}, "even", { secs: 35 });
    // Neither a wait for the person nor for a subagent is a tool's work.
    s.ran(at(4000), "toolu_ask", "AskUserQuestion", { questions: [] }, "yes", { secs: 300 });
    s.ran(at(5000), "toolu_agent", "Agent", { prompt: "Weigh one" }, "1 kg", { secs: 300 });
    put(fileIn(home, sid), s.lines);
  });
  const of = (...args: string[]) => answered<CallsAnswer>(home, ["calls", "--all", ...args]);
  const ids = (a: CallsAnswer) => a.calls!.map((c) => c.ref.split("/toolu_")[1]);
  const rows = (a: CallsAnswer) => a.rows!.map((r) => [r.tool!.split("__").at(-1), r.calls, r.secs, r.ran]);

  test("are kept apart from those that waited, by --ran", () => {
    assert.deepEqual(ids(of("--slow")), ["alone", "shared", "long", "weigh", "export2", "export1", "export0"]);
    assert.deepEqual(ids(of("--ran")), ["alone", "long", "weigh"]);
    const a = of("--ran", "--by", "tool");
    assert.deepEqual(rows(a), [
      ["weigh", 2, 131, 130],
      ["check", 1, 35, 35],
    ]);
    assert.equal(a.total!.ran, 165);
  });

  test("rank the rows of slow calls, each with the one that ran longest", () => {
    const a = of("--slow", "--by", "tool");
    assert.deepEqual(rows(a), [
      ["weigh", 2, 131, 130],
      ["check", 2, 115, 35],
      ["export", 3, 304.5, 1.5],
    ]);
    assert.deepEqual(
      a.rows!.map((r) => r.example!.split("/toolu_")[1]),
      ["long", "alone", "export2"],
    );
    assert.equal(a.total!.ran, 166.5);
  });

  test("rank any rows and calls, as --order asks", () => {
    const tools = (...args: string[]) => rows(of("--by", "tool", "--tool", "mcp__*", ...args)).map(([t]) => t);
    assert.deepEqual(tools(), ["export", "check", "weigh"]);
    assert.deepEqual(tools("--order", "calls"), tools());
    assert.deepEqual(tools("--order", "secs"), ["export", "weigh", "check"]);
    assert.deepEqual(tools("--order", "ran"), ["weigh", "check", "export"]);
    assert.deepEqual(tools("--slow", "--order", "calls"), ["export", "check", "weigh"]);
    const calls = (order: string) => ids(of("--slow", "--order", order, "--limit", "3"));
    assert.deepEqual(calls("time"), ["alone", "shared", "long"]);
    assert.deepEqual(calls("secs"), ["export2", "export1", "export0"]);
    assert.deepEqual(calls("ran"), ["long", "weigh", "alone"]);
    // Times stay in order.
    const hours = of("--by", "hour", "--order", "ran").rows!.map((r) => r.hour);
    assert.deepEqual(
      hours,
      hours.toSorted((a, b) => (a! < b! ? -1 : 1)),
    );
    for (const [args, takes] of [
      [["--by", "tool", "--order", "time"], "calls, secs, ran"],
      [["--order", "calls"], "time, secs, ran"],
    ] as const) {
      const r = spawnSync(process.execPath, [...NODE, BIN, "calls", "--all", ...args], {
        cwd: shop,
        encoding: "utf8",
        env: { ...env, CLAUDE_CONFIG_DIR: home },
      });
      assert.notEqual(r.status, 0);
      assert.match(r.stderr + r.stdout, new RegExp(`--order takes ${takes}`));
    }
  });
});

describe("a slow call's evidence", () => {
  const sid = sidOf(900);
  let home: string;
  before(() => {
    home = path.join(tmp, "evidence");
    put(
      fileIn(home, sid),
      session(sid, shop)
        .prompt("2026-12-02T09:00:00.000Z", "Weigh the plums")
        .started("2026-12-02T09:03:20.000Z", "toolu_1", "mcp__scales__reset")
        .call("2026-12-02T09:00:10.000Z", "toolu_1", "mcp__scales__reset", {})
        .result("2026-12-02T09:03:20.500Z", "toolu_1", "Error: no scale", true)
        .ran("2026-12-02T09:04:00.000Z", "toolu_2", "mcp__scales__weigh", {}, "7 kg", { secs: 40 })
        .started("2026-12-02T09:05:02.000Z", "toolu_3", "Bash")
        .call("2026-12-02T09:05:00.000Z", "toolu_3", "Bash", { command: "weigh" }).lines,
    );
  });

  test("show and resolve give its seconds in two, and only the whole where no start is noted", () => {
    const times = (a: object) => {
      const { secs, beforeStart, afterStart } = a as ResolveAnswer;
      return { secs, beforeStart, afterStart };
    };
    for (const [id, want] of [
      ["toolu_1", { secs: 190.5, beforeStart: 190, afterStart: 0.5 }],
      ["toolu_2", { secs: 40, beforeStart: undefined, afterStart: undefined }],
      ["toolu_3", { secs: undefined, beforeStart: 2, afterStart: undefined }],
    ] as const) {
      const ref = `claude:${sid}/${id}`;
      assert.deepEqual(times(answered(home, ["resolve", ref])), want);
      const { items } = answered<TurnAnswer>(home, ["show", ref]);
      assert.deepEqual(times(items.find((i) => i.at)!), want);
      // The others' are asked for by their own references.
      assert.ok(items.every((i) => i.at || !("secs" in i || "beforeStart" in i)));
    }
  });

  test("the retrospective's questions lead from the failure and from the long wait to it", () => {
    for (const step of STEPS.filter((s) => s.args.slow || String(s.args.by) === "pattern,tool")) {
      const flags = step.args.slow ? ["--slow"] : ["--failed"];
      const by = (step.args.by as string[]).flatMap((d) => ["--by", d]);
      const a = answered<CallsAnswer>(home, [step.tool, "--session", sid, ...flags, ...by]);
      const row = a.rows!.find((r) => r.tool === "mcp__scales__reset")!;
      assert.deepEqual(row.starts, { known: 1, unknown: 0, beforeStart: 190, afterStart: 0.5 });
      const { items } = answered<TurnAnswer>(home, ["show", row.example!]);
      const at = items.find((i) => i.at)!;
      assert.deepEqual([at.error, at.result, at.beforeStart, at.afterStart], [true, "Error: no scale", 190, 0.5]);
    }
  });

  test("copies in two homes tell a start together: one's where the other has none, none where they differ", () => {
    const sid = sidOf(903);
    const other = path.join(tmp, "evidence-other");
    const lines = (second: string | null) => {
      const s = session(sid, shop).prompt("2026-12-05T09:00:00.000Z", "Weigh the plums");
      s.started("2026-12-05T09:00:12.000Z", "toolu_1", "Bash");
      s.ran("2026-12-05T09:00:10.000Z", "toolu_1", "Bash", { command: "weigh" }, "7 kg", { secs: 5 });
      if (second) s.started(second, "toolu_2", "Bash");
      return s.ran("2026-12-05T09:00:20.000Z", "toolu_2", "Bash", { command: "weigh" }, "7 kg", { secs: 5 }).lines;
    };
    put(fileIn(home, sid), lines(null));
    const both = ["--claude-home", home, "--claude-home", other];
    for (const [second, want] of [
      ["2026-12-05T09:00:21.000Z", 1],
      [null, undefined],
    ] as const) {
      put(fileIn(other, sid), lines(second));
      if (second === null) {
        // Both note it now, each at a time of its own.
        put(fileIn(home, sid), lines("2026-12-05T09:00:22.000Z"));
        put(fileIn(other, sid), lines("2026-12-05T09:00:23.000Z"));
      }
      const a = answered<CallsAnswer>(home, ["calls", "--session", sid, ...both]);
      assert.deepEqual(
        a.calls!.map((c) => c.beforeStart),
        [want, 2],
      );
      const r = answered<ResolveAnswer>(home, ["resolve", `claude:${sid}/toolu_2`, ...both]);
      assert.deepEqual([r.secs, r.beforeStart], [5, want]);
    }
  });

  test("a start is its own agent's call's, where a subagent's has the same id", () => {
    const sid = sidOf(902);
    put(
      fileIn(home, sid),
      session(sid, shop)
        .prompt("2026-12-04T09:00:00.000Z", "Weigh the plums")
        .started("2026-12-04T09:00:12.000Z", "toolu_1", "Bash")
        .ran("2026-12-04T09:00:10.000Z", "toolu_1", "Bash", { command: "weigh" }, "7 kg", { secs: 5 }).lines,
    );
    put(
      path.join(home, "projects", folderOf(shop), sid, "subagents", "agent-a1.jsonl"),
      session(sid, shop, { tag: "s" })
        .prompt("2026-12-04T09:00:09.000Z", "Weigh one", { isSidechain: true, agentId: "a1" })
        .ran("2026-12-04T09:00:11.000Z", "toolu_1", "Bash", { command: "weigh one" }, "1 kg", {
          secs: 9,
          sidechain: true,
          extra: { agentId: "a1" },
        }).lines,
    );
    const a = answered<CallsAnswer>(home, ["calls", "--session", sid]);
    assert.deepEqual(
      a.calls!.map((c) => [c.ref.split("/").length - 1, c.secs, c.beforeStart, c.afterStart]),
      [
        [2, 9, undefined, undefined],
        [1, 5, 2, 3],
      ],
    );
    assert.deepEqual(a.total!.starts, {
      known: 1,
      unknown: 1,
      beforeStart: 2,
      afterStart: 3,
      overlapped: 4,
      alone: 0,
      aloneSecs: 0,
    });
  });

  test("a call written again at another time has no start of its own", () => {
    const file = fileIn(home, sidOf(901));
    put(
      file,
      session(sidOf(901), shop)
        .prompt("2026-12-03T09:00:00.000Z", "Weigh the plums")
        .started("2026-12-03T09:00:11.000Z", "toolu_1", "Bash")
        .ran("2026-12-03T09:00:10.000Z", "toolu_1", "Bash", { command: "weigh" }, "7 kg", { secs: 5 })
        .ran("2026-12-03T09:00:12.000Z", "toolu_1", "Bash", { command: "weigh" }, "7 kg", { secs: 5 }).lines,
    );
    const a = answered<CallsAnswer>(home, ["calls", "--session", sidOf(901)]);
    assert.deepEqual(a.total!.starts, { known: 0, unknown: 1, overlapped: 0, alone: 1, aloneSecs: 5 });
    assert.equal(a.calls![0].beforeStart, undefined);
  });

  test("what contradicts a start counts where a filter or a window leaves it out, and in records files", () => {
    const home = path.join(tmp, "contradicted");
    const [twice, moved] = [sidOf(904), sidOf(905)];
    // A call of one id made twice; and one whose start is noted twice.
    put(
      fileIn(home, twice),
      session(twice, shop)
        .prompt("2026-12-06T09:00:00.000Z", "Weigh the plums")
        .call("2026-12-06T09:00:10.000Z", "toolu_1", "Bash", { command: "weigh alpha" })
        .call("2026-12-06T09:00:40.000Z", "toolu_1", "Bash", { command: "weigh beta" })
        .started("2026-12-06T09:01:00.000Z", "toolu_1", "Bash")
        .result("2026-12-06T09:02:00.000Z", "toolu_1", "7 kg").lines,
    );
    put(
      fileIn(home, moved),
      session(moved, shop)
        .prompt("2026-12-06T10:00:00.000Z", "Weigh the pears")
        .call("2026-12-06T10:00:10.000Z", "toolu_1", "Bash", { command: "weigh gamma" })
        .started("2026-12-06T10:00:20.000Z", "toolu_1", "Bash")
        .result("2026-12-06T10:00:50.000Z", "toolu_1", "7 kg")
        .started("2026-12-06T10:00:30.000Z", "toolu_1", "Bash").lines,
    );
    const unproven = (args: string[], calls: number) => {
      const a = answered<CallsAnswer>(home, ["calls", ...args]);
      assert.equal(a.calls!.length, calls, args.join(" "));
      for (const c of a.calls!) assert.deepEqual([c.beforeStart, c.afterStart], [undefined, undefined], args.join(" "));
      assert.equal(a.total!.starts?.known ?? 0, 0, args.join(" "));
    };
    unproven(["--all"], 2);
    for (const [filter, calls] of [
      [["--until", "2026-12-06T09:00:30"], 1],
      [["--since", "2026-12-06T09:00:30", "--until", "2026-12-06T09:30"], 1],
      [["--args", "alpha"], 1],
      [["--args", "beta"], 1],
      [["--args", "gamma"], 1],
    ] as const)
      unproven(["--all", ...filter], calls);
    for (const [name, window, calls] of [
      ["whole", [], 2],
      ["first call", ["--until", "2026-12-06T09:01:30"], 1],
      ["second call", ["--since", "2026-12-06T09:00:30", "--until", "2026-12-06T09:30"], 1],
      ["first start", ["--since", "2026-12-06T10:00:00", "--until", "2026-12-06T10:00:25"], 1],
    ] as const) {
      const out = path.join(tmp, `contradicted ${name}`);
      answered(home, ["records", "--all", "--out", out, ...window]);
      unproven(["--records", out], calls);
    }
  });

  test("copies in two homes that make a call at two times prove no start in a records file", () => {
    // The second home's copy is read after another session's records.
    const [one, two] = ["wrote-first", "wrote-second"].map((d) => path.join(tmp, d));
    const [sid, between] = [sidOf(906), sidOf(907)];
    const lines = (at: string, command: string, tag: string) =>
      session(sid, shop, { tag })
        .prompt("2026-12-07T09:00:00.000Z", "Weigh the plums")
        .call(at, "toolu_1", "Bash", { command })
        .started("2026-12-07T09:01:00.000Z", "toolu_1", "Bash")
        .result("2026-12-07T09:02:00.000Z", "toolu_1", "7 kg").lines;
    put(fileIn(one, sid), lines("2026-12-07T09:00:10.000Z", "weigh", "a"));
    put(
      fileIn(one, between),
      session(between, shop)
        .prompt("2026-12-07T09:30:00.000Z", "Weigh one")
        .ran("2026-12-07T09:30:10.000Z", "toolu_1", "Bash", { command: "weigh" }, "1 kg").lines,
    );
    put(fileIn(two, sid), lines("2026-12-07T09:00:40.000Z", "weigh", "b"));
    const both = ["--claude-home", one, "--claude-home", two];
    const a = answered<CallsAnswer>(one, ["calls", "--all", ...both]);
    assert.equal(a.total!.starts!.known, 0);
    const out = path.join(tmp, "wrote");
    const wrote = answered<{ records: number }>(one, ["records", "--all", "--out", out, ...both]);
    const b = answered<CallsAnswer>(one, ["calls", "--records", out]);
    assert.deepEqual([b.total!.calls, b.total!.starts!.known], [a.total!.calls, 0]);
    const files = fs.readdirSync(path.join(out, "claude")).map((f) => path.join(out, "claude", f));
    const held = files.flatMap((f) => fs.readFileSync(f, "utf8").trim().split("\n").slice(1));
    assert.ok(held.every((l) => !l.startsWith('{"type":"start"')));
    assert.equal(wrote.records, held.length);
  });

  test("the longest call may have waited while another worked: the row names the one that worked", () => {
    const home = path.join(tmp, "which"),
      sid = sidOf(909),
      tool = "mcp__scales__weigh";
    // Made at once or close to it: their seconds overlap.
    put(
      fileIn(home, sid),
      session(sid, shop)
        .prompt("2026-12-09T09:59:00.000Z", "Weigh the plums")
        .call("2026-12-09T10:00:00.000Z", "toolu_waited", tool, {})
        .call("2026-12-09T10:00:30.000Z", "toolu_worked", tool, {})
        .started("2026-12-09T10:00:30.200Z", "toolu_worked", tool)
        .started("2026-12-09T10:01:01.500Z", "toolu_waited", tool)
        .result("2026-12-09T10:01:02.000Z", "toolu_waited", "7 kg")
        .result("2026-12-09T10:01:10.200Z", "toolu_worked", "8 kg")
        // No start noted, two that differ, and one after the result.
        .ran("2026-12-09T10:02:00.000Z", "toolu_silent", tool, {}, "9 kg", { secs: 33 })
        .ran("2026-12-09T10:03:00.000Z", "toolu_twice", tool, {}, "9 kg", { secs: 35 })
        .started("2026-12-09T10:03:01.000Z", "toolu_twice", tool)
        .started("2026-12-09T10:03:09.000Z", "toolu_twice", tool)
        .ran("2026-12-09T10:04:00.000Z", "toolu_late", tool, {}, "9 kg", { secs: 31 })
        .started("2026-12-09T10:04:32.000Z", "toolu_late", tool).lines,
    );
    // The seconds between the lines of the transcript, read here as text.
    const at: Record<string, { call?: number; result?: number; starts: number[] }> = {};
    for (const line of fs.readFileSync(fileIn(home, sid), "utf8").trim().split("\n")) {
      const id = /"(?:toolUseId|tool_use_id|id)":"(toolu_\w+)"/.exec(line)?.[1];
      if (!id) continue;
      const t = Date.parse(/"timestamp":"([^"]+)"/.exec(line)![1]) / 1000,
        c = (at[id] ??= { starts: [] });
      if (line.includes('"call-started"')) c.starts.push(t);
      else c[line.includes('"tool_result"') ? "result" : "call"] = t;
    }
    const tenths = (n: number) => Math.round(n * 10) / 10;
    const want = Object.fromEntries(
      Object.entries(at).map(([id, { call, result, starts }]) => {
        const proven = starts.length === 1 && starts[0] >= call! && starts[0] <= result!;
        return [
          id,
          {
            secs: tenths(result! - call!),
            ...(proven && { beforeStart: tenths(starts[0] - call!), afterStart: tenths(result! - starts[0]) }),
          },
        ];
      }),
    );
    assert.deepEqual(want.toolu_waited, { secs: 62, beforeStart: 61.5, afterStart: 0.5 });
    assert.deepEqual(want.toolu_worked, { secs: 40.2, beforeStart: 0.2, afterStart: 40 });

    const { rows } = answered<CallsAnswer>(home, ["calls", "--all", "--slow", "--by", "tool"]);
    assert.deepEqual(rows, [
      {
        calls: 5,
        failed: 0,
        secs: 201.2,
        ran: 139.5,
        starts: { known: 2, unknown: 3, beforeStart: 61.7, afterStart: 40.5, overlapped: 0, alone: 3, aloneSecs: 99 },
        tool,
        example: `claude:${sid}/toolu_worked`,
      },
    ]);
    // Ranked by their whole time, the example is a wait.
    const whole = answered<CallsAnswer>(home, ["calls", "--all", "--slow", "--by", "tool", "--order", "secs"]);
    assert.equal(whole.rows![0].example, `claude:${sid}/toolu_waited`);
    const { calls } = answered<CallsAnswer>(home, ["calls", "--all", "--slow", "--tool", tool]);
    assert.deepEqual(
      Object.fromEntries(
        calls!.map(({ ref, secs, beforeStart, afterStart }) => [
          ref.split("/")[1],
          { secs, ...(beforeStart !== undefined && { beforeStart, afterStart }) },
        ]),
      ),
      want,
    );
    const longest = calls!.toSorted((a, b) => (b.afterStart ?? 0) - (a.afterStart ?? 0))[0];
    assert.equal(longest.ref, `claude:${sid}/toolu_worked`);
    for (const id of ["toolu_waited", "toolu_worked", "toolu_late"]) {
      const { items } = answered<TurnAnswer>(home, ["show", `claude:${sid}/${id}`]);
      const { secs, beforeStart, afterStart } = items.find((i) => i.at)!;
      assert.deepEqual({ secs, ...(beforeStart !== undefined && { beforeStart, afterStart }) }, want[id]);
    }

    // A page holds no starts: it tells none, and no wait of 0.
    const file = path.join(tmp, "which.html");
    const made = spawnSync(process.execPath, [...NODE, BIN, "page", "--all", "--out", file], {
      cwd: shop,
      encoding: "utf8",
      env: { ...env, CLAUDE_CONFIG_DIR: home, PATH: fixturePath() },
    });
    assert.equal(made.status, 0, made.stderr);
    // Its calls overlap as they do in the transcripts, to the second.
    const [paged] = answered<CallsAnswer>(home, ["calls", "--page", file, "--slow", "--by", "tool"]).rows!;
    assert.deepEqual(paged.starts, { known: 0, unknown: 5, overlapped: 64, alone: 3, aloneSecs: 99 });
    assert.equal(paged.example, `claude:${sid}/toolu_twice`);
  });

  test("slow calls counted by pattern name their longest call, failed or not", () => {
    const home = path.join(tmp, "patterns"),
      sid = sidOf(908);
    const s = session(sid, shop).prompt("2026-12-08T09:00:00.000Z", "Weigh the plums");
    for (const [n, secs, failed] of [
      [1, 40, false],
      [2, 50, false],
      [3, 35, false],
      [4, 60, true],
      [5, 45, true],
    ] as const)
      s.ran(
        `2026-12-08T09:0${n}:00.000Z`,
        `toolu_${n}`,
        "Bash",
        { command: `weigh ${n}` },
        failed ? "no scale" : "7 kg",
        {
          secs,
          failed,
        },
      );
    put(fileIn(home, sid), s.lines);
    const examples = (...args: string[]) =>
      Object.fromEntries(
        answered<CallsAnswer>(home, ["calls", "--all", "--by", "pattern", ...args]).rows!.map((r) => [
          r.pattern === "ok" ? "ok" : "failed",
          r.example?.split("/")[1],
        ]),
      );
    for (const by of [[], ["--by", "tool"]])
      assert.deepEqual(examples("--slow", ...by), { ok: "toolu_2", failed: "toolu_4" });
    // Else a form of failure has its newest, and what did not fail none.
    assert.deepEqual(examples(), { ok: undefined, failed: "toolu_5" });
  });
});
