// Claude Code's reader: its sessions are transcripts, one JSON record a line,
// <projects>/<folder>/<session>.jsonl, and their subagents' beside them in
// <projects>/<folder>/<session>/. The records are read into the shapes of
// lib/sources.ts.
import fs from "node:fs";
import { StringDecoder } from "node:string_decoder";
import os from "node:os";
import path from "node:path";
import { baseName } from "../calls.ts";
import { textOf } from "../failures.ts";
import type {
  Coverage,
  HostChange,
  LineCalls,
  LineHolds,
  LineSelection,
  MessageKind,
  ReadOptions,
  ReadResult,
  Session,
  SessionSource,
  SourceFormat,
  SourceReader,
  SourceRecord,
  SubagentSource,
} from "../sources.ts";
import { told } from "../sources.ts";
import { Pattern, compareStrings, isDict, lstrip, or, show, strip, truthy } from "../text.ts";
import type { Dict } from "../text.ts";
import { timeOf } from "../time.ts";
import { compactionRequests, requestOf } from "../telemetry.ts";
import type { CountedRequest } from "../telemetry.ts";
import { ESTIMATED, TELEMETRY } from "../sources.ts";
import { FIVE_MINUTES, HOUR, estimate } from "./compaction.ts";
import type { Boundary, Prior } from "./compaction.ts";

const FORMAT: SourceFormat = { name: "claude-code-jsonl", version: null };

// What the host puts before a prompt for the agent to read, not typed.
const CONTEXT_BLOCK = new Pattern(
  String.raw`\s*<(system-reminder|artifact-view-context|ide_opened_file|ide_selection)\b[^>]*>.*?</\1>\s*`,
  "s",
);
const SUMMARY = new Pattern(String.raw`<summary>(.*?)</summary>`, "s");
const COMMAND_NAME = new Pattern(String.raw`<command-name>(.*?)</command-name>`, "s");
const COMMAND_ARGS = new Pattern(String.raw`<command-args>(.*?)</command-args>`, "s");
const BASH_INPUT = new Pattern(String.raw`<bash-input>(.*?)</bash-input>`, "s");
const ANY_TAG = new Pattern(String.raw`<[^>]+>`);
const PASTED = new Pattern(String.raw`</?pasted_content\b[^>]*>`);
const TAG_START = new Pattern(String.raw`<[A-Za-z]`);

/** Who a record says sent it: its origin's kind, where it has one. */
const originOf = (o: Dict) => (isDict(o.origin) ? o.origin.kind : null);

/** Whether a user's record is the host's, for the agent to read: marked meta,
 * and from no other session or agent. */
const isContext = (o: Dict) => truthy(o.isMeta) && originOf(o) !== "peer" && originOf(o) !== "coordinator";

/** A user's message in the session's own transcript: its kind, and its text
 * as that kind reads it. */
export function classify(o: Dict, text: string): [MessageKind, string] {
  const okind = originOf(o);
  const turn = typeof o.turnOrigin === "string" ? o.turnOrigin : null;
  let s = lstrip(text);
  for (let m; (m = CONTEXT_BLOCK.match(s));) s = s.slice(m[0].length);
  if (!s) return ["context", text];
  if (okind === "coordinator") return ["task", s];
  if (truthy(o.isCompactSummary) || s.startsWith("This session is being continued")) return ["summary", s];
  if (s.startsWith("[Request interrupted by user")) return ["interruption", s];
  if (s.startsWith("<task-notification") || okind === "task-notification" || turn === "task_notification") {
    const m = SUMMARY.search(s);
    return ["notification", m ? m[1] : s];
  }
  if (okind === "peer" || turn === "peer") return ["peer", s];
  if (s.startsWith("<side-sessions-event")) return ["notification", strip(ANY_TAG.sub(" ", s))];
  // The host's other words, in the person's place.
  if (turn === "host_synthetic") return ["context", text];
  if (s.startsWith("<command-name>")) {
    const name = COMMAND_NAME.search(s),
      args = COMMAND_ARGS.search(s);
    return ["command", strip((name ? name[1] : "/?") + " " + (args ? args[1] : ""))];
  }
  if (s.startsWith("<bash-input>")) {
    const m = BASH_INPUT.search(s);
    return ["shell", m ? m[1] : ""];
  }
  if (s.startsWith("<pasted_content")) return ["human", strip(PASTED.sub("", s))];
  // What a command printed, and the host's other tags; but the person's own
  // words where the host says so.
  if (TAG_START.match(s)) return [okind === "human" ? "human" : "output", s];
  return ["human", s];
}

/** A user's message in a subagent's transcript: what the agent that runs it
 * told it, a notification of its background work, or the host's. Its text
 * stays as recorded. */
function classifySide(o: Dict, text: string): MessageKind {
  if (originOf(o) === "coordinator") return "task";
  const s = lstrip(text);
  if (originOf(o) === "task-notification" || s.startsWith("<task-notification")) return "notification";
  if (truthy(o.isMeta)) return "context";
  if (truthy(o.isCompactSummary) || s.startsWith("This session is being continued")) return "summary";
  if (s.startsWith("[Request interrupted by user")) return "interruption";
  return "task";
}

/** A session's project, as Claude Code's folders name it: the name of the
 * folder it started in, or else the end of the host's folder's name. */
const projectName = (dirname: string, cwd: string) =>
  cwd ? baseName(cwd.replace(/\/+$/, "")) : dirname.split("-").at(-1)!;

const visible = (dir: string): fs.Dirent[] => {
  try {
    return fs.readdirSync(dir, { withFileTypes: true }).filter((e) => !e.name.startsWith("."));
  } catch {
    return [];
  }
};

const isDir = (p: string) => {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
};

/** Where Claude Code keeps its sessions' folders. */
export function projectsDir(): string {
  return path.join(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), ".claude"), "projects");
}

/** A session's subagents' transcripts, agent-<id>.jsonl at any depth under
 * its folder: a workflow's are in workflows/<run>/, beside its journal,
 * which is no agent's. */
function subagents(dir: string): SubagentSource[] {
  const out: SubagentSource[] = [];
  const walk = (d: string, run: string | null) => {
    for (const e of visible(d)) {
      const p = path.join(d, e.name);
      if (e.isDirectory() || (e.isSymbolicLink() && isDir(p))) walk(p, baseName(d) === "workflows" ? e.name : run);
      else if (e.name.startsWith("agent-") && e.name.endsWith(".jsonl"))
        out.push({ id: e.name.slice(0, -".jsonl".length), locator: p, run });
    }
  };
  if (isDir(dir)) walk(dir, null);
  return out.sort((a, b) => compareStrings(a.locator, b.locator));
}

/** The session whose transcript is <projects>/<folder>/<name>, without its
 * subagents; null for one that is no file, or gone since it was listed. */
function sourceOf(projects: string, folder: string, name: string): SessionSource | null {
  const locator = path.join(projects, folder, name);
  let st: fs.Stats;
  try {
    st = fs.statSync(locator);
  } catch {
    return null;
  }
  if (!st.isFile()) return null;
  return {
    host: "claude",
    id: name.slice(0, -".jsonl".length),
    locator,
    folder,
    updated: st.mtimeMs / 1000,
    created: st.birthtimeMs > 0 ? st.birthtimeMs / 1000 : null,
    format: FORMAT,
    parent: null,
    subagents: [],
  };
}

const withSubagents = (s: SessionSource): SessionSource => ({
  ...s,
  subagents: subagents(path.join(path.dirname(s.locator), s.id)),
});

/** The sessions' own transcripts, <projects>/<folder>/<session>.jsonl, the
 * last changed first, with their subagents'. */
