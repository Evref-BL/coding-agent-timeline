// What the readers of hosts that write one JSON record a line share: each
// line of a file's bytes, the value of a key in a line's first bytes, when a
// file last changed, and why a file could not be read.
import fs from "node:fs";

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
