// A tool call's kind, label and detail, and what the plugins keep of it.
import { Pattern, cut, cutEnd, isDict, length, or, show, splitLines, strip, truthy } from "./text.ts";
import type { Kind, Plugin } from "./types.ts";

// The base's kinds; the plugins' come before them in the page.
export const KINDS: Kind[] = [
  { n: "Shell", c: "k1" },
  { n: "Files", c: "k2" },
  { n: "Agents", c: "k3" },
  { n: "Web", c: "k4" },
  { n: "Other", c: "k5" },
];
// Claude Code's tools, and Codex's after them.
const SHELL = new Set([
  "Bash",
  "BashOutput",
  "KillShell",
  "KillBash",
  "Monitor",
  "exec_command",
  "write_stdin",
  "shell",
  "local_shell",
]);
export const FILES = new Set([
  "Read",
  "Edit",
  "Write",
  "MultiEdit",
  "Grep",
  "Glob",
  "NotebookEdit",
  "NotebookRead",
  "LS",
  "apply_patch",
  "view_image",
]);
const AGENTS = new Set([
  "Agent",
  "Task",
  "Workflow",
  "SendMessage",
  "TaskStop",
  "TaskOutput",
  "ListAgents",
  "spawn_agent",
  "send_input",
  "resume_agent",
  "wait_agent",
  "close_agent",
]);
const WEB = new Set(["WebFetch", "WebSearch", "web_search"]);
// The calls that wait for the user's answer: a question, Codex's included, a
// plan's approval, a branch the desktop app proposes.
const ASKS = new Set(["AskUserQuestion", "request_user_input", "ExitPlanMode", "mcp__ccd_directory__propose_branch"]);

/** Whether a call waits for the user's answer: one of ASKS, or a session the
 * desktop app offers to start, which waits for the user to choose. */
export function waitsForUser(name: string, inp: unknown): boolean {
  return ASKS.has(name) || (name === "mcp__ccd_session__start_session" && isDict(inp) && inp.initiation === "offer");
}

/** The base's kind of a call; a plugin's kind, given in the page, wins. */
export function kindOf(name: string): number {
  const n = name.toLowerCase();
  if (SHELL.has(name) || n.startsWith("mcp__terminal__")) return 0;
  if (FILES.has(name)) return 1;
  if (AGENTS.has(name) || n.startsWith("mcp__ccd_session")) return 2;
  if (WEB.has(name) || n.includes("browser") || n.includes("chrome")) return 3;
  return 4;
}

const UUIDISH = new Pattern(String.raw`^[0-9a-f]{8}-[0-9a-f]{4}-`);
const DETAIL_KEYS = ["name", "className", "class", "classes", "path", "url", "query", "code", "source", "expression"];

/** The first file a Codex patch changes, by its last name: from the patch's
 * text, or the changes it names. */
function patchedFile(inp: unknown): string {
  const text = typeof inp === "string" ? inp : isDict(inp) && typeof inp.input === "string" ? inp.input : null;
  if (text !== null) {
    const m = /^\*\*\* (?:Add|Update|Delete) File: (.+)$/m.exec(text);
    return m ? baseName(m[1].trim()) : "";
  }
  const first = isDict(inp) && isDict(inp.changes) ? Object.keys(inp.changes)[0] : undefined;
  return first ? baseName(first) : "";
}

/** A path's last name. */
export function baseName(p: string): string {
  const i = Math.max(p.lastIndexOf("/"), process.platform === "win32" ? p.lastIndexOf("\\") : -1);
  return p.slice(i + 1);
}

/** A text's first line that is not blank, cut to n characters; an ellipsis
 * where some of the text was left out, the line's end or the lines after. */
export function firstLine(s: unknown, n = 90): string {
  const t = strip(truthy(s) ? show(s) : "");
  if (!t) return "";
  const lines = splitLines(t),
    first = cut(lines[0], n);
  return first.length < lines[0].length || lines.length > 1 ? first + "…" : first;
}

/** A call's arguments with long strings cut, as the spans keep them. */
export function clip(v: unknown, n = 2000): unknown {
  if (typeof v === "string") return length(v) <= n ? v : cut(v, n) + "…";
  if (Array.isArray(v)) return v.slice(0, 200).map((x) => clip(x, n));
  if (isDict(v)) return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, clip(x, n)]));
  return v;
}

/** A call's answer, cut to n characters: its head and its end, where an
 * error usually is, and how much was cut between them. */
