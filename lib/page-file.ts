// A page of the timeline as a file, such as a report someone sent: its data,
// read from its data element alone, as the page reads it. Nothing else of the
// file is read, and none of its script runs.
import fs from "node:fs";
import zlib from "node:zlib";
import { VERSION } from "./data-rules.ts";
import { readData } from "./data.ts";
import type { PageData } from "./data.ts";
import { BuildError } from "./errors.ts";
import { fromText, toText } from "./packing.ts";
import { isDict } from "./text.ts";

// The largest data a received page may unpack to: a whole machine's timeline
// is tens of MB.
const MAX_DATA = 512 * 2 ** 20;

/** The page's data, JSON, packed as the build writes it: gzip, which every
 * browser unpacks itself, in seven-bit text. */
export function packData(json: string): string {
  return toText(zlib.gzipSync(Buffer.from(json, "utf8"), { level: 9 }));
}

/** The JSON a page's data element holds: gzip in seven-bit text, or in
 * base64, as pages before 0.9 hold it. */
export function unpackData(text: string): string {
  const bytes = /^[A-Za-z0-9+/=\s]*$/.test(text) ? Buffer.from(text, "base64") : fromText(text);
  return zlib.gunzipSync(bytes, { maxOutputLength: MAX_DATA }).toString("utf8");
}

/** A report's range: from `from` to `to`, each the session's start or end,
 * with a margin, where it is null. */
export function reportSpan(s: { a: number; b: number }, from: number | null, to: number | null): [number, number] {
  const margin = Math.max(60, Math.round((s.b - s.a) / 50));
  return [from ?? s.a - margin, to ?? s.b + margin];
}

// How deep a call's arguments or answer may nest in a page.
const MAX_NESTING = 200;

/** Whether `value` nests arrays or objects deeper than `max`, walked without
 * recursion. */
function nestedDeeper(value: unknown, max: number): boolean {
  const stack: [unknown, number][] = [[value, 0]];
  while (stack.length) {
    const [v, d] = stack.pop()!;
    if (v === null || typeof v !== "object") continue;
    if (d >= max) return true;
    for (const x of Array.isArray(v) ? v : Object.values(v)) stack.push([x, d + 1]);
  }
  return false;
}

/** A message, then each problem on a line of its own. */
export function withProblems(message: string, problems: string[]): string {
  return [message + ":", ...problems.map((p) => "  " + p)].join("\n");
}

/**
 * The data of the page in `file`, as the page reads it, only that, with the
 * text that is not a string, which reads as empty, named in `warnings`. A
 * BuildError where the file cannot be read, is no page of the timeline, is
 * of another version of its data, or holds what the page cannot read, which
 * says the file `refused`.
 */
export function readPageFile(file: string, refused = "is not read"): { data: PageData; warnings?: string[] } {
  let html: string;
  try {
    html = fs.readFileSync(file, "utf8");
  } catch (e) {
    const err = e as NodeJS.ErrnoException;
    throw new BuildError(`${file}: ${err.code === "ENOENT" ? "no such file" : err.message}`);
  }
  const held = [...html.matchAll(/<script type="text\/plain" id="data">([^<]+)<\/script>/g)];
  let data: unknown;
  try {
    if (held.length !== 1) throw new Error("not one data element");
    data = JSON.parse(unpackData(held[0][1]));
  } catch {
    throw new BuildError(`${file} is not a page of the timeline`);
  }
  if (!isDict(data) || !Number.isInteger(data.v)) throw new BuildError(`${file} is not a page of the timeline`);
  if (data.v !== VERSION)
    throw new BuildError(
      `${file} is from another version of the timeline, whose data is v${String(data.v)}, not v${VERSION}`,
    );
  // Reports from 0.2.0 and 0.3.0 made with --from or --to alone hold no time
  // for the other end: it is the session's, as the build now gives it.
  const span = data.span,
    s = Array.isArray(data.sessions) ? data.sessions[0] : null;
  if (Array.isArray(span) && span.includes(null) && isDict(s) && typeof s.a === "number" && typeof s.b === "number")
    data.span = reportSpan({ a: s.a, b: s.b }, span[0] as number | null, span[1] as number | null);
  // Its data as the page reads it, or not at all: a page someone sent may
  // hold anything.
  const r = readData(data);
  if (r.problems)
    throw new BuildError(withProblems(`${file} ${refused}: its data is not what the page reads`, r.problems));
  // A call's arguments and answer are any JSON, which what reads them walks:
  // no tool nests them this deep.
  if (r.data.depth && nestedDeeper(r.data.depth, MAX_NESTING))
    throw new BuildError(`${file} ${refused}: its calls' arguments nest deeper than ${MAX_NESTING} levels`);
  return r.warnings ? { data: r.data, warnings: r.warnings } : { data: r.data };
}
