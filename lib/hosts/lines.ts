// What the readers of hosts that write one JSON record a line share: each
// line of a file's bytes, the value of a key in a line's first bytes, when a
// file last changed, and why a file could not be read; what a line's values
// read as; and what a read counts of the lines it does not read.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Coverage, LineHolds, LineSelection, Session, SessionSource, SubagentSource } from "../sources.ts";
import { isDict } from "../text.ts";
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
