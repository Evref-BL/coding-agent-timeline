// Antigravity's reader. Its CLI, agy, writes each conversation as steps, one
// JSON object a line, in <home>/brain/<id>/.system_generated/logs/
// transcript_full.jsonl. What the steps do not say, the folder a
// conversation worked in, its title and the conversation it is a subagent
// of, agy keeps in <home>/conversation_summaries.db, a SQLite database. A
// subagent is a conversation of its own. The records are read into the
// shapes of lib/sources.ts.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { baseName } from "../calls.ts";
import { textOf } from "../failures.ts";
import type {
  Coverage,
  LineCalls,
  LineHolds,
  LineSelection,
  ReadResult,
  Session,
  SessionSource,
  SourceReader,
  SourceRecord,
  SubagentSource,
} from "../sources.ts";
import { COUNTED } from "../sources.ts";
import { sqlite } from "../sqlite.ts";
import { compareStrings, isDict } from "../text.ts";
import type { Dict } from "../text.ts";
import { timeOf } from "../time.ts";
import { eachLine, mtime, reasonOf, str, valueAt } from "./lines.ts";

/** Where agy keeps its conversations, on every system. */
const home = (): string => path.join(os.homedir(), ".gemini", "antigravity-cli");

/** A conversation's steps, under its folder in <home>/brain. */
const LOG = path.join(".system_generated", "logs", "transcript_full.jsonl");
const FORMAT_NAME = "antigravity-steps-jsonl";

/** What agy's summary of a conversation says: the folder it worked in, the
 * conversation it is a subagent of, and its title. */
interface Summary {
  cwd: string | null;
  parent: string | null;
  title: string | null;
}

// The summaries last read, by home, while its database has not changed.
const summarized = new Map<string, { stamp: string; byId: Map<string, Summary> }>();

/** A folder as agy names one: a file: URL, or a path; null for one that is
 * no absolute path. */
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

/** The first folder of a summary's workspaces, a JSON list of them. */
function firstFolder(v: unknown): string | null {
  if (typeof v !== "string") return null;
  try {
    const list: unknown = JSON.parse(v);
    return Array.isArray(list) ? (list.map(folder).find((f) => f !== null) ?? null) : folder(list);
  } catch {
    return folder(v);
  }
}

/** The summaries in agy's database `file`, a path or a file: URI, of the
 * columns it has among those read: never a conversation's text. */
function summariesIn(SQLite: typeof import("node:sqlite"), file: string, readOnly: boolean): Map<string, Summary> {
  const out = new Map<string, Summary>();
  const db = new SQLite.DatabaseSync(file, { readOnly });
  try {
    const columnsOf = (table: string) =>
      new Set(
        db
          .prepare(`PRAGMA table_info(${table})`)
          .all()
          .map((r) => r.name),
      );
    const has = columnsOf("conversation_summaries");
    if (!has.has("conversation_id")) return out;
    const columns = [
      "conversation_id",
      ...["workspace_uris", "parent_conversation_id", "title"].filter((c) => has.has(c)),
    ];
    for (const r of db.prepare(`SELECT ${columns.join(", ")} FROM conversation_summaries`).all()) {
      const id = str(r.conversation_id);
      if (id)
        out.set(id, { cwd: firstFolder(r.workspace_uris), parent: str(r.parent_conversation_id), title: str(r.title) });
    }
    const parents = columnsOf("conversation_parents");
    if (parents.has("conversation_id") && parents.has("parent_id"))
      for (const r of db.prepare("SELECT conversation_id, parent_id FROM conversation_parents").all()) {
        const id = str(r.conversation_id),
          parent = str(r.parent_id);
        const s = id ? out.get(id) : undefined;
        if (s && parent) s.parent ??= parent;
      }
  } finally {
    db.close();
  }
  return out;
}

/** The summaries of the conversations under `root`, by their ids; none
 * where this Node has no SQLite, or the database cannot be read. */
