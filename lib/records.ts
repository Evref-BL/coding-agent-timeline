// Records files as a source of sessions: the files lib/record-format.ts
// describes, written by any tool from whatever it has, or by `records` from
// this machine's sessions. They are read as a host's transcripts are, so
// that each command and page answers of them what it answers of a session
// here, as far as they hold it, and says what they do not.
import fs from "node:fs";
import path from "node:path";
import { BuildError } from "./errors.ts";
import {
  malformed,
  messageRecord,
  newCoverage,
  newSession,
  resultRecord,
  saw,
  tally,
  usageRecord,
} from "./hosts/lines.ts";
import { CONTRACT, CONTRACT_MAJOR, RECORD_TYPES, recordLines, sessionLine } from "./record-format.ts";
import type { RecordLine, RecordType, SessionLine } from "./record-format.ts";
import { COUNTED, responseOf } from "./sources.ts";
import type {
  Coverage,
  MessageKind,
  RecordBase,
  Session,
  SessionSource,
  SourceReader,
  SourceRecord,
  ToolsTold,
} from "./sources.ts";
import { isDict } from "./text.ts";

/** The format a records file's sessions are read in. */
export const RECORDS_FORMAT = "timeline records";

/** Whether a session was found in a records file. */
export const isRecordsSource = (s: SessionSource): boolean => s.format.name === RECORDS_FORMAT;

/** The records files read from a folder or a file: their sessions; the files
 * left, each with why; and what of the files kept is left. */
export interface RecordsFound {
  sources: SessionSource[];
  refused: { file: string; why: string }[];
  noted: { file: string; why: string }[];
}

/** A file read: its session, and what it was when read. Its `fork` is the
 * one its session says, but where it would be its own ancestor. */
interface File {
  file: string;
  stamp: string;
  head: SessionLine;
  source: SessionSource;
  fork: NonNullable<SessionLine["fork"]> | null;
}

/** The files whose first line was read, by path: each until it changes. */
const files = new Map<string, File>();

const NEWLINE = 10;

/** A file's lines that are not blank, each with its number from 1. */
function* linesOf(bytes: Buffer): Generator<[text: string, line: number]> {
  for (let at = 0, line = 1; at < bytes.length; line++) {
    const nl = bytes.indexOf(NEWLINE, at);
    const end = nl < 0 ? bytes.length : nl;
    const text = bytes.toString("utf8", at, end).trim();
    if (text) yield [text, line];
    at = end + 1;
  }
}

/** The first line of a file, read without the rest. */
function firstLine(file: string): string {
  const fd = fs.openSync(file, "r");
  try {
    let got = Buffer.alloc(0);
    for (let size = 1 << 16; ; size *= 2) {
      const more = Buffer.allocUnsafe(size);
      const n = fs.readSync(fd, more, 0, size, got.length);
      got = Buffer.concat([got, more.subarray(0, n)]);
      const nl = got.indexOf(NEWLINE);
      if (nl >= 0 || n === 0) return got.toString("utf8", 0, nl < 0 ? got.length : nl).replace(/^﻿/, "");
    }
  } finally {
    fs.closeSync(fd);
  }
}

/** The problems Zod found, the first few, each with its field. */
const problems = (error: { issues: readonly { path: PropertyKey[]; message: string }[] }) =>
  error.issues
    .slice(0, 3)
    .map((i) => (i.path.length ? `${i.path.map(String).join(".")}: ` : "") + i.message)
    .join("; ");

/** A file's session, read from its first line: a string says why it is
 * none. */
function headOf(file: string): SessionLine | string {
  let given: unknown;
  try {
    given = JSON.parse(firstLine(file));
  } catch (e) {
    return e instanceof SyntaxError ? "its first line is no JSON" : `cannot be read: ${(e as Error).message}`;
  }
  if (!isDict(given) || given.type !== "session") return 'its first line is no "session" record';
  // The version first: another major version's fields are another's.
  const version = typeof given.contract === "string" ? /^(\d+)\.\d+$/.exec(given.contract) : null;
  if (version && +version[1] !== CONTRACT_MAJOR)
    return `it is written in version ${given.contract as string} of the records contract, and this timeline reads ${CONTRACT_MAJOR}.x`;
  const got = sessionLine.safeParse(given);
  return got.success ? got.data : problems(got.error);
}

