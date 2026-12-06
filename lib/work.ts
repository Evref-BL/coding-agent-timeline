// What an agent asks of the work itself: the calls, listed or counted by
// tool, time, session or project, with their failures and how long they
// took, and either side of a time; and what changed on this machine around
// them: the plugins installed, the host updated, the settings and the
// guidance written, the releases tagged. The same scope, references and
// readers as lib/access.ts, and answers as plain objects, the essentials
// first, with counts of what was left out.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  NotFound,
  argsOf,
  currentOf,
  discoverAll,
  inWindow,
  lineFilter,
  matchesAll,
  parseQuery,
  partOf,
  readAll,
  refOf,
  scopeAnswer,
  scoped,
  stamp,
} from "./access.ts";
import type { Found, InScope, Missing, Scope, ScopeAnswer } from "./access.ts";
import { waitsForUser } from "./calls.ts";
import { BuildError } from "./errors.ts";
import { git } from "./git.ts";
import { READERS } from "./hosts/index.ts";
import { secretsRedactor } from "./redact.ts";
import type { HostName, LineHolds, SourceRecord } from "./sources.ts";
import { localDay } from "./time.ts";

// --- Lines read --------------------------------------------------------------

const TOOL_USE = Buffer.from('"type":"tool_use"');
const NAME_KEY = Buffer.from('"name":"');
const CALL_KEY = Buffer.from('"tool_use_id":"');

/** The string a line's bytes hold after `key`, up to its closing quote. */
function valueAfter(line: Buffer, key: Buffer, from = 0): string | null {
  const i = line.indexOf(key, from);
  if (i < 0) return null;
  const a = i + key.length,
    b = line.indexOf(34, a);
  return b > a && b - a <= 200 ? line.toString("latin1", a, b) : null;
}

/** Whether a response's bytes call a tool whose name `match` takes. */
function callsMatching(line: Buffer, match: (name: string) => boolean): boolean {
  for (let i = line.indexOf(NAME_KEY); i >= 0; i = line.indexOf(NAME_KEY, i + 1)) {
    const name = valueAfter(line, NAME_KEY, i);
    if (name !== null && match(name)) return true;
  }
  return false;
}

/** Tool names as given, matching a call's in any case, `*` matching any
 * end; null for none given, which matches every call. */
export function toolMatcher(given: readonly string[] = []): ((name: string) => boolean) | null {
  const names = given
    .flatMap((g) => g.split(","))
    .map((g) => g.trim().toLowerCase())
    .filter(Boolean);
  if (!names.length) return null;
  const tests = names.map((n) =>
    n.endsWith("*") ? (x: string) => x.startsWith(n.slice(0, -1)) : (x: string) => x === n,
  );
  return (name) => {
    const l = name.toLowerCase();
    return tests.some((t) => t(l));
  };
}

/** The records of a read that are not copies, or that stand for an original
 * no longer on this machine, each with the session whose transcript holds
 * it, which says whether it is in the scope. */
function originals(present: Set<string>, holderOf: Map<string, string>) {
  return (r: SourceRecord): string | null => {
    if (!r.copied) return r.session;
    return present.has(r.session) ? null : (holderOf.get(r.locator) ?? r.session);
  };
}

/** Where each transcript is, by the session it is of. */
function holders(found: ReturnType<typeof discoverAll>) {
  const holderOf = new Map<string, string>();
  for (const s of found) for (const loc of [s.locator, ...s.subagents.map((a) => a.locator)]) holderOf.set(loc, s.id);
  return holderOf;
}

// --- calls ------------------------------------------------------------------

/** What calls takes: which calls, by tool name, by words their arguments
 * hold (every word of one of `args`), whose, failed only; how to count them,
 * `by` one or two of DIMS; a time to answer either side of; how many calls
 * or rows at most; and where. */
export interface CallsOptions extends Scope {
  tools?: readonly string[];
  args?: readonly string[];
  who?: string;
  failed?: boolean;
  by?: readonly string[];
  split?: number;
  limit?: number;
}

/** What calls are counted by. */
export const DIMS = ["tool", "day", "week", "hour", "session", "project"] as const;
export type Dim = (typeof DIMS)[number];
const TIMES = new Set<Dim>(["day", "week", "hour"]);

