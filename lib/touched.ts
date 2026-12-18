// What an agent asks of the files the sessions touched: the files read,
// searched or edited, most touched first; or, of one file, the sessions that
// touched it and what each read before it first changed it. Each call's files
// come from its arguments (lib/files.ts), as the transcripts are read.
import { Firsts, currentOf, inWindow, scopeAnswer, scoped, stamp } from "./access.ts";
import type { Scope, ScopeAnswer } from "./access.ts";
import { NotFound, discover, readAll, refOf } from "./discovery.ts";
import type { Missing } from "./discovery.ts";
import { ArgumentError } from "./errors.ts";
import { TOUCHES, fileMatcher, shownPath, touchesOf, type Touch } from "./files.ts";
import { secretsRedactor } from "./redact.ts";
import type { SourceRecord } from "./sources.ts";
import { currentTurn, holders, originals } from "./work.ts";

/** What files takes: the files asked of, each a whole path or the end of
 * one; the touches kept; how many rows at most; and where. */
export interface FilesOptions extends Scope {
  files?: readonly string[];
  touches?: readonly string[];
  limit?: number;
}

/** A file, by its project and its path from its sessions' folder: how many
 * sessions touched it, how many calls read, searched and edited it, of the
 * reads those again, and when one last did. */
export interface FileRow {
  project: string;
  path: string;
  sessions: number;
  reads: number;
  searches: number;
  edits: number;
  rereads?: number;
  last: string;
}

/** A session that touched a file asked of: its reference, project and
 * title, the file's path, how many of its calls read, searched and edited
 * it and read it again, when it first touched it and first edited it, and
 * the files it read or searched in that turn before that edit, in order. */
export interface FileSession {
  session: string;
  project: string;
  title: string;
  path: string;
  reads: number;
  searches: number;
  edits: number;
  rereads?: number;
  first: string;
  edited?: string;
  before?: string[];
  /** How many more files it read or searched before. */
  more?: number;
}

/** What files answers: where it looked, how many sessions, files and calls
 * it counts, and how many reads, of them those again; the files, or the
 * sessions of the files asked of; and how many rows were left out. A read
 * again is one of a file its agent read before, with no edit of it between. */
export interface FilesAnswer {
  scope: ScopeAnswer;
  total: { sessions: number; files: number; calls: number; reads: number; rereads: number };
  files?: FileRow[];
  sessions?: FileSession[];
  more?: number;
  unreadable?: number;
}

/** A file one call touched. */
interface Mark {
  call: number;
  /** Its session, agent and id, where it has an id. */
  key: string | null;
  holder: string;
  session: string;
  agent: string;
  /** The turn it was made in, by its id where the host gives one. */
  turn: string | null;
  t: number;
  path: string;
  touch: Touch;
  /** Whether it is in the time asked of; one before it may make a later
   * read one again. */
  inTime: boolean;
}

/** The files read before an edit, listed at most. */
const BEFORE = 10;

/** The tools that run shell commands. */
const SHELLS = new Set(["Bash", "exec_command", "shell", "local_shell"]);

const COUNT: Record<Touch, "reads" | "searches" | "edits"> = { read: "reads", search: "searches", edit: "edits" };

/**
 * The files the calls of a scope touched, most touched first, each by its
 * path from its session's folder; or, `files` given, the sessions that
 * touched them, newest first, with what each read before its first edit.
 */