/** The records files under a folder, or the one given, each with what it is;
 * those a link leads to too, each file once. What cannot be looked into is
 * `refused`. */
function filesUnder(place: string, refused: RecordsFound["refused"]): [file: string, stat: fs.Stats][] {
  try {
    fs.statSync(place);
  } catch {
    throw new BuildError(`--records names ${place}, which is not there`);
  }
  const found: [string, fs.Stats][] = [];
  // By where each is, so that a link that leads back ends there.
  const seen = new Set<string>();
  const look = (at: string) => {
    try {
      const stat = fs.statSync(at);
      if (!stat.isDirectory() && at !== place && !(stat.isFile() && at.endsWith(".jsonl"))) return;
      const real = fs.realpathSync.native(at);
      if (seen.has(real)) return;
      seen.add(real);
      if (!stat.isDirectory()) found.push([at, stat]);
      else for (const name of fs.readdirSync(at).sort()) look(path.join(at, name));
    } catch (e) {
      const { code } = e as NodeJS.ErrnoException;
      // Gone since it was listed, or a link to nothing: there is no file.
      if (code !== "ENOENT") refused.push({ file: at, why: `cannot be read: ${code ?? (e as Error).message}` });
    }
  };
  look(place);
  return found;
}

/** What a file's first line may leave out, read from its records: when the
 * last was written, and the subagents they name. */
function restOf(file: string): { end: number | null; agents: string[] } {
  let end: number | null = null;
  const agents = new Set<string>();
  for (const [text, line] of linesOf(fs.readFileSync(file))) {
    if (line === 1) continue;
    try {
      const o: unknown = JSON.parse(text);
      if (!isDict(o)) continue;
      if (o.type !== "link" && typeof o.t === "number" && Math.abs(o.t) <= 1e11) end = Math.max(end ?? -Infinity, o.t);
      if (typeof o.agent === "string" && o.agent) agents.add(o.agent);
    } catch {
      // Counted when the session is read.
    }
  }
  return { end, agents: [...agents] };
}

/** The id of a record its source gives none, where one is needed to name it:
 * its line's. */
const lineId = (line: number) => `line-${line}`;
const LINE_ID = /^line-\d+$/;

/** Where a subagent's records are, in its session's file. */
const partOf = (file: string, agent: string) => (agent ? `${file}#${agent}` : file);

/** The sessions of the records files in `place`, a folder with those under
 * it or one file, the last active first. A BuildError where none can be
 * read, which says why. */
export function findRecords(place: string): RecordsFound {
  if (!place.trim()) throw new BuildError("--records takes a folder of records files, or one file");
  const refused: RecordsFound["refused"] = [];
  const held = new Map<string, File>();
  for (const [file, stat] of filesUnder(path.resolve(place), refused)) {
    const stamp = `${stat.size}:${stat.mtimeMs}`;
    let f = files.get(file);
    if (!f || f.stamp !== stamp) {
      const head = headOf(file);
      if (typeof head === "string") {
        refused.push({ file, why: head });
        continue;
      }
      try {
        f = { file, stamp, head, source: sourceOf(file, head, stat), fork: head.fork ?? null };
      } catch (e) {
        refused.push({ file, why: `cannot be read: ${(e as Error).message}` });
        continue;
      }
      files.set(file, f);
    }
    const twice = held.get(f.head.id);
    if (!twice) held.set(f.head.id, f);
    else
      refused.push({
        file,
        why:
          twice.head.host === f.head.host
            ? `${path.basename(twice.file)} holds its session too`
            : `its session has the id of ${twice.head.host}'s in ${path.basename(twice.file)}: ids are to differ, whatever the host`,
      });
  }
  // A session is no ancestor of its own: the fork that makes it one is left.
  const noted: RecordsFound["noted"] = [];
  for (const f of held.values()) f.fork = f.head.fork ?? null;
  for (const f of held.values()) {
    const line = new Set<string>();
    for (let at: File | undefined = f; at; at = at.fork ? held.get(at.fork.session) : undefined) {
      line.add(at.head.id);
      if (!at.fork || !line.has(at.fork.session)) continue;
      noted.push({ file: at.file, why: "its fork is left: it makes the session come from itself" });
      at.fork = null;
    }
  }
  for (const f of held.values()) f.source.parent = f.fork?.session ?? null;
  if (!held.size)
    throw new BuildError(
      refused.length
        ? `no session in ${place}: ${path.basename(refused[0].file)} is not read: ${refused[0].why}`
        : `no session in ${place}: it holds no .jsonl file`,
    );
  return { sources: [...held.values()].map((f) => f.source).sort((a, b) => b.updated - a.updated), refused, noted };
}