function summaries(root: string): Map<string, Summary> {
  const file = path.join(root, "conversation_summaries.db");
  const stamp = stampOf(file);
  const had = summarized.get(root);
  if (had?.stamp === stamp) return had.byId;
  let byId = new Map<string, Summary>();
  const SQLite = fs.existsSync(file) ? sqlite() : null;
  if (SQLite) byId = readSummaries(SQLite, file) ?? byId;
  summarized.set(root, { stamp, byId });
  return byId;
}

/** What tells whether agy's database `file` changed: its and its journal's
 * size, time and inode. */
function stampOf(file: string): string {
  return [file, `${file}-wal`]
    .map((f) => {
      try {
        const st = fs.statSync(f);
        return `${st.size} ${st.mtimeMs} ${st.ino}`;
      } catch {
        return "-";
      }
    })
    .join(" ");
}

/** The summaries in agy's database `file`, read without writing beside it:
 * SQLite opens a database in WAL mode, as agy keeps it, with a journal and
 * an index beside it, even to read. Where no journal holds changes, the
 * file alone is read, as one that does not change, and read again from a
 * copy where it changed as it was read. Else a copy of it and its journal
 * is read. Null where neither reads. */
function readSummaries(SQLite: typeof import("node:sqlite"), file: string): Map<string, Summary> | null {
  dropLeftCopies();
  const stamp = stampOf(file);
  let journal = 0;
  try {
    journal = fs.statSync(`${file}-wal`).size;
  } catch {
    // No journal.
  }
  if (!journal)
    try {
      const read = summariesIn(SQLite, `${pathToFileURL(file).href}?immutable=1`, true);
      // agy may write it as it is read, into its journal or from it.
      if (stampOf(file) === stamp) return read;
    } catch {
      // Being written as it was read: its copy is.
    }
  return readCopy(SQLite, file);
}

/** The start of the name of the folders agy's database is copied to. */
const COPIES = "timeline-agy-summaries-";

/** The summaries in a copy of agy's database `file` and its journal, made
 * in a folder of this user's alone, deleted once read: it holds the
 * conversations' text. A copy that agy changed as it was made, as when its
 * journal went into the database, is made again, once. Null where it does
 * not read. */
function readCopy(SQLite: typeof import("node:sqlite"), file: string): Map<string, Summary> | null {
  let tmp: string | null = null;
  try {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), COPIES));
    const copy = path.join(tmp, "summaries.db");
    for (let again = true; ; again = false) {
      const stamp = stampOf(file);
      fs.copyFileSync(file, copy);
      fs.rmSync(`${copy}-wal`, { force: true });
      try {
        fs.copyFileSync(`${file}-wal`, `${copy}-wal`);
      } catch (e) {
        // Its journal went into it as it was copied, or before.
        if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
      }
      if (!again || stampOf(file) === stamp) break;
    }
    return summariesIn(SQLite, copy, false);
  } catch {
    // Not readable: the conversations' folders are not known.
    return null;
  } finally {
    if (tmp) fs.rmSync(tmp, { recursive: true, force: true });
  }
}

/** How old a folder of a copy of agy's database is when no command reads it
 * any longer: a command takes far less to read one. */
const LEFT_MS = 10 * 60_000;

/** Deletes this user's folders of copies of agy's database that a command
 * stopped as it read them left behind. */
function dropLeftCopies(): void {
  const dir = os.tmpdir();
  let names: string[];
  try {
    names = fs.readdirSync(dir).filter((n) => n.startsWith(COPIES));
  } catch {
    return;
  }
  const uid = process.getuid?.();
  for (const name of names)
    try {
      const at = path.join(dir, name);
      const st = fs.lstatSync(at);
      if (st.isDirectory() && (uid === undefined || st.uid === uid) && Date.now() - st.mtimeMs > LEFT_MS)
        fs.rmSync(at, { recursive: true, force: true });
    } catch {
      // Another command deleted it first, or it is not ours to delete.
    }
}

