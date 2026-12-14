// Claude Code's telemetry, where its user keeps it: OTLP JSON, as the
// OpenTelemetry Collector's file exporter writes it, compressed or not, or
// such a file compressed whole with zstd, in the files and folders
// CODING_AGENT_TIMELINE_TELEMETRY names.
// The timeline reads in it the requests the transcripts do not count: a
// compaction's.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";

/** The environment variable that names the telemetry's files and folders,
 * separated as PATH separates its folders. */
export const TELEMETRY_ENV = "CODING_AGENT_TIMELINE_TELEMETRY";

/** A model request telemetry counts: when it was logged, in seconds since
 * the epoch, its session and the prompt it worked for, its model, its tokens
 * of each kind, `input` neither read from the cache nor written to it, and
 * the API's id of it. */
export interface CountedRequest {
  t: number;
  session: string;
  prompt: string | null;
  model: string | null;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  cacheWrite1h: number;
  fast: boolean;
  request: string;
}

/** The files a path names: itself, whatever its name, or those in it at
 * any depth that may hold OTLP JSON, compressed or not; not tar archives. */
function filesIn(p: string, out: string[], named = true): void {
  let st: fs.Stats;
  try {
    st = fs.statSync(p);
  } catch {
    return;
  }
  if (st.isFile()) {
    if (named || (/\.(jsonl?|zst)$/.test(p) && !p.endsWith(".tar.zst"))) out.push(p);
    return;
  }
  if (!st.isDirectory()) return;
  let names: fs.Dirent[];
  try {
    names = fs.readdirSync(p, { withFileTypes: true });
  } catch {
    return;
  }
  for (const d of names.sort((a, b) => (a.name < b.name ? -1 : 1)))
    if (!d.name.startsWith(".")) filesIn(path.join(p, d.name), out, false);
}

/** The paths the environment names, a leading ~ being the home folder. */
export function telemetryPaths(value = process.env[TELEMETRY_ENV]): string[] {
  return (value ?? "")
    .split(path.delimiter)
    .map((p) => p.trim())
    .filter(Boolean)
    .map((p) => (p === "~" || p.startsWith("~/") ? path.join(os.homedir(), p.slice(1)) : p));
}

/** Each line of `buf` that holds `needle`, once. */
function linesWith(buf: Buffer, needle: Buffer, fn: (line: string) => void): void {
  for (let at = buf.indexOf(needle); at >= 0;) {
    const a = buf.lastIndexOf(10, at) + 1;
    let b = buf.indexOf(10, at);
    if (b < 0) b = buf.length;
    fn(buf.toString("utf8", a, b));
    at = buf.indexOf(needle, b);
  }
}

// What is read at once, and the longest line read: a longer one, which no
// exporter writes, is left out.
const CHUNK = 16 << 20,
  LONGEST = 256 << 20;

/** Gives `fn` the whole lines of a file from `from` to `size`, a run of them
 * at a time; returns where the last whole line read ends. */
function scanLines(fd: number, from: number, size: number, fn: (lines: Buffer) => void): number {
  let buf = Buffer.allocUnsafe(Math.max(1, Math.min(CHUNK, size - from))),
    len = 0,
    pos = from,
    done = from,
    skipping = false;
  while (pos < size) {
    if (len === buf.length) {
      if (buf.length >= LONGEST) [skipping, done, len] = [true, done + len, 0];
      else {
        const b = Buffer.allocUnsafe(Math.min(buf.length * 2, LONGEST));
        buf.copy(b, 0, 0, len);
        buf = b;
      }
    }
    const n = fs.readSync(fd, buf, len, Math.min(buf.length - len, size - pos), pos);
    if (n <= 0) break;
    pos += n;
    len += n;
    const data = buf.subarray(0, len);
    let start = 0;
    if (skipping) {
      const nl = data.indexOf(10);
      if (nl < 0) {
        [done, len] = [done + len, 0];
        continue;
      }
      [start, skipping] = [nl + 1, false];
    }
    const last = data.lastIndexOf(10);
    if (last >= start) {
      fn(data.subarray(start, last + 1));
      start = last + 1;
    }
    done += start;
    buf.copy(buf, 0, start, len);
    len -= start;
  }
  return done;
}

/** Gives `fn` each message of a file the Collector's file exporter wrote
 * compressed, from `from`: each a big-endian length, then its bytes in a zstd
 * frame. Returns where the last whole message read ends. */
function scanFrames(fd: number, from: number, size: number, fn: (message: Buffer) => void): number {
  const head = Buffer.alloc(4);
  let at = from;
  while (at + 4 <= size && fs.readSync(fd, head, 0, 4, at) === 4) {
    const n = head.readUInt32BE(0);
    if (at + 4 + n > size) break;
    const frame = Buffer.allocUnsafe(n);
    if (fs.readSync(fd, frame, 0, n, at + 4) !== n) break;
    at += 4 + n;
    try {
      fn(zlib.zstdDecompressSync(frame));
    } catch {
      // A message that does not decompress holds nothing to read.
    }
  }
  return at;
}

const ZSTD = Buffer.from([0x28, 0xb5, 0x2f, 0xfd]);

type Dict = Record<string, unknown>;
const isDict = (v: unknown): v is Dict => typeof v === "object" && v !== null && !Array.isArray(v);
const list = (v: unknown): Dict[] => (Array.isArray(v) ? v.filter(isDict) : []);

/** An OTLP attribute's value: a string, a number, which OTLP JSON writes as a
 * string for 64-bit integers, or a boolean. */
