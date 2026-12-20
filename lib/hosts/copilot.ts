// Copilot's reader. The Copilot agent, as VS Code's agent host and the
// Copilot CLI run it, writes each session as events, one JSON object a line,
// in <home>/session-state/<id>/events.jsonl, and what the session is beside
// it, in workspace.yaml; an older CLI wrote <home>/session-state/<id>.jsonl.
// A subagent's events are in its session's file, each naming the subagent.
// The records are read into the shapes of lib/sources.ts.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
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
} from "../sources.ts";
import { COUNTED } from "../sources.ts";
import { baseName } from "../calls.ts";
import { compareStrings, isDict } from "../text.ts";
import type { Dict } from "../text.ts";
import { timeOf } from "../time.ts";
import { TAIL, tailHash } from "../follow.ts";
import { keptFolder, removeUnused } from "../store.ts";
import { eachLine, mtime, reasonOf, str, valueAt } from "./lines.ts";

/** Where Copilot keeps its sessions, on every system. */
const home = (): string => process.env.COPILOT_HOME || path.join(os.homedir(), ".copilot");

const FORMAT_NAME = "copilot-events-jsonl";

/** What a session's first event, session.start, says of it. */
interface Meta {
  t: number | null;
  cwd: string;
  version: string | null;
}

/** What workspace.yaml says of a session: where it started, the client that
 * started it, its title and when it was created. */
interface Workspace {
  cwd: string | null;
  client: string | null;
  title: string | null;
  created: number | null;
}
const NO_WORKSPACE: Workspace = { cwd: null, client: null, title: null, created: null };

/** A session found: what its first event and its workspace say, and the
 * Copilot home it was found in. */
interface Found {
  meta: Meta | null;
  workspace: Workspace;
  root: string;
}
const found = new Map<string, Found>();

/** What a session's file holds that tells what it is without reading it
 * whole: its subagents, each by its id with the call that started it and
 * the workflow run it is of; whether it counts its requests' tokens; the
 * agents whose requests a usage record counts, by the id or the call each
 * names them by; the subagents that ended having spent tokens; and, where
 * it lists none, whether a line names the call a subagent works for. With
 * the file as it was scanned, and where: to the end of its last whole
 * line, before which its last bytes hash to `tail`. */
interface Scan {
  ino: number;
  size: number;
  mtime: number;
  upto: number;
  tail: string;
  agents: { id: string; call: string | null; run: string | null }[];
  usage: boolean;
  counted: string[];
  spent: { id: string | null; call: string | null }[];
  parented: boolean;
}

const TYPE_KEY = Buffer.from('"type":"');
/** An event's type, which Copilot writes first, read without parsing it. */
const typeOf = (line: Buffer): string => valueAt(line, TYPE_KEY, 0, 16)[0];

/** The JSON object a line holds; null for one that holds none. */
function parsed(line: Buffer): Dict | null {
  try {
    const o: unknown = JSON.parse(line.toString("utf8"));
    return isDict(o) ? o : null;
  } catch {
    return null;
  }
}

const dataOf = (o: Dict): Dict => (isDict(o.data) ? o.data : {});

/** A subagent's id, as an event that starts it gives it: the agent it
 * names, else the call that started it, which is its id in older versions. */
const startedAgent = (o: Dict): string | null => str(o.agentId) ?? str(dataOf(o).toolCallId);

const NO_SCAN: Scan = {
  ino: 0,
  size: 0,
  mtime: 0,
  upto: 0,
  tail: "",
  agents: [],
  usage: false,
  counted: [],
  spent: [],
  parented: false,
};

// The files' scans, kept between commands in the folder they keep things
// in: a command scans only what was added to a file since the last. Each
// format is kept apart, so that versions of two formats in use do not scan
// each other's files whole.
const SCANS_FORMAT = 2;
let scans: Map<string, Scan> | null = null;
let scansChanged = false;
const scansFile = (): string | null => {
  const dir = keptFolder();
  return dir && path.join(dir, `copilot-scans-${SCANS_FORMAT}.json`);
};

const isScan = (v: unknown): v is Scan =>
  isDict(v) &&
  ["ino", "size", "mtime", "upto"].every((k) => typeof v[k] === "number") &&
  typeof v.tail === "string" &&
  typeof v.usage === "boolean" &&
  Array.isArray(v.agents) &&
  v.agents.every((a) => isDict(a) && typeof a.id === "string") &&
  Array.isArray(v.counted) &&
  v.counted.every((a) => typeof a === "string") &&
  Array.isArray(v.spent) &&
  v.spent.every(isDict) &&
  typeof v.parented === "boolean";

/** The scans kept, read at the first. */
function keptScans(): Map<string, Scan> {
  if (scans) return scans;
  scans = new Map();
  const file = scansFile();
  if (!file) return scans;
  try {
    const kept: unknown = JSON.parse(fs.readFileSync(file, "utf8"));
    if (isDict(kept) && kept.format === SCANS_FORMAT && isDict(kept.files))
      for (const [locator, scan] of Object.entries(kept.files)) if (isScan(scan)) scans.set(locator, scan);
  } catch {
    // None kept: each file is scanned whole once.
  }
  return scans;
}

/** Keeps the scans for the next command, where one changed; a rename
 * replaces the file whole, so two commands at once lose at most the
 * other's. */