function discover(projects = projectsDir()): SessionSource[] {
  const out: SessionSource[] = [];
  for (const d of visible(projects)) {
    if (!isDir(path.join(projects, d.name))) continue;
    for (const f of visible(path.join(projects, d.name))) {
      if (!f.name.endsWith(".jsonl")) continue;
      const s = sourceOf(projects, d.name, f.name);
      if (s) out.push(withSubagents(s));
    }
  }
  return out.sort((a, b) => b.updated - a.updated);
}

/** The longest name Claude Code gives a folder whole: a longer one it cuts
 * there, and ends with a dash and a hash of the whole. */
const FOLDER_CUT = 200;

/** The name Claude Code gives the folder of the sessions started in `dir`,
 * before it cuts it: each character but ASCII letters and digits a dash. */
const folderName = (dir: string) => dir.replace(/[^a-zA-Z0-9]/g, "-");

/** Whether a session may have started in `dir`, or a folder under it: its
 * folder is named after the one it started in, which a folder under `dir`
 * extends after a dash, and so do others; a name cut extends the cut one.
 * A session moved to another folder is kept in that one's. */
function mayHaveStartedIn(source: SessionSource, dir: string): boolean {
  const head = folderName(dir).slice(0, FOLDER_CUT);
  return source.folder === head || source.folder.startsWith(head + "-");
}

/** Whether a session may be of the project `project`, in any ASCII case: its
 * folder's name ends with the project's, but a name cut, which may hold any,
 * and that of a session moved to another folder, which is that one's. */
function mayBelongTo(source: SessionSource, project: string): boolean {
  const name = folderName(project).toLowerCase(),
    folder = source.folder.toLowerCase();
  return folder.length > FOLDER_CUT || folder === name || folder.endsWith("-" + name);
}

/** A session's project, from the first record of its own that names its
 * folder: found as bytes, past the records a fork copied first, and read
 * from there, within a few megabytes; null where none is found so. */
function projectOf(source: SessionSource): string | null {
  const own = Buffer.from(`"sessionId":"${source.id}"`);
  let fd: number;
  try {
    fd = fs.openSync(source.locator, "r");
  } catch {
    return null;
  }
  try {
    const buf = Buffer.allocUnsafe(8 << 20);
    // The line of the first record of its own.
    let from = -1;
    for (let at = 0, n = 0; (n = fs.readSync(fd, buf, 0, buf.length, at)) > 0; at += n - own.length) {
      const i = buf.subarray(0, n).indexOf(own);
      if (i >= 0) {
        const nl = buf.lastIndexOf(10, i);
        from = nl >= 0 ? at + nl + 1 : at;
        break;
      }
      if (n < buf.length) break;
    }
    if (from < 0) return null;
    const text = new StringDecoder("utf8");
    let rest = "";
    for (let at = from, n = 0; at < from + (4 << 20) && (n = fs.readSync(fd, buf, 0, 1 << 16, at)) > 0; at += n) {
      const lines = (rest + text.write(buf.subarray(0, n))).split("\n");
      rest = lines.pop()!;
      for (const line of lines) {
        if (!line.includes(own.toString()) || !line.includes('"cwd":"')) continue;
        try {
          const o = JSON.parse(line) as Dict;
          if (typeof o.cwd === "string" && o.cwd && !truthy(o.isSidechain)) return projectName(source.folder, o.cwd);
        } catch {
          // A line cut, or not JSON: the next may tell.
        }
      }
    }
  } finally {
    fs.closeSync(fd);
  }
  return null;
}

/** The session this process runs in, where Claude Code runs it. */
const current = (): string | null => process.env.CLAUDE_CODE_SESSION_ID || null;

// The records Claude Code writes that the reader knows and leaves, as they
// hold the state of its interface and its processes rather than the
// session's work. Those of any other type it does not know.
const LEFT: ReadonlySet<unknown> = new Set([
  "ai-title",
  "artifact-autoreact-ledger",
  "artifact-comment-monitor",
  "atis-latch",
  "bridge-session",
  "cost-state",
  "data-flow-records",
  "denial-counts",
  "derived-from",
  "isolation-latch",
  "last-prompt",
  "mode",
  "permission-mode",
  "queue-operation",
  "relocated",
  "session-owner",
  "summary",
  "tools-used",
]);

// Records skipped unread, by how their line starts, which counts all the
// same: the requests sent to the API and the files' history.
const SKIPPED = [Buffer.from('{"type":"api-request'), Buffer.from('{"type":"file-history')];
const SKIPPED_NAMES = ["api-request", "file-history"];
/** The index in SKIPPED a selection's unwanted lines are counted at. */
const UNWANTED = -2;

// The lines a read can do without: an agent's response, a tool's result, and
// an attachment but a prompt sent while the agent works. The others place the
// rest: a prompt opens a turn, a title names the session. A line's first
// "type" key, which its few first keys put within its first bytes, tells
// them apart without reading on: a user's record writes its own type first,
// a response the type of the model's message it holds, `message`, and an
// attachment the type of what it attaches, after "attachment":{. A tool's
// result names its call just after. Anything else is read.
const TYPE = Buffer.from('"type":"'),
  ATTACHED = Buffer.from('"attachment":{'),
  TOOL_RESULT = Buffer.from('"tool_use_id"');
const NAMES = {
  user: Buffer.from("user"),
  message: Buffer.from("message"),
  assistant: Buffer.from("assistant"),
  attachment: Buffer.from("attachment"),
};
const QUEUED = Buffer.from("queued_command"),
  QUEUED_TYPE = Buffer.from('"type":"queued_command"');
// The call a result answers, which Claude Code writes before the message.
const CALL_KEY = Buffer.from('"tool_use_id":');
// The prompt a line is in, which Claude Code writes among its first keys.
const PROMPT_KEY = Buffer.from('"promptId":');
/** The tools whose calls start a subagent, with the task they give it. */
const SPAWNS: ReadonlySet<unknown> = new Set(["Agent", "Task"]);
/** The tools whose results name what their calls started: a subagent, or a
 * workflow run, whose agents are subagents. */
const STARTS: ReadonlySet<unknown> = new Set([...SPAWNS, "Workflow"]);
const HEAD = 2048,
  AFTER_TYPE = 1024;

// What a response's line says of its request, read from its bytes: Claude
// Code writes the message's model in its head, its usage after its content,
// and the record's time after the message.
const MODEL_KEY = Buffer.from('"model":"'),
  USAGE_KEY = Buffer.from('"usage":{'),
  STAMP_KEY = Buffer.from('"timestamp":"'),
  SIDECHAIN_KEY = Buffer.from('"isSidechain":true');

/** The time, model and usage of the response a line left unparsed holds;
 * null where its bytes do not say them. */
function requestIn(line: Buffer): { t: number; model: string; usage: Dict } | null {
  const m = line.indexOf(MODEL_KEY),
    u = line.lastIndexOf(USAGE_KEY),
    s = line.lastIndexOf(STAMP_KEY);
  if (m < 0 || u < 0 || s < 0) return null;
  const model = line.toString("utf8", m + MODEL_KEY.length, line.indexOf(34, m + MODEL_KEY.length));
  const t = timeOf(line.toString("latin1", s + STAMP_KEY.length, line.indexOf(34, s + STAMP_KEY.length)));
  // The usage object, to its closing brace; it holds no brace in a string.
  let depth = 0,
    end = -1;
  for (let i = u + USAGE_KEY.length - 1; i < line.length && end < 0; i++)
    if (line[i] === 123) depth++;
    else if (line[i] === 125 && --depth === 0) end = i + 1;
  if (t === null || end < 0) return null;
  try {
    const usage: unknown = JSON.parse(line.toString("utf8", u + USAGE_KEY.length - 1, end));
    return isDict(usage) ? { t, model, usage } : null;
  } catch {
    return null;
  }
}

