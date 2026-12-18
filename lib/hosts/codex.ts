// Codex's reader: each thread is a rollout, one JSON line an item of its
// history, <home>/sessions/YYYY/MM/DD/rollout-<time>-<id>.jsonl, most
// compressed with zstd (.jsonl.zst), and archived ones in
// <home>/archived_sessions/. A long thread spans several rollouts, each
// repeating a few lines of the one before by ordinal. A subagent is a thread
// of its own, which names its parent; so does a fork, whose rollout starts
// with its parent's lines copied. The records are read into the shapes of
// lib/sources.ts.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import zlib from "node:zlib";
import { baseName } from "../calls.ts";
import { textOf } from "../failures.ts";
import type {
  Coverage,
  LineCalls,
  LineHolds,
  LineSelection,
  MessageKind,
  ReadResult,
  Session,
  SessionSource,
  SourceReader,
  SourceRecord,
  SubagentSource,
} from "../sources.ts";
import { COUNTED } from "../sources.ts";
import { compareStrings, isDict, lstrip } from "../text.ts";
import type { Dict } from "../text.ts";
import { timeOf } from "../time.ts";

/** Where Codex keeps its threads. */
const home = (): string => process.env.CODEX_HOME || path.join(os.homedir(), ".codex");

const ROLLOUT = /^rollout-.*\.jsonl(\.zst)?$/;
// The thread a rollout is of, as its name ends.
const ROLLOUT_ID = /-([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.jsonl(?:\.zst)?$/i;

/** What a rollout's first line, its session_meta, says of its thread. */
interface Meta {
  id: string;
  t: number;
  cwd: string;
  version: string | null;
  client: string | null;
  /** The thread it is a subagent of, and the one it was forked from. */
  spawnedBy: string | null;
  forkedFrom: string | null;
  /** The subagent's name, as Codex calls it. */
  nickname: string | null;
}

/** Who wrote a thread's records: its session, and its subagent there, empty
 * for the session's own agent. */
interface Owner {
  session: string;
  agent: string;
}

/** A thread found: its rollouts, in the order they continue each other; who
 * wrote it; and the Codex home it was found in. */
interface Thread {
  meta: Meta;
  pages: string[];
  owner: Owner;
  root: string;
}

// The threads found, by the locator of their first rollout, what a source is
// read from; and those locators by the threads' ids.
const threads = new Map<string, Thread>();
const threadIds = new Map<string, string>();
// The threads found that others were forked from, by their ids.
const forkParents = new Set<string>();

/** A rollout's bytes as Codex wrote its lines: decompressed where it is
 * compressed, only as far as the first `head` bytes of the file where given. */
function bytesOfFile(file: string, head?: number): Buffer {
  let buf: Buffer;
  if (head === undefined) buf = fs.readFileSync(file);
  else {
    const fd = fs.openSync(file, "r");
    try {
      const b = Buffer.allocUnsafe(head);
      buf = b.subarray(0, fs.readSync(fd, b, 0, head, 0));
    } finally {
      fs.closeSync(fd);
    }
  }
  if (!file.endsWith(".zst")) return buf;
  // A part of a compressed file decompresses as far as it goes.
  return zlib.zstdDecompressSync(buf, head === undefined ? {} : { finishFlush: zlib.constants.ZSTD_e_flush });
}

/** A thread's bytes, its rollouts' in order; `head`, of its first only. */
function bytes(locator: string, head?: number): Buffer {
  const pages = threads.get(locator)?.pages ?? [locator];
  if (head !== undefined) return bytesOfFile(pages[0], head);
  return pages.length === 1 ? bytesOfFile(pages[0]) : Buffer.concat(pages.map((p) => bytesOfFile(p)));
}

const str = (v: unknown) => (typeof v === "string" && v ? v : null);
/** The thread a call that starts a subagent started, which its output names:
 * null for another call, or an output that names none. */
function spawned(tool: string | null, output: unknown): string | null {
  if (!tool || !/(?:^|\W)spawn_agent$/.test(tool) || typeof output !== "string") return null;
  try {
    const o: unknown = JSON.parse(output);
    return isDict(o) ? str(o.agent_id) : null;
  } catch {
    return null;
  }
}
/** A folder as Codex wrote it: a path, or a file: URL in older versions;
 * null for none, or one that is no absolute path. */
function folder(v: unknown): string | null {
  let f = str(v);
  if (f?.startsWith("file:"))
    try {
      f = fileURLToPath(f);
    } catch {
      return null;
    }
  return f && path.isAbsolute(f) ? f : null;
}

/** What a rollout's first line says of its thread; null where it says none. */
function metaOf(file: string): Meta | null {
  let line: string;
  try {
    const b = bytesOfFile(file, 1 << 18);
    const nl = b.indexOf(10);
    line = b.subarray(0, nl < 0 ? b.length : nl).toString("utf8");
  } catch {
    return null;
  }
  let o: unknown;
  try {
    o = JSON.parse(line);
  } catch {
    return null;
  }
  if (!isDict(o) || o.type !== "session_meta" || !isDict(o.payload)) return null;
  const p = o.payload;
  const id = str(p.id);
  const t = timeOf(p.timestamp) ?? timeOf(o.timestamp);
  if (!id || t === null) return null;
  const spawn = isDict(p.source) && isDict(p.source.subagent) ? p.source.subagent : null;
  const thread = spawn && isDict(spawn.thread_spawn) ? spawn.thread_spawn : null;
  return {
    id,
    t,
    cwd: folder(p.cwd) ?? "",
    version: str(p.cli_version),
    client: str(p.originator) ?? str(p.source),
    spawnedBy: str(thread?.parent_thread_id) ?? (spawn ? str(p.parent_thread_id) : null),
    forkedFrom: str(p.forked_from_id),
    nickname: str(thread?.agent_nickname) ?? str(p.agent_nickname),
  };
}

/** The rollouts under `dir`, at any depth. */
function rollouts(dir: string, into: string[] = []): string[] {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return into;
  }
  for (const e of entries) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) rollouts(p, into);
    else if (ROLLOUT.test(e.name)) into.push(p);
  }
  return into;
}

const mtime = (file: string) => {
  try {
    return fs.statSync(file).mtimeMs / 1000;
  } catch {
    return 0;
  }
};

const FORMAT_NAME = "codex-rollout-jsonl";

/** The threads under `root`, the last changed first: a subagent's thread is
 * its parent's subagent where its parent is found, and a session of its own
 * where not. */