function sourceOf(file: string, head: SessionLine, stat: fs.Stats): SessionSource {
  const rest = head.end === undefined || head.subagents === undefined ? restOf(file) : null;
  const subagents = head.subagents ?? rest!.agents.map((id): { id: string; run?: string } => ({ id }));
  return {
    host: head.host,
    id: head.id,
    locator: file,
    folder: path.dirname(file),
    updated: head.end ?? rest!.end ?? stat.mtimeMs / 1000,
    created: null,
    format: { name: RECORDS_FORMAT, version: head.contract },
    parent: head.fork?.session ?? null,
    subagents: subagents.map((a) => ({ id: a.id, locator: partOf(file, a.id), run: a.run ?? null })),
  };
}

const headFor = (source: SessionSource): SessionLine => files.get(source.locator)!.head;

/** Where a records file is, from a session's or a subagent's locator in it;
 * null for any other locator. */
export function recordsFileOf(locator: string): string | null {
  if (files.has(locator)) return locator;
  // A folder's name, or a subagent's id, may hold a # too.
  for (let at = locator.indexOf("#"); at >= 0; at = locator.indexOf("#", at + 1)) {
    const file = locator.slice(0, at);
    if (files.has(file)) return file;
  }
  return null;
}

/** The hosts of the records files found, whose names references start with. */
export const recordsHosts = (): string[] => [...new Set([...files.values()].map((f) => f.head.host))];

/** The types of record whose lack is no matter to what an answer says it
 * lacks: the timeline makes the turns of a source that tells of none, and
 * each answer that places a call's start counts the calls without one; and
 * `events` names the hosts that do not tell which tools came and went. */
export const UNSAID: ReadonlySet<string> = new Set<RecordType>(["turn", "start", "tools"]);

/** How much a session's source, which covers the types `covers`, tells of a
 * type of record: some, where a records file calls it partial, whatever it
 * covers; all, where it covers it or a records file read holds it; else
 * none. */
export function tells(source: SessionSource, covers: readonly string[], type: RecordType): "all" | "some" | "none" {
  if (files.get(source.locator)?.head.partial?.includes(type)) return "some";
  return covers.includes(type) || typesIn.get(source.locator)?.has(type) ? "all" : "none";
}

/** What a session's source does not tell, or not whole: the types of record,
 * and the fields a records file's left out, as `usage.cacheRead`, once read;
 * but those of `UNSAID`. */
export function lacksOf(source: SessionSource, covers: readonly string[]): string[] {
  return [
    ...RECORD_TYPES.filter((t) => !UNSAID.has(t) && tells(source, covers, t) !== "all"),
    ...(left.get(source.locator) ?? []),
  ];
}

/** What the records files of some sessions do not tell, each with how many
 * sessions, where not all. */
export const lacksOfAll = (sources: readonly SessionSource[]): string[] =>
  lacksCounted(sources.map((s) => lacksOf(s, headFor(s).covers)));

/** What each of some sessions lacks, each with how many sessions do, where
 * not all. */
export function lacksCounted(lacks: readonly (readonly string[])[]): string[] {
  const n = new Map<string, number>();
  for (const l of lacks) for (const k of l) n.set(k, (n.get(k) ?? 0) + 1);
  const place = (k: string) => RECORD_TYPES.indexOf(k.split(".")[0] as RecordType) + (k.includes(".") ? 0.5 : 0);
  return [...n]
    .sort(([a], [b]) => place(a) - place(b))
    .map(([k, c]) => (c === lacks.length ? k : `${k} of ${c} session${c === 1 ? "" : "s"}`));
}
/** By file, once read: the types of record it holds, which its source tells
 * of, whether its first line says so or not; the fields its records left out
 * that a view counts on; and its lines that are no record of the contract:
 * how many, and the first's why. */