/** What the line from a to b holds, where a read can do without it; null
 * where it is to be read. */
function optional(buf: Buffer, a: number, b: number): LineHolds | null {
  const at = buf.subarray(a, Math.min(b, a + HEAD)).indexOf(TYPE);
  if (at < 0) return null;
  const from = a + at + TYPE.length,
    end = buf.indexOf(34, from); // the closing quote
  if (end < 0 || end > b) return null;
  const is = (name: Buffer) => end - from === name.length && buf.compare(name, 0, name.length, from, end) === 0;
  if (is(NAMES.message) || is(NAMES.assistant)) return "response";
  if (is(NAMES.user)) return buf.subarray(end, Math.min(b, end + AFTER_TYPE)).includes(TOOL_RESULT) ? "result" : null;
  if (is(NAMES.attachment)) return buf.subarray(a, b).includes(QUEUED_TYPE) ? null : "attachment";
  const before = a + at - ATTACHED.length;
  return before >= a && buf.compare(ATTACHED, 0, ATTACHED.length, before, a + at) === 0 && !is(QUEUED)
    ? "attachment"
    : null;
}

// A response's calls, as Claude Code writes each: its type, id and name
// first, so that a response left unparsed still names the tools it called.
const TOOL_USE = Buffer.from('"type":"tool_use","id":"'),
  NAME_KEY = Buffer.from('","name":"');

/** The calls a response's line from a to b makes, by id, with the tool each
 * calls, read from its bytes. */
function callsIn(buf: Buffer, a: number, b: number, fn: (id: string, name: string) => void): void {
  const seg = buf.subarray(a, b);
  for (let at = seg.indexOf(TOOL_USE); at >= 0; at = seg.indexOf(TOOL_USE, at + 1)) {
    const from = at + TOOL_USE.length,
      end = seg.indexOf(34, from);
    if (end < 0 || seg.compare(NAME_KEY, 0, NAME_KEY.length, end, end + NAME_KEY.length) !== 0) continue;
    const named = end + NAME_KEY.length,
      last = seg.indexOf(34, named);
    if (last < 0) continue;
    fn(seg.toString("utf8", from, end), seg.toString("utf8", named, last));
  }
}

const ANY_TOOL_USE = Buffer.from('"type":"tool_use"'),
  RESULT_OF = Buffer.from('"tool_use_id":"');

/** What a line's bytes say of its calls: a response's tool_use blocks, by
 * id and tool, or one unnamed where a block is written in another order;
 * a result's calls, by the ids its tool_result blocks name. */
function lineCalls(line: Buffer, holds: LineHolds): LineCalls {
  const calls: LineCalls["calls"] = [];
  const results: string[] = [];
  if (holds === "response" && line.includes(ANY_TOOL_USE)) {
    callsIn(line, 0, line.length, (id, name) => calls.push({ id, name }));
    if (!calls.length) calls.push({ id: null, name: null });
  }
  if (holds === "result")
    for (let at = line.indexOf(RESULT_OF); at >= 0; at = line.indexOf(RESULT_OF, at + 1)) {
      const from = at + RESULT_OF.length,
        end = line.indexOf(34, from);
      if (end > from && end - from <= 200) results.push(line.toString("latin1", from, end));
    }
  return { calls, results };
}

/** Each line of a file, as read: on \n, \r\n or \r, invalid UTF-8 replaced;
 * null for a line skipped unread, with the index of the start it has in
 * SKIPPED, or UNWANTED for one `only` or `wants` leaves unparsed: `only`
 * looks at every line, `wants` at those a read can do without. Of a line
 * `wants` leaves, a response's calls are given to `called`, with the line,
 * and the line, once counted, to `left`, which may read what it needs of it.
 * `size` is the first buffer's, which grows to hold a longer line. Reads
 * from byte `from`, the start of a line, or only the lines that start at
 * `lines`, and answers where the last line that ended ends; `starts` takes
 * where each starts, before it. */
function eachLine(
  file: string,
  fn: (line: string | null, skipped: number) => void,
  {
    size = 8 << 20,
    only = null,
    wants = true,
    called = () => {},
    left = () => {},
    from: startAt = 0,
    lines,
    starts = () => {},
  }: {
    size?: number;
    only?: ((line: Buffer) => boolean) | null;
    wants?: boolean | ((line: Buffer, holds: LineHolds) => boolean);
    called?: (id: string, name: string, line: Buffer) => void;
    left?: (line: Buffer, holds: LineHolds) => void;
    from?: number;
    lines?: readonly number[];
    starts?: (at: number) => void;
  } = {},
): number {
  const fd = fs.openSync(file, "r");
  // Where the next bytes are read from.
  let at = startAt;
  let buf = Buffer.allocUnsafe(size),
    start = 0,
    end = 0,
    // Whether the data read holds a \r, looked for once rather than in each line.
    cr = true;
  const emit = (a: number, b: number, last: boolean) => {
    if (!cr) return line(a, b);
    if (!last && b > a && buf[b - 1] === 13) b--;
    const seg = buf.subarray(a, b);
    let at = seg.indexOf(13);
    if (at < 0) return line(a, b);
    let from = 0;
    while (at >= 0) {
      line(a + from, a + at);
      from = at + 1;
      at = seg.indexOf(13, from);
    }
    if (!last || a + from < b) line(a + from, b);
  };
  const line = (a: number, b: number) => {
    for (let i = 0; i < SKIPPED.length; i++) {
      const s = SKIPPED[i];
      if (b - a >= s.length && buf.compare(s, 0, s.length, a, a + s.length) === 0) return fn(null, i);
    }
    if (only !== null && !only(buf.subarray(a, b))) return fn(null, UNWANTED);
    if (wants !== true) {
      const holds = optional(buf, a, b),
        seg = buf.subarray(a, b);
      if (holds !== null && (wants === false || !wants(seg, holds))) {
        if (holds === "response") callsIn(buf, a, b, (id, name) => called(id, name, seg));
        fn(null, UNWANTED);
        return left(seg, holds);
      }
    }
    fn(buf.toString("utf8", a, b), -1);
  };
  try {
    for (const from of lines ?? []) {
      end = 0;
      for (;;) {
        if (end === buf.length) buf = Buffer.concat([buf, Buffer.allocUnsafe(buf.length)]);
        const n = fs.readSync(fd, buf, end, Math.min(buf.length - end, 64 << 10), from + end);
        const nl = n === 0 ? end : buf.subarray(0, end + n).indexOf(10, end);
        end += n;
        if (nl < 0) continue;
        cr = buf.subarray(0, nl).includes(13);
        starts(from);
        if (nl > 0 || n > 0) emit(0, nl, n === 0);
        break;
      }
    }
    if (lines) return 0;
    for (;;) {
      const data = buf.subarray(0, end);
      cr = data.includes(13, start);
      for (let nl = data.indexOf(10, start); nl >= 0; nl = data.indexOf(10, start)) {
        starts(at - end + start);
        emit(start, nl, false);
        start = nl + 1;
      }
      if (start > 0) {
        buf.copy(buf, 0, start, end);
        end -= start;
        start = 0;
      }
      if (end === buf.length) {
        const bigger = Buffer.allocUnsafe(buf.length * 2);
        buf.copy(bigger, 0, 0, end);
        buf = bigger;
      }
      const n = fs.readSync(fd, buf, end, buf.length - end, at);
      if (n === 0) {
        if (end > 0) {
          starts(at - end);
          emit(0, end, true);
        }
        return at - end;
      }
      end += n;
      at += n;
    }
  } finally {
    fs.closeSync(fd);
  }
}

/** Why an API request failed, as a code: its HTTP status, or the
 * connection's error code, such as ECONNRESET; "error" when it has neither. */