const TYPE_KEY = Buffer.from('"type":"'),
  TIME_KEY = Buffer.from('"created_at":"'),
  STEP_KEY = Buffer.from('"step_index":');

/** What a step's first bytes say of it: its type, its index and when it was
 * created, read without parsing it. */
interface Head {
  type: string;
  step: number | null;
  t: number | null;
}

function headOf(line: Buffer): Head {
  const i = line.subarray(0, 64).indexOf(STEP_KEY);
  let step: number | null = null;
  if (i >= 0) {
    let n = 0,
      j = i + STEP_KEY.length;
    const from = j;
    for (; j < line.length && line[j] >= 48 && line[j] <= 57; j++) n = n * 10 + line[j] - 48;
    if (j > from) step = n;
  }
  return { type: valueAt(line, TYPE_KEY, 0, 200)[0], step, t: timeOf(valueAt(line, TIME_KEY, 0, 200)[0]) };
}

/** When a conversation's first step was created, read from its first line. */
function firstTime(file: string): number | null {
  try {
    const fd = fs.openSync(file, "r");
    try {
      const b = Buffer.allocUnsafe(1024);
      return headOf(b.subarray(0, fs.readSync(fd, b, 0, b.length, 0))).t;
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return null;
  }
}

/** A conversation found: its id, who wrote it, its session and its
 * subagent there, empty for the session's own agent; when it started; what
 * its summary says; and the home it was found in. */
interface Conversation {
  id: string;
  owner: { session: string; agent: string };
  t: number | null;
  summary: Summary | null;
  root: string;
}
const conversations = new Map<string, Conversation>();
// The conversations each conversation started, by its id.
const childrenOf = new Map<string, string[]>();

/** The conversations under `root`, the last changed first: a subagent's is
 * its parent's subagent where its parent is found, and a session of its own
 * where not. */
function discover(root = home()): SessionSource[] {
  for (const [locator, c] of conversations)
    if (c.root === root) {
      conversations.delete(locator);
      childrenOf.delete(c.id);
    }
  const brain = path.join(root, "brain");
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(brain, { withFileTypes: true });
  } catch {
    return [];
  }
  const sums = summaries(root);
  const byId = new Map<string, string>();
  for (const e of entries) {
    if (!e.isDirectory()) continue;
    const locator = path.join(brain, e.name, LOG);
    if (fs.existsSync(locator)) byId.set(e.name, locator);
  }
  // The session a subagent's conversation is of: its parent's, up to a
  // conversation that is no subagent found here.
  const sessionOf = (id: string): string | null => {
    let up = sums.get(id)?.parent ?? null;
    for (let depth = 0; up && byId.has(up) && depth < 16; depth++) {
      const next = sums.get(up)?.parent ?? null;
      if (!next || !byId.has(next)) return up;
      up = next;
    }
    return null;
  };
  const sources = new Map<string, SessionSource>();
  const subagentsOf = new Map<string, SubagentSource[]>();
  for (const [id, locator] of byId) {
    const session = sessionOf(id);
    const summary = sums.get(id) ?? null;
    const t = firstTime(locator);
    conversations.set(locator, {
      id,
      owner: session ? { session, agent: id } : { session: id, agent: "" },
      t,
      summary,
      root,
    });
    if (summary?.parent && byId.has(summary.parent)) {
      const list = childrenOf.get(summary.parent) ?? [];
      list.push(id);
      childrenOf.set(summary.parent, list);
    }
    if (session) {
      const list = subagentsOf.get(session) ?? [];
      list.push({ id, locator, run: null });
      subagentsOf.set(session, list);
      continue;
    }
    sources.set(id, {
      host: "antigravity",
      id,
      locator,
      folder: path.join(brain, id),
      updated: mtime(locator),
      created: t ?? mtime(locator),
      format: { name: FORMAT_NAME, version: null },
      parent: null,
      subagents: [],
    });
  }
  const startOf = (p: SubagentSource) => conversations.get(p.locator)?.t ?? 0;
  for (const [id, list] of subagentsOf) {
    const s = sources.get(id);
    if (!s) continue;
    list.sort((a, b) => startOf(a) - startOf(b) || compareStrings(a.id, b.id));
    s.subagents = list;
    s.updated = Math.max(s.updated, ...list.map((p) => mtime(p.locator)));
  }
  return [...sources.values()].sort((a, b) => b.updated - a.updated || compareStrings(a.id, b.id));
}