function discover(root = home()): SessionSource[] {
  // What an earlier discovery found under it, which may be gone.
  for (const [locator, thread] of threads)
    if (thread.root === root) {
      threads.delete(locator);
      copiesFound.delete(locator);
      marksKept.delete(locator);
      if (threadIds.get(thread.meta.id) === locator) threadIds.delete(thread.meta.id);
    }
  // A rollout whose first line cannot be read is its thread's still, by its
  // name, for its read to say so.
  const pagesOf = new Map<string, { file: string; meta: Meta | null }[]>();
  for (const file of [...rollouts(path.join(root, "sessions")), ...rollouts(path.join(root, "archived_sessions"))]) {
    const meta = metaOf(file);
    const id = meta?.id ?? ROLLOUT_ID.exec(baseName(file))?.[1];
    if (!id) continue;
    const list = pagesOf.get(id);
    if (list) list.push({ file, meta });
    else pagesOf.set(id, [{ file, meta }]);
  }
  // Pages in the order they were written, their names starting with their
  // time; a thread is what its first readable page says.
  const byId = new Map<string, { meta: Meta; files: string[] }>();
  for (const [id, list] of pagesOf) {
    list.sort((a, b) => compareStrings(baseName(a.file), baseName(b.file)));
    const meta = list.find((x) => x.meta)?.meta ?? {
      id,
      t: mtime(list[0].file),
      cwd: "",
      version: null,
      client: null,
      spawnedBy: null,
      forkedFrom: null,
      nickname: null,
    };
    byId.set(id, { meta, files: list.map((x) => x.file) });
  }
  // The session a subagent's thread is of: its parent's, up to a thread
  // that is no subagent found here.
  const sessionOf = (meta: Meta): string | null => {
    let up = meta.spawnedBy;
    for (let depth = 0; up && byId.has(up) && depth < 16; depth++) {
      const next = byId.get(up)!.meta.spawnedBy;
      if (!next || !byId.has(next)) return up;
      up = next;
    }
    return null;
  };
  const sources = new Map<string, SessionSource>();
  const subagentsOf = new Map<string, SubagentSource[]>();
  for (const { meta, files } of byId.values()) {
    const locator = files[0];
    const session = sessionOf(meta);
    threads.set(locator, {
      meta,
      pages: files,
      owner: session ? { session, agent: meta.id } : { session: meta.id, agent: "" },
      root,
    });
    threadIds.set(meta.id, locator);
    if (session) {
      const list = subagentsOf.get(session) ?? [];
      list.push({ id: meta.id, locator, run: null });
      subagentsOf.set(session, list);
      continue;
    }
    sources.set(meta.id, {
      host: "codex",
      id: meta.id,
      locator,
      folder: path.dirname(locator),
      updated: Math.max(...files.map(mtime)),
      created: meta.t,
      format: { name: FORMAT_NAME, version: meta.version },
      parent: meta.forkedFrom,
      subagents: [],
    });
  }
  for (const [id, list] of subagentsOf) {
    const s = sources.get(id);
    if (!s) continue;
    list.sort((a, b) => threads.get(a.locator)!.meta.t - threads.get(b.locator)!.meta.t || compareStrings(a.id, b.id));
    s.subagents = list;
    s.updated = Math.max(s.updated, ...list.flatMap((p) => threads.get(p.locator)!.pages.map(mtime)));
  }
  forkParents.clear();
  for (const t of threads.values()) if (t.meta.forkedFrom) forkParents.add(t.meta.forkedFrom);
  return [...sources.values()].sort((a, b) => b.updated - a.updated || compareStrings(a.id, b.id));
}

/** A found thread's first line, read again where discovery did not run. */
function threadOf(source: SessionSource | SubagentSource): Thread | null {
  const known = threads.get(source.locator);
  if (known) return known;
  const meta = metaOf(source.locator);
  if (!meta) return null;
  const t: Thread = {
    meta,
    pages: [source.locator],
    owner: meta.spawnedBy ? { session: meta.spawnedBy, agent: meta.id } : { session: meta.id, agent: "" },
    root: home(),
  };
  threads.set(source.locator, t);
  threadIds.set(meta.id, source.locator);
  return t;
}

const within = (dir: string, d: string) => {
  const rel = path.relative(d, dir);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
};

// A chat Codex's app started outside any project gets a folder of its own,
// named after its first words, in a folder of the day under the app's chats
// folder: ~/Documents/Codex/2026-12-09/what-screen-do-i-have. The app takes
// the chats folder as the chat's workspace.
const CHAT = /^(.*[/\\]Codex)[/\\]\d{4}-\d{2}-\d{2}[/\\][^/\\]+$/;

/** A thread's project: the name of the folder it started in, or for a chat
 * of Codex's app, of its chats folder. */
const projectName = (cwd: string) => {
  const dir = cwd.replace(/[/\\]+$/, "");
  return dir ? baseName(CHAT.exec(dir)?.[1] ?? dir) : "";
};

/** Whether a thread started in `dir` or under it, as its first line says. */
function mayHaveStartedIn(source: SessionSource, dir: string): boolean {
  const cwd = threadOf(source)?.meta.cwd;
  return !!cwd && within(path.resolve(cwd), path.resolve(dir));
}

function projectOf(source: SessionSource): string | null {
  const cwd = threadOf(source)?.meta.cwd;
  return cwd ? projectName(cwd) : null;
}

/** Whether a thread is of the project `project`, in any case. */
function mayBelongTo(source: SessionSource, project: string): boolean {
  return (projectOf(source) ?? "").toLowerCase() === project.toLowerCase();
}

// The threads' names last read, each home's while its index has not changed.
const named = new Map<string, { stamp: string; titles: Map<string, string> }>();

/** The threads' names, as Codex's index of them gives the last. */
function titles(root = home()): Map<string, string> {
  const out = new Map<string, { name: string; at: number }>();
  const file = path.join(root, "session_index.jsonl");
  let text: string, stamp: string;
  try {
    const st = fs.statSync(file);
    stamp = `${st.size} ${st.mtimeMs} ${st.ino}`;
    const had = named.get(root);
    if (had?.stamp === stamp) return had.titles;
    text = fs.readFileSync(file, "utf8");
  } catch {
    return new Map();
  }
  for (const line of text.split("\n")) {
    let o: unknown;
    try {
      o = JSON.parse(line);
    } catch {
      continue;
    }
    if (!isDict(o) || typeof o.id !== "string" || typeof o.thread_name !== "string" || !o.thread_name) continue;
    const at = timeOf(o.updated_at) ?? 0;
    const had = out.get(o.id);
    if (!had || at >= had.at) out.set(o.id, { name: o.thread_name, at });
  }
  const found = new Map([...out].map(([k, v]) => [k, v.name]));
  named.set(root, { stamp, titles: found });
  return found;
}

// --- Reading -----------------------------------------------------------------

