/**
 * What the sessions' transcripts hold, read once and kept between commands:
 * each session's records, in a database of the cache folder. A transcript
 * is read again only when it, or one it copied records from, has changed.
 *
 * A session's records depend on its files and on those of the sessions
 * written before it that share records with it, as the one it was forked
 * from: the first to write a record owns it, and the others hold copies. So
 * the store also keeps, of each file, the keys its records may share with
 * another's, and which files share some. A session is read with those before
 * it that share its keys, those sharing theirs included, which gives what a
 * read of every session gives it; its records are kept with what they
 * depended on, and taken again while that has not changed.
 *
 * Records are kept lean: a result that succeeded keeps its content only
 * where it names a pull request, a merge request or a commit, and the
 * opening of an MCP tool's answer or of a command left running, which tell
 * how a check ended; and the size of what is left out. A read that
 * needs every answer reads the transcripts. Messages are whole: the store
 * holds prompts, so only its user can read its file.
 */
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import type { DatabaseSync, StatementSync } from "node:sqlite";
import { BACKGROUND, openingOf, textOf } from "./failures.ts";
import { cacheDir } from "./forge-cache.ts";
import { ALREADY_OPEN, MR_URL, PR_URL } from "./forges.ts";
import { COMMIT_OUT } from "./git.ts";
import { packageVersion } from "./package-version.ts";
import { readable } from "./probe.ts";
import { told } from "./sources.ts";
import { tailOf } from "./follow.ts";
import type { Following } from "./follow.ts";
import type { Coverage, ReadResult, Session, SessionSource, SourceReader, SourceRecord } from "./sources.ts";
import { sqlite } from "./sqlite.ts";
import { compactionRequests } from "./telemetry.ts";
import { compareStrings } from "./text.ts";

/** Where the store is: `off` for none between commands, or its folder; the
 * cache folder unless given. */
export const CACHE_ENV = "CODING_AGENT_TIMELINE_CACHE";

/** The shape of the store's tables. A store of another is made anew. */
const FORMAT = 7;
/** How much of the transcripts is read before what they hold is kept: a
 * first read that is stopped goes on from there, and holds no more. */
const READ = 2 ** 30;
/** How long a command waits for another that writes the store, in
 * milliseconds. */
const WAIT = 10_000;
let most = READ,
  wait = WAIT;
/** Sets how much is read before it is kept, and how long a store another
 * command writes is waited for. */
export function setBounds(bounds: { read?: number; wait?: number } = {}): void {
  ({ read: most = READ, wait = WAIT } = bounds);
}
/** The store of another version of this package, unused for this many
 * seconds, is removed. */
const UNUSED = 3 * 86400;
/** How much of a session's records, in JSON, each of its parts holds: one is
 * read and handed on at a time. */
const PART = 8 * 2 ** 20;
/** A session that changed this many seconds before it was read is likely
 * still running: it is not kept in the store, rather than kept and kept
 * again; a process that keeps what it reads reads on from where it stopped. */
const RUNNING = 300;

/** What a read of sessions gives, beside their records. */
export interface StoredRead {
  sessions: Map<string, Session>;
  coverage: Coverage[];
}

// --- Lean records ------------------------------------------------------------

/** Whether a result's content is kept though it succeeded: where it names
 * a pull or merge request or a commit, which the pull requests' work and the
 * page read. */
export function keepsContent(content: unknown): boolean {
  if (content === null || content === undefined) return false;
  const text = textOf(content);
  return (
    PR_URL.search(text) !== null ||
    MR_URL.search(text) !== null ||
    COMMIT_OUT.search(text) !== null ||
    ALREADY_OPEN.test(text)
  );
}

/** A record as the store keeps it. A result that succeeded keeps, of what
 * it says, the opening of an MCP tool's answer, which a plugin reads for a
 * check, and that of a command left running in the background, and how many
 * characters of text there were. */
export function lean(r: SourceRecord): SourceRecord {
  if (r.type !== "result" || r.outcome !== "ok" || r.content == null || keepsContent(r.content)) return r;
  const text = textOf(r.content),
    opening = openingOf(text);
  return {
    ...r,
    size: text.length,
    content: (r.tool?.startsWith("mcp__") || BACKGROUND.test(opening)) && opening ? opening : null,
  };
}

// --- Records, small ----------------------------------------------------------

/** The fields whose values repeat from a record to the next: each is kept
 * once in a part, and named by its index. */
const REPEATED = new Set([
  "type",
  "session",
  "agent",
  "locator",
  "cwd",
  "branch",
  "turn",
  "response",
  "model",
  "scope",
  "outcome",
  "name",
  "role",
  "kind",
]);

/** A part of a session's records, as the store writes it: whose it is and
 * its place, which a damaged store may tell wrong; the strings that repeat;
 * the records' shapes, their fields' names in order; and each record by its
 * shape and its values. A record parses faster so, and takes half the room. */
interface Part {
  of?: [locator: string, n: number];
  strings: string[];
  shapes: string[][];
  records: unknown[][];
}

class Packer {
  private readonly part: Part = { strings: [], shapes: [], records: [] };
  private readonly strings = new Map<string, number>();
  private readonly shapes = new Map<string, number>();
  /** About how many characters the part holds in JSON. */
  size = 0;

  add(r: SourceRecord): void {
    const keys: string[] = [],
      values: unknown[] = [0];
    for (const [k, v] of Object.entries(r)) {
      if (v === undefined) continue;
      keys.push(k);
      if (typeof v === "string" && REPEATED.has(k)) {
        let i = this.strings.get(v);
        if (i === undefined) {
          this.strings.set(v, (i = this.part.strings.length));
          this.part.strings.push(v);
          this.size += v.length + 3;
        }
        values.push([i]);
        this.size += 8;
      } else {
        values.push(v);
        this.size += typeof v === "string" ? v.length + 3 : typeof v === "object" ? JSON.stringify(v).length : 8;
      }
    }
    const shape = keys.join("\0");
    let i = this.shapes.get(shape);
    if (i === undefined) {
      this.shapes.set(shape, (i = this.part.shapes.length));
      this.part.shapes.push(keys);
    }
    values[0] = i;
    this.part.records.push(values);
  }

  get empty(): boolean {
    return !this.part.records.length;
  }

  pack(locator: string, n: number): Buffer {
    return zlib.gzipSync(JSON.stringify({ of: [locator, n], ...this.part }), { level: 1 });
  }
}

