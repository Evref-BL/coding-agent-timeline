// The records command: the sessions in a scope written as records files, the
// contract of lib/record-format.ts, for the timeline of another machine or
// for another tool. They hold what the transcripts hold, prompts, answers
// and paths included, with nothing blanked.
import fs from "node:fs";
import path from "node:path";
import { holders, inWindow, isMissing, numbered, orMissing, personPrompt, scoped } from "./access.ts";
import type { Found, Scope } from "./access.ts";
import { discover, homesChosen, neededFor, readAll, readerOf } from "./discovery.ts";
import type { Missing } from "./discovery.ts";
import { BuildError } from "./errors.ts";
import { packageVersion } from "./package-version.ts";
import { SESSION_ID } from "./data-rules.ts";
import { CONTRACT, RECORD_TYPES } from "./record-format.ts";
import type { RecordLine, SessionLine } from "./record-format.ts";
import type { HomeRead, SourceRecord, ToolsRecord, ToolsTold } from "./sources.ts";
import { StartsRead } from "./starts.ts";
import { UNSAID, lacksOf, tells } from "./records.ts";
import { firstText, floatText } from "./text.ts";
import { ToolHistory } from "./tools.ts";

/** What records answers: the folder written to, how many sessions and
 * records it holds, how many sessions could not be read, and how many have
 * an id the contract does not take. */
export interface RecordsAnswer {
  out: string;
  sessions: number;
  records: number;
  unreadable?: number;
  unnamed?: number;
  /** The homes of Claude Code chosen, as a scope gives them. */
  homes?: HomeRead[];
}

/** Writes each session in scope as `<host>/<id>.jsonl` in the folder `out`,
 * which only its user can read where it makes it: whole, or its records in
 * the window `since` and `until` give. A Missing where the
 * scope names what cannot be found; a BuildError where it holds no session,
 * or `out` cannot be written to. */
export function exportRecords(o: Scope & { out: string }): RecordsAnswer | Missing {
  const got = orMissing(() => scoped(o, (sources) => readAll(sources, null, () => false, { lean: true })));
  if (isMissing(got)) return got;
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
  const outside = (t: number) => (o.since !== undefined && t < o.since) || (o.until !== undefined && t >= o.until);
  const written = (r: SourceRecord) => !r.copied && r.t !== null && !outside(r.t);
  // The prompts each session's person sent, in the window or not: a file
  // that holds part of a session numbers them as the whole session does.
  const sent = new Map<string, Map<string, { t: number; n?: number }>>();
  // What contradicts a start, in the window or not, a file does not hold: a
  // call's first record alone, and what a window keeps.
  const starts = new StartsRead();
  const sources = neededFor(discover(o), new Set(active.keys()));
  // What each agent was told of its tools, in the window or not, and in what
  // a fork copied: a file says what it was told before its own records.
  const history = new ToolHistory(holders(sources));
  readAll(sources, (r) => {
    if (r.type === "tools") history.take(r);
    const s = active.get(r.session);
    if (s && !r.copied) starts.see(r);
    // A copy keeps its original's session and id, and so its key.
    const key = s && r.type === "message" ? personPrompt(r) : null;
    if (key !== null && r.type === "message") {
      const of = sent.get(r.session) ?? new Map();
      sent.set(r.session, of);
      if (!of.has(key)) of.set(key, { t: r.t!, ...(r.n !== undefined && { n: r.n }) });
    }
    // A record with no time is not written; a session with none in the window has no file.
    if (!s || !written(r)) return;
    let file = files.get(s.id);
    if (!file) {
      // Some file systems take a name in any case for the same.
      let name = s.id;
      for (let n = 2; names.has(`${s.host}/${name}`.toLowerCase()); n++) name = `${s.id}.${n}`;
      names.add(`${s.host}/${name}`.toLowerCase());
      files.set(s.id, (file = new SessionFile(path.join(o.out, s.host, `${name}.jsonl`), s, o, sent, starts)));
    }
    // A session's records come together: those before are whole.
    if (file !== current) current?.write();
    current = file;
    file.add(r);
  });
  (current as SessionFile | null)?.write();
  for (const { record, holder, before } of history.before(
    ({ record: r, holder }) => r.session === holder && written(r),
  ))
    files.get(holder)?.toldBefore(record, before);
  for (const file of files.values()) file.settle();
  const homes = homesChosen();
  return {
    out: o.out,
    sessions: files.size,
    records: [...files.values()].reduce((n, f) => n + f.records, 0),
    ...(got.failed.length && { unreadable: got.failed.length }),
    ...(active.size < inScope.length && { unnamed: inScope.length - active.size }),
    ...(homes && { homes }),
  };
}

type StartLine = RecordLine & { type: "start" };

