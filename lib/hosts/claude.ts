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
  HomeRead,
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
  ToolsRecord,
  SubagentSource,
} from "../sources.ts";
import { copiesOf, locatorsOf, told } from "../sources.ts";
import { Pattern, compareStrings, isDict, lstrip, or, show, strip, truthy } from "../text.ts";
import type { Dict } from "../text.ts";
import { timeOf } from "../time.ts";
import { compactionRequests, requestOf } from "../telemetry.ts";
import type { CountedRequest } from "../telemetry.ts";
import { ESTIMATED, TELEMETRY } from "../sources.ts";
import { FIVE_MINUTES, HOUR, estimate } from "./compaction.ts";
import { Claims, Diverged, compare, cursorOf, grown, lastLines, same } from "../follow.ts";
import type { Cursor, FollowedRead, Following, Looked, Position, Rest, Tail } from "../follow.ts";
import type { Boundary, Prior } from "./compaction.ts";
import {
  count,
  malformed,
  messageRecord,
  newCoverage,
  newSession,
  partsOf,
  resultRecord,
  saw,
  str,
  tally,
  usageRecord,
} from "./lines.ts";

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

/** The homes a person chose to read, whole paths; null for Claude Code's own. */
let chosenHomes: string[] | null = null;
/** What the last discovery found in each home chosen. */
let homesRead: HomeRead[] = [];

/** Reads these homes in place of the one Claude Code uses here; null for that
 * one again. `~/` starts the home folder's paths, as no shell may have read
 * them. */
function choose(homes: readonly string[] | null): void {
  chosenHomes =
    homes && homes.map((h) => path.resolve(/^~(?=$|[\\/])/.test(h) ? path.join(os.homedir(), h.slice(1)) : h));
  homesRead = [];
}

/** Where a path leads, itself where it leads nowhere. */
const realOf = (p: string) => {
  try {
    return fs.realpathSync.native(p);
  } catch {
    return p;
  }
};

/** Claude Code's homes read: those chosen, each once however it is spelled,
 * by its own path before a link's, and in one order whatever the choice's;
 * else the one it uses here. */
function claudeHomes(): string[] {
  if (!chosenHomes) return [process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), ".claude")];
  const byPlace = new Map<string, string>();
  for (const home of chosenHomes) {
    const real = realOf(home),
      place = realOf(path.join(real, "projects")),
      had = byPlace.get(place);
    if (had === undefined || home === real || (had !== realOf(had) && home < had)) byPlace.set(place, home);
  }
  return [...byPlace.values()].sort(compareStrings);
}

/** Where Claude Code keeps its sessions' folders, in each home read. */
const projectsDirs = (): string[] => claudeHomes().map((home) => path.join(home, "projects"));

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

/** Why a folder cannot be listed, or null. */
function unlisted(dir: string): string | null {
  try {
    fs.readdirSync(dir);
    return null;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code ?? (e as Error).message;
  }
}

/** Why a home chosen gives no session, or not all of them. */
function homeError(home: string): string | undefined {
  const projects = path.join(home, "projects");
  const whole = unlisted(home);
  if (whole) return whole === "ENOENT" ? "absent: there is no such folder" : `unreadable: ${whole}`;
  const why = unlisted(projects);
  if (why) return why === "ENOENT" ? "no Claude Code home: it has no projects folder" : `unreadable: ${why}`;
  const closed = visible(projects).flatMap((d) => {
    const dir = path.join(projects, d.name);
    return (isDir(dir) && unlisted(dir)) || [];
  });
  return closed.length ? `partly unreadable: ${closed.length} of its folders (${closed[0]})` : undefined;
}

/** The sessions under a home's `projects`, or those of each home read, the
 * last changed first, each once. */
function discover(projects?: string): SessionSource[] {
  if (projects !== undefined) return once(sessionsIn(projects));
  const homes = claudeHomes();
  const found = homes.map((home) => sessionsIn(path.join(home, "projects")));
  if (chosenHomes) {
    const ids = found.map((list) => new Set(list.map((s) => s.id)));
    homesRead = homes.map((home, i) => {
      const shared = [...ids[i]].filter((id) => ids.some((other, j) => j !== i && other.has(id))).length;
      const error = homeError(home);
      return { home, sessions: ids[i].size, ...(shared && { shared }), ...(error && { error }) };
    });
  }
  return once(found.flat());
}

/** Each session once, the last changed first. One whose transcript was found
 * in several places, as a home copied to another holds it, is one source
 * with its `copies`, the first created first; a file reached by two paths is
 * one of them. */
function once(found: SessionSource[]): SessionSource[] {
  const byId = new Map<string, SessionSource[]>();
  for (const s of found) {
    const same = byId.get(s.id);
    if (same) same.push(s);
    else byId.set(s.id, [s]);
  }
  const out = byId.size === found.length ? found : [...byId.values()].map(together);
  return out.sort((a, b) => b.updated - a.updated);
}

/** The transcripts of one session, as one source. */
function together(same: SessionSource[]): SessionSource {
  if (same.length === 1) return same[0];
  const files = new Set<string>();
  const copies = [...same].sort(byCreation).filter((s) => {
    const own = locatorsOf(s).map(fileAt);
    const adds = own.some((f) => !files.has(f));
    for (const f of own) files.add(f);
    return adds;
  });
  if (copies.length === 1) return copies[0];
  const agents = new Map<string, SubagentSource>();
  for (const a of copies.flatMap((s) => s.subagents)) if (!agents.has(a.id)) agents.set(a.id, a);
  return { ...copies[0], updated: Math.max(...copies.map((s) => s.updated)), subagents: [...agents.values()], copies };
}

/** What names a file whatever path leads to it: its device and its number. */
function fileAt(locator: string): string {
  try {
    const { dev, ino } = fs.statSync(locator, { bigint: true });
    return `${dev}:${ino}`;
  } catch {
    return locator;
  }
}

/** The sessions' own transcripts, <projects>/<folder>/<session>.jsonl, with
 * their subagents'. */
