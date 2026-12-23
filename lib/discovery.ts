// Where the sessions are: every host's on this machine, or a page's, and
// which of them a session, a reference or a set of sessions needs read. The
// agent commands, the build and the report command find sessions here alone.
import fs from "node:fs";
import { READERS } from "./hosts/index.ts";
import { isPageSource, pageReader, readPage } from "./page-source.ts";
import { findRecords, isRecordsSource, recordsReader } from "./records.ts";
import { copiesOf, locatorsOf } from "./sources.ts";
import { readStored } from "./store.ts";
import type { Tail } from "./follow.ts";
import type {
  HomeRead,
  HostName,
  LineSelection,
  ReadResult,
  Session,
  SessionSource,
  SourceReader,
  SourceRecord,
  SubagentSource,
} from "./sources.ts";
import { localDay } from "./time.ts";

/** A reference's text. */
export const refOf = (host: HostName, session: string, agent = "", id = "") =>
  [`${host}:${session}`, agent, id].filter(Boolean).join("/");

/** An answer for what cannot be found, and why: `absent`, no transcript of
 * that session on this machine; `no-record`, its session holds no record of
 * that id; `ambiguous`, the start of an id that several sessions share, or
 * a record that copies of its session's transcript tell differently;
 * `unreadable`, its transcript is here and cannot be read. */
export interface Missing {
  ref: string;
  error: "absent" | "no-record" | "ambiguous" | "unreadable";
  message: string;
  candidates?: string[];
  copies?: string[];
  /** The transcripts that hold a record of that id and tell it apart, or
   * those that cannot be read. */
  files?: string[];
}

/** A Missing, thrown by what reads a scope and caught by the operation. */
export class NotFound extends Error {
  readonly missing: Missing;
  constructor(missing: Missing) {
    super(missing.message);
    this.missing = missing;
  }
}

/** Each host's sessions on this machine, the last changed first. */
export function discoverAll(): SessionSource[] {
  return Object.values(READERS)
    .flatMap((r) => r.discover())
    .sort((a, b) => b.updated - a.updated);
}

let claudeHomes: readonly string[] | null = null;

/** Reads these homes of Claude Code in place of the one it uses here, as a
 * person asked; null for that one again. Everything that finds sessions here
 * then finds theirs. */
export function chooseClaudeHomes(homes: readonly string[] | null): void {
  claudeHomes = homes;
  READERS.claude.choose!(homes);
}

/** The homes chosen, as they were given, for a thread of this process to read
 * the same; null where none was. */
export const claudeHomesGiven = (): readonly string[] | null => claudeHomes;

/** Of each home chosen, what the last look found there; null where none was
 * chosen. */
export const homesChosen = (): HomeRead[] | null =>
  Object.values(READERS).reduce((got: HomeRead[] | null, r) => got ?? r.chosen?.() ?? null, null);

/** What is not read of the homes chosen, in a line each. */
export const homesWarnings = (): string[] =>
  (homesChosen() ?? []).flatMap((h) => (h.error ? [`${h.home} is not read whole: ${h.error}`] : []));

/** Where the sessions read are, where not this machine's hosts: a page of
 * the timeline, or records files, a folder of them or one. */
export interface Place {
  page?: string;
  records?: string;
}

/** The sessions a scope reads: its page's, its records files', else this
 * machine's. */
export const discover = (o: Place): SessionSource[] =>
  o.page !== undefined
    ? readPage(o.page).sources
    : o.records !== undefined
      ? findRecords(o.records).sources
      : discoverAll();

/** The reader of a source: its page's, its records file's, else its host's. */
export const readerOf = (s: SessionSource): SourceReader =>
  isPageSource(s) ? pageReader : isRecordsSource(s) ? recordsReader : READERS[s.host];

/** A host's name, as a person reads it: its own word where it is none whose
 * transcripts are read here. */
export const labelOf = (host: HostName): string => (Object.hasOwn(READERS, host) ? READERS[host].label : host);

/** The sessions of the hosts whose transcripts can be read as they grow, for
 * what looks at the present. */
export const growing = (): SessionSource[] => Object.values(READERS).flatMap((r) => (r.tail ? r.discover() : []));

/** The names of those hosts. */
export const growingHosts = (): string[] => Object.values(READERS).flatMap((r) => (r.tail ? [r.label] : []));

/** Reads a transcript of a session as it grows, from about its last `last`
 * bytes; null for one that does not. */
export const tailOf = (source: SessionSource, part: SubagentSource, last: number): Tail | null =>
  readerOf(source).tail?.(source, part, last) ?? null;

/** What reading sources says: their sessions, and the transcripts that could
 * not be read, by locator, with why. */
export interface Read {
  sessions: Map<string, Session>;
  failed: Map<string, string>;
}

/** The sessions a read saw every record of, so that their last record
 * with a time is when they ended. A read that skipped lines may have left
 * the last ones unread. */
export const readWhole = new WeakSet<Session>();