const typesIn = new Map<string, Set<string>>();
const left = new Map<string, Set<string>>();
const wrong = new Map<string, { n: number; line: number; why: string }>();

/** Whether a contract version is of a minor later than this one's. */
function laterMinor(version: string): boolean {
  const minor = (v: string) => Number(v.split(".")[1] ?? 0);
  return minor(version) > minor(CONTRACT);
}

/** What of the records files in `place` is not read, in a line each: the
 * files that hold no session, and of the sources read, the lines that are no
 * record of the contract. */
export function recordsWarnings(place: string, sources: readonly SessionSource[]): string[] {
  const name = (file: string) => path.relative(path.resolve(place), file) || path.basename(file);
  const { refused, noted } = findRecords(place);
  const read = new Set(sources.map((s) => s.locator));
  return [
    ...refused.map((r) => `${name(r.file)} is not read: ${r.why}`),
    ...noted.filter((r) => read.has(r.file)).map((r) => `${name(r.file)}: ${r.why}`),
    ...sources.flatMap((s) => {
      // One of a later minor version may be a type this one does not know.
      if (laterMinor(headFor(s).contract)) return [];
      return (["covers", "partial"] as const).flatMap((field) => {
        const odd = (headFor(s)[field] ?? []).filter((t) => !Object.hasOwn(recordLines, t));
        return odd.length
          ? [`${name(s.locator)}: ${field} names ${odd.map((t) => JSON.stringify(t)).join(", ")}, no type of record`]
          : [];
      });
    }),
    ...sources.flatMap(({ locator }) => {
      const w = wrong.get(locator);
      if (!w) return [];
      return [`${name(locator)}: ${w.n === 1 ? "a line is" : `${w.n} lines are`} not read: line ${w.line}: ${w.why}`];
    }),
  ];
}

/** The locators among `locators` whose records hold one of `needles`. */
export function recordsHolding(locators: readonly string[], needles: readonly string[]): string[] {
  const asked = new Map<string, string[]>();
  for (const l of locators) {
    const file = recordsFileOf(l);
    if (file) asked.set(file, [...(asked.get(file) ?? []), l]);
  }
  const holding = new Set<string>();
  const byLine = needles.some((n) => LINE_ID.test(n));
  for (const [file, list] of asked) {
    const bytes = fs.readFileSync(file);
    if (!byLine && !needles.some((n) => bytes.includes(n))) continue;
    for (const [text, line] of linesOf(bytes)) {
      if (line === 1 || !needles.some((n) => text.includes(n) || n === lineId(line))) continue;
      try {
        const o: unknown = JSON.parse(text);
        if (isDict(o)) holding.add(partOf(file, typeof o.agent === "string" ? o.agent : ""));
      } catch {
        // Counted when the session is read.
      }
      if (list.every((l) => holding.has(l))) break;
    }
  }
  return locators.filter((l) => holding.has(l));
}

const PROMPTS: ReadonlySet<string> = new Set(["human", "command", "shell", "peer", "notification"]);
const KINDS: Record<"user" | "agent", ReadonlySet<string>> = {
  user: new Set([...PROMPTS, "task", "context", "summary", "interruption", "output"]),
  agent: new Set(["text", "host"]),
};

/** A message's kind: one of a later minor version is no one's words. */
function kindOf(role: "user" | "agent", kind: string | undefined): MessageKind {
  if (kind === undefined) return role === "user" ? "human" : "text";
  return (KINDS[role].has(kind) ? kind : role === "user" ? "context" : "host") as MessageKind;
}