export function errorReason(e: unknown): string {
  if (!isDict(e)) return "error";
  if (typeof e.status === "number" && Number.isInteger(e.status) && e.status >= 100 && e.status < 600)
    return String(e.status);
  const code = isDict(e.connection) ? e.connection.code : undefined;
  return typeof code === "string" && /^[A-Za-z][A-Za-z0-9_]{0,39}$/.test(code) ? code : "error";
}

/** A count as the transcripts hold it: a whole number, 0 for anything else. */
const count = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.trunc(v) : 0);
const of = (v: unknown, key: string) => (isDict(v) ? count(v[key]) : 0);
/** A string as the transcripts hold it, or null for anything else or none. */
const str = (v: unknown) => (typeof v === "string" && v ? v : null);
/** An id as the transcripts hold it: a string, or what any other value that
 * says something reads as; null for none. */
const idOf = (v: unknown) => (typeof v === "string" ? v : truthy(v) ? show(v) : null);
const SUBAGENT_ID = /^[\w-]{1,80}$/;
/** The subagent a tool's result says its call started, and the workflow run. */
const subagentOf = (r: Dict) =>
  typeof r.agentId === "string" && SUBAGENT_ID.test(r.agentId) ? `agent-${r.agentId}` : null;
const runOf = (r: Dict) => (typeof r.runId === "string" && SUBAGENT_ID.test(r.runId) ? r.runId : null);
/** The kinds of message that open a turn where the host records none. */
const TURN_KINDS: ReadonlySet<MessageKind> = new Set(["human", "command", "shell", "peer", "notification", "task"]);
/** The records whose uuid is a message's: the session that wrote it first
 * owns it. */
const OWNED: ReadonlySet<unknown> = new Set(["user", "assistant", "attachment", "system"]);

/** The order sessions are read in: by creation, else last change, then path. */
const byCreation = (a: SessionSource, b: SessionSource) =>
  (a.created ?? a.updated) - (b.created ?? b.updated) || compareStrings(a.locator, b.locator);

const STOP = Symbol("stop");

/** A transcript's first record with a time, of those whose uuid is a
 * message's; null for none. */
function firstTimed(file: string): Dict | null {
  let first: Dict | null = null;
  try {
    eachLine(
      file,
      (line) => {
        if (line === null) return;
        let o: unknown;
        try {
          o = JSON.parse(line);
        } catch {
          return;
        }
        if (isDict(o) && OWNED.has(o.type) && truthy(o.timestamp) && timeOf(o.timestamp) !== null) {
          first = o;
          throw STOP;
        }
      },
      { size: 64 << 10 },
    );
  } catch (e) {
    if (e !== STOP) throw e;
  }
  return first;
}

const UUID_KEY = Buffer.from('"uuid":'),
  TIMED = Buffer.from('","timestamp":"'),
  SESSION_KEY = Buffer.from('"sessionId":');

/** Where the uuid of a line's record is, by the line's bytes: its first and
 * last index, null for a line that holds none, or "each" where they do not
 * tell it apart, and each uuid the line holds may be its. Claude Code writes
 * a record's uuid just before its time, after the message it holds but
 * before a tool's answer, which may hold uuids of its own: the record's is
 * the last one followed by a time. */
function uuidAt(line: Buffer): [number, number] | null | "each" {
  const last = line.lastIndexOf(UUID_KEY);
  if (last < 0) return null;
  const v = valueAt(line, UUID_KEY, last);
  return v !== null && line.subarray(v[1], v[1] + TIMED.length).equals(TIMED) ? v : "each";
}

/** The prompt a line is in, where it names one among its first or last
 * bytes. */
function promptOf(line: Buffer): string | null {
  for (const part of [line.subarray(0, HEAD), line.subarray(Math.max(HEAD, line.length - HEAD))]) {
    const k = part.indexOf(PROMPT_KEY),
      v = k < 0 ? null : valueAt(part, PROMPT_KEY, k);
    if (v !== null) return part.toString("latin1", ...v);
  }
  return null;
}

/** The string a key has at `at` in a line, by its first and last index;
 * null where it has none. */
function valueAt(line: Buffer, key: Buffer, at: number): [number, number] | null {
  const from = at + key.length + 1,
    to = line[from - 1] === 34 ? line.indexOf(34, from) : -1;
  return to < 0 ? null : [from, to];
}

/** Each string the key `key` has in a line, by its first and last index. */
function eachValue(line: Buffer, key: Buffer, fn: (from: number, to: number) => void): void {
  for (let at = line.indexOf(key); at >= 0; at = line.indexOf(key, at + 1)) {
    const v = valueAt(line, key, at);
    if (v !== null) fn(...v);
  }
}

/** Each uuid a transcript's records may have, read from its bytes. */
function uuidsIn(file: string, into: Set<string>): void {
  const add = (line: Buffer) => (from: number, to: number) => void into.add(line.toString("latin1", from, to));
  const only = (line: Buffer) => {
    const at = uuidAt(line);
    if (at === "each") eachValue(line, UUID_KEY, add(line));
    else if (at !== null) add(line)(...at);
    return false;
  };
  eachLine(file, () => {}, { only });
}

/** What a transcript holds, from byte `from` on, that another may hold too:
 * each uuid its records may have, and each session they name, as
 * `mayCopy` looks for them, with the lines that hold each. */
function keysOf(file: string, from = 0): { keys: Map<string, number[]>; to: number } {
  const keys = new Map<string, number[]>();
  let start = 0;
  const only = (line: Buffer) => {
    const add = (key: string) => {
      const had = keys.get(key);
      if (!had) keys.set(key, [start]);
      else if (had.at(-1) !== start) had.push(start);
    };
    const at = uuidAt(line);
    if (at === "each") eachValue(line, UUID_KEY, (a, b) => add(line.toString("latin1", a, b)));
    else if (at !== null) add(line.toString("latin1", ...at));
    const k = line.lastIndexOf(SESSION_KEY),
      named = k < 0 ? null : valueAt(line, SESSION_KEY, k);
    if (named !== null) add(`s:${line.toString("latin1", ...named)}`);
    return false;
  };
  const to = eachLine(file, () => {}, { only, from, starts: (at) => void (start = at) });
  return { keys, to };
}

/** The uuid-bearing records shared with siblings and any session they name. */
function copiedFrom(src: SessionSource, candidates: ReadonlyMap<string, SessionSource[]>): SessionSource[] {
  try {
    const uuids = new Set<string>();
    uuidsIn(src.locator, uuids);
    const parents = new Set([...uuids].flatMap((uuid) => candidates.get(uuid) ?? []));
    const head = firstTimed(src.locator);
    if (head && typeof head.sessionId === "string" && head.sessionId !== src.id) {
      const named = candidates.get(`session:${head.sessionId}`);
      for (const candidate of named ?? []) parents.add(candidate);
    }
    parents.delete(src);
    return [...parents];
  } catch {
    return [];
  }
}

/** Whether a line, by its bytes, may hold a record of the uuids `held` or of
 * those `owner` says a session of `ids` owns, or name a session of `ids`.
 * A record's sessionId is written after all it nests: the last in the line.
 * A uuid that is no string may be any. */
function mayCopy(line: Buffer, held: Set<string>, owner: (u: string) => string | undefined, ids: Set<string>): boolean {
  const holds = (from: number, to: number): boolean => {
    const u = line.toString("latin1", from, to),
      o = owner(u);
    return held.has(u) || (o !== undefined && ids.has(o));
  };
  const at = uuidAt(line);
  if (at === "each") {
    for (let k = line.indexOf(UUID_KEY); k >= 0; k = line.indexOf(UUID_KEY, k + 1)) {
      const v = valueAt(line, UUID_KEY, k);
      if (v === null || holds(...v)) return true;
    }
  } else if (at !== null && holds(...at)) return true;
  const sid = line.lastIndexOf(SESSION_KEY),
    named = sid < 0 ? null : valueAt(line, SESSION_KEY, sid);
  return named !== null && ids.has(line.toString("latin1", ...named));
}