// What Codex puts in a user message for the agent to read, not typed, by how
// the message starts; and its notices.
const CONTEXT_LEADS = [
  "<environment_context",
  "<user_instructions",
  "# AGENTS.md",
  "<skill",
  "<permissions",
  "<collaboration_mode",
  "<external_",
  "<heartbeat",
  "# Files mentioned",
  "# Selected",
  "# Context from my IDE",
];
const REQUEST = "## My request for Codex:";

/** What a notice of a subagent's end says: its state, and what it answered,
 * from the JSON Codex writes in it; else its text. */
function notice(s: string): string {
  const inner = s.replace(/^<subagent_notification>|<\/subagent_notification>\s*$/g, "").trim();
  try {
    const o: unknown = JSON.parse(inner);
    const status = isDict(o) ? o.status : null;
    if (typeof status === "string") return `Subagent ${status}`;
    if (isDict(status)) {
      const [state, said] = Object.entries(status)[0] ?? [];
      if (state) return `Subagent ${state}${typeof said === "string" && said.trim() ? `: ${said.trim()}` : ""}`;
    }
  } catch {}
  return inner;
}

/** A user message's kind, and its text as that kind reads it. */
function classify(text: string): [MessageKind, string] {
  const s = lstrip(text);
  if (s.startsWith("<subagent_notification")) return ["notification", notice(s)];
  if (s.startsWith("<turn_aborted")) return ["interruption", s];
  // An IDE's context before the person's words, which a heading opens.
  const at = s.indexOf(REQUEST);
  if (at >= 0 && s.startsWith("#")) return ["human", lstrip(s.slice(at + REQUEST.length))];
  if (CONTEXT_LEADS.some((lead) => s.startsWith(lead))) return ["context", text];
  return ["human", s];
}

/** A message's text: its parts' texts, `[image]` for images alone. */
function textOfContent(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  const texts: string[] = [];
  let images = 0;
  for (const c of content) {
    if (!isDict(c)) continue;
    if (typeof c.text === "string") texts.push(c.text);
    else if (c.type === "input_image" || c.type === "image") images++;
  }
  return texts.length ? texts.join("\n") : images ? "[image]" : "";
}

/** A call's tool, as a Claude Code tool of an MCP server is named: an MCP
 * tool's namespace before its name. Codex's own tools are named alone,
 * whatever namespace it puts them in. */
const toolName = (name: unknown, ns: unknown): string | null => {
  const n = str(name);
  if (!n) return null;
  const space = str(ns);
  return !space?.startsWith("mcp__") ? n : space.endsWith("__") ? space + n : `${space}__${n}`;
};

/** Seconds of a Codex duration, `{secs, nanos}`, or of milliseconds. */
const secondsOf = (d: unknown): number | null =>
  isDict(d) && typeof d.secs === "number"
    ? d.secs + (typeof d.nanos === "number" ? d.nanos / 1e9 : 0)
    : typeof d === "number" && Number.isFinite(d)
      ? d / 1000
      : null;

// How Codex starts the output of a call of a tool that failed, by the tool.
const FAILED_LEADS: Readonly<Record<string, readonly string[]>> = {
  exec_command: ["exec_command failed", "failed to "],
  write_stdin: ["write_stdin failed"],
  apply_patch: ["apply_patch verification failed"],
  exec: ["Script failed"],
  wait: ["Script failed"],
};

/** Whether a call's output says it failed: Codex's words for a call that
 * could not run or was aborted, a shell's exit code, a patch's. */
function failedOutput(tool: string | null, output: unknown): boolean {
  const text = textOf(output);
  const lead = lstrip(text);
  if (lead.startsWith("aborted by")) return true;
  if (tool && FAILED_LEADS[tool]?.some((l) => lead.startsWith(l))) return true;
  if (tool === "exec_command" || tool === "write_stdin") {
    const m = /Process exited with code (-?\d+)/.exec(text);
    return m !== null && m[1] !== "0";
  }
  if (tool === "apply_patch") {
    const m = /^Exit code: (-?\d+)/m.exec(text) ?? /"exit_code":\s*(-?\d+)/.exec(text);
    return m !== null && m[1] !== "0";
  }
  return false;
}

/** The tools whose calls the exec tool makes itself, as items of its own:
 * each one's name, as the model would call it, its arguments, the folder it
 * ran in, and whether it failed. */
function nestedCall(item: Dict): { name: string; input: unknown; cwd: string | null; failed: boolean } | null {
  const failed =
    item.status === "failed" ||
    (item.error !== undefined && item.error !== null) ||
    (isDict(item.result) && item.result.isError === true);
  switch (item.type) {
    case "McpToolCall": {
      const server = str(item.server),
        tool = str(item.tool);
      if (!server || !tool) return null;
      return { name: `mcp__${server}__${tool}`, input: item.arguments, cwd: null, failed };
    }
    case "CommandExecution":
      return {
        name: "exec_command",
        input: { command: item.command, cwd: item.cwd },
        cwd: folder(item.cwd),
        failed: failed || (typeof item.exit_code === "number" && item.exit_code !== 0),
      };
    case "FileChange":
      return { name: "apply_patch", input: { changes: item.changes }, cwd: null, failed };
    default:
      return null;
  }
}

/** What a command the exec tool ran printed, after its exit code where it
 * is not 0, as Claude Code writes a shell's. */
function commandOutput(item: Dict): unknown {
  const out = item.aggregated_output;
  if (item.type !== "CommandExecution" || typeof item.exit_code !== "number" || item.exit_code === 0) return out;
  return `Exit code ${item.exit_code}` + (typeof out === "string" && out ? "\n" + out : "");
}

// The kinds of line read, and of event; the others are counted as unread
// where known, else as unknown.
const KNOWN_LINES: ReadonlySet<string> = new Set([
  "session_meta",
  "turn_context",
  "response_item",
  "event_msg",
  "compacted",
  "token_usage_record",
  "token_count",
  "world_state",
]);

const TIME_KEY = Buffer.from('"timestamp":"'),
  TYPE_KEY = Buffer.from('"type":"'),
  ROLE_KEY = Buffer.from('"role":"');
const HEAD_BYTES = 600;

/** The value of the key `key` that starts at or after `from` in the first
 * bytes of a line, and where it ends; "" and -1 where none does. */
function valueAt(line: Buffer, key: Buffer, from: number): [string, number] {
  const i = line.subarray(0, HEAD_BYTES + key.length).indexOf(key, from);
  if (i < 0) return ["", -1];
  const start = i + key.length,
    end = line.indexOf(34, start);
  return end < 0 ? ["", -1] : [line.toString("latin1", start, end), end];
}

/** A line's type, its payload's, and a message's role, read from its first
 * bytes without parsing it. */
type Kinds = [string, string, string];