export function clipEnds(s: string, n = 4000): string {
  const len = length(s);
  if (len <= n) return s;
  const tail = Math.floor(n / 4),
    head = n - tail;
  return `${cut(s, head)}\n[… ${(len - head - tail).toLocaleString("en-US")} characters cut …]\n${cutEnd(s, tail)}`;
}

/** What reads calls with the plugins' help: their labels, details and fields. */
/** What reads calls with the plugins' help. */
export interface CallReader {
  toolLabel: (name: string) => string;
  detailOf: (name: string, inp: unknown) => string;
  pluginFields: (name: string, inp: unknown) => Record<string, unknown> | null;
}

export function callReader(plugins: Plugin[]): CallReader {
  function toolLabel(name: string) {
    if (!name.startsWith("mcp__")) return name;
    const parts = name.split("__");
    let server: string = parts[1];
    const tool = parts.at(-1);
    const label = plugins.map((p) => p.serverLabel?.(server)).find((x) => truthy(x));
    if (label) server = label;
    else if (UUIDISH.match(server)) server = "connector";
    else if (server.startsWith("plugin_")) server = server.split("_").at(-1)!;
    return `${server} · ${tool}`;
  }

  function detailOf(name: string, inp: unknown): string {
    if (name === "apply_patch") return patchedFile(inp);
    if (!isDict(inp)) return "";
    for (const p of plugins) {
      const d = p.callDetail?.(name, inp);
      if (d != null) return d;
    }
    if (name === "Bash") return firstLine(inp.command);
    if (FILES.has(name)) {
      const p = show(or(inp.file_path, inp.path, inp.pattern, ""));
      return p.includes("/") ? baseName(p) : cut(p, 60) + (cut(p, 60).length < p.length ? "…" : "");
    }
    if (name === "Agent" || name === "Task") return firstLine(inp.description, 60);
    if (name === "exec_command") return firstLine(inp.cmd);
    if (name === "shell" || name === "local_shell")
      return firstLine(Array.isArray(inp.command) ? inp.command.at(-1) : inp.command);
    // What a Codex subagent is told: its message, or the text of its items.
    if (name === "spawn_agent")
      return firstLine(
        or(inp.message, Array.isArray(inp.items) ? inp.items.find((x) => isDict(x) && x.text)?.text : "", ""),
        60,
      );
    if (name === "request_user_input")
      return firstLine(Array.isArray(inp.questions) && isDict(inp.questions[0]) ? inp.questions[0].question : "", 60);
    if (name === "Skill") return typeof inp.skill === "string" ? inp.skill : "";
    if (name === "WebFetch") return firstLine(inp.url, 70);
    if (name === "WebSearch") return firstLine(inp.query, 70);
    // Codex's web search: what it searched for, else the page it opened or
    // what it looked for in one.
    if (name === "web_search")
      return firstLine(or(inp.query, Array.isArray(inp.queries) ? inp.queries[0] : "", inp.pattern, inp.url, ""), 70);
    // Any other tool, an MCP server's among them: the first of the arguments
    // that commonly say what a call acts on.
    for (const key of DETAIL_KEYS) {
      const v = inp[key];
      if (typeof v === "string" && v) return firstLine(v, 60);
    }
    return "";
  }

  /** What each plugin keeps of a call, by plugin, or null. */
  function pluginFields(name: string, inp: unknown) {
    let got: Record<string, unknown> | null = null;
    for (const p of plugins) {
      const f = p.callFields?.(name, inp);
      if (f != null) (got ??= {})[p.NAME] = f;
    }
    return got;
  }

  return { toolLabel, detailOf, pluginFields };
}

/** The shell command a call ran: a Bash call's, Codex's exec_command's, or
 * the argument vector of a command Codex's exec tool ran, its script where
 * a shell was given one; null for any other call. */
export function shellOf(name: string | null, input: unknown): string | null {
  if (name !== "Bash" && name !== "exec_command") return null;
  const inp = (input !== null && typeof input === "object" ? input : {}) as Record<string, unknown>;
  if (typeof inp.command === "string") return inp.command;
  if (typeof inp.cmd === "string") return inp.cmd;
  const argv = Array.isArray(inp.cmd) ? inp.cmd : Array.isArray(inp.command) ? inp.command : null;
  if (!argv?.every((a) => typeof a === "string")) return null;
  const i = argv.findIndex((a) => a === "-c" || a === "-lc");
  return i >= 0 && i + 1 < argv.length ? argv[i + 1] : argv.join(" ");
}
