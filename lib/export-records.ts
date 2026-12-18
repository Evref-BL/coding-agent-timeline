// The records command: the sessions in a scope written as records files, the
// contract of lib/record-format.ts, for the timeline of another machine or
// for another tool. They hold what the transcripts hold, prompts, answers
// and paths included, with nothing blanked.
import fs from "node:fs";
import path from "node:path";
import { inWindow, scoped } from "./access.ts";
import type { Found, Scope } from "./access.ts";
import { NotFound, discover, neededFor, readAll, readerOf } from "./discovery.ts";
import type { Missing } from "./discovery.ts";
import { BuildError } from "./errors.ts";
import { packageVersion } from "./package-version.ts";
import { SESSION_ID } from "./data-rules.ts";
import { CONTRACT } from "./record-format.ts";
import type { RecordLine, SessionLine } from "./record-format.ts";
import type { SourceRecord } from "./sources.ts";
import { firstText } from "./text.ts";

/** What records answers: the folder written to, how many sessions and
 * records it holds, how many sessions could not be read, and how many have
 * an id the contract does not take. */
export interface RecordsAnswer {
  out: string;
  sessions: number;
  records: number;
  unreadable?: number;
  unnamed?: number;
}

/** Writes each session in scope, whole, as `<host>/<id>.jsonl` in the folder
 * `out`, which only its user can read where it makes it. A Missing where the
 * scope names what cannot be found; a BuildError where it holds no session,
 * or `out` cannot be written to. */
export function exportRecords(o: Scope & { out: string }): RecordsAnswer | Missing {
  let got;
  try {
    got = scoped(o, (sources) => readAll(sources, null, () => false, { lean: true }));
  } catch (e) {
    if (e instanceof NotFound) return e.missing;
    throw e;
  }
  const inScope = got.sessions.filter((s) => inWindow(s, o));
  if (!inScope.length) throw new BuildError(got.note ?? "no session in scope");
  // An id is a file's name here: one that is no id of the contract's, read
  // from a transcript, could name a file elsewhere.
  const active = new Map(inScope.filter((s) => SESSION_ID.test(s.id)).map((s) => [s.id, s]));
  const files = new Map<string, SessionFile>();
  const names = new Set<string>();
  let current: SessionFile | null = null;
  // Read with the sessions they may have copied, so that each writes its own
  // records alone.
  readAll(neededFor(discover(o), new Set(active.keys())), (r) => {
    const s = active.get(r.session);
    if (r.copied || !s) return;
    let file = files.get(s.id);
    if (!file) {
      // Some file systems take a name in any case for the same.
      let name = s.id;
      for (let n = 2; names.has(`${s.host}/${name}`.toLowerCase()); n++) name = `${s.id}.${n}`;
      names.add(`${s.host}/${name}`.toLowerCase());
      files.set(s.id, (file = new SessionFile(path.join(o.out, s.host, `${name}.jsonl`), s)));
    }
    // A session's records come together: those before are whole.
    if (file !== current) current?.write();
    current = file;
    file.add(r);
  });
  (current as SessionFile | null)?.write();
  return {
    out: o.out,
    sessions: files.size,
    records: [...files.values()].reduce((n, f) => n + f.records, 0),
    ...(got.failed.length && { unreadable: got.failed.length }),
    ...(active.size < inScope.length && { unnamed: inScope.length - active.size }),
  };
}

/** A session's records file, as it is written. */
class SessionFile {
  records = 0;
  private readonly file: string;
  private readonly session: Found;
  private lines: RecordLine[] = [];
  private written = false;
  /** Its requests, by their response, so that each is written once. */
  private readonly requests = new Map<string, RecordLine & { type: "usage" }>();
  /** Its calls, and those answered, by their ids: a host may write one
   * again, and its first record counts. */
  private readonly calls = new Set<string>();
  private readonly answered = new Set<string>();
  private readonly agents = new Set<string>();

  constructor(file: string, session: Found) {
    this.file = file;
    this.session = session;
    for (const a of session.source.subagents) this.agents.add(a.id);
  }

  add(r: SourceRecord): void {
    const line = lineOf(r);
    if (!line) return;
    if (line.agent) this.agents.add(line.agent);
    const once = line.type === "call" ? this.calls : line.type === "result" ? this.answered : null;
    const id = line.type === "call" ? line.id : line.type === "result" ? line.call : undefined;
    if (once && id !== undefined) {
      if (once.has(id)) return;
      once.add(id);
    }
    if (line.type === "usage" && line.response !== undefined) {
      // A response written in parts: the largest of each count.
      const had = this.requests.get(line.response);
      if (had) {
        for (const k of COUNTS) {
          const n = Math.max(had[k] ?? 0, line[k] ?? 0);
          if (n || had[k] !== undefined) had[k] = n;
        }
        if (line.fast) had.fast = true;
        return;
      }
      this.requests.set(line.response, line);
    }
    this.records += 1;
    this.lines.push(line);
  }