function keepScans(): void {
  const file = scansFile();
  if (!scansChanged || !scans || !file) return;
  scansChanged = false;
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    removeUnused(file, /^copilot-scans(-\d+)?\.json$/);
    fs.writeFileSync(tmp, JSON.stringify({ format: SCANS_FORMAT, files: Object.fromEntries(scans) }));
    fs.renameSync(tmp, file);
  } catch {
    // Not kept: scanned whole again next time.
    try {
      fs.rmSync(tmp, { force: true });
    } catch {
      // No folder to leave it in.
    }
  }
}

/** Drops the scans read, as a command starts without them. */
export function forgetScans(): void {
  scans = null;
  scansChanged = false;
}

/** Adds what a line tells of subagents and usage to a scan. */
const PARENT_KEY = Buffer.from('"parentToolCallId"'),
  STARTED_KEY = Buffer.from('"subagent.started"');

function scanLine(scan: Scan, line: Buffer): void {
  if (!scan.parented && scan.agents.length === 0 && line.includes(PARENT_KEY)) scan.parented = true;
  const type = typeOf(line);
  if (
    type !== "subagent.started" &&
    type !== "subagent.completed" &&
    type !== "subagent.failed" &&
    type !== "session.usage_record"
  )
    return;
  const o = parsed(line);
  if (!o || o.ephemeral === true || o.checkpoint === true) return;
  const d = dataOf(o);
  if (type === "subagent.started") {
    const id = startedAgent(o);
    if (id && !scan.agents.some((a) => a.id === id))
      scan.agents.push({ id, call: str(d.toolCallId), run: str(d.workflowRunId) });
  } else if (type === "subagent.completed" || type === "subagent.failed") {
    if (count(d.totalTokens) > 0) scan.spent.push({ id: str(o.agentId), call: str(d.toolCallId) });
  } else {
    scan.usage = true;
    const agent = str(o.agentId) ?? str(d.parentToolCallId);
    if (agent && !scan.counted.includes(agent)) scan.counted.push(agent);
  }
}

/** What a session's file holds of its subagents and of its usage: scanned
 * again only where the file has changed, and then only from where the last
 * scan ended, where the file only grew since. */
