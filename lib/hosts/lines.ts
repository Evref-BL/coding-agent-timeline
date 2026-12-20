// What the readers of hosts that write one JSON record a line share: each
// line of a file's bytes, the value of a key in a line's first bytes, when a
// file last changed, and why a file could not be read; what a line's values
// read as; what a read counts of the lines it does not read; the sessions,
// coverage and records a read makes, with what most of them say; where a
// session found started, from the folder its host names; which session a
// subagent found is of; and which turn was open when.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type {
  Coverage,
  LineHolds,
  LineSelection,
  MessageRecord,
  RecordBase,
  ResultRecord,
  Session,
  SessionSource,
  SourceReader,
  SubagentSource,
  UsageRecord,
} from "../sources.ts";
import { baseName } from "../calls.ts";
import { compareStrings, isDict } from "../text.ts";
import type { Dict } from "../text.ts";

/** Each line of a buffer, with its number from 1, until `fn` answers false. */
export function eachLine(buf: Buffer, fn: (line: Buffer, n: number) => void | boolean): void {
  for (let at = 0, n = 1; at < buf.length; n++) {
    let end = buf.indexOf(10, at);
    if (end < 0) end = buf.length;
    let to = end;
    if (to > at && buf[to - 1] === 13) to--;
    if (to > at && fn(buf.subarray(at, to), n) === false) return;
    at = end + 1;
  }
}

/** The string value of the key `key`, as `"key":"`, that starts at or after
 * `from` in the first `head` bytes of a line, and where it ends; "" and -1
 * where none does. */
export function valueAt(line: Buffer, key: Buffer, from = 0, head = 600): [string, number] {
  const i = line.subarray(0, head + key.length).indexOf(key, from);
  if (i < 0) return ["", -1];
  const start = i + key.length,
    end = line.indexOf(34, start);
  return end < 0 ? ["", -1] : [line.toString("latin1", start, end), end];
}

/** When a file last changed, in seconds since the epoch; 0 where it cannot
 * be told. */
export const mtime = (file: string): number => {
  try {
    return fs.statSync(file).mtimeMs / 1000;
  } catch {
    return 0;
  }
};

/** Why a file could not be read: its error's code, else its message. */
export const reasonOf = (e: unknown): string => (e as NodeJS.ErrnoException).code ?? (e as Error).message;

/** A string that is not empty; null for anything else. */
export const str = (v: unknown): string | null => (typeof v === "string" && v ? v : null);

/** A count as a transcript holds it: a whole number of at least 0, 0 for
 * anything else. */
export const count = (v: unknown): number =>
  typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.trunc(v) : 0;

/** The JSON object a line holds; null for one that holds none. */
export function parsed(line: Buffer): Dict | null {
  try {
    const o: unknown = JSON.parse(line.toString("utf8"));
    return isDict(o) ? o : null;
  } catch {
    return null;
  }
}

/** A JSON text's value, else the text. */
export function jsonOr(s: string): unknown {
  try {
    return JSON.parse(s);
  } catch {
    return s;
  }
}

/** A folder as a host writes it: a path, or a file: URL; null for none, or
 * one that is no absolute path. */
export function folder(v: unknown): string | null {
  let f = str(v);
  if (f?.startsWith("file:"))
    try {
      f = fileURLToPath(f);
    } catch {
      return null;
    }
  return f && path.isAbsolute(f) ? f : null;
}

/** The order sessions are read and handed on in: by creation, else by their
 * last change. */
export const order = (sources: SessionSource[]): SessionSource[] =>
  [...sources].sort((a, b) => (a.created ?? a.updated) - (b.created ?? b.updated));

/** A session's project: the name of the folder it started in. */
export const projectName = (cwd: string): string => {
  const dir = cwd.replace(/[/\\]+$/, "");
  return dir ? baseName(dir) : "";
};

/** Whether the folder `dir` is `d` or one under it. */
const within = (dir: string, d: string) => {
  const rel = path.relative(d, dir);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
};