function unpack(part: Uint8Array, locator: string, n: number): SourceRecord[] {
  const { of, strings, shapes, records } = JSON.parse(zlib.gunzipSync(part).toString("utf8")) as Part;
  if (of?.[0] !== locator || of[1] !== n) throw new Error("another session's records");
  return records.map((values) => {
    const keys = shapes[values[0] as number],
      out: Record<string, unknown> = {};
    for (let i = 0; i < keys.length; i++) {
      const v = values[i + 1];
      // A repeated string is its index, alone in a list: no record's value
      // of such a field is a list.
      out[keys[i]] = Array.isArray(v) && REPEATED.has(keys[i]) ? strings[v[0] as number] : v;
    }
    return out as unknown as SourceRecord;
  });
}

// --- The database ------------------------------------------------------------

// A file's number, `ino`, is kept as a real: Windows gives some larger than
// those SQLite gives back from an integer.
const TABLES = `
  CREATE TABLE session (id INTEGER PRIMARY KEY, locator TEXT NOT NULL UNIQUE, host TEXT NOT NULL);
  CREATE TABLE file (id INTEGER PRIMARY KEY, path TEXT NOT NULL UNIQUE, session INTEGER NOT NULL,
    ino REAL NOT NULL, size INTEGER NOT NULL, mtime REAL NOT NULL, upto INTEGER NOT NULL, tail TEXT NOT NULL);
  CREATE INDEX file_session ON file (session);
  CREATE TABLE key (key BLOB NOT NULL, file INTEGER NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (key, file, at)) WITHOUT ROWID;
  CREATE INDEX key_file ON key (file, at);
  CREATE TABLE share (session INTEGER NOT NULL, other INTEGER NOT NULL, PRIMARY KEY (session, other)) WITHOUT ROWID;
  CREATE TABLE entry (id INTEGER PRIMARY KEY AUTOINCREMENT, host TEXT NOT NULL, locator TEXT NOT NULL UNIQUE,
    signature TEXT NOT NULL, telemetry TEXT, sessions TEXT NOT NULL, coverage TEXT NOT NULL, parts INTEGER NOT NULL);
  CREATE TABLE part (entry INTEGER NOT NULL, n INTEGER NOT NULL, records BLOB NOT NULL, PRIMARY KEY (entry, n));
`;
const NAMES = ["session", "file", "key", "share", "entry", "part"];

/** Opens the database at `file`. */
function open(SQLite: typeof import("node:sqlite"), file: string): DatabaseSync {
  if (file !== ":memory:") {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    removeUnused(file);
    // Its user's alone before it holds anything: the files SQLite writes
    // beside it take its permissions.
    fs.closeSync(fs.openSync(file, "a", 0o600));
    fs.chmodSync(file, 0o600);
  }
  const db = new SQLite.DatabaseSync(file);
  try {
    prepare(db, file);
  } catch (e) {
    // Left open, it could not be removed everywhere.
    db.close();
    throw e;
  }
  return db;
}

/** Makes a database opened ready: its tables where it has none of this
 * shape. */
function prepare(db: DatabaseSync, file: string): void {
  db.exec(`PRAGMA busy_timeout = ${wait}; PRAGMA synchronous = NORMAL; PRAGMA temp_store = MEMORY;`);
  db.exec(`
    CREATE TEMP TABLE fresh (key BLOB NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (key, at)) WITHOUT ROWID;
    CREATE TEMP TABLE mine (file INTEGER PRIMARY KEY);
    CREATE TEMP TABLE theirs (file INTEGER PRIMARY KEY);
    CREATE TEMP TABLE line (file INTEGER NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (file, at)) WITHOUT ROWID;
  `);
  if (file !== ":memory:") db.exec("PRAGMA journal_mode = WAL");
  const version = () => (db.prepare("PRAGMA user_version").get() as { user_version: number }).user_version;
  if (version() !== FORMAT) {
    db.exec("BEGIN IMMEDIATE");
    try {
      if (version() !== FORMAT) {
        for (const t of NAMES) db.exec(`DROP TABLE IF EXISTS ${t}`);
        db.exec(TABLES);
        db.exec(`PRAGMA user_version = ${FORMAT}`);
      }
      db.exec("COMMIT");
    } catch (e) {
      db.exec("ROLLBACK");
      throw e;
    }
  }
}

/** Removes what other versions of this package kept beside `file`, the
 * files `kind` names, where none has used them for days; and what SQLite
 * kept beside one that is gone, unused as long, which nothing else
 * removes. */
export function removeUnused(file: string, kind: RegExp = STORE): void {
  const dir = path.dirname(file);
  for (const name of fs.readdirSync(dir)) {
    const other = path.join(dir, name);
    const of = SIDE.exec(name)?.[1];
    if (of !== undefined && kind.test(of)) {
      // Made after its store: one whose store is there is that store's;
      // one used lately may be of a store made anew meanwhile.
      if (!fs.existsSync(path.join(dir, of)) && Date.now() - (mtimeOf(other) ?? Date.now()) > UNUSED * 1000)
        try {
          fs.rmSync(other, { force: true });
        } catch {
          // Another command holds it.
        }
      continue;
    }
    if (!kind.test(name) || other === file) continue;
    const used = Math.max(mtimeOf(other) ?? 0, mtimeOf(`${other}-wal`) ?? 0);
    if (Date.now() - used > UNUSED * 1000)
      try {
        remove(other);
      } catch {
        // Another command holds it.
      }
  }
}

/** A record's key, small: a uuid's bytes, of a session's id after a mark. */
function encoded(key: string): Buffer {
  const m = /^(s:)?([0-9a-f]{8})-([0-9a-f]{4})-([0-9a-f]{4})-([0-9a-f]{4})-([0-9a-f]{12})$/.exec(key);
  if (!m) return Buffer.concat([Buffer.from([2]), Buffer.from(key)]);
  const uuid = Buffer.from(m.slice(2).join(""), "hex");
  return m[1] ? Buffer.concat([Buffer.from([1]), uuid]) : uuid;
}

interface FileRow {
  id: number;
  path: string;
  session: number;
  ino: number;
  size: number;
  mtime: number;
  upto: number;
  tail: string;
}

/** A file whose keys were read again: what it was then, and what was read. */
interface Scanned {
  path: string;
  source: SessionSource;
  row: FileRow | undefined;
  st: fs.Stats;
  /** Whether it was read from its start. */
  whole: boolean;
  keys: Map<string, number[]>;
  to: number;
  tail: string;
}

/** How many files' keys are kept in one transaction, and how many keys one
 * statement adds. */
const BATCH = 200;
const ROWS = 500;

interface EntryRow {
  id: number;
  signature: string;
  telemetry: string | null;
  sessions: string;
  coverage: string;
  parts: number;
}

/** An entry as the store keeps it: what is said of its session and those its
 * records name, and how its files were read. */
interface Entry {
  id: number;
  locator: string;
  signature: string;
  telemetry: string | null;
  sessions: PackedSession[];
  coverage: Coverage[];
  parts: number;
}

/** What is known of the files and kept of the sessions: the database, and
 * the questions asked of it. */