/** Reads one file, handing on its records as a host's reader does. */
function readFile(
  source: SessionSource,
  wants: (locator: string) => boolean,
  onRecord: (r: SourceRecord) => void,
): { session: Session; coverage: Coverage } {
  const { file, head, fork } = files.get(source.locator)!;
  const coverage = newCoverage(file, head.id, "");
  const cwds = new Set<string>([...(head.cwd ? [head.cwd] : []), ...(head.folders ?? [])]);
  const session = newSession(head.host, head.id, source, {
    folder: source.folder,
    project: head.project ?? (head.cwd ? (head.cwd.split(/[\\/]/).filter(Boolean).at(-1) ?? "") : ""),
    start: head.start ?? null,
    end: head.end ?? null,
    cwd: head.cwd ?? null,
    cwds,
    client: head.client ?? null,
    version: head.version ?? null,
    title: head.title ?? null,
    fork,
  });
  const records: [RecordLine, number][] = [];
  wrong.delete(file);
  const bad = (line: number, why: string) => {
    malformed(coverage, line, 10);
    const had = wrong.get(file);
    if (had) had.n += 1;
    else wrong.set(file, { n: 1, line, why });
  };
  try {
    for (const [text, line] of linesOf(fs.readFileSync(file))) {
      if (line === 1) continue;
      coverage.lines += 1;
      let o: unknown;
      try {
        o = JSON.parse(text);
      } catch {
        bad(line, "it is no JSON");
        continue;
      }
      const type = isDict(o) ? o.type : undefined;
      if (typeof type !== "string") {
        bad(line, "it has no type");
      } else if (!Object.hasOwn(recordLines, type)) {
        tally(coverage.unknown, type);
      } else {
        const got = recordLines[type as RecordType].safeParse(o);
        if (got.success) records.push([got.data as RecordLine, line]);
        else bad(line, problems(got.error));
      }
    }
  } catch (e) {
    coverage.error = (e as NodeJS.ErrnoException).code ?? (e as Error).message;
    return { session, coverage };
  }
  const types = new Set<string>(records.map(([r]) => r.type));
  typesIn.set(file, types);
  const turns = new Turns(head, types, named(records));
  const missing = new Set<string>();
  left.set(file, missing);
  // What its calls called, and what answered: a result names its tool.
  const tools = new Map<string, string>();
  // A source tells a field that one record has: where another has it not, as
  // a request cut short, that is the record's.
  const lacking = (type: RecordType, fields: readonly string[]) => {
    const list = records.filter(([r]) => r.type === type);
    for (const f of list.length ? fields : [])
      if (list.every(([r]) => (r as Record<string, unknown>)[f] === undefined)) missing.add(`${type}.${f}`);
  };
  lacking("result", ["outcome"]);
  lacking("usage", ["model", "input", "output", "cacheRead", "cacheWrite"]);
  for (const [r, line] of records) {
    // The host writes a link when it likes: it is no activity.
    if (r.type !== "link") saw(session, r.t);
    if (!head.folders && !r.agent && "cwd" in r && r.cwd) cwds.add(r.cwd);
    const agent = r.agent ?? "";
    const base: RecordBase & { t: number } = {
      session: head.id,
      agent,
      t: r.t,
      locator: partOf(file, agent),
      line,
      copied: false,
    };
    const opened = turns.opening(r, line);
    if (opened) onRecord({ ...base, type: "turn", id: opened, inferred: true, prompt: null });
    if (r.type === "call" && r.id !== undefined) tools.set(r.id, r.name);
    if (!wants(base.locator) && r.type !== "turn" && !(r.type === "message" && r.role === "user")) {
      coverage.unwanted += 1;
      continue;
    }
    const turn = "turn" in r && r.turn !== undefined ? r.turn : turns.at(agent, r.t);
    switch (r.type) {
      case "turn":
        onRecord({ ...base, type: "turn", id: r.id, inferred: false, prompt: r.prompt ?? null });
        break;
      case "message":
        onRecord({
          ...messageRecord(base, {
            id: r.id ?? null,
            role: r.role,
            kind: kindOf(r.role, r.kind),
            text: r.text,
            turn,
            queued: r.queued,
            response: r.response === undefined ? null : responseOf(r.response, head.id, agent),
            cwd: r.cwd,
            branch: r.branch,
          }),
          ...(r.n !== undefined && { n: r.n }),
        });
        break;
      case "call":
        onRecord({
          ...base,
          type: "call",
          id: r.id ?? null,
          name: r.name,
          input: r.input ?? null,
          message: r.message ?? null,
          turn,
          cwd: r.cwd ?? null,
          branch: r.branch ?? null,
        });
        break;
      case "start":
        onRecord({ ...base, type: "start", call: r.call || null, tool: r.tool ?? null });
        break;
      case "result":
        onRecord(
          resultRecord(base, {
            call: r.call,
            tool: tools.get(r.call) ?? r.tool ?? null,
            outcome: r.outcome ?? "ok",
            content: r.content ?? null,
            turn,
            subagent: r.subagent,
            run: r.run,
            untold: r.untold,
          }),
        );
        break;
      case "usage":
        onRecord(
          usageRecord(base, {
            // One its source names by no id is a request of its own.
            response: responseOf(r.response ?? `${COUNTED}${line}`, head.id, agent),
            model: r.model ?? null,
            input: r.input ?? 0,
            output: r.output ?? 0,
            cacheRead: r.cacheRead,
            cacheWrite: r.cacheWrite,
            cacheWrite1h: r.cacheWrite1h,
            webSearches: r.webSearches,
            reasoning: r.reasoning,
            effort: r.effort,
            fast: r.fast,
            turn,
            estimated: r.estimated,
          }),
        );
        break;
      case "compaction":
        onRecord({
          ...base,
          type: "compaction",
          id: r.id ?? null,
          request: r.request === undefined ? null : responseOf(r.request, head.id, agent),
          manual: r.manual ?? null,
          tokensBefore: r.tokensBefore ?? 0,
        });
        break;
      case "api-error":
        onRecord({
          ...base,
          type: "api-error",
          id: r.id ?? null,
          attempt: r.attempt ?? 0,
          retries: r.retries ?? 0,
          reason: r.reason,
        });
        break;
      case "tools":
        onRecord({
          ...base,
          type: "tools",
          id: r.id ?? null,
          turn,
          ...toldOf(r),
          ...(r.before && { before: toldOf(r.before) }),
        });
        break;
      case "link":
        onRecord({ ...base, type: "link", url: r.url });
        break;
    }
  }
  return { session, coverage };
}