function kindsOf(line: Buffer): Kinds {
  const [type, end] = valueAt(line, TYPE_KEY, 0);
  if (end < 0) return ["", "", ""];
  const [payload] = valueAt(line, TYPE_KEY, end);
  return [type, payload, payload === "message" ? valueAt(line, ROLE_KEY, end)[0] : ""];
}

/** What a line holds that a read can do without: an agent's response, a
 * call's result, or what the host attached; null for a line that places the
 * others, which is always read. */
function holdsOf([type, payload, role]: [string, string, string]): LineHolds | null {
  if (type === "session_meta" || type === "turn_context") return null;
  if (type === "event_msg") return payload === "task_started" ? null : "response";
  if (type === "response_item") {
    if (payload === "message") return role === "user" ? null : role === "developer" ? "attachment" : "response";
    if (payload.endsWith("_output")) return "result";
    return "response";
  }
  if (type === "compacted") return "attachment";
  return "response";
}

const NAME = /"name":"([^"]+)"/,
  NAMESPACE = /"namespace":"([^"]+)"/;
// What an item of a call that failed says: Codex writes it with every error.
const FAILED_ITEM = Buffer.from('"status":"failed"');

const CALL_KEY = Buffer.from('"call_id":"');
// What Codex writes of a call the user stopped, and after how long.
const ABORTED_AFTER = /^aborted by \w+ after (\d+(?:\.\d+)?)s\b/;

/** When the model made the call `id`, as a rollout's bytes say: for a read
 * that leaves the call unparsed. */
function callTimeIn(buf: Buffer, id: string): number | undefined {
  const key = Buffer.from(`"call_id":${JSON.stringify(id)}`);
  for (let at = buf.indexOf(key); at >= 0; at = buf.indexOf(key, at + key.length)) {
    const start = buf.lastIndexOf(10, at) + 1;
    let end = buf.indexOf(10, at);
    if (end < 0) end = buf.length;
    const line = buf.subarray(start, end);
    const [type, ptype] = kindsOf(line);
    if (type === "response_item" && ptype.endsWith("_call")) return timeOf(valueAt(line, TIME_KEY, 0)[0]) ?? undefined;
  }
  return undefined;
}

/** The model's calls in a rollout's bytes, by their ids, with their tools. */
function callsIn(buf: Buffer): Map<string, string | null> {
  const out = new Map<string, string | null>();
  for (let at = buf.indexOf(CALL_KEY); at >= 0; at = buf.indexOf(CALL_KEY, at + CALL_KEY.length)) {
    const start = buf.lastIndexOf(10, at) + 1;
    let end = buf.indexOf(10, at);
    if (end < 0) end = buf.length;
    const line = buf.subarray(start, end);
    const [type, ptype] = kindsOf(line);
    if (type !== "response_item" || !ptype.endsWith("_call")) continue;
    const idEnd = buf.indexOf(34, at + CALL_KEY.length);
    const id = buf.toString("utf8", at + CALL_KEY.length, idEnd);
    if (out.has(id)) continue;
    const head = line.toString("utf8", 0, 4096);
    out.set(
      id,
      ptype === "web_search_call"
        ? "web_search"
        : ptype === "tool_search_call"
          ? "tool_search"
          : toolName(NAME.exec(head)?.[1], NAMESPACE.exec(head)?.[1]),
    );
  }
  return out;
}

const ITEM_ID = /"item":\{[^{}]*?"id":"([^"]+)"/,
  ITEM_TYPE = /"item":\{[^{}]*?"type":"([A-Za-z]+)"/,
  SERVER = /"server":"([^"]+)"/,
  TOOL = /"tool":"([^"]+)"/;

/** What a line's bytes say of its calls: the model's call, by its call_id
 * and tool; a call the exec tool made, which holds its result too; or the
 * output of a call, by its call_id. */
function lineCalls(line: Buffer, holds: LineHolds): LineCalls {
  const [type, ptype] = kindsOf(line);
  if (type === "response_item" && ptype.endsWith("_call")) {
    const head = line.toString("utf8", 0, 4096);
    // Codex writes a call's id after its arguments, whatever their length; a
    // call it gives no call_id, such as a web search, by its item's id, else
    // by its place in the thread, as the reader names it.
    const at = line.indexOf(CALL_KEY);
    const ordinal = ordinalOf(line);
    const id =
      at >= 0
        ? line.toString("utf8", at + CALL_KEY.length, line.indexOf(34, at + CALL_KEY.length))
        : (/"id":"([^"]+)"/.exec(head)?.[1] ?? (ordinal !== null ? `o${ordinal}` : null));
    const name =
      ptype === "web_search_call"
        ? "web_search"
        : ptype === "tool_search_call"
          ? "tool_search"
          : toolName(NAME.exec(head)?.[1], NAMESPACE.exec(head)?.[1]);
    return { calls: [{ id, name }], results: [] };
  }
  if (type === "response_item" && ptype.endsWith("_output")) {
    const id = /"call_id":"([^"]+)"/.exec(line.toString("utf8", 0, 4096))?.[1];
    return { calls: [], results: id ? [id] : [] };
  }
  if (holds === "response" && type === "event_msg" && ptype === "item_completed") {
    const head = line.toString("utf8", 0, 4096);
    const id = ITEM_ID.exec(head)?.[1] ?? null;
    const kind = ITEM_TYPE.exec(head)?.[1];
    const name =
      kind === "McpToolCall"
        ? SERVER.exec(head) && TOOL.exec(head)
          ? `mcp__${SERVER.exec(head)![1]}__${TOOL.exec(head)![1]}`
          : null
        : kind === "CommandExecution"
          ? "exec_command"
          : kind === "FileChange"
            ? "apply_patch"
            : undefined;
    if (name === undefined) return { calls: [], results: [] };
    return { calls: [{ id, name }], results: id ? [id] : [] };
  }
  return { calls: [], results: [] };
}

// How the id of a call the exec tool made starts; an item of any other
// repeats one of the model's calls, of the same id.
const NESTED = "exec-";
const NESTED_ID = Buffer.from(`"id":"${NESTED}`);

/** Whether an item's line is of a call the exec tool made, by its first bytes. */
const isNested = (line: Buffer) => line.subarray(0, HEAD_BYTES).includes(NESTED_ID);

// The items of calls, which may say a call failed.
const CALL_ITEMS: ReadonlySet<string> = new Set(["McpToolCall", "CommandExecution", "FileChange"]);

/** Notes in `into` the id of the call whose item a line is, where it says
 * the call failed: an item of a call, by its first bytes, found by those
 * words, then read. */
