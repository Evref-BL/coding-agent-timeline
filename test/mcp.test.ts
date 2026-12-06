// The MCP server, as a host runs it: started over stdio on the fixture's
// sessions, asked for its tools and called, each answer the command line's.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, describe, test } from "node:test";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { COMMANDS } from "../lib/ask.ts";
import { makeFixture } from "./fixture/make.ts";

const BIN = path.join(import.meta.dirname, "..", "bin", "coding-agent-timeline.ts");
const NODE = [process.execPath, "--conditions=timeline-source", "--disable-warning=ExperimentalWarning"];
const A = "aaaa1111-0000-4000-8000-000000000001";

let tmp: string, env: Record<string, string>, shop: string;

/** A client of a server started in `cwd`, with `args` after mcp. */
async function connect(cwd: string, args: string[] = [], more: Record<string, string> = {}): Promise<Client> {
  const client = new Client({ name: "test", version: "0" });
  await client.connect(
    new StdioClientTransport({
      command: NODE[0],
      args: [...NODE.slice(1), BIN, "mcp", ...args],
      cwd,
      env: { ...env, PATH: process.env.PATH ?? "", CLAUDE_CODE_SESSION_ID: "", ...more },
      stderr: "pipe",
    }),
  );
  return client;
}

/** A tool's answer: its text, and whether it is an error. */
async function call(client: Client, name: string, args: Record<string, unknown>) {
  const r = (await client.callTool({ name, arguments: args })) as {
    content: { type: string; text: string }[];
    isError?: boolean;
  };
  assert.equal(r.content.length, 1);
  return { text: r.content[0].text, error: r.isError === true };
}

/** The command line's answer to the same question. */
function cli(cwd: string, args: string[]): string {
  const r = spawnSync(NODE[0], [...NODE.slice(1), BIN, ...args], {
    cwd,
    encoding: "utf8",
    env: { ...env, PATH: process.env.PATH ?? "", CLAUDE_CODE_SESSION_ID: "" },
  });
  return r.stdout.trim();
}

