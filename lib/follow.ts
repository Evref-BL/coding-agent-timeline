/**
 * Reads that go on: a reader asked to follow keeps its state after it
 * answers, and reads later only what its files added, as a read of the whole
 * files would read it. What any host's reader that follows uses.
 *
 * A whole read reads the sessions in an order, and in each its files in an
 * order; what it decides from what it read before depends on that order, as
 * which record wrote a uuid first. A read that goes on reads the old lines of
 * each file before the new lines of every file: another order. Each decision
 * that depends on order is a claim made at a position of the whole read's
 * order, and one found held by a later position is a decision the whole read
 * makes the other way: the read stops, Diverged, and the files are read whole.
 */
import { createHash } from "node:crypto";
import fs from "node:fs";
import { isDeepStrictEqual } from "node:util";
import type { ReadResult, SessionSource, SourceRecord } from "./sources.ts";
import { compareStrings } from "./text.ts";

/** What stops a read that goes on: its files did not only grow, or what they
 * added makes a whole read decide otherwise what was read before. A read of
 * the whole files is needed. */
export class Diverged extends Error {}

/** A place in the order a whole read reads in: the session, by its place in
 * that order, and its file, "" for the session's own, else the path; a
 * session's other files come after its own, in the order of their paths. */
export interface Position {
  session: number;
  file: string;
}

/** Whether `a` comes before `b` (negative), with it (zero), or after. */
export const compare = (a: Position, b: Position): number =>
  a.session - b.session ||
  (a.file === b.file ? 0 : a.file === "" ? -1 : b.file === "" ? 1 : compareStrings(a.file, b.file));

/** What a read looked up of claims, with what it found: a later read finds
 * the same, or the file is read again. */
export type Looked = { claims: Claims<unknown, unknown>; key: unknown; value: unknown }[];

/**
 * Values held by the first to claim them, in the whole read's order, as the
 * owner of a uuid or the call that started a subagent. Claims of one file
 * are made in the order of its lines; a claim found held by a file after
 * the one claiming is the whole read's the other way, and stops the read.
 */
export class Claims<K, V> {
  private readonly held = new Map<K, { value: V; at: Position }>();

  /** The value held for `key` before `at`: undefined where `at` claims it
   * now for `value`. */
  claim(key: K, value: V, at: Position): V | undefined {
    const had = this.held.get(key);
    if (had === undefined) {
      this.held.set(key, { value, at });
      return undefined;
    }
    if (compare(had.at, at) > 0) throw new Diverged("a file read before claims what one before it does");
    return had.value;
  }

  /** The value held for `key`, by whatever position. */
  peek(key: K): V | undefined {
    return this.held.get(key)?.value;
  }

  /** The value held for `key` as the whole read finds it at `at`: claimed
   * there or before. `looked`, where given, keeps what was found. */
  seen(key: K, at: Position, looked?: Looked): V | undefined {
    const had = this.held.get(key);
    const value = had !== undefined && compare(had.at, at) <= 0 ? had.value : undefined;
    looked?.push({ claims: this as Claims<unknown, unknown>, key, value });
    return value;
  }

  /** Takes back the claims made at `at`, as before its file is read again. */
  release(at: Position): void {
    for (const [k, h] of this.held) if (compare(h.at, at) === 0) this.held.delete(k);
  }

  get size(): number {
    return this.held.size;
  }
}

/** Whether what was looked up is still what is found, at `at`. */
export const same = (looked: Looked, at: Position): boolean =>
  looked.every(({ claims, key, value }) => isDeepStrictEqual(claims.seen(key, at), value));

/** How many bytes before where a file was read to must be as they were for
 * the file to have only grown. */
export const TAIL = 4096;

/** The hash tailOf gives of the bytes before a place in a file: `bytes`,
 * the last TAIL of them, or all where the file has fewer. */
export const tailHash = (bytes: Buffer): string =>
  createHash("sha1")
    .update(bytes.subarray(Math.max(0, bytes.length - TAIL)))
    .digest("base64url");

/** A hash of the bytes of a file before `upto`, its last few thousand: the
 * same where the file only grew since. */