function sessionsIn(projects: string): SessionSource[] {
  const out: SessionSource[] = [];
  for (const d of visible(projects)) {
    if (!isDir(path.join(projects, d.name))) continue;
    for (const f of visible(path.join(projects, d.name))) {
      if (!f.name.endsWith(".jsonl")) continue;
      const s = sourceOf(projects, d.name, f.name);
      if (s) out.push(withSubagents(s));
    }
  }
  return out;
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
  return copiesOf(source).some(({ folder }) => folder === head || folder.startsWith(head + "-"));
}

/** Whether a session may be of the project `project`, in any ASCII case: its
 * folder's name ends with the project's, but a name cut, which may hold any,
 * and that of a session moved to another folder, which is that one's. */
function mayBelongTo(source: SessionSource, project: string): boolean {
  const name = folderName(project).toLowerCase();
  return copiesOf(source).some((s) => {
    const folder = s.folder.toLowerCase();
    return folder.length > FOLDER_CUT || folder === name || folder.endsWith("-" + name);
  });
}

/** A session's project, from the first record of its own that names its
 * folder: found as bytes, past the records a fork copied first, and read
 * from there, within a few megabytes; null where none is found so. */
function projectOf(source: SessionSource): string | null {
  if (source.copies) return source.copies.map(projectOf).find((p) => p !== null) ?? null;
  const own = Buffer.from(`"sessionId":"${source.id}"`);
  let fd: number;
  try {
    fd = fs.openSync(source.locator, "r");
  } catch {
    return null;
  }
  try {
    const buf = Buffer.allocUnsafe(Math.min(8 << 20, Math.max(1 << 16, fs.fstatSync(fd).size)));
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
// The attachments that tell an agent of its tools: of those it may load and
// call, and of the servers' instructions.
const TOOLS_TOLD = "deferred_tools_delta",
  INSTRUCTIONS_TOLD = "mcp_instructions_delta";
const TOOL_TELLINGS: ReadonlySet<unknown> = new Set([TOOLS_TOLD, INSTRUCTIONS_TOLD]);
const TELLING_TYPES = [TOOLS_TOLD, INSTRUCTIONS_TOLD].map((t) => Buffer.from(`"type":"${t}"`));

/** What an attachment tells an agent of its tools. The tools it tells of
 * again are among those added; what it retracts are tools always loaded,
 * which it never told of so. */
function toolsOf(a: Dict): Pick<ToolsRecord, "added" | "removed" | "instructed" | "uninstructed" | "failed"> {
  const names = (v: unknown) =>
    Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && x !== "") : [];
  const [added, removed] = [names(a.addedNames), names(a.removedNames)];
  const failed = (Array.isArray(a.failedMcpServers) ? a.failedMcpServers : []).flatMap((f) => {
    const server = isDict(f) ? str(f.name) : null;
    return server === null ? [] : [{ server, reason: str((f as Dict).errorCode) ?? str((f as Dict).error) }];
  });
  return a.type === INSTRUCTIONS_TOLD
    ? { added: [], removed: [], instructed: added, uninstructed: removed, failed }
    : { added, removed, instructed: [], uninstructed: [], failed };
}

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
 * a result's calls, by the ids its tool_result blocks name; and whether an
 * attachment tells of the agent's tools. */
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
  const tools = holds === "attachment" && TELLING_TYPES.some((t) => line.includes(t));
  return { calls, results, ...(tools && { tools }) };
}