class Store {
  private readonly statements = new Map<string, StatementSync>();
  readonly db: DatabaseSync;
  constructor(db: DatabaseSync) {
    this.db = db;
  }

  private sql(text: string): StatementSync {
    let s = this.statements.get(text);
    if (!s) this.statements.set(text, (s = this.db.prepare(text)));
    return s;
  }

  tx<T>(fn: () => T): T {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const out = fn();
      this.db.exec("COMMIT");
      return out;
    } catch (e) {
      try {
        this.db.exec("ROLLBACK");
      } catch {
        // The error that ended it did.
      }
      throw e;
    }
  }

  file(p: string): FileRow | undefined {
    return this.sql("SELECT * FROM file WHERE path = ?").get(p) as unknown as FileRow | undefined;
  }

  /** Reads the keys of each session's files that changed since they were,
   * and notes which sessions share them. A file that grew is read from where
   * it was read to; one that did not only grow is read whole, as a new one. */
  index(files: ReadonlyMap<string, SessionSource>, host: string, keysOf: NonNullable<SourceReader["keysOf"]>): void {
    for (let tries = 0; ; tries++) {
      const changed: Scanned[] = [];
      for (const [path, source] of files) {
        const row = this.file(path);
        try {
          const st = fs.statSync(path);
          if (row && row.ino === st.ino && row.size === st.size && row.mtime === st.mtimeMs) continue;
          const grew = row && row.ino === st.ino && st.size >= row.upto && tailOf(path, row.upto) === row.tail;
          const { keys, to } = keysOf(path, grew ? row.upto : 0);
          changed.push({ path, source, row, st, whole: !grew, keys, to, tail: tailOf(path, to) });
        } catch (e) {
          // One that cannot be read, or is gone since, tells no key: its own
          // read says why.
          if ((e as NodeJS.ErrnoException).syscall === undefined) throw e;
        }
      }
      if (!changed.length) return;
      // Many files at a time, so that no other command waits for long.
      let left = 0;
      for (let i = 0; i < changed.length; i += BATCH)
        left += this.tx(() => changed.slice(i, i + BATCH).filter((f) => !this.take(f, host)).length);
      if (!left) return;
      if (tries === 5) throw new Error("the files' keys change as they are read");
    }
  }

  /** Keeps what was read of a file's keys; false where another command read
   * it since. */
  private take(f: Scanned, host: string): boolean {
    const now = this.file(f.path);
    if (now?.upto !== f.row?.upto || now?.tail !== f.row?.tail || now?.ino !== f.row?.ino) return false;
    this.sql("INSERT OR IGNORE INTO session (locator, host) VALUES (?, ?)").run(f.source.locator, host);
    const session = (this.sql("SELECT id FROM session WHERE locator = ?").get(f.source.locator) as { id: number }).id;
    const rewritten = now !== undefined && f.whole;
    if (rewritten) this.sql("DELETE FROM key WHERE file = ?").run(now.id);
    const id =
      now?.id ??
      Number(
        this.sql("INSERT INTO file (path, session, ino, size, mtime, upto, tail) VALUES (?, ?, 0, 0, 0, 0, '')").run(
          f.path,
          session,
        ).lastInsertRowid,
      );
    this.sql("UPDATE file SET session = ?, ino = ?, size = ?, mtime = ?, upto = ?, tail = ? WHERE id = ?").run(
      session,
      f.st.ino,
      f.st.size,
      f.st.mtimeMs,
      f.to,
      f.tail,
      id,
    );
    this.sql("DELETE FROM temp.fresh").run();
    // Its own id is on nearly each of its lines: one is enough to tell who
    // names it.
    const own = `s:${f.source.id}`;
    const rows: (Buffer | number)[] = [];
    for (const [key, at] of f.keys) for (const line of key === own ? at.slice(0, 1) : at) rows.push(encoded(key), line);
    for (let i = 0; i < rows.length; i += 2 * ROWS) {
      const some = rows.slice(i, i + 2 * ROWS);
      this.sql(
        `INSERT OR IGNORE INTO temp.fresh (key, at) VALUES ${"(?, ?),".repeat(some.length / 2).slice(0, -1)}`,
      ).run(...some);
    }
    const others = this.sql(
      `SELECT DISTINCT g.session AS other FROM (SELECT DISTINCT key FROM temp.fresh) n CROSS JOIN key k ON k.key = n.key
        JOIN file g ON g.id = k.file WHERE g.session <> ?`,
    ).all(session) as { other: number }[];
    this.sql("INSERT OR IGNORE INTO key (key, file, at) SELECT key, ?, at FROM temp.fresh").run(id);
    const share = this.sql("INSERT OR IGNORE INTO share (session, other) VALUES (?, ?), (?, ?)");
    for (const { other } of others) share.run(session, other, other, session);
    if (rewritten) this.reshare(session);
    return true;
  }

  /** Finds again which sessions share keys with one whose file no longer
   * holds some. */
  private reshare(session: number): void {
    this.sql("DELETE FROM share WHERE session = ? OR other = ?").run(session, session);
    const found = this.sql(
      `SELECT DISTINCT g.session AS other FROM file f JOIN key a ON a.file = f.id JOIN key b ON b.key = a.key
        JOIN file g ON g.id = b.file WHERE f.session = ? AND g.session <> ?`,
    ).all(session, session) as { other: number }[];
    const share = this.sql("INSERT OR IGNORE INTO share (session, other) VALUES (?, ?), (?, ?)");
    for (const { other } of found) share.run(session, other, other, session);
  }

  /** The lines of the files `theirs` that may hold what the sessions
   * `mine`, of the ids given, share with them: those that hold a record's id
   * of theirs, those that name one, and those that hold a record's id such
   * a line does, by where each starts. */
  lines(mine: string[], theirs: string[], ids: string[]): Map<string, number[]> {
    const fill = (table: "mine" | "theirs", paths: string[]) => {
      this.sql(`DELETE FROM temp.${table}`).run();
      const add = this.sql(`INSERT OR IGNORE INTO temp.${table} (file) SELECT id FROM file WHERE path = ?`);
      for (const p of paths) add.run(p);
    };
    fill("mine", mine);
    fill("theirs", theirs);
    this.sql("DELETE FROM temp.line").run();
    // A session's id is a key too, but a line naming another session than
    // those given is no copy of theirs.
    this.sql(
      `INSERT OR IGNORE INTO temp.line (file, at) SELECT b.file, b.at FROM temp.mine m JOIN key a ON a.file = m.file
        CROSS JOIN key b ON b.key = a.key JOIN temp.theirs t ON t.file = b.file WHERE substr(a.key, 1, 1) <> x'01' OR length(a.key) <> 17`,
    ).run();
    const named = this.sql(
      "INSERT OR IGNORE INTO temp.line (file, at) SELECT k.file, k.at FROM key k JOIN temp.theirs t ON t.file = k.file WHERE k.key = ?",
    );
    for (const id of ids) named.run(encoded(`s:${id}`));
    this.sql(
      `INSERT OR IGNORE INTO temp.line (file, at) SELECT b.file, b.at FROM temp.line l JOIN key a ON a.file = l.file AND a.at = l.at
        CROSS JOIN key b ON b.key = a.key JOIN temp.theirs t ON t.file = b.file WHERE substr(a.key, 1, 1) <> x'01' OR length(a.key) <> 17`,
    ).run();
    const out = new Map<string, number[]>();
    for (const { path, at } of this.sql(
      "SELECT f.path AS path, l.at AS at FROM temp.line l JOIN file f ON f.id = l.file ORDER BY l.file, l.at",
    ).iterate() as Iterable<{ path: string; at: number }>)
      if (out.has(path)) out.get(path)!.push(at);
      else out.set(path, [at]);
    return out;
  }

  /** Which sessions of a host share keys, by their locators, both ways. */
  shares(host: string): Map<string, string[]> {
    const out = new Map<string, string[]>();
    const rows = this.sql(
      "SELECT a.locator AS a, b.locator AS b FROM share s JOIN session a ON a.id = s.session JOIN session b ON b.id = s.other WHERE a.host = ?",
    ).all(host) as { a: string; b: string }[];
    for (const { a, b } of rows) out.set(a, [...(out.get(a) ?? []), b]);
    return out;
  }

  /** What is kept of a session, where its signature is this one. */
  entry(locator: string, signature: string): Entry | undefined {
    const row = this.sql("SELECT * FROM entry WHERE locator = ?").get(locator) as unknown as EntryRow | undefined;
    if (row?.signature !== signature) return undefined;
    try {
      return {
        ...row,
        locator,
        sessions: JSON.parse(row.sessions) as PackedSession[],
        coverage: JSON.parse(row.coverage) as Coverage[],
      };
    } catch (e) {
      throw damaged(e);
    }
  }

  /** Whether the store still holds each of these entries. */
  holds(ids: number[]): boolean {
    const one = this.sql("SELECT 1 FROM entry WHERE id = ?");
    return ids.every((id) => one.get(id) !== undefined);
  }

  /** The records of an entry, a part at a time. */
  *parts(e: Entry): Generator<SourceRecord[]> {
    let n = 0;
    for (const { records } of this.sql("SELECT records FROM part WHERE entry = ? ORDER BY n").iterate(
      e.id,
    ) as Iterable<{ records: Uint8Array }>) {
      let part: SourceRecord[];
      try {
        part = unpack(records, e.locator, n++);
      } catch (cause) {
        throw damaged(cause);
      }
      yield part;
    }
    if (n !== e.parts) throw damaged(new Error(`${n} parts of ${e.parts}`));
  }

  /** Keeps an entry in the place of the one its session had. */
  keep(host: string, e: Omit<Entry, "id" | "parts">, parts: Buffer[]): Entry {
    const id = this.tx(() => {
      this.drop(e.locator);
      const id = Number(
        this.sql(
          "INSERT INTO entry (host, locator, signature, telemetry, sessions, coverage, parts) VALUES (?, ?, ?, ?, ?, ?, ?)",
        ).run(
          host,
          e.locator,
          e.signature,
          e.telemetry,
          JSON.stringify(e.sessions),
          JSON.stringify(e.coverage),
          parts.length,
        ).lastInsertRowid,
      );
      parts.forEach((p, n) => this.sql("INSERT INTO part (entry, n, records) VALUES (?, ?, ?)").run(id, n, p));
      return id;
    });
    return { ...e, id, parts: parts.length };
  }

  private drop(locator: string): void {
    this.sql("DELETE FROM part WHERE entry IN (SELECT id FROM entry WHERE locator = ?)").run(locator);
    this.sql("DELETE FROM entry WHERE locator = ?").run(locator);
  }

  /** Drops what is kept of a host's sessions and files that are gone. */
  forget(host: string, isGone: (locator: string) => boolean): void {
    const gone = (this.sql("SELECT DISTINCT locator FROM entry WHERE host = ?").all(host) as { locator: string }[])
      .map((r) => r.locator)
      .filter(isGone);
    const lost = (
      this.sql("SELECT s.id AS id, s.locator AS locator FROM session s WHERE s.host = ?").all(host) as {
        id: number;
        locator: string;
      }[]
    ).filter((r) => isGone(r.locator));
    const files = (
      this.sql(
        "SELECT f.id AS id, f.path AS path, f.session AS session FROM file f JOIN session s ON s.id = f.session WHERE s.host = ?",
      ).all(host) as { id: number; path: string; session: number }[]
    ).filter((r) => isGone(r.path));
    if (!gone.length && !lost.length && !files.length) return;
    this.tx(() => {
      for (const l of gone) this.drop(l);
      for (const { id } of files) {
        this.sql("DELETE FROM key WHERE file = ?").run(id);
        this.sql("DELETE FROM file WHERE id = ?").run(id);
      }
      const gonesessions = new Set(lost.map((r) => r.id));
      for (const { session } of files) if (!gonesessions.has(session)) this.reshare(session);
      for (const { id } of lost) {
        this.sql("DELETE FROM key WHERE file IN (SELECT id FROM file WHERE session = ?)").run(id);
        this.sql("DELETE FROM file WHERE session = ?").run(id);
        this.sql("DELETE FROM share WHERE session = ? OR other = ?").run(id, id);
        this.sql("DELETE FROM session WHERE id = ?").run(id);
      }
    });
  }

  close(): void {
    this.db.close();
  }
}