/** A found conversation, its summary read again where discovery did not
 * run. */
function conversationOf(source: SessionSource | SubagentSource): Conversation {
  const known = conversations.get(source.locator);
  if (known) return known;
  const root = home();
  const summary = summaries(root).get(source.id) ?? null;
  const c: Conversation = {
    id: source.id,
    owner: { session: source.id, agent: "" },
    t: firstTime(source.locator),
    summary,
    root,
  };
  conversations.set(source.locator, c);
  return c;
}

const within = (dir: string, d: string) => {
  const rel = path.relative(d, dir);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
};

/** A conversation's project: the name of the folder it worked in. */
const projectName = (cwd: string) => {
  const dir = cwd.replace(/[/\\]+$/, "");
  return dir ? baseName(dir) : "";
};

function mayHaveStartedIn(source: SessionSource, dir: string): boolean {
  const cwd = conversationOf(source).summary?.cwd;
  return !!cwd && within(path.resolve(cwd), path.resolve(dir));
}

function projectOf(source: SessionSource): string | null {
  const cwd = conversationOf(source).summary?.cwd;
  return cwd ? projectName(cwd) : null;
}

/** Whether a conversation is of the project `project`, in any case. */
function mayBelongTo(source: SessionSource, project: string): boolean {
  return (projectOf(source) ?? "").toLowerCase() === project.toLowerCase();
}

// --- Reading -----------------------------------------------------------------

/** The JSON object a line holds; null for one that holds none. */
function parsed(line: Buffer): Dict | null {
  try {
    const o: unknown = JSON.parse(line.toString("utf8"));
    return isDict(o) ? o : null;
  } catch {
    return null;
  }
}

/** A call as a step gives it: its tool, an MCP server's as Claude Code
 * names one, and its arguments, an MCP tool's those it passes on. */
function callOf(c: Dict): { name: string | null; input: unknown } {
  const args = isDict(c.args) ? c.args : typeof c.args === "string" ? parsedText(c.args) : c.args;
  if (c.name === "call_mcp_tool" && isDict(args) && str(args.ServerName) && str(args.ToolName))
    return {
      name: `mcp__${args.ServerName as string}__${args.ToolName as string}`,
      input: typeof args.Arguments === "string" ? parsedText(args.Arguments) : (args.Arguments ?? null),
    };
  return { name: str(c.name), input: args ?? null };
}

/** A JSON text's value, else the text. */
function parsedText(s: string): unknown {
  try {
    return JSON.parse(s);
  } catch {
    return s;
  }
}

const toolCalls = (o: Dict): Dict[] => (Array.isArray(o.tool_calls) ? o.tool_calls.filter(isDict) : []);

// The steps read, by what a line of each holds: null for one that places
// the others, which is always read.
const HOLDS: Readonly<Record<string, LineHolds | null>> = {
  USER_INPUT: null,
  SYSTEM_MESSAGE: null,
  PLANNER_RESPONSE: "response",
  GENERIC: "result",
  ERROR_MESSAGE: "response",
};

/** A call a planner step made: its id, its step and its place there; its
 * tool and arguments; and when it ran, as its result says, else null. */
interface Planned {
  id: string;
  name: string | null;
  input: unknown;
  t: number | null;
}