/** Each line of a file, as read: on \n, \r\n or \r, invalid UTF-8 replaced;
 * null for a line skipped unread, with the index of the start it has in
 * SKIPPED, or UNWANTED for one `only` or `wants` leaves unparsed: `only`
 * looks at every line, `wants` at those a read can do without. Of a line
 * `wants` leaves, a response's calls are given to `called`, with the line,
 * and the line, once counted, to `left`, which may read what it needs of it.
 * `size` is the first buffer's, which grows to hold a longer line. Reads
 * from byte `from`, the start of a line, up to byte `to`, or only the lines
 * that start at `lines`, and answers where the last line that ended ends;
 * `starts` takes where each starts, before it. The bytes after the last line
 * break are a line where `partial`, the default, as at the end of a file
 * that ends without one; else they are left, for a read that goes on. */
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
    to = Infinity,
    partial = true,
    lines,
    starts = () => {},
  }: {
    size?: number;
    only?: ((line: Buffer) => boolean) | null;
    wants?: boolean | ((line: Buffer, holds: LineHolds) => boolean);
    called?: (id: string, name: string, line: Buffer) => void;
    left?: (line: Buffer, holds: LineHolds) => void;
    from?: number;
    to?: number;
    partial?: boolean;
    lines?: readonly number[];
    starts?: (at: number) => void;
  } = {},
): number {
  const fd = fs.openSync(file, "r");
  // Where the next bytes are read from: past the \n of a \r\n, where a read
  // that went on stopped at its \r.
  let at = startAt;
  if (at > 0 && !lines) {
    const two = Buffer.alloc(2);
    if (fs.readSync(fd, two, 0, 2, at - 1) === 2 && two[0] === 13 && two[1] === 10) at++;
  }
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
      const n = at < to ? fs.readSync(fd, buf, end, Math.min(buf.length - end, to - at), at) : 0;
      if (n === 0) {
        if (end > 0 && partial) {
          starts(at - end);
          emit(0, end, true);
        } else if (end > 0 && cr) {
          // A line a \r ends is whole, its \n, where one follows, skipped
          // when the read goes on.
          const r = buf.subarray(0, end).lastIndexOf(13);
          if (r >= 0) {
            starts(at - end);
            emit(0, r + 1, true);
            return at - end + r + 1;
          }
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

/** The count an object holds at `key`; 0 where it holds none. */
const of = (v: unknown, key: string) => (isDict(v) ? count(v[key]) : 0);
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
    // Another transcript of the session itself is a copy of it, no parent.
    return [...parents].filter((p) => p.id !== src.id);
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

/** The folders that hold a session's siblings: its own, and those of its name
 * in the other homes read, where a session of the same project may have been
 * forked from it, or it from them. */
function foldersOf(src: SessionSource): string[] {
  const dir = path.dirname(src.locator);
  const homes = chosenHomes ? projectsDirs() : [];
  return homes.includes(path.dirname(dir))
    ? [dir, ...homes.map((p) => path.join(p, src.folder)).filter((d) => d !== dir)]
    : [dir];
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
      for (const at of foldersOf(src))
        for (const f of visible(at)) {
          if (!f.name.endsWith(".jsonl") || wanted.has(path.join(at, f.name))) continue;
          const s = sourceOf(path.dirname(at), src.folder, f.name);
          if (s) siblings.push(s);
        }
      others.set(dir, siblings);
    }
    let candidates = candidatesByDir.get(dir);
    if (candidates === undefined) {
      candidates = new Map<string, SessionSource[]>();
      for (const sibling of siblings) {
        const named = `session:${sibling.id}`;
        candidates.set(named, [...(candidates.get(named) ?? []), sibling]);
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
  const bySourceId = new Map<string, SessionSource[]>();
  for (const s of creationOrder) bySourceId.set(s.id, [...(bySourceId.get(s.id) ?? []), s]);
  const parentOf = new Map<string, SessionSource[]>();
  for (const source of creationOrder) {
    try {
      const head = firstTimed(source.locator);
      const parent =
        typeof head?.sessionId === "string" && head.sessionId !== source.id
          ? bySourceId.get(head.sessionId)
          : undefined;
      parentOf.set(source.locator, parent ?? []);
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

/** Why a response ended that ends its agent's work: any other has calls to
 * run, or is cut and goes on. */
const RESTS = new Set<unknown>(["end_turn", "stop_sequence", "refusal"]);

/** A read of transcripts as it goes: what it decided from the lines read,
 * which the lines after depend on, and, of a read that follows, where each
 * file was read to. */
interface Run {
  sources: SessionSource[];
  wanted: Set<string>;
  others: SessionSource[];
  ordered: SessionSource[];
  byId: Map<string, SessionSource>;
  select: LineSelection;
  lines: ReadOptions["lines"];
  follow: boolean;
  exact: boolean;
  // The session that wrote each uuid first, which owns it.
  uuidOwner: Claims<unknown, string>;
  // The turns each session opened, by the session and the turn.
  opened: Claims<string, true>;
  // A title and a name are the last read's: where each was read last.
  named: Map<string, Position>;
  // The compactions' requests telemetry counts, read at the first
  // compaction; those taken, where, and the one each compaction took, by its
  // id, for its copies.
  counted: Map<string, CountedRequest[]> | null;
  taken: Set<string>;
  takenAt: Map<string, Position>;
  tookBy: Map<string, { exact: CountedRequest | null; at: Position }>;
  // A session read for another's sake is read only in the lines that may
  // hold a record the sessions given hold too, or name one of them: no other
  // line changes theirs.
  held: Set<string>;
  ids: Set<string>;
  read: Map<string, SourceRead>;
  done: boolean;
  // Of a read that follows: each uuid the files of the sessions read for
  // another's sake hold, read or not, and where each of those files was
  // looked at to; and whether the read is going on, past its first.
  theirs: Set<string>;
  theirCursors: Map<string, Cursor>;
  going: boolean;
  // Of a tail: what is told where an agent's work ends.
  tail: { onRest: (rest: Rest) => void } | null;
}

/** What a read decided of a session's files together. */
interface SourceRead {
  src: SessionSource;
  at: number;
  given: boolean;
  fileSid: string;
  // What its files say of the sessions they name.
  view: Map<string, Session>;
  // A fork starts its file with a copy of its parent's records, which keep
  // the parent's sessionId and uuids: each record belongs to the session it
  // names, and the last copied one before the fork's own is where it forked.
  lastForeign: { session: string; t: number } | null;
  // What started each subagent: the call, by the subagent's id, and the turn
  // of its result, which names it; the turn of each workflow run's, by the
  // run's id; and the task each Agent call gave, by the call's id.
  spawned: Claims<string, { call: string | null; turn: string | null }>;
  runs: Claims<string, string | null>;
  tasks: Claims<string, { text: string; t: number }>;
  // A second before the transcript was created, as its records write their
  // times, which compare as strings.
  createdText: string | null;
  parts: Map<string, PartRead>;
}

/** What a read decided of one file, for its lines after. */
interface PartRead {
  part: SubagentSource;
  pos: Position;
  cov: Coverage;
  line: number;
  // The turn this transcript's records are in: its own records', from the
  // call that started its subagent for a subagent's; and the turn of the
  // records it copied, which its own continue until they open one.
  ownTurn: string | null;
  copyTurn: string | null;
  // Whether the read is of the file given whole, as a compaction's request
  // needs: the request before it tells its model and its cache. A read that
  // leaves responses unparsed still reads their usage.
  whole: boolean;
  // Each agent's previous request in the file, by its id, whichever
  // session's record it is: a fork's file goes on from its parent's copied
  // records; and the compaction whose request waits for its summary.
  priors: Map<string, Prior>;
  waiting: Waiting | null;
  // The tool each call read calls, and the turn it is in, by the call's id,
  // until its result. A response carries no turn of its own: its calls are
  // in the turn the transcript is in.
  tools: Map<string, string>;
  callTurns: Map<string, string | null>;
  // Whether the response left unparsed calls a tool that starts a subagent.
  spawning: boolean;
  // Where it was read to, of a read that follows; what it looked up of the
  // other files, which a later read must find the same.
  cursor: Cursor | null;
  looked: Looked;
}

/** A compaction whose request waits for its summary. */
interface Waiting {
  key: string;
  boundary: Boundary;
  base: { session: string; agent: string; t: number; locator: string; line: number; copied: boolean };
  response: string;
  turn: string | null;
}

/** The request of the compaction that waits, its summary `summary`
 * characters long, unknown where null. */
function estimated(p: PartRead, w: Waiting, summary: number | null): SourceRecord {
  const e = estimate(p.priors.get(w.key) ?? null, w.boundary, summary);
  return usageRecord(w.base, { response: w.response, ...e, turn: w.turn, estimated: true });
}

/** What a read knows of a file before reading it. */
function partRead(sr: SourceRead, part: SubagentSource): PartRead {
  const sidechainFile = part.id !== "";
  const pos: Position = { session: sr.at, file: sidechainFile ? part.locator : "" };
  const looked: Looked = [];
  return {
    part,
    pos,
    cov: newCoverage(part.locator, sr.fileSid, part.id, sr.src.created === null),
    line: 0,
    ownTurn: !sidechainFile
      ? null
      : part.run !== null
        ? (sr.runs.seen(part.run, pos, looked) ?? null)
        : (sr.spawned.seen(part.id, pos, looked)?.turn ?? null),
    copyTurn: null,
    whole: false,
    priors: new Map(),
    waiting: null,
    tools: new Map(),
    callTurns: new Map(),
    spawning: false,
    cursor: null,
    looked,
  };
}

/** Every line: no selection. */
const ALL: LineSelection = () => true;

/** A read of sessions, and of others for their sake, as it starts. */
const newRun = (sources: SessionSource[], others: SessionSource[], ordered: SessionSource[]): Run => ({
  sources,
  wanted: new Set(sources.map((s) => s.locator)),
  others,
  ordered,
  byId: new Map(ordered.map((s) => [s.id, s])),
  select: ALL,
  lines: undefined,
  follow: true,
  exact: false,
  uuidOwner: new Claims(),
  opened: new Claims(),
  named: new Map(),
  counted: null,
  taken: new Set(),
  takenAt: new Map(),
  tookBy: new Map(),
  held: new Set(),
  ids: new Set(sources.map((s) => s.id)),
  read: new Map(),
  done: false,
  theirs: new Set(),
  theirCursors: new Map(),
  going: false,
  tail: null,
});

/** What a read decides of a session's files together, as it starts. */
const sourceRead = (src: SessionSource, at: number, given: boolean): SourceRead => ({
  src,
  at,
  given,
  fileSid: src.id,
  view: new Map(),
  lastForeign: null,
  spawned: new Claims(),
  runs: new Claims(),
  tasks: new Claims(),
  createdText: src.created === null ? null : new Date((src.created - 1) * 1000).toISOString(),
  parts: new Map(),
});

/** Reads the sessions' transcripts, each session's own and then its
 * subagents', in their order. */
function read(
  sources: SessionSource[],
  onRecord: (record: SourceRecord) => void,
  select: LineSelection = ALL,
  { exact = true, sharing, lines, follow: asked = false }: ReadOptions = {},
): ReadResult {
  sources = sources.flatMap(copiesOf);
  // What a selection leaves out, a read that goes on cannot tell it.
  const follow = asked && select === ALL;
  const wanted = new Set(sources.map((s) => s.locator));
  const seen = new Set(wanted);
  const others = exact ? (sharing ?? needed(sources)).filter((s) => !seen.has(s.locator) && seen.add(s.locator)) : [];
  const ordered = order([...sources, ...others]);
  const run: Run = {
    ...newRun(sources, others, ordered),
    select,
    lines,
    follow,
    exact,
  };
  for (const s of others.length ? sources : [])
    for (const file of [s.locator, ...s.subagents.map((p) => p.locator)])
      try {
        uuidsIn(file, run.held);
      } catch {
        // Unreadable: its read says why.
      }
  // Each file as far as it is when the read starts: what is written after,
  // the next read reads. A subagent's lines are then never newer than its
  // session's.
  const sizes = new Map<string, number>();
  let blind = false;
  if (follow) {
    for (const s of sources) for (const part of partsOf(s)) sizes.set(part.locator, sizeOf(part.locator));
    for (const s of others)
      for (const part of partsOf(s))
        try {
          run.theirCursors.set(part.locator, cursorOf(part.locator, theirsIn(run, part.locator, 0)));
        } catch {
          // Unreadable: its read says why, and a read that goes on would not.
          blind = true;
        }
  }
  ordered.forEach((src, at) => {
    const given = wanted.has(src.locator);
    const sr = sourceRead(src, at, given);
    run.read.set(src.locator, sr);
    // A session read for another's sake hands on no record.
    const emit = given ? onRecord : () => {};
    for (const part of partsOf(src)) {
      const p = partRead(sr, part);
      sr.parts.set(part.locator, p);
      readPart(run, sr, p, emit, sizes.get(part.locator));
    }
  });
  return answer(run, blind);
}

/**
 * Notes the uuids that a file of a session read for another's sake holds,
 * from byte `from` to its last whole line, and answers where that ends.
 * Going on, a uuid a session given holds there, or a line that names one,
 * is a record the whole read would now read, which the read that goes on
 * did not: Diverged.
 */
function theirsIn(run: Run, file: string, from: number): number {
  const only = (line: Buffer) => {
    const add = (a: number, b: number) => {
      const u = line.toString("latin1", a, b);
      if (run.going && run.held.has(u))
        throw new Diverged("a session read for another's sake copied one of its records");
      run.theirs.add(u);
    };
    const at = uuidAt(line);
    if (at === "each") eachValue(line, UUID_KEY, add);
    else if (at !== null) add(...at);
    const k = run.going ? line.lastIndexOf(SESSION_KEY) : -1,
      named = k < 0 ? null : valueAt(line, SESSION_KEY, k);
    if (named !== null && run.ids.has(line.toString("latin1", ...named)))
      throw new Diverged("a session read for another's sake names it");
    return false;
  };
  return eachLine(file, () => {}, { only, from, partial: false });
}

/** A file's size, where it has one. */
function sizeOf(file: string): number {
  try {
    return fs.statSync(file).size;
  } catch {
    return Infinity;
  }
}

/** What a read answers: what the sessions are, how their files were read,
 * and, of a read that follows, what the files' ends give and the read that
 * goes on. */
function answer(run: Run, blind = false): ReadResult {
  const views = new Map<string, Map<string, Session>>();
  for (const [locator, sr] of run.read) {
    views.set(locator, sr.view);
    for (const s of sr.view.values()) if (s.folder !== null) s.project = projectName(s.folder, s.cwd ?? "");
  }
  const own = run.ordered.filter((src) => run.wanted.has(src.locator)).map((src) => run.read.get(src.locator)!);
  const covs = own.flatMap((sr) => [...sr.parts.values()].map((p) => p.cov));
  const coverage = run.follow ? covs.map((c) => structuredClone(c)) : covs;
  const failed = new Set(coverage.filter((c) => c.error !== null).map((c) => c.locator));
  const given = own.map((sr) => ({
    source: sr.src,
    says: sr.view,
    partly: [...sr.parts.keys()].some((f) => failed.has(f)),
  }));
  // Those whose records are copied here under another's id, by their own.
  const said = told(given);
  for (const src of run.others) for (const [id, s] of views.get(src.locator) ?? []) if (!said.has(id)) said.set(id, s);
  if (!run.follow) return { sessions: said, coverage, views };
  // The ends of the files give what a compaction that waits for its summary
  // took, estimated without it: more lines may give it.
  const tail = own.flatMap((sr) =>
    [...sr.parts.values()].flatMap((p) => (p.waiting ? [estimated(p, p.waiting, null)] : [])),
  );
  return { sessions: said, coverage, views, tail, ...(!failed.size && !blind && { following: following(run) }) };
}

/** The read that goes on from where `run` stopped. */
function following(run: Run): Following {
  return {
    more(sources, onRecord, restart, sharing) {
      if (run.done) return null;
      run.done = true;
      try {
        if (sources.length !== run.sources.length || sources.some((s, i) => s.locator !== run.sources[i].locator))
          return null;
        // Those read for their sake, the same: a session that copied records
        // since needs those it copied them from read.
        const others = (sharing ?? (run.exact ? needed(sources) : [])).filter((s) => !run.wanted.has(s.locator));
        const had = new Set(run.others.map((s) => s.locator));
        if (others.length !== had.size || others.some((s) => !had.has(s.locator))) return null;
        // Their files, the same: a whole read reads a new one of theirs first.
        const theirs = others.flatMap((s) => partsOf(s).map((p) => p.locator));
        if (theirs.length !== run.theirCursors.size || theirs.some((f) => !run.theirCursors.has(f))) return null;
        // The sessions in the same order, which a session's dates may change.
        const now = order([...sources, ...others]);
        if (now.some((s, i) => s.locator !== run.ordered[i].locator)) return null;
        // Each file only grew, as far as it is now.
        const plan = sources.map((src) => {
          const sr = run.read.get(src.locator)!;
          const parts = partsOf(src);
          const now = new Set(parts.map((p) => p.locator));
          if ([...sr.parts.keys()].some((l) => !now.has(l))) throw new Diverged("a file is gone");
          const sizes = parts.map((part) => {
            const p = sr.parts.get(part.locator);
            return p ? grown(part.locator, p.cursor!) : sizeOf(part.locator);
          });
          return { src, sr, parts, sizes };
        });
        plan.sort((a, b) => a.sr.at - b.sr.at);
        run.going = true;
        // What the sessions read for their sake added: nothing of theirs.
        for (const [file, c] of run.theirCursors)
          if (grown(file, c) > c.at) run.theirCursors.set(file, cursorOf(file, theirsIn(run, file, c.at)));
        // Telemetry is read again, at the first compaction.
        run.counted = null;
        for (const { src, sr, parts, sizes } of plan) {
          sr.src = src;
          parts.forEach((part, i) => {
            let p = sr.parts.get(part.locator);
            // A subagent's file depends on what started it, which its
            // session may write after it: where that changed, the file is
            // read again from its start.
            if (p && !same(p.looked, p.pos)) {
              release(run, sr, p);
              restart(part.locator);
              p = undefined;
            }
            if (!p) {
              p = partRead(sr, part);
              sr.parts.set(part.locator, p);
            }
            readPart(run, sr, p, onRecord, sizes[i]);
          });
          // In the order of the files.
          sr.parts = new Map(parts.map((part) => [part.locator, sr.parts.get(part.locator)!]));
        }
        // A file that cannot be read is read whole, which says why.
        if (plan.some(({ sr }) => [...sr.parts.values()].some((p) => p.cov.error !== null))) return null;
        run.done = false;
        return answer(run) as FollowedRead;
      } catch (e) {
        // A file that cannot be read is read whole, which says why.
        if (e instanceof Diverged || (e as NodeJS.ErrnoException).code !== undefined) return null;
        throw e;
      }
    },
    ends() {
      const out = new Map<string, number>();
      for (const sr of run.read.values()) if (sr.given) for (const [l, p] of sr.parts) out.set(l, p.cursor!.at);
      return out;
    },
    weight() {
      // About what each key and value held costs, uuids and ids alike.
      let n = run.uuidOwner.size + run.opened.size + run.named.size + run.held.size + run.theirs.size;
      n += run.taken.size + run.tookBy.size;
      for (const sr of run.read.values()) {
        n += sr.spawned.size + sr.runs.size + sr.tasks.size + sr.view.size * 4;
        for (const p of sr.parts.values()) n += p.tools.size + p.callTurns.size + p.looked.length + 4;
      }
      return n * 160;
    },
  };
}

/** Takes back what a file read claimed, before it is read again. */
function release(run: Run, sr: SourceRead, p: PartRead): void {
  for (const c of [run.uuidOwner, run.opened, sr.spawned, sr.runs, sr.tasks] as Claims<unknown, unknown>[])
    c.release(p.pos);
  for (const [k, at] of run.named) if (compare(at, p.pos) === 0) run.named.delete(k);
  for (const [request, at] of run.takenAt)
    if (compare(at, p.pos) === 0) {
      run.taken.delete(request);
      run.takenAt.delete(request);
    }
  for (const [id, { at }] of run.tookBy) if (compare(at, p.pos) === 0) run.tookBy.delete(id);
}

/** Reads a file of a session, from where it was read to; of a read that
 * follows, to its last whole line before `size`, and notes where. */
function readPart(run: Run, sr: SourceRead, p: PartRead, emit: (record: SourceRecord) => void, size?: number): void {
  const { src, given, fileSid } = sr;
  const { part } = p;
  const sidechainFile = part.id !== "";
  const locator = part.locator;
  const cov = p.cov;
  const unread = (what: string) => tally(cov.unread, what);
  const unknown = (what: string) => tally(cov.unknown, what);
  const session = (sid: string) => {
    let s = sr.view.get(sid);
    if (s === undefined) sr.view.set(sid, (s = newSession("claude", sid, run.byId.get(sid) ?? null)));
    return s;
  };
  /** Whether a title or a name read here is the one a whole read keeps:
   * the last read, by the order of the files. */
  const last = (key: string) => {
    const had = run.named.get(key);
    if (had && compare(had, p.pos) > 0) return false;
    run.named.set(key, p.pos);
    return true;
  };
  /** Notes the task a call gives the subagent it starts. */
  const noteTask = (x: Dict, t: number) => {
    const cid = idOf(x.id);
    if (cid === null || !SPAWNS.has(x.name) || !isDict(x.input)) return;
    const told = str(x.input.prompt);
    if (told) sr.tasks.claim(cid, { text: told, t }, p.pos);
  };
  /** Notes what a call started, by its result, in the call's turn. */
  const noteStarted = (r: Dict, call: string | null, turn: string | null) => {
    const subagent = subagentOf(r),
      runId = runOf(r);
    if (runId !== null) sr.runs.claim(runId, turn, p.pos);
    if (subagent !== null) sr.spawned.claim(subagent, { call, turn }, p.pos);
  };
  const notePrior = (agent: string, t: number, model: string | null, tok: Dict) => {
    // A message the host wrote itself, as <synthetic>, made no request.
    if (model?.startsWith("<")) return;
    const wrote = count(tok.cache_creation_input_tokens);
    p.priors.set(agent, {
      t,
      model,
      sent: count(tok.input_tokens) + count(tok.cache_read_input_tokens) + wrote,
      output: count(tok.output_tokens),
      ttl: wrote
        ? of(tok.cache_creation, "ephemeral_1h_input_tokens")
          ? HOUR
          : FIVE_MINUTES
        : (p.priors.get(agent)?.ttl ?? FIVE_MINUTES),
    });
  };
  /** Hands on the request of the compaction that waits, its summary
   * `summary` characters long, unknown where null. */
  const settle = (summary: number | null) => {
    if (!p.waiting) return;
    const w = p.waiting;
    p.waiting = null;
    emit(estimated(p, w, summary));
  };
  /** Whether a record of a line left unparsed, whose earlier copies may
   * not have been read, is a copy: it names another session, holds a
   * uuid another wrote first, or was written `early`, before its
   * transcript was created. */
  const isCopy = (sid: string, owner: string | undefined, early: boolean) =>
    sid !== fileSid || owner !== undefined || early;
  /** Whether a line left unparsed holds a copy, by its bytes. */
  const copiedLine = (bytes: Buffer) => {
    const k = bytes.lastIndexOf(SESSION_KEY),
      v = k < 0 ? null : valueAt(bytes, SESSION_KEY, k),
      at = uuidAt(bytes),
      uuid = Array.isArray(at) ? bytes.toString("latin1", ...at) : null,
      from = Array.isArray(at) ? at[1] + TIMED.length : -1;
    return isCopy(
      v === null ? fileSid : bytes.toString("latin1", ...v),
      uuid === null ? undefined : run.uuidOwner.peek(uuid),
      from >= 0 && sr.createdText !== null && bytes.toString("latin1", from, bytes.indexOf(34, from)) < sr.createdText,
    );
  };
  /** Whether a tool's result left unparsed may open a turn: it is in a
   * prompt the session did not open, and is no copy. A turn opens at its
   * first record, whatever the selection. */
  const opens = (bytes: Buffer) => {
    const pid = promptOf(bytes);
    return pid !== null && run.opened.peek(`${fileSid}\0${pid}`) === undefined && !copiedLine(bytes);
  };
  const called = (cid: string, name: string, bytes: Buffer) => {
    p.tools.set(cid, name);
    if (!copiedLine(bytes)) p.callTurns.set(cid, p.ownTurn ?? p.copyTurn);
    p.spawning ||= SPAWNS.has(name);
  };
  /** The turn a result is in: its call's, where its call was read, else
   * the one the host names. A subagent's result names the turn its
   * session is in when it is written, which may have moved on since its
   * call; the session's own names its call's. A copy keeps the turn it
   * names. */
  const resultTurn = (call: string | null, named: string | null, copied = false) =>
    !copied && call !== null && p.callTurns.has(call) ? p.callTurns.get(call)! : named;
  /** Reads, of a line left unparsed, only what places others: the task
   * a call gives the subagent it starts, and what a result says its call
   * started, which the call's tool tells, by the call its head names. */
  const left = (bytes: Buffer, holds: LineHolds) => {
    if (p.whole && holds === "response") {
      const agent = part.id || (sidechainFile || bytes.subarray(0, HEAD).includes(SIDECHAIN_KEY) ? "sidechain" : "");
      if (p.waiting?.key === agent) settle(null);
      const r = requestIn(bytes);
      if (r) notePrior(agent, r.t, r.model || null, r.usage);
    }
    let needed = false;
    if (holds === "response") [needed, p.spawning] = [p.spawning, false];
    else if (holds === "result") {
      const head = bytes.subarray(0, HEAD),
        k = head.indexOf(CALL_KEY),
        v = k < 0 ? null : valueAt(head, CALL_KEY, k);
      needed = v !== null && STARTS.has(p.tools.get(head.toString("latin1", ...v)));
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
      owner = truthy(u) ? run.uuidOwner.peek(u) : undefined,
      rsid = owner ?? (typeof o.sessionId === "string" && o.sessionId ? o.sessionId : fileSid),
      copied = isCopy(rsid, owner, src.created !== null && t < src.created - 1),
      named = str(o.promptId) ?? (copied ? p.copyTurn : (p.ownTurn ?? p.copyTurn)),
      r: Dict = isDict(o.toolUseResult) ? o.toolUseResult : {};
    for (const x of content)
      if (x.type === "tool_result") {
        const call = idOf(x.tool_use_id);
        noteStarted(r, call, resultTurn(call, named, copied));
      }
  };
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
    const turn = pid ?? (opens ? id || `${path.basename(locator)}#${p.line}` : null);
    if (copied) return turn === null ? p.copyTurn : result ? turn : (p.copyTurn = turn);
    if (turn === null) return p.ownTurn ?? p.copyTurn;
    const fresh = run.opened.claim(`${rsid}\0${turn}`, true, p.pos) === undefined;
    if (!result || fresh) p.ownTurn = turn;
    if (fresh)
      emit({
        type: "turn",
        session: rsid,
        agent,
        t: at,
        locator,
        line: p.line,
        copied: false,
        id: turn,
        inferred: pid === null,
        prompt: pid,
      });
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
    emit(
      messageRecord(
        { session: rsid, agent, t: at, locator, line: p.line, copied },
        { id: idOf(o.uuid), role, kind, text, turn, queued, response, cwd: str(o.cwd), branch: str(o.gitBranch) },
      ),
    );
  const readLine = (text: string | null, skipped: number) => {
    const line = (p.line += 1);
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
    if (!isDict(o)) return malformed(cov, line, 10);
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
      const owner = run.uuidOwner.claim(u, rsid, p.pos);
      if (owner !== undefined) [rsid, again] = [owner, true];
      else if (run.going && run.theirs.has(u as string))
        // A line of theirs the read did not read, as it did not hold one of
        // this session's uuids then, holds it: the whole read reads it first.
        throw new Diverged("a line added copies a record of a session read for its sake");
      if (run.follow && !run.tail && given && typeof u === "string") run.held.add(u);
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
      if (isDict(a) && TOOL_TELLINGS.has(a.type)) {
        if (at === null) return void (cov.untimed += 1);
        // Told as the host prepares a request: no activity of its own.
        const turn = copied ? p.copyTurn : (p.ownTurn ?? p.copyTurn);
        emit({
          type: "tools",
          session: rsid,
          agent,
          t: at,
          locator,
          line,
          copied,
          id,
          turn,
          ...toolsOf(a),
        });
        return;
      }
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
      if (own) {
        if (last(`${rsid}\0title`)) session(rsid).title = str(o.customTitle);
      } else if (last(`${fileSid}\0copiedTitle`)) session(fileSid).copiedTitle = str(o.customTitle);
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
    if (typ === "call-started") {
      // Written as the host starts the call, often on a line before the
      // call's own; it is no activity of its own.
      if (at === null) return void (cov.untimed += 1);
      const call = idOf(o.toolUseId);
      emit({ type: "start", session: rsid, agent, t: at, locator, line, copied, call, tool: str(o.name) });
      return;
    }
    if (typ === "fork-context-ref") {
      // A subagent forked from the session's agent: its history starts
      // with the session's, to the record this names, and its task is
      // the prompt of the call that started it, which its transcript
      // holds only there.
      if (!sidechainFile) return void unread(typ);
      const call = sr.spawned.seen(part.id, p.pos, p.looked)?.call;
      const task = call ? sr.tasks.seen(call, p.pos, p.looked) : undefined;
      if (task) message(o, fileSid, agent, task.t, false, p.ownTurn, "user", "task", task.text);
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
        if (p.whole) {
          if (id !== null && run.tookBy.has(id)) exact = run.tookBy.get(id)!.exact;
          else {
            // A request a file after this one took, this one would have.
            for (const where of run.takenAt.values())
              if (compare(where, p.pos) > 0) throw new Diverged("a file read before took a request");
            run.counted ??= compactionRequests();
            exact = requestOf(run.counted.get(rsid), boundary, run.taken);
            if (exact) {
              run.taken.add(exact.request);
              run.takenAt.set(exact.request, p.pos);
            }
            if (id !== null) run.tookBy.set(id, { exact, at: p.pos });
          }
        }
        // One with no request before it in its file is not estimated:
        // nothing tells its model; a copy is where it was written.
        const request = !p.whole
          ? null
          : exact
            ? `${TELEMETRY}${exact.request}`
            : !p.priors.has(agent)
              ? null
              : `${ESTIMATED}${id ?? `${path.basename(locator)}#${line}`}`;
        const turn = copied ? p.copyTurn : (p.ownTurn ?? p.copyTurn);
        emit({
          type: "compaction",
          ...base,
          id,
          manual: m.trigger === "manual",
          tokensBefore: boundary.before,
          request,
        });
        if (exact) {
          const { model, input, output, cacheRead, cacheWrite, cacheWrite1h, fast } = exact;
          const counts = { model, input, output, cacheRead, cacheWrite, cacheWrite1h, fast };
          emit(usageRecord({ ...base, t: exact.t }, { response: request!, ...counts, turn }));
        } else if (request !== null) p.waiting = { key: agent, boundary, base, response: request, turn };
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
      if (!own) sr.lastForeign = { session: rsid, t };
      else if (sr.lastForeign) {
        const s = session(fileSid);
        s.fork ??= sr.lastForeign;
        sr.lastForeign = null;
      }
    }
    const s = session(rsid);
    s.folder ??= src.folder;
    // A record read again tells nothing of its session that the first
    // read did not, and a copy's folder may be the copier's.
    saw(s, t);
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
    const base = { session: rsid, agent, t, locator, line, copied };
    if (typ === "assistant") {
      const turn = place(o, rsid, agent, t, copied, false, id);
      const response = idOf(or(m.id, o.requestId, o.uuid));
      const use = m.usage;
      if (p.waiting?.key === agent) settle(null);
      if (truthy(use)) {
        // A response is written once per content block, each with the
        // usage so far.
        const tok = use as Dict;
        notePrior(agent, t, str(m.model), tok);
        emit(
          usageRecord(base, {
            response,
            scope: "response-so-far",
            model: str(m.model),
            input: count(tok.input_tokens),
            output: count(tok.output_tokens),
            cacheRead: count(tok.cache_read_input_tokens),
            cacheWrite: count(tok.cache_creation_input_tokens),
            cacheWrite1h: of(tok.cache_creation, "ephemeral_1h_input_tokens"),
            webSearches: of(tok.server_tool_use, "web_search_requests"),
            reasoning: of(tok.output_tokens_details, "thinking_tokens"),
            effort: str(o.effort),
            fast: tok.speed === "fast",
            turn,
          }),
        );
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
          if (cid !== null && name !== null) p.tools.set(cid, name);
          if (cid !== null && !copied) p.callTurns.set(cid, turn);
          noteTask(x, t);
          emit({
            type: "call",
            ...base,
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
      if (!copied && RESTS.has(m.stop_reason)) run.tail?.onRest({ t, how: "done" });
      return;
    }
    // user
    if (Array.isArray(content) && content.some((x) => isDict(x) && x.type === "tool_result")) {
      const named = place(o, rsid, agent, t, copied, false, id, true);
      const r: Dict = isDict(o.toolUseResult) ? o.toolUseResult : {};
      const subagent = subagentOf(r),
        runId = runOf(r);
      for (const x of content) {
        if (!(isDict(x) && x.type === "tool_result")) continue;
        const call = idOf(x.tool_use_id);
        const tool = call === null ? null : (p.tools.get(call) ?? null);
        const turn = resultTurn(call, named, copied);
        if (call !== null) {
          p.tools.delete(call);
          p.callTurns.delete(call);
        }
        noteStarted(r, call, turn);
        const outcome = truthy(x.is_error) ? "error" : "ok";
        emit(resultRecord(base, { call, tool, outcome, content: x.content ?? null, turn, subagent, run: runId }));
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
      if (kind === "summary" && p.waiting?.key === agent) settle(words.length);
      message(o, rsid, agent, t, copied, turn, "user", kind, words);
      return;
    }
    if (!words && Array.isArray(content) && content.some((x) => isDict(x) && x.type === "image")) words = "[image]";
    if (!words) return void unread("user:no-text");
    const [kind, said] = isContext(o) ? ["context" as const, words] : classify(o, words);
    if (kind === "summary" && p.waiting?.key === agent) settle(said.length);
    const turn = place(o, rsid, agent, t, copied, TURN_KINDS.has(kind), id);
    message(o, rsid, agent, t, copied, turn, "user", kind, said);
  };
  const forOthers = (line: Buffer) => mayCopy(line, run.held, (u) => run.uuidOwner.peek(u), run.ids);
  try {
    const wants = run.select(locator);
    p.whole = given && !run.tail;
    const to = eachLine(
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
            ...(run.follow && { from: p.cursor?.at ?? 0, to: size, partial: false }),
            ...(run.tail && { size: 64 << 10 }),
          }
        : {
            only: forOthers,
            ...(run.lines && run.lines.get(locator) !== null && { lines: run.lines.get(locator) ?? [] }),
          },
    );
    if (run.follow && given) p.cursor = cursorOf(locator, to);
  } catch (e) {
    if (e instanceof Diverged) throw e;
    cov.error = (e as NodeJS.ErrnoException).code ?? (e as Error).message;
  }
  // The end of the file gives what a compaction that waits took, estimated
  // without its summary; of a read that follows, more lines may give it.
  if (!run.follow) settle(null);
}

/** The most uuids a tail keeps to tell a record written again by. */
const TAIL_UUIDS = 5000;

/** Reads a transcript as it grows, as a read of it alone that follows. */
function tail(source: SessionSource, part: SubagentSource, last: number): Tail {
  const run = newRun([source], [], [source]),
    sr = sourceRead(source, 0, true),
    p = partRead(sr, part);
  p.cursor = cursorOf(part.locator, lastLines(part.locator, last));
  return {
    more(onRecord, onRest) {
      const size = grown(part.locator, p.cursor!);
      if (size === p.cursor!.at) return;
      run.tail = { onRest };
      readPart(run, sr, p, onRecord, size);
      if (p.cov.error !== null) throw new Diverged(p.cov.error);
      // What a long session would let grow without end.
      if (run.uuidOwner.size > TAIL_UUIDS) run.uuidOwner = new Claims();
      if (sr.tasks.size > 100) [sr.tasks, sr.spawned, sr.runs] = [new Claims(), new Claims(), new Claims()];
      p.looked = [];
    },
    title() {
      const s = sr.view.get(source.id);
      return s?.title ?? s?.name ?? s?.copiedTitle ?? null;
    },
  };
}

/** The plugins installed and updated in each home read, a change that two
 * homes tell alike once. */
function changes(): HostChange[] {
  const out = new Map<string, HostChange>();
  for (const c of claudeHomes().flatMap(changesIn)) out.set(`${c.t}\0${c.what}`, c);
  return [...out.values()];
}

/** The plugins installed and updated, from a home's registry, which keeps
 * each plugin's install and its last update only, and the version it has now. */
function changesIn(home: string): HostChange[] {
  let o: unknown;
  try {
    o = JSON.parse(fs.readFileSync(path.join(home, "plugins", "installed_plugins.json"), "utf8"));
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

export const claude: SourceReader = {
  host: "claude",
  label: "Claude Code",
  homes: projectsDirs,
  choose,
  chosen: () => chosenHomes && homesRead,
  discover,
  mayHaveStartedIn,
  mayBelongTo,
  projectOf,
  current,
  covers: () => ["turn", "message", "call", "result", "usage", "compaction", "api-error", "tools", "link"],
  order,
  files: locatorsOf,
  keysOf,
  read,
  follows: true,
  tail,
  lineCalls,
  changes,
};