/** A session's records file, as it is written. */
class SessionFile {
  records = 0;
  private readonly file: string;
  private readonly session: Found;
  private lines: RecordLine[] = [];
  private written = false;
  /** The types of record it holds, and those its first line says its
   * source does not tell whole. */
  private readonly types = new Set<string>();
  private partial: string[] = [];
  /** The types of record its source tells, as a records file's own does
   * those it holds, and those it does not tell whole. */
  private told?: { covers: string[]; lacking: Set<string> };
  /** Its requests, by their response, so that each is written once. */
  private readonly requests = new Map<string, RecordLine & { type: "usage" }>();
  /** Its calls, and those answered, by their ids: a host may write one
   * again, and its first record counts. */
  private readonly calls = new Set<string>();
  private readonly answered = new Set<string>();
  private readonly started = new Set<string>();
  /** The starts read of every session, and the calls whose start it wrote. */
  private readonly starts: StartsRead;
  private readonly wrote = new Map<string, StartLine>();
  /** What its agents were told of their tools before the first record of it
   * that the file holds, by that record. */
  private readonly before = new Map<string, ToolsTold>();
  private readonly agents = new Set<string>();
  private readonly window: { since?: number; until?: number };
  /** The prompts each session's person sent, by their ids. */
  private readonly sent: ReadonlyMap<string, ReadonlyMap<string, { t: number; n?: number }>>;
  /** Its first and last record's times, in a window. */
  private first = Infinity;
  private last = -Infinity;

  constructor(
    file: string,
    session: Found,
    window: { since?: number; until?: number },
    sent: ReadonlyMap<string, ReadonlyMap<string, { t: number; n?: number }>>,
    starts: StartsRead,
  ) {
    this.file = file;
    this.session = session;
    this.window = window;
    this.sent = sent;
    this.starts = starts;
    for (const a of session.source.subagents) this.agents.add(a.id);
  }