function noteFailed(line: Buffer, into: Set<string>): void {
  const [, end] = valueAt(line, TYPE_KEY, 0);
  const [, payload] = end < 0 ? ["", -1] : valueAt(line, TYPE_KEY, end);
  if (payload < 0 || !CALL_ITEMS.has(valueAt(line, TYPE_KEY, payload)[0])) return;
  if (!line.includes(FAILED_ITEM)) return;
  try {
    const p = (JSON.parse(line.toString("utf8")) as Dict).payload;
    const item = isDict(p) && isDict(p.item) ? p.item : null;
    if (item && typeof item.id === "string" && nestedCall(item)?.failed) into.add(item.id);
  } catch {
    // Not JSON: its own read counts it.
  }
}

/** Each line of a buffer, with its number from 1, until `fn` answers false. */
function eachLine(buf: Buffer, fn: (line: Buffer, n: number) => void | boolean): void {
  for (let at = 0, n = 1; at < buf.length; n++) {
    let end = buf.indexOf(10, at);
    if (end < 0) end = buf.length;
    let to = end;
    if (to > at && buf[to - 1] === 13) to--;
    if (to > at && fn(buf.subarray(at, to), n) === false) return;
    at = end + 1;
  }
}

const ORDINAL_KEY = Buffer.from('"ordinal":');

/** A line's ordinal, its place in its thread, read from its first bytes;
 * null where it has none. */
function ordinalOf(line: Buffer): number | null {
  const i = line.subarray(0, HEAD_BYTES).indexOf(ORDINAL_KEY);
  if (i < 0) return null;
  let n = 0,
    j = i + ORDINAL_KEY.length;
  const from = j;
  for (; j < line.length && line[j] >= 48 && line[j] <= 57; j++) n = n * 10 + line[j] - 48;
  return j > from ? n : null;
}

/** Where a line's bytes go on after the time it was written at; -1 where
 * it holds none. */
function afterTime(line: Buffer): number {
  const i = line.subarray(0, HEAD_BYTES).indexOf(TIME_KEY);
  if (i < 0) return -1;
  const end = line.indexOf(34, i + TIME_KEY.length);
  return end < 0 ? -1 : end + 1;
}

const ITEM_KEY = Buffer.from('"item":{'),
  ID_KEY = Buffer.from('"id":"');

/** What a fork's copy of a line keeps of it: the length and CRC of its bytes
 * past the time it was written at; for an item, whose thread and time of
 * completion Codex writes anew, and a file change's files in another order,
 * the length and the CRC of the item's id. Null for a line without a time. */
function markOf(line: Buffer, [type, ptype]: Kinds): [number, number] | null {
  const from = afterTime(line);
  if (from < 0) return null;
  if (type === "event_msg" && ptype === "item_completed") {
    const item = line.indexOf(ITEM_KEY, from);
    const id = item < 0 ? -1 : line.indexOf(ID_KEY, item);
    const end = id < 0 ? -1 : line.indexOf(34, id + ID_KEY.length);
    if (end >= 0) return [line.length - from, zlib.crc32(line.subarray(id, end))];
  }
  return [line.length - from, zlib.crc32(line.subarray(from))];
}

/** The marks of a thread's lines, by their ordinals, with when each was
 * written, which a fork's first lines are compared with; and when its
 * rollouts last changed as they were taken. */
interface Marks {
  length: number[];
  crc: number[];
  kind: number[];
  t: (number | null)[];
  changed: number;
}

const changedOf = (thread: Thread) => Math.max(0, ...thread.pages.map(mtime));
const newMarks = (thread: Thread): Marks => ({ length: [], crc: [], kind: [], t: [], changed: changedOf(thread) });

// A line's kind, its type, its payload's and a message's role, as a number.
const KINDS = new Map<string, number>();
const kindOf = (kinds: Kinds) => {
  const k = kinds.join("/");
  let n = KINDS.get(k);
  if (n === undefined) KINDS.set(k, (n = KINDS.size));
  return n;
};

function keepMark(marks: Marks, line: Buffer, ordinal: number, kinds: Kinds): void {
  const m = markOf(line, kinds);
  if (!m) return;
  marks.length[ordinal] = m[0];
  marks.crc[ordinal] = m[1];
  marks.kind[ordinal] = kindOf(kinds);
  marks.t[ordinal] = timeOf(valueAt(line, TIME_KEY, 0)[0]);
}

// The marks of the threads forked from, by locator, taken as each is read.
const marksKept = new Map<string, Marks>();

/** A thread's marks, taken from its rollouts. */
function marksOf(thread: Thread): Marks {
  const marks = newMarks(thread);
  let last = -1;
  for (const page of thread.pages) {
    let buf: Buffer;
    try {
      buf = bytesOfFile(page);
    } catch {
      break;
    }
    eachLine(buf, (line) => {
      const o = ordinalOf(line);
      if (o === null || o <= last) return;
      last = o;
      keepMark(marks, line, o, kindsOf(line));
    });
  }
  marksKept.set(thread.pages[0], marks);
  return marks;
}

/** The thread a thread was forked from, where it is here. */
function parentOf(thread: Thread): Thread | null {
  const from = thread.meta.forkedFrom;
  const parent = from ? threads.get(threadIds.get(from) ?? "") : undefined;
  return parent && parent !== thread ? parent : null;
}

// How many lines in a row a fork may have written anew in what it copied.
const REWRITTEN = 16;

/**
 * What a fork copied of the thread it was forked from, which its rollout
 * starts with, found from its rollouts' bytes in order before they are read:
 * up to which ordinal, -1 for nothing; when the last line copied was first
 * written; and the thread copied. The copies run to the last line whose mark
 * is that of the line of its ordinal there. Codex writes some copied lines
 * anew, a prompt or a call's output: a line of the same kind as that line
 * is one, where a copied line comes after it.
 */
class Copies {
  until = -1;
  t: number | null = null;
  done = false;
  readonly from: Thread;
  private marks: Marks;
  private renewed = false;
  private last = -1;
  private rewritten = 0;

  constructor(from: Thread) {
    this.from = from;
    this.marks = marksKept.get(from.pages[0]) ?? marksOf(from);
  }

  /** When the line of `ordinal` was written in the thread copied. */
  writtenAt(ordinal: number): number | null {
    return this.marks.t[ordinal] ?? null;
  }

  /** Reads a rollout of the fork, the next in order, while it copies. */
  scan(buf: Buffer): void {
    if (this.done) return;
    eachLine(buf, (line) => {
      const o = ordinalOf(line);
      if (o === null || o <= this.last) return;
      this.last = o;
      const kinds = kindsOf(line);
      if (kinds[0] !== "session_meta") this.see(line, o, kinds);
      return !this.done;
    });
  }