let store: Store | null | undefined;
let place: string | null = null;
/** Whether the store is one in memory. */
let inMemory = false;
/** The file the store was opened at, by its inode: it may be removed, and
 * made anew by another command, while this one has it open. */
let inode: number | null = null;

const STORE = /^sessions-[\w.+-]+\.db$/;
/** This file's folder, and whether it runs from the sources. */
const here = import.meta.dirname,
  fromSources = import.meta.filename.endsWith(".ts");
/** Where the store is kept: its file, or null where none is between
 * commands. Each version of this package has its own, which another that
 * runs on the machine, as in a plugin, would else read anew each time. */
export function storeFile(): string | null {
  const dir = keptFolder();
  return dir && path.join(dir, storeName(packageVersion(), fromSources ? path.dirname(here) : null));
}

/** The name of a version's store. A checkout that runs from its sources
 * has its own, as what it reads changes with each edit of them: one store
 * shared with the release, or with another checkout, would be read anew by
 * each in turn. */
export function storeName(version: string, checkout: string | null): string {
  const of = checkout && "+" + createHash("sha1").update(checkout).digest("base64url").slice(0, 8);
  return `sessions-${version}${of || ""}.db`;
}

/** The folder a command keeps what the next may use in: the store, and
 * what a reader learned of its files; null where nothing is kept between
 * commands. */
