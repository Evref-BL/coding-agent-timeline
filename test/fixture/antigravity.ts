// Antigravity conversations as its CLI, agy, writes them, for the tests:
// steps, one JSON object a line, in <home>/brain/<id>/.system_generated/logs/
// transcript_full.jsonl, and their summaries in conversation_summaries.db.
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import "./no-store.ts";

type Rec = Record<string, unknown>;

export const ANTIGRAVITY = {
  /** A conversation in lab, which started a subagent. */
  main: "8a6a0001-0000-4000-8000-000000000001",
  /** Its subagent, a conversation of its own. */
  sub: "8a6a0002-0000-4000-8000-000000000002",
  /** A short conversation in shop. */
  short: "8a6a0003-0000-4000-8000-000000000003",
};

/** The summaries' table, as agy makes it. */
const SUMMARIES = `CREATE TABLE conversation_summaries (
  conversation_id text PRIMARY KEY, title text NOT NULL DEFAULT '', preview text NOT NULL DEFAULT '',
  step_count integer NOT NULL DEFAULT 0, last_modified_time datetime NOT NULL, workspace_uris text NOT NULL,
  status text NOT NULL DEFAULT '', source text NOT NULL DEFAULT '', project_id text NOT NULL DEFAULT '',
  agent_name text NOT NULL DEFAULT '', parent_conversation_id text NOT NULL DEFAULT '',
  nesting_depth integer NOT NULL DEFAULT 0, last_user_input_time datetime NOT NULL, raw_summary blob)`;
const PARENTS = "CREATE TABLE conversation_parents (conversation_id TEXT PRIMARY KEY, parent_id TEXT NOT NULL)";

/** A conversation's steps, numbered from 0. */
export class Steps {
  readonly lines: Rec[] = [];
  add(t: string, type: string, source: string, more: Rec, status = "DONE"): this {
    this.lines.push({ step_index: this.lines.length, source, type, status, created_at: t, ...more });
    return this;
  }
  user(t: string, request: string): this {
    return this.add(t, "USER_INPUT", "USER_EXPLICIT", {
      content:
        `<USER_REQUEST>\n${request}\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\nThe local time is ${t}.\n` +
        "</ADDITIONAL_METADATA>\n<USER_SETTINGS_CHANGE>\n</USER_SETTINGS_CHANGE>",
    });
  }
  plan(t: string, model: string, input: number, cacheRead: number, output: number, more: Rec): this {
    return this.add(t, "PLANNER_RESPONSE", "MODEL", {
      model,
      input_tokens: input,
      cache_read_tokens: cacheRead,
      output_tokens: output,
      ...more,
    });
  }
  /** A tool's result: started at `t`, ended at `end`. */
  result(t: string, end: string, text: string, more: Rec = {}, status = "DONE"): this {
    const local = (s: string) => new Date(Date.parse(s) + 3600_000).toISOString().slice(0, 19) + "+01:00";
    return this.add(
      t,
      "GENERIC",
      "MODEL",
      { ...more, content: `Created At: ${local(t)}\nCompleted At: ${local(end)}\n${text}` },
      status,
    );
  }
}

/** Writes a conversation's steps, last changed when its last was written. */
export function write(root: string, id: string, steps: Steps): void {
  const file = path.join(root, "brain", id, ".system_generated", "logs", "transcript_full.jsonl");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, steps.lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
  const at = new Date(steps.lines.at(-1)!.created_at as string);
  fs.utimesSync(file, at, at);
}

/** Writes agy's summaries of the conversations: the folder each worked in,
 * its title and its parent. */
export function writeSummaries(root: string, rows: { id: string; cwd: string; title?: string; parent?: string }[]) {
  const SQLite = process.getBuiltinModule("node:sqlite");
  const file = path.join(root, "conversation_summaries.db");
  fs.rmSync(file, { force: true });
  const db = new SQLite.DatabaseSync(file);
  try {
    // agy keeps its database in WAL mode.
    db.exec("PRAGMA journal_mode=WAL");
    db.exec(SUMMARIES);
    db.exec(PARENTS);
    const add = db.prepare(
      "INSERT INTO conversation_summaries (conversation_id, title, last_modified_time, workspace_uris, parent_conversation_id, last_user_input_time) VALUES (?, ?, ?, ?, ?, ?)",
    );
    for (const r of rows)
      add.run(
        r.id,
        r.title ?? "",
        "2026-11-04T14:05:02Z",
        JSON.stringify([pathToFileURL(r.cwd).href]),
        r.parent ?? "",
        "2026-11-04T14:05:00Z",
      );
  } finally {
    db.close();
  }
}

