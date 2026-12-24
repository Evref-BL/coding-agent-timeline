// The tools a host told an agent of, took away and gave back: what `events`,
// `show` and `resolve` answer of made-up transcripts.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, describe, test } from "node:test";
import type { ResolveAnswer, TurnAnswer } from "../lib/access.ts";
import { resolve, show } from "../lib/access.ts";
import { answer } from "../lib/ask.ts";
import type { Given } from "../lib/ask.ts";
import { exportRecords } from "../lib/export-records.ts";
import type { EventsAnswer } from "../lib/work.ts";
import { homeIn, useEnv } from "./fixture/env.ts";
import { Rollout, write as writeCodex } from "./fixture/codex.ts";
import { folderOf, put, session } from "./fixture/make.ts";
import type { Line } from "./fixture/make.ts";

const A = "aaaa0001-0000-4000-8000-000000000001",
  FORK = "aaaa0002-0000-4000-8000-000000000002",
  SUB = "a1b2c3d4e5f60718";
const T = (min: number, sec = 0) => new Date(Date.UTC(2026, 11, 14, 9, min, sec)).toISOString();
const scales = ["reset", "save", "weigh"].map((n) => `mcp__scales__${n}`);
const KEY = "ghp_" + "aZ3kQ9xP2mW7vB5nR8tL4yD6".repeat(2).slice(0, 36);

let tmp: string, shop: string, projects: string;
before(() => {
  tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "coding-agent-timeline-tools-")));
  shop = path.join(tmp, "shop");
  fs.mkdirSync(shop);
  projects = path.join(tmp, "home", ".claude", "projects", folderOf(shop));
});
after(() => fs.rmSync(tmp, { recursive: true, force: true }));
useEnv(() => ({ ...homeIn(path.join(tmp, "home")), XDG_CACHE_HOME: path.join(tmp, "cache") }));

const told = (addedNames: string[], removedNames: string[] = [], more = {}) => ({
  type: "deferred_tools_delta",
  addedNames,
  removedNames,
  ...more,
});
const instructed = (addedNames: string[], removedNames: string[] = []) => ({
  type: "mcp_instructions_delta",
  addedNames,
  addedBlocks: addedNames.map((n) => `Weigh with ${n}, gently.`),
  removedNames,
});
const refused = (name: string, error: string) => ({ failedMcpServers: [{ name, error }] });

const ask = (name: "events" | "calls", given: Given) =>
  answer(name, given, { cwd: shop }) as Promise<EventsAnswer & { error?: string }>;
/** Each change: its kind, its words, how many, and its record's id. */
const changes = async (given: Given) =>
  (await ask("events", given)).events!.map((e) => [e.kind, e.what, e.n ?? 1, e.ref!.split("/").slice(1).join("/")]);

before(() => {
  const a = session(A, shop)
    .attached(T(0), told(["WebFetch", ...scales]))
    .attached(T(0), instructed(["scales"]))
    .prompt(T(1), "Weigh the pears")
    .ran(T(2), "toolu_1", "mcp__scales__weigh", { kind: "pears" }, "1240 g")
    // The server left, with a tool of the host's own.
    .attached(T(3), told([], [...scales, "WebFetch"], refused("scales", `Connection refused with ${KEY}`)))
    .attached(T(3), instructed([], ["scales"]))
    .say(T(4), [{ type: "text", text: "The scales are gone, so I weigh by hand." }])
    .ran(T(5), "toolu_2", "Bash", { command: "./by-hand.sh" }, "1200 g")
    // It fails again the same way: no news.
    .attached(T(6), told([], [], refused("scales", `Connection refused with ${KEY}`)))
    .prompt(T(7), "Is it back?")
    // Two came back, with one never told of before.
    .attached(T(8), told([scales[0], scales[2], "mcp__till__open"], [], { readdedNames: [scales[0], scales[2]] }))
    .attached(T(8), instructed(["scales", "till"]))
    // A compaction: the host tells again of the tools there are.
    .attached(T(9), told([scales[0], scales[2], "mcp__till__open"]))
    .say(T(10), [{ type: "text", text: "Yes." }]);
  put(path.join(projects, `${A}.jsonl`), a.lines);
  // A subagent is told of its own tools.
  const sub = session(A, shop, { tag: "s" })
    .attached(T(5, 1), told(["mcp__till__open"]))
    .prompt(T(5, 2), "Count the till")
    .attached(T(5, 3), told([], ["mcp__till__open"]));
  put(
    path.join(projects, A, "subagents", `agent-${SUB}.jsonl`),
    sub.lines.map((l) => ({ ...(l as object), isSidechain: true, agentId: SUB }) as Line),
  );
  // A fork copies what it was told, then loses a tool it was told of there.
  const own = session(FORK, shop, { tag: "f" })
    .prompt(T(20), "And the plums?")
    .attached(T(21), told([scales[1]], [scales[2]]));
  put(path.join(projects, `${FORK}.jsonl`), [
    ...a.lines.map((l) => ({ ...(l as object), sessionId: FORK }) as Line),
    ...own.lines,
  ]);
});

