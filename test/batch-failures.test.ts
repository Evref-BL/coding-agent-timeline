// Why a call that does several things at once failed: what the command line
// and the MCP server count of two homes of Claude Code, compared with what a
// reader of its own, below, counts in the transcripts.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, describe, test } from "node:test";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { failMessage } from "../lib/failures.ts";
import { secretsRedactor } from "../lib/redact.ts";
import type { CallsAnswer } from "../lib/work.ts";
import { homeIn } from "./fixture/env.ts";
import { folderOf, put, session } from "./fixture/make.ts";
import type { SessionWriter } from "./fixture/make.ts";

const BIN = path.join(import.meta.dirname, "..", "bin", "coding-agent-timeline.ts");
const NODE = ["--experimental-strip-types", "--disable-warning=ExperimentalWarning", "--conditions=timeline-source"];
const COMPILE = "mcp__plugin_pharo-agent_pharo__method_compile";
/** Shaped as a key, and made up: no answer may show it. */
const KEY = `ghp_${"a1B2c3D4e5F6".repeat(3)}`;

const batch = (n: number, ...told: string[]) => [`Compiled 0 of ${n} methods. ${n} failed.`, ...told].join("\n\n");
const missing = (name: string) => `Class ${name} does not exist. Create it with class_create, then compile into it.`;
const undeclared = (name: string, variable: string) =>
  `Unable to compile method on ${name}: Undeclared variable: ${variable}\nLine 1:\ntotal ^ ${variable}\n        ^`;
const blocked = (name: string, selector: string, title = "Unused argument") =>
  `Did not compile ${name}>>${selector}, because a critique blocks compiling it:\nline 1: ${title}\n  ${selector} ^ 1\n` +
  "Fix the source, or say why it stays.";

let tmp: string, env: Record<string, string>, first: string, second: string, shop: string, mixed: string;
const id = (n: number) => `${(0xcd000000 + n).toString(16)}-0000-4000-8000-${String(n).padStart(12, "0")}`;
const MIXED = id(99);

/** What each call of the mixed session answers, and what calls says of it. */
const TOLD: Record<string, [answer: string, message: string]> = {
  toolu_two: [
    batch(3, undeclared("Pear", "weight"), blocked("Pear", "ripe"), undeclared("Pear", "colour")),
    "Compiled 0 of 3 methods. 3 failed. · Unable to compile method on Pear: Undeclared variable: weight · " +
      "Did not compile Pear>>ripe, because a critique blocks compiling it: line 1: Unused argument",
  ],
  toolu_cut: [
    batch(5, missing("Quince"), "Class Qui"),
    "Compiled 0 of 5 methods. 5 failed. · Class Quince does not exist. · 4 reasons not known",
  ],
  toolu_bare: [batch(2), "Compiled 0 of 2 methods. 2 failed."],
  toolu_part: [
    "Compiled 1 of 2 methods. 1 failed.\n\nCreated method Pear>>ripe.\n\n" + undeclared("Pear", "weight"),
    "Compiled 1 of 2 methods. 1 failed. · Unable to compile method on Pear: Undeclared variable: weight",
  ],
  toolu_key: [
    batch(2, undeclared("Pear", KEY), blocked("Pear", "ripe", `${"Long ".repeat(6)}${KEY} is unused`)),
    "Compiled 0 of 2 methods. 2 failed. · Unable to compile method on Pear: Undeclared variable: [redacted secret] · " +
      "Did not compile Pear>>ripe, because a critique blocks compiling it: line 1: Long Long Long Long Long Long [redacted s…",
  ],
};

