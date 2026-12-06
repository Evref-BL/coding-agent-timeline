// Codex's reader: each thread is a rollout, one JSON line an item of its
// history, <home>/sessions/YYYY/MM/DD/rollout-<time>-<id>.jsonl, most
// compressed with zstd (.jsonl.zst), and archived ones in
// <home>/archived_sessions/. A long thread spans several rollouts, each
// repeating a few lines of the one before by ordinal. A subagent is a thread
// of its own, which names its parent; so does a fork. The records are read
// into the shapes of lib/sources.ts.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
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
import { compareStrings, isDict, lstrip } from "../text.ts";
import type { Dict } from "../text.ts";
import { timeOf } from "../time.ts";

/** Where Codex keeps its threads. */
const home = (): string => process.env.CODEX_HOME || path.join(os.homedir(), ".codex");

const ROLLOUT = /^rollout-.*\.jsonl(\.zst)?$/;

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

/** A thread found: its rollouts, in the order they continue each other. */
interface Thread {
  meta: Meta;
  pages: string[];
}

// The threads found, by the locator of their first rollout: what a source
// is read from.
const threads = new Map<string, Thread>();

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
    cwd: str(p.cwd) ?? "",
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
  const byId = new Map<string, { meta: Meta; files: string[] }>();
  for (const file of [...rollouts(path.join(root, "sessions")), ...rollouts(path.join(root, "archived_sessions"))]) {
    const meta = metaOf(file);
    if (!meta) continue;
    const t = byId.get(meta.id);
    if (t) t.files.push(file);
    else byId.set(meta.id, { meta, files: [file] });
  }
  const sources = new Map<string, SessionSource>();
  const subagentsOf = new Map<string, SubagentSource[]>();
  for (const { meta, files } of byId.values()) {
    // Pages in the order they were written: their names start with their time.
    files.sort((a, b) => compareStrings(baseName(a), baseName(b)));
    const locator = files[0];
    threads.set(locator, { meta, pages: files });
    if (meta.spawnedBy && byId.has(meta.spawnedBy)) {
      const list = subagentsOf.get(meta.spawnedBy) ?? [];
      list.push({ id: meta.id, locator, run: null });
      subagentsOf.set(meta.spawnedBy, list);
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
  return [...sources.values()].sort((a, b) => b.updated - a.updated || compareStrings(a.id, b.id));
}

/** A found thread's first line, read again where discovery did not run. */
function threadOf(source: SessionSource | SubagentSource): Thread | null {
  const known = threads.get(source.locator);
  if (known) return known;
  const meta = metaOf(source.locator);
  if (!meta) return null;
  const t = { meta, pages: [source.locator] };
  threads.set(source.locator, t);
  return t;
}

const within = (dir: string, d: string) => {
  const rel = path.relative(d, dir);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
};

/** A thread's project: the name of the folder it started in. */
const projectName = (cwd: string) => (cwd ? baseName(cwd.replace(/[/\\]+$/, "")) : "");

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

/** The threads' names, as Codex's index of them gives the last. */
function titles(root = home()): Map<string, string> {
  const out = new Map<string, { name: string; at: number }>();
  let text: string;
  try {
    text = fs.readFileSync(path.join(root, "session_index.jsonl"), "utf8");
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
  return new Map([...out].map(([k, v]) => [k, v.name]));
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

/** A user message's kind, and its text as that kind reads it. */
function classify(text: string): [MessageKind, string] {
  const s = lstrip(text);
  if (s.startsWith("<subagent_notification")) return ["notification", s];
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
 * tool's namespace before its name. */
const toolName = (name: unknown, ns: unknown): string | null => {
  const n = str(name);
  if (!n) return null;
  const space = str(ns);
  return !space ? n : space.endsWith("__") ? space + n : `${space}__${n}`;
};

/** Seconds of a Codex duration, `{secs, nanos}`, or of milliseconds. */
const secondsOf = (d: unknown): number | null =>
  isDict(d) && typeof d.secs === "number"
    ? d.secs + (typeof d.nanos === "number" ? d.nanos / 1e9 : 0)
    : typeof d === "number" && Number.isFinite(d)
      ? d / 1000
      : null;

/** Whether a call's output says it failed: a shell's exit code, a patch's. */
function failedOutput(tool: string | null, output: unknown): boolean {
  const text = textOf(output);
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
        cwd: str(item.cwd),
        failed: failed || (typeof item.exit_code === "number" && item.exit_code !== 0),
      };
    case "FileChange":
      return { name: "apply_patch", input: { changes: item.changes }, cwd: null, failed };
    default:
      return null;
  }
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
  const i = line.indexOf(key, from);
  if (i < 0 || i > HEAD_BYTES) return ["", -1];
  const start = i + key.length,
    end = line.indexOf(34, start);
  return end < 0 ? ["", -1] : [line.toString("latin1", start, end), end];
}

/** A line's type, its payload's, and a message's role, read from its first
 * bytes without parsing it. */
function kindsOf(line: Buffer): [string, string, string] {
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
const FAILED_ITEM = [Buffer.from('"status":"failed"'), Buffer.from('"isError":true'), Buffer.from('"error":{')];

const CALL_KEY = Buffer.from('"call_id":"');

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
    const id = /"call_id":"([^"]+)"/.exec(head)?.[1] ?? /"id":"([^"]+)"/.exec(head)?.[1] ?? null;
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

/** Notes in `into` the ids of the calls whose items, in a rollout's bytes,
 * say they failed: found by those words, then read. */
function failedItems(buf: Buffer, into: Set<string>): void {
  const lines = new Set<number>();
  for (const needle of FAILED_ITEM)
    for (let at = buf.indexOf(needle); at >= 0; at = buf.indexOf(needle, at + needle.length))
      lines.add(buf.lastIndexOf(10, at) + 1);
  for (const start of lines) {
    let end = buf.indexOf(10, start);
    if (end < 0) end = buf.length;
    const line = buf.subarray(start, end);
    if (!line.includes('"item_completed"')) continue;
    try {
      const p = (JSON.parse(line.toString("utf8")) as Dict).payload;
      const item = isDict(p) && isDict(p.item) ? p.item : null;
      if (item && typeof item.id === "string" && nestedCall(item)?.failed) into.add(item.id);
    } catch {
      // Not JSON: its own read counts it.
    }
  }
}

/** Each line of a buffer, with its number from 1. */
function eachLine(buf: Buffer, fn: (line: Buffer, n: number) => void): void {
  for (let at = 0, n = 1; at < buf.length; n++) {
    let end = buf.indexOf(10, at);
    if (end < 0) end = buf.length;
    let to = end;
    if (to > at && buf[to - 1] === 13) to--;
    if (to > at) fn(buf.subarray(at, to), n);
    at = end + 1;
  }
}

export function errorReason(e: unknown): string {
  const err = e as NodeJS.ErrnoException;
  return err.code ? `${err.code}: ${err.message}` : (err.message ?? String(e));
}

/** Reads the threads given, each with its subagents' after it. Codex's forks
 * and subagents copy no line of another thread's, so a thread reads the same
 * alone as with any other. */
function read(
  sources: SessionSource[],
  onRecord: (record: SourceRecord) => void,
  select: LineSelection = () => true,
): ReadResult {
  const sessions = new Map<string, Session>();
  const coverage: Coverage[] = [];
  const names = titles();
  for (const src of [...sources].sort((a, b) => (a.created ?? a.updated) - (b.created ?? b.updated))) {
    const own = threadOf(src);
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
      title: names.get(src.id) ?? null,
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
      if (agent && thread) {
        const open = turnsAt.filter((x) => x.t <= thread.meta.t).at(-1);
        turn = open ? open.id : null;
      }
      let cwd = thread?.meta.cwd || null;
      let model: string | null = null;
      // Whether the turn's prompt was given: a message after it reached the
      // agent within the turn.
      let prompted = false;
      // The calls' tools, by their ids; the ids of the calls that failed, as
      // the items Codex keeps of them say; and of the model's calls, whose
      // items repeat them.
      const tools = new Map<string, string | null>();
      const failed = new Set<string>();
      const modelCalls = new Set<string>();
      let lastOrdinal = -1;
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
          cov.error = errorReason(e);
          continue;
        }
        const choice = select(part.locator);
        const wants = (line: Buffer, holds: LineHolds | null) =>
          holds === null || choice === true ? true : choice === false ? false : choice(line, holds);
        // The items that say a model's call failed come after or before its
        // output: they are found once a result is read.
        let failedRead = false;
        const failedCall = (id: string) => {
          if (!failedRead) failedItems(buf, failed);
          failedRead = true;
          return failed.has(id);
        };
        // A call's line in this rollout, by its id: its tool, which its
        // result names, and whether an item of that id repeats it.
        // The calls of this rollout, by their ids, with their tools: read
        // from their bytes once a result or an item needs them, which a
        // read may leave unparsed.
        let index: Map<string, string | null> | null = null;
        const calls = () => (index ??= callsIn(buf));
        const toolOf = (id: string) => (tools.has(id) ? tools.get(id)! : (calls().get(id) ?? null));
        const isModelCall = (id: string) => modelCalls.has(id) || calls().has(id);
        eachLine(buf, (line, n) => {
          cov.lines = n;
          const kinds = kindsOf(line);
          const [type, ptype] = kinds;
          const holds = holdsOf(kinds);
          if (!KNOWN_LINES.has(type)) return void unknown(type || "?");
          if (type === "event_msg" && ptype !== "task_started" && ptype !== "item_completed") {
            // A turn's end is the session's latest activity.
            if (!agent && (ptype === "task_complete" || ptype === "turn_aborted")) {
              const t = timeOf(valueAt(line, TIME_KEY, 0)[0]);
              if (t !== null && s.end !== null) s.end = Math.max(s.end, t);
            }
            unread(ptype);
            return;
          }
          if (type === "token_count" || type === "world_state" || ptype === "reasoning")
            return void unread(ptype || type);
          if (!wants(line, holds)) {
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
          const t = timeOf(o.timestamp);
          if (t === null) {
            cov.untimed++;
            return;
          }
          const p = isDict(o.payload) ? o.payload : {};
          const ordinal = typeof o.ordinal === "number" ? o.ordinal : null;
          // A line a page wrote again, after the one before.
          const copied = ordinal !== null && ordinal <= lastOrdinal;
          if (ordinal !== null && ordinal > lastOrdinal) lastOrdinal = ordinal;
          if (!copied && !agent) {
            if (s.folder === null) s.folder = path.dirname(page);
            s.start = s.start === null ? t : Math.min(s.start, t);
            s.end = s.end === null ? t : Math.max(s.end, t);
          }
          const base = { session: src.id, agent, t, locator: page, line: n, copied };
          const ownId = (id: unknown) => str(id) ?? (ordinal !== null ? `o${ordinal}` : null);
          switch (type) {
            case "session_meta":
              if (!agent && str(p.cli_version)) s.version = str(p.cli_version);
              return;
            case "turn_context":
              if (str(p.cwd)) {
                cwd = str(p.cwd);
                if (!agent) s.cwds.add(cwd!);
              }
              model = str(p.model) ?? model;
              return;
            case "compacted":
              onRecord({
                ...base,
                type: "compaction",
                id: ownId(p.compaction_response_id),
                manual: false,
                tokensBefore: 0,
              });
              if (str(p.message))
                onRecord({
                  ...base,
                  type: "message",
                  id: ownId(null),
                  role: "user",
                  kind: "summary",
                  text: p.message as string,
                  turn,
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
                fast: false,
                turn,
              });
              return;
            }
            case "event_msg": {
              if (ptype === "task_started") {
                const id = str(p.turn_id);
                if (!id || agent) return;
                if (!copied) {
                  turn = id;
                  prompted = false;
                  turnsAt.push({ t, id });
                  onRecord({ ...base, type: "turn", id, inferred: false, prompt: null });
                }
                return;
              }
              // item_completed: a call the exec tool made itself, with its
              // result; one of the model's calls only says whether it failed.
              const item = isDict(p.item) ? p.item : null;
              const id = item ? str(item.id) : null;
              const call = item ? nestedCall(item) : null;
              if (!item || !id || !call || isModelCall(id)) return;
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
                turn,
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
                content: item.result ?? item.error ?? item.aggregated_output ?? null,
                turn,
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
                  turn,
                  queued: false,
                  response: str(p.id),
                  cwd,
                  branch: null,
                });
                return;
              }
              let [kind, said] = role === "developer" ? (["context", text] as [MessageKind, string]) : classify(text);
              if (agent && kind === "human") kind = "task";
              const queued = !agent && kind === "human" && prompted;
              if (!agent && kind === "human") prompted = true;
              onRecord({
                ...base,
                type: "message",
                id: ownId(p.id),
                role: "user",
                kind,
                text: said,
                turn,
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
              const id = str(p.call_id) ?? str(p.id);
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
                modelCalls.add(id);
              }
              const at =
                name === "exec_command" && isDict(input) && typeof input.workdir === "string" && input.workdir
                  ? path.resolve(cwd ?? "", input.workdir)
                  : cwd;
              onRecord({ ...base, type: "call", id, name, input, message: null, turn, cwd: at, branch: null });
              return;
            }
            case "function_call_output":
            case "custom_tool_call_output":
            case "tool_search_output": {
              const id = str(p.call_id);
              const tool = id ? toolOf(id) : null;
              const content = p.output ?? p.tools ?? null;
              onRecord({
                ...base,
                type: "result",
                call: id,
                tool,
                outcome: (id && failedCall(id)) || failedOutput(tool, content) ? "error" : "ok",
                content,
                turn,
                subagent: null,
                run: null,
              });
              return;
            }
            default:
              unread(ptype || "response_item");
          }
        });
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
  discover,
  mayHaveStartedIn,
  mayBelongTo,
  projectOf,
  current,
  read,
  lineCalls,
  bytes,
};