export function tailOf(file: string, upto: number): string {
  const from = Math.max(0, upto - TAIL);
  const buf = Buffer.alloc(upto - from);
  const fd = fs.openSync(file, "r");
  try {
    let n = 0;
    while (n < buf.length) {
      const got = fs.readSync(fd, buf, n, buf.length - n, from + n);
      if (got === 0) break;
      n += got;
    }
    return tailHash(buf.subarray(0, n));
  } finally {
    fs.closeSync(fd);
  }
}

/** Where a file was read to, the end of its last whole line, and what tells
 * that it only grew since. */
export interface Cursor {
  at: number;
  ino: number;
  tail: string;
}

/** The cursor of a file read to `at`. */
export function cursorOf(file: string, at: number): Cursor {
  return { at, ino: fs.statSync(file).ino, tail: tailOf(file, at) };
}

/** The size of a file that only grew since `c`; Diverged where it did not, as
 * one written again, gone or that cannot be read. Only the bytes just before
 * `c` are compared: a file written again before them, as long as it was, is
 * taken to have grown, as the store's index takes it. */
export function grown(file: string, c: Cursor): number {
  let st: fs.Stats, tail: string;
  try {
    st = fs.statSync(file);
    tail = tailOf(file, c.at);
  } catch {
    throw new Diverged(`${file} is gone or cannot be read`);
  }
  if (st.ino !== c.ino || st.size < c.at || tail !== c.tail) throw new Diverged(`${file} was written again`);
  return st.size;
}

/** A read that goes on from where the last stopped. */
export interface Following {
  /**
   * Reads what the files of `sources`, the sessions the read began with as
   * they are found now, added since the last read, and hands on each record
   * of it, after the records each file gave before. Where what was added
   * changes what a file gave before, `restart` is told its path, and all of
   * that file's records are handed on again. `sharing` is as the read
   * began with: the sessions read for the sake of those of `sources`. Null
   * where the read cannot go on: the files did not only grow, other sessions
   * are now to be read for their sake, or the whole files would read
   * otherwise; the handle is then of no more use.
   */
  more(
    sources: SessionSource[],
    onRecord: (record: SourceRecord) => void,
    restart: (locator: string) => void,
    sharing?: SessionSource[],
  ): FollowedRead | null;
  /** Where each file was read to, by its path. */
  ends(): ReadonlyMap<string, number>;
  /** About how many bytes the read's state holds. */
  weight(): number;
}

/** What a read that follows answers: a read's answer, with the records the
 * ends of the files give, which more lines may change, by file: handed on
 * after its others, and dropped at the next read. */
export interface FollowedRead extends ReadResult {
  tail: SourceRecord[];
  following: Following;
}

/** An agent's work ending, as its host writes it: its turn done, or stopped
 * by the user. */
export interface Rest {
  t: number;
  how: "done" | "stopped";
}

/**
 * A transcript read as it grows, from near its end: each read reads only the
 * bytes added since, whatever its size, and what it keeps between two stays
 * small. The records before where it began are not read, so a result may
 * come whose call did not, and a turn's id may not be known; what a whole
 * read tells of copies by the records before them, it does not.
 */
export interface Tail {
  /** Reads what was added since, to the last whole line, and hands on its
   * records and the ends of work it says, in their order. Diverged where the
   * file did not only grow: another tail is to begin. */
  more(onRecord: (record: SourceRecord) => void, onRest: (rest: Rest) => void): void;
  /** The session's title and its agent's name, as far as read. */
  title(): string | null;
}

/** Where the last `last` bytes of a file begin, from the start of a line;
 * further back where they hold no start of one. */
export function lastLines(file: string, last: number): number {
  const fd = fs.openSync(file, "r");
  try {
    const { size } = fs.fstatSync(fd);
    for (let take = last; take < size; take *= 2) {
      const buf = Buffer.allocUnsafe(64 << 10);
      for (let at = size - take; at < size;) {
        const n = fs.readSync(fd, buf, 0, Math.min(buf.length, size - at), at);
        if (n === 0) break;
        const nl = buf.subarray(0, n).indexOf(10);
        if (nl >= 0 && at + nl + 1 < size) return at + nl + 1;
        if (nl >= 0) break;
        at += n;
      }
    }
    return 0;
  } finally {
    fs.closeSync(fd);
  }
}