/** Reads sources of any host, handing on each record; null reads what the
 * sessions are alone. A read that takes
 * `lean` records takes each session's from the store, which keeps it between
 * commands and reads it again only when what it depends on has changed. Its
 * records leave out the content of a result that succeeded, but where it
 * names a pull request or a commit; its sessions are read whole, whatever
 * `select` takes; and a session gives the records a read of every session
 * gives it, whichever were asked for. */
export function readAll(
  sources: SessionSource[],
  onRecord: ((r: SourceRecord) => void) | null,
  select?: LineSelection,
  { lean = false }: { lean?: boolean } = {},
): Read {
  const sessions = new Map<string, Session>();
  const failed = new Map<string, string>();
  const byReader = new Map<SourceReader, SessionSource[]>();
  for (const s of sources) byReader.set(readerOf(s), [...(byReader.get(readerOf(s)) ?? []), s]);
  for (const [reader, list] of byReader) {
    // Without the store, a read that takes lean records reads its sessions
    // whole too: what it answers is the same.
    const got = readBy(reader, list, onRecord, {
      lean,
      select: lean && reader !== pageReader ? undefined : select,
    });
    const whole = lean || select === undefined;
    for (const [id, s] of got.sessions) {
      sessions.set(id, s);
      if (whole) readWhole.add(s);
    }
    for (const c of got.coverage) if (c.error !== null) failed.set(c.locator, c.error);
  }
  return { sessions, failed };
}

/** Reads one reader's sessions, from the store where `lean` records do. A
 * session with several transcripts is read from each, and is one: a record
 * they share is the first's, as a fork's copies are its parent's. */
export function readBy(
  reader: SourceReader,
  list: SessionSource[],
  onRecord: ((r: SourceRecord) => void) | null,
  { lean, select, exact }: { lean: boolean; select?: LineSelection; exact?: boolean },
): Pick<ReadResult, "sessions" | "coverage"> {
  const each = list.flatMap(copiesOf);
  const got = (lean && stored(reader, each, onRecord)) || reader.read(each, onRecord ?? (() => {}), select, { exact });
  for (const s of list) {
    const read = s.copies && got.sessions.get(s.id);
    if (read) read.source = s;
  }
  return got;
}

/** What the store gives of a host's sessions, read with every session of
 * the host; null, having read nothing, for a page's or a records file's, a
 * read of some of a session's subagents, which the store does not keep
 * apart, or where one given is not among the host's, or there is no
 * store. */
export function stored(
  reader: SourceReader,
  sources: SessionSource[],
  onRecord: ((r: SourceRecord) => void) | null,
): ReturnType<typeof readStored> {
  if (reader === pageReader || reader === recordsReader || !sources.length || sources.some((s) => s.narrowed))
    return null;
  const all = reader.discover().flatMap(copiesOf);
  const found = new Set(all.map((s) => s.locator));
  if (!sources.every((s) => found.has(s.locator))) return null;
  return readStored(reader, sources, all, onRecord);
}

/** The files these sessions' records name: their own, their subagents', and
 * a Codex thread's later rollouts. */
export const filesOf = (sources: SessionSource[]): Set<string> =>
  new Set(sources.flatMap((s) => [...locatorsOf(s), ...readerOf(s).files(s)]));

/** A session as a reference names it: its host, where given, and its id or
 * the start of it, or a Codex thread's short id, the end of it. */
export interface SessionSpec {
  host?: HostName;
  session: string;
}

/** The sessions a spec names among those found: the one whose whole id it
 * is, else every one whose id starts with it, or a Codex thread's that ends
 * with it; none for an empty spec. */
export function matching(found: SessionSource[], spec: SessionSpec): SessionSource[] {
  const id = spec.session.toLowerCase();
  if (!id) return [];
  const ofHost = (s: SessionSource) => spec.host === undefined || s.host === spec.host;
  const exact = found.filter((s) => ofHost(s) && s.id.toLowerCase() === id);
  // A Codex thread's id starts with its time: its short id is its end.
  return exact.length
    ? exact
    : found.filter(
        (s) =>
          ofHost(s) && (s.id.toLowerCase().startsWith(id) || (s.host === "codex" && s.id.toLowerCase().endsWith(id))),
      );
}

/** The session a spec names among those found; a NotFound where none or
 * several do, which names the forks holding copies of an absent one's
 * records, unless `copies` is false. */
export function findSource(found: SessionSource[], spec: SessionSpec, given: string, copies = true): SessionSource {
  const matches = matching(found, spec);
  if (matches.length === 1) return matches[0];
  if (matches.length > 1) {
    throw new NotFound({
      ref: given,
      error: "ambiguous",
      message: `${matches.length} sessions' ids start with ${spec.session}: give more of it`,
      candidates: matches.slice(0, 5).map((s) => refOf(s.host, s.id)),
    });
  }
  throw new NotFound(absent(found, spec, given, copies ? forksHolding(found, spec) : []));
}

/** Where else a session of Claude Code may be: a home not read, or one asked
 * for that could not be. */