/** A conversation's lines in the order of its steps, each step's last copy:
 * agy may write a step again later, after steps that follow it. A line that
 * names no step stays after the one before it. The copies a later one
 * stands for are apart. */
interface Steps {
  lines: { n: number; line: Buffer }[];
  superseded: Set<number>;
  count: number;
}

function stepsOf(buf: Buffer): Steps {
  const all: { n: number; line: Buffer; key: number }[] = [];
  const last = new Map<number, number>();
  let key = -1,
    count = 0;
  eachLine(buf, (line, n) => {
    count = n;
    const { step } = headOf(line);
    if (step !== null) {
      key = step;
      last.set(step, n);
    }
    all.push({ n, line, key });
  });
  const superseded = new Set<number>();
  const lines = all.filter((x) => {
    const step = headOf(x.line).step;
    if (step === null || last.get(step) === x.n) return true;
    superseded.add(x.n);
    return false;
  });
  // A stable sort: lines of the same key keep their order.
  lines.sort((a, b) => a.key - b.key);
  return { lines, superseded, count };
}

/** A conversation's calls: by the line of the planner step that made them,
 * by the line of the step that answers each, and by the step of that
 * answer. */
interface Plan {
  made: Map<number, Planned[]>;
  answers: Map<number, Planned>;
  byResult: Map<number, string>;
}

/** A conversation's calls, each answered by the next steps of results after
 * the planner step that made it, in the order of the steps: the calls a
 * prompt comes before get none. */
function planOf(steps: Steps): Plan {
  const made = new Map<number, Planned[]>(),
    answers = new Map<number, Planned>(),
    byResult = new Map<number, string>();
  let pending: Planned[] = [];
  for (const { n, line } of steps.lines) {
    const head = headOf(line);
    if (head.type === "PLANNER_RESPONSE") {
      const o = parsed(line);
      const list = (o ? toolCalls(o) : []).map((c, i) => ({ ...callOf(c), id: `s${head.step ?? n}.${i}`, t: null }));
      made.set(n, list);
      pending = [...list];
    } else if (head.type === "GENERIC") {
      const c = pending.shift();
      if (!c) continue;
      c.t = head.t;
      answers.set(n, c);
      if (head.step !== null) byResult.set(head.step, c.id);
    } else if (head.type === "USER_INPUT") pending = [];
  }
  return { made, answers, byResult };
}

// The plans of the conversations' files, while each has not changed.
const plans = new Map<string, { stamp: string; plan: Plan }>();

/** The plan of the conversation in the file `locator`; null where it cannot
 * be read. */
function planAt(locator: string): Plan | null {
  try {
    const st = fs.statSync(locator);
    const stamp = `${st.size} ${st.mtimeMs} ${st.ino}`;
    const had = plans.get(locator);
    if (had?.stamp === stamp) return had.plan;
    const plan = planOf(stepsOf(fs.readFileSync(locator)));
    plans.set(locator, { stamp, plan });
    return plan;
  } catch {
    return null;
  }
}

/** The ids of a subagent's records: its conversation numbers its steps as
 * its session's does, so its own start with its id's first characters. */
const idsOf = (agent: string) => (agent ? (id: string) => `${agent.slice(0, 8)}.${id}` : (id: string) => id);

/** The ids of the records in the file `locator`: a subagent's, a session's,
 * or, where discovery has not told which, both. */
function idsAt(locator: string): (id: string) => string[] {
  const c = conversations.get(locator);
  const agent = baseName(path.dirname(path.dirname(path.dirname(locator))));
  if (c) return (id) => [idsOf(c.owner.agent)(id)];
  return (id) => [id, idsOf(agent)(id)];
}

/** What a line's step says of calls: a planner step's, each named by its
 * step and its place there; the call a step of results answers, which the
 * steps before it in its file tell. Without the line's file, a planner
 * step's calls are not named, and a result's call is not told. */