/** The sessions a read of `sources` needs besides them: those in the same
 * folder whose records it copied, and their parents. */
function needed(sources: SessionSource[]): SessionSource[] {
  const wanted = new Set(sources.map((s) => s.locator));
  const out = new Map<string, SessionSource>();
  const others = new Map<string, SessionSource[]>();
  const candidatesByDir = new Map<string, Map<string, SessionSource[]>>();
  for (const src of sources) {
    const dir = path.dirname(src.locator);
    let siblings = others.get(dir);
    if (siblings === undefined) {
      siblings = [];
      for (const f of visible(dir)) {
        if (!f.name.endsWith(".jsonl") || wanted.has(path.join(dir, f.name))) continue;
        const s = sourceOf(path.dirname(dir), src.folder, f.name);
        if (s) siblings.push(s);
      }
      others.set(dir, siblings);
    }
    let candidates = candidatesByDir.get(dir);
    if (candidates === undefined) {
      candidates = new Map<string, SessionSource[]>();
      for (const sibling of siblings) {
        candidates.set(`session:${sibling.id}`, [sibling]);
        try {
          const head = firstTimed(sibling.locator);
          if (typeof head?.uuid === "string")
            candidates.set(head.uuid, [...(candidates.get(head.uuid) ?? []), sibling]);
        } catch {
          // One that cannot be read tells nothing of what it holds.
        }
      }
      candidatesByDir.set(dir, candidates);
    }
    const queue = copiedFrom(src, candidates);
    while (queue.length) {
      const parent = queue.pop()!;
      if (out.has(parent.locator)) continue;
      out.set(parent.locator, withSubagents(parent));
      queue.push(...copiedFrom(parent, candidates));
    }
  }
  return [...out.values()];
}

/** The order sessions are read and handed on in: by creation, with a named
 * parent before its fork, even when their files were created in another
 * order. */
function order(sources: SessionSource[]): SessionSource[] {
  const creationOrder = [...sources].sort(byCreation);
  const bySourceId = new Map(creationOrder.map((source) => [source.id, source]));
  const parentOf = new Map<string, SessionSource[]>();
  for (const source of creationOrder) {
    try {
      const head = firstTimed(source.locator);
      const parent =
        typeof head?.sessionId === "string" && head.sessionId !== source.id
          ? bySourceId.get(head.sessionId)
          : undefined;
      parentOf.set(source.locator, parent ? [parent] : []);
    } catch {
      parentOf.set(source.locator, []);
      // The transcript read below reports an unreadable file in its coverage.
    }
  }
  const ordered: SessionSource[] = [],
    visited = new Set<string>();
  const add = (source: SessionSource) => {
    if (visited.has(source.locator)) return;
    visited.add(source.locator);
    for (const parent of parentOf.get(source.locator)!) add(parent);
    ordered.push(source);
  };
  for (const source of creationOrder) add(source);
  return ordered;
}

/** Reads the sessions' transcripts, each session's own and then its
 * subagents', in their order. */