function homesNote(): string {
  const chosen = homesChosen();
  if (!chosen) return ", nor one of another Claude Code home, which --claude-home adds";
  const bad = chosen.filter((h) => h.error).map((h) => `${h.home} (${h.error})`);
  return `, nor one of a home not among the ${chosen.length} read${bad.length ? `; not read whole: ${bad.join(", ")}` : ""}`;
}

// How many forks an answer names, at most.
const COPIES = 5;

/** Why a session is not here, and the forks that hold copies of its records. */
export function absent(found: SessionSource[], ref: SessionSpec, given: string, copies: SessionSource[]): Missing {
  if (found.length && isPageSource(found[0]))
    return { ref: given, error: "absent", message: `${found[0].folder} holds no session ${ref.session}` };
  if (found.length && isRecordsSource(found[0]))
    return { ref: given, error: "absent", message: `the records files hold no session ${ref.session}` };
  const oldest = found.reduce((t, s) => Math.min(t, s.updated), Infinity);
  return {
    ref: given,
    error: "absent",
    message:
      `no transcript of session ${ref.session} on this machine: ` +
      (copies.length
        ? `${copies.length === 1 ? "a fork holds" : `${copies.length} forks hold`} copies of some of its records; `
        : "") +
      (found.length
        ? `the oldest here was last active on ${localDay(oldest)}, and the host deletes them after a while;`
        : "there is none here;") +
      " a session of another machine is not here" +
      (ref.host === undefined || ref.host === "claude" ? homesNote() : ""),
    ...(copies.length && { copies: copies.slice(0, COPIES).map((s) => refOf(s.host, s.id)) }),
  };
}

// What of a transcript is looked at for the session a fork copied: a fork's
// transcript starts with its parent's records.
const HEAD = 1 << 20;

/** Whether the first bytes of a transcript of `host` hold `needle`. */
function headHolds(file: string, needle: Buffer, host: HostName): boolean {
  const reader = READERS[host];
  if (reader.bytes)
    try {
      return reader.bytes(file, HEAD).includes(needle);
    } catch {
      return false;
    }
  let fd: number;
  try {
    fd = fs.openSync(file, "r");
  } catch {
    return false;
  }
  try {
    const buf = Buffer.allocUnsafe(HEAD);
    const n = fs.readSync(fd, buf, 0, HEAD, 0);
    return buf.subarray(0, n).includes(needle);
  } finally {
    fs.closeSync(fd);
  }
}

/** The forks whose transcripts hold copies of records of the session a
 * reference names, the first created first: their records read, not only
 * their bytes, so that a session that merely names it is none. */
export function forksHolding(found: SessionSource[], ref: SessionSpec): SessionSource[] {
  const id = ref.session.toLowerCase();
  const needle = Buffer.from(ref.session);
  // A page and records files hold no copies: their sessions are each whole.
  const candidates = found.filter(
    (s) =>
      (ref.host === undefined || s.host === ref.host) &&
      readerOf(s) === READERS[s.host] &&
      copiesOf(s).some((c) => headHolds(c.locator, needle, s.host)),
  );
  if (!candidates.length) return [];
  const byLocator = new Map(candidates.flatMap((s) => copiesOf(s).map((c) => [c.locator, s] as const)));
  const holders = new Set<SessionSource>();
  readAll(
    candidates.map((s) => narrowed(s, null)),
    (r) => {
      if (r.copied && r.session.toLowerCase().startsWith(id)) holders.add(byLocator.get(r.locator)!);
    },
    () => false,
  );
  return [...holders].sort((a, b) => (a.created ?? a.updated) - (b.created ?? b.updated));
}

/** Where a session and one of its subagents are, as a source to read. */
export const narrowed = (src: SessionSource, part: SubagentSource | null): SessionSource => ({
  ...src,
  subagents: part ? [part] : [],
  narrowed: true,
});

/** The sources to read for the sessions of `ids` among those found: a
 * Claude Code session with the others of its folder, in each home read, which
 * its forks share and whose records they copied; a Codex thread with the threads it was
 * forked from, up its forks; a session of a records file alone, as it holds
 * no other's records. */
export function neededFor(found: SessionSource[], ids: ReadonlySet<string>): SessionSource[] {
  if (found.length && isRecordsSource(found[0])) return found.filter((s) => ids.has(s.id));
  const threads = new Map(found.filter((s) => s.host !== "claude").map((s) => [s.id, s]));
  const chain = new Set<string>();
  for (const id of ids)
    for (let s = threads.get(id); s && !chain.has(s.id); s = s.parent ? threads.get(s.parent) : undefined)
      chain.add(s.id);
  const foldersOf = (s: SessionSource) => copiesOf(s).map((c) => c.folder);
  const folders = new Set(found.filter((s) => s.host === "claude" && ids.has(s.id)).flatMap(foldersOf));
  return found.filter((s) => (s.host === "claude" ? foldersOf(s).some((f) => folders.has(f)) : chain.has(s.id)));
}