/** A call, with its reference, when it was made, its tool, its arguments in
 * short, how long it took until its result, whether it failed, whether it
 * waited for the user's answer, and the subagent that made it. */
export interface CallLine {
  ref: string;
  t: string;
  tool: string;
  args: string;
  secs?: number;
  error?: true;
  waits?: true;
  subagent?: string;
}

/** The calls of one value of each dimension counted by: how many, how many
 * failed, and their seconds, each call's from it to its result. */
export type CallRow = { [d in Dim]?: string } & { calls: number; failed: number; secs: number };

/** What a span holds: its sessions, its turns, the calls asked for, the
 * failed among them and their seconds. */
export interface Totals {
  sessions: number;
  turns: number;
  calls: number;
  failed: number;
  secs: number;
}

/** One side of a split: its totals and its rows, and how many rows were
 * left out. */
export interface Side extends Totals {
  rows: CallRow[];
  more?: number;
}

/** What calls answers: where it looked and its totals; then the calls,
 * newest first, or the rows counted; or, split, each side's; and how many
 * were left out. */
export interface CallsAnswer {
  scope: ScopeAnswer;
  total?: Totals;
  calls?: CallLine[];
  rows?: CallRow[];
  split?: string;
  before?: Side;
  after?: Side;
  more?: number;
  unreadable?: number;
}

interface Call {
  host: HostName;
  /** The session that made it, and the one whose transcript holds it. */
  session: string;
  holder: string;
  agent: string;
  id: string | null;
  turn: string | null;
  t: number;
  tool: string;
  /** Its arguments, kept for the newest calls only, which are listed. */
  input?: unknown;
  end: number | null;
  error: boolean;
  waits: boolean;
}

const pad = (n: number) => String(n).padStart(2, "0");

/** A time's ISO week, local, such as 2026-W49. */
function isoWeek(t: number): string {
  const d = new Date(t * 1000);
  const day = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  const dow = (day.getDay() + 6) % 7;
  day.setDate(day.getDate() - dow + 3); // the week's Thursday names its year
  const first = new Date(day.getFullYear(), 0, 4);
  const week = 1 + Math.round(((day.getTime() - first.getTime()) / 86400000 - 3 + ((first.getDay() + 6) % 7)) / 7);
  return `${day.getFullYear()}-W${pad(week)}`;
}

const secs = (n: number) => Math.round(n * 10) / 10;

/**
 * The calls in a scope: the newest first, or counted `by` one or two
 * dimensions; either side of `split`, a time, each side with its sessions
 * and turns, so that rates compare. A call's seconds run from it to its
 * result: calls made at once each count theirs.
 */