/** Antigravity's conversations on a machine whose projects are under
 * `work`, kept in `root`: one in lab with the subagent it started, and one in
 * shop. */
export function makeAntigravity(root: string, work: string): void {
  const lab = path.join(work, "lab"),
    shop = path.join(work, "shop");
  const { main: M, sub: SUB, short: S } = ANTIGRAVITY;
  const main = new Steps()
    .user("2026-11-04T14:00:00Z", "Test the parser")
    .plan("2026-11-04T14:00:01Z", "gemini-3-pro", 9000, 0, 200, {
      thinking: "The parser first.",
      tool_calls: [
        { name: "read_file", args: { Path: "parser.st" } },
        {
          name: "run_command",
          args: { CommandLine: "git log --oneline -1", WaitMsBeforeAsync: 500, toolSummary: "Log" },
        },
      ],
    })
    .result("2026-11-04T14:00:05Z", "2026-11-04T14:00:05Z", "Object subclass: #Parser")
    .result(
      "2026-11-04T14:00:06Z",
      "2026-11-04T14:00:07Z",
      "Command exited with code 128.\nfatal: not a git repository",
      { exit_code: 128 },
    )
    .add("2026-11-04T14:00:08Z", "ERROR_MESSAGE", "SYSTEM", {
      error: "API error (attempt 1): the model is overloaded (HTTP 503)",
    })
    .plan("2026-11-04T14:00:10Z", "gemini-3-pro", 2000, 9000, 150, {
      tool_calls: [
        { name: "call_mcp_tool", args: { ServerName: "pharo", ToolName: "class_get", Arguments: { name: "Parser" } } },
        {
          name: "invoke_subagent",
          args: { TypeName: "research", Prompt: "Find the parser's tests", Model: "gemini-3-flash" },
        },
      ],
    })
    .result("2026-11-04T14:00:12Z", "2026-11-04T14:00:13Z", "", { error: "no class Parser" }, "ERROR")
    .result("2026-11-04T14:00:13Z", "2026-11-04T14:00:32Z", `Subagent ${SUB} finished: the tests are in ParserTest.`)
    .plan("2026-11-04T14:00:33Z", "gemini-3-pro", 1500, 11000, 120, {
      tool_calls: [
        { name: "write_to_file", args: { TargetFile: "notes.md", CodeContent: "parser tested" } },
        { name: "list_dir", args: { DirectoryPath: "." } },
      ],
    })
    .result("2026-11-04T14:00:35Z", "2026-11-04T14:00:35Z", "Wrote notes.md")
    // A new step before the second call's result: it has none.
    .plan("2026-11-04T14:00:36Z", "gemini-3-pro", 800, 12500, 30, { content: "The parser is tested." })
    .user("2026-11-04T14:05:00Z", "Thanks")
    .plan("2026-11-04T14:05:02Z", "gemini-3-pro", 100, 13300, 10, { content: "You are welcome." });
  write(root, M, main);
  const sub = new Steps()
    .add("2026-11-04T14:00:20Z", "SYSTEM_MESSAGE", "SYSTEM", { content: "Find the parser's tests" })
    .plan("2026-11-04T14:00:21Z", "gemini-3-flash", 3000, 0, 40, {
      tool_calls: [{ name: "grep_search", args: { SearchPath: "tests", Query: "ParserTest" } }],
    })
    .result("2026-11-04T14:00:22Z", "2026-11-04T14:00:23Z", "tests/parser-tests.st")
    .plan("2026-11-04T14:00:30Z", "gemini-3-flash", 200, 3000, 20, { content: "The tests are in ParserTest." });
  write(root, SUB, sub);
  const short = new Steps()
    .user("2026-11-04T16:30:00Z", "What does the shop sell?")
    .plan("2026-11-04T16:30:02Z", "gemini-3-flash", 1200, 0, 15, { content: "Tea and jam." });
  write(root, S, short);
  writeSummaries(root, [
    { id: M, cwd: lab, title: "Parser tests" },
    { id: SUB, cwd: lab, parent: M },
    { id: S, cwd: shop },
  ]);
}