/** Where a reader's sessions found started, and of which project each is,
 * from the folder `cwdOf` says each started in, without reading its
 * records: a project is named as `name` names that folder. */
export function placesBy(
  cwdOf: (source: SessionSource) => string | null | undefined,
  name: (cwd: string) => string = projectName,
): Pick<SourceReader, "mayHaveStartedIn" | "mayBelongTo" | "projectOf"> {
  const projectOf = (source: SessionSource) => {
    const cwd = cwdOf(source);
    return cwd ? name(cwd) : null;
  };
  return {
    mayHaveStartedIn: (source, dir) => {
      const cwd = cwdOf(source);
      return !!cwd && within(path.resolve(cwd), path.resolve(dir));
    },
    // In any case.
    mayBelongTo: (source, project) => (projectOf(source) ?? "").toLowerCase() === project.toLowerCase(),
    projectOf,
  };
}

/** Adds `value` to the list of `key` in `lists`. */
export function addTo<K, V>(lists: Map<K, V[]>, key: K, value: V): void {
  const list = lists.get(key);
  if (list) list.push(value);
  else lists.set(key, [value]);
}

/** The session a transcript is of, from its parent's id: the first parent
 * up, at most 16 up, that was found and whose own parent was not; null where
 * its parent was not found. `found` says which ids were. */
export function sessionOf(
  parent: string | null,
  parentOf: (id: string) => string | null,
  found: (id: string) => boolean,
): string | null {
  let up = parent;
  for (let depth = 0; up && found(up) && depth < 16; depth++) {
    const next = parentOf(up);
    if (!next || !found(next)) return up;
    up = next;
  }
  return null;
}

/** Gives each session found, by its id, the subagents found of it: in the
 * order they started, then by their ids; and their last change, where it
 * is later than its own. */
export function nest(
  sources: ReadonlyMap<string, SessionSource>,
  subagentsOf: ReadonlyMap<string, SubagentSource[]>,
  startOf: (p: SubagentSource) => number,
  changed: (p: SubagentSource) => number,
): void {
  for (const [id, list] of subagentsOf) {
    const s = sources.get(id);
    if (!s) continue;
    list.sort((a, b) => startOf(a) - startOf(b) || compareStrings(a.id, b.id));
    s.subagents = list;
    s.updated = Math.max(s.updated, ...list.map(changed));
  }
}

/** Sessions found, the last changed first, then by their ids. */
export const lastChangedFirst = (sources: Iterable<SessionSource>): SessionSource[] =>
  [...sources].sort((a, b) => b.updated - a.updated || compareStrings(a.id, b.id));

/** The turn open at `t`, of the turns of a session, in the order they
 * opened: the last that opened at or before it; null for none. */
export function openAt(turns: readonly { t: number; id: string }[], t: number): string | null {
  for (let i = turns.length - 1; i >= 0; i--) if (turns[i].t <= t) return turns[i].id;
  return null;
}

/** A session's own transcript, then its subagents'. */
export const partsOf = (src: SessionSource): SubagentSource[] => [
  { id: "", locator: src.locator, run: null },
  ...src.subagents,
];

/** Whether a read parses a line that holds `holds`, of a transcript the
 * read's selection gave `choice` for: a line that places the others, whose
 * `holds` is null, always; another as `choice` says. */
export const wanting =
  (choice: ReturnType<LineSelection>) =>
  (line: Buffer, holds: LineHolds | null): boolean =>
    holds === null || choice === true ? true : choice === false ? false : choice(line, holds);

/** Counts one more `key` in `counts`, and answers how many. */
export const tally = (counts: Record<string, number>, key: string): number => (counts[key] = (counts[key] ?? 0) + 1);

/** Counts a line that is no JSON object, of number `n`: the numbers of the
 * first `keep` are kept. */
export function malformed(cov: Coverage, n: number, keep = 5): void {
  if (cov.malformed.count++ < keep) cov.malformed.lines.push(n);
}