export function calls(o: CallsOptions): CallsAnswer | Missing {
  const match = toolMatcher(o.tools);
  const queries = (o.args ?? []).map(parseQuery).filter((q) => q.length);
  const argLines = queries.map(lineFilter);
  const argsMatch = (input: unknown) => {
    if (!queries.length) return true;
    const text = typeof input === "string" ? input : (JSON.stringify(input) ?? "");
    return queries.some((q) => matchesAll(q, text));
  };
  const who = o.who === undefined ? null : o.who.trim().toLowerCase();
  if (who !== null && who !== "agent" && who !== "subagent")
    throw new BuildError(`--who takes agent or subagent, not ${JSON.stringify(o.who)}`);
  const by = (o.by ?? [])
    .flatMap((b) => b.split(","))
    .map((b) => b.trim().toLowerCase())
    .filter(Boolean);
  for (const b of by)
    if (!(DIMS as readonly string[]).includes(b))
      throw new BuildError(`--by takes ${DIMS.join(", ")}, not ${JSON.stringify(b)}`);
  if (by.length > 2) throw new BuildError("--by takes one or two of them");
  const dims = (by.length ? by : o.split !== undefined ? ["tool"] : []) as Dim[];
  const limit = o.limit ?? (dims.length ? 50 : 20);
  const inTime = (t: number | null): t is number =>
    t !== null && (o.since === undefined || t >= o.since) && (o.until === undefined || t < o.until);

  const found = discoverAll();
  const present = new Set(found.map((s) => s.id));
  const hostOf = new Map(found.map((s) => [s.id, s.host]));
  const original = originals(present, holders(found));
  const wantedCalls = new Set<string>();
  const wanted = (line: Buffer, holds: LineHolds) => {
    if (holds === "response")
      return (
        line.includes(TOOL_USE) &&
        (match === null || callsMatching(line, match)) &&
        (!argLines.length || argLines.some((f) => f(line)))
      );
    if (holds !== "result") return false;
    const id = valueAfter(line, CALL_KEY);
    return id !== null && wantedCalls.has(id);
  };
  const all: Call[] = [];
  const byId = new Map<string, Call>();
  const turns: { session: string; holder: string; t: number }[] = [];
  const seenTurns = new Set<string>();
  const seenCalls = new Set<string>();
  // The newest calls keep their arguments, to list them.
  const listed: Call[] = [];
  const keepInput = (c: Call, input: unknown) => {
    if (dims.length) return;
    c.input = input;
    listed.push(c);
    if (listed.length > 4 * limit + 16) {
      listed.sort((a, b) => b.t - a.t);
      for (const old of listed.splice(limit)) delete old.input;
    }
  };
  const onRecord = (r: SourceRecord) => {
    const holder = original(r);
    if (holder === null) return;
    if (r.type === "turn") {
      if (r.agent !== "" || !inTime(r.t)) return;
      const key = `${r.session}\0${r.id}`;
      if (seenTurns.has(key)) return;
      seenTurns.add(key);
      turns.push({ session: r.session, holder, t: r.t });
    } else if (r.type === "call") {
      if (r.name === null || !inTime(r.t) || (match !== null && !match(r.name)) || !argsMatch(r.input)) return;
      if (who !== null && (who === "agent") !== (r.agent === "")) return;
      if (r.id !== null) {
        const key = `${r.session}\0${r.agent}\0${r.id}`;
        if (seenCalls.has(key)) return;
        seenCalls.add(key);
        wantedCalls.add(r.id);
      }
      const c: Call = {
        host: hostOf.get(holder) ?? "claude",
        session: r.session,
        holder,
        agent: r.agent,
        id: r.id,
        turn: r.turn,
        t: r.t,
        tool: r.name,
        end: null,
        error: false,
        waits: waitsForUser(r.name, r.input),
      };
      all.push(c);
      if (r.id !== null) byId.set(`${r.session}\0${r.agent}\0${r.id}`, c);
      keepInput(c, r.input);
    } else if (r.type === "result" && r.call !== null) {
      const c = byId.get(`${r.session}\0${r.agent}\0${r.call}`);
      if (!c || c.end !== null) return;
      c.end = r.t;
      c.error = r.outcome === "error";
    }
  };
  try {
    const got = scoped(o, (sources, want) => readAll(sources, onRecord, want ? () => wanted : () => false), found);
    const ids = new Set(got.sessions.map((s) => s.id));
    const kept = all.filter((c) => ids.has(c.holder) && (!o.failed || c.error));
    const keptTurns = turns.filter((t) => ids.has(t.holder));
    const current = currentOf(o, got.sessions);
    const unreadable = new Set(got.failed.map((f) => f.source.id)).size;
    const base = {
      scope: scopeAnswer(got, got.sessions.filter((s) => inWindow(s, o)).length, current),
      ...(unreadable && { unreadable }),
    };
    const project = (sid: string) => got.known.get(sid)?.project ?? "";
    if (o.split !== undefined) {
      const at = o.split;
      const side = (before: boolean): Side =>
        sideOf(
          kept.filter((c) => c.t < at === before),
          keptTurns.filter((t) => t.t < at === before),
          dims,
          limit,
          project,
        );
      return { ...base, split: stamp(at), before: side(true), after: side(false) };
    }
    const total = totalsOf(kept, keptTurns);
    if (dims.length) {
      const { rows, more } = rowsOf(kept, dims, limit, project);
      return { ...base, total, rows, ...(more && { more }) };
    }
    const newest = kept.sort((a, b) => b.t - a.t).slice(0, limit);
    const redact = secretsRedactor();
    const lines = newest.map((c): CallLine => ({
      ref: refOf(c.host, c.session, c.agent, partOf(c.id)),
      t: stamp(c.t),
      tool: c.tool,
      args: argsOf(redact, c.tool, c.input ?? {}),
      ...(c.end !== null && { secs: secs(c.end - c.t) }),
      ...(c.error && { error: true as const }),
      ...(c.waits && { waits: true as const }),
      ...(c.agent && { subagent: c.agent }),
    }));
    return { ...base, total, calls: lines, ...(kept.length > lines.length && { more: kept.length - lines.length }) };
  } catch (e) {
    if (e instanceof NotFound) return e.missing;
    throw e;
  }
}