function lineCalls(line: Buffer, _holds?: LineHolds, locator?: string): LineCalls {
  const head = headOf(line);
  if (head.type === "GENERIC") {
    const call = locator && head.step !== null ? planAt(locator)?.byResult.get(head.step) : undefined;
    return { calls: [], results: call ? idsAt(locator!)(call) : [] };
  }
  if (head.type !== "PLANNER_RESPONSE") return { calls: [], results: [] };
  const o = parsed(line);
  const ids = locator ? idsAt(locator) : null;
  return {
    calls: (o ? toolCalls(o) : []).flatMap((c, i): LineCalls["calls"] => {
      const name = callOf(c).name;
      return ids && head.step !== null ? ids(`s${head.step}.${i}`).map((id) => ({ id, name })) : [{ id: null, name }];
    }),
    results: [],
  };
}

/** The call a reference names by the step of its result, by its own id; null
 * where `id` names no step of results. */
function named(source: SessionSource, agent: string, id: string): string | null {
  const locator = agent ? source.subagents.find((p) => p.id === agent)?.locator : source.locator;
  const idOf = idsOf(agent);
  const step = /^s(\d+)$/.exec(agent && id.startsWith(idOf("")) ? id.slice(idOf("").length) : id)?.[1];
  const call = locator && step !== undefined ? planAt(locator)?.byResult.get(Number(step)) : undefined;
  return call ? idOf(call) : null;
}

/** A prompt as the person wrote it: what agy put in <USER_REQUEST>, without
 * the time and settings it adds; the whole text where it holds none. */
function promptOf(text: string): string {
  const m = /<USER_REQUEST>([\s\S]*?)<\/USER_REQUEST>/.exec(text);
  return (m ? m[1] : text).trim();
}

/** The lines a step of results starts with: when its tool started, and when
 * it ended. */
const TIMES = /^Created At: (\S+)\r?\n(?:Completed At: (\S+)(?:\r?\n|$))?/;

/** The first line of run_command's answer, once its times are taken off:
 * how its command ended. */
const EXITED = /^(?:The c|C)ommand exited with code (-?\d+)/;

/** How a step of results says its command ended: its exit code, else the
 * first line of run_command's answer; null where it says nothing, as when
 * agy stopped waiting for the command. */
function exitOf(o: Dict, text: string, tool: string | null): number | null {
  if (typeof o.exit_code === "number") return o.exit_code;
  const m = tool === "run_command" ? EXITED.exec(text.trimStart()) : null;
  return m ? Number(m[1]) : null;
}

/** Whether a step of results says its call failed: its status, its error,
 * or the exit code of a command it ran. */
function failed(o: Dict, exit: number | null): boolean {
  return o.status === "ERROR" || !!str(o.error) || (exit !== null && exit !== 0);
}

/** A count of tokens, a whole number of at least 0. */
const count = (v: unknown): number => (typeof v === "number" && v >= 0 ? Math.trunc(v) : 0);

/** The order conversations are read and handed on in: by creation. */
const order = (sources: SessionSource[]): SessionSource[] =>
  [...sources].sort((a, b) => (a.created ?? a.updated) - (b.created ?? b.updated));