export function keptFolder(): string | null {
  const given = process.env[CACHE_ENV];
  if (given === "off") return null;
  return given ? path.resolve(given) : cacheDir();
}

const inodeOf = (file: string): number | null => {
  try {
    return fs.statSync(file).ino;
  } catch {
    return null;
  }
};

/** The store, opened at the first read: the database in the cache folder.
 * Where none is kept, or it cannot be opened, null: a command reads the
 * transcripts as its reader does; but one in memory for a process that keeps
 * what it reads, which tells what that depends on. Null too where this Node
 * has no SQLite. */
function opened(): Store | null {
  const file = storeFile();
  if (store !== undefined && place === file && (inode === null || inodeOf(file!) === inode)) return store;
  closeStore();
  place = file;
  const SQLite = sqlite();
  if (!SQLite) return (store = null);
  if (file !== null)
    for (const again of [false, true])
      try {
        store = new Store(open(SQLite, file));
        inode = inodeOf(file);
        return store;
      } catch (e) {
        // One removed but for the files SQLite keeps beside it does not
        // open: what is left of it is removed.
        if (again || !(broken(e) || codeOf(e) === IO_ERROR)) break;
        try {
          remove(file);
        } catch {
          break;
        }
      }
  return (store = elsewhere(SQLite));
}

/** The store where none can be in the cache folder. */
function elsewhere(SQLite: typeof import("node:sqlite")): Store | null {
  inMemory = keeping;
  return keeping ? new Store(open(SQLite, ":memory:")) : null;
}

/** SQLite's codes: a table or a column that is not there, a damaged file,
 * one that is no database, one that cannot be read or written. An error's
 * own may say more, above its first byte. */
const NO_TABLE = 1,
  CORRUPT = 11,
  NOT_A_DB = 26,
  IO_ERROR = 10;
const codeOf = (e: unknown) => ((e as { errcode?: number }).errcode ?? 0) & 0xff;
/** Whether an error says that the store's file is damaged, or is no
 * database. */
const broken = (e: unknown) => [NO_TABLE, CORRUPT, NOT_A_DB].includes(codeOf(e));
/** The error of what the store holds and cannot be read. */
const damaged = (cause: unknown) =>
  Object.assign(new Error("a part of the store does not read", { cause }), {
    code: "ERR_SQLITE_ERROR",
    errcode: CORRUPT,
  });

/** Removes the store, which the next read makes anew. */
function remove(file: string): void {
  for (const f of [file, `${file}-wal`, `${file}-shm`, `${file}-journal`]) fs.rmSync(f, { force: true });
}

/** A file SQLite keeps beside a database, with the database's name. */
const SIDE = /^(.+)-(?:wal|shm|journal)$/;

/** Reads on without the store in the cache folder, which failed; a damaged
 * one is removed. False where the failing one was in memory. */
function withoutFile(e: unknown): boolean {
  const SQLite = sqlite();
  if (!SQLite || !store || inMemory) return false;
  const file = place;
  closeStore();
  if (broken(e) && file !== null)
    try {
      remove(file);
    } catch {
      // Another command holds it: it says so to the next.
    }
  place = file;
  store = elsewhere(SQLite);
  return true;
}

/** Closes the store, opened again by the next read. */
export function closeStore(): void {
  try {
    store?.close();
  } catch {
    // Already closed.
  }
  store = undefined;
  inMemory = false;
  inode = null;
  forgetKept();
}

// --- What a session's records depend on --------------------------------------

/** The version of what reads the transcripts: the package's, and, where it
 * runs from its sources, theirs, which change without it. */
const reading = (() => {
  let version: string | undefined;
  return () => {
    if (version !== undefined) return version;
    version = packageVersion();
    if (fromSources) {
      const stamps = [here, path.join(here, "hosts")].flatMap((dir) =>
        fs.readdirSync(dir).map((f) => {
          const st = fs.statSync(path.join(dir, f));
          return `${f}:${st.size}:${st.mtimeMs}`;
        }),
      );
      version += `+${createHash("sha1").update(stamps.join("\n")).digest("base64url")}`;
    }
    return version;
  };
})();

const mtimeOf = (f: string): number | null => {
  try {
    return fs.statSync(f).mtimeMs;
  } catch {
    return null;
  }
};

/** A file as it is: its path, size, times and inode, with what is asked
 * of it alone; null where it cannot be looked at. */
interface Stamp {
  text: string;
  size: number;
  mtime: number;
}
function stampOf(f: string): Stamp | null {
  try {
    const st = fs.statSync(f);
    return { text: `${f}\0${st.size}\0${st.mtimeMs}\0${st.ino}`, size: st.size, mtime: st.mtimeMs };
  } catch {
    return null;
  }
}

/** What the compactions of the sessions named take from telemetry, as a
 * hash: an entry that holds some depends on it. Telemetry is read once a
 * read. */
let counted: ReturnType<typeof compactionRequests> | null = null;
function telemetryOf(sessions: string[]): string {
  counted ??= compactionRequests();
  const of = [...new Set(sessions)].sort().map((s) => [s, counted!.get(s) ?? []]);
  return createHash("sha1").update(JSON.stringify(of)).digest("base64url");
}

/** A session as the store keeps it: its source by its locator. */
const packSession = (s: Session) => ({ ...s, source: s.source?.locator ?? null, cwds: [...s.cwds] });
type PackedSession = ReturnType<typeof packSession>;
const unpackSession = (s: PackedSession, found: ReadonlyMap<string, SessionSource>): Session => ({
  ...s,
  source: s.source === null ? null : (found.get(s.source) ?? null),
  cwds: new Set(s.cwds),
});

// --- Kept in memory ----------------------------------------------------------

/** At most about this many bytes of records are kept in memory, the least
 * recently used dropped first. */
export const KEEP = 512 * 2 ** 20;
/** What is kept in memory is dropped after this long without a read. */
const IDLE = 10 * 60_000;

interface Kept {
  signature: string;
  telemetry: string | null;
  records: SourceRecord[];
  sessions: PackedSession[];
  coverage: Coverage[];
  weight: number;
  follow?: Followed;
}

/** A session read by a read that goes on: its records by file, those its
 * files' ends give, and what the read can go on from. */
interface Followed {
  following: Following | undefined;
  /** The lines of the sessions read for its sake that the read read. */
  lines: string;
  byFile: Map<string, SourceRecord[]>;
  weights: Map<string, number>;
  tail: SourceRecord[];
  named: Set<string>;
  compacted: boolean;
}