  /** Writes the records added since the last write. */
  write(): void {
    try {
      this.append();
    } catch (e) {
      throw new BuildError(`--out: ${(e as Error).message}`);
    }
  }

  private append(): void {
    const text = (xs: readonly object[]) => xs.map((x) => JSON.stringify(x) + "\n").join("");
    if (!this.written) {
      fs.mkdirSync(path.dirname(this.file), { recursive: true, mode: 0o700 });
      fs.rmSync(this.file, { force: true });
      fs.writeFileSync(this.file, text([this.head()]), { mode: 0o600 });
      this.written = true;
    }
    for (let i = 0; i < this.lines.length; i += 1000) fs.appendFileSync(this.file, text(this.lines.slice(i, i + 1000)));
    this.lines = [];
  }

  private head(): SessionLine {
    const s = this.session;
    const runs = new Map(s.source.subagents.map((a) => [a.id, a.run]));
    const title = firstText(s.title, s.name, s.copiedTitle, s.copiedName);
    return {
      type: "session",
      contract: CONTRACT,
      producer: { name: "coding-agent-timeline", version: packageVersion() },
      host: s.host,
      id: s.id,
      covers: [...readerOf(s.source).covers(s.source)],
      project: s.project,
      ...(title && { title }),
      ...(s.cwd && { cwd: s.cwd }),
      ...(s.cwds.size && { folders: [...s.cwds] }),
      ...(s.client && { client: s.client }),
      ...(s.version && { version: s.version }),
      start: s.start,
      ...(s.end !== null && { end: s.end }),
      ...(s.fork && { fork: s.fork }),
      subagents: [...this.agents].map((id) => ({ id, ...(runs.get(id) && { run: runs.get(id)! }) })),
    };
  }
}

const COUNTS = ["input", "output", "cacheRead", "cacheWrite", "cacheWrite1h", "reasoning", "webSearches"] as const;

/** A record as a file holds it: what is not known left out; null for one the
 * timeline makes nothing of, as one with no time. */
function lineOf(r: SourceRecord): RecordLine | null {
  if (r.t === null) return null;
  const base = { t: r.t, ...(r.agent && { agent: r.agent }) };
  const given = <T extends Record<string, unknown>>(o: T) =>
    Object.fromEntries(Object.entries(o).filter(([, v]) => v !== null && v !== undefined && v !== "" && v !== false));
  switch (r.type) {
    case "turn":
      return { type: "turn", ...base, id: r.id, ...given({ prompt: r.prompt }) };
    case "message": {
      const { id, kind, turn, queued, response, cwd, branch } = r;
      const plain = kind === (r.role === "user" ? "human" : "text");
      return {
        type: "message",
        ...base,
        role: r.role,
        text: r.text,
        ...given({ id, kind: plain ? null : kind, turn, queued, response, cwd, branch }),
      };
    }
    case "call": {
      if (r.name === null) return null;
      const { id, message, turn, cwd, branch } = r;
      return { type: "call", ...base, name: r.name, input: r.input, ...given({ id, message, turn, cwd, branch }) };
    }
    case "result": {
      if (r.call === null) return null;
      const { turn, subagent, run } = r;
      return {
        type: "result",
        ...base,
        call: r.call,
        outcome: r.outcome,
        ...(r.content !== null && r.content !== undefined && { content: r.content }),
        ...given({ turn, subagent, run }),
      };
    }
    case "usage": {
      const { response, model, effort, fast, estimated, turn } = r;
      const { input, output, cacheRead, cacheWrite, cacheWrite1h, reasoning, webSearches } = r;
      const some = { cacheWrite1h, reasoning, webSearches };
      return {
        type: "usage",
        ...base,
        input,
        output,
        cacheRead,
        cacheWrite,
        ...Object.fromEntries(Object.entries(some).filter(([, n]) => n > 0)),
        ...given({ response, model, effort, fast, estimated, turn }),
      };
    }
    case "compaction": {
      const { id, request, manual, tokensBefore } = r;
      return {
        type: "compaction",
        ...base,
        ...(manual !== null && { manual }),
        ...given({ id, request }),
        ...(tokensBefore && { tokensBefore }),
      };
    }
    case "api-error": {
      const { attempt, retries, reason } = r;
      return { type: "api-error", ...base, ...(attempt && { attempt }), retries, reason, ...given({ id: r.id }) };
    }
    case "link":
      return r.url === null ? null : { type: "link", ...base, url: r.url };
  }
}