/** Reads the conversations given, each with its subagents' after it. */
function read(
  sources: SessionSource[],
  onRecord: (record: SourceRecord) => void,
  select: LineSelection = () => true,
): ReadResult {
  const sessions = new Map<string, Session>();
  const coverage: Coverage[] = [];
  for (const src of order(sources)) {
    const own = conversationOf(src);
    const started = own.summary?.cwd ?? null;
    const s: Session = {
      host: "antigravity",
      id: src.id,
      source: src,
      folder: null,
      project: projectName(started ?? ""),
      start: null,
      end: null,
      cwd: started,
      cwds: new Set(started ? [started] : []),
      client: null,
      version: null,
      title: own.summary?.title ?? null,
      name: null,
      copiedTitle: null,
      copiedName: null,
      fork: null,
    };
    sessions.set(src.id, s);
    // The session's turns, by when they opened: a subagent's records are in
    // the turn that was open when it started.
    const turnsAt: { t: number; id: string }[] = [];
    for (const part of [{ id: "", locator: src.locator, run: null }, ...src.subagents]) {
      const agent = part.id;
      const idOf = idsOf(agent);
      const c = agent ? conversationOf(part) : own;
      const cwd = c.summary?.cwd ?? started;
      if (cwd && !agent) s.cwds.add(cwd);
      let turn: string | null = null;
      if (agent) {
        const t = c.t ?? 0;
        turn = turnsAt.filter((x) => x.t <= t).at(-1)?.id ?? null;
      }
      const cov: Coverage = {
        locator: part.locator,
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
      let buf: Buffer;
      try {
        buf = fs.readFileSync(part.locator);
      } catch (e) {
        cov.error = reasonOf(e);
        continue;
      }
      // The steps in their order, a step agy wrote again in its last copy.
      const steps = stepsOf(buf);
      cov.lines = steps.count;
      if (steps.superseded.size) cov.unread.rewritten = steps.superseded.size;
      let plan: Plan | null = null;
      const planned = () => (plan ??= planOf(steps));
      const choice = select(part.locator);
      const wants = (line: Buffer, holds: LineHolds | null) =>
        holds === null || choice === true ? true : choice === false ? false : choice(line, holds);
      // The subagents this conversation started, which a result may name.
      const children = childrenOf.get(c.id) ?? src.subagents.map((p) => p.id);
      let told = false;
      const each = (line: Buffer, n: number) => {
        const head = headOf(line);
        if (!Object.hasOwn(HOLDS, head.type)) {
          if (head.type) cov.unknown[head.type] = (cov.unknown[head.type] ?? 0) + 1;
          else if (!parsed(line)) {
            cov.malformed.count++;
            if (cov.malformed.lines.length < 5) cov.malformed.lines.push(n);
          } else cov.unknown["?"] = (cov.unknown["?"] ?? 0) + 1;
          return;
        }
        if (!wants(line, HOLDS[head.type])) {
          cov.unwanted++;
          return;
        }
        const o = parsed(line);
        if (!o) {
          cov.malformed.count++;
          if (cov.malformed.lines.length < 5) cov.malformed.lines.push(n);
          return;
        }
        const t = timeOf(o.created_at);
        if (t === null) {
          cov.untimed++;
          return;
        }
        if (s.folder === null && !agent) s.folder = src.folder;
        s.start = s.start === null ? t : Math.min(s.start, t);
        s.end = s.end === null ? t : Math.max(s.end, t);
        const step = typeof o.step_index === "number" ? o.step_index : n;
        const base = { session: src.id, agent, t, locator: part.locator, line: n, copied: false };
        const text = typeof o.content === "string" ? o.content : "";
        switch (head.type) {
          case "USER_INPUT": {
            if (!agent) {
              turn = `s${step}`;
              turnsAt.push({ t, id: turn });
              onRecord({ ...base, type: "turn", id: turn, inferred: true, prompt: null });
              // A subagent given more work works for the turn open then.
            } else turn = turnsAt.filter((x) => x.t <= t).at(-1)?.id ?? turn;
            onRecord({
              ...base,
              type: "message",
              id: idOf(`s${step}`),
              role: "user",
              kind: agent ? "task" : "human",
              text: promptOf(text),
              turn,
              queued: false,
              response: null,
              cwd,
              branch: null,
            });
            told = true;
            return;
          }
          case "SYSTEM_MESSAGE":
            // A subagent's conversation opens with its task; any other is
            // what agy gave the agent to read.
            onRecord({
              ...base,
              type: "message",
              id: idOf(`s${step}`),
              role: "user",
              kind: agent && !told ? "task" : "context",
              text,
              turn,
              queued: false,
              response: null,
              cwd,
              branch: null,
            });
            told = true;
            return;
          case "PLANNER_RESPONSE": {
            // agy names no request: its step does.
            const response = `${COUNTED}${src.id}/${agent}/s${step}`;
            if (["input_tokens", "output_tokens", "cache_read_tokens"].some((k) => typeof o[k] === "number"))
              onRecord({
                ...base,
                type: "usage",
                response,
                scope: "response",
                model: str(o.model),
                // agy's input does not count what was read from the cache.
                input: count(o.input_tokens),
                output: count(o.output_tokens),
                cacheRead: count(o.cache_read_tokens),
                cacheWrite: 0,
                cacheWrite1h: 0,
                webSearches: 0,
                reasoning: 0,
                fast: false,
                turn,
              });
            if (text)
              onRecord({
                ...base,
                type: "message",
                id: idOf(`s${step}`),
                role: "agent",
                kind: "text",
                text,
                turn,
                queued: false,
                response,
                cwd,
                branch: null,
              });
            for (const call of planned().made.get(n) ?? []) {
              const ran = call.name === "run_command" && isDict(call.input) ? folder(call.input.Cwd) : null;
              onRecord({
                ...base,
                t: call.t ?? t,
                type: "call",
                id: idOf(call.id),
                name: call.name,
                input: call.input,
                message: text ? idOf(`s${step}`) : null,
                turn,
                cwd: ran ?? cwd,
                branch: null,
              });
            }
            return;
          }
          case "GENERIC": {
            const call = planned().answers.get(n) ?? null;
            // agy writes first when the tool started and ended, which the
            // call and its result keep as their times.
            const head = TIMES.exec(text);
            const body = head ? text.slice(head[0].length) : text;
            const said = body || (str(o.error) ?? "");
            const exit = exitOf(o, body, call?.name ?? null);
            const end = timeOf(head?.[2]);
            if (end !== null && end > t) s.end = Math.max(s.end, end);
            onRecord({
              ...base,
              t: end !== null && end >= t ? end : t,
              type: "result",
              call: call ? idOf(call.id) : null,
              tool: call?.name ?? null,
              outcome: failed(o, exit) ? "error" : "ok",
              content: body || (o.error ?? null),
              turn,
              subagent: call?.name === "invoke_subagent" ? (children.find((id) => said.includes(id)) ?? null) : null,
              run: null,
              // agy waited no longer than WaitMsBeforeAsync for it.
              ...(call?.name === "run_command" && exit === null && !failed(o, exit) && { untold: true as const }),
            });
            return;
          }
          case "ERROR_MESSAGE": {
            // agy says a failed request's attempt and status in its words.
            const error = textOf(o.error) || text;
            onRecord({
              ...base,
              type: "api-error",
              id: idOf(`s${step}`),
              attempt: Number(/\battempt (\d+)/i.exec(error)?.[1] ?? 0),
              retries: 0,
              reason: /\bHTTP (\d{3})\b/.exec(error)?.[1] ?? "",
            });
            return;
          }
        }
      };
      for (const { n, line } of steps.lines) each(line, n);
    }
  }
  return { sessions, coverage };
}

export const antigravity: SourceReader = {
  host: "antigravity",
  label: "Antigravity",
  home,
  writes: () => [path.join(home(), "brain")],
  discover,
  mayHaveStartedIn,
  mayBelongTo,
  projectOf,
  // agy names to the tools it runs no conversation of theirs known here.
  current: () => null,
  covers: () => ["turn", "message", "call", "result", "usage", "api-error"],
  order,
  files: (source) => [source.locator, ...source.subagents.map((p) => p.locator)],
  // What the summaries say of the conversation and its subagents.
  inputs: (source) => ({
    files: [],
    values: [source, ...source.subagents].flatMap((p) => {
      const sum = conversationOf(p).summary;
      return [sum?.cwd ?? null, sum?.parent ?? null, sum?.title ?? null];
    }),
  }),
  read,
  lineCalls,
  named,
};
