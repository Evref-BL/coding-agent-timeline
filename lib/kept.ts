// What a process that answers many questions keeps of the sessions it read,
// so that questions asked one after another, or together, read each
// transcript once: each session's records, handed on again while nothing
// they depend on has changed. Only the MCP server keeps; the command line
// answers one question and reads as it goes. Design:
// notes/cat-mcp-reads-once.md in the workspace that develops this package.
import { createHash } from "node:crypto";
import fs from "node:fs";
import type { LineSelection, Session, SessionSource, SourceReader, SourceRecord } from "./sources.ts";

/** The files a read read for the sake of the sessions it was given, besides
 * theirs, and what they were then: null where one could not be looked at. */
interface Besides {
  files: string[];
  stamp: string | null;
}

/** What a read gave of one session. */
interface Run {
  locator: string;
  /** Whether it was parsed whole, or only in what places the rest. */
  whole: boolean;
  /** Its files when it was read. */
  stamp: string;
  /** Its place in the order of its read: the runs after it depend on it. */
  at: number;
  /** The link of the run before it in its read, which it depends on; "" for
   * the first. */
  before: string;
  records: SourceRecord[];
  /** The sessions its records name, as its read said them. */
  sessions: Map<string, Session>;
  besides: Besides;
  /** About how many bytes it holds. */
  weight: number;
  /** The read that handed it on last, by its number. */
  used: number;
}

/** At most about this many bytes of records are kept, the least recently
 * used dropped first. */
export const KEEP = 512 * 2 ** 20;
/** A read of more than this many bytes of transcripts, parsed whole, is not
 * kept: it reads as the command line does. */
export const READ_LIMIT = 3 * 2 ** 30;
/** What is kept is dropped after this long without a read that keeps. */
const IDLE = 10 * 60_000;
/** How often a read checks that what it holds still fits, in bytes. */
const STEP = 4 * 2 ** 20;
/** A file read for others' sake that changed this many milliseconds before a
 * read began, or after, may have changed while it was read. */
const SETTLED = 2_000;

let keeping = false,
  limit = KEEP,
  readLimit = READ_LIMIT;
// The runs, by their link: see `link`.
const runs = new Map<string, Run>();
let held = 0,
  reads = 0;
let idle: ReturnType<typeof setTimeout> | undefined;
// The transcripts the last discovery found.
let found: Set<string> | null = null;

/** Keeps what reads that take kept records read, from now on, or no longer:
 * about `bytes` of records at most, of reads of at most `transcripts` bytes
 * of transcripts. */
export function keepReads(on = true, bytes = KEEP, transcripts = READ_LIMIT): void {
  keeping = on;
  limit = bytes;
  readLimit = transcripts;
  found = null;
  if (!on) forget();
}

/** Whether reads that take kept records are kept. */
export const keeps = () => keeping;

/** Drops what is kept. */
export function forget(): void {
  runs.clear();
  held = 0;
  clearTimeout(idle);
}

/** How many sessions' reads are kept, and about how many bytes they hold. */
export const kept = () => ({ runs: runs.size, bytes: held });

/** Notes the sessions a discovery found. Where they are not those found
 * before, what is kept is dropped: a session gone, or found again, may
 * change who wrote first the records of the others. */
export function discovered(sources: readonly SessionSource[]): void {
  if (!keeping) return;
  const now = new Set(sources.map((s) => s.locator));
  if (found !== null && (found.size !== now.size || [...found].some((l) => !now.has(l)))) forget();
  found = now;
}

/** Files as they are, by their paths, sizes, times and inodes; their bytes;
 * and when the last of them was written. Null where one cannot be looked
 * at. */
function stampOf(files: string[]): { stamp: string; bytes: number; changed: number } | null {
  try {
    let bytes = 0,
      changed = 0;
    const stamp = JSON.stringify(
      files.map((f) => {
        const st = fs.statSync(f);
        bytes += st.size;
        changed = Math.max(changed, st.mtimeMs);
        return [f, st.size, st.mtimeMs, st.ctimeMs, st.ino];
      }),
    );
    return { stamp, bytes, changed };
  } catch {
    return null;
  }
}

/** What a session's read depends on, after what the session before it in
 * its read depends on, `before`: whether it is parsed whole, which session
 * it is, and its files as they are. */
const link = (before: string, whole: boolean, locator: string, stamp: string) =>
  createHash("sha256").update(`${before}\0${whole}\0${locator}\0${stamp}`).digest("base64url");

