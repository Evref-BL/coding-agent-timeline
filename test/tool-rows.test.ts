// What `calls` counts as one tool, where its hosts name it in several ways
// or another tool passes its calls on; and what stays apart. Asked of the
// command line, over a session of Claude Code and a thread of Codex.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, describe, test } from "node:test";
import { callReader } from "../lib/calls.ts";
import { readPage } from "../lib/page-source.ts";
import { Recorder, Transcripts } from "../lib/present.ts";
import type { Plugin } from "../lib/types.ts";
import type { CallsAnswer } from "../lib/work.ts";
import * as pharo from "../plugins/pharo.ts";
import { Rollout, meta, write } from "./fixture/codex.ts";
import { fixturePath, homeIn, withEnv } from "./fixture/env.ts";
import { folderOf, put, session } from "./fixture/make.ts";

const BIN = path.join(import.meta.dirname, "..", "bin", "coding-agent-timeline.ts");
const NODE = ["--experimental-strip-types", "--disable-warning=ExperimentalWarning", "--conditions=timeline-source"];
const SID = "cf000001-0000-4000-8000-000000000001",
  THREAD = "019b0000-0000-7000-8000-00000000caf1";
const AGENT = "mcp__plugin_pharo-agent_pharo__";

const missing =
  "Evaluation failed during execution (MessageNotUnderstood): Message not understood: BlockClosure >> #valueWithin:on:do: Did you mean: valueWithin:onTimeout:";
const key =
  "Evaluation failed during execution (KeyNotFound): key #valueWithin:onTimeout: not found in MethodDictionary";
const timeout = "Evaluation failed during execution (Timeout): exceeded its time limit.";

let tmp: string, shop: string, env: Record<string, string>;
// The live reader skips records older than the file's creation time.
const start = Math.ceil(Date.now() / 3600_000) * 3600;
const at = (s: number) => new Date((start + s) * 1000).toISOString();

before(() => {
  tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "coding-agent-timeline-rows-")));
  shop = path.join(tmp, "shop");
  fs.mkdirSync(shop);
  const claude = path.join(tmp, "claude"),
    codex = path.join(tmp, "codex");
  const s = session(SID, shop).prompt(at(0), "Weigh the plums");
  const asked: [string, object, string?][] = [
    // One tool, by the two names Claude Code gives its server.
    [`${AGENT}evaluate`, { image: "plums", code: "Plum new" }],
    [`${AGENT}evaluate`, { image: "plums", code: "Plum methodDict at: #valueWithin:onTimeout:" }, key],
    ["mcp__pharo__evaluate", { image: "plums", code: "Plum wait" }, timeout],
    [`${AGENT}critique_run`, { image: "plums", classes: ["Plum"] }],
    // Others, of other servers, that only have its name.
    ["mcp__pharo14__evaluate", { code: "3 + 4" }],
    ["mcp__scales__evaluate", { tray: 1 }],
    ["mcp__plugin_kitchen_scales__evaluate", { tray: 1 }],
    ["evaluate", { tray: 1 }],
  ];
  for (const [i, [tool, input, error]] of asked.entries())
    s.ran(at(10 + 10 * i), `toolu_${i}`, tool, input, error ?? "done", { failed: !!error });
  put(path.join(claude, "projects", folderOf(shop), `${SID}.jsonl`), s.lines);

  const r = new Rollout(THREAD)
    .add(at(0), "session_meta", meta(THREAD, at(0), shop))
    .add(at(1), "turn_context", { turn_id: "turn-1", cwd: shop, model: "gpt-5.5", effort: "high" })
    .event(at(1), { type: "task_started", turn_id: "turn-1" })
    .user(at(2), "Weigh the pears", "msg_1");
  const image = (image: string, more: object = {}) => ({ project: shop, image, ...more });
  const passed: [server: string, input: object, failed?: string][] = [
    ["pharo", image("basket", { tool: "evaluate", arguments: '{"code":"Pear new"}' })],
    ["pharo", image("pears", { tool: "test_run", arguments: { classes: ["PearTest"] } })],
    ["pharo", image("pears", { tool: "test_run", arguments: {} }), "No image pears"],
    // It tells of the image's tools, and of one: no call of either.
    ["pharo", image("menu")],
    ["pharo", image("menu", { tool: "evaluate" })],
    // Another server's tool of the same name passes on nothing known here.
    ["scales", image("pears", { tool: "evaluate", arguments: {} })],
    [
      "pharo",
      image("pears", { tool: "evaluate", arguments: { code: "[ Pear new ] valueWithin: 1 on: Error do: []" } }),
      missing,
    ],
  ];
  for (const [i, [server, args, failed]] of passed.entries())
    r.done(
      at(20 + 10 * i),
      "turn-1",
      {
        type: "McpToolCall",
        id: `exec-${i}`,
        server,
        tool: "image_call",
        arguments: args,
        status: failed ? "failed" : "completed",
        result: { content: [{ type: "text", text: failed ?? "done" }] },
      },
      at(15 + 10 * i),
    );
  write(codex, THREAD, at(0), r.lines, false);
  env = {
    ...(homeIn(path.join(tmp, "home")) as Record<string, string>),
    CLAUDE_CONFIG_DIR: claude,
    CODEX_HOME: codex,
    XDG_CACHE_HOME: path.join(tmp, "cache"),
    PATH: fixturePath(),
    TZ: "UTC",
    CLAUDE_CODE_SESSION_ID: "",
  };
});
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