before(() => {
  tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "coding-agent-timeline-batch-")));
  [first, second, shop, mixed] = ["first", "second", "shop", "mixed"].map((d) => path.join(tmp, d));
  for (const d of [shop, mixed]) fs.mkdirSync(d);
  // Twenty-nine sessions, over both homes, which take the calls in turn.
  const sessions = Array.from({ length: 29 }, (_, i) =>
    session(id(i), shop).prompt("2026-12-24T08:00:00.000Z", "Weigh the pears"),
  );
  let n = 0;
  const failed = (count: number, tool: string, answer: (i: number) => string) => {
    for (let i = 0; i < count; i++) {
      const at = new Date(Date.UTC(2026, 11, 24, 9) + 60_000 * n).toISOString();
      sessions[n % 29].ran(at, `toolu_${++n}`, tool, { class: "Pear", source: ["a", "b"] }, answer(i), {
        failed: true,
      });
    }
  };
  // Alone first, so that the newest of each reason is a batch.
  failed(5, COMPILE, (i) => missing(`Fig${"AB"[i % 2]}`));
  failed(4, COMPILE, (i) => undeclared("Fig class", `size${i}`));
  failed(3, COMPILE, (i) => blocked("Fig", `ripe${"abc"[i % 3]}`));
  failed(82, COMPILE, (i) =>
    batch(2 + (i % 3), ...Array.from({ length: 2 + (i % 3) }, () => missing(`Fruit${"AB"[i % 2]}`))),
  );
  failed(12, COMPILE, (i) => batch(2, undeclared("Pear", `weight${i}`), undeclared("Pear", "colour")));
  failed(11, COMPILE, (i) => batch(2, blocked("Pear", `ripe${"abc"[i % 3]}`), blocked("Pear class", "new")));
  failed(41, COMPILE, () => "PreToolUse:method_compile hook error: [guard]: name the image");
  failed(75, COMPILE, () => "Unable to compile method on Pear: Missing opener for closer: ]");
  sessions.forEach((s: SessionWriter, i) =>
    put(path.join(i % 2 ? second : first, "projects", folderOf(shop), `${id(i)}.jsonl`), s.lines),
  );
  const other = session(MIXED, mixed).prompt("2026-12-25T08:00:00.000Z", "Weigh the quinces");
  for (const [i, [call, [answer]]] of Object.entries(TOLD).entries())
    other.ran(`2026-12-25T09:0${i}:00.000Z`, call, COMPILE, { class: "Pear", source: ["a", "b"] }, answer, {
      failed: true,
    });
  put(path.join(first, "projects", folderOf(mixed), `${MIXED}.jsonl`), other.lines);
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

const homes = () => ["--claude-home", first, "--claude-home", second];
function said(args: string[], cwd = shop): string {
  const given = args.includes("--page") ? args : [...args, ...homes()];
  const r = spawnSync(process.execPath, [...NODE, BIN, ...given], { cwd, encoding: "utf8", env });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.trim();
}
const answered = <T>(args: string[]) => JSON.parse(said(args)) as T;

/** The failed calls of the transcripts, each once, by what its whole answer
 * says: read here line by line, by none of the code tested. */
function counted(cwd: string): Record<string, Set<string>> {
  const found: Record<string, Set<string>> = {};
  for (const home of [first, second]) {
    const dir = path.join(home, "projects", folderOf(cwd));
    for (const name of fs.existsSync(dir) ? fs.readdirSync(dir) : [])
      for (const line of fs.readFileSync(path.join(dir, name), "utf8").split("\n").filter(Boolean)) {
        const { message } = JSON.parse(line) as { message: { content: unknown } };
        for (const part of Array.isArray(message.content) ? message.content : []) {
          if (!part.is_error) continue;
          const why = part.content.includes("hook error")
            ? "hook"
            : (["does not exist", "Undeclared variable", "critique blocks"].find((x) => part.content.includes(x)) ??
              "alone");
          (found[why] ??= new Set()).add(`claude:${name.slice(0, -6)}/${part.tool_use_id}`);
        }
      }
  }
  return found;
}

/** The pattern of each reason the reader counts. */
const PATTERNS = {
  "does not exist": `Class <Class> does not exist.`,
  "Undeclared variable": `Unable to compile method on <Class>: Undeclared variable: <name>`,
  "critique blocks": `Did not compile <Class>>><selector>, because critiques block compiling it`,
  hook: "PreToolUse:method_compile hook error: [guard]: name the image",
  alone: "Unable to compile method on <Class>: Missing opener for closer: ]",
};