export function files(o: FilesOptions): FilesAnswer | Missing {
  const touches = new Set<Touch>();
  for (const given of o.touches ?? [])
    for (const t of given.split(",").map((x) => x.trim().toLowerCase()))
      if (!t) continue;
      else if ((TOUCHES as readonly string[]).includes(t)) touches.add(t as Touch);
      else throw new ArgumentError(`takes ${TOUCHES.join(", ")}, not ${JSON.stringify(t)}`, "touch");
  const asked = fileMatcher(o.files ?? []);
  const limit = o.limit ?? 20;
  const inTime = (t: number | null): t is number =>
    t !== null && (o.since === undefined || t >= o.since) && (o.until === undefined || t < o.until);

  const found = discover(o);
  const present = new Set(found.map((s) => s.id));
  const hostOf = new Map(found.map((s) => [s.id, s.host]));
  const original = originals(present, holders(found));
  const marks: Mark[] = [];
  // The calls of file tools that failed, which touched nothing; a shell
  // command that failed may have run some of its commands, and counts.
  const failed = new Set<string>();
  const seenCalls = new Set<string>();
  const asking = currentTurn(o);
  const firsts = new Firsts();
  let calls = 0;
  const onRecord = (r: SourceRecord) => {
    const holder = original(r);
    if (holder === null) return;
    asking.see(r);
    firsts.add(r);
    if (r.type === "result" && r.outcome === "error" && r.call !== null && !SHELLS.has(r.tool ?? ""))
      failed.add(`${r.session}\0${r.agent}\0${r.call}`);
    if (r.type !== "call" || r.t === null || (o.until !== undefined && r.t >= o.until)) return;
    const key = r.id === null ? null : `${r.session}\0${r.agent}\0${r.id}`;
    if (key !== null) {
      if (seenCalls.has(key)) return;
      seenCalls.add(key);
    }
    const got = touchesOf(r.name, r.input, r.cwd);
    if (!got.length) return;
    calls++;
    for (const { path: p, touch } of got)
      marks.push({
        call: calls,
        key,
        holder,
        session: r.session,
        agent: r.agent,
        turn: r.turn,
        t: r.t,
        path: p,
        touch,
        inTime: inTime(r.t),
      });
  };
  try {
    const got = scoped(
      o,
      (sources, want) => readAll(sources, want ? onRecord : null, () => want, { lean: true }),
      found,
    );
    const ids = new Set(got.sessions.map((s) => s.id));
    const redact = secretsRedactor();
    const sessionOf = (m: Mark) => got.known.get(m.session) ?? got.known.get(m.holder);
    const shown = (m: Mark) => redact(shownPath(m.path, sessionOf(m)?.cwd ?? null));
    const project = (m: Mark) => sessionOf(m)?.project ?? "";
    const seen = marks
      .filter((m) => ids.has(m.holder) && !asking.asks(m.holder, m.t) && !(m.key !== null && failed.has(m.key)))
      .sort((a, b) => a.t - b.t || a.call - b.call);
    const kept = seen.filter((m) => m.inTime);
    const counted = kept.filter((m) => (!touches.size || touches.has(m.touch)) && (!asked || asked(m.path)));
    // The reads of a file its agent had read, with no edit of it since by
    // any agent, before the time asked of too.
    const rereads = new Set<Mark>();
    const readers = new Map<string, Set<string>>();
    for (const m of seen) {
      if (m.touch === "edit") readers.delete(m.path);
      else if (m.touch === "read") {
        const who = `${m.session}\0${m.agent}`;
        const of = readers.get(m.path) ?? new Set<string>();
        if (of.has(who) && m.inTime) rereads.add(m);
        readers.set(m.path, of.add(who));
      }
    }
    const current = currentOf(o, got.sessions);
    const unreadable = new Set(got.failed.map((f) => f.source.id)).size;
    const base = {
      scope: scopeAnswer(got, got.sessions.filter((s) => inWindow(s, o)).length, current),
      ...(unreadable && { unreadable }),
    };
    const total = {
      sessions: new Set(counted.map((m) => m.session)).size,
      files: new Set(counted.map((m) => `${project(m)}\0${shown(m)}`)).size,
      calls: new Set(counted.map((m) => m.call)).size,
      reads: counted.filter((m) => m.touch === "read").length,
      rereads: counted.filter((m) => rereads.has(m)).length,
    };

    if (!asked) {
      const rows = new Map<string, FileRow & { at: number; of: Set<string> }>();
      for (const m of counted) {
        const key = `${project(m)}\0${shown(m)}`;
        const row = rows.get(key) ?? {
          project: project(m),
          path: shown(m),
          sessions: 0,
          reads: 0,
          searches: 0,
          edits: 0,
          last: "",
          at: 0,
          of: new Set<string>(),
        };
        rows.set(key, row);
        row.of.add(m.session);
        row[COUNT[m.touch]]++;
        if (rereads.has(m)) row.rereads = (row.rereads ?? 0) + 1;
        row.at = Math.max(row.at, m.t);
      }
      const sorted = [...rows.values()].sort(
        (a, b) => b.reads + b.searches + b.edits - (a.reads + a.searches + a.edits) || b.at - a.at,
      );
      const list = sorted.slice(0, limit).map(({ at, of, ...row }): FileRow => ({
        project: row.project,
        path: row.path,
        sessions: of.size,
        reads: row.reads,
        searches: row.searches,
        edits: row.edits,
        ...(row.rereads && { rereads: row.rereads }),
        last: stamp(at),
      }));
      return { ...base, total, files: list, ...(sorted.length > list.length && { more: sorted.length - list.length }) };
    }

    // Each session that touched a file asked of, by that file.
    const bySession = new Map<string, { marks: Mark[]; path: string; at: number }>();
    for (const m of counted) {
      const key = `${m.session}\0${shown(m)}`;
      const entry = bySession.get(key) ?? { marks: [], path: shown(m), at: 0 };
      entry.marks.push(m);
      entry.at = Math.max(entry.at, m.t);
      bySession.set(key, entry);
    }
    const sorted = [...bySession.values()].sort((a, b) => b.at - a.at);
    const list = sorted.slice(0, limit).map(({ marks: own, path: p }): FileSession => {
      const m0 = own[0];
      const s = sessionOf(m0);
      const counts: { reads: number; searches: number; edits: number; rereads?: number } = {
        reads: 0,
        searches: 0,
        edits: 0,
      };
      for (const m of own) {
        counts[COUNT[m.touch]]++;
        if (rereads.has(m)) counts.rereads = (counts.rereads ?? 0) + 1;
      }
      const edit = own.filter((m) => m.touch === "edit").sort((a, b) => a.t - b.t)[0];
      const line: FileSession = {
        session: refOf(hostOf.get(m0.holder) ?? s?.host ?? "claude", m0.session),
        project: project(m0),
        title: firsts.title(s, m0.session, redact),
        path: p,
        ...counts,
        first: stamp(Math.min(...own.map((m) => m.t))),
      };
      if (!edit) return line;
      // What it read or searched before, in the turn of that edit, the file
      // asked of aside, each once.
      const before: string[] = [];
      for (const m of kept)
        if (
          edit.turn !== null &&
          m.session === m0.session &&
          m.turn === edit.turn &&
          (m.t < edit.t || (m.t === edit.t && m.call < edit.call)) &&
          m.touch !== "edit" &&
          !asked(m.path)
        ) {
          const q = shown(m);
          if (!before.includes(q)) before.push(q);
        }
      return {
        ...line,
        edited: stamp(edit.t),
        ...(before.length && { before: before.slice(0, BEFORE) }),
        ...(before.length > BEFORE && { more: before.length - BEFORE }),
      };
    });
    return {
      ...base,
      total,
      sessions: list,
      ...(sorted.length > list.length && { more: sorted.length - list.length }),
    };
  } catch (e) {
    if (e instanceof NotFound) return e.missing;
    throw e;
  }
}
