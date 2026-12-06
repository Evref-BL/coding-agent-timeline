// The agent's commands as an MCP server over stdio: each command is a tool
// of its name, its arguments are the command's, and its answer is the
// command's one line of JSON. A reference that cannot be found, or a
// mistake in the arguments, is a tool error saying so.
import fs from "node:fs";
import path from "node:path";
import { McpServer } from "@modelcontextprotocol/server";
import type { CallToolResult } from "@modelcontextprotocol/server";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import * as z from "zod";
import { ArgumentError, COMMANDS, answer, isMissing } from "./ask.ts";
import type { Arg, Command, CommandName, Context, Given } from "./ask.ts";
import { BuildError } from "./errors.ts";

/** Each tool's title: its name read verb first. */
const TITLES: Record<CommandName, string> = {
  sessions: "List Sessions",
  search: "Search Messages",
  show: "Show Reference",
  resolve: "Resolve Reference",
  calls: "List Calls",
  events: "List Events",
  prs: "List Pull Requests",
};

const INSTRUCTIONS =
  "Read-only answers about the coding agent sessions this machine keeps: what was asked, said and done, where, " +
  "and the pull requests the work went to. Each answer names sessions, messages and calls by references that " +
  "show and resolve take back. Without all, project or session, a tool looks in the sessions started in the " +
  "working folder or under it.";

/** An argument's schema, as a tool advertises it. */
function schemaOf(a: Arg): z.ZodType {
  switch (a.type) {
    case "boolean":
      return z.boolean().describe(a.help);
    case "count":
      // Without the bound of a safe integer, which says nothing here.
      return z.int().min(1).meta({ maximum: undefined }).describe(a.help);
    case "list":
      return z.array(z.string()).describe(a.help);
    default:
      return z.string().describe(a.help);
  }
}

/** A tool's input schema: the command's arguments, none required but what
 * it takes besides them. A text given for a list is taken as a list of it. */
export function inputSchema(name: CommandName) {
  const command: Command = COMMANDS[name];
  const shape: Record<string, z.ZodType> = {};
  if (command.takes) shape[command.takes.name] = z.string().describe(command.takes.help);
  for (const [k, a] of Object.entries(command.args)) {
    const s = schemaOf(a).optional();
    shape[k] = a.type === "list" ? z.preprocess((v) => (typeof v === "string" ? [v] : v), s) : s;
  }
  return z.strictObject(shape);
}

/** A command's answer as a tool's result. */
export function toolResult(name: CommandName, given: Given, context: Context): CallToolResult {
  try {
    const got = answer(name, given, context);
    return { content: [{ type: "text", text: JSON.stringify(got) }], ...(isMissing(got) && { isError: true }) };
  } catch (e) {
    if (e instanceof ArgumentError)
      return { content: [{ type: "text", text: `${name}: ${e.worded((a) => a)}` }], isError: true };
    if (e instanceof BuildError) return { content: [{ type: "text", text: `${name}: ${e.message}` }], isError: true };
    throw e;
  }
}

/** This package's version, from its package.json. */
function version(): string {
  for (let dir = import.meta.dirname; ; dir = path.dirname(dir)) {
    try {
      const p = JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8")) as {
        name?: string;
        version?: string;
      };
      if (p.name === "@evref-bl/coding-agent-timeline" && p.version) return p.version;
    } catch {
      // Not here: look above.
    }
    if (path.dirname(dir) === dir) return "0.0.0";
  }
}

/** A server of the agent's commands, answering from `context`. */
export function timelineServer(context: Context): McpServer {
  const server = new McpServer(
    { name: "coding-agent-timeline", version: version() },
    { capabilities: { tools: {} }, instructions: INSTRUCTIONS },
  );
  for (const name of Object.keys(COMMANDS) as CommandName[])
    server.registerTool(
      name,
      {
        title: TITLES[name],
        description: COMMANDS[name].help,
        inputSchema: inputSchema(name),
        annotations: { readOnlyHint: true, openWorldHint: name === "prs" },
      },
      (args) => toolResult(name, args as Given, context),
    );
  return server;
}

/** Serves the agent's commands over stdio until the host closes it. */
export function serve(context: Context): void {
  serveStdio(() => timelineServer(context));
}