let keeping = false,
  limit = KEEP;
const memory = new Map<string, Kept>();
let held = 0;
let idle: ReturnType<typeof setTimeout> | undefined;

/** Keeps in memory the records a process that answers many questions read,
 * as the MCP server does: from now on, or no longer; about `bytes` at most. */
export function keepReads(on = true, bytes = KEEP): void {
  // Without a file, a process that keeps what it reads has a store in memory.
  if (on !== keeping && (store === null || inMemory)) closeStore();
  keeping = on;
  limit = bytes;
  if (!on) forgetKept();
}

/** Drops what is kept in memory of a session. */
function forgetOne(locator: string): void {
  const was = memory.get(locator);
  if (!was) return;
  memory.delete(locator);
  held -= was.weight;
}

/** Drops what is kept in memory. */
export function forgetKept(): void {
  memory.clear();
  held = 0;
  counted = null;
  clearTimeout(idle);
}

/** How many sessions' records are kept in memory, and about how many bytes. */
export const kept = () => ({ sessions: memory.size, bytes: held });

const WIDE = /[Ā-￿]/;
/** About how many bytes a record holds in memory. */
function weigh(r: SourceRecord): number {
  let n = 64;
  for (const v of Object.values(r))
    if (typeof v === "string") n += (WIDE.test(v) ? 2 : 1) * v.length;
    else if (v !== null && typeof v === "object") {
      const s = JSON.stringify(v) ?? "";
      n += (WIDE.test(s) ? 2 : 1) * s.length;
    } else n += 8;
  return n;
}

function remember(key: string, k: Kept): void {
  const was = memory.get(key);
  if (was) held -= was.weight;
  memory.delete(key);
  if (k.weight > limit) return;
  memory.set(key, k);
  held += k.weight;
  for (const [old, o] of memory) {
    if (held <= limit) break;
    memory.delete(old);
    held -= o.weight;
  }
}

// --- Reading -----------------------------------------------------------------

/** A session to hand on, and where its records are: kept in memory, in the
 * store, or read now. */
interface Job {
  source: SessionSource;
  files: string[];
  /** The sessions it shares records with, read for its sake. */
  sharing: SessionSource[];
  /** The other files a read of it depends on. */
  inputs: string[];
  signature: string;
  size: number;
  /** Whether it changed too lately to be kept in the store. */
  running: boolean;
  kept?: Kept;
  entry?: Entry;
  fresh?: Fresh;
}

/** What a read gave of a session: its records as they are, where there is
 * room, and in parts, where the store may keep them; what it says of the
 * sessions its records name, and how its files were read. */
interface Fresh {
  records: SourceRecord[] | null;
  parts: Buffer[];
  packer: Packer;
  weight: number;
  named: Set<string>;
  compacted: boolean;
  sessions: PackedSession[];
  coverage: Coverage[];
}

/** Whether a read is under way: one its `onRecord` starts reads without the
 * store. */
let busy = false;

/**
 * Reads sessions of one reader, handing on each record, each session's as a
 * read of every session of the host gives it, in the reader's order: from
 * the store where it holds them as they are now, else from their transcripts,
 * which it then keeps. `all` are the host's sessions, those given among them.
 * Records are lean, and sessions whole; a null `onRecord` takes what the
 * sessions are alone. Null where there is no store, having read nothing.
 */
export function readStored(
  reader: SourceReader,
  sources: SessionSource[],
  all: SessionSource[],
  onRecord: ((r: SourceRecord) => void) | null,
): StoredRead | null {
  if (busy) return null;
  counted = null;
  clearTimeout(idle);
  if (keeping) {
    idle = setTimeout(forgetKept, IDLE);
    idle.unref?.();
  }
  busy = true;
  try {
    for (;;) {
      const s = opened();
      if (!s) return null;
      let begun = false;
      try {
        const { jobs, found, forget } = gathered(s, reader, sources, all);
        // What is handed on is the store as it is from here on: another
        // command may keep a session anew meanwhile, and one that did before
        // is asked again.
        s.db.exec("BEGIN");
        let out: StoredRead;
        try {
          if (!s.holds(jobs.flatMap((j) => (j.entry ? [j.entry.id] : [])))) continue;
          begun = true;
          out = handOn(s, jobs, found, onRecord);
        } finally {
          s.db.exec("ROLLBACK");
        }
        forget();
        return out;
      } catch (e) {
        // A store that fails, as one another command holds for long, is read
        // without, where no record was handed on yet.
        if ((e as { code?: string }).code !== "ERR_SQLITE_ERROR") throw e;
        if (!begun && withoutFile(e)) continue;
        if (broken(e) && withoutFile(e))
          throw new Error("the kept transcripts were damaged and are removed: ask again");
        throw e;
      }
    }
  } finally {
    busy = false;
  }
}

/** The sessions to hand on, each with where its records are, those the store
 * does not hold as they are now read. */