  private see(line: Buffer, ordinal: number, kinds: Kinds): void {
    // A line past those marked, of a thread that went on since.
    if (ordinal >= this.marks.length.length && !this.renewed && changedOf(this.from) > this.marks.changed) {
      this.renewed = true;
      this.marks = marksOf(this.from);
    }
    const m = markOf(line, kinds);
    if (m && this.marks.length[ordinal] === m[0] && this.marks.crc[ordinal] === m[1]) {
      this.until = ordinal;
      this.t = this.marks.t[ordinal] ?? null;
      this.rewritten = 0;
    } else if (this.marks.kind[ordinal] !== kindOf(kinds) || ++this.rewritten > REWRITTEN) this.done = true;
  }
}

// The forks' copies, by the locator of their first rollout, once read: the
// lines a fork copied stay as they were.
const copiesFound = new Map<string, Copies>();

/** What a thread copied of the one it was forked from, as a read of it found
 * or read now; null where it is no fork, or the thread it was forked from is
 * not here. */
function copiesOf(thread: Thread, depth = 0): Copies | null {
  const parent = parentOf(thread);
  if (!parent || depth > 16) return null;
  const known = copiesFound.get(thread.pages[0]);
  if (known) return known;
  const copies = new Copies(parent);
  for (const page of thread.pages) {
    if (copies.done) break;
    try {
      copies.scan(bytesOfFile(page));
    } catch {
      break;
    }
  }
  copies.done = true;
  copiesFound.set(thread.pages[0], copies);
  return copies;
}

/** Who wrote a line a fork copied, by its ordinal: the thread it was forked
 * from, or, for a line that thread copied in turn, whoever wrote that. */
function writerOf(copies: Copies, ordinal: number, depth = 0): Owner {
  const up = depth < 16 ? copiesOf(copies.from, depth + 1) : null;
  return up && ordinal <= up.until ? writerOf(up, ordinal, depth + 1) : copies.from.owner;
}

/** When a line a fork copied was first written, by its ordinal: Codex
 * writes the copy at the time of the fork. */
function firstWritten(copies: Copies, ordinal: number, depth = 0): number | null {
  const up = depth < 16 ? copiesOf(copies.from, depth + 1) : null;
  return up && ordinal <= up.until ? firstWritten(up, ordinal, depth + 1) : copies.writtenAt(ordinal);
}

/** Why a file could not be read: its error's code, else its message. */
const reasonOf = (e: unknown) => (e as NodeJS.ErrnoException).code ?? (e as Error).message;

/** The order threads are read and handed on in: by creation, a fork after
 * the thread it was forked from. */
const order = (sources: SessionSource[]): SessionSource[] =>
  [...sources].sort((a, b) => (a.created ?? a.updated) - (b.created ?? b.updated));

/** Reads the threads given, each with its subagents' after it. The lines a
 * fork copied from the thread it was forked from are that thread's records,
 * copies, which a read that selects lines leaves out, the originals being
 * here; where that thread is not here, they cannot be told from the fork's
 * own. */