/** A span's totals: its sessions and turns, and the calls'. */
function totalsOf(list: Call[], turns: { holder: string }[]): Totals {
  return {
    sessions: new Set([...turns.map((t) => t.holder), ...list.map((c) => c.holder)]).size,
    turns: turns.length,
    calls: list.length,
    failed: list.filter((c) => c.error).length,
    secs: secs(list.reduce((n, c) => n + (c.end === null ? 0 : c.end - c.t), 0)),
  };
}

/** The calls counted by each value of `dims`: times in order, the others
 * by how many calls each holds, the most first. */
function rowsOf(
  list: Call[],
  dims: Dim[],
  limit: number,
  project: (sid: string) => string,
): { rows: CallRow[]; more: number } {
  const keyOf = (d: Dim, c: Call): string => {
    switch (d) {
      case "tool":
        return c.tool;
      case "day":
        return localDay(c.t);
      case "hour":
        return `${localDay(c.t)}T${pad(new Date(c.t * 1000).getHours())}`;
      case "week":
        return isoWeek(c.t);
      case "session":
        return refOf(c.host, c.holder);
      case "project":
        return project(c.holder);
    }
  };
  const rows = new Map<string, CallRow>();
  const sizes = dims.map(() => new Map<string, number>());
  for (const c of list) {
    const keys = dims.map((d) => keyOf(d, c));
    const k = keys.join("\0");
    let row = rows.get(k);
    if (!row) {
      row = { calls: 0, failed: 0, secs: 0 };
      dims.forEach((d, i) => (row![d] = keys[i]));
      rows.set(k, row);
    }
    row.calls += 1;
    if (c.error) row.failed += 1;
    if (c.end !== null) row.secs += c.end - c.t;
    keys.forEach((key, i) => sizes[i].set(key, (sizes[i].get(key) ?? 0) + 1));
  }
  const order = [...rows.values()].sort((a, b) => {
    for (const [i, d] of dims.entries()) {
      const x = a[d]!,
        y = b[d]!;
      if (x === y) continue;
      if (TIMES.has(d)) return x < y ? -1 : 1;
      return sizes[i].get(y)! - sizes[i].get(x)! || byName(x, y);
    }
    return 0;
  });
  for (const r of order) r.secs = secs(r.secs);
  return { rows: order.slice(0, limit), more: Math.max(0, order.length - limit) };
}

/** Names in order, in any case first. */
const byName = (x: string, y: string) => {
  const a = x.toLowerCase(),
    b = y.toLowerCase();
  return a < b ? -1 : a > b ? 1 : x < y ? -1 : x > y ? 1 : 0;
};

/** One side of a split: its totals and its rows. */
function sideOf(
  list: Call[],
  turns: { holder: string }[],
  dims: Dim[],
  limit: number,
  project: (sid: string) => string,
): Side {
  const { rows, more } = rowsOf(list, dims, limit, project);
  return { ...totalsOf(list, turns), rows, ...(more && { more }) };
}

// --- events -----------------------------------------------------------------

/** What changed: a plugin installed or updated; the host's version, first
 * seen in a session; a settings file written; guidance written, a CLAUDE.md,
 * an AGENTS.md, a memory, a skill; a release tagged. */
export const EVENT_KINDS = ["plugin", "host", "config", "guidance", "release"] as const;
export type EventKind = (typeof EVENT_KINDS)[number];

/** A change, newest first: when, what kind, in a few words, the reference of
 * the call or session it was made in where one made it, and for writes, how
 * many in that turn. */
export interface ChangeEvent {
  t: string;
  kind: EventKind;
  what: string;
  ref?: string;
  n?: number;
}

/** What events answers: the changes, newest first, and how many were left
 * out. */
export interface EventsAnswer {
  events: ChangeEvent[];
  more?: number;
}

/** What events takes: which kinds, the time, how many at most. */
export interface EventsOptions {
  kinds?: readonly string[];
  since?: number;
  until?: number;
  limit?: number;
}