// A character V8 cannot keep in one byte: one above U+00FF.
const WIDE = /[\u0100-\uffff]/;
/** About how many bytes a string holds: two a character where one is wide. */
const sizeOf = (s: string) => (WIDE.test(s) ? 2 : 1) * s.length;

/** About how many bytes a record holds. */
function weigh(r: SourceRecord): number {
  let n = 64;
  for (const v of Object.values(r))
    n += typeof v === "string" ? sizeOf(v) : v !== null && typeof v === "object" ? sizeOf(JSON.stringify(v) ?? "") : 8;
  return n;
}

/** A record as kept: a result that succeeded without its content, which no
 * reader of kept records reads. Handed on to every read that takes it, it is
 * frozen. */
const keptRecord = (r: SourceRecord): SourceRecord =>
  Object.freeze(r.type === "result" && r.outcome === "ok" && r.content != null ? { ...r, content: null } : r);

/**
 * Reads sources of one reader, handing on each record, as `reader.read`
 * does, but from what is kept of each session whose read depends on nothing
 * that changed since; null, having read nothing, where those to parse whole
 * hold more bytes than a kept read may.
 *
 * A session's records depend on its files, on the sessions read before it,
 * which may have written first the records it copied, and on the files read
 * for its sake, such as the session it was forked from. So the sessions are
 * taken in the reader's order. From the first that is not kept as it is now,
 * they are read again, with those before it read for their sake: this gives
 * what a read of them all gives.
 *
 * A kept read parses each session whole, as a selection that is a function
 * only saves a read some lines, or only in what places the rest, where the
 * selection says `false` for all its files. A session whose read failed is
 * not kept.
 */
export function readKept(
  reader: SourceReader,
  sources: SessionSource[],
  onRecord: (r: SourceRecord) => void,
  select?: LineSelection,
): { sessions: Map<string, Session>; failed: Map<string, string> } | null {
  const ordered = reader.order(sources);
  const whole = ordered.map((s) => !select || reader.files(s).some((f) => select(f) !== false));
  const stamps = ordered.map((s) => stampOf(reader.files(s)));
  if (ordered.reduce((n, _, i) => n + (whole[i] ? (stamps[i]?.bytes ?? 0) : 0), 0) > readLimit) return null;
  const read = ++reads;
  clearTimeout(idle);
  idle = setTimeout(forget, IDLE);
  idle.unref?.();
  dropChanged(ordered, stamps);

  // Each session's link, up to one whose files cannot be looked at; and the
  // first session not kept as it is now.
  const links: string[] = [];
  for (const [i, s] of ordered.entries()) {
    const stamp = stamps[i]?.stamp;
    if (stamp === undefined) break;
    links.push(link(links[i - 1] ?? "", whole[i], s.locator, stamp));
  }
  const still = new Map<Besides, boolean>();
  const keptAsIs = (run: Run | undefined) => {
    if (run === undefined) return false;
    if (!still.has(run.besides))
      still.set(run.besides, run.besides.stamp !== null && stampOf(run.besides.files)?.stamp === run.besides.stamp);
    return still.get(run.besides)!;
  };
  let from = 0;
  while (from < links.length && keptAsIs(runs.get(links[from]))) from++;

  // The runs kept are handed on first, then the records read, as they come.
  for (let i = 0; i < from; i++) {
    const run = runs.get(links[i])!;
    run.used = read;
    for (const r of run.records) onRecord(r);
  }
  const failed = new Map<string, string>();
  const fresh = from < ordered.length ? readFrom(reader, ordered, from, whole, onRecord, read, failed) : null;
  const runAt = (i: number) => (i < from ? runs.get(links[i])! : fresh!.runs[i - from]);

  const sessions = new Map<string, Session>();
  const own: [string, Session][] = [];
  for (const [i, source] of ordered.entries())
    for (const [id, s] of runAt(i).sessions)
      if (id === source.id) own.push([id, s]);
      else if (!sessions.has(id)) sessions.set(id, s);
  // A session's own read says it, whatever another's says of it.
  for (const [id, s] of own) sessions.set(id, s);

  // The runs read are kept up to the first that cannot be, as those after
  // it depend on it: one whose files could not be looked at, or whose read,
  // or a file read for its sake, failed.
  if (fresh?.whole)
    for (const run of fresh.runs) {
      if (run.at >= links.length || run.besides.stamp === null) break;
      if (reader.files(ordered[run.at]).some((f) => failed.has(f))) break;
      run.stamp = stamps[run.at]!.stamp;
      run.before = links[run.at - 1] ?? "";
      held -= runs.get(links[run.at])?.weight ?? 0;
      runs.set(links[run.at], run);
      held += run.weight;
    }
  drop(held - limit);
  return { sessions, failed };
}