function valueOf(v: unknown): string | number | boolean | null {
  if (!isDict(v)) return null;
  const x = v.stringValue ?? v.intValue ?? v.doubleValue ?? v.boolValue;
  return typeof x === "string" || typeof x === "number" || typeof x === "boolean" ? x : null;
}
const count = (v: unknown) => {
  const n = typeof v === "number" ? v : typeof v === "string" ? Number(v) : NaN;
  return Number.isFinite(n) && n >= 0 ? Math.trunc(n) : 0;
};
const text = (v: unknown) => (typeof v === "string" && v ? v : null);

/** The requests a line of OTLP logs counts, of `source` (Claude Code's
 * query_source), given to `fn`. */
export function requestsIn(line: string, source: string, fn: (r: CountedRequest) => void): void {
  let o: unknown;
  try {
    o = JSON.parse(line);
  } catch {
    return;
  }
  if (!isDict(o)) return;
  for (const rl of list(o.resourceLogs))
    for (const sl of list(rl.scopeLogs))
      for (const r of list(sl.logRecords)) {
        const a: Record<string, string | number | boolean | null> = {};
        for (const x of list(r.attributes)) if (typeof x.key === "string") a[x.key] = valueOf(x.value);
        if (a["event.name"] !== "api_request" || a.query_source !== source) continue;
        const session = text(a["session.id"]),
          request = text(a.request_id);
        const at = typeof a["event.timestamp"] === "string" ? Date.parse(a["event.timestamp"]) / 1000 : NaN;
        const t = Number.isFinite(at) ? at : count(r.timeUnixNano) / 1e9;
        if (session === null || request === null || !t) continue;
        const written = count(a.cache_creation_tokens);
        fn({
          t,
          session,
          prompt: text(a["prompt.id"]),
          model: text(a.model),
          input: count(a.input_tokens),
          output: count(a.output_tokens),
          cacheRead: count(a.cache_read_tokens),
          cacheWrite: written,
          cacheWrite1h: Math.min(written, count(a.cache_creation_1h_tokens)),
          fast: a.speed === "fast",
          request,
        });
      }
}

/** A file of telemetry as last read: which file it was, how far it was
 * read, how, and the compactions' requests it held. A file that only grew
 * is read again from where it was left. */
interface Known {
  ino: number;
  size: number;
  mtime: number;
  at: number;
  kind: "lines" | "frames" | "zst";
  requests: CountedRequest[];
}
const known = new Map<string, Known>();
const NEEDLE = Buffer.from('{"stringValue":"compact"}');

/** The compactions' requests a file holds, read where it changed. */
function requestsOf(file: string): CountedRequest[] {
  let st: fs.Stats;
  try {
    st = fs.statSync(file);
  } catch {
    known.delete(file);
    return [];
  }
  let k = known.get(file);
  if (k && k.ino === st.ino && k.size === st.size && k.mtime === st.mtimeMs) return k.requests;
  if (!k || k.ino !== st.ino || st.size <= k.size || k.kind === "zst")
    k = { ino: st.ino, size: 0, mtime: 0, at: 0, kind: "lines", requests: [] };
  const got = k.requests,
    take = (line: string) => requestsIn(line, "compact", (r) => got.push(r));
  try {
    const fd = fs.openSync(file, "r");
    try {
      if (k.at === 0) {
        const head = Buffer.alloc(8);
        const n = fs.readSync(fd, head, 0, 8, 0);
        k.kind =
          n >= 4 && head.compare(ZSTD, 0, 4, 0, 4) === 0
            ? "zst"
            : n === 8 && head.compare(ZSTD, 0, 4, 4, 8) === 0
              ? "frames"
              : "lines";
      }
      if (k.kind === "lines") k.at = scanLines(fd, k.at, st.size, (lines) => linesWith(lines, NEEDLE, take));
      else if (k.kind === "frames") k.at = scanFrames(fd, k.at, st.size, (m) => linesWith(m, NEEDLE, take));
      else linesWith(zlib.zstdDecompressSync(fs.readFileSync(fd)), NEEDLE, take);
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    // A file that cannot be read, or decompressed, holds nothing to read.
  }
  [k.size, k.mtime] = [st.size, st.mtimeMs];
  known.set(file, k);
  return got;
}

/** The compactions' requests the telemetry counts, by session, in time
 * order, each once. Of each file, only the lines that may hold one are
 * parsed, and only what was added since it was last read. */
export function compactionRequests(value = process.env[TELEMETRY_ENV]): Map<string, CountedRequest[]> {
  const out = new Map<string, CountedRequest[]>();
  const files: string[] = [];
  for (const p of telemetryPaths(value)) filesIn(p, files);
  const seen = new Set<string>();
  for (const file of new Set(files))
    for (const r of requestsOf(file)) {
      if (seen.has(r.request)) continue;
      seen.add(r.request);
      let rs = out.get(r.session);
      if (!rs) out.set(r.session, (rs = []));
      rs.push(r);
    }
  for (const rs of out.values()) rs.sort((a, b) => a.t - b.t);
  return out;
}

/** The request that made a compaction's summary, of those `requests` of its
 * session, that no other took: the nearest to the compaction's record, at
 * `b.t`, made while it ran, `b.took` seconds; or, for a summary prepared
 * ahead, which Claude Code makes before the cache expires, within the hour
 * before. */
export function requestOf(
  requests: readonly CountedRequest[] | undefined,
  b: { t: number; took: number; prepared: boolean },
  taken: ReadonlySet<string>,
): CountedRequest | null {
  let best: CountedRequest | null = null;
  const from = b.t - b.took - (b.prepared ? 3600 : 5);
  for (const r of requests ?? [])
    if (r.t >= from && r.t <= b.t + 5 && !taken.has(r.request))
      if (best === null || Math.abs(r.t - b.t) < Math.abs(best.t - b.t)) best = r;
  return best;
}