const WRITES = new Set(["Edit", "Write", "MultiEdit"]);
const FILE_KEY = Buffer.from('"file_path":"');
// What a written file's path holds where it may be settings or guidance.
const NEEDLES = [
  "CLAUDE",
  "AGENTS",
  "SKILL.md",
  "/memory/",
  "/skills/",
  "/agents/",
  "/commands/",
  "/output-styles/",
  "/hooks/",
  "settings.json",
  "settings.local.json",
  ".mcp.json",
  ".claude.json",
  "keybindings.json",
].map((n) => Buffer.from(n));

/** Whether a written file is settings or guidance, by its path. */
export function changeKind(file: string): "config" | "guidance" | null {
  const f = file.replace(/\\/g, "/");
  const base = f.slice(f.lastIndexOf("/") + 1);
  if (/^(?:CLAUDE|AGENTS|CLAUDE\.local)\.md$|\.AGENTS\.md$|^SKILL\.md$/i.test(base)) return "guidance";
  if (/\/\.claude\/(?:skills|agents|commands|output-styles)\//.test(f)) return "guidance";
  if (/\/\.claude\/projects\/[^/]+\/memory\//.test(f)) return "guidance";
  if (/\/\.claude\/(?:settings(?:\.local)?|keybindings)\.json$|\/\.claude\/hooks\/|\/\.claude\.json$/.test(f))
    return "config";
  if (base === ".mcp.json") return "config";
  return null;
}

/** A path as a person reads it, the home folder as `~`. */
function homeShort(file: string): string {
  const home = os.homedir();
  return file === home || file.startsWith(home + path.sep) ? "~" + file.slice(home.length) : file;
}

/**
 * What changed on this machine, newest first: from the hosts' own records,
 * the plugins; from every session, the host's versions and the settings and
 * guidance its calls wrote, a file's writes in one turn once; from the
 * repositories the sessions worked in, their tags.
 */
export function events(o: EventsOptions = {}): EventsAnswer {
  const kinds = new Set<EventKind>();
  for (const k of (o.kinds ?? [])
    .flatMap((x) => x.split(","))
    .map((x) => x.trim().toLowerCase())
    .filter(Boolean)) {
    if (!(EVENT_KINDS as readonly string[]).includes(k))
      throw new BuildError(`--kind takes ${EVENT_KINDS.join(", ")}, not ${JSON.stringify(k)}`);
    kinds.add(k as EventKind);
  }
  const wants = (k: EventKind) => !kinds.size || kinds.has(k);
  const limit = o.limit ?? 30;
  const inTime = (t: number | null): t is number =>
    t !== null && (o.since === undefined || t >= o.since) && (o.until === undefined || t < o.until);
  const out: (Omit<ChangeEvent, "t"> & { t: number })[] = [];

  if (wants("plugin"))
    for (const r of Object.values(READERS))
      for (const c of r.changes?.() ?? []) if (inTime(c.t)) out.push({ t: c.t, kind: c.kind, what: c.what });

  if (wants("host") || wants("config") || wants("guidance") || wants("release")) {
    const found = discoverAll();
    const present = new Set(found.map((s) => s.id));
    const hostOf = new Map(found.map((s) => [s.id, s.host]));
    const original = originals(present, holders(found));
    const writes = wants("config") || wants("guidance");
    const wantedCalls = new Set<string>();
    const wanted = (line: Buffer, holds: LineHolds) => {
      if (!writes) return false;
      if (holds === "response")
        return line.includes(TOOL_USE) && line.includes(FILE_KEY) && NEEDLES.some((n) => line.includes(n));
      if (holds !== "result") return false;
      const id = valueAfter(line, CALL_KEY);
      return id !== null && wantedCalls.has(id);
    };
    interface Write {
      host: HostName;
      session: string;
      agent: string;
      id: string | null;
      turn: string | null;
      t: number;
      kind: "config" | "guidance";
      file: string;
      failed: boolean;
    }
    const written: Write[] = [];
    const byCall = new Map<string, Write>();
    const onRecord = (r: SourceRecord) => {
      if (original(r) === null) return;
      if (r.type === "call") {
        if (r.name === null || !WRITES.has(r.name) || !inTime(r.t)) return;
        const file = r.input && typeof r.input === "object" ? (r.input as { file_path?: unknown }).file_path : null;
        if (typeof file !== "string") return;
        const kind = changeKind(file);
        if (kind === null || !wants(kind)) return;
        const w: Write = {
          host: hostOf.get(r.session) ?? "claude",
          session: r.session,
          agent: r.agent,
          id: r.id,
          turn: r.turn,
          t: r.t,
          kind,
          file,
          failed: false,
        };
        written.push(w);
        if (r.id !== null) {
          wantedCalls.add(r.id);
          byCall.set(`${r.session}\0${r.agent}\0${r.id}`, w);
        }
      } else if (r.type === "result" && r.call !== null && r.outcome === "error") {
        const w = byCall.get(`${r.session}\0${r.agent}\0${r.call}`);
        if (w) w.failed = true;
      }
    };
    const got: InScope = scoped(
      { all: true, since: o.since, until: o.until },
      (sources, want) => readAll(sources, onRecord, want ? () => wanted : () => false),
      found,
    );

    if (wants("host")) {
      const first = new Map<string, Found>();
      for (const s of got.sessions)
        if (s.version) {
          const key = `${s.host}\0${s.client ?? ""}\0${s.version}`;
          const had = first.get(key);
          if (!had || s.start < had.start) first.set(key, s);
        }
      for (const s of first.values())
        if (inTime(s.start))
          out.push({
            t: s.start,
            kind: "host",
            what: `${READERS[s.host].label} ${s.version}${s.client ? ` (${s.client})` : ""}`,
            ref: refOf(s.host, s.id),
          });
    }

    // A file's writes in one turn are one change.
    const once = new Map<string, Omit<ChangeEvent, "t"> & { t: number }>();
    for (const w of written) {
      if (w.failed) continue;
      const key = `${w.session}\0${w.turn ?? w.id}\0${w.file}`;
      const had = once.get(key);
      if (had) had.n = (had.n ?? 1) + 1;
      else
        once.set(key, {
          t: w.t,
          kind: w.kind,
          what: `wrote ${homeShort(w.file)}`,
          ref: refOf(w.host, w.session, w.agent, partOf(w.id)),
        });
    }
    out.push(...once.values());

    if (wants("release")) {
      const cwds = new Set<string>();
      for (const s of got.sessions) for (const c of s.cwds) cwds.add(c);
      out.push(...tagsIn(cwds).filter((e) => inTime(e.t)));
    }
  }
  out.sort((a, b) => b.t - a.t || a.what.localeCompare(b.what));
  const shown = out.slice(0, limit).map((e) => ({ ...e, t: stamp(e.t) }));
  return { events: shown, ...(out.length > shown.length && { more: out.length - shown.length }) };
}

/** The tags of the repositories that hold the folders, each repository
 * once, its worktrees with it: when each was made, and its name. */
function tagsIn(cwds: Iterable<string>): { t: number; kind: "release"; what: string }[] {
  const tops: string[] = [];
  const commons = new Map<string, string>();
  for (const cwd of [...cwds].sort()) {
    if (tops.some((t) => cwd === t || cwd.startsWith(t + path.sep))) continue;
    try {
      if (!fs.statSync(cwd).isDirectory()) continue;
    } catch {
      continue;
    }
    const lines = git(["rev-parse", "--show-toplevel", "--git-common-dir"], cwd).split("\n");
    if (lines.length < 2 || !lines[0]) continue;
    const top = path.resolve(lines[0]);
    tops.push(top);
    const common = path.resolve(cwd, lines[1]);
    if (!commons.has(common)) commons.set(common, top);
  }
  const out: { t: number; kind: "release"; what: string }[] = [];
  for (const [common, top] of commons) {
    // A repository is named after its main checkout, which holds its git folder.
    const name = path.basename(path.basename(common) === ".git" ? path.dirname(common) : top);
    const refs = git(["for-each-ref", "--format=%(creatordate:unix)\t%(refname:short)", "refs/tags"], top);
    for (const line of refs.split("\n")) {
      const [t, tag] = line.split("\t");
      if (tag && Number(t) > 0) out.push({ t: Number(t), kind: "release", what: `tagged ${name} ${tag}` });
    }
  }
  return out;
}