function read(
  sources: SessionSource[],
  onRecord: (record: SourceRecord) => void,
  select: LineSelection = () => true,
  { exact = true, sharing, lines }: ReadOptions = {},
): ReadResult {
  const wanted = new Set(sources.map((s) => s.locator));
  const seen = new Set(wanted);
  const others = exact ? (sharing ?? needed(sources)).filter((s) => !seen.has(s.locator) && seen.add(s.locator)) : [];
  const ordered = order([...sources, ...others]);
  const byId = new Map(ordered.map((s) => [s.id, s]));
  // What the files of each session read say of those they name, apart.
  let sessions = new Map<string, Session>();
  const views = new Map<string, Map<string, Session>>();
  const coverage: Coverage[] = [];
  // The session that wrote each uuid first, which owns it.
  const uuidOwner = new Map<unknown, string>();
  // A session read for another's sake is read only in the lines that may
  // hold a record the sessions given hold too, or name one of them: no other
  // line changes theirs.
  const held = new Set<string>(),
    ids = new Set(sources.map((s) => s.id));
  for (const s of others.length ? sources : [])
    for (const file of [s.locator, ...s.subagents.map((p) => p.locator)])
      try {
        uuidsIn(file, held);
      } catch {
        // Unreadable: its read says why.
      }
  const forOthers = (line: Buffer) => mayCopy(line, held, (u) => uuidOwner.get(u), ids);
  // The turns each session opened.
  const opened = new Map<string, Set<string>>();
  // The compactions' requests telemetry counts, read at the first
  // compaction; those taken, and the one each compaction took, by its id,
  // for its copies.
  let counted: Map<string, CountedRequest[]> | null = null;
  const taken = new Set<string>(),
    tookBy = new Map<string, CountedRequest | null>();
  const session = (sid: string) => {
    let s = sessions.get(sid);
    if (s === undefined) {
      sessions.set(
        sid,
        (s = {
          host: "claude",
          id: sid,
          source: byId.get(sid) ?? null,
          folder: null,
          project: "",
          start: null,
          end: null,
          cwd: null,
          cwds: new Set(),
          client: null,
          version: null,
          title: null,
          name: null,
          copiedTitle: null,
          copiedName: null,
          fork: null,
        }),
      );
    }
    return s;
  };

  for (const src of ordered) {
    const fileSid = src.id;
    views.set(src.locator, (sessions = new Map()));
    // A session read for another's sake hands on no record.
    const given = wanted.has(src.locator);
    const emit = given ? onRecord : () => {};
    // A fork starts its file with a copy of its parent's records, which keep
    // the parent's sessionId and uuids: each record belongs to the session
    // it names, and the last copied one before the fork's own is where it
    // forked.
    let lastForeign: { session: string; t: number } | null = null;
    // What started each subagent: the call, by the subagent's id, and the
    // turn of its result, which names it; the turn of each workflow run's,
    // by the run's id; and the task each Agent call gave, by the call's id.
    const spawned = new Map<string, { call: string | null; turn: string | null }>();
    const runs = new Map<string, string | null>();
    const tasks = new Map<string, { text: string; t: number }>();
    /** Notes the task a call gives the subagent it starts. */
    const noteTask = (x: Dict, t: number) => {
      const cid = idOf(x.id);
      if (cid === null || !SPAWNS.has(x.name) || !isDict(x.input) || tasks.has(cid)) return;
      const told = str(x.input.prompt);
      if (told) tasks.set(cid, { text: told, t });
    };
    /** Notes what a call started, by its result, in the call's turn. */
    const noteStarted = (r: Dict, call: string | null, turn: string | null) => {
      const subagent = subagentOf(r),
        run = runOf(r);
      if (run !== null && !runs.has(run)) runs.set(run, turn);
      if (subagent !== null && !spawned.has(subagent)) spawned.set(subagent, { call, turn });
    };
    const parts: SubagentSource[] = [{ id: "", locator: src.locator, run: null }, ...src.subagents];
    for (const part of parts) {
      const sidechainFile = part.id !== "";
      const locator = part.locator;
      const cov: Coverage = {
        locator,
        session: fileSid,
        agent: part.id,
        lines: 0,
        malformed: { count: 0, lines: [] },
        unread: {},
        unknown: {},
        untimed: 0,
        unwanted: 0,
        byLastChange: src.created === null,
        error: null,
      };
      if (given) coverage.push(cov);
      const unread = (what: string) => (cov.unread[what] = (cov.unread[what] ?? 0) + 1);
      const unknown = (what: string) => (cov.unknown[what] = (cov.unknown[what] ?? 0) + 1);
      // The turn this transcript's records are in: its own records', from
      // the call that started its subagent for a subagent's; and the turn of
      // the records it copied, which its own continue until they open one.
      let ownTurn: string | null = !sidechainFile
        ? null
        : part.run !== null
          ? (runs.get(part.run) ?? null)
          : (spawned.get(part.id)?.turn ?? null);
      let copyTurn: string | null = null;
      // Whether the read is of the file given whole, as a compaction's
      // request needs: the request before it tells its model and its cache.
      // A read that leaves responses unparsed still reads their usage.
      let whole = false;
      // Each agent's previous request in the file, by its id, whichever
      // session's record it is: a fork's file goes on from its parent's
      // copied records; and the compaction whose request waits for its
      // summary.
      const priors = new Map<string, Prior>();
      let waiting: {
        key: string;
        boundary: Boundary;
        base: { session: string; agent: string; t: number; locator: string; line: number; copied: boolean };
        response: string;
        turn: string | null;
      } | null = null;
      /** Hands on the request of the compaction that waits, its summary
       * `summary` characters long, unknown where null. */
      const notePrior = (agent: string, t: number, model: string | null, tok: Dict) => {
        // A message the host wrote itself, as <synthetic>, made no request.
        if (model?.startsWith("<")) return;
        const wrote = count(tok.cache_creation_input_tokens);
        priors.set(agent, {
          t,
          model,
          sent: count(tok.input_tokens) + count(tok.cache_read_input_tokens) + wrote,
          output: count(tok.output_tokens),
          ttl: wrote
            ? of(tok.cache_creation, "ephemeral_1h_input_tokens")
              ? HOUR
              : FIVE_MINUTES
            : (priors.get(agent)?.ttl ?? FIVE_MINUTES),
        });
      };
      const settle = (summary: number | null) => {
        if (!waiting) return;
        const w = waiting;
        waiting = null;
        const e = estimate(priors.get(w.key) ?? null, w.boundary, summary);
        emit({
          type: "usage",
          ...w.base,
          response: w.response,
          scope: "response",
          model: e.model,
          input: e.input,
          output: e.output,
          cacheRead: e.cacheRead,
          cacheWrite: e.cacheWrite,
          cacheWrite1h: 0,
          webSearches: 0,
          reasoning: 0,
          fast: false,
          turn: w.turn,
          estimated: true,
        });
      };
      // The tool each call read calls, and the turn it is in, by the call's
      // id, until its result. A response carries no turn of its own: its
      // calls are in the turn the transcript is in.
      const tools = new Map<string, string>();
      const callTurns = new Map<string, string | null>();
      /** Whether a record of a line left unparsed, whose earlier copies may
       * not have been read, is a copy: it names another session, holds a
       * uuid another wrote first, or was written `early`, before its
       * transcript was created. */
      const isCopy = (sid: string, owner: string | undefined, early: boolean) =>
        sid !== fileSid || owner !== undefined || early;
      // A second before the transcript was created, as its records write
      // their times, which compare as strings.
      const createdText = src.created === null ? null : new Date((src.created - 1) * 1000).toISOString();
      /** Whether a line left unparsed holds a copy, by its bytes. */
      const copiedLine = (bytes: Buffer) => {
        const k = bytes.lastIndexOf(SESSION_KEY),
          v = k < 0 ? null : valueAt(bytes, SESSION_KEY, k),
          at = uuidAt(bytes),
          uuid = Array.isArray(at) ? bytes.toString("latin1", ...at) : null,
          from = Array.isArray(at) ? at[1] + TIMED.length : -1;
        return isCopy(
          v === null ? fileSid : bytes.toString("latin1", ...v),
          uuid === null ? undefined : uuidOwner.get(uuid),
          from >= 0 && createdText !== null && bytes.toString("latin1", from, bytes.indexOf(34, from)) < createdText,
        );
      };
      /** Whether a tool's result left unparsed may open a turn: it is in a
       * prompt the session did not open, and is no copy. A turn opens at its
       * first record, whatever the selection. */
      const opens = (bytes: Buffer) => {
        const pid = promptOf(bytes);
        return pid !== null && !opened.get(fileSid)?.has(pid) && !copiedLine(bytes);
      };
      // Whether the response left unparsed calls a tool that starts a subagent.
      let spawning = false;
      const called = (cid: string, name: string, bytes: Buffer) => {
        tools.set(cid, name);
        if (!copiedLine(bytes)) callTurns.set(cid, ownTurn ?? copyTurn);
        spawning ||= SPAWNS.has(name);
      };
      /** The turn a result is in: its call's, where its call was read, else
       * the one the host names. A subagent's result names the turn its
       * session is in when it is written, which may have moved on since its
       * call; the session's own names its call's. A copy keeps the turn it
       * names. */
      const resultTurn = (call: string | null, named: string | null, copied = false) =>
        !copied && call !== null && callTurns.has(call) ? callTurns.get(call)! : named;
      /** Reads, of a line left unparsed, only what places others: the task
       * a call gives the subagent it starts, and what a result says its call
       * started, which the call's tool tells, by the call its head names. */
      const left = (bytes: Buffer, holds: LineHolds) => {
        if (whole && holds === "response") {
          const agent =
            part.id || (sidechainFile || bytes.subarray(0, HEAD).includes(SIDECHAIN_KEY) ? "sidechain" : "");
          if (waiting?.key === agent) settle(null);
          const r = requestIn(bytes);
          if (r) notePrior(agent, r.t, r.model || null, r.usage);
        }
        let needed = false;
        if (holds === "response") [needed, spawning] = [spawning, false];
        else if (holds === "result") {
          const head = bytes.subarray(0, HEAD),
            k = head.indexOf(CALL_KEY),
            v = k < 0 ? null : valueAt(head, CALL_KEY, k);
          needed = v !== null && STARTS.has(tools.get(head.toString("latin1", ...v)));
        }
        if (!needed) return;
        let o: unknown;
        try {
          o = JSON.parse(bytes.toString("utf8"));
        } catch {
          return;
        }
        if (!isDict(o) || !isDict(o.message) || !Array.isArray(o.message.content)) return;
        const t = truthy(o.timestamp) ? timeOf(o.timestamp) : null;
        if (t === null) return;
        const content = o.message.content.filter(isDict);
        if (o.type === "assistant") {
          for (const x of content) if (x.type === "tool_use") noteTask(x, t);
          return;
        }
        const u = o.uuid,
          owner = truthy(u) ? uuidOwner.get(u) : undefined,
          rsid = owner ?? (typeof o.sessionId === "string" && o.sessionId ? o.sessionId : fileSid),
          copied = isCopy(rsid, owner, src.created !== null && t < src.created - 1),
          named = str(o.promptId) ?? (copied ? copyTurn : (ownTurn ?? copyTurn)),
          r: Dict = isDict(o.toolUseResult) ? o.toolUseResult : {};
        for (const x of content)
          if (x.type === "tool_result") {
            const call = idOf(x.tool_use_id);
            noteStarted(r, call, resultTurn(call, named, copied));
          }
      };
      let line = 0;
      /** The turn a record is in, after the turn it opens: the promptId the
       * host gives it, else one it opens as a prompt to the session's agent,
       * else the turn the transcript is in. A copied record opens none. A
       * tool's result names a turn that needs not be the one the transcript
       * is in, as a call that ran in the background may answer in a later
       * turn: it moves the transcript to its turn only when it opens it. */
      const place = (
        o: Dict,
        rsid: string,
        agent: string,
        at: number,
        copied: boolean,
        opens: boolean,
        id: string | null,
        result = false,
      ): string | null => {
        const pid = str(o.promptId);
        const turn = pid ?? (opens ? id || `${path.basename(locator)}#${line}` : null);
        if (copied) return turn === null ? copyTurn : result ? turn : (copyTurn = turn);
        if (turn === null) return ownTurn ?? copyTurn;
        let seen = opened.get(rsid);
        if (seen === undefined) opened.set(rsid, (seen = new Set()));
        if (!result || !seen.has(turn)) ownTurn = turn;
        if (!seen.has(turn)) {
          seen.add(turn);
          emit({
            type: "turn",
            session: rsid,
            agent,
            t: at,
            locator,
            line,
            copied: false,
            id: turn,
            inferred: pid === null,
            prompt: pid,
          });
        }
        return turn;
      };
      /** Hands on the message record `o` holds, in its turn. */
      const message = (
        o: Dict,
        rsid: string,
        agent: string,
        at: number,
        copied: boolean,
        turn: string | null,
        role: "user" | "agent",
        kind: MessageKind,
        text: string,
        queued = false,
        response: string | null = null,
      ) =>
        emit({
          type: "message",
          session: rsid,
          agent,
          t: at,
          locator,
          line,
          copied,
          id: idOf(o.uuid),
          role,
          kind,
          text,
          turn,
          queued,
          response,
          cwd: str(o.cwd),
          branch: str(o.gitBranch),
        });
      const readLine = (text: string | null, skipped: number) => {
        line += 1;
        cov.lines += 1;
        if (text === null) {
          if (skipped === UNWANTED) cov.unwanted += 1;
          else unread(SKIPPED_NAMES[skipped]);
          return;
        }
        let o: unknown;
        try {
          o = JSON.parse(text);
        } catch {
          o = null;
        }
        if (!isDict(o)) {
          if (cov.malformed.count++ < 10) cov.malformed.lines.push(line);
          return;
        }
        const typ = o.type;
        // When it was written; a record whose time is no time is read as one
        // with none.
        const at = truthy(o.timestamp) ? timeOf(o.timestamp) : null;
        let rsid = typeof o.sessionId === "string" && o.sessionId ? o.sessionId : fileSid;
        // Some forks rewrite the copied records' sessionId but keep their
        // uuids, and a transcript may write its history again: the session
        // that wrote a uuid first owns it, and each record holding it after
        // is a copy.
        const u = o.uuid ?? null;
        let again = false;
        if (truthy(u) && OWNED.has(typ)) {
          const owner = uuidOwner.get(u);
          if (owner === undefined) uuidOwner.set(u, rsid);
          else [rsid, again] = [owner, true];
        }
        const own = rsid === fileSid;
        const id = idOf(u);
        const sideRec = sidechainFile || truthy(o.isSidechain);
        const agent = part.id || (sideRec ? "sidechain" : "");
        const copied = !own || again;
        if (typ === "attachment") {
          // A prompt sent while the agent works reaches it as an attachment
          // within the turn, never as a user record; so does a message the
          // agent running a subagent sends it.
          const a = o.attachment;
          if (!(isDict(a) && a.type === "queued_command" && (a.commandMode ?? "prompt") === "prompt")) {
            unread(`attachment:${isDict(a) ? String(a.type) : "?"}`);
            return;
          }
          if (at === null) return void (cov.untimed += 1);
          let words = textOf(a.prompt);
          if (!words && Array.isArray(a.prompt)) words = "[image]";
          let kind: MessageKind, said: string;
          if (sideRec) [kind, said] = [classifySide(a, words), words];
          else if (isContext(a)) [kind, said] = ["context", words];
          else [kind, said] = classify(a, words);
          message(o, rsid, agent, at, copied, place(o, rsid, agent, at, copied, false, id), "user", kind, said, true);
          return;
        }
        if (typ === "custom-title") {
          // A copied title is the parent's name when it was forked: the
          // transcript's, which copied it.
          if (own) session(rsid).title = str(o.customTitle);
          else session(fileSid).copiedTitle = str(o.customTitle);
          return;
        }
        if (typ === "agent-name") {
          if (sidechainFile) return void unread("agent-name");
          if (own) session(rsid).name = str(o.agentName);
          else session(fileSid).copiedName = str(o.agentName);
          return;
        }
        if (typ === "pr-link") {
          emit({ type: "link", session: rsid, agent, t: at, locator, line, copied, url: str(o.prUrl) });
          return;
        }
        if (typ === "fork-context-ref") {
          // A subagent forked from the session's agent: its history starts
          // with the session's, to the record this names, and its task is
          // the prompt of the call that started it, which its transcript
          // holds only there.
          if (!sidechainFile) return void unread(typ);
          const call = spawned.get(part.id)?.call;
          const task = call ? tasks.get(call) : undefined;
          if (task) message(o, fileSid, agent, task.t, false, ownTurn, "user", "task", task.text);
          return;
        }
        if (typ === "system") {
          // Numbers and codes only: a compaction's record also holds the
          // prompt and the messages it kept, an error's its message.
          if (at === null) return void (cov.untimed += 1);
          if (o.subtype === "compact_boundary") {
            const m: Dict = isDict(o.compactMetadata) ? o.compactMetadata : {};
            settle(null);
            // Its request, which the transcript does not count: telemetry's,
            // where it holds it; else estimated once its summary is read.
            const base = { session: rsid, agent, t: at, locator, line, copied };
            const boundary: Boundary = {
              t: at,
              before: count(m.preTokens),
              took: count(m.durationMs) / 1000,
              prepared: truthy(m.precomputed),
            };
            let exact: CountedRequest | null = null;
            if (whole) {
              if (id !== null && tookBy.has(id)) exact = tookBy.get(id)!;
              else {
                counted ??= compactionRequests();
                exact = requestOf(counted.get(rsid), boundary, taken);
                if (exact) taken.add(exact.request);
                if (id !== null) tookBy.set(id, exact);
              }
            }
            // One with no request before it in its file is not estimated:
            // nothing tells its model; a copy is where it was written.
            const request = !whole
              ? null
              : exact
                ? `${TELEMETRY}${exact.request}`
                : !priors.has(agent)
                  ? null
                  : `${ESTIMATED}${id ?? `${path.basename(locator)}#${line}`}`;
            const turn = copied ? copyTurn : (ownTurn ?? copyTurn);
            emit({
              type: "compaction",
              ...base,
              id,
              manual: m.trigger === "manual",
              tokensBefore: boundary.before,
              request,
            });
            if (exact)
              emit({
                type: "usage",
                ...base,
                t: exact.t,
                response: request!,
                scope: "response",
                model: exact.model,
                input: exact.input,
                output: exact.output,
                cacheRead: exact.cacheRead,
                cacheWrite: exact.cacheWrite,
                cacheWrite1h: exact.cacheWrite1h,
                webSearches: 0,
                reasoning: 0,
                fast: exact.fast,
                turn,
              });
            else if (request !== null) waiting = { key: agent, boundary, base, response: request, turn };
          } else if (o.subtype === "api_error") {
            emit({
              type: "api-error",
              session: rsid,
              agent,
              t: at,
              locator,
              line,
              copied,
              id,
              attempt: count(o.retryAttempt),
              retries: count(o.maxRetries),
              reason: errorReason(o.error),
            });
          } else unread(`system:${String(o.subtype)}`);
          return;
        }
        if (typ !== "user" && typ !== "assistant") return void (LEFT.has(typ) ? unread : unknown)(String(typ));
        if (at === null) return void (cov.untimed += 1);
        const t = at;
        if (!sidechainFile) {
          if (!own) lastForeign = { session: rsid, t };
          else if (lastForeign) {
            const s = session(fileSid);
            s.fork ??= lastForeign;
            lastForeign = null;
          }
        }
        const s = session(rsid);
        s.folder ??= src.folder;
        // A record read again tells nothing of its session that the first
        // read did not, and a copy's folder may be the copier's.
        s.start = s.start === null ? t : Math.min(s.start, t);
        s.end = s.end === null ? t : Math.max(s.end, t);
        if (!again) {
          if (typeof o.cwd === "string" && o.cwd && !sidechainFile) {
            s.cwd ??= o.cwd;
            s.cwds.add(o.cwd);
          }
          if (typeof o.entrypoint === "string" && o.entrypoint && !sidechainFile) s.client ??= o.entrypoint;
        }
        // Its version is its own records': a copy read later, in a fork's
        // transcript, may say the fork's.
        if (typeof o.version === "string" && o.version && !sidechainFile && own) s.version = o.version;
        const m = or(o.message, {}) as Dict;
        const content = m.content;
        if (typ === "assistant") {
          const turn = place(o, rsid, agent, t, copied, false, id);
          const response = idOf(or(m.id, o.requestId, o.uuid));
          const use = m.usage;
          if (waiting?.key === agent) settle(null);
          if (truthy(use)) {
            // A response is written once per content block, each with the
            // usage so far.
            const tok = use as Dict;
            notePrior(agent, t, str(m.model), tok);
            emit({
              type: "usage",
              session: rsid,
              agent,
              t,
              locator,
              line,
              copied,
              response,
              scope: "response-so-far",
              model: str(m.model),
              input: count(tok.input_tokens),
              output: count(tok.output_tokens),
              cacheRead: count(tok.cache_read_input_tokens),
              cacheWrite: count(tok.cache_creation_input_tokens),
              cacheWrite1h: of(tok.cache_creation, "ephemeral_1h_input_tokens"),
              webSearches: of(tok.server_tool_use, "web_search_requests"),
              reasoning: 0,
              fast: tok.speed === "fast",
              turn,
            });
          }
          // Its message, with or without text: its calls are its.
          const words = Array.isArray(content)
            ? content
                .filter((x) => isDict(x) && x.type === "text" && typeof x.text === "string" && strip(x.text))
                .map((x) => (x as Dict).text)
                .join("\n\n")
            : "";
          const kind = m.model === "<synthetic>" ? "host" : "text";
          message(o, rsid, agent, t, copied, turn, "agent", kind, strip(words), false, response);
          if (Array.isArray(content)) {
            for (const x of content) {
              if (!(isDict(x) && x.type === "tool_use")) continue;
              const cid = idOf(x.id),
                name = typeof x.name === "string" ? x.name : null;
              if (cid !== null && name !== null) tools.set(cid, name);
              if (cid !== null && !copied) callTurns.set(cid, turn);
              noteTask(x, t);
              emit({
                type: "call",
                session: rsid,
                agent,
                t,
                locator,
                line,
                copied,
                id: cid,
                name,
                input: x.input,
                message: id,
                turn,
                cwd: str(o.cwd),
                branch: str(o.gitBranch),
              });
            }
          }
          return;
        }
        // user
        if (Array.isArray(content) && content.some((x) => isDict(x) && x.type === "tool_result")) {
          const named = place(o, rsid, agent, t, copied, false, id, true);
          const r: Dict = isDict(o.toolUseResult) ? o.toolUseResult : {};
          const subagent = subagentOf(r),
            run = runOf(r);
          for (const x of content) {
            if (!(isDict(x) && x.type === "tool_result")) continue;
            const call = idOf(x.tool_use_id);
            const tool = call === null ? null : (tools.get(call) ?? null);
            const turn = resultTurn(call, named, copied);
            if (call !== null) {
              tools.delete(call);
              callTurns.delete(call);
            }
            noteStarted(r, call, turn);
            emit({
              type: "result",
              session: rsid,
              agent,
              t,
              locator,
              line,
              copied,
              call,
              outcome: truthy(x.is_error) ? "error" : "ok",
              content: x.content ?? null,
              tool,
              turn,
              subagent,
              run,
            });
          }
          return;
        }
        let words = textOf(content);
        if (sideRec) {
          // A prompt to a subagent: the one that starts it, and each sent to
          // it after.
          if (!words) return void unread("user:no-text");
          const turn = place(o, rsid, agent, t, copied, false, id);
          const kind = classifySide(o, words);
          if (kind === "summary" && waiting?.key === agent) settle(words.length);
          message(o, rsid, agent, t, copied, turn, "user", kind, words);
          return;
        }
        if (!words && Array.isArray(content) && content.some((x) => isDict(x) && x.type === "image")) words = "[image]";
        if (!words) return void unread("user:no-text");
        const [kind, said] = isContext(o) ? ["context" as const, words] : classify(o, words);
        if (kind === "summary" && waiting?.key === agent) settle(said.length);
        const turn = place(o, rsid, agent, t, copied, TURN_KINDS.has(kind), id);
        message(o, rsid, agent, t, copied, turn, "user", kind, said);
      };
      try {
        const wants = select(locator);
        whole = given;
        eachLine(
          locator,
          readLine,
          given
            ? {
                wants:
                  typeof wants === "function"
                    ? (line, holds) => wants(line, holds) || (holds === "result" && opens(line))
                    : wants,
                called,
                left,
              }
            : { only: forOthers, ...(lines && lines.get(locator) !== null && { lines: lines.get(locator) ?? [] }) },
        );
      } catch (e) {
        cov.error = (e as NodeJS.ErrnoException).code ?? (e as Error).message;
      }
      settle(null);
    }
  }
  for (const view of views.values())
    for (const s of view.values()) if (s.folder !== null) s.project = projectName(s.folder, s.cwd ?? "");
  const failed = new Set(coverage.filter((c) => c.error !== null).map((c) => c.locator));
  const asked = new Set(sources.map((src) => src.locator));
  const given = ordered
    .filter((src) => asked.has(src.locator))
    .map((src) => ({
      source: src,
      says: views.get(src.locator) ?? new Map<string, Session>(),
      partly: filesOf(src).some((f) => failed.has(f)),
    }));
  // Those whose records are copied here under another's id, by their own.
  const said = told(given);
  for (const src of others) for (const [id, s] of views.get(src.locator) ?? []) if (!said.has(id)) said.set(id, s);
  return { sessions: said, coverage, views };
}