/** What a line tells an agent of its tools, what it leaves out empty. */
const toldOf = (l: NonNullable<(RecordLine & { type: "tools" })["before"]>): ToolsTold => ({
  added: l.added ?? [],
  removed: l.removed ?? [],
  instructed: l.instructed ?? [],
  uninstructed: l.uninstructed ?? [],
  failed: (l.failed ?? []).map((f) => ({ server: f.server, reason: f.reason ?? null })),
});

/** The records with each call named by an id of its own, in its place among
 * them, and each of tools that has none by its line: a call without an id, or with one an earlier call has, as where a model
 * numbers the calls of each answer, by its line. A result is
 * the last such call's before it; one written before its call comes after
 * it. A start is of the call its id names, wherever it stands, and of none
 * known where several have that id. Answers the records given, changed. */
function named(records: [RecordLine, number][]): [RecordLine, number][] {
  const key = (agent: string | undefined, id: string) => `${agent ?? ""}\0${id}`;
  // The calls still to come, by their id, with the results that wait for them.
  const ahead = new Map<string, number>();
  for (const [r] of records)
    if (r.type === "call" && r.id !== undefined) {
      const k = key(r.agent, r.id);
      ahead.set(k, (ahead.get(k) ?? 0) + 1);
    }
  const ids = new Map<string, string>();
  const taken = new Set<string>();
  const waiting = new Map<string, [RecordLine, number][]>();
  const out: [RecordLine, number][] = [];
  for (const at of records) {
    const [r, line] = at;
    if (r.type === "call") {
      const given = r.id;
      if (given === undefined || taken.has(given)) r.id = lineId(line);
      else taken.add(given);
      out.push(at);
      if (given === undefined) continue;
      const k = key(r.agent, given);
      ids.set(k, r.id!);
      for (const [w, l] of waiting.get(k) ?? []) {
        (w as RecordLine & { type: "result" }).call = r.id!;
        out.push([w, l]);
      }
      waiting.delete(k);
      continue;
    }
    if (r.type === "tools") r.id ??= lineId(line);
    if (r.type === "start" && (ahead.get(key(r.agent, r.call)) ?? 0) > 1) r.call = "";
    if (r.type === "result") {
      const k = key(r.agent, r.call);
      const id = ids.get(k);
      if (id !== undefined) r.call = id;
      else if (ahead.has(k)) {
        waiting.set(k, [...(waiting.get(k) ?? []), at]);
        continue;
      }
    }
    out.push(at);
  }
  records.splice(0, records.length, ...out);
  return records;
}