function run(...args: string[]): string {
  const r = spawnSync(process.execPath, [...NODE, BIN, ...args], { cwd: shop, encoding: "utf8", env });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout;
}
const asks = (...args: string[]) => JSON.parse(run("calls", "--all", ...args)) as CallsAnswer;
const rows = (a: CallsAnswer) => Object.fromEntries(a.rows!.map((r) => [r.tool, r.calls]));
const ids = (a: CallsAnswer) => a.calls!.map((c) => c.ref.split("/").at(-1)).sort((a, b) => (a! < b! ? -1 : 1));

describe("the rows by tool", () => {
  test("count a tool once, whatever name its host gives its server and whichever tool passes its calls on", () => {
    const a = asks("--by", "tool");
    assert.deepEqual(rows(a), {
      mcp__pharo__evaluate: 5,
      mcp__pharo__image_call: 2,
      mcp__pharo__test_run: 2,
      mcp__pharo__critique_run: 1,
      // A server that shares a tool's name is another tool.
      mcp__pharo14__evaluate: 1,
      mcp__scales__evaluate: 1,
      mcp__plugin_kitchen_scales__evaluate: 1,
      mcp__scales__image_call: 1,
      evaluate: 1,
    });
    const names = Object.fromEntries(a.rows!.flatMap((r) => (r.names ? [[r.tool, r.names]] : [])));
    assert.deepEqual(names, {
      mcp__pharo__evaluate: ["mcp__pharo__evaluate", "mcp__pharo__image_call", `${AGENT}evaluate`],
      mcp__pharo__test_run: ["mcp__pharo__image_call"],
      mcp__pharo__critique_run: [`${AGENT}critique_run`],
    });
    for (const k of ["calls", "failed", "secs"] as const)
      assert.equal(
        a.rows!.reduce((n, r) => n + r[k], 0),
        a.total![k],
        k,
      );
  });

  test("are asked for by that name, or by a name a host gives", () => {
    assert.deepEqual(ids(asks("--tool", "mcp__pharo__evaluate")), [
      "exec-0",
      "exec-6",
      "toolu_0",
      "toolu_1",
      "toolu_2",
    ]);
    assert.deepEqual(ids(asks("--tool", `${AGENT}evaluate`)), ["toolu_0", "toolu_1"]);
    assert.deepEqual(ids(asks("--tool", "mcp__pharo__image_call")), [
      "exec-0",
      "exec-1",
      "exec-2",
      "exec-3",
      "exec-4",
      "exec-6",
    ]);
    assert.equal(asks("--tool", "mcp__pharo__test_run").note, undefined);
  });

  test("a name that no call has is said to be none, with the names like it", () => {
    const a = asks("--tool", "critique_run");
    assert.equal(a.total!.calls, 0);
    assert.equal(
      a.note,
      `no call read here is of a tool named critique_run; like it: mcp__pharo__critique_run, ${AGENT}critique_run`,
    );
  });

  test("a call listed keeps the name its host gives, with the tool it was passed on to, whose check it is", () => {
    const list = asks("--tool", "mcp__pharo__test_run", "--tool", `${AGENT}evaluate`).calls!;
    assert.deepEqual(
      list.map((c) => [c.ref.split("/").at(-1), c.tool, c.runs, c.check]),
      [
        ["exec-2", "mcp__pharo__image_call", "mcp__pharo__test_run", "test"],
        ["exec-1", "mcp__pharo__image_call", "mcp__pharo__test_run", "test"],
        ["toolu_1", `${AGENT}evaluate`, undefined, undefined],
        ["toolu_0", `${AGENT}evaluate`, undefined, undefined],
      ],
    );
  });

  test("a page counts its tools so too", () => {
    const file = path.join(tmp, "page.html");
    run("page", "--all", "--plugin", "pharo", "--out", file);
    const a = JSON.parse(run("calls", "--page", file, "--by", "tool")) as CallsAnswer;
    const [evaluate, tests, passing] = ["evaluate", "test_run", "image_call"].map((t) => rows(a)[`pharo · ${t}`]);
    // It names every Pharo server so, pharo14 among them.
    assert.deepEqual([evaluate, tests, passing], [6, 2, 2]);

    const causes = (a: CallsAnswer) => a.calls!.map((c) => [c.ref.split("/").at(-1), c.failure]);
    const expected = [
      ["exec-6", "exception"],
      ["exec-2", "domain"],
      ["toolu_2", "timeout"],
      ["toolu_1", "exception"],
    ];
    assert.deepEqual(causes(asks("--failed")), expected);
    assert.deepEqual(causes(JSON.parse(run("calls", "--page", file, "--failed")) as CallsAnswer), expected);

    const { data } = readPage(file);
    const [images] = data.plugins.pharo.resources;
    const ties: [string, string][] = [];
    for (let i = 0; i < images.calls.length; i += 3)
      ties.push([data.callIds![images.calls[i]], images.items[images.calls[i + 1]].n]);
    assert.deepEqual(ties, [
      ["toolu_0", "plums"],
      ["exec-0", "basket"],
      ["toolu_1", "plums"],
      ["exec-1", "pears"],
      ["toolu_2", "plums"],
      ["exec-2", "pears"],
      ["toolu_3", "plums"],
      ["exec-3", "menu"],
      ["exec-4", "menu"],
      ["exec-6", "pears"],
    ]);
    assert.deepEqual(
      images.items.map((image) => [image.n, image.r]),
      [
        ["plums", [[10, 41, 1]]],
        ["basket", [[15, 20, 1]]],
        ["pears", [[25, 80, 1]]],
        ["menu", []],
      ],
    );
  });

  test("the live page shows each call once when the image also reports it", () => {
    const now = start + 85;
    const recorder = new Recorder([pharo]);
    withEnv(env, () => new Transcripts(recorder).look(now));
    const calls = recorder.now.calls;
    const evaluation = calls[`codex:${THREAD}/exec-0`];
    assert.deepEqual([evaluation.tool, evaluation.detail], ["pharo · evaluate", "Pear new"]);
    assert.equal(evaluation.name, "mcp__pharo__image_call");
    assert.equal(evaluation.target, "basket");
    assert.equal(evaluation.uses, null);
    assert.equal(calls[`codex:${THREAD}/exec-6`].why, missing);
    assert.equal(calls[`claude:${SID}/toolu_1`].why, key);
    assert.equal(calls[`claude:${SID}/toolu_2`].why, timeout);
    const images = pharo.imagesNow([
      {
        name: "shop-basket",
        running: true,
        sessions: [{ id: THREAD, calls: [{ tool: "evaluate", started: at(16), ended: at(19) }] }],
      },
      {
        name: "shop-plums",
        running: true,
        sessions: [{ id: SID, calls: [{ tool: "evaluate", started: at(10), ended: at(11) }] }],
      },
    ]);
    recorder.resources(pharo, images, now);
    assert.equal(Object.keys(calls).length, 15);
    assert.equal(evaluation.uses, "pharo/images/shop-basket");
    assert.equal(calls[`claude:${SID}/toolu_0`].uses, "pharo/images/shop-plums");
    assert.deepEqual(
      Array.from({ length: 7 }, (_, i) => calls[`codex:${THREAD}/exec-${i}`].tool),
      [
        "pharo · evaluate",
        "pharo · test_run",
        "pharo · test_run",
        "pharo · image_call",
        "pharo · image_call",
        "scales · image_call",
        "pharo · evaluate",
      ],
    );
  });
});

test("a plugin says which tool a call is of; without one, it is of the tool its host names", () => {
  const tray: Plugin = {
    NAME: "tray",
    LABEL: "Tray",
    toolOf: (name) => (name === "mcp__scales__weigh" ? "mcp__tray__weigh" : null),
  };
  const plugins = [tray, pharo as unknown as Plugin];
  const { toolOf } = callReader(plugins);
  assert.equal(toolOf("mcp__scales__weigh", {}), "mcp__tray__weigh");
  assert.equal(toolOf(`${AGENT}evaluate`, {}), "mcp__pharo__evaluate");
  assert.equal(toolOf("mcp__pharo__tool_call", { name: "class_slot_add" }), "mcp__pharo__class_slot_add");
  assert.equal(toolOf("mcp__pharo14__evaluate", {}), "mcp__pharo14__evaluate");
  assert.equal(toolOf("pharo · evaluate", "3 + 4"), "pharo · evaluate");
  assert.equal(toolOf("Bash", { command: "ls" }), "Bash");
  assert.equal(callReader([]).toolOf(`${AGENT}evaluate`, {}), `${AGENT}evaluate`);
});