/** Drops the runs of the sessions given whose files have changed since,
 * and those that depend on them: no read takes them again. */
function dropChanged(ordered: SessionSource[], stamps: ({ stamp: string } | null)[]): void {
  const now = new Map(ordered.map((s, i) => [s.locator, stamps[i]?.stamp]));
  for (const [key, run] of runs)
    if (now.has(run.locator) && now.get(run.locator) !== run.stamp) {
      runs.delete(key);
      held -= run.weight;
    }
  dropOrphans();
}

/** Drops the runs whose run before is no longer kept: a read takes a run
 * only after all those before it. */
function dropOrphans(): void {
  for (let gone = true; gone;) {
    gone = false;
    for (const [key, run] of runs)
      if (run.before !== "" && !runs.has(run.before)) {
        runs.delete(key);
        held -= run.weight;
        gone = true;
      }
  }
}

/** Drops runs until `bytes` are freed, the least recently used first, and
 * of those the last in their read's order, as the others depend on the
 * first; only those of reads before `before`, where given. */
function drop(bytes: number, before = Infinity): void {
  if (bytes <= 0) return;
  const byAge = [...runs].filter(([, r]) => r.used < before).sort(([, a], [, b]) => a.used - b.used || b.at - a.at);
  for (const [key, run] of byAge) {
    if (bytes <= 0) break;
    if (!runs.has(key)) continue;
    runs.delete(key);
    held -= run.weight;
    bytes -= run.weight;
  }
  dropOrphans();
}

/** Reads the sessions `ordered` from `from` on, with those before it read
 * for their sake, handing on each record: a run of each, in their order,
 * and whether they hold their records whole, as what is kept and they fit.
 * Notes the files whose read failed in `failed`. */
function readFrom(
  reader: SourceReader,
  ordered: SessionSource[],
  from: number,
  whole: boolean[],
  onRecord: (r: SourceRecord) => void,
  read: number,
  failed: Map<string, string>,
): { runs: Run[]; whole: boolean } {
  const besides: Besides = { files: [], stamp: null },
    began = Date.now();
  const byFile = new Map<string, Run>();
  const made = ordered.slice(from).map((source, i) => {
    const run: Run = {
      locator: source.locator,
      whole: whole[from + i],
      stamp: "",
      at: from + i,
      before: "",
      records: [],
      sessions: new Map(),
      besides,
      weight: 0,
      used: read,
    };
    for (const f of reader.files(source)) byFile.set(f, run);
    return run;
  });
  // What the read holds must fit with what is kept: past it, the runs of
  // earlier reads are dropped, then the read holds nothing more.
  let weight = 0,
    holding = true,
    next = STEP;
  // The sessions each run's records name, held or not.
  const named = new Map(made.map((run, i) => [run, new Set([ordered[from + i].id])]));
  const fits = () => {
    drop(held + weight - limit, read);
    if (held + weight <= limit) return true;
    for (const run of made) [run.records, run.weight] = [[], 0];
    return false;
  };
  const got = reader.read(
    made.map((_, i) => ordered[from + i]),
    (r) => {
      const run = byFile.get(r.locator);
      if (run === undefined) throw new Error(`a record of ${r.locator}, which no session read names among its files`);
      const k = keptRecord(r);
      onRecord(k);
      named.get(run)!.add(k.session);
      if (!holding) return;
      const w = weigh(k);
      run.records.push(k);
      run.weight += w;
      if ((weight += w) >= next) [holding, next] = [fits(), weight + STEP];
    },
    (f) => byFile.get(f)?.whole ?? true,
    { with: ordered.slice(0, from) },
  );
  holding &&= fits();
  for (const c of got.coverage) if (c.error !== null) failed.set(c.locator, c.error);
  const theirs = new Set(ordered.flatMap((s) => reader.files(s)));
  besides.files = [...new Set(got.besides ?? [])].filter((f) => !theirs.has(f)).sort();
  // Files that changed while they were read are not taken as read.
  const now = stampOf(besides.files);
  besides.stamp = now !== null && now.changed < began - SETTLED ? now.stamp : null;
  for (const run of made)
    for (const id of named.get(run)!) {
      const s = got.sessions.get(id);
      if (s) run.sessions.set(id, s);
    }
  return { runs: made, whole: holding };
}