let client: Client;
before(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "timeline-mcp-"));
  env = makeFixture(tmp);
  shop = path.join(env.HOME, "work", "shop");
  client = await connect(shop);
});
after(async () => {
  await client?.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe("the MCP server", () => {
  test("serves the seven commands as read-only tools of their names, with their arguments", async () => {
    const { tools } = await client.listTools();
    assert.deepEqual(
      tools.map((t) => [t.name, t.title, t.annotations?.readOnlyHint, t.annotations?.openWorldHint]),
      [
        ["sessions", "List Sessions", true, false],
        ["search", "Search Messages", true, false],
        ["show", "Show Reference", true, false],
        ["resolve", "Resolve Reference", true, false],
        ["calls", "List Calls", true, false],
        ["events", "List Events", true, false],
        ["prs", "List Pull Requests", true, true],
      ],
    );
    const search = tools.find((t) => t.name === "search")!.inputSchema as {
      properties: Record<string, { type?: string; description?: string; minimum?: number }>;
      required?: string[];
      additionalProperties?: boolean;
    };
    assert.deepEqual(search.required, ["words"]);
    assert.equal(search.additionalProperties, false);
    assert.deepEqual(Object.keys(search.properties), [
      "words",
      "who",
      "kind",
      "all",
      "project",
      "since",
      "until",
      "session",
      "limit",
    ]);
    assert.deepEqual(search.properties.limit, {
      type: "integer",
      minimum: 1,
      description: "at most this many hits (default 10)",
    });
    assert.match(search.properties.who.description!, /user, agent, subagent, tool/);
    for (const t of tools) assert.ok(t.description && t.description.length > 40, t.name);
  });

  test("answers as the command line does, in the folder it runs in", async () => {
    for (const [name, args, line] of [
      ["sessions", {}, ["sessions"]],
      ["search", { words: "price list", who: ["user", "agent"] }, ["search", "price list"]],
      ["show", { ref: `claude:${A}/toolu_a05`, size: 1000 }, ["show", `claude:${A}/toolu_a05`, "--size", "1000"]],
      ["resolve", { ref: `claude:${A}/toolu_a05` }, ["resolve", `claude:${A}/toolu_a05`]],
      ["calls", { tool: ["Bash"], all: true }, ["calls", "--tool", "Bash", "--all"]],
      ["calls", { by: ["tool"], all: true }, ["calls", "--by", "tool", "--all"]],
    ] as const) {
      const r = await call(client, name, args);
      assert.equal(r.error, false, r.text);
      assert.equal(r.text, cli(shop, [...line]), name);
    }
  });

  test("takes a text where it takes a list", async () => {
    const r = await call(client, "search", { words: "totals", who: "tool", all: true });
    assert.equal(r.text, cli(shop, ["search", "totals", "--who", "tool", "--all"]));
    assert.match(r.text, /"tool":"Agent"/);
  });

  test("names a call as the page does, and opens it by that name", async () => {
    const r = JSON.parse((await call(client, "resolve", { ref: `claude:${A}/toolu_a05` })).text) as { page: string };
    assert.equal(r.page, `claude:${A}/@2026-11-02T09:00:40Z/Bash`);
    const back = JSON.parse((await call(client, "resolve", { ref: r.page })).text) as { ref: string };
    assert.equal(back.ref, `claude:${A}/toolu_a05`);
  });

  test("answers what cannot be found as an error holding the command line's JSON", async () => {
    const ref = "claude:9999aaaa-0000-4000-8000-000000000999";
    const r = await call(client, "show", { ref });
    assert.equal(r.error, true);
    assert.equal(r.text, cli(shop, ["show", ref]));
    assert.equal((JSON.parse(r.text) as { error: string }).error, "absent");
  });

  test("answers a mistake in the arguments as an error saying what to do", async () => {
    const said = async (name: string, args: Record<string, unknown>) => {
      const r = await call(client, name, args);
      assert.equal(r.error, true, r.text);
      return r.text;
    };
    assert.match(await said("search", { words: "x", all: true, project: "shop" }), /all and project each say where/);
    assert.match(await said("search", { words: "x", since: "yesterday" }), /since takes a day, such as 2026-11-01/);
    assert.match(await said("calls", { by: ["moon"] }), /by takes tool, day/);
    assert.match(await said("show", { ref: "claude:a b" }), /is no reference/);
    assert.match(await said("search", { words: "x", limit: 0 }), /limit/);
    assert.match(await said("search", { words: "x", colour: "red" }), /colour/);
    assert.match(await said("resolve", {}), /ref/);
  });

  test("has each argument the command line's help names, and no other", () => {
    const help = cli(shop, ["--help"]);
    for (const [name, c] of Object.entries(COMMANDS)) {
      assert.match(help, new RegExp(`^  ${name}\\b`, "m"), name);
      for (const arg of Object.keys(c.args)) assert.match(help, new RegExp(`^  --${arg}\\b`, "m"), `${name} --${arg}`);
    }
    for (const [, option] of help.matchAll(/^ {2}--([a-z-]+)/gm))
      assert.ok(
        Object.values(COMMANDS).some((c) => Object.hasOwn(c.args, option)) ||
          [
            "since",
            "no-github",
            "reuse",
            "spans",
            "open",
            "help",
            "session",
            "from",
            "to",
            "keep",
            "evidence",
            "plugin",
            "out",
            "project-env",
          ].includes(option),
        `--${option} is no argument of the tools`,
      );
  });

  test("looks from the folder in the variable --project-env names", async () => {
    const other = await connect(tmp, ["--project-env", "PROJECT"], { PROJECT: shop });
    try {
      const r = JSON.parse((await call(other, "sessions", {})).text) as { scope: { dir: string } };
      assert.equal(r.scope.dir, shop);
    } finally {
      await other.close();
    }
  });
});