function read(
  sources: SessionSource[],
  onRecord: (record: SourceRecord) => void,
  select: LineSelection = () => true,
): ReadResult {
  const sessions = new Map<string, Session>();
  const coverage: Coverage[] = [];
  const names = new Map<string, Map<string, string>>();
  for (const src of order(sources)) {
    const own = threadOf(src);
    const root = own?.root ?? home();
    if (!names.has(root)) names.set(root, titles(root));
    const s: Session = {
      host: "codex",
      id: src.id,
      source: src,
      folder: null,
      project: projectName(own?.meta.cwd ?? ""),
      start: null,
      end: null,
      cwd: own?.meta.cwd || null,
      cwds: new Set(own?.meta.cwd ? [own.meta.cwd] : []),
      client: own?.meta.client ?? null,
      version: null,
      title: names.get(root)!.get(src.id) ?? null,
      name: null,
      copiedTitle: null,
      copiedName: null,
      fork: own?.meta.forkedFrom ? { session: own.meta.forkedFrom, t: own.meta.t } : null,
    };
    sessions.set(src.id, s);
    // The session's turns, by when they opened: a subagent's records are in
    // the turn that was open when it started.
    const turnsAt: { t: number; id: string }[] = [];
    const parts: SubagentSource[] = [{ id: "", locator: src.locator, run: null }, ...src.subagents];
    for (const part of parts) {
      const thread = part.id ? threadOf(part) : own;
      const agent = part.id;
      let turn: string | null = null;
      // The turn of the records the thread copied, the last copied opened.
      let copyTurn: string | null = null;
      // What the thread copied of the one it was forked from, found as it is
      // read where no read found it before; and its lines' marks, kept for
      // its forks.
      const parent = thread ? parentOf(thread) : null;
      const copies = parent ? (copiesFound.get(thread!.pages[0]) ?? new Copies(parent)) : null;
      const marks = thread && forkParents.has(thread.meta.id) ? newMarks(thread) : null;
      if (agent && thread) {
        const open = turnsAt.filter((x) => x.t <= thread.meta.t).at(-1);
        turn = open ? open.id : null;
      }
      let cwd = thread?.meta.cwd || null;
      let model: string | null = null;
      // How hard the turn's model was asked to reason, as its context says.
      let effort: string | null = null;
      // Whether the turn's prompt was given: a message after it reached the
      // agent within the turn.
      let prompted = false;
      // The calls' tools, by their ids; and the ids of the calls that failed,
      // as the items Codex keeps of them say.
      const tools = new Map<string, string | null>();
      const failed = new Set<string>();
      // When each call started, for one the user stopped.
      const started = new Map<string, number>();
      let lastOrdinal = -1;
      // The thread's tokens so far, as its last count said; and whether Codex
      // recorded a request's usage yet, which it writes before its count:
      // until then, its counts say its requests.
      let total = -1,
        recorded = false;
      for (const page of thread?.pages ?? [part.locator]) {
        const cov: Coverage = {
          locator: page,
          session: src.id,
          agent,
          lines: 0,
          malformed: { count: 0, lines: [] },
          unread: {},
          unknown: {},
          untimed: 0,
          unwanted: 0,
          byLastChange: false,
          error: null,
        };
        coverage.push(cov);
        const unread = (what: string) => (cov.unread[what] = (cov.unread[what] ?? 0) + 1);
        const unknown = (what: string) => (cov.unknown[what] = (cov.unknown[what] ?? 0) + 1);
        let buf: Buffer;
        try {
          buf = bytesOfFile(page);
        } catch (e) {
          // A page that cannot be read is the thread's, read from its first.
          if (page !== part.locator) cov.locator = part.locator;
          cov.error = page === part.locator ? reasonOf(e) : `${baseName(page)}: ${reasonOf(e)}`;
          continue;
        }
        // What the fork copied, known before its records are.
        copies?.scan(buf);
        const choice = select(part.locator);
        const wants = (line: Buffer, holds: LineHolds | null) =>
          holds === null || choice === true ? true : choice === false ? false : choice(line, holds);
        // The calls of this rollout, by their ids, with their tools: read
        // from their bytes once a result or an item needs them, which a
        // read may leave unparsed.
        let index: Map<string, string | null> | null = null;
        const calls = () => (index ??= callsIn(buf));
        const toolOf = (id: string) => (tools.has(id) ? tools.get(id)! : (calls().get(id) ?? null));
        eachLine(buf, (line, n) => {
          cov.lines = n;
          const kinds = kindsOf(line);
          const [type, ptype] = kinds;
          if (type === "token_usage_record") recorded = true;
          const holds = holdsOf(kinds);
          const ordinal = ordinalOf(line);
          if (marks && ordinal !== null && ordinal > lastOrdinal && type !== "session_meta")
            keepMark(marks, line, ordinal, kinds);
          if (!KNOWN_LINES.has(type)) return void unknown(type || "?");
          // The item that says a model's call failed comes before its output,
          // which a read that may parse outputs may parse without it.
          if (choice !== false && type === "event_msg" && ptype === "item_completed" && !isNested(line))
            noteFailed(line, failed);
          // A line the fork copied from the thread it was forked from; or one
          // a page wrote again, after the one before.
          const forkCopy = copies !== null && ordinal !== null && ordinal <= copies.until && type !== "session_meta";
          const copied = forkCopy || (ordinal !== null && ordinal <= lastOrdinal);
          if (ordinal !== null && ordinal > lastOrdinal) lastOrdinal = ordinal;
          if (
            type === "event_msg" &&
            ptype !== "task_started" &&
            ptype !== "item_completed" &&
            !(ptype === "token_count" && !recorded)
          ) {
            // A turn's end is the session's latest activity.
            if (!copied && (ptype === "task_complete" || ptype === "turn_aborted")) {
              const t = timeOf(valueAt(line, TIME_KEY, 0)[0]);
              if (t !== null && s.end !== null) s.end = Math.max(s.end, t);
            }
            unread(ptype);
            return;
          }
          if (type === "token_count" || type === "world_state" || ptype === "reasoning")
            return void unread(ptype || type);
          // A read that selects lines leaves out a fork's copies: their
          // originals are read where they are.
          if (!wants(line, holds) || (forkCopy && typeof choice === "function" && ptype !== "task_started")) {
            cov.unwanted++;
            return;
          }
          let o: Dict;
          try {
            const v: unknown = JSON.parse(line.toString("utf8"));
            if (!isDict(v)) throw new Error("no object");
            o = v;
          } catch {
            cov.malformed.count++;
            if (cov.malformed.lines.length < 5) cov.malformed.lines.push(n);
            return;
          }
          // A copy is when its original was written.
          const t = (forkCopy ? firstWritten(copies, ordinal) : null) ?? timeOf(o.timestamp);
          if (t === null) {
            cov.untimed++;
            return;
          }
          const p = isDict(o.payload) ? o.payload : {};
          // A count of tokens is no activity: Codex writes one as a thread
          // is opened again.
          if (!copied && ptype !== "token_count") {
            if (s.folder === null && !agent) s.folder = path.dirname(page);
            s.start = s.start === null ? t : Math.min(s.start, t);
            s.end = s.end === null ? t : Math.max(s.end, t);
          }
          // Who wrote the record, and the turn it is in: a copy's are those of
          // the thread it was copied from.
          const by = forkCopy ? writerOf(copies, ordinal) : { session: src.id, agent };
          const inTurn = forkCopy ? copyTurn : turn;
          const base = { session: by.session, agent: by.agent, t, locator: page, line: n, copied };
          const ownId = (id: unknown) => str(id) ?? (ordinal !== null ? `o${ordinal}` : null);
          switch (type) {
            case "session_meta":
              if (!agent && str(p.cli_version)) s.version = str(p.cli_version);
              return;
            case "turn_context":
              if (folder(p.cwd)) {
                cwd = folder(p.cwd);
                // A fork's copies say where its parent worked.
                if (!agent && !forkCopy) s.cwds.add(cwd!);
              }
              model = str(p.model) ?? model;
              // Each turn's context is whole: one without an effort has none.
              effort = str(p.effort);
              return;
            case "compacted":
              onRecord({
                ...base,
                type: "compaction",
                id: ownId(p.compaction_response_id),
                manual: false,
                tokensBefore: 0,
                request: str(p.compaction_response_id),
              });
              if (str(p.message))
                onRecord({
                  ...base,
                  type: "message",
                  id: ownId(null),
                  role: "user",
                  kind: "summary",
                  text: p.message as string,
                  turn: inTurn,
                  queued: false,
                  response: null,
                  cwd,
                  branch: null,
                });
              return;
            case "token_usage_record": {
              const u = isDict(p.usage) ? p.usage : {};
              const n = (k: string) => (typeof u[k] === "number" && u[k] >= 0 ? Math.trunc(u[k]) : 0);
              const cacheRead = n("cached_input_tokens"),
                cacheWrite = n("cache_write_input_tokens");
              onRecord({
                ...base,
                type: "usage",
                response: str(p.response_id),
                scope: "response",
                model: str(p.model) ?? model,
                input: Math.max(0, n("input_tokens") - cacheRead - cacheWrite),
                output: n("output_tokens"),
                cacheRead,
                cacheWrite,
                cacheWrite1h: 0,
                webSearches: 0,
                reasoning: n("reasoning_output_tokens"),
                ...(effort && { effort }),
                fast: false,
                turn: inTurn,
              });
              return;
            }
            case "event_msg": {
              if (ptype === "token_count") {
                // A request, where the thread's total changed: the usage
                // of the last; none where it has no part, an estimate of
                // the context.
                const info = isDict(p.info) ? p.info : null;
                const sum = info && isDict(info.total_token_usage) ? info.total_token_usage.total_tokens : null;
                const u = info && isDict(info.last_token_usage) ? info.last_token_usage : null;
                if (typeof sum !== "number" || !u) return;
                const n = (k: string) => (typeof u[k] === "number" && u[k] >= 0 ? Math.trunc(u[k]) : 0);
                const was = total;
                total = sum;
                if (sum === was || n("input_tokens") + n("output_tokens") === 0) return;
                const cacheRead = n("cached_input_tokens"),
                  cacheWrite = n("cache_write_input_tokens");
                onRecord({
                  ...base,
                  type: "usage",
                  // Its thread's total names it, the same in a copy.
                  response: `${COUNTED}${by.session}/${by.agent}/${sum}`,
                  scope: "response",
                  model,
                  input: Math.max(0, n("input_tokens") - cacheRead - cacheWrite),
                  output: n("output_tokens"),
                  cacheRead,
                  cacheWrite,
                  cacheWrite1h: 0,
                  webSearches: 0,
                  reasoning: n("reasoning_output_tokens"),
                  ...(effort && { effort }),
                  fast: false,
                  turn: inTurn,
                });
                return;
              }
              if (ptype === "task_started") {
                const id = str(p.turn_id);
                if (!id) return;
                // A copied turn opens none: the fork's own records before its
                // first turn continue it.
                if (forkCopy) {
                  copyTurn = id;
                  if (!agent) turn = id;
                  return;
                }
                if (agent || copied) return;
                turn = id;
                prompted = false;
                turnsAt.push({ t, id });
                onRecord({ ...base, type: "turn", id, inferred: false, prompt: null });
                return;
              }
              // item_completed: a call the exec tool made itself, with its
              // result; one of the model's calls only says whether it failed.
              const item = isDict(p.item) ? p.item : null;
              const id = item ? str(item.id) : null;
              const call = item ? nestedCall(item) : null;
              if (!item || !id || !call || !id.startsWith(NESTED)) return;
              const done = typeof p.completed_at_ms === "number" ? p.completed_at_ms / 1000 : t;
              const took = secondsOf(item.duration);
              const started =
                typeof p.started_at_ms === "number" ? p.started_at_ms / 1000 : took !== null ? done - took : done;
              onRecord({
                ...base,
                t: started,
                type: "call",
                id,
                name: call.name,
                input: call.input,
                message: null,
                turn: inTurn,
                cwd: call.cwd ?? cwd,
                branch: null,
              });
              onRecord({
                ...base,
                t: done,
                type: "result",
                call: id,
                tool: call.name,
                outcome: call.failed ? "error" : "ok",
                content: item.result ?? item.error ?? commandOutput(item) ?? null,
                turn: inTurn,
                subagent: null,
                run: null,
              });
              return;
            }
          }
          // A response item: a message, a call or its output.
          switch (ptype) {
            case "message": {
              const text = textOfContent(p.content);
              const role = p.role;
              if (role === "assistant") {
                onRecord({
                  ...base,
                  type: "message",
                  id: ownId(p.id),
                  role: "agent",
                  kind: "text",
                  text,
                  turn: inTurn,
                  queued: false,
                  response: str(p.id),
                  cwd,
                  branch: null,
                });
                return;
              }
              let [kind, said] = role === "developer" ? (["context", text] as [MessageKind, string]) : classify(text);
              if (by.agent && kind === "human") kind = "task";
              const ownPrompt = !forkCopy && !agent && kind === "human";
              const queued = ownPrompt && prompted;
              if (ownPrompt) prompted = true;
              onRecord({
                ...base,
                type: "message",
                id: ownId(p.id),
                role: "user",
                kind,
                text: said,
                turn: inTurn,
                queued,
                response: null,
                cwd,
                branch: null,
              });
              return;
            }
            case "function_call":
            case "custom_tool_call":
            case "tool_search_call":
            case "web_search_call": {
              // A web search has no call_id, and none of Codex's records an
              // id of its own: its place in the thread names it.
              const id = str(p.call_id) ?? ownId(p.id) ?? `l${n}`;
              const name =
                ptype === "web_search_call"
                  ? "web_search"
                  : ptype === "tool_search_call"
                    ? "tool_search"
                    : toolName(p.name, p.namespace);
              let input: unknown = ptype === "custom_tool_call" ? p.input : (p.arguments ?? p.action ?? null);
              if (typeof input === "string" && ptype !== "custom_tool_call")
                try {
                  input = JSON.parse(input);
                } catch {
                  // Arguments as recorded.
                }
              if (id) {
                tools.set(id, name);
                started.set(id, t);
              }
              const at =
                name === "exec_command" && isDict(input) && typeof input.workdir === "string" && input.workdir
                  ? path.resolve(cwd ?? "", input.workdir)
                  : cwd;
              onRecord({ ...base, type: "call", id, name, input, message: null, turn: inTurn, cwd: at, branch: null });
              // A web search is answered in its own record, by its status.
              if (ptype === "web_search_call" && str(p.status) && p.status !== "in_progress")
                onRecord({
                  ...base,
                  type: "result",
                  call: id,
                  tool: name,
                  outcome: p.status === "completed" ? "ok" : "error",
                  content: null,
                  turn: inTurn,
                  subagent: null,
                  run: null,
                });
              return;
            }
            case "function_call_output":
            case "custom_tool_call_output":
            case "tool_search_output": {
              const id = str(p.call_id);
              const tool = id ? toolOf(id) : null;
              const content = p.output ?? p.tools ?? null;
              // A call the user stopped ended when it says, though its
              // output may be written hours later.
              const stopped = ABORTED_AFTER.exec(lstrip(textOf(content)));
              const from = id
                ? (started.get(id) ?? (stopped && !forkCopy ? callTimeIn(buf, id) : undefined))
                : undefined;
              const end = stopped && from !== undefined ? Math.min(t, from + Number(stopped[1])) : t;
              onRecord({
                ...base,
                t: end,
                type: "result",
                call: id,
                tool,
                outcome: (id && failed.has(id)) || failedOutput(tool, content) ? "error" : "ok",
                content,
                turn: inTurn,
                subagent: spawned(tool, content),
                run: null,
              });
              return;
            }
            default:
              unread(ptype || "response_item");
          }
        });
      }
      if (thread && marks) marksKept.set(thread.pages[0], marks);
      if (thread && copies) {
        copies.done = true;
        copiesFound.set(thread.pages[0], copies);
        if (!agent && s.fork && copies.t !== null) s.fork.t = copies.t;
      }
    }
  }
  return { sessions, coverage };
}

/** Codex names to the tools it runs no thread of theirs known here. */
const current = (): string | null => null;

export const codex: SourceReader = {
  host: "codex",
  label: "Codex",
  home,
  // Not its logs, caches and history, which it writes all the time.
  writes: () => [path.join(home(), "sessions")],
  discover,
  mayHaveStartedIn,
  mayBelongTo,
  projectOf,
  current,
  covers: () => ["turn", "message", "call", "result", "usage", "compaction"],
  order,
  // A thread written in several files is read from each.
  files: (source) => [source, ...source.subagents].flatMap((p) => threadOf(p)?.pages ?? [p.locator]),
  inputs: (source) => {
    const own = threadOf(source);
    // Who wrote the lines a fork copied: the thread it was forked from, or
    // one that thread was, as far as they are here.
    const files = new Set<string>();
    for (const part of [source, ...source.subagents])
      for (let t = threadOf(part), depth = 0; t && depth <= 16; depth++) {
        t = parentOf(t);
        for (const page of t?.pages ?? []) files.add(page);
      }
    return { files: [...files], values: [titles(own?.root ?? home()).get(source.id) ?? null] };
  },
  read,
  lineCalls,
  bytes,
};