describe("events of the tools", () => {
  const LOST = "aaaa0001-u007",
    BACK = "aaaa0001-u016";

  test("tell what was lost, came back and is new, not the first list nor one told again", async () => {
    const got = await changes({ session: `claude:${A}` });
    const main = got.filter(([, , , id]) => !(id as string).includes("/"));
    const at = (kind: string) => main.filter(([k]) => k === kind).map(([, what, n]) => [what, n]);
    assert.deepEqual(at("tools-lost"), [["mcp__scales__* (3), WebFetch", 4]]);
    assert.deepEqual(at("tools-back"), [["mcp__scales__* (2)", 2]]);
    assert.deepEqual(at("tools-new"), [["mcp__till__open", 1]]);
    assert.deepEqual(at("instructions"), [
      ["scales given, till given", 2],
      ["scales taken away", 1],
    ]);
    // Once, whatever the times it failed so, and its secret blanked.
    const [failed, ...others] = at("server-failed");
    assert.equal(others.length, 0);
    assert.match(failed[0] as string, /^scales: Connection refused with /);
    assert.ok(!(failed[0] as string).includes(KEY));
    // The subagent's own, by its reference.
    const subs = got.filter(([, , , id]) => (id as string).includes("/"));
    assert.deepEqual(subs, [["tools-lost", "mcp__till__open", 1, `agent-${SUB}/aaaa0001-s003`]]);
  });

  test("tell a fork's by what it was told before it was forked", async () => {
    assert.deepEqual(await changes({ session: `claude:${FORK}` }), [
      ["tools-back", "mcp__scales__save", 1, "aaaa0002-f002"],
      ["tools-lost", "mcp__scales__weigh", 1, "aaaa0002-f002"],
    ]);
  });

  test("are told only where asked for, by a kind, by a tool or by a session", async () => {
    const kinds = async (given: Given) => new Set((await ask("events", given)).events!.map((e) => e.kind));
    assert.deepEqual(await kinds({}), new Set(["host"]));
    assert.deepEqual(await kinds({ kind: ["tools-back"] }), new Set(["tools-back"]));
    assert.deepEqual(await kinds({ kind: ["tools-back", "host"] }), new Set(["host", "tools-back"]));
    assert.equal((await kinds({ kind: ["tools"] })).size, 5);
    assert.deepEqual(await changes({ project: "shop", tool: ["*weigh"], kind: ["tools-lost"] }), [
      ["tools-lost", "mcp__scales__weigh", 1, "aaaa0002-f002"],
      ["tools-lost", "mcp__scales__weigh", 1, LOST],
    ]);
    // A server that failed has the tools that start with its name.
    assert.deepEqual(
      (await changes({ tool: ["mcp__scales__*"], until: T(4) })).map(([k, , n]) => [k, n]),
      [
        ["tools-lost", 3],
        ["instructions", 1],
        ["server-failed", 1],
      ],
    );
    // The time cuts what is told, not what the state is made from.
    assert.deepEqual(
      (await changes({ session: `claude:${A}`, since: T(7) })).map(([k]) => k),
      ["tools-back", "tools-new", "instructions"],
    );
    await assert.rejects(
      async () => ask("events", { kind: ["config"], session: `claude:${A}` }),
      /goes with the kinds/,
    );
    assert.equal((await ask("events", { session: "claude:beef" })).error, "absent");
  });

  test("say which tool asked for none was told of, and which host does not record them", async () => {
    const none = await ask("events", { tool: ["weigh"] });
    assert.deepEqual(none.events, []);
    assert.equal(none.note, "no session read here was told of a tool named weigh; like it: mcp__scales__weigh");
    assert.equal(none.untold, undefined);
    const codex = path.join(tmp, "home", ".codex"),
      id = "019a0000-0000-7000-8000-000000000001";
    writeCodex(codex, id, T(30), new Rollout(id).user(T(30), "Weigh the plums").lines, false);
    try {
      assert.deepEqual((await ask("events", { kind: ["tools"] })).untold, ["Codex"]);
    } finally {
      fs.rmSync(codex, { recursive: true });
    }
  });

  test("are counted by session and kind, each with its newest", async () => {
    const got = await ask("events", { kind: ["tools-lost", "tools-back"], by: ["session", "kind"] });
    assert.equal(got.events, undefined);
    assert.equal(got.total, 5);
    assert.deepEqual(got.rows, [
      { events: 2, session: `claude:${A}`, kind: "tools-lost", example: `claude:${A}/agent-${SUB}/aaaa0001-s003` },
      { events: 1, session: `claude:${A}`, kind: "tools-back", example: `claude:${A}/${BACK}` },
      { events: 1, session: `claude:${FORK}`, kind: "tools-lost", example: `claude:${FORK}/aaaa0002-f002` },
      { events: 1, session: `claude:${FORK}`, kind: "tools-back", example: `claude:${FORK}/aaaa0002-f002` },
    ]);
    const days = await ask("events", { kind: ["tools"], by: ["day"], limit: 1 });
    assert.deepEqual([days.rows!.length, days.rows![0].events], [1, days.total]);
  });

  test("open in show, with what the agent did next, and resolve", () => {
    const ref = `claude:${A}/${LOST}`;
    const turn = show(ref) as TurnAnswer;
    const i = turn.items.findIndex((x) => x.at);
    assert.deepEqual([turn.items[i].who, turn.items[i].kind], ["host", "tools"]);
    assert.match(
      turn.items[i].text!,
      /^Took away 4 tools: mcp__scales__\{reset, save, weigh\}, WebFetch\. Did not reach scales \(Connection refused with .*\)\.$/,
    );
    assert.ok(!turn.items[i].text!.includes(KEY));
    assert.deepEqual(
      turn.items.slice(i + 1).map((x) => x.text ?? x.args),
      ["The scales are gone, so I weigh by hand.", "./by-hand.sh"],
    );
    // What else the host told is not in the turn.
    assert.equal(turn.items.filter((x) => x.kind === "tools").length, 1);
    const at = resolve(ref) as ResolveAnswer;
    assert.deepEqual([at.type, at.who, at.ref, at.line], ["tools", "host", ref, 6]);
  });

  test("are the same read from records files, which hold no copy of what a fork was told before", async () => {
    const given = { kind: ["tools"], limit: 100 };
    const here = await ask("events", given);
    const out = path.join(tmp, "records");
    exportRecords({ all: true, out });
    const there = (await answer("events", given, { cwd: shop, records: out })) as EventsAnswer;
    assert.ok(here.events!.length > 8);
    const forked = (e: { ref?: string; kind: string }) => e.ref!.includes(FORK) && e.kind === "tools-back";
    assert.deepEqual(
      there.events,
      here.events!.filter((e) => !forked(e)),
    );
    assert.deepEqual([there.untold, here.untold], [undefined, undefined]);
  });
});