function scanOf(file: string): Scan {
  let st: fs.Stats;
  try {
    st = fs.statSync(file);
  } catch {
    return NO_SCAN;
  }
  const all = keptScans();
  const had = all.get(file);
  if (had && had.ino === st.ino && had.size === st.size && had.mtime === st.mtimeMs) return had;
  let scan: Scan;
  try {
    const fd = fs.openSync(file, "r");
    try {
      /** The file's bytes from `from` to the size it had. */
      const bytesFrom = (from: number) => {
        const buf = Buffer.allocUnsafe(Math.max(0, st.size - from));
        let n = 0;
        while (n < buf.length) {
          const got = fs.readSync(fd, buf, n, buf.length - n, from + n);
          if (got === 0) break;
          n += got;
        }
        return buf.subarray(0, n);
      };
      // Where it only grew, from the bytes before where the last scan ended,
      // that tell it did; the scan's tail is of the bytes read too.
      let from = had && had.ino === st.ino && st.size >= had.upto ? Math.max(0, had.upto - TAIL) : 0;
      let buf = bytesFrom(from);
      const grew = !!had && from + buf.length >= had.upto && tailHash(buf.subarray(0, had.upto - from)) === had.tail;
      if (grew) scan = { ...had, agents: [...had.agents], counted: [...had.counted], spent: [...had.spent] };
      else {
        scan = { ...NO_SCAN, agents: [], counted: [], spent: [] };
        if (from > 0) buf = bytesFrom((from = 0));
      }
      const start = scan.upto - from;
      // Only whole lines: the last may be being written.
      const end = buf.length > start ? buf.lastIndexOf(10, buf.length - 1) + 1 : 0;
      if (end > start) {
        eachLine(buf.subarray(start, end), (line) => scanLine(scan, line));
        scan.upto = from + end;
      }
      scan.tail = tailHash(buf.subarray(0, scan.upto - from));
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return NO_SCAN;
  }
  Object.assign(scan, { ino: st.ino, size: st.size, mtime: st.mtimeMs });
  all.set(file, scan);
  scansChanged = true;
  return scan;
}

/** The types of record a session's file may tell whole: its usage only
 * where it counts every request's. */
const MAY_COVER: readonly SourceRecord["type"][] = ["turn", "message", "call", "result", "usage", "compaction"];

/** Whether a session's file counts every request's tokens: Copilot writes
 * a usage record of each, but a version may keep a subagent's to itself,
 * which its end then tells it spent. */
const usageCounted = (scan: Scan): boolean =>
  scan.usage &&
  scan.spent.every((a) =>
    // Its end may name it by the call that started it alone, as its start does.
    [a.id, a.call, ...scan.agents.filter((g) => a.call !== null && g.call === a.call).map((g) => g.id)].some(
      (id) => id !== null && scan.counted.includes(id),
    ),
  );

/** What a session's first event says of it; null where it is no
 * session.start. */
function metaOf(file: string): Meta | null {
  let line: Buffer;
  try {
    const fd = fs.openSync(file, "r");
    try {
      const b = Buffer.allocUnsafe(1 << 18);
      const head = b.subarray(0, fs.readSync(fd, b, 0, b.length, 0));
      const nl = head.indexOf(10);
      line = head.subarray(0, nl < 0 ? head.length : nl);
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return null;
  }
  const o = parsed(line);
  if (!o || o.type !== "session.start") return null;
  const d = dataOf(o);
  const context = isDict(d.context) ? d.context : {};
  return {
    t: timeOf(d.startTime) ?? timeOf(o.timestamp),
    cwd: folder(context.cwd) ?? "",
    version: str(d.copilotVersion),
  };
}

/** A folder Copilot names: an absolute path, else null. */
const folder = (v: unknown): string | null => {
  const f = str(v);
  return f && path.isAbsolute(f) ? f : null;
};

/** A YAML scalar as written on one line: plain, or quoted. */
function scalar(raw: string): string {
  const s = raw.trim();
  if (s.startsWith('"') && s.endsWith('"') && s.length > 1)
    try {
      return JSON.parse(s) as string;
    } catch {
      return s.slice(1, -1);
    }
  if (s.startsWith("'") && s.endsWith("'") && s.length > 1) return s.slice(1, -1).replaceAll("''", "'");
  return s;
}

/** What a session's workspace.yaml says of it, from its top keys. */
function workspaceOf(dir: string): Workspace {
  let text: string;
  try {
    text = fs.readFileSync(path.join(dir, "workspace.yaml"), "utf8");
  } catch {
    return NO_WORKSPACE;
  }
  const keys = new Map<string, string>();
  for (const line of text.split(/\r?\n/)) {
    const m = /^([A-Za-z_][\w-]*):(?:\s+(.*))?$/.exec(line);
    if (m && m[2] !== undefined) keys.set(m[1], scalar(m[2]));
  }
  const name = keys.get("name");
  return {
    cwd: folder(keys.get("cwd")),
    client: keys.get("client_name") || null,
    title: name && name !== "null" && name !== "~" ? name : null,
    created: timeOf(keys.get("created_at")),
  };
}

/** The sessions under `root`, the last changed first: each with the
 * subagents its file names. */
function discover(root = home()): SessionSource[] {
  for (const [locator, f] of found) if (f.root === root) found.delete(locator);
  const dir = path.join(root, "session-state");
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  const out: SessionSource[] = [];
  for (const e of entries) {
    let locator: string, id: string, workspace: Workspace;
    if (e.isDirectory()) {
      locator = path.join(dir, e.name, "events.jsonl");
      if (!fs.existsSync(locator)) continue;
      id = e.name;
      workspace = workspaceOf(path.join(dir, e.name));
    } else if (e.isFile() && e.name.endsWith(".jsonl")) {
      locator = path.join(dir, e.name);
      id = e.name.slice(0, -".jsonl".length);
      workspace = NO_WORKSPACE;
    } else continue;
    const meta = metaOf(locator);
    found.set(locator, { meta, workspace, root });
    const updated = mtime(locator);
    out.push({
      host: "copilot",
      id,
      locator,
      folder: path.dirname(locator),
      updated,
      created: meta?.t ?? workspace.created ?? updated,
      format: { name: FORMAT_NAME, version: meta?.version ?? null },
      parent: null,
      subagents: scanOf(locator).agents.map((a) => ({ id: a.id, locator, run: a.run })),
    });
  }
  // The scans of the files gone from the folder are not kept.
  const here = new Set(out.map((s) => s.locator));
  for (const locator of keptScans().keys())
    if (!here.has(locator) && [path.dirname(locator), path.dirname(path.dirname(locator))].includes(dir)) {
      keptScans().delete(locator);
      scansChanged = true;
    }
  keepScans();
  return out.sort((a, b) => b.updated - a.updated || compareStrings(a.id, b.id));
}

/** A found session's first event and workspace, read again where discovery
 * did not run. */
function foundOf(source: SessionSource): Found {
  const known = found.get(source.locator);
  if (known) return known;
  const dir = path.dirname(source.locator);
  const f: Found = {
    meta: metaOf(source.locator),
    workspace: baseName(source.locator) === "events.jsonl" ? workspaceOf(dir) : NO_WORKSPACE,
    root: home(),
  };
  found.set(source.locator, f);
  return f;
}

/** The folder a session started in, as its first event says, else its
 * workspace. */
const cwdOf = (source: SessionSource): string => {
  const f = foundOf(source);
  return f.meta?.cwd || f.workspace.cwd || "";
};

const within = (dir: string, d: string) => {
  const rel = path.relative(d, dir);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
};

/** A session's project: the name of the folder it started in. */
const projectName = (cwd: string) => {
  const dir = cwd.replace(/[/\\]+$/, "");
  return dir ? baseName(dir) : "";
};

function mayHaveStartedIn(source: SessionSource, dir: string): boolean {
  const cwd = cwdOf(source);
  return !!cwd && within(path.resolve(cwd), path.resolve(dir));
}

function projectOf(source: SessionSource): string | null {
  const cwd = cwdOf(source);
  return cwd ? projectName(cwd) : null;
}

/** Whether a session is of the project `project`, in any case. */
function mayBelongTo(source: SessionSource, project: string): boolean {
  return (projectOf(source) ?? "").toLowerCase() === project.toLowerCase();
}

// --- Reading -----------------------------------------------------------------

/** A tool's name as a call gives it: an MCP tool's as Claude Code names
 * one, by its server and its own name; another by its name. */
function toolName(name: unknown, server: unknown, tool: unknown): string | null {
  const s = str(server),
    t = str(tool);
  return s && t ? `mcp__${s}__${t}` : str(name);
}

/** A call's arguments, parsed where they are a JSON text. */
function argumentsOf(v: unknown): unknown {
  if (typeof v !== "string") return v ?? null;
  try {
    return JSON.parse(v);
  } catch {
    return v;
  }
}

// The events of the kinds Copilot writes that the reader knows, by their
// namespace: those it does not read are counted as unread, and an event of
// any other as unknown.
const KNOWN =
  /^(?:session|user|assistant|agent|model|tool|program|tool_search|skill|sandbox|subagent|hook|system|instruction|permission|user_input|elicitation|sampling|mcp|mcp_app|ui|external_tool|command|commands|capabilities|pending_messages|ide|workflow|exit_plan_mode|human_response|auto_mode_switch|auto_mode_recovery|auto_mode_recovery_consent|session_limits_exhausted)\.|^(?:abort|prompt_cache_\w+)$/;

// The events read, by what a line of each holds: null for one that places
// the others, or is rare, which is always read.
const HOLDS: Readonly<Record<string, LineHolds | null>> = {
  "session.start": null,
  "session.resume": null,
  "session.context_changed": null,
  "session.model_change": null,
  "session.title_changed": null,
  "user.message": null,
  "subagent.started": null,
  "subagent.configured": null,
  "assistant.message": "response",
  "tool.execution_start": "response",
  "tool.execution_complete": "result",
  "session.usage_record": "response",
  "session.compaction_complete": null,
  abort: "response",
};

/** The events that change where an agent works, and with what. */
const SETTINGS = new Set([
  "session.start",
  "session.resume",
  "session.context_changed",
  "session.model_change",
  "subagent.configured",
]);

/** Where an agent works, and with what. */
interface Where {
  cwd: string | null;
  branch: string | null;
  model: string | null;
  effort: string | null;
}

/** A call as a session's file names it: its tool, its arguments, when it
 * was made, and the agent that made it; and where that agent was, as a
 * read found it. */
interface Asked {
  name: string | null;
  input: unknown;
  t: number | null;
  agent: string;
  where?: Where;
  message?: string | null;
}

/** The calls of a session's file, by their ids, as a read takes them, not
 * from a copy or an untimed line unless no other names them: those the
 * agents' messages make, the last, with those a message makes; and those
 * an execution names, at its first, with the line of each call's first. */
function callsIn(buf: Buffer): {
  said: Map<string, Asked>;
  requested: Set<string>;
  ran: Map<string, Asked>;
  made: Set<string>;
  ranAt: Map<string, number>;
} {
  const said = new Map<string, Asked>(),
    requested = new Set<string>(),
    ran = new Map<string, Asked>(),
    executed = new Set<string>(),
    made = new Set<string>(),
    ranAt = new Map<string, number>();
  eachLine(buf, (line, n) => {
    const type = typeOf(line);
    if (type !== "assistant.message" && type !== "tool.execution_start") return;
    const o = parsed(line);
    if (!o) return;
    const d = dataOf(o),
      t = timeOf(o.occurredAt) ?? timeOf(o.timestamp),
      agent = str(o.agentId) ?? str(d.parentToolCallId) ?? "";
    const taken = o.ephemeral !== true && o.checkpoint !== true && t !== null;
    if (type === "tool.execution_start") {
      const id = str(d.toolCallId);
      if (!id) return;
      if (!(taken ? executed.has(id) : ran.has(id))) {
        ran.set(id, { name: toolName(d.toolName, d.mcpServerName, d.mcpToolName), input: d.arguments, t, agent });
        if (taken) executed.add(id);
      }
      if (taken && !ranAt.has(id)) ranAt.set(id, n);
      return;
    }
    for (const r of Array.isArray(d.toolRequests) ? d.toolRequests.filter(isDict) : []) {
      const id = str(r.toolCallId);
      if (!id || (!taken && requested.has(id))) continue;
      said.set(id, { name: toolName(r.name, r.mcpServerName, r.mcpToolName), input: r.arguments, t, agent });
      if (taken) {
        requested.add(id);
        made.add(id);
      }
    }
  });
  return { said, requested, ran, made, ranAt };
}

const NONE: LineCalls = { calls: [], results: [] };

/** What a line's event says of calls: those an agent's message makes, or an
 * execution starts, with their tools; the call a result answers. */
function lineCalls(line: Buffer): LineCalls {
  const type = typeOf(line);
  if (type !== "assistant.message" && type !== "tool.execution_start" && type !== "tool.execution_complete")
    return NONE;
  const o = parsed(line);
  if (!o) return NONE;
  const d = dataOf(o);
  if (type === "tool.execution_complete")
    return { calls: [], results: str(d.toolCallId) ? [d.toolCallId as string] : [] };
  if (type === "tool.execution_start")
    return {
      calls: [{ id: str(d.toolCallId), name: toolName(d.toolName, d.mcpServerName, d.mcpToolName) }],
      results: [],
    };
  const asked = Array.isArray(d.toolRequests) ? d.toolRequests.filter(isDict) : [];
  return {
    calls: asked.map((r) => ({ id: str(r.toolCallId), name: toolName(r.name, r.mcpServerName, r.mcpToolName) })),
    results: [],
  };
}

/** The response id a usage record gives the request it counts: the id
 * Copilot gave the call, else one made up from the record's. */
const usageResponse = (o: Dict, u: Dict, session: string, agent: string, n: number): string =>
  str(u.apiCallId) ?? `${COUNTED}${session}/${agent}/${str(o.id) ?? n}`;

/** The requests a session's usage records count, by the id Copilot's
 * service gave each: the response id of each. */
function recordedIn(buf: Buffer, session: string): Map<string, string> {
  const out = new Map<string, string>();
  eachLine(buf, (line, n) => {
    if (typeOf(line) !== "session.usage_record") return;
    const o = parsed(line);
    if (!o || o.ephemeral === true || o.checkpoint === true) return;
    const d = dataOf(o),
      u = isDict(d.usage) ? d.usage : {};
    const service = str(u.serviceRequestId);
    if (service) out.set(service, usageResponse(o, u, session, str(o.agentId) ?? str(d.parentToolCallId) ?? "", n));
  });
  return out;
}

/** A count of tokens, a whole number of at least 0. */
const count = (v: unknown): number => (typeof v === "number" && v >= 0 ? Math.trunc(v) : 0);

/** The order sessions are read and handed on in: by creation. */
const order = (sources: SessionSource[]): SessionSource[] =>
  [...sources].sort((a, b) => (a.created ?? a.updated) - (b.created ?? b.updated));

/** Reads the sessions given, each with the subagents its file names. */
function read(
  sources: SessionSource[],
  onRecord: (record: SourceRecord) => void,
  select: LineSelection = () => true,
): ReadResult {
  const sessions = new Map<string, Session>();
  const coverage: Coverage[] = [];
  for (const src of order(sources)) {
    const f = foundOf(src);
    const started = f.meta?.cwd || f.workspace.cwd || null;
    const s: Session = {
      host: "copilot",
      id: src.id,
      source: src,
      folder: null,
      project: projectName(started ?? ""),
      start: null,
      end: null,
      cwd: started,
      cwds: new Set(started ? [started] : []),
      client: f.workspace.client,
      version: null,
      title: f.workspace.title,
      name: null,
      copiedTitle: null,
      copiedName: null,
      fork: null,
    };
    sessions.set(src.id, s);
    const cov: Coverage = {
      locator: src.locator,
      session: src.id,
      agent: "",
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
    // Whether the line being read is one the read leaves, read only for
    // what it places.
    let quiet = false;
    const unread = (what: string) => quiet || (cov.unread[what] = (cov.unread[what] ?? 0) + 1);
    let buf: Buffer;
    try {
      buf = fs.readFileSync(src.locator);
    } catch (e) {
      cov.error = reasonOf(e);
      continue;
    }
    // The subagents whose records are handed on: all, or for a read
    // narrowed to some, those and any the file does not say it started.
    const given = new Set(src.subagents.map((p) => p.id));
    const scan = scanOf(src.locator);
    const listed = new Set(scan.agents.map((a) => a.id));
    const handsOn = (agent: string) => agent === "" || !src.narrowed || given.has(agent) || !listed.has(agent);
    const choice = select(src.locator);
    const wants = (line: Buffer, holds: LineHolds | null) =>
      holds === null || choice === true ? true : choice === false ? false : choice(line, holds);
    // The calls of the file, read from their bytes once a result or an
    // execution needs them, which a read may leave unparsed.
    let index: ReturnType<typeof callsIn> | null = null;
    const calls = () => (index ??= callsIn(buf));
    // The requests the file's usage records count, read once a compaction
    // needs them.
    let recorded: Map<string, string> | null = null;
    const recordedOf = () => (recorded ??= recordedIn(buf, src.id));
    let turn: string | null = null;
    // What each agent works in and with: the main agent's; and a
    // subagent's, where the call that started it was last requested, or
    // one with no start the main agent's, but for what its own events, its
    // starts and its configuration changed since, the last written
    // counting. The agent of the line being read's, as it is.
    type Setting = Partial<Where>;
    const main: Where = { cwd: started, branch: null, model: null, effort: null };
    const origin = new Map<string, Setting>(),
      own = new Map<string, Setting>();
    // The subagents each call started first, which start where its last
    // request read was made: where the agent that made it is, till one is.
    const startedBy = new Map<string, string[]>();
    let cwd = started,
      branch: string | null = null,
      model: string | null = null,
      effort: string | null = null;
    const whereOf = (agent: string): Where => {
      const a: Setting = (agent && own.get(agent)) || {},
        b: Setting = (agent && origin.get(agent)) || {};
      const pick = <K extends keyof Where>(k: K) => (k in a ? a[k] : k in b ? b[k] : main[k]) as Where[K];
      return { cwd: a.cwd ?? b.cwd ?? main.cwd, branch: pick("branch"), model: pick("model"), effort: pick("effort") };
    };
    const use = (agent: string) => {
      ({ cwd, branch, model, effort } = agent ? whereOf(agent) : main);
    };
    const set = (agent: string, change: Setting) => {
      if (agent) own.set(agent, { ...own.get(agent), ...change });
      else Object.assign(main, change);
      use(agent);
    };
    // The calls read, by their ids, with the turn each is in; the subagent
    // each call started, the turn each subagent works in, that of its call,
    // and the task it was given.
    const asked = new Map<string, Asked>();
    const turnOfCall = new Map<string, string | null>();
    const agentOfCall = new Map<string, string>();
    const turnOfAgent = new Map<string, string | null>();
    // The tasks each subagent was given, in order, with the call that gave
    // each; said once the subagent's own copy of it is read. And the
    // messages kept that no task matched, with the turn each is in: a copy
    // written before its start, maybe, which a start in that turn matches.
    type Kept = { call: string | null; text: string; turn: string | null; matched: boolean };
    const tasksOf = new Map<string, { call: string | null; text: string; said: boolean }[]>();
    const keptOf = new Map<string, Kept[]>();
    // In a file with subagents, a read that leaves a request reads it all
    // the same, giving no record, so that what it places is placed as a
    // full read places it: the turn of each call, and of each subagent.
    // A last line the scan left, being written, is looked into too.
    const unscanned = buf.subarray(Math.min(scan.upto, buf.length));
    const placing =
      choice !== true &&
      (listed.size > 0 || scan.parented || unscanned.includes(STARTED_KEY) || unscanned.includes(PARENT_KEY));
    const emit: typeof onRecord = (r) => {
      if (!quiet) onRecord(r);
    };
    // The calls whose start was taken, by the subagent each started and
    // the call, and the turn each was taken in; and a turn a map holds, in
    // none too, else another.
    const taken = new Map<string, string | null>();
    const turnIn = (m: Map<string, string | null>, key: string, other: string | null) => {
      const got = m.get(key);
      return got === undefined ? other : got;
    };
    /** Reads a call's request: where it was made, which is where the
     * subagents it started start. A copy of a message's request, read
     * already, changes nothing. */
    const ask = (call: string, a: Asked, message: string | null) => {
      if (message !== null && asked.get(call)?.message === message) return;
      const where = { cwd, branch, model, effort };
      asked.set(call, { ...a, where, message });
      for (const id of startedBy.get(call) ?? []) origin.set(id, where);
    };
    const askedOf = (call: string): Asked | undefined =>
      asked.get(call) ??
      (calls().requested.has(call) ? calls().said.get(call) : undefined) ??
      calls().ran.get(call) ??
      calls().said.get(call);
    const place = (agent: string, context: unknown) => {
      if (!isDict(context)) return;
      const at = folder(context.cwd);
      if (at) {
        set(agent, { cwd: at });
        if (!agent) s.cwds.add(at);
      }
      if (typeof context.branch === "string") set(agent, { branch: context.branch || null });
    };
    /** What an event changes of a model and its effort: the effort it
     * names, none where it names it null. */
    const chosen = (d: Dict, model: string): Setting => ({
      ...(str(d[model]) && { model: str(d[model]) }),
      ...("reasoningEffort" in d && { effort: str(d.reasoningEffort) }),
    });
    eachLine(buf, (line, n) => {
      cov.lines = n;
      quiet = false;
      const type = typeOf(line);
      if (!Object.hasOwn(HOLDS, type)) {
        if (KNOWN.test(type)) unread(type);
        else if (type) cov.unknown[type] = (cov.unknown[type] ?? 0) + 1;
        // A line whose type is not where Copilot writes it is read to say
        // whether it is an event at all.
        else if (!parsed(line)) {
          cov.malformed.count++;
          if (cov.malformed.lines.length < 5) cov.malformed.lines.push(n);
        } else cov.unknown["?"] = (cov.unknown["?"] ?? 0) + 1;
        return;
      }
      if (!wants(line, HOLDS[type])) {
        cov.unwanted++;
        if (!placing || (type !== "assistant.message" && type !== "tool.execution_start")) return;
        quiet = true;
      }
      const o = parsed(line);
      if (!o) {
        if (quiet) return;
        cov.malformed.count++;
        if (cov.malformed.lines.length < 5) cov.malformed.lines.push(n);
        return;
      }
      // An event only shown as it happened, or a copy of history a
      // checkpoint holds, is not the session's history.
      if (o.ephemeral === true || o.checkpoint === true) return void unread(type);
      // A subagent's event copied into its session's file later says when
      // it happened.
      const t = timeOf(o.occurredAt) ?? timeOf(o.timestamp);
      if (t === null) {
        if (!quiet) cov.untimed++;
        return;
      }
      const d = dataOf(o);
      if (type === "subagent.started") {
        // A subagent works in the turn of the call that started it, or that
        // gave it more work, and was told what that call asked of it, at
        // that call's time.
        const id = startedAgent(o),
          call = str(d.toolCallId);
        if (!id) return;
        const given = call ? turnOfCall.get(call) : undefined;
        if (call) agentOfCall.set(call, id);
        // The model it works with, where a start names it; a start written
        // again does not name it again.
        if (str(d.model) && !(call && taken.has(`${id} ${call}`))) own.set(id, { ...own.get(id), model: str(d.model) });
        // A start written again, or by a call not written yet, of a subagent
        // already started keeps its turn and task.
        if (turnOfAgent.has(id) && (given === undefined || taken.has(`${id} ${call}`))) return;
        const by = call ? askedOf(call) : undefined;
        if (!turnOfAgent.has(id)) {
          origin.set(id, (call && asked.get(call)?.where) || whereOf(by?.agent ?? ""));
          if (call) {
            const ids = startedBy.get(call);
            if (ids) ids.push(id);
            else startedBy.set(call, [id]);
          }
        }
        const inTurn = given === undefined ? turn : given;
        if (call) taken.set(`${id} ${call}`, inTurn);
        turnOfAgent.set(id, inTurn);
        const input = argumentsOf(by?.input);
        const text = isDict(input) ? (str(input.prompt) ?? str(input.description)) : null;
        if (!text || !handsOn(id)) return;
        // Its copy, kept already in this start's turn, written before it:
        // under this call, one this subagent had before, or none.
        const tasks = tasksOf.get(id) ?? [];
        const copy = (keptOf.get(id) ?? []).find(
          (m) =>
            !m.matched &&
            m.text === text &&
            m.turn === inTurn &&
            (m.call === null || m.call === call || tasks.some((x) => x.call === m.call)),
        );
        if (copy) copy.matched = true;
        tasksOf.set(id, tasks);
        tasks.push({ call: call ?? null, text, said: !!copy });
        if (copy) return;
        use(id);
        emit({
          session: src.id,
          agent: id,
          t: by?.t ?? t,
          locator: src.locator,
          line: n,
          copied: false,
          type: "message",
          id: null,
          role: "user",
          kind: "task",
          text,
          turn: inTurn,
          queued: false,
          response: null,
          cwd,
          branch,
        });
        return;
      }
      const agent = str(o.agentId) ?? str(d.parentToolCallId) ?? "";
      use(agent);
      // One of a subagent not handed on, read only for what it places, and
      // where it works, which a subagent it starts starts from.
      if (!handsOn(agent)) {
        if (!quiet) cov.unwanted++;
        if (type !== "assistant.message" && type !== "tool.execution_start" && !SETTINGS.has(type)) return;
        quiet = true;
      }
      if (!quiet) {
        if (s.folder === null) s.folder = path.dirname(src.locator);
        s.start = s.start === null ? t : Math.min(s.start, t);
        s.end = s.end === null ? t : Math.max(s.end, t);
      }
      // An event of a subagent given more work later may be written after
      // that: it names the call it works for, in whose turn its start set
      // it, before any turn too; else in that call's turn, or the turn
      // being read.
      const parent = str(d.parentToolCallId);
      const inTurn = !agent
        ? turn
        : parent
          ? turnIn(taken, `${agent} ${parent}`, turnIn(turnOfCall, parent, turn))
          : turnIn(turnOfAgent, agent, turn);
      const base = { session: src.id, agent, t, locator: src.locator, line: n, copied: false };
      const usage = (u: Dict, response: string) => {
        const asked = str(u.reasoningEffort) ?? effort;
        emit({
          ...base,
          type: "usage",
          response,
          scope: "response",
          model: str(u.responseModel) ?? str(u.model) ?? model,
          // Copilot's input counts what was read from the cache and
          // written to it.
          input: Math.max(0, count(u.inputTokens) - count(u.cacheReadTokens) - count(u.cacheWriteTokens)),
          output: count(u.outputTokens),
          cacheRead: count(u.cacheReadTokens),
          cacheWrite: count(u.cacheWriteTokens),
          cacheWrite1h: 0,
          webSearches: 0,
          reasoning: count(u.reasoningTokens),
          ...(asked && { effort: asked }),
          fast: false,
          turn: inTurn,
        });
      };
      switch (type) {
        case "session.start":
          if (!agent) s.version = str(d.copilotVersion) ?? s.version;
          place(agent, d.context);
          set(agent, chosen(d, "selectedModel"));
          return;
        case "session.resume":
          place(agent, d.context);
          set(agent, chosen(d, "selectedModel"));
          return;
        case "session.context_changed":
          place(agent, d);
          return;
        case "session.model_change":
          set(agent, chosen(d, "newModel"));
          return;
        case "subagent.configured":
          // The model and effort a subagent runs with, as resolved.
          if (agent && str(d.model))
            own.set(agent, { ...own.get(agent), model: str(d.model), effort: str(d.reasoningEffort) });
          return;
        case "session.title_changed":
          if (!agent && str(d.title)) s.title = str(d.title);
          return;
        case "user.message": {
          const text = typeof d.content === "string" ? d.content : "";
          const id = str(d.messageId) ?? str(o.id);
          if (agent) {
            // Its copy of a task its call or a later one gave it, or any
            // when it names no call, read there already: once each.
            const parent = str(d.parentToolCallId) ?? null;
            const tasks = tasksOf.get(agent) ?? [];
            const from = parent === null ? 0 : tasks.findIndex((x) => x.call === parent);
            const copy = from < 0 ? undefined : tasks.slice(from).find((x) => !x.said && x.text === text);
            if (copy) return void ((copy.said = true), unread(type));
            if (!keptOf.has(agent)) keptOf.set(agent, []);
            keptOf.get(agent)!.push({ call: parent, text, turn: inTurn, matched: false });
            emit({
              ...base,
              type: "message",
              id,
              role: "user",
              kind: "task",
              text,
              turn: inTurn,
              queued: false,
              response: null,
              cwd,
              branch,
            });
            return;
          }
          // The person's words; what the host sent in their place, an
          // autopilot's nudge or a skill's text, is context.
          const source = str(d.source);
          const kind: MessageKind =
            (source === null || source === "user") && d.isAutopilotContinuation !== true && d.agentAuthored !== true
              ? "human"
              : "context";
          // A message opens a turn of its own, which Copilot names; one sent
          // to steer the agent as it works reaches it within the turn.
          const named = str(d.interactionId);
          const steering = d.delivery === "steering" && turn !== null;
          const opens = !steering && (turn === null || (named !== null ? named !== turn : kind === "human"));
          if (opens) {
            turn = named ?? id ?? `l${n}`;
            emit({ ...base, type: "turn", id: turn, inferred: named === null, prompt: null });
          }
          emit({
            ...base,
            type: "message",
            id,
            role: "user",
            kind,
            text,
            turn,
            queued: !opens && kind === "human",
            response: null,
            cwd,
            branch,
          });
          return;
        }
        case "assistant.message": {
          const id = str(d.messageId) ?? str(o.id);
          const response = str(d.apiCallId) ?? id;
          if (str(d.content))
            emit({
              ...base,
              type: "message",
              id,
              role: "agent",
              kind: "text",
              text: d.content as string,
              turn: inTurn,
              queued: false,
              response,
              cwd,
              branch,
            });
          for (const r of Array.isArray(d.toolRequests) ? d.toolRequests.filter(isDict) : []) {
            const call = str(r.toolCallId);
            const name = toolName(r.name, r.mcpServerName, r.mcpToolName);
            if (call) {
              ask(call, { name, input: r.arguments, t, agent }, id);
              turnOfCall.set(call, inTurn);
            }
            emit({
              ...base,
              type: "call",
              id: call,
              name,
              input: argumentsOf(r.arguments),
              message: id,
              turn: inTurn,
              cwd,
              branch,
            });
          }
          return;
        }
        case "tool.execution_start": {
          // A call the agent's message made is read there.
          const call = str(d.toolCallId);
          // A call executed again is read at its first execution.
          if (call && (asked.has(call) || calls().made.has(call) || calls().ranAt.get(call) !== n))
            return void unread(type);
          const name = toolName(d.toolName, d.mcpServerName, d.mcpToolName);
          if (call) {
            ask(call, { name, input: d.arguments, t, agent }, null);
            turnOfCall.set(call, inTurn);
          }
          emit({
            ...base,
            type: "call",
            id: call,
            name,
            input: argumentsOf(d.arguments),
            message: null,
            turn: inTurn,
            cwd,
            branch,
          });
          return;
        }
        case "tool.execution_complete": {
          const call = str(d.toolCallId);
          const tool = call ? (askedOf(call)?.name ?? null) : null;
          const shell = isDict(d.shellExecution) ? d.shellExecution.exitCode : undefined;
          const failed = d.success === false || (typeof shell === "number" && shell !== 0);
          // Its shell's exit code alone tells how the command ended: its
          // success says only that the tool answered.
          const untold = !failed && (tool === "bash" || tool === "powershell") && typeof shell !== "number";
          const content = isDict(d.result)
            ? (d.result.content ?? d.result.detailedContent ?? null)
            : isDict(d.error)
              ? (d.error.message ?? null)
              : null;
          emit({
            ...base,
            type: "result",
            call,
            tool,
            outcome: failed ? "error" : "ok",
            content,
            ...(untold && { untold: true as const }),
            turn: inTurn,
            subagent: call ? (agentOfCall.get(call) ?? scan.agents.find((a) => a.call === call)?.id ?? null) : null,
            run: null,
          });
          return;
        }
        case "session.usage_record": {
          const u = isDict(d.usage) ? d.usage : {};
          usage(u, usageResponse(o, u, src.id, agent, n));
          return;
        }
        case "session.compaction_complete": {
          if (d.success !== true) return void unread(type);
          const id = str(d.compactionAttemptId) ?? str(o.id);
          const u = isDict(d.compactionTokensUsed) ? d.compactionTokensUsed : null;
          const spent = !!u && count(u.inputTokens) + count(u.outputTokens) > 0;
          // The request that made the summary, by the id Copilot's service
          // gave it, which a usage record of it gives too.
          const service = str(d.serviceRequestId);
          const recorded = service === null ? undefined : recordedOf().get(service);
          const request =
            recorded ??
            (spent ? (service ?? str(d.requestId) ?? `${COUNTED}${src.id}/${agent}/compaction/${id ?? n}`) : null);
          const trigger = str(d.trigger);
          emit({
            ...base,
            type: "compaction",
            id,
            request,
            // What started it, where Copilot says; else a compaction asked
            // for with words of focus says so, and one asked for without
            // them is not told from one Copilot did itself.
            manual: trigger !== null ? trigger === "manual" : typeof d.customInstructions === "string" ? true : null,
            tokensBefore: count(d.preCompactionTokens),
          });
          if (str(d.summaryContent))
            emit({
              ...base,
              type: "message",
              id: id && `${id}.summary`,
              role: "user",
              kind: "summary",
              text: d.summaryContent as string,
              turn: inTurn,
              queued: false,
              response: null,
              cwd,
              branch,
            });
          // A usage record of the request counts its tokens already.
          if (u && spent && request && recorded === undefined)
            usage({ ...u, model: str(u.model) ?? str(d.model) }, request);
          return;
        }
        case "abort":
          emit({
            ...base,
            type: "message",
            id: str(o.id),
            role: "user",
            kind: "interruption",
            text: `Aborted: ${str(d.reason) ?? "unknown reason"}`,
            turn: inTurn,
            queued: false,
            response: null,
            cwd,
            branch,
          });
          return;
      }
    });
  }
  return { sessions, coverage };
}

export const copilot: SourceReader = {
  host: "copilot",
  label: "Copilot",
  home,
  writes: () => [path.join(home(), "session-state")],
  discover,
  mayHaveStartedIn,
  mayBelongTo,
  projectOf,
  // Copilot names to the tools it runs no session of theirs.
  current: () => null,
  // An older Copilot keeps no request's usage in its file, and one may keep
  // no subagent's: its cost is not known, rather than none. Copilot keeps
  // no failed request in its file.
  covers: (source) => MAY_COVER.filter((t) => t !== "usage" || usageCounted(scanOf(source.locator))),
  mayCover: MAY_COVER,
  order,
  // A session's subagents are in its own file.
  files: (source) => [source.locator],
  inputs: (source) => {
    const yaml = path.join(path.dirname(source.locator), "workspace.yaml");
    return { files: baseName(source.locator) === "events.jsonl" ? [yaml] : [], values: [] };
  },
  read,
  lineCalls,
};