describe("a call that failed for each thing it did", () => {
  test("counts by its reason, as the transcripts hold it, cold and warm, on the command line and by MCP", async () => {
    const truth = counted(shop);
    assert.deepEqual(Object.fromEntries(Object.entries(truth).map(([why, calls]) => [why, calls.size])), {
      "does not exist": 87,
      "Undeclared variable": 16,
      "critique blocks": 14,
      hook: 41,
      alone: 75,
    });
    const args = ["calls", "--failed", "--project", "shop", "--by", "pattern"];
    const cold = said(args);
    assert.equal(said(args), cold, "warm");
    const { total, rows } = JSON.parse(cold) as CallsAnswer;
    assert.equal(total!.failed, 233);
    assert.deepEqual(
      Object.fromEntries(rows!.map((r) => [r.pattern, r.failed])),
      Object.fromEntries(Object.entries(PATTERNS).map(([why, pattern]) => [pattern, truth[why].size])),
    );
    // Each example is a call of its row, and opens with all it answered.
    for (const [why, pattern] of Object.entries(PATTERNS)) {
      const { example } = rows!.find((r) => r.pattern === pattern)!;
      assert.ok(truth[why].has(example!), `${example}: ${why}`);
      const { items } = answered<{ items: { at?: true; result?: string }[] }>(["show", example!]);
      const at = items.find((i) => i.at)!;
      if (why !== "hook" && why !== "alone") assert.match(at.result!, new RegExp(`\n\n[^]*${why}`));
    }
    // Each has the class of its reason, in a batch or alone.
    const byClass = answered<CallsAnswer>(["calls", "--failed", "--project", "shop", "--by", "failure"]);
    assert.deepEqual(Object.fromEntries(byClass.rows!.map((r) => [r.failure, r.failed])), {
      compilation: 16 + 14 + 75,
      domain: 87,
      "refused by the host": 41,
    });
    const byTool = answered<CallsAnswer>(["calls", "--failed", "--project", "shop", "--by", "tool"]);
    assert.deepEqual(
      byTool.rows!.map((r) => [r.tool, r.names, r.failed]),
      [["mcp__pharo__method_compile", [COMPILE], 233]],
    );

    const client = new Client({ name: "test", version: "0" });
    await client.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: [...NODE, BIN, "mcp", ...homes()],
        cwd: shop,
        env: { ...env, XDG_CACHE_HOME: path.join(tmp, "cold") },
        stderr: "pipe",
      }),
    );
    try {
      for (const when of ["cold", "warm"]) {
        const got = (await client.callTool({
          name: "calls",
          arguments: { failed: true, project: "shop", by: ["pattern"] },
        })) as { content: { text: string }[] };
        assert.equal(got.content[0].text, cold, when);
      }
    } finally {
      await client.close();
    }
  });

  test("says what its answer tells of each reason, and no more", () => {
    const { calls } = answered<CallsAnswer>(["calls", "--failed", "--project", "mixed"]);
    assert.deepEqual(
      Object.fromEntries(calls!.map((c) => [c.ref.split("/").at(-1), c.message])),
      Object.fromEntries(Object.entries(TOLD).map(([call, [, message]]) => [call, message])),
    );
    // A call that failed for two reasons counts once, apart from those that
    // failed for either.
    const { rows } = answered<CallsAnswer>(["calls", "--failed", "--project", "mixed", "--by", "pattern"]);
    assert.deepEqual(
      rows!.map((r) => r.failed),
      [2, 1, 1, 1],
    );
    const both = rows!.find((r) => r.failed === 2)!.pattern!;
    assert.ok(both.startsWith(`${PATTERNS["Undeclared variable"]} · Did not compile <Class>>>`), both);
  });

  test("never shows a key that its answer holds, whole or in part, nor does a page or what it answers", () => {
    // The page of the whole machine, which blanks nothing a person wrote.
    const built = path.join(tmp, "built"),
      page = path.join(built, "timeline.html");
    fs.mkdirSync(built);
    fs.writeFileSync(path.join(built, "config.json"), JSON.stringify({ author: "nobody" }));
    said(["--no-github"], built);
    for (const args of [[], ["--by", "pattern"], ["--page", page], ["--page", page, "--by", "pattern"]]) {
      const out = said(["calls", "--failed", "--all", ...args]);
      assert.ok(!out.includes("ghp_") && !out.includes(KEY.slice(4, 12)), out);
      if (!args.includes("--by")) assert.ok(out.includes("[redacted secret]"), out);
    }
  });

  test("hands a plugin its answer with the secrets blanked, each time", () => {
    const given: string[] = [];
    failMessage(TOLD.toolu_key[0], secretsRedactor(), (text) => (given.push(text), text.split("\n\n")[1]));
    assert.ok(given.length);
    for (const text of given) assert.ok(!text.includes(KEY) && text.includes("[redacted secret]"), text);
  });
});