function gathered(
  s: Store,
  reader: SourceReader,
  sources: SessionSource[],
  all: SessionSource[],
): { jobs: Job[]; found: ReadonlyMap<string, SessionSource>; forget: () => void } {
  const given = new Set(sources.map((x) => x.locator));
  const order = reader.order([...all, ...sources.filter((x) => !all.some((a) => a.locator === x.locator))]);
  const at = new Map(order.map((x, i) => [x.locator, i]));
  const filesOf = new Map(order.map((x) => [x.locator, reader.files(x)]));
  const found = new Map(order.map((x) => [x.locator, x]));
  // Each file as it is before anything of it is read: what changes after is
  // seen the next time.
  const stamps = new Map<string, Stamp | null>();
  const stamp = (f: string) => {
    if (!stamps.has(f)) stamps.set(f, stampOf(f));
    return stamps.get(f)!;
  };
  let shares = new Map<string, string[]>();
  if (reader.keysOf) {
    // A file that cannot be read shares no key: its own read says why.
    const files = new Map<string, SessionSource>();
    for (const x of order) for (const f of filesOf.get(x.locator)!) if (stamp(f)) files.set(f, x);
    s.index(files, reader.host, reader.keysOf);
    shares = s.shares(reader.host);
  }
  /** The sessions before one that share its keys, theirs included. */
  const related = (x: SessionSource): SessionSource[] => {
    const before = at.get(x.locator)!;
    const out = new Set<string>([x.locator]);
    const todo = [x.locator];
    while (todo.length)
      for (const l of shares.get(todo.pop()!) ?? [])
        if (!out.has(l) && (at.get(l) ?? Infinity) < before) {
          out.add(l);
          todo.push(l);
        }
    out.delete(x.locator);
    return reader.order([...out].map((l) => found.get(l)!));
  };

  const follows = keeping && reader.follows === true;
  const jobs: Job[] = [];
  for (const x of order) {
    if (!given.has(x.locator)) continue;
    const files = filesOf.get(x.locator)!,
      sharing = related(x),
      { files: inputs, values } = reader.inputs?.(x) ?? { files: [], values: [] },
      own = files.map(stamp);
    const text = (f: string) => stamp(f)?.text ?? null;
    const job: Job = {
      source: x,
      files,
      sharing,
      inputs,
      signature: JSON.stringify([
        reading(),
        x.created,
        files.map(text),
        inputs.map(text),
        values,
        sharing.map((y) => [y.locator, y.created, ...filesOf.get(y.locator)!.map(text)]),
      ]),
      size: own.reduce((n, f) => n + (f?.size ?? 0), 0),
      running: Date.now() - Math.max(0, ...own.map((f) => f?.mtime ?? 0)) < RUNNING * 1000,
    };
    const had = memory.get(x.locator);
    // What a read that goes on gave holds no line being written: once the
    // session stopped, it is read whole and kept in the store.
    if (had?.signature === job.signature && counts(had) && (!had.follow || job.running)) job.kept = had;
    else if (!(job.running && had?.follow?.following)) {
      const entry = s.entry(x.locator, job.signature);
      if (entry && counts(entry)) job.entry = entry;
    }
    jobs.push(job);
  }

  // Those the store does not hold as they are now are read, several at a
  // time for a host whose sessions share records: each gets what it would
  // read alone with those it shares them with.
  // A session at work, in a process that keeps what it reads, is read by a
  // read that goes on: the next read of it reads only what its files added.
  if (follows)
    for (const j of jobs) {
      if (j.kept || j.entry || !j.running) continue;
      const had = memory.get(j.source.locator)?.follow;
      if (had?.following && counts(memory.get(j.source.locator)!) && goOn(s, j, had, filesOf)) continue;
      follow(s, reader, j, filesOf);
    }
  const missing = jobs.filter((j) => !j.kept && !j.entry && !j.fresh);
  let weight = 0,
    // After one that fails, as on a full disk or where another command holds
    // the store, no other is tried: each would wait as long.
    keeps = !inMemory;
  for (const batch of batches(missing, reader.keysOf ? most : 0)) {
    const byFile = new Map(batch.flatMap((j) => j.files.map((f) => [f, j] as const)));
    for (const j of batch)
      j.fresh = {
        records: j.running || (keeping && weight <= limit) ? [] : null,
        parts: [],
        packer: new Packer(),
        weight: 0,
        named: new Set([j.source.id]),
        compacted: false,
        sessions: [],
        coverage: [],
      };
    const inBatch = new Set(batch.map((j) => j.source.locator));
    const sharing = new Map(batch.flatMap((j) => j.sharing).map((y) => [y.locator, y] as const));
    const others = [...sharing.values()].filter((y) => !inBatch.has(y.locator));
    let reading: Job | undefined;
    const got = reader.read(
      batch.map((j) => j.source),
      (r) => {
        const l = lean(r),
          j = byFile.get(r.locator)!,
          f = j.fresh!;
        // The sessions are read one after the other: what is gathered of the
        // one before is whole.
        if (reading !== j && reading) flush(reading);
        reading = j;
        f.named.add(l.session);
        if (l.type === "compaction") f.compacted = true;
        if (f.records) {
          f.records.push(Object.freeze(l));
          if (keeping) {
            const w = weigh(l);
            f.weight += w;
            // More than is kept in memory: those that need not be are handed
            // on from their parts.
            if ((weight += w) > limit) for (const m of missing) if (!m.running && m.fresh) m.fresh.records = null;
          }
        }
        if (j.running) return;
        f.packer.add(l);
        if (f.packer.size >= PART) flush(j);
      },
      undefined,
      reader.keysOf ? { sharing: others, lines: linesOf(s, batch, others, filesOf) } : {},
    );
    const errors = new Set(got.coverage.filter((c) => c.error !== null).map((c) => c.locator));
    for (const j of batch) {
      const f = j.fresh!;
      f.sessions = factsOf(j, got);
      const mine = new Set(j.files);
      f.coverage = got.coverage.filter((c) => mine.has(c.locator));
      flush(j);
      // What could not be read may be once it can, though it has not changed.
      const theirs = j.sharing.flatMap((y) => filesOf.get(y.locator)!);
      if (j.files.some((x) => errors.has(x)) || ![...theirs, ...j.inputs].every(readable)) continue;
      const telemetry = f.compacted ? telemetryOf(f.sessions.map((p) => p.id)) : null;
      const { signature } = j,
        { sessions, coverage } = f;
      if (keeping && f.records && f.weight <= limit)
        remember(j.source.locator, { signature, telemetry, records: f.records, sessions, coverage, weight: f.weight });
      if (j.running || !keeps) continue;
      try {
        j.entry = s.keep(
          j.source.host,
          { locator: j.source.locator, signature, telemetry, sessions, coverage },
          f.parts,
        );
        f.parts = [];
      } catch {
        keeps = false;
      }
    }
  }

  // What is kept of the host's sessions that are gone is dropped, below its
  // homes read: a session given may be of another, and what is kept of a
  // home not read now stays for when it is.
  const homes = reader.homes().map((home) => path.join(home, path.sep));
  const there = new Set([...filesOf.values()].flat());
  const forget = () => {
    if (!keeps) return;
    try {
      s.forget(reader.host, (p) => homes.some((home) => p.startsWith(home)) && !there.has(p) && !found.has(p));
    } catch {
      // Dropped the next time.
    }
  };
  return { jobs, found, forget };
}

/** Whether what telemetry tells of what was kept is still what it tells. */
const counts = (k: { telemetry: string | null; sessions: PackedSession[] }) =>
  k.telemetry === null || k.telemetry === telemetryOf(k.sessions.map((p) => p.id));

/** Reads on a session read before by a read that goes on; false where it
 * cannot, and its files are to be read again. */
function goOn(s: Store, j: Job, f: Followed, filesOf: ReadonlyMap<string, string[]>): boolean {
  // The lines of theirs that may hold what it holds, the same: the index may
  // have been behind its files when it was first read.
  if (lineKey(linesOf(s, [j], j.sharing, filesOf)) !== f.lines) {
    f.following = undefined;
    return false;
  }
  const restart = (file: string) => {
    f.byFile.set(file, []);
    f.weights.set(file, 0);
  };
  const got = f.following!.more([j.source], (r) => take(f, r), restart, j.sharing);
  if (!got) {
    f.following = undefined;
    return false;
  }
  settled(j, f, got);
  return true;
}