/** The plugins installed and updated, from the host's registry, which keeps
 * each plugin's install and its last update only, and the version it has now. */
function changes(): HostChange[] {
  let o: unknown;
  try {
    o = JSON.parse(
      fs.readFileSync(path.join(path.dirname(projectsDir()), "plugins", "installed_plugins.json"), "utf8"),
    );
  } catch {
    return [];
  }
  const out: HostChange[] = [];
  for (const [name, list] of Object.entries(isDict(o) && isDict(o.plugins) ? o.plugins : {}))
    for (const e of Array.isArray(list) ? list : [list]) {
      if (!isDict(e)) continue;
      const v = typeof e.version === "string" && e.version ? ` ${e.version}` : "";
      const at = timeOf(e.installedAt),
        up = timeOf(e.lastUpdated);
      // An update within a minute of the install is the install's.
      const updated = up !== null && (at === null || up - at >= 60);
      if (at !== null) out.push({ t: at, kind: "plugin", what: `installed ${name}${updated ? "" : v}` });
      if (updated) out.push({ t: up, kind: "plugin", what: `updated ${name}${v && ` to${v}`}` });
    }
  return out;
}

/** The files a session's records are read from, its subagents' included. */
const filesOf = (source: SessionSource): string[] => [source.locator, ...source.subagents.map((p) => p.locator)];

export const claude: SourceReader = {
  host: "claude",
  label: "Claude Code",
  home: projectsDir,
  discover,
  mayHaveStartedIn,
  mayBelongTo,
  projectOf,
  current,
  covers: () => ["turn", "message", "call", "result", "usage", "compaction", "api-error", "link"],
  order,
  files: filesOf,
  keysOf,
  read,
  lineCalls,
  changes,
};