/** Counts a line of number `n` whose type, `type`, the reader does not read:
 * as unread where `known` says the reader knows it; else as unknown, by its
 * type, or as "?" for a JSON object whose type is not where the host writes
 * it; else as malformed. */
export function notRead(
  cov: Coverage,
  type: string,
  line: Buffer,
  n: number,
  known: (type: string) => boolean = () => false,
): void {
  if (known(type)) tally(cov.unread, type);
  else if (type) tally(cov.unknown, type);
  else if (!parsed(line)) malformed(cov, n);
  else tally(cov.unknown, "?");
}

/** Notes that a session wrote at `t`, which may be when it started or when
 * it ended. */
export function saw(s: Session, t: number): void {
  s.start = s.start === null ? t : Math.min(s.start, t);
  s.end = s.end === null ? t : Math.max(s.end, t);
}

/** What a transcript's read says before it reads a line. */
export const newCoverage = (locator: string, session: string, agent: string, byLastChange = false): Coverage => ({
  locator,
  session,
  agent,
  lines: 0,
  malformed: { count: 0, lines: [] },
  unread: {},
  unknown: {},
  untimed: 0,
  unwanted: 0,
  byLastChange,
  error: null,
});

/** A session before its records are read: what `given` says of it, and
 * nothing else. */
export const newSession = (
  host: string,
  id: string,
  source: SessionSource | null,
  given: Partial<Omit<Session, "host" | "id" | "source">> = {},
): Session => ({
  host,
  id,
  source,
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
  ...given,
});

/** A message record, from where it is: not queued, of no response, and
 * written in no folder or branch known, unless given. */
export const messageRecord = (
  base: RecordBase,
  m: Pick<MessageRecord, "id" | "role" | "kind" | "text" | "turn"> &
    Partial<Pick<MessageRecord, "queued" | "response" | "cwd" | "branch">>,
): MessageRecord => ({
  ...base,
  type: "message",
  id: m.id,
  role: m.role,
  kind: m.kind,
  text: m.text,
  turn: m.turn,
  queued: m.queued ?? false,
  response: m.response ?? null,
  cwd: m.cwd ?? null,
  branch: m.branch ?? null,
});

/** A usage record, from where it is: of one response whole, with no cache,
 * web search or reasoning, and not in fast mode, unless given. An effort
 * that is none, and an estimate that is not one, are left out. */
export const usageRecord = (
  base: RecordBase,
  u: Pick<UsageRecord, "response" | "model" | "input" | "output" | "turn"> &
    Partial<Pick<UsageRecord, "scope" | "cacheRead" | "cacheWrite" | "cacheWrite1h" | "webSearches" | "reasoning">> & {
      effort?: string | null;
      fast?: boolean;
      estimated?: boolean;
    },
): UsageRecord => ({
  ...base,
  type: "usage",
  response: u.response,
  scope: u.scope ?? "response",
  model: u.model,
  input: u.input,
  output: u.output,
  cacheRead: u.cacheRead ?? 0,
  cacheWrite: u.cacheWrite ?? 0,
  cacheWrite1h: u.cacheWrite1h ?? 0,
  webSearches: u.webSearches ?? 0,
  reasoning: u.reasoning ?? 0,
  ...(u.effort && { effort: u.effort }),
  fast: u.fast ?? false,
  turn: u.turn,
  ...(u.estimated && { estimated: true }),
});

/** A result record, from where it is: of a call that started no subagent
 * or run, unless given. `untold` is left out where false. */
export const resultRecord = (
  base: RecordBase,
  r: Pick<ResultRecord, "call" | "tool" | "outcome" | "content" | "turn"> &
    Partial<Pick<ResultRecord, "subagent" | "run">> & { untold?: boolean },
): ResultRecord => ({
  ...base,
  type: "result",
  call: r.call,
  tool: r.tool,
  outcome: r.outcome,
  content: r.content,
  turn: r.turn,
  subagent: r.subagent ?? null,
  run: r.run ?? null,
  ...(r.untold && { untold: true as const }),
});
