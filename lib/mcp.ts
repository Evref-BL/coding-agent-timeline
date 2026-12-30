// The agent's commands as an MCP server over stdio: each command is a tool
// of its name, its arguments are the command's, and its answer is the
// command's one line of JSON. A reference that cannot be found, or a
// mistake in the arguments, is a tool error saying so.
import { McpServer } from "@modelcontextprotocol/server";
import type { CallToolResult } from "@modelcontextprotocol/server";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import * as z from "zod";
import { ArgumentError, COMMANDS, answer, isMissing, wordsOf } from "./ask.ts";
import type { Arg, Command, CommandName, Context, Given } from "./ask.ts";
import { BuildError } from "./errors.ts";
import { packageVersion } from "./package-version.ts";
import { SCOPE, readScope, retrospective, scopeHelp } from "./retrospective.ts";
import { keepReads } from "./store.ts";

/** Each tool's title: its name read verb first. */
const TITLES: Record<CommandName, string> = {
  sessions: "List Sessions",
  search: "Search Messages",
  show: "Show Reference",
  resolve: "Resolve Reference",
  calls: "List Calls",
  files: "List Files Touched",
  cost: "Break Down Cost",
  events: "List Events",
  prs: "List Pull Requests",
  compare: "Compare Ways of Working",
  summary: "Sum Up the Work",
  page: "Write Timeline Page",
};

const INSTRUCTIONS =
  "Answers about the coding agent sessions this machine keeps, or a page of the timeline holds (page): what was asked, said and done, the files read and edited, where, " +
  "and the pull requests the work went to; page writes their timeline page for the person to open. Each answer names sessions, messages and calls by references that " +
  "show and resolve take back. Without all, project or session, a tool looks in the sessions started in the " +
  "working folder or under it. scope.homes names the homes of Claude Code read, where the server was given several. " +
  "To find a command run before: calls with tool and args, then show, which gives it whole; which tools an agent lost: events with kind tools. " +
  "To find what failed: calls with failed, by pattern and tool; which tools are slow: calls with ran, by tool, as slow alone also counts the calls that waited; how large the answers were: calls with sizes, by tool. Each row's example opens with show.";

/** What a value given in another spelling is taken as, for an argument of
 * type `type`: a text for a list is a list of it, a text of digits a count,
 * "true" or "false" a flag, and null no value. */
function lenient(type: Arg["type"] | "words", v: unknown): unknown {
  if (v === null) return undefined;
  if (type === "list" && typeof v === "string") return [v];
  if (type === "count" && typeof v === "string" && /^\s*\d+\s*$/.test(v)) return Number(v);
  if (type === "boolean" && typeof v === "string" && /^\s*(true|false)\s*$/i.test(v))
    return v.trim().toLowerCase() === "true";
  if (type === "words" && Array.isArray(v)) return wordsOf(v as string[]);
  return v;
}

/** An argument's schema, as a tool advertises it: its canonical type, and
 * its other spellings taken as it. */
function schemaOf(type: Arg["type"] | "words", help: string, optional: boolean): z.ZodType {
  let s: z.ZodType;
  switch (type) {
    case "boolean":
      s = z.boolean();
      break;
    case "count":
      // Without the bound of a safe integer, which says nothing here.
      s = z.int().min(1).meta({ maximum: undefined });
      break;
    case "list":
      s = z.array(z.string());
      break;
    default:
      s = z.string();
  }
  s = s.describe(help);
  return z.preprocess((v) => lenient(type, v), optional ? s.optional() : s);
}

/** A tool's input schema: the command's arguments, only a reference is required. */
export function inputSchema(name: CommandName) {
  const command: Command = COMMANDS[name];
  const shape: Record<string, z.ZodType> = {};
  if (command.takes)
    shape[command.takes.name] = schemaOf(
      command.takes.name === "words" ? "words" : "string",
      command.takes.help,
      command.takes.name === "words",
    );
  for (const [k, a] of Object.entries(command.args)) shape[k] = schemaOf(a.type, a.help, true);
  return z.strictObject(shape);
}

/** A command's answer as a tool's result. */
export async function toolResult(name: CommandName, given: Given, context: Context): Promise<CallToolResult> {
  try {
    const got = await answer(name, given, context);
    return { content: [{ type: "text", text: JSON.stringify(got) }], ...(isMissing(got) && { isError: true }) };
  } catch (e) {
    if (e instanceof ArgumentError) return { content: [{ type: "text", text: e.worded((a) => a) }], isError: true };
    if (e instanceof BuildError) return { content: [{ type: "text", text: e.message }], isError: true };
    throw e;
  }
}

/** A server of the agent's commands, answering from `context`. */
export function timelineServer(context: Context): McpServer {
  const server = new McpServer(
    { name: "coding-agent-timeline", version: packageVersion() },
    { capabilities: { tools: {}, prompts: {} }, instructions: INSTRUCTIONS },
  );
  for (const name of Object.keys(COMMANDS) as CommandName[])
    server.registerTool(
      name,
      {
        title: TITLES[name],
        description: COMMANDS[name].help,
        inputSchema: inputSchema(name),
        // page writes a file of its own, and each tool reads only; prs,
        // compare and summary ask GitHub.
        annotations:
          name === "page"
            ? { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true }
            : { readOnlyHint: true, openWorldHint: name === "prs" || name === "compare" || name === "summary" },
      },
      (args) => toolResult(name, args as Given, context),
    );
  server.registerPrompt(
    "retrospective",
    {
      title: "Run a Retrospective",
      description:
        "Look back at a period, a project or a session: which tools failed and how, what the requests cost and why; then propose fixes to the tools, and ask before filing anything.",
      argsSchema: z.object(Object.fromEntries(SCOPE.map((k) => [k, z.string().optional().describe(scopeHelp(k))]))),
    },
    (given) => ({
      messages: [{ role: "user", content: { type: "text", text: retrospective(readScope(given)) } }],
    }),
  );
  return server;
}

/** Serves the agent's commands over stdio until the host closes it, keeping
 * what it reads of each session for the questions that follow. */
export function serve(context: Context): void {
  keepReads();
  serveStdio(() => timelineServer(context));
}