/** Reads a session by a read that goes on, from the start of its files. */
function follow(s: Store, reader: SourceReader, j: Job, filesOf: ReadonlyMap<string, string[]>): void {
  const lines = linesOf(s, [j], j.sharing, filesOf);
  const f: Followed = {
    following: undefined,
    lines: lineKey(lines),
    byFile: new Map(),
    weights: new Map(),
    tail: [],
    named: new Set([j.source.id]),
    compacted: false,
  };
  const got = reader.read([j.source], (r) => take(f, r), undefined, {
    sharing: j.sharing,
    lines,
    follow: true,
  });
  settled(j, f, got);
}

/** The lines of files to read, as one text, to compare. */
const lineKey = (lines: ReadonlyMap<string, number[] | null>): string =>
  JSON.stringify([...lines].sort(([a], [b]) => compareStrings(a, b)));

/** Keeps a record a read that goes on hands on, by its file. */
function take(f: Followed, r: SourceRecord): void {
  const l = Object.freeze(lean(r));
  f.named.add(l.session);
  if (l.type === "compaction") f.compacted = true;
  if (!f.byFile.has(l.locator)) f.byFile.set(l.locator, []);
  f.byFile.get(l.locator)!.push(l);
  if (keeping) f.weights.set(l.locator, (f.weights.get(l.locator) ?? 0) + weigh(l));
}

/** What a read that goes on gave of a session: its records in the order of
 * its files, each file's own then what its end gives; kept in memory where
 * it was read whole and there is room. */
function settled(j: Job, f: Followed, got: ReadResult): void {
  f.following = got.following;
  f.tail = (got.tail ?? []).map((r) => Object.freeze(lean(r)));
  const records = j.files.flatMap((file) => [
    ...(f.byFile.get(file) ?? []),
    ...f.tail.filter((r) => r.locator === file),
  ]);
  let weight = (f.following?.weight() ?? 0) + f.tail.reduce((n, r) => n + weigh(r), 0);
  for (const w of f.weights.values()) weight += w;
  const fresh: Fresh = {
    records,
    parts: [],
    packer: new Packer(),
    weight,
    named: f.named,
    compacted: f.compacted,
    sessions: [],
    coverage: [],
  };
  j.fresh = fresh;
  fresh.sessions = factsOf(j, got);
  const mine = new Set(j.files);
  fresh.coverage = got.coverage.filter((c) => mine.has(c.locator));
  // What could not be read may be once it can, though it has not changed.
  if (!f.following || fresh.coverage.some((c) => c.error !== null) || weight > limit) {
    forgetOne(j.source.locator);
    return;
  }
  const telemetry = f.compacted ? telemetryOf(fresh.sessions.map((p) => p.id)) : null;
  const { signature } = j,
    { sessions, coverage } = fresh;
  remember(j.source.locator, { signature, telemetry, records, sessions, coverage, weight, follow: f });
  j.kept = memory.get(j.source.locator);
}

/** Sessions in lists read one after the other, each of `most` bytes at most
 * or of one session. */
function batches(jobs: Job[], most: number): Job[][] {
  const out: Job[][] = [];
  let size = Infinity;
  for (const j of jobs) {
    if (size + j.size > most) {
      out.push([]);
      size = 0;
    }
    out.at(-1)!.push(j);
    size += j.size;
  }
  return out;
}

/** The lines of the sessions read for a batch's sake that may matter to it;
 * of one written under the id of a session of the batch, any. */
function linesOf(
  s: Store,
  batch: Job[],
  others: SessionSource[],
  filesOf: ReadonlyMap<string, string[]>,
): ReadonlyMap<string, number[] | null> {
  const ids = batch.map((j) => j.source.id);
  const out = new Map<string, number[] | null>(
    s.lines(
      batch.flatMap((j) => j.files),
      others.flatMap((y) => filesOf.get(y.locator)!),
      ids,
    ),
  );
  const same = new Set(ids);
  for (const y of others) if (same.has(y.id)) for (const f of filesOf.get(y.locator)!) out.set(f, null);
  return out;
}

/** What a read says of a session and of those its records name, as its own
 * files tell it: the same whatever is read with it. Where they do not tell
 * the folder of another, whose records they hold again, those it shares
 * them with do. */
function factsOf(j: Job, got: ReadResult): PackedSession[] {
  const view = got.views?.get(j.source.locator) ?? got.sessions;
  return [...j.fresh!.named].flatMap((id) => {
    const v = view.get(id);
    if (id === j.source.id || (v && v.cwd !== null)) return v ? [packSession(v)] : [];
    const theirs = [...j.sharing]
      .sort((a, b) => Number(b.id === id) - Number(a.id === id))
      .map((y) => got.views?.get(y.locator)?.get(id))
      .find((w) => w && w.cwd !== null);
    if (!theirs) return v ? [packSession(v)] : [];
    const { folder, project, cwd, client } = theirs;
    return [packSession({ ...theirs, ...v, folder, project, cwd, client, cwds: new Set([cwd!]) })];
  });
}

/** Hands on the sessions' records, in their order, and tells what they are. */
function handOn(
  s: Store,
  jobs: Job[],
  found: ReadonlyMap<string, SessionSource>,
  onRecord: ((r: SourceRecord) => void) | null,
): StoredRead {
  const given: { source: SessionSource; says: Map<string, Session>; partly: boolean }[] = [];
  const coverage: Coverage[] = [];
  for (const j of jobs) {
    const { source, fresh } = j;
    const of = j.kept ?? (fresh?.records ? fresh : undefined) ?? j.entry ?? fresh!;
    if (j.kept) {
      // The most recently used last.
      memory.delete(source.locator);
      memory.set(source.locator, j.kept);
    }
    if (onRecord)
      if ("records" in of && of.records) for (const r of of.records) onRecord(r);
      else if (j.entry) {
        const records: SourceRecord[] = [];
        let weight = 0;
        for (const part of s.parts(j.entry))
          for (const r of part) {
            onRecord(r);
            if (!keeping || weight > limit) continue;
            weight += weigh(r);
            records.push(Object.freeze(r));
          }
        if (keeping && weight <= limit) {
          const { signature, telemetry, sessions, coverage } = j.entry;
          remember(source.locator, { signature, telemetry, records, sessions, coverage, weight });
        }
      } else fresh!.parts.forEach((p, n) => unpack(p, source.locator, n).forEach((r) => onRecord(r)));
    given.push({
      source,
      says: new Map(of.sessions.map((p) => [p.id, unpackSession(p, found)])),
      partly: of.coverage.some((c) => c.error !== null),
    });
    coverage.push(...of.coverage);
  }
  return { sessions: told(given), coverage };
}

/** Compresses what is gathered of a session's records. */
function flush(j: Job): void {
  const f = j.fresh!;
  if (f.packer.empty) return;
  f.parts.push(f.packer.pack(j.source.locator, f.parts.length));
  f.packer = new Packer();
}