  add(r: SourceRecord): void {
    const line = lineOf(r);
    if (!line) return;
    this.first = Math.min(this.first, line.t);
    this.last = Math.max(this.last, line.t);
    if (line.agent) this.agents.add(line.agent);
    const once = line.type === "call" ? this.calls : line.type === "result" ? this.answered : null;
    const id = line.type === "call" ? line.id : line.type === "result" ? line.call : undefined;
    if (once && id !== undefined) {
      if (once.has(id)) return;
      once.add(id);
    }
    if (line.type === "start") {
      // Written again as the same.
      const key = [line.agent, line.call, line.t, line.tool].join("\0");
      if (this.started.has(key)) return;
      this.started.add(key);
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
    this.types.add(line.type);
    this.lines.push(line);
  }

  /** Writes the records added since the last write. */
  write(): void {
    this.out(() => this.append());
  }

  /** Keeps what an agent was told of its tools before a record written. */
  toldBefore(r: ToolsRecord, before: ToolsTold): void {
    const line = lineOf(r);
    if (line) this.before.set(JSON.stringify(line), before);
  }

  /** Once all is read, takes out the starts written that a record read later
   * contradicts, as another home's transcript of the session may, and adds
   * what the agents were told of their tools before. */
  settle(): void {
    if (!this.before.size && ![...this.wrote.values()].some(this.contradicted)) return;
    this.out(() => {
      const had = fs.readFileSync(this.file, "utf8").split("\n");
      const kept = had.filter((l) => {
        const r = l && (JSON.parse(l) as RecordLine);
        return !r || r.type !== "start" || !this.contradicted(r);
      });
      this.records -= had.length - kept.length;
      const lines = kept.map((l) => {
        const before = this.before.get(l);
        // Of that record alone, though one written again is the same.
        if (!before || !this.before.delete(l)) return l;
        return JSON.stringify({ ...(JSON.parse(l) as RecordLine), before: toldLine(before) });
      });
      fs.writeFileSync(this.file, lines.join("\n"), { mode: 0o600 });
    });
  }

  private contradicted = (r: StartLine) => this.starts.contradicted(this.session.id, r.agent ?? "", r.call);

  private out(write: () => void): void {
    try {
      write();
    } catch (e) {
      throw new BuildError(`--out: ${(e as Error).message}`);
    }
  }

  private append(): void {
    // A start its records contradict proves nothing, and no line of the file
    // would say so.
    const lines = this.lines.filter((l) => l.type !== "start" || !this.contradicted(l));
    this.records -= this.lines.length - lines.length;
    this.lines = lines;
    for (const l of lines) if (l.type === "start") this.wrote.set([l.agent, l.call].join("\0"), l);
    const text = (xs: readonly object[]) => xs.map((x) => JSON.stringify(x) + "\n").join("");
    if (!this.told) {
      const s = this.session.source;
      const covers = readerOf(s).covers(s);
      const lacking = new Set(lacksOf(s, covers));
      if (tells(s, covers, "tools") === "some") lacking.add("tools");
      this.told = {
        covers: RECORD_TYPES.filter((t) => covers.includes(t) || (!UNSAID.has(t) && !lacking.has(t))),
        lacking,
      };
    }
    // A type its source does not tell whole stays unknown where the file
    // covers it, or holds some of it.
    const { covers, lacking } = this.told;
    // No host notes every start.
    const partial = RECORD_TYPES.filter(
      (t) => (lacking.has(t) || t === "start") && (covers.includes(t) || this.types.has(t)),
    );
    if (!this.written) {
      fs.mkdirSync(path.dirname(this.file), { recursive: true, mode: 0o700 });
      fs.rmSync(this.file, { force: true });
      fs.writeFileSync(this.file, text([this.head(covers, partial)]), { mode: 0o600 });
      this.written = true;
    } else if (partial.join() !== this.partial.join()) {
      // A type its first line did not name came later: it names it now.
      const had = fs.readFileSync(this.file, "utf8");
      fs.writeFileSync(this.file, text([this.head(covers, partial)]) + had.slice(had.indexOf("\n") + 1), {
        mode: 0o600,
      });
    }
    this.partial = partial;
    // A window's prompts keep their numbers in the whole session.
    if (this.cut) {
      const numbers = numbered([...(this.sent.get(this.session.id) ?? [])].map(([key, p]) => [key, p.t, p.n]));
      for (const line of this.lines)
        if (line.type === "message" && !line.agent) {
          const n = numbers.get(line.id || floatText(line.t));
          if (n !== undefined) line.n = n;
        }
    }
    for (let i = 0; i < this.lines.length; i += 1000) fs.appendFileSync(this.file, text(this.lines.slice(i, i + 1000)));
    this.lines = [];
  }

  private get cut(): boolean {
    return this.window.since !== undefined || this.window.until !== undefined;
  }

  private head(covers: readonly string[], partial: readonly string[]): SessionLine {
    const s = this.session;
    // A window's file starts and ends with its records.
    const start = this.cut && this.first !== Infinity ? this.first : s.start;
    const end = this.cut && this.last !== -Infinity ? this.last : s.end;
    const runs = new Map(s.source.subagents.map((a) => [a.id, a.run]));
    const title = firstText(s.title, s.name, s.copiedTitle, s.copiedName);
    return {
      type: "session",
      contract: CONTRACT,
      producer: { name: "coding-agent-timeline", version: packageVersion() },
      host: s.host,
      id: s.id,
      covers: [...covers],
      ...(partial.length && { partial: [...partial] }),
      project: s.project,
      ...(title && { title }),
      ...(s.cwd && { cwd: s.cwd }),
      ...(s.cwds.size && { folders: [...s.cwds] }),
      ...(s.client && { client: s.client }),
      ...(s.version && { version: s.version }),
      start,
      ...(end !== null && { end }),
      ...(s.fork && { fork: s.fork }),
      subagents: [...this.agents].map((id) => ({ id, ...(runs.get(id) && { run: runs.get(id)! }) })),
    };
  }
}

const COUNTS = ["input", "output", "cacheRead", "cacheWrite", "cacheWrite1h", "reasoning", "webSearches"] as const;

/** What an agent is told of its tools, as a file holds it. */
function toldLine({ added, removed, instructed, uninstructed, failed }: ToolsTold) {
  const lists = { added, removed, instructed, uninstructed };
  return {
    ...Object.fromEntries(Object.entries(lists).filter(([, l]) => l.length)),
    ...(failed.length && { failed: failed.map(({ server, reason }) => ({ server, ...(reason && { reason }) })) }),
  };
}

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
      const { id, kind, turn, queued, response, cwd, branch, n } = r;
      const plain = kind === (r.role === "user" ? "human" : "text");
      return {
        type: "message",
        ...base,
        role: r.role,
        text: r.text,
        ...given({ id, kind: plain ? null : kind, turn, queued, response, cwd, branch, n }),
      };
    }
    case "call": {
      if (r.name === null) return null;
      const { id, message, turn, cwd, branch } = r;
      return { type: "call", ...base, name: r.name, input: r.input, ...given({ id, message, turn, cwd, branch }) };
    }
    case "start":
      return r.call === null ? null : { type: "start", ...base, call: r.call, ...given({ tool: r.tool }) };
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
        ...(r.untold && { untold: true }),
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
    case "tools": {
      const { id, turn } = r;
      return { type: "tools", ...base, ...toldLine(r), ...given({ id, turn }) };
    }
    case "link":
      return r.url === null ? null : { type: "link", ...base, url: r.url };
  }
}