/** The turns of a file's records: those it holds, or where its source tells
 * of none, those the person's prompts open. */
class Turns {
  private readonly told: boolean;
  /** When each turn started, in order, and its id. */
  private readonly starts: { t: number; id: string }[] = [];
  /** The turn of the call that started each subagent. */
  private readonly started = new Map<string, string | null>();

  constructor(head: SessionLine, types: ReadonlySet<string>, records: readonly [RecordLine, number][]) {
    this.told = head.covers.includes("turn") || types.has("turn");
    for (const [r, line] of records) {
      if (r.agent) continue;
      const id = r.type === "turn" ? r.id : this.opening(r, line);
      if (id !== null) this.starts.push({ t: r.t, id });
    }
    this.starts.sort((a, b) => a.t - b.t);
    // A subagent another one started is in the turn of that one's call.
    const calls = new Map<string, RecordLine>();
    for (const [r] of records) if (r.type === "call" && r.id !== undefined) calls.set(r.id, r);
    const runs = new Map<string, string[]>();
    for (const { id, run } of head.subagents ?? [])
      if (run !== undefined) runs.set(run, [...(runs.get(run) ?? []), id]);
    for (const [r] of records) {
      if (r.type !== "result") continue;
      const c = calls.get(r.call) ?? r;
      const of = [...(r.subagent !== undefined ? [r.subagent] : []), ...(runs.get(r.run ?? "") ?? [])];
      for (const id of of)
        if (!this.started.has(id))
          this.started.set(id, "turn" in c && c.turn !== undefined ? c.turn : this.at(c.agent ?? "", c.t));
    }
  }

  /** The id of the turn a record opens, where its source tells of none. */
  opening(r: RecordLine, line: number): string | null {
    if (this.told || r.type !== "message" || r.role !== "user" || r.agent || r.queued) return null;
    return PROMPTS.has(kindOf("user", r.kind)) ? (r.id ?? lineId(line)) : null;
  }

  /** The turn a record of `agent` at `t` is in, where it names none. */
  at(agent: string, t: number): string | null {
    const of = agent ? this.started.get(agent) : undefined;
    if (of) return of;
    let id: string | null = null;
    for (let lo = 0, hi = this.starts.length - 1; lo <= hi;) {
      const mid = (lo + hi) >> 1;
      if (this.starts[mid].t <= t) {
        id = this.starts[mid].id;
        lo = mid + 1;
      } else hi = mid - 1;
    }
    return id;
  }
}

/** The reader of records files, whatever host their sessions are of. */
export const recordsReader: SourceReader = {
  host: "records",
  label: "Records",
  homes: () => [],
  discover: () => [],
  mayHaveStartedIn: (source, dir) => {
    const { cwd } = headFor(source);
    return cwd !== undefined && (cwd === dir || cwd.startsWith(dir.endsWith(path.sep) ? dir : dir + path.sep));
  },
  mayBelongTo: (source, project) => recordsReader.projectOf(source)?.toLowerCase() === project,
  projectOf: (source) => {
    const { project, cwd } = headFor(source);
    return project ?? cwd?.split(/[\\/]/).filter(Boolean).at(-1) ?? "";
  },
  current: () => null,
  lineCalls: () => ({ calls: [], results: [] }),
  order: (sources) => sources,
  covers: (source) => headFor(source).covers as SourceRecord["type"][],
  files: (source) => [source.locator, ...source.subagents.map((a) => a.locator)],
  read(sources, onRecord, select) {
    const sessions = new Map<string, Session>();
    const coverage: Coverage[] = [];
    for (const s of sources) {
      const got = readFile(s, (loc) => select?.(loc) !== false, onRecord);
      sessions.set(s.id, got.session);
      coverage.push(got.coverage);
    }
    return { sessions, coverage };
  },
};
