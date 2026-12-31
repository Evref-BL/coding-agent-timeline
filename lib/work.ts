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
  Firsts,
  aboutOf,
  argsFound,
  argsText,
  currentTurn,
  holders,
  inTimeOf,
  inWindow,
  isMissing,
  matchesAll,
  orMissing,
  parseQuery,
  partOf,
  readingOf,
  scopeOf,
  scoped,
  stamp,
  toolPart,
  unreadableOf,
} from "./access.ts";
import type { Found, InScope, RecordPlace, Scope, ScopeAnswer } from "./access.ts";
import { discover, filesOf, homesChosen, labelOf, readAll, readerOf, refOf } from "./discovery.ts";
import type { Missing } from "./discovery.ts";
import { callReader, kindOf, shellOf, waitsForUser } from "./calls.ts";
import {
  AGAIN,
  CHECK_KINDS,
  SLOW_CALL,
  checkOfFlags,
  repeatsOf,
  resultOfFlags,
  type CheckKind,
  type CheckResult,
  type Step,
} from "./outcomes.ts";
import { argsKey, resultOf, workRules, type Check, type WorkRules } from "./checks.ts";
import { FOLLOW_UP } from "./comparison.ts";
import { touchesAsked, touchesOf, type Touched } from "./files.ts";
import { ArgumentError, listArg, oneOf } from "./errors.ts";
import { failMessage, failures, textOf } from "./failures.ts";
import { FRESH, readPart, writePart } from "./forge-cache.ts";
import { ALREADY_OPEN, LISTS, askGithub, couldOpen, openedWhileRan, ownerName } from "./forges.ts";
import { answering, checkoutsOf, folderCheck, git, leftOut, repoAt, repoName, sameRepo } from "./git.ts";
import type { Answer, FolderCheck, Held } from "./git.ts";
import { READERS } from "./hosts/index.ts";
import { readPage } from "./page-source.ts";
import { isDir, isFile, readOrEmpty } from "./probe.ts";
import { tells } from "./records.ts";
import { secretsRedactor } from "./redact.ts";
import { commandParts, gitAt, opener, placeOf, scriptEvents, shellPath } from "./shell.ts";
import { locatorsOf } from "./sources.ts";
import type {
  HomeRead,
  HostName,
  LineCalls,
  LineHolds,
  LineSelection,
  Session,
  SessionSource,
  SourceReader,
  SourceRecord,
  ToolsRecord,
} from "./sources.ts";
import type { Plugin } from "./types.ts";
import { MIN_UNITS, interval, median, medianInterval, timeTo } from "./stats.ts";
import type { Observed } from "./stats.ts";
import { USAGE_AFTER, costPart, takeUsage } from "./spend.ts";
import type { CostPart, Req } from "./spend.ts";
import { Overlaps } from "./overlaps.ts";
import { rowsOf } from "./rows.ts";
import { StartsRead, tenth as secs, shownSplit, startsOf } from "./starts.ts";
import type { Split, Starts } from "./starts.ts";
import { byName, roundTo } from "./text.ts";
import { isoWeek, localDay, pad, when } from "./time.ts";
import { TOOL_KINDS, ToolHistory, changeWords } from "./tools.ts";
import type { ToolChange } from "./tools.ts";

// --- Lines read --------------------------------------------------------------

/** A read's selection of the lines it may do without, each judged by what
 * its host's reader says of its calls, from its bytes. */
function byCalls(
  found: SessionSource[],
  wanted: (calls: LineCalls, line: Buffer, holds: LineHolds, host: HostName) => boolean,
): LineSelection {
  const readers = new Map<string, [SourceReader, HostName]>();
  for (const s of found) for (const loc of locatorsOf(s)) readers.set(loc, [readerOf(s), s.host]);
  return (loc) => {
    const [reader, host] = readers.get(loc) ?? [READERS.claude, "claude"];
    return (line, holds) => wanted(reader.lineCalls(line, holds, loc), line, holds, host);
  };
}

const HOUR = 3600;

/** The time a line's record gives itself, in seconds, read from its
 * bytes without reading the record; null where it gives none there. */
function stampOf(line: Buffer): number | null {
  const at = line.indexOf('"timestamp":"');
  if (at < 0) return null;
  const t = Date.parse(line.toString("latin1", at + 13, line.indexOf('"', at + 13)));
  return Number.isNaN(t) ? null : t / 1000;
}

/** Whether a tool is one of those asked for, by its name. */
export interface ToolMatcher {
  (name: string): boolean;
  /** Of the names asked for, those that none of the tools met so far has,
   * each with the tools that have a like name, `none` saying what met none;
   * undefined for none. */
  note: (none?: string) => string | undefined;
}

// How many tools of a like name a note lists.
const LIKE = 5;

/** Whether a name is `given`, in any case, each `*` standing for any
 * characters or none. It looks for each part between the stars once, from
 * where the one before ends: a regular expression tries every way to share
 * the name among the stars. */
function starMatcher(given: string): (name: string) => boolean {
  const [first, ...parts] = given.toLowerCase().split("*");
  const last = parts.pop();
  return (name) => {
    const s = name.toLowerCase();
    if (last === undefined) return s === first;
    if (!s.startsWith(first) || !s.endsWith(last)) return false;
    let at = first.length;
    for (const part of parts) {
      const i = s.indexOf(part, at);
      if (i < 0) return false;
      at = i + part.length;
    }
    return at + last.length <= s.length;
  };
}

/** Tool names as given, matching a call's in any case, each `*` matching any
 * characters or none; null for none given, which matches every call. */
export function toolMatcher(given: readonly string[] = []): ToolMatcher | null {
  const asked = given
    .flatMap((g) => g.split(","))
    .map((g) => g.trim())
    .filter(Boolean)
    .map((name) => ({
      name,
      fits: starMatcher(name),
      met: false,
    }));
  if (!asked.length) return null;
  // The tools met, each judged once: they are few, their calls many.
  const met = new Map<string, boolean>();
  const match = (name: string) => {
    const known = met.get(name);
    if (known !== undefined) return known;
    const by = asked.filter((a) => a.fits(name));
    for (const a of by) a.met = true;
    met.set(name, by.length > 0);
    return by.length > 0;
  };
  const note = (none = "no call read here is of a tool named") => {
    const missed = asked.filter((a) => !a.met);
    if (!missed.length) return undefined;
    return missed
      .map((a) => {
        const [part] = a.name
          .toLowerCase()
          .split("*")
          .sort((x, y) => y.length - x.length);
        const like = part ? [...met.keys()].filter((n) => n.toLowerCase().includes(part)).sort() : [];
        const more = like.length > LIKE ? ` and ${like.length - LIKE} more` : "";
        return `${none} ${a.name}${like.length ? `; like it: ${like.slice(0, LIKE).join(", ")}${more}` : ""}`;
      })
      .join(". ");
  };
  return Object.assign(match, { note });
}

/** Whether a call is of a tool asked for, by the name its host gives it or
 * by the one it counts by: both are met, for the note to name either. */
function asksFor(match: ToolMatcher | null, name: string, of: string): boolean {
  if (match === null) return true;
  const named = match(name);
  return match(of) || named;
}

// --- calls ------------------------------------------------------------------

/** What calls takes: which calls, by tool name, by words their arguments
 * hold (every word of one of `args`), whose, failed only; how to count them,
 * `by` one or two of DIMS; a time to answer either side of; how many calls
 * or rows at most; and where. */
export interface CallsOptions extends Scope {
  tools?: readonly string[];
  args?: readonly string[];
  full?: boolean;
  who?: string;
  failed?: boolean;
  /** Files the calls touched, each a whole path or the end of one. */
  files?: readonly string[];
  /** Checks of these kinds only. */
  checks?: readonly string[];
  /** Slow calls only: SLOW_CALL seconds or more, of an agent's own work. */
  slow?: boolean;
  /** Only the calls that ran SLOW_CALL seconds or more, of an agent's own
   * work: see `ranOf`. */
  ran?: boolean;
  /** What ranks the rows, `calls`, `secs` or `ran`, or the calls listed,
   * `time`, `secs` or `ran`. */
  order?: string;
  /** How large what the tools answered was, too. */
  sizes?: boolean;
  by?: readonly string[];
  split?: number;
  limit?: number;
  /** The plugins whose failure rules, checks and edits add to the base's. */
  plugins?: readonly Plugin[];
  /** The checks of the folder's config.json. */
}

/** What calls are counted by. */
export const DIMS = [
  "tool",
  "day",
  "week",
  "hour",
  "session",
  "who",
  "agent",
  "project",
  "failure",
  "pattern",
  "check",
] as const;
export type Dim = (typeof DIMS)[number];
const TIMES = new Set<Dim>(["day", "week", "hour"]);
/** What calls ranks its rows by, and the calls it lists; times counted by
 * stay in order. */
export const ROW_ORDERS = ["calls", "secs", "ran"] as const;
export const LIST_ORDERS = ["time", "secs", "ran"] as const;

/** A call, with its reference, when it was made, its tool, what the agent
 * said it is for, its arguments in short, or what of them the words asked
 * for are in, how long it took until its result, and of that, where its host
 * noted its start, the seconds before it and after, else those that other
 * calls of its session overlap; whether it failed, whether it waited for the user's answer, and the subagent that made it; whether it
 * is a check, of which kind, and whether it edits the work; and where it
 * repeats a failed call, that call, its attempt, and whether nothing was
 * edited between: a loop. */
export interface CallLine {
  ref: string;
  t: string;
  tool: string;
  /** The tool it passed its call on to, by the name the rows count it by. */
  runs?: string;
  about?: string;
  args: string;
  /** Asked for, the characters of text its tool answered. */
  size?: number;
  secs?: number;
  beforeStart?: number;
  afterStart?: number;
  overlapped?: number;
  error?: true;
  failure?: string;
  message?: string;
  waits?: true;
  subagent?: string;
  check?: CheckKind;
  result?: CheckResult;
  edit?: true;
  repeats?: string;
  attempt?: number;
  loop?: true;
}

/** How large the answers of some calls were, in characters of text as their
 * agents were given them: of how many calls, the median, the largest and
 * all together. */
export interface Sizes {
  answers: number;
  median: number;
  max: number;
  sum: number;
}

/** The calls of one value of each dimension counted by: how many, how many
 * failed, their seconds, each call's from it to its result, those they ran,
 * and those before and after the starts their hosts noted, or that others overlap; their answers' sizes where
 * asked for; its longest call where they are slow or ranked by seconds, or
 * the one that ran longest where ranked so; else, with sizes, the one with the
 * largest answer; else, counted by a pattern, its newest call. */
export type CallRow = { [d in Dim]?: string } & {
  calls: number;
  failed: number;
  secs: number;
  ran: number;
  starts?: Starts;
  sizes?: Sizes;
  /** Counted by tool, the names the hosts give it, where they are not its. */
  names?: string[];
  example?: string;
};

/** What a span holds: its sessions, its turns, the calls asked for, the
 * failed among them and their seconds, each call's own: those of calls made
 * at once overlap, and are no time on the clock; and those they ran, as
 * `ranOf` says. */
export interface Totals {
  sessions: number;
  turns: number;
  calls: number;
  failed: number;
  secs: number;
  ran: number;
  starts?: Starts;
  sizes?: Sizes;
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
  /** The tools asked for that no call read is of. */
  note?: string;
  unreadable?: number;
}

interface Call extends RecordPlace {
  /** The session whose transcript holds it. */
  holder: string;
  /** Its tool's name, as its host gives it. */
  tool: string;
  /** The tool it is of, by the one name a plugin gives it, else that. */
  of: string;
  /** Its arguments, read again for the calls listed only. */
  input?: unknown;
  end: number | null;
  /** Its answer's characters, read where they are asked for. */
  size?: number;
  /** Its seconds either side of its start, where its host noted one. */
  split?: Split | null;
  /** Where none is noted, its seconds that other calls of its session
   * overlap. */
  overlapped?: number;
  error: boolean;
  /** Where it failed: its message, secrets redacted, and the class a page
   * gave it where a page is read. */
  message?: string;
  given?: string;
  waits: boolean;
  /** Its check's kind, read first where it is asked for, else for the calls
   * listed only, with how it ended and whether it edited the work. */
  check: CheckKind | null;
  result?: CheckResult;
  edits?: boolean;
}

/** A failed call's class and pattern, a call that did not fail's `ok`. */
interface Why {
  failure(c: Call): string;
  pattern(c: Call): string;
}

function whyOf(plugins: readonly Plugin[]): Why {
  const { failClass, failPattern } = failures([...plugins]);
  return {
    failure: (c) => (!c.error ? "ok" : (c.given ?? failClass(c.message ?? ""))),
    pattern: (c) => (!c.error ? "ok" : failPattern(c.message ?? "")),
  };
}

/**
 * The calls in a scope: the newest first, or counted `by` one or two
 * dimensions; either side of `split`, a time, each side with its sessions
 * and turns, so that rates compare. A call's seconds run from it to its
 * result: calls made at once each count theirs. Where its host noted when it
 * started, they are told in two: before the start and after it. Where it did
 * not, those that other calls of the session overlap are told apart.
 */
export function calls(o: CallsOptions): CallsAnswer | Missing {
  const match = toolMatcher(o.tools);
  const queries = (o.args ?? []).map(parseQuery).filter((q) => q.length);
  const argsMatch = (input: unknown) => {
    if (!queries.length) return true;
    const text = argsText(input);
    return queries.some((q) => matchesAll(q, text));
  };
  const fileAsk = touchesAsked(o.files);
  const kinds = listArg(CHECK_KINDS, o.checks, "check");
  const work = workRules(o.plugins ?? [], o.reads?.checks);
  const who = o.who === undefined ? null : o.who.trim().toLowerCase();
  if (who !== null && who !== "agent" && who !== "subagent")
    throw new ArgumentError(`takes agent or subagent, not ${JSON.stringify(o.who)}`, "who");
  const by = listArg(DIMS, o.by, "by", { alias: { class: "failure" }, max: 2 });
  const dims: Dim[] = by.length ? by : o.split !== undefined ? ["tool"] : [];
  if (o.full && dims.length) throw new ArgumentError("lists individual calls only", "full");
  // A check's kind costs a read of its command: read for every call only
  // where it filters or counts them.
  const needsCheck = kinds.length > 0 || dims.includes("check");
  // Slow calls lead to what took long: the rows that ran the longest first.
  const order = dims.length
    ? oneOf(ROW_ORDERS, o.order, "order", o.slow || o.ran ? "ran" : "calls")
    : oneOf(LIST_ORDERS, o.order, "order", "time");
  const limit = o.limit ?? (dims.length ? 50 : 20);
  const inTime = inTimeOf(o);
  if (o.sizes && o.page !== undefined)
    throw new ArgumentError("a page does not hold what the tools answered whole: ask for sizes without page", "sizes");

  const found = discover(o);
  const { hostOf, original } = readingOf(found);
  const all: Call[] = [];
  const byId = new Map<string, Call>();
  const turns: { session: string; holder: string; t: number }[] = [];
  const seenTurns = new Set<string>();
  const seenCalls = new Set<string>();
  const starts = new StartsRead();
  const overlaps = new Overlaps();
  const asking = currentTurn(o);
  const redact = secretsRedactor();
  const plugins = o.plugins ?? o.reads?.plugins ?? [];
  const { failReason } = failures([...plugins]);
  const { toolOf } = callReader([...plugins]);
  const onRecord = (r: SourceRecord) => {
    const holder = original(r);
    if (holder === null) return;
    asking.see(r);
    // Before any filter: a call left out may overlap one kept.
    overlaps.see(r);
    if (r.type === "turn") {
      if (r.agent !== "" || !inTime(r.t)) return;
      const key = `${r.session}\0${r.id}`;
      if (seenTurns.has(key)) return;
      seenTurns.add(key);
      turns.push({ session: r.session, holder, t: r.t });
    } else if (r.type === "start") {
      starts.see(r);
    } else if (r.type === "call") {
      // Before any filter: one left out may contradict the start of one kept.
      starts.see(r);
      if (r.name === null || !inTime(r.t)) return;
      const of = toolOf(r.name, r.input);
      if (!asksFor(match, r.name, of) || !argsMatch(r.input)) return;
      if (fileAsk && !fileAsk(r.name, r.input, r.cwd)) return;
      if (who !== null && (who === "agent") !== (r.agent === "")) return;
      // A page's call says it; its arguments there are its detail alone.
      const check = !needsCheck
        ? null
        : r.work !== undefined
          ? checkOfFlags(r.work)
          : (work.checkOf(r.name, r.input, r.cwd)?.kind ?? null);
      if (kinds.length && (check === null || !kinds.includes(check))) return;
      if (r.id !== null) {
        const key = `${r.session}\0${r.agent}\0${r.id}`;
        if (seenCalls.has(key)) return;
        seenCalls.add(key);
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
        of,
        end: null,
        error: false,
        waits: waitsForUser(r.name, r.input),
        check,
        // Its arguments where no id finds them again.
        ...(r.id === null && { input: r.input }),
      };
      all.push(c);
      if (r.id !== null) byId.set(`${r.session}\0${r.agent}\0${r.id}`, c);
    } else if (r.type === "result" && r.call !== null) {
      const c = byId.get(`${r.session}\0${r.agent}\0${r.call}`);
      if (!c || c.end !== null) return;
      c.end = r.t;
      c.error = r.outcome === "error";
      // An answer that its source leaves out is of a size not known.
      if (o.sizes && (r.size !== undefined || r.content != null)) c.size = r.size ?? textOf(r.content).length;
      if (c.error) {
        c.message = redact(failMessage(r.content, redact, (text) => failReason(c.tool, text)));
        if (r.failure) c.given = r.failure;
      }
    }
  };
  return orMissing((): CallsAnswer => {
    // Every record of the sessions in scope is read: any call may overlap
    // those asked for.
    const got = scoped(
      o,
      (sources, want) => readAll(sources, want ? onRecord : null, want ? undefined : () => false, { lean: true }),
      found,
    );
    const ids = new Set(got.sessions.map((s) => s.id));
    const why = whyOf(plugins);
    const asked = all.filter(
      (c) =>
        ids.has(c.holder) &&
        (!o.failed || c.error) &&
        (!(o.slow || o.ran) || (slow(c) && !(c.error && why.failure(c) === "declined"))) &&
        !asking.asks(c.holder, c.t),
    );
    // A start may stand before its call, or after its result.
    for (const c of asked) {
      c.split = starts.of(c);
      if (c.end !== null && !c.split) c.overlapped = overlaps.of({ ...c, end: c.end });
    }
    const kept = o.ran ? asked.filter((c) => ranOf(c) >= SLOW_CALL) : asked;
    const keptTurns = turns.filter((t) => ids.has(t.holder) && !asking.asks(t.holder, t.t));
    const note = match?.note();
    const base = { scope: scopeOf(got, o), ...(note && { note }), ...unreadableOf(got) };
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
          why,
          { ...o, order },
        );
      return { ...base, split: stamp(at), before: side(true), after: side(false) };
    }
    const total = totalsOf(kept, keptTurns);
    if (dims.length) {
      const { rows, more } = callRows(kept, dims, limit, project, why, { ...o, order });
      return { ...base, total, rows, ...(more && { more }) };
    }
    const listed = kept.sort((a, b) => measureOf(order)(b) - measureOf(order)(a) || b.t - a.t).slice(0, limit);
    const repeats = inputsOf(listed, found, work, o.plugins ?? [], o.page !== undefined);
    const lines = listed.map((c): CallLine => {
      const r = repeats.get(c);
      const args =
        c.input == null
          ? ""
          : o.full
            ? fullArgs(redact.args(c.input), c.tool)
            : argsFound(redact, c.tool, c.input, queries);
      const about = aboutOf(redact, c.input, args);
      return {
        ref: refOf(c.host, c.session, c.agent, partOf(c.id)),
        t: stamp(c.t),
        tool: c.tool,
        ...(toolPart(c.of) !== toolPart(c.tool) && { runs: c.of }),
        ...(about && { about }),
        args,
        ...(c.size !== undefined && { size: c.size }),
        ...(c.end !== null && { secs: secs(c.end - c.t) }),
        ...shownSplit(c.split),
        ...(c.overlapped && { overlapped: secs(c.overlapped) }),
        ...(c.error && { error: true as const, failure: why.failure(c), message: c.message ?? "" }),
        ...(c.waits && { waits: true as const }),
        ...(c.agent && { subagent: c.agent }),
        ...(c.check && { check: c.check, ...(c.result && { result: c.result }) }),
        ...(c.edits && !c.error && { edit: true as const }),
        ...(r && { repeats: r.of, attempt: r.attempt, ...(!r.edited && { loop: true as const }) }),
      };
    });
    return { ...base, total, calls: lines, ...(kept.length > lines.length && { more: kept.length - lines.length }) };
  });
}

/** Keep a command's line breaks. An argument vector stays JSON so that
 * quoting and argument boundaries are not guessed from a joined string. */
function fullArgs(input: unknown, tool: string): string {
  if (typeof input === "string") return input;
  if (input && typeof input === "object") {
    const { command, cmd } = input as Record<string, unknown>;
    if (Array.isArray(command) || Array.isArray(cmd)) return JSON.stringify(input);
  }
  return shellOf(tool, input) ?? JSON.stringify(input);
}

/** Whether a call is slow: SLOW_CALL seconds or more until its result, and
 * the agent's own work, not a wait for the person or for subagents. A call
 * the person declined waited for them too; its class tells it. */
const slow = (c: Call) => c.end !== null && c.end - c.t >= SLOW_CALL && !c.waits && kindOf(c.tool) !== 2;

/** The seconds a call took until its result; 0 where it has none. */
const tookOf = (c: Call) => (c.end === null ? 0 : c.end - c.t);

/** The seconds a call ran, as far as its records tell: from the start its
 * host noted, else those that no other call of its session overlaps, which
 * are the least that may be its own. */
const ranOf = (c: Call) => (c.end === null ? 0 : (c.split?.afterStart ?? tookOf(c) - (c.overlapped ?? 0)));

type Order = (typeof ROW_ORDERS)[number] | (typeof LIST_ORDERS)[number];
/** What one call counts for in an order. */
const measureOf = (order: Order): ((c: Call) => number) =>
  order === "secs" ? tookOf : order === "ran" ? ranOf : order === "time" ? (c) => c.t : () => 1;
const sumOf = (list: Call[], measure: (c: Call) => number) => list.reduce((n, c) => n + measure(c), 0);

/** What a listed call repeats: the reference of the failed call it makes
 * again, its attempt, and whether anything was edited between. */
interface RepeatLine {
  of: string;
  attempt: number;
  edited: boolean;
}

/** Reads again the sessions of the calls listed, whole: the arguments of
 * those calls, which the first read does not keep, as calls are many and
 * some arguments long; and every call of those sessions with its result,
 * for the failed calls each listed one repeats, which the first read may
 * have filtered out. A page's call holds its detail for its arguments. */
function inputsOf(
  list: Call[],
  found: SessionSource[],
  work: WorkRules,
  plugins: readonly Plugin[],
  fromPage: boolean,
): Map<Call, RepeatLine> {
  const repeats = new Map<Call, RepeatLine>();
  if (!list.length) return repeats;
  const want = new Map<string, Call>();
  for (const c of list) if (c.id !== null) want.set(`${c.session}\0${c.agent}\0${c.id}`, c);
  const holders = new Set(list.map((c) => c.holder));
  const { detailOf } = callReader([...plugins]);
  interface Seen extends Step {
    key: string;
    ref: string;
    t: number;
    seq: number;
    ended?: boolean;
    work?: number;
    /** Its session, whose folder judges its edits once it is read; the
     * files it touched, read from the folder it ran in; and whether it is a
     * plugin's tool that changes code. */
    sid: string;
    files?: Touched[];
    code?: boolean;
  }
  const seen = new Map<string, Seen>();
  const checks = new Map<string, Check>();
  const hostOf = new Map(found.map((s) => [s.id, s.host]));
  let seq = 0;
  const { sessions } = readAll(
    found.filter((s) => holders.has(s.id)),
    (r) => {
      if (r.type === "call" && r.id !== null && r.name !== null) {
        const key = `${r.session}\0${r.agent}\0${r.id}`;
        if (seen.has(key)) return;
        const c = want.get(key);
        if (c && !("input" in c)) c.input = r.input;
        const check = r.work !== undefined ? null : work.checkOf(r.name, r.input, r.cwd);
        if (c) {
          c.check = r.work !== undefined ? checkOfFlags(r.work) : (check?.kind ?? null);
          if (check) checks.set(key, check);
        }
        seen.set(key, {
          key,
          ref: refOf(hostOf.get(r.session) ?? "claude", r.session, r.agent, partOf(r.id)),
          t: r.t ?? 0,
          seq: seq++,
          agent: `${r.session}\0${r.agent}`,
          turn: `${r.session}\0${r.turn}`,
          tool: r.name,
          detail: fromPage && typeof r.input === "string" ? r.input : detailOf(r.name, r.input),
          failed: false,
          edits: r.work !== undefined && (r.work & 16) !== 0,
          sid: r.session,
          // Read right after its check, from the same parse of its command.
          ...(r.work === undefined && {
            files: touchesOf(r.name, r.input, r.cwd),
            code: work.editsCode(r.name, r.input),
          }),
          ...(r.work !== undefined
            ? { again: (r.work & AGAIN) !== 0, work: r.work }
            : !fromPage && { args: argsKey(r.input) }),
        });
      } else if (r.type === "result" && r.call !== null) {
        const key = `${r.session}\0${r.agent}\0${r.call}`;
        const s = seen.get(key);
        if (!s || s.ended) return;
        s.ended = true;
        if (r.outcome === "error") s.failed = true;
        const c = want.get(key),
          check = checks.get(key);
        if (c && s.work !== undefined) c.result = resultOfFlags(s.work) ?? undefined;
        else if (c && check) c.result = resultOf(check, r.outcome === "error", () => textOf(r.content), r.untold);
      }
    },
    () => (_, holds: LineHolds) => holds === "response" || holds === "result",
    { lean: true },
  );
  const steps = [...seen.values()].sort((a, b) => a.t - b.t || a.seq - b.seq);
  // A call edits the work in the folder its session started in, as a page
  // judges it.
  for (const s of steps)
    if (s.work === undefined)
      s.edits = !!s.code || work.edits(String(s.tool), undefined, null, sessions.get(s.sid)?.cwd ?? null, s.files);
  // An edit that failed edited nothing.
  const made = repeatsOf(steps.map((s) => ({ ...s, edits: s.edits && !s.failed })));
  steps.forEach((s, i) => {
    const r = made[i];
    const c = want.get(s.key);
    if (c) c.edits = s.edits;
    if (r && c) repeats.set(c, { of: steps[r.of].ref, attempt: r.attempt, edited: r.edited });
  });
  return repeats;
}

/** A span's totals: its sessions and turns, and the calls'. */
function totalsOf(list: Call[], turns: { holder: string }[]): Totals {
  const starts = startsOf(list),
    sizes = sizesOf(list);
  return {
    sessions: new Set([...turns.map((t) => t.holder), ...list.map((c) => c.holder)]).size,
    turns: turns.length,
    calls: list.length,
    failed: list.filter((c) => c.error).length,
    secs: secs(sumOf(list, tookOf)),
    ran: secs(sumOf(list, ranOf)),
    ...(starts && { starts }),
    ...(sizes && { sizes }),
  };
}

/** The sizes of the answers of some calls; null where none was read. */
function sizesOf(list: Call[]): Sizes | null {
  const all = list.flatMap((c) => c.size ?? []);
  if (!all.length) return null;
  return {
    answers: all.length,
    median: Math.round(median(all)),
    max: all.reduce((a, b) => Math.max(a, b)),
    sum: all.reduce((a, b) => a + b),
  };
}

/** The calls counted by each value of `dims`: times in order, the others
 * ranked by `order`, the most first. */
function callRows(
  list: Call[],
  dims: Dim[],
  limit: number,
  project: (sid: string) => string,
  why: Why,
  { slow, sizes, order }: RowsAsked,
): { rows: CallRow[]; more: number } {
  const keyOf = (d: Dim, c: Call): string => {
    switch (d) {
      case "tool":
        return c.of;
      case "day":
        return localDay(c.t);
      case "hour":
        return `${localDay(c.t)}T${pad(new Date(c.t * 1000).getHours())}`;
      case "week":
        return isoWeek(c.t);
      case "session":
        return refOf(c.host, c.holder);
      case "who":
        return c.agent === "" ? "agent" : "subagent";
      case "agent":
        return refOf(c.host, c.session, c.agent);
      case "project":
        return project(c.holder);
      case "failure":
        return why.failure(c);
      case "pattern":
        return why.pattern(c);
      case "check":
        return c.check ?? "none";
    }
  };
  const byPattern = dims.includes("pattern");
  // A row holds its counts first, then its values; then the call that ran or
  // took the longest where they are ranked so or slow, else the largest
  // answer's where sizes are asked for, else, counted by a pattern, the
  // newest of its failed ones.
  const long = order === "ran" ? ranOf : slow || order === "secs" ? tookOf : null;
  const longer = (c: Call, than: Call | null, by: (c: Call) => number) =>
    c.end !== null && (than === null || (by(c) - by(than) || tookOf(c) - tookOf(than)) > 0);
  const row = (keys: string[], calls: Call[]): CallRow => {
    let failed = 0,
      shown: Call | null = null;
    for (const c of calls) {
      if (c.error) failed += 1;
      if (
        long
          ? longer(c, shown, long)
          : sizes
            ? (c.size ?? -1) > (shown?.size ?? -1)
            : byPattern && c.error && c.t >= (shown?.t ?? -Infinity)
      )
        shown = c;
    }
    const starts = startsOf(calls),
      large = sizesOf(calls);
    const r: CallRow = {
      calls: calls.length,
      failed,
      secs: secs(sumOf(calls, tookOf)),
      ran: secs(sumOf(calls, ranOf)),
      ...(starts && { starts }),
      ...(large && { sizes: large }),
    };
    dims.forEach((d, i) => (r[d] = keys[i]));
    const names = dims.includes("tool") ? [...new Set(calls.map((c) => c.tool))].sort(byName) : [];
    if (names.some((n) => n !== calls[0].of)) r.names = names;
    if (shown) r.example = refOf(shown.host, shown.session, shown.agent, partOf(shown.id));
    return r;
  };
  const { rows, more } = rowsOf(list, dims, limit, {
    keyOf,
    times: TIMES,
    when: (c) => c.t,
    measure: (calls) => sumOf(calls, measureOf(order)),
    row,
  });
  return { rows, more };
}

/** What the rows' examples and ranks follow. */
type RowsAsked = Pick<CallsOptions, "slow" | "sizes"> & { order: Order };

/** One side of a split: its totals and its rows. */
function sideOf(
  list: Call[],
  turns: { holder: string }[],
  dims: Dim[],
  limit: number,
  project: (sid: string) => string,
  why: Why,
  asked: RowsAsked,
): Side {
  const { rows, more } = callRows(list, dims, limit, project, why, asked);
  return { ...totalsOf(list, turns), rows, ...(more && { more }) };
}

// --- events -----------------------------------------------------------------

/** What changed: a plugin installed or updated; the host's version, first
 * seen in a session; a settings file written; guidance written, a CLAUDE.md,
 * an AGENTS.md, a memory, a skill; a release tagged. */
export const CHANGE_KINDS = ["plugin", "host", "config", "guidance", "release"] as const;
/** Those, and what changed in an agent's tools, told only where asked for,
 * by its kind or with `tools` for each. */
export const EVENT_KINDS = [...CHANGE_KINDS, ...TOOL_KINDS] as const;
export type EventKind = (typeof EVENT_KINDS)[number];

/** What events counts by. */
export const EVENT_DIMS = ["kind", "session", "day"] as const;

/** A change, newest first: when, what kind, in a few words, the reference of
 * the call, session or record it was made in where one made it, and for
 * writes, how many in that turn; for tools, how many. */
export interface ChangeEvent {
  t: string;
  kind: EventKind;
  what: string;
  ref?: string;
  n?: number;
}

/** What events answers: the changes, newest first, and how many were left
 * out; of a page, the page, and the kinds asked for that a page does not
 * hold, as they are this machine's. */
export interface EventsAnswer {
  /** Of the changes of tools: the sessions looked at, as `calls` says them. */
  scope?: ScopeAnswer;
  page?: string;
  lacks?: EventKind[];
  /** The page's text that is not text, read as empty. */
  warnings?: string[];
  /** The homes of Claude Code chosen, as a scope gives them. */
  homes?: HomeRead[];
  /** Counted, the changes and their rows, each with its newest one's. */
  total?: number;
  rows?: EventRow[];
  events?: ChangeEvent[];
  more?: number;
  /** The tools asked for that no session read was told of. */
  note?: string;
  /** The hosts of sessions looked at that do not record the tools they gave
   * an agent: whether those sessions lost some is not known. */
  untold?: string[];
  /** The hosts of sessions whose records files say they hold only some of
   * what the agent was told of its tools: they may have lost others. */
  partial?: string[];
  /** The sessions looked at for their tools that could not be read. */
  unreadable?: number;
  /** The folders that did not answer a look, whose tags are not listed. */
  unanswered?: string[];
}

/** How many changes, by what they are counted by, and the newest one's
 * reference. */
export type EventRow = { events: number; example?: string } & Partial<Record<(typeof EVENT_DIMS)[number], string>>;

/** What events takes: which kinds, the time, how many at most, and a page
 * or records files to read instead of this machine; what to count by; and
 * of the changes of tools alone, of which tools, and in which sessions. */
export interface EventsOptions extends Scope {
  kinds?: readonly string[];
  tools?: readonly string[];
  by?: readonly string[];
  limit?: number;
}

/** A change found: its time in seconds, and the session it was made in. */
interface FoundEvent extends Omit<ChangeEvent, "t"> {
  t: number;
  session?: string;
}

/** The part of a server's tools' names that is its own, as calls name them. */
const toolsOfServer = (server: string) => `mcp__${server.replace(/[^\w-]/g, "_")}__`;

/** What changed in the tools of the agents of the sessions in a scope, of
 * `kinds`, and the tools asked for that none was told of. */
function toolChanges(o: EventsOptions, kinds: ReadonlySet<EventKind>) {
  const match = toolMatcher(o.tools);
  const inTime = inTimeOf(o);
  const found = discover(o);
  const { hostOf, original } = readingOf(found);
  const redact = secretsRedactor();
  const history = new ToolHistory(holders(found));
  const onRecord = (r: SourceRecord) => {
    if (r.type !== "tools") return;
    history.take(r);
    if (match)
      for (const told of [r, r.before]) for (const n of [...(told?.added ?? []), ...(told?.removed ?? [])]) match(n);
  };
  // Several forks may hold what a session no longer here was told.
  const seen = new Set<string>();
  const list: (FoundEvent & { holder: string })[] = [];
  const note = (r: ToolsRecord, changes: ToolChange[]) => {
    const holder = original(r);
    if (holder === null || !inTime(r.t)) return;
    const key = `${r.session}\0${r.agent}\0${r.id ?? `${r.locator}:${r.line}`}`;
    if (seen.has(key)) return;
    seen.add(key);
    const host = hostOf.get(holder) ?? "claude";
    for (const c of changes) {
      if (!kinds.has(c.kind)) continue;
      const names = !match
        ? c.names
        : c.kind === "server-failed" || c.kind === "instructions"
          ? c.names.filter((n) =>
              match(toolsOfServer(n.split(c.kind === "instructions" ? / (?=taken|given)/ : ": ")[0])),
            )
          : c.names.filter(match);
      if (!names.length) continue;
      list.push({
        t: r.t,
        kind: c.kind,
        // Blanked before they are cut, too: a part of a secret is not known for one.
        what: redact(changeWords({ kind: c.kind, names: names.map((n) => redact(n)) })),
        ref: refOf(host, r.session, r.agent, partOf(r.id, r.turn)),
        ...(names.length > 1 && { n: names.length }),
        session: refOf(host, holder),
        holder,
      });
    }
  };
  const told = byCalls(found, (c) => c.tools === true);
  const got = scoped(
    { ...o, ...(o.project === undefined && o.session === undefined && { all: true }) },
    (sources, want) => readAll(sources, want ? onRecord : null, want ? told : () => false, { lean: true }),
    found,
  );
  for (const { record, changes } of history.changes()) note(record, changes);
  const ids = new Set(got.sessions.map((s) => s.id));
  const hosts = (much: ReturnType<typeof tells>) => {
    const of = got.sessions.filter(
      (s) => inWindow(s, o) && tells(s.source, readerOf(s.source).covers(s.source), "tools") === much,
    );
    return [...new Set(of.map((s) => labelOf(s.host)))].sort();
  };
  // The answer says the homes itself.
  const { homes: _, ...scope } = scopeOf(got, o);
  return {
    scope,
    unreadable: unreadableOf(got),
    list: list.filter((e) => ids.has(e.holder)),
    untold: hosts("none"),
    partial: hosts("some"),
    note: match?.note("no session read here was told of a tool named"),
  };
}

const WRITES = new Set(["Edit", "Write", "MultiEdit"]);
const FILE_KEY = Buffer.from('"file_path":"');
// What a written file's path holds where it may be settings or guidance.
const NEEDLES = [
  "CLAUDE",
  "AGENTS",
  "SKILL.md",
  ...["memory", "skills", "agents", "commands", "output-styles", "hooks"].flatMap((d) => [
    `/${d}/`,
    // A Windows path, its backslashes doubled in JSON.
    `\\\\${d}\\\\`,
  ]),
  "settings.json",
  "settings.local.json",
  ".mcp.json",
  ".claude.json",
  "keybindings.json",
].map((n) => Buffer.from(n));

/** Whether a written file is settings or guidance, by its path. */
export function changeKind(file: string): "config" | "guidance" | null {
  let f = file.replace(/\\/g, "/");
  // A home chosen holds what the host's own does, whatever its name.
  for (const { home } of homesChosen() ?? []) {
    const dir = home.replace(/\\/g, "/") + "/";
    if (f.startsWith(dir)) f = `/.claude/${f.slice(dir.length)}`;
  }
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
 * repositories the sessions worked in, their tags, of those that answer
 * a look as `answer` tells (`answering`).
 */
export function events(o: EventsOptions = {}, answer: Answer = answering): EventsAnswer | Missing {
  return orMissing(() => eventsIn(o, answer));
}

function eventsIn(o: EventsOptions, answer: Answer): EventsAnswer {
  const asked = listArg([...EVENT_KINDS, "tools"], o.kinds, "kind");
  const dims = listArg(EVENT_DIMS, o.by, "by", { max: 2 });
  // What narrows the changes of tools asks for them.
  const narrows =
    (["session", "project", "filter"] as const).find((k) => o[k] !== undefined) ?? (o.tools?.length ? "tool" : null);
  if (narrows && !asked.length) asked.push("tools");
  const kinds = new Set(asked.flatMap((k): readonly EventKind[] => (k === "tools" ? TOOL_KINDS : [k])));
  const wants = (k: EventKind) => (kinds.size ? kinds.has(k) : (CHANGE_KINDS as readonly string[]).includes(k));
  if (narrows && CHANGE_KINDS.some(wants))
    throw new ArgumentError(`goes with the kinds of changes of tools alone: tools, ${TOOL_KINDS.join(", ")}`, narrows);
  const limit = o.limit ?? 30;
  const inTime = inTimeOf(o);
  const out: FoundEvent[] = [];
  const unanswered: string[] = [];

  // A page holds its sessions' calls and the releases it shows, not what
  // this machine installed or ran.
  const page = o.page ? readPage(o.page) : null;
  if (wants("plugin") && !page && !o.records)
    for (const r of Object.values(READERS))
      for (const c of r.changes?.() ?? []) if (inTime(c.t)) out.push({ t: c.t, kind: c.kind, what: c.what });

  const tools = TOOL_KINDS.some(wants) && !page ? toolChanges(o, kinds) : null;
  if (tools) out.push(...tools.list);

  if (wants("host") || wants("config") || wants("guidance") || wants("release")) {
    const found = discover(o);
    const { hostOf, original } = readingOf(found);
    const writes = wants("config") || wants("guidance");
    const wantedCalls = new Set<string>();
    const wanted = byCalls(found, (c, line, holds) => {
      if (!writes) return false;
      if (holds === "response")
        return c.calls.length > 0 && line.includes(FILE_KEY) && NEEDLES.some((n) => line.includes(n));
      return holds === "result" && c.results.some((id) => wantedCalls.has(id));
    });
    interface Write extends RecordPlace {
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
        // A page without its calls' arguments holds what each acted on.
        const file =
          r.input && typeof r.input === "object"
            ? (r.input as { file_path?: unknown }).file_path
            : page && typeof r.input === "string"
              ? r.input
              : null;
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
      {
        all: true,
        since: o.since,
        until: o.until,
        ...(page && { page: o.page }),
        ...(o.records && { records: o.records }),
      },
      (sources, want) => readAll(sources, want ? onRecord : null, want ? wanted : () => false, { lean: true }),
      found,
    );

    if (wants("host") && !page) {
      // A version is first seen in the first session of all that ran it,
      // whatever the time asked for: those before it are read too, of each
      // only what places its records, which says its version.
      const all =
        o.since === undefined && o.until === undefined
          ? got.sessions
          : scoped(
              { all: true, ...(o.records && { records: o.records }) },
              (sources) => readAll(sources, null, () => false, { lean: true }),
              found,
            ).sessions;
      const first = new Map<string, Found>();
      for (const s of all)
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
            what: `${labelOf(s.host)} ${s.version}${s.client ? ` (${s.client})` : ""}`,
            ref: refOf(s.host, s.id),
          });
    }

    // A file's writes in one turn are one change.
    const once = new Map<string, FoundEvent>();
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

    if (wants("release") && page) {
      const d = page.data;
      for (const r of d.releases)
        if (inTime(d.t0 + r.t))
          out.push({ t: d.t0 + r.t, kind: "release", what: `tagged ${r.r.split("/").at(-1)} ${r.g}` });
    } else if (wants("release")) {
      const cwds = new Set<string>();
      for (const s of got.sessions) for (const c of s.cwds) cwds.add(c);
      const check = folderCheck(undefined, answer);
      out.push(...tagsIn(cwds, check).filter((e) => inTime(e.t)));
      unanswered.push(...leftOut(check));
    }
  }
  out.sort((a, b) => b.t - a.t || a.what.localeCompare(b.what));
  const shown = out
    .slice(0, limit)
    .map(({ t, kind, what, ref, n }) => ({ t: stamp(t), kind, what, ...(ref && { ref }), ...(n && { n }) }));
  const counted = dims.length ? eventRows(out, dims, limit) : null;
  const more = counted ? counted.more : out.length - shown.length;
  const lacks: EventKind[] = page
    ? [...(["plugin", "host"] as const).filter(wants), ...TOOL_KINDS.filter(wants)]
    : o.records && wants("plugin")
      ? ["plugin" as const]
      : [];
  const homes = page || o.records ? null : homesChosen();
  return {
    ...(tools && { scope: tools.scope }),
    ...(page && { page: page.file }),
    ...(homes && { homes }),
    ...(lacks.length && { lacks }),
    ...(page?.warnings && { warnings: page.warnings }),
    ...(tools?.note && { note: tools.note }),
    ...(counted ? { total: out.length, rows: counted.rows } : { events: shown }),
    ...(more > 0 && { more }),
    ...(tools?.untold.length && { untold: tools.untold }),
    ...(tools?.partial.length && { partial: tools.partial }),
    ...tools?.unreadable,
    ...(unanswered.length && { unanswered }),
  };
}

/** Changes counted by what `dims` say, the most first, days in order; "none"
 * for a change that no session made. */
function eventRows(list: FoundEvent[], dims: (typeof EVENT_DIMS)[number][], limit: number) {
  return rowsOf(list, dims, limit, {
    keyOf: (d, e) =>
      d === "kind" ? e.kind : d === "day" ? localDay(e.t) : (e.session ?? e.ref?.split("/")[0] ?? "none"),
    times: new Set(["day"] as const),
    when: (e) => e.t,
    measure: (l) => l.length,
    row: (keys, l): EventRow => {
      const newest = l.reduce((a, b) => (b.t > a.t ? b : a));
      return {
        events: l.length,
        ...Object.fromEntries(dims.map((d, i) => [d, keys[i]])),
        ...(newest.ref && { example: newest.ref }),
      };
    },
  });
}

/** The tags of the repositories that hold the folders, each repository
 * once, its worktrees with it: when each was made, and its name. Two clones
 * of one name give a tag once. A folder is looked into once it answered
 * `check`, which leaves out those that did not. */
function tagsIn(cwds: Iterable<string>, check: FolderCheck): { t: number; kind: "release"; what: string }[] {
  const tops = new Map<string, Held>();
  for (const [cwd, held] of checkoutsOf(cwds, check)) if (held && isDir(cwd)) tops.set(held.top, held);
  const commons = new Map<string, string>();
  for (const top of [...tops.keys()].sort()) {
    const at = repoAt(top, tops.get(top)!.gitDir);
    if (at && !commons.has(at[1])) commons.set(at[1], at[0]);
  }
  const out = new Map<string, { t: number; kind: "release"; what: string }>();
  for (const [common, top] of commons) {
    // A repository is named after its main checkout, which holds its git folder.
    const name = path.basename(path.basename(common) === ".git" ? path.dirname(common) : top);
    const refs = git(["for-each-ref", "--format=%(creatordate:unix)\t%(refname:short)", "refs/tags"], top);
    for (const line of refs.split("\n")) {
      const [t, tag] = line.split("\t");
      if (tag && Number(t) > 0)
        out.set(`${t} ${name} ${tag}`, { t: Number(t), kind: "release", what: `tagged ${name} ${tag}` });
    }
  }
  return [...out.values()];
}

// --- prs --------------------------------------------------------------------

/** What prs takes: which pull requests, by repository and state; which
 * calls to count, as calls takes them; whether to ask the forge again; how
 * many at most; and where. */
export interface PrsOptions extends Scope {
  repo?: string;
  state?: string;
  tools?: readonly string[];
  args?: readonly string[];
  refresh?: boolean;
  order?: string;
  limit?: number;
}

/** What prs ranks the pull requests by: the last active first, the
 * costliest, the longest the agent worked on, or the largest change. */
export const PR_ORDERS = ["active", "cost", "worktime", "size"] as const;

/** What says a call's branch: the reflog of the checkout it acted in; a
 * command of the sessions that put its folder on the branch; the host's
 * record of the folder the call ran in, since removed; else, where neither
 * the reflog nor a command reaches the call, the branch the reflog's first
 * move left, or the one the checkout has now. */
export type Evidence = "reflog" | "command" | "host" | "head";

/** A pull request and the work on it: the sessions whose calls ran on its
 * branch, their turns, the calls counted, failed and their seconds, what
 * places them and how many of them rest on a weak clue, the first and last
 * of them; the call or session that created it; and from the
 * forge its title, state, dates, checks and reviews. */
export interface PrLine {
  pr: string;
  url: string;
  title?: string;
  state?: "open" | "merged" | "closed";
  opened?: string;
  merged?: string;
  closed?: string;
  branch?: string;
  sessions: string[];
  others?: number;
  turns: number;
  calls: number;
  /** The calls counted by what says their branch. */
  evidence?: Partial<Record<Evidence, number>>;
  /** The calls counted whose repository is known by the branch's name
   * alone: no checkout there tells it. */
  named?: number;
  /** The calls counted that rest on one weak clue, `head` evidence or a
   * branch's name, which nothing else of their session backs. */
  weak?: number;
  failed: number;
  secs: number;
  first?: string;
  last?: string;
  created?: string;
  /** What says the session created it: `address`, its address in the
   * answer of the call that created it; `time`, that call ran when the
   * forge says it opened. */
  createdBy?: "address" | "time";
  checks?: { runs: number; failed: number };
  reviews?: number;
  /** The model requests placed on it, subagents' included, and what they
   * would cost at API list prices, in US dollars, in all and by kind. */
  requests?: number;
  cost?: number;
  costs?: CostPart["costs"];
  /** The agent's time on it, in seconds: the parts of its turns spent on
   * its requests and calls, waits for the person left out. */
  worktime?: number;
  /** The person's time on it, in seconds: `waits`, the calls on it that
   * waited for their answer; `replies`, from the agent's answer to their
   * next prompt, where that next turn worked on it too. */
  person?: { waits: number; replies: number };
  /** Its size, from the forge: the lines it adds and deletes, and the
   * files it changes. */
  additions?: number;
  deletions?: number;
  files?: number;
  /** After it merged: the pull request of its repository that reverted it;
   * those that changed one of its files within FOLLOW_UP; and whether it
   * lasted, neither reverted nor followed up once FOLLOW_UP passed. */
  reverted?: string;
  followedUp?: string[];
  lasted?: boolean;
}

/** What prs answers: where it looked, the pull requests, the last active
 * first, how many were left out, and the forge's repositories it could not
 * ask, answered from what it kept of them, or not at all; how many pull
 * requests listed have no checks or reviews as the forge did not answer;
 * and how many calls counted ran in a folder since removed whose branch
 * nothing tells. */
export interface PrsAnswer {
  scope: ScopeAnswer;
  summary?: PrsSummary;
  prs: PrLine[];
  more?: number;
  /** The tools asked for that no call read is of. */
  note?: string;
  cached?: string[];
  unasked?: string[];
  partial?: PartAnswer[];
  unchecked?: number;
  unreadable?: number;
  unplaced?: number;
  unanswered?: string[];
  /** What the requests in scope cost: `placed` on the pull requests kept,
   * listed or not, `unplaced` on none of them, with the sessions that spent
   * the most there; the two add up to what cost answers for the same
   * scope. */
  spend?: { placed: CostPart; unplaced: CostPart & { sessions?: UnplacedSession[] } };
  /** The pull requests whose size and files the forge did not answer. */
  unsized?: number;
}

/** A pull request as kept from the forge. */
interface ForgePr {
  number: number;
  title: string;
  url: string;
  state: "open" | "merged" | "closed";
  createdAt: string;
  mergedAt: string | null;
  closedAt: string | null;
  headRefName: string;
  /** The repository its branch is in, as a fork; null where it was
   * deleted, none where kept by a version that did not ask. */
  head?: string | null;
  /** When it last changed; none where kept by a version that did not ask. */
  updatedAt?: string;
}
/** A pull request's checks on its last commit, and its reviews. */
interface Details {
  checks: { runs: number; failed: number };
  reviews: number;
}
/** What is kept of the forge's answers, with when each was asked. */
/** A repository's pull requests as kept, when they were asked, and the time
 * the last of them was updated, the answer reaching back to then: null where
 * it holds all; whether the page cap stopped it there; and when the latest
 * was updated, by GitHub's clock. */
interface KeptList {
  at: number;
  prs: ForgePr[];
  reach?: number | null;
  capped?: boolean;
  newest?: number;
}
/** A pull request's size, the files it changes, the first FILES, and the
 * pull requests that refer to it, owner/name#number, the first REFS. */
interface Facts {
  additions: number;
  deletions: number;
  changed: number;
  files: string[];
  refs: string[];
}
interface Kept {
  repos: Record<string, KeptList>;
  details: Record<string, { at: number; final: boolean } & Details>;
  facts: Record<string, { at: number; final: boolean } & Facts>;
}

// A here-document a command may write to a file: cat redirected on its
// line, before or after it, or tee.
const WRITES_DOC = /\bcat\b[^\n]*>|>[^\n]*\bcat\b|\btee\b/;
// What a command says that may move a folder to another branch.
const MOVES = /\b(worktree|checkout|switch)\b/;
// The words of a command that may name a file, a name that is one word,
// and a file's name in one.
const WORDS = /[^\s"'`;&|()<>]+/g;
const ONE_WORD = /^[^\s"'`;&|()<>]+$/;
const fileName = (w: string) => w.slice(Math.max(w.lastIndexOf("/"), w.lastIndexOf("\\")) + 1);
const PR_LINK = /https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)/g;
const PULL = Buffer.from("/pull/");
// The branches a pull request is not made from in its own repository.
const TRUNKS = new Set(["main", "master", "develop", "trunk"]);
const FAILED = new Set(["FAILURE", "ERROR", "TIMED_OUT", "CANCELLED", "ACTION_REQUIRED", "STARTUP_FAILURE"]);

/** What is kept of the forge's answers: `prs`'s part of the cache. The
 * answers of a pull request merged or closed are kept for good; the others
 * for FRESH. */
function readKept(): Kept {
  const v = readPart<Partial<Kept>>("prs");
  return { repos: v?.repos ?? {}, details: v?.details ?? {}, facts: v?.facts ?? {} };
}
const writeKept = (kept: Kept) => writePart("prs", kept);

// How many pull requests a page of the forge's answer holds, and how many
// pages are asked at most; and the first page, of what changed since a
// kept answer, which is mostly short: GitHub takes longer the more it lists.
const PAGE = 100;
const PAGES = 20;
const SINCE_PAGE = 20;

// How far before the last update a kept answer holds the forge is asked
// again from, by GitHub's own clock: what it showed a moment late. Where a
// version before kept no such time, from when it was kept, by the
// machine's clock, which may be whole hours off.
const SETTLE = 10 * 60;
const OVERLAP = 2 * 3600;

/** A repository whose answer reaches back only to `since`, after the first
 * call: GitHub failed a page of it, or it holds more pull requests than
 * PAGES pages. */
export interface PartAnswer {
  repo: string;
  since: string;
}

/** The forge's pull requests of each repository, the last updated first,
 * back to the first updated since `from`, a time: asked a page at a time,
 * LISTS repositories together. A kept answer serves as it is for FRESH, if
 * it reaches back so far or the page cap stopped it; after, the forge is
 * asked only what was updated since its last update, SETTLE before, and
 * the rest is taken from it; with `refresh`, all again. An answer that
 * reaches less far than the one kept leaves it as it was. A pull request on which
 * a call ran was updated since it opened, as it merged or closed after the
 * call ran, or less than an hour before. And the repositories answered from
 * what was kept, not at all, or in part. */
function forgePrs(repos: string[], from: number, kept: Kept, refresh: boolean) {
  const now = Date.now() / 1000;
  // A partial answer that could not replace the kept list may still rule
  // out an address in the part just read. The last second may straddle
  // two pages, so only times strictly after it are covered.
  const extra = new Map<string, number>();
  const covers = (repo: string, start: number, end: number) => {
    const had = Object.hasOwn(kept.repos, repo) ? kept.repos[repo] : undefined;
    if (had && had.at > end && (had.reach === null || (had.reach !== undefined && had.reach < start))) return true;
    const since = extra.get(repo);
    return since !== undefined && since < start && now > end;
  };
  const out = new Map<string, ForgePr[]>();
  const cached: string[] = [],
    unasked: string[] = [],
    partial: PartAnswer[] = [];
  const reaches = (reach: number | null | undefined) => reach === null || (reach !== undefined && reach <= from);
  const short = (repo: string, reach: number | null | undefined) => {
    if (!reaches(reach)) partial.push({ repo, since: reach === undefined || reach === null ? "" : stamp(reach) });
  };
  interface Asking {
    got: Map<number, ForgePr>;
    after: string | null;
    /** When the last pull request answered was updated, and the first. */
    last: number | null;
    newest: number | null;
    /** The kept answer the forge is asked what changed since. */
    had?: KeptList;
  }
  const pending = new Map<string, Asking>();
  // From when what a kept answer holds was not updated since it was asked.
  const settled = (had: KeptList) => (typeof had.newest === "number" ? had.newest - SETTLE : had.at - OVERLAP);
  for (const repo of repos) {
    const had = Object.hasOwn(kept.repos, repo) ? kept.repos[repo] : undefined;
    if (had && !refresh && now - had.at < FRESH && (reaches(had.reach) || had.capped)) {
      out.set(repo, had.prs);
      short(repo, had.reach);
    } else pending.set(repo, { got: new Map(), after: null, last: null, newest: null, had: refresh ? undefined : had });
  }
  // Keeps what was answered, with what the kept answer holds that was not
  // updated since: the two reach as far as the further. Where what changed
  // since the kept answer was not all asked, and it reaches further, it
  // stays as it was, and adds to the answer what it holds older.
  const done = (repo: string, p: Asking, reach: number | null, capped = false) => {
    pending.delete(repo);
    const prs = [...p.got.values()];
    const had = p.had;
    const newest = p.newest ?? (typeof had?.newest === "number" ? had.newest : undefined);
    if (reach !== null && had) {
      const further = had.reach === null || (had.reach !== undefined && had.reach < reach);
      if (p.last !== null && p.last < settled(had)) {
        for (const pr of had.prs) if (!p.got.has(pr.number)) prs.push(pr);
        if (had.reach !== undefined) reach = had.reach === null ? null : Math.min(reach, had.reach);
      } else if (further) {
        for (const pr of had.prs) if (!p.got.has(pr.number)) prs.push(pr);
        out.set(repo, prs);
        extra.set(repo, reach);
        short(repo, reach);
        return;
      }
    }
    kept.repos[repo] = {
      at: now,
      prs,
      reach,
      ...(newest !== undefined && { newest }),
      ...(capped && { capped }),
    };
    out.set(repo, prs);
    short(repo, reach);
  };
  // What a page not answered leaves: what came before it, and what was
  // kept, which may be older; kept as it was.
  const failed = (repo: string, p: Asking) => {
    pending.delete(repo);
    const had = Object.hasOwn(kept.repos, repo) ? kept.repos[repo] : undefined;
    if (!p.got.size) {
      if (had) {
        out.set(repo, had.prs);
        cached.push(repo);
      } else unasked.push(repo);
      return;
    }
    const prs = [...p.got.values()];
    if (had) for (const pr of had.prs) if (!p.got.has(pr.number)) prs.push(pr);
    out.set(repo, prs);
    if (p.last !== null) extra.set(repo, p.last);
    partial.push({ repo, since: p.last === null ? "" : stamp(p.last) });
  };
  const text = (v: unknown) => (typeof v === "string" ? v : "");
  for (let page = 0; pending.size && page < PAGES; page++) {
    const asking = [...pending];
    for (let at = 0; at < asking.length; at += LISTS) answered(asking.slice(at, at + LISTS));
  }
  for (const [repo, p] of pending) done(repo, p, p.last, true);
  return { prs: out, cached, unasked, partial, covers };

  /** Asks the next page of each repository of `ask`, and takes the answer. */
  function answered(ask: [string, Asking][]) {
    const got = askGithub(
      `{${ask
        .map(
          ([repo, p], i) =>
            `r${i}:repository(${ownerName(repo)}){pullRequests(first:${p.had && !p.after ? SINCE_PAGE : PAGE}${p.after ? `,after:${JSON.stringify(p.after)}` : ""},orderBy:{field:UPDATED_AT,direction:DESC}){pageInfo{hasNextPage endCursor} nodes{number title url state createdAt updatedAt mergedAt closedAt headRefName headRepository{nameWithOwner}}}}`,
        )
        .join(" ")}}`,
    );
    ask.forEach(([repo, p], i) => {
      const prs = (
        got?.[`r${i}`] as {
          pullRequests?: {
            pageInfo?: { hasNextPage?: boolean; endCursor?: string };
            nodes?: Record<string, unknown>[];
          };
        } | null
      )?.pullRequests;
      if (!prs || !Array.isArray(prs.nodes)) {
        // A repository GitHub does not show answers null beside the others;
        // a query not answered, nothing.
        if (got && Object.hasOwn(got, `r${i}`) && got[`r${i}`] === null && !p.got.size) {
          pending.delete(repo);
          const had = Object.hasOwn(kept.repos, repo) ? kept.repos[repo] : undefined;
          if (had) {
            out.set(repo, had.prs);
            cached.push(repo);
          } else unasked.push(repo);
        } else failed(repo, p);
        return;
      }
      for (const n of prs.nodes) {
        const number = Number(n.number);
        // Updated while the pages were asked, a pull request comes again:
        // the first answer is the latest.
        if (p.got.has(number)) continue;
        p.got.set(number, {
          number,
          title: text(n.title),
          url: text(n.url),
          state: text(n.state).toLowerCase() as ForgePr["state"],
          createdAt: text(n.createdAt),
          mergedAt: text(n.mergedAt) || null,
          closedAt: text(n.closedAt) || null,
          headRefName: text(n.headRefName),
          head: text((n.headRepository as { nameWithOwner?: unknown } | null)?.nameWithOwner) || null,
          ...(text(n.updatedAt) && { updatedAt: text(n.updatedAt) }),
        });
      }
      const last = timeOrNull(text(prs.nodes.at(-1)?.updatedAt));
      if (last !== null) p.last = last;
      if (!p.after) p.newest = timeOrNull(text(prs.nodes[0]?.updatedAt));
      if (!prs.pageInfo?.hasNextPage || !prs.pageInfo.endCursor) done(repo, p, null);
      // Down to what was kept, which reaches far enough itself, or as far
      // as the page cap let it.
      else if (p.had && p.last !== null && p.last < settled(p.had) && (reaches(p.had.reach) || p.had.capped))
        done(repo, p, p.last, p.had.capped);
      else if (p.last !== null && p.last < from) done(repo, p, p.last);
      else p.after = prs.pageInfo.endCursor;
    });
  }
}

// How many pull requests' checks and reviews one query asks: GitHub refuses
// a query of a few hundred.
const DETAILS = 50;

/** The checks and reviews of the pull requests `keys`, owner/name#number,
 * asked DETAILS at a time where not kept: for good once merged or closed,
 * else for FRESH. And the pull requests GitHub did not answer, of which
 * nothing was kept. */
function forgeDetails(
  keys: string[],
  kept: Kept,
  refresh: boolean,
): { details: Map<string, Details>; unchecked: string[] } {
  const { out, missing } = askEach(keys, kept.details, {
    alias: "p",
    fields:
      "state reviews{totalCount} commits(last:1){nodes{commit{statusCheckRollup{contexts(first:100){totalCount nodes{...on CheckRun{conclusion} ...on StatusContext{state}}}}}}}",
    holds: (had, _, now) => had.final || (!refresh && now - had.at < FRESH),
    keep: (had): Details => ({ checks: had.checks, reviews: had.reviews }),
    read: (pr) => {
      const ctx = pr.commits?.nodes?.[0]?.commit?.statusCheckRollup?.contexts;
      const nodes: { conclusion?: string | null; state?: string | null }[] = Array.isArray(ctx?.nodes) ? ctx.nodes : [];
      const d: Details = {
        checks: {
          runs: Number(ctx?.totalCount ?? 0),
          failed: nodes.filter((c) => FAILED.has((c.conclusion ?? c.state ?? "").toUpperCase())).length,
        },
        reviews: Number(pr.reviews?.totalCount ?? 0),
      };
      return { value: d, final: pr.state !== "OPEN" };
    },
  });
  return { details: out, unchecked: missing };
}

/** What the forge says of each pull request `keys`, owner/name#number, with
 * `store`, what is kept of its answers: what `holds` says still holds, as
 * `keep` takes it, else `fields` of each asked DETAILS at a time, under
 * `alias` and its place in the query, and `read` into what is kept, with
 * whether it is kept for good. A pull request GitHub did not answer is
 * taken as kept, else listed in `missing`. With `stop`, GitHub that answers
 * a query nothing, as when gh is not signed in, answers none of the rest
 * either: they are not asked. */
function askEach<V extends object>(
  keys: string[],
  store: Record<string, { at: number; final: boolean } & V>,
  how: {
    alias: string;
    fields: string;
    holds: (had: { at: number; final: boolean } & V, key: string, now: number) => boolean;
    keep: (had: V) => V;
    read: (pr: Record<string, any>, now: number) => { value: V; final: boolean };
    stop?: boolean;
  },
): { out: Map<string, V>; missing: string[] } {
  const now = Date.now() / 1000;
  const out = new Map<string, V>();
  const missing: string[] = [];
  const kept = (key: string) => (Object.hasOwn(store, key) ? store[key] : undefined);
  const ask = keys.filter((key) => {
    const had = kept(key);
    if (had && how.holds(had, key, now)) out.set(key, how.keep(had));
    return !out.has(key);
  });
  // Not answered: what was kept, else nothing.
  const old = (key: string) => {
    const had = kept(key);
    if (had) out.set(key, how.keep(had));
    else missing.push(key);
  };
  for (let from = 0; from < ask.length; from += DETAILS) {
    const batch = ask.slice(from, from + DETAILS);
    const got = askGithub(
      `{${batch
        .map((key, i) => {
          const [repo, n] = key.split("#");
          return `${how.alias}${i}:repository(${ownerName(repo)}){pullRequest(number:${Number(n)}){${how.fields}}}`;
        })
        .join(" ")}}`,
    );
    if (!got && how.stop) {
      ask.slice(from).forEach(old);
      break;
    }
    batch.forEach((key, i) => {
      const pr = (got?.[`${how.alias}${i}`] as { pullRequest?: Record<string, any> } | null)?.pullRequest;
      if (!pr) return old(key);
      const { value, final } = how.read(pr, now);
      store[key] = { at: now, final, ...value };
      out.set(key, value);
    });
  }
  return { out, missing };
}

// How many files of a pull request are asked, and how many pull requests
// that refer to it: a follow-up refers to it and changes a file of it.
const FILES = 100;
const REFS = 50;

/** The size, files and references of the pull requests `keys`,
 * owner/name#number, asked DETAILS at a time where not kept: for good once
 * closed, or merged FOLLOW_UP ago, when no follow-up can refer to it any
 * more; else for FRESH, or for as long as nothing that may change them
 * happened, by `changed`. And those GitHub did not answer, of which nothing
 * was kept. */
export function forgeFacts(
  keys: string[],
  kept: Kept,
  refresh: boolean,
  changed: (key: string) => number | null = () => null,
): { facts: Map<string, Facts>; unsized: string[] } {
  // What was kept holds while nothing that may change it happened since.
  const since = (key: string, at: number, now: number) => {
    const c = changed(key);
    return now - at < FRESH || (c !== null && at >= c);
  };
  const { out, missing } = askEach(keys, kept.facts, {
    alias: "f",
    fields: `state mergedAt additions deletions changedFiles files(first:${FILES}){nodes{path}} timelineItems(itemTypes:[CROSS_REFERENCED_EVENT],first:${REFS}){nodes{...on CrossReferencedEvent{source{...on PullRequest{number repository{nameWithOwner}}}}}}`,
    holds: (had, key, now) => Array.isArray(had.refs) && (had.final || (!refresh && since(key, had.at, now))),
    keep: ({ additions, deletions, changed, files, refs }): Facts => ({
      additions,
      deletions,
      changed,
      files,
      refs: refs ?? [],
    }),
    read: (pr, now) => {
      const nodes: { path?: unknown }[] = Array.isArray(pr.files?.nodes) ? pr.files.nodes : [];
      const items: { source?: { number?: unknown; repository?: { nameWithOwner?: unknown } } }[] = Array.isArray(
        pr.timelineItems?.nodes,
      )
        ? pr.timelineItems.nodes
        : [];
      const f: Facts = {
        additions: Number(pr.additions ?? 0),
        deletions: Number(pr.deletions ?? 0),
        changed: Number(pr.changedFiles ?? nodes.length),
        files: nodes.flatMap((x) => (typeof x.path === "string" ? [x.path] : [])),
        refs: [
          ...new Set(
            items.flatMap(({ source: x }) =>
              typeof x?.number === "number" && typeof x.repository?.nameWithOwner === "string"
                ? [`${x.repository.nameWithOwner}#${x.number}`]
                : [],
            ),
          ),
        ],
      };
      const merged = timeOrNull(typeof pr.mergedAt === "string" ? pr.mergedAt : null);
      return { value: f, final: pr.state === "CLOSED" || (merged !== null && now - merged > FOLLOW_UP) };
    },
    stop: true,
  });
  return { facts: out, unsized: missing };
}

/** The title a revert gives the change it reverts: GitHub's `Revert
 * "TITLE"`, or git's of a squashed pull request, `Revert "TITLE (#N)"`,
 * itself squashed as `Revert "…" (#M)`; null for any other. */
export function revertOf(title: string): string | null {
  return /^Revert "(.+)"(?: \(#\d+\))?$/.exec(title.trim())?.[1] ?? null;
}

/** The pull request of `list` that the merged revert `r` reverts: among
 * those merged before it, the last whose title its title names, else the
 * one its `(#N)` names with that title; null when it is no revert. */
export function revertTarget<P extends { number: number; title: string; mergedAt?: string | null }>(
  r: P,
  list: readonly P[],
): P | null {
  const inner = revertOf(r.title),
    at = timeOrNull(r.mergedAt ?? null);
  if (inner === null || at === null) return null;
  const before = list
    .filter((p) => p !== r && (timeOrNull(p.mergedAt ?? null) ?? Infinity) <= at)
    .sort((a, b) => timeOrNull(b.mergedAt ?? null)! - timeOrNull(a.mergedAt ?? null)!);
  return (
    before.find((p) => p.title.trim() === inner) ??
    before.find((p) => inner === `${p.title.trim()} (#${p.number})`) ??
    null
  );
}

/** A checkout: the GitHub repository it is of, owner/name, or null; and
 * the branch it was on at a time, from its reflog's moves between branches,
 * else the one it is on. */
interface Checkout {
  repo: string | null;
  branchAt(t: number): string | null;
  /** When its reflog starts, where it has one: a worktree's, when it was
   * made, which may be after an earlier folder of the same place. */
  since: number | null;
  /** Whether it is a worktree of another checkout's repository, or a
   * submodule: a folder made when its reflog starts. */
  linked: boolean;
}
// A reflog line: the old and new commits, who, when, and its message.
const MOVE = / (\d+) [+-]\d{4}\tcheckout: moving from (\S+) to (\S+)$/;

/** The checkout a folder or file is in, as `held` has it (`checkoutsOf`):
 * that of the nearest folder of it that exists, as a file written later or
 * deleted since is in its checkout; null where it is in none, or in none
 * known as a folder it hangs on did not answer; "gone" where it is missing
 * and in none, as in a worktree removed once its work merged. A place
 * `held` lacks is asked of `check` alone. `known` keeps them by place and
 * by checkout. */
function checkoutOf(
  place: string,
  known: Map<string, Checkout | null | "gone">,
  held: Map<string, Held | null | false>,
  check: FolderCheck,
): Checkout | null | "gone" {
  if (known.has(place)) return known.get(place)!;
  if (!held.has(place)) held.set(place, checkoutsOf([place], check).get(place)!);
  const h = held.get(place)!;
  let c: Checkout | null | "gone" = null;
  if (h) {
    c = known.get("\0" + h.top) ?? readCheckout(h.top);
    known.set("\0" + h.top, c);
  } else if (h === null && !fs.existsSync(place)) c = "gone";
  known.set(place, c);
  return c;
}

/** The checkout whose top is `top`: its repository from its remote, and
 * its HEAD and reflog read from its git folder. */
function readCheckout(top: string): Checkout {
  const [name, url] = repoName(top);
  let dir = path.join(top, ".git");
  const link = /^gitdir: (.+)$/m.exec(readOrEmpty(dir));
  if (link) dir = path.resolve(top, link[1].trim());
  const now = /^ref: refs\/heads\/(.+)$/m.exec(readOrEmpty(path.join(dir, "HEAD")))?.[1].trim() ?? null;
  const log = readOrEmpty(path.join(dir, "logs", "HEAD"));
  const moves = log
    .split("\n")
    .map((l) => MOVE.exec(l))
    .filter((m) => m !== null)
    .map((m) => ({ t: Number(m[1]), from: m[2], to: m[3] }));
  const first = / (\d+) [+-]\d{4}\t/.exec(log);
  return {
    repo: /github\.com/i.test(url) ? name : null,
    since: first ? Number(first[1]) : null,
    linked: link !== null,
    branchAt(t) {
      let b: string | null = null;
      for (const m of moves) {
        if (m.t <= t) b = m.to;
        else {
          b ??= m.from;
          break;
        }
      }
      b ??= now;
      return b && b !== "HEAD" ? b : null;
    },
  };
}

/** The branches a shell command puts folders on, in the folder `cwd`, `cd`
 * and -C followed: `git worktree add` with -b, -B, a branch after the folder,
 * detached at its tip or not, or the folder's name, else none, and the
 * checkout it adds it from; and `git checkout` or `git switch` to a branch,
 * new or not. A word naming a file, as `fileAt` tells, names no branch. */
export function branchMoves(
  command: string,
  cwd: string,
  fileAt: (f: string) => boolean = isFile,
): { dir: string; branch: string | null; from?: string }[] {
  const out: { dir: string; branch: string | null; from?: string }[] = [];
  // A branch's name, not a remote's, a commit's or a file's.
  const named = (w: string | undefined, at: string) =>
    w &&
    !/^(origin|upstream)\/|^[0-9a-f]{7,40}$|^HEAD|^[.~/]|\.(ts|tsx|js|mjs|json|md|st|ston|txt|py|go|ya?ml|css|html)$/.test(
      w,
    ) &&
    !fileAt(path.resolve(at, w))
      ? w
      : null;
  for (const { words, at: base } of commandParts(command, cwd)) {
    if (words[0] !== "git") continue;
    const { at, i } = gitAt(words, base);
    // git add, which stages files, is not git worktree add.
    const verb = words[i] === "worktree" && words[i + 1] === "add" ? "worktree add" : words[i];
    if (verb !== "worktree add" && verb !== "checkout" && verb !== "switch") continue;
    let branch: string | null = null,
      files = false,
      detach = false;
    const loose: string[] = [];
    for (let j = i + (verb === "worktree add" ? 2 : 1); j < words.length; j++) {
      const w = words[j];
      if (/^-[bBcC]$/.test(w) && j + 1 < words.length) branch = words[++j];
      else if (w === "--") files = true;
      else if (w === "--detach" || w === "-d") detach = true;
      else if (w === "--reason") j++;
      // git worktree add's --orphan is a flag; git checkout's and git
      // switch's names the new branch.
      else if (w === "--orphan") {
        if (verb !== "worktree add" && j + 1 < words.length) branch = words[++j];
      } else if (!w.startsWith("-")) loose.push(w);
    }
    if (verb === "worktree add") {
      if (!loose[0]) continue;
      // A branch, even detached at its tip; with no branch and no commit,
      // the folder's name is the branch's.
      branch ??= loose[1] === undefined ? (detach ? null : path.basename(loose[0])) : named(loose[1], at);
      // A folder in a variable the shell would expand is none known.
      out.push({ dir: path.resolve(at, shellPath(loose[0], base)), branch, ...(!at.includes("$") && { from: at }) });
    } else {
      branch ??= !files && loose.length === 1 ? named(loose[0], at) : null;
      if (branch) out.push({ dir: at, branch });
    }
  }
  return out;
}

/** The folders a shell command runs git in, cd and -C followed. */
export function gitPlaces(command: string, cwd: string): string[] {
  const out: string[] = [];
  for (const { words, at } of commandParts(command, cwd)) if (words[0] === "git") out.push(gitAt(words, at).at);
  return out;
}

const timeOrNull = (s: string | null) => (s ? Date.parse(s) / 1000 : null);

/** The work prs counts: the sessions in scope, each pull request's line
 * with the calls on it, by the session holding each, the forge's answer and
 * what it kept, and the calls in removed folders no command placed. */
interface PrWork {
  got: InScope;
  lines: {
    active: number;
    line: PrLine;
    work: { host: HostName; holder: string; t: number; end: number | null }[];
    /** The sessions whose calls on it rest on one weak clue. */
    weak: Set<string>;
    /** When the forge answered its state, null where it was not asked. */
    answered: number | null;
    /** Where asked, the requests placed on it, the agent's seconds on it
     * and the person's. */
    effort?: { reqs: Req[]; worktime: number; waits: number; replies: number };
  }[];
  /** Where asked, the requests in scope placed on none of the lines. */
  unplacedReqs?: Req[];
  /** The sessions' first prompts, which title those with no title. */
  firsts: Firsts;
  /** The tools asked for that no call read is of. */
  note?: string;
  forge: ReturnType<typeof forgePrs>;
  kept: Kept;
  unplaced: number;
  /** The folders that did not answer a look, whose calls are placed in no
   * checkout. */
  unanswered: string[];
}

/** The sessions whose calls ran on the pull requests that prs lists, or
 * created them, by host and id, and when the first of those calls started
 * and the last ended, in seconds; null where none ran; and the folders that
 * did not answer `answer`, whose calls are placed on none. */
export function prSessions(
  o: PrsOptions,
  answer: Answer = answering,
):
  | {
      sessions: { host: HostName; id: string }[];
      first: number | null;
      last: number | null;
      unanswered: string[];
    }
  | Missing {
  const work = orMissing(() => prWork(o, answer));
  if (isMissing(work)) return work;
  writeKept(work.kept);
  const all = work.lines.flatMap((l) => l.work);
  const sessions = new Map(all.map((w) => [w.holder, { host: w.host, id: w.holder }]));
  return {
    sessions: [...sessions.values()],
    first: all.length ? Math.min(...all.map((w) => w.t)) : null,
    last: all.length ? Math.max(...all.map((w) => w.end ?? w.t)) : null,
    unanswered: work.unanswered,
  };
}

/** Each pull request prs would list, with every session whose calls ran on
 * it or that created it, and whether that session's calls on it rest on one
 * weak clue: what a check of the placement against known work reads. A
 * place is looked into once it answers `answer`. */
export function prPlacements(
  o: PrsOptions,
  answer: Answer = answering,
): { pr: string; sessions: { ref: string; weak: boolean }[] }[] | Missing {
  const work = orMissing(() => prWork(o, answer));
  if (isMissing(work)) return work;
  writeKept(work.kept);
  return work.lines.map((l) => ({
    pr: l.line.pr,
    sessions: [...new Map(l.work.map((w) => [w.holder, w.host])).entries()].map(([holder, host]) => ({
      ref: refOf(host, holder),
      weak: l.weak.has(holder),
    })),
  }));
}

/** A figure over some pull requests: its median, and where they are at
 * least MIN_UNITS, its 95% interval: from the values ranked, or for a time
 * to merge from the bootstrap, its high end null where the resamples do
 * not reach it. */
export interface Figure {
  median: number;
  interval?: [low: number, high: number | null];
}

/**
 * What prs says of the pull requests it kept, listed or not: how many, by
 * the state the forge gave; how long they took to merge, in hours, by
 * Kaplan–Meier, as of the scope's end or of the forge's answer if earlier,
 * those open then censored and those closed unmerged by then left out,
 * with the quartiles the curve reaches; the work on those with calls, the
 * median calls, turns, failed calls and seconds; and of those listed whose
 * checks ran, how many failed one.
 */
export interface PrsSummary {
  prs: number;
  open?: number;
  merged?: number;
  closed?: number;
  merge?: {
    n: number;
    merged: number;
    open: number;
    hours?: { q1?: number; median?: number; q3?: number; interval?: Figure["interval"] };
  };
  work?: { n: number; calls: Figure; turns: Figure; failed: Figure; secs: Figure };
  effort?: { n: number; cost?: Figure; worktime: Figure; waits: Figure; replies: Figure };
  outcome?: { n: number; lasted: number; reverted: number; followedUp: number; waiting: number; unknown: number };
  checks?: { n: number; failed: number };
}

/** Hours to two significant digits below one, else to a tenth: a merge in
 * minutes stays more than none. */
const hoursOf = (x: number) => (x < 1 ? Number(x.toPrecision(2)) : roundTo(x, 1));

/** A bootstrap interval as an answer gives it, rounded by `round`; none where
 * even its low end is not reached. */
function intervalOf(
  [low, high]: [number | null, number | null],
  round: (x: number) => number,
): Figure["interval"] | undefined {
  return low === null ? undefined : [round(low), high === null ? null : round(high)];
}

/** A figure over the pull requests `of` lines: its median, rounded by
 * `round`, with its interval from MIN_UNITS on. */
const figureOf =
  (units: readonly PrLine[], round: (x: number) => number) =>
  (of: (l: PrLine) => number): Figure => {
    const values = units.map(of),
      iv = medianInterval(values);
    return {
      median: round(median(values)),
      ...(iv && { interval: [round(iv[0]), round(iv[1])] as [number, number] }),
    };
  };

/** The summary of the pull requests' lines, each as of `endOf` it, in
 * seconds since the epoch: what was not merged then is still open. */
export function summaryOf(lines: readonly PrLine[], endOf: (l: PrLine) => number): PrsSummary {
  const out: PrsSummary = { prs: lines.length };
  for (const state of ["open", "merged", "closed"] as const) {
    const n = lines.filter((l) => l.state === state).length;
    if (n) out[state] = n;
  }
  // How long each took to merge, or had waited by the end, in hours: one
  // opened after the end, or closed unmerged before it, is left out.
  const observed = lines.flatMap((l): Observed[] => {
    if (!l.opened || (l.state === "merged" && !l.merged)) return [];
    const opened = when(l.opened),
      end = endOf(l);
    if (opened > end) return [];
    if (l.merged && when(l.merged) <= end) return [[Math.max(0, when(l.merged) - opened) / 3600, true]];
    if (l.closed && when(l.closed) <= end) return [];
    return [[(end - opened) / 3600, false]];
  });
  if (observed.length) {
    const hours: NonNullable<NonNullable<PrsSummary["merge"]>["hours"]> = {};
    for (const [key, q] of [
      ["q1", 0.25],
      ["median", 0.5],
      ["q3", 0.75],
    ] as const) {
      const t = timeTo(observed, q);
      if (t !== null) hours[key] = hoursOf(t);
    }
    if (observed.length >= MIN_UNITS) {
      const iv = intervalOf(
        interval(observed, (o) => timeTo(o, 0.5)),
        hoursOf,
      );
      if (iv) hours.interval = iv;
    }
    const merged = observed.filter(([, e]) => e).length;
    out.merge = {
      n: observed.length,
      merged,
      open: observed.length - merged,
      ...(Object.keys(hours).length && { hours }),
    };
  }
  const worked = lines.filter((l) => l.calls > 0);
  if (worked.length) {
    const figure = figureOf(worked, (x) => roundTo(x, 1));
    out.work = {
      n: worked.length,
      calls: figure((l) => l.calls),
      turns: figure((l) => l.turns),
      failed: figure((l) => l.failed),
      secs: figure((l) => l.secs),
    };
  }
  const spent = lines.filter((l) => l.requests);
  if (spent.length) {
    const secs = figureOf(spent, (x) => roundTo(x, 1));
    // A cost of nothing for requests made is of models with no price: unknown.
    const priced = spent.filter((l) => l.cost);
    out.effort = {
      n: spent.length,
      ...(priced.length && { cost: figureOf(priced, (x) => roundTo(x, 2))((l) => l.cost!) }),
      worktime: secs((l) => l.worktime ?? 0),
      waits: secs((l) => l.person?.waits ?? 0),
      replies: secs((l) => l.person?.replies ?? 0),
    };
  }
  const merged = lines.filter((l) => l.state === "merged");
  // Whether its days to be followed up have run.
  const settled = (l: PrLine) =>
    l.merged !== undefined && l.merged !== null && Date.now() / 1000 - when(l.merged) >= FOLLOW_UP;
  if (merged.length)
    out.outcome = {
      n: merged.length,
      lasted: merged.filter((l) => l.lasted).length,
      reverted: merged.filter((l) => l.reverted).length,
      followedUp: merged.filter((l) => !l.reverted && l.followedUp).length,
      waiting: merged.filter((l) => l.lasted === undefined && !settled(l)).length,
      unknown: merged.filter((l) => l.lasted === undefined && settled(l)).length,
    };
  const checked = lines.filter((l) => l.checks && l.checks.runs > 0);
  if (checked.length) out.checks = { n: checked.length, failed: checked.filter((l) => l.checks!.failed > 0).length };
  return out;
}

/**
 * The pull requests the sessions in a scope worked on, the last active
 * first: a call ran on a pull request's branch, in a checkout of its
 * repository or of the fork it came from, or in a removed worktree added
 * from such a checkout, until an hour after it was merged or closed. Where
 * no repository is known, or the known one has no pull request of the
 * branch and some pull request's fork is unknown, the branch's name alone
 * places the call, when one repository has pull requests of that name. A
 * branch reused goes to the first pull request whose span holds the call. A
 * pull request a session created, with no call on its branch, is listed
 * with none. A place is looked into once it answers, as `answer` tells
 * (`answering`).
 */
export function prs(o: PrsOptions, answer: Answer = answering): PrsAnswer | Missing {
  const limit = o.limit ?? 10;
  const order = oneOf(PR_ORDERS, o.order, "order", "active");
  const work = orMissing(() => prWork(o, answer, true));
  if (isMissing(work)) return work;
  const { got, lines, forge, kept, unplaced, unanswered, note } = work;
  const { spend, unsized } = effortLines(work, o.refresh === true);
  const measure = (l: PrLine) =>
    order === "cost"
      ? (l.cost ?? 0)
      : order === "worktime"
        ? (l.worktime ?? 0)
        : order === "size"
          ? (l.additions ?? 0) + (l.deletions ?? 0)
          : 0;
  lines.sort((a, b) => measure(b.line) - measure(a.line) || b.active - a.active || (a.line.pr < b.line.pr ? -1 : 1));
  const shown = lines.slice(0, limit).map((l) => l.line);
  const { details, unchecked } = forgeDetails(
    shown.filter((l) => l.state).map((l) => l.pr),
    kept,
    o.refresh === true,
  );
  for (const l of shown) Object.assign(l, details.get(l.pr));
  writeKept(kept);
  // The summary is as of the scope's end, or of the forge's answer where
  // it came earlier, as one kept from before.
  const end = Math.min(o.until ?? Infinity, Date.now() / 1000);
  const answeredAt = new Map(lines.flatMap((l) => (l.answered === null ? [] : [[l.line.pr, l.answered] as const])));
  return {
    scope: scopeOf(got, o),
    ...(lines.length && {
      summary: summaryOf(
        lines.map((l) => l.line),
        (l) => Math.min(end, answeredAt.get(l.pr) ?? end),
      ),
    }),
    prs: shown,
    ...(lines.length > shown.length && { more: lines.length - shown.length }),
    ...(note && { note }),
    spend,
    ...(forge.cached.length && { cached: forge.cached }),
    ...(forge.unasked.length && { unasked: forge.unasked }),
    ...(forge.partial.length && { partial: forge.partial }),
    ...(unchecked.length && { unchecked: unchecked.length }),
    ...(unsized && { unsized }),
    ...unreadableOf(got),
    ...(unplaced && { unplaced }),
    ...(unanswered.length && { unanswered }),
  };
}

/** What a page holds of the work on a pull request: its line, as prs gives
 * it, every session whose calls ran on it or created it, by id, and when
 * the first of those calls started and the last ended, in seconds. */
export interface PrFigures {
  line: PrLine;
  sessions: string[];
  first: number | null;
  last: number | null;
}

/** What each pull request took, by owner/name#number in lower case, and what
 * the requests in scope cost on pull requests and on none. */
export interface Figures {
  figures: Map<string, PrFigures>;
  spend: NonNullable<PrsAnswer["spend"]>;
}

/** What each pull request the sessions worked on took, as prs says it, taken
 * from another read of the transcripts, as it goes: that read gives
 * `onRecord` each record of `sources`, then `figures` the sessions it read,
 * and which pull requests to ask the size and what followed of. A
 * transcript last changed before the time asked for holds nothing of it,
 * and is left out, as prs's own read leaves it out. */
export function prsFeed(o: PrsOptions, found: SessionSource[], answer: Answer = answering) {
  const steps = prWorkSteps(o, answer, true, found);
  const reading = steps.next();
  if (reading.done) throw new Error("prs read nothing");
  const { onRecord } = reading.value;
  const recent = found.filter((s) => o.since === undefined || s.updated >= o.since);
  const locators = filesOf(recent);
  const ids = new Set(recent.map((s) => s.id));
  return {
    sources: recent,
    onRecord: (r: SourceRecord) => {
      if (locators.has(r.locator)) onRecord(r);
    },
    figures: (sessions: Map<string, Session>, sized?: (key: string) => boolean): Figures & { since?: number } => {
      const done = steps.next({
        scope: { all: true },
        known: sessions,
        sessions: [...sessions.values()].filter(
          (s): s is Found => s.source !== null && s.start !== null && ids.has(s.id),
        ),
        failed: [],
      });
      if (!done.done) throw new Error("prs read twice");
      return { ...figuresOf(done.value, o, sized), ...(o.since !== undefined && { since: o.since }) };
    },
  };
}

/** The figures of `work`, asked with effort; with `sized`, the size and
 * what followed are asked only of the pull requests it keeps. */
function figuresOf(work: PrWork, o: PrsOptions, sized?: (key: string) => boolean): Figures {
  const { spend } = effortLines(work, o.refresh === true, sized);
  writeKept(work.kept);
  const figures = new Map(
    work.lines.map(({ line, work: ws }): [string, PrFigures] => {
      const ends = ws.map((w) => w.end ?? w.t);
      return [
        line.pr.toLowerCase(),
        {
          line,
          sessions: [...new Set(ws.map((w) => w.holder))],
          first: ws.length ? Math.min(...ws.map((w) => w.t)) : null,
          last: ends.length ? Math.max(...ends) : null,
        },
      ];
    }),
  );
  return { figures, spend };
}

/** A session that spent on no pull request: its reference, project and
 * title, and how many requests it made there and what they cost. */
export interface UnplacedSession {
  session: string;
  project: string;
  title?: string;
  requests: number;
  cost: number;
  noPrice?: number;
}

/** The sessions listed that spent the most on no pull request. */
const UNPLACED_SESSIONS = 10;

/** The sessions that spent the most of `reqs`, the costliest first. */
function unplacedSessions(reqs: Req[], known: InScope["known"], firsts: Firsts): UnplacedSession[] {
  const bySession = new Map<string, Req[]>();
  for (const q of reqs) {
    const k = `${q.host}\0${q.holder}`;
    const list = bySession.get(k);
    if (list) list.push(q);
    else bySession.set(k, [q]);
  }
  const redact = secretsRedactor();
  return [...bySession.values()]
    .map((list) => ({ q: list[0], part: costPart(list) }))
    .sort((a, b) => b.part.cost - a.part.cost)
    .slice(0, UNPLACED_SESSIONS)
    .map(({ q, part }) => {
      const s = known.get(q.holder);
      const title = firsts.title(s, q.holder, redact);
      return {
        session: refOf(q.host, q.holder),
        project: s?.project ?? "",
        ...(title && { title }),
        requests: part.requests,
        cost: part.cost,
        ...(part.noPrice && { noPrice: part.noPrice }),
      };
    });
}

/** Gives each line of `work`, asked with effort, its requests' cost, the
 * agent's and the person's time on it, its size and, once merged, whether
 * it lasted; answers what the requests in scope cost on the lines and on
 * none, and how many pull requests the forge gave no size. */
function effortLines(
  work: PrWork,
  refresh: boolean,
  wanted: (key: string) => boolean = () => true,
): { spend: NonNullable<PrsAnswer["spend"]>; unsized: number } {
  const { lines, forge, kept } = work;
  const secsOf = (x: number) => roundTo(x, 1);
  for (const { line, effort } of lines) {
    if (!effort || !effort.reqs.length) continue;
    const c = costPart(effort.reqs);
    Object.assign(line, {
      requests: c.requests,
      cost: c.cost,
      ...(c.costs && { costs: c.costs }),
      worktime: secsOf(effort.worktime),
      person: { waits: secsOf(effort.waits), replies: secsOf(effort.replies) },
    });
  }
  // Each repository's pull requests as the forge gave them, and the merged
  // ones that may follow up those listed: opened after one merged, merged
  // within FOLLOW_UP of it.
  const repoPrs = new Map<string, ForgePr[]>();
  for (const [repo, list] of forge.prs) repoPrs.set(repo, list);
  const repoOf = (key: string) => key.slice(0, key.lastIndexOf("#"));
  const after = (l: PrLine) => {
    const merged = when(l.merged!),
      n = Number(l.pr.slice(l.pr.lastIndexOf("#") + 1));
    return (repoPrs.get(repoOf(l.pr)) ?? []).filter((p) => {
      const m = timeOrNull(p.mergedAt),
        opened = timeOrNull(p.createdAt);
      return p.number !== n && m !== null && opened !== null && opened >= merged && m - merged <= FOLLOW_UP;
    });
  };
  // A repository whose list GitHub did not give whole, now: what followed
  // its pull requests may be missing.
  const whole = (repo: string) =>
    !forge.cached.includes(repo) && !forge.unasked.includes(repo) && !forge.partial.some((p) => p.repo === repo);
  // When anything that may change a pull request's facts last happened, as
  // its repository's list says it now: its last change and, once merged,
  // the merge of a later pull request that may follow it up. Null where the
  // list does not say.
  const changed = (key: string): number | null => {
    const repo = repoOf(key),
      n = Number(key.slice(key.lastIndexOf("#") + 1)),
      list = repoPrs.get(repo) ?? [];
    const p = whole(repo) ? list.find((x) => x.number === n) : undefined,
      up = timeOrNull(p?.updatedAt ?? null);
    if (!p || up === null) return null;
    const m = timeOrNull(p.mergedAt);
    let last = up;
    if (m !== null)
      for (const c of list) {
        const cm = timeOrNull(c.mergedAt),
          opened = timeOrNull(c.createdAt);
        if (c.number !== n && cm !== null && opened !== null && opened >= m && cm - m <= FOLLOW_UP)
          last = Math.max(last, cm);
      }
    return last;
  };
  const merged = lines.map((l) => l.line).filter((l) => l.state === "merged" && l.merged && wanted(l.pr.toLowerCase()));
  const { facts, unsized } = forgeFacts(
    lines.filter((l) => l.line.state && wanted(l.line.pr.toLowerCase())).map((l) => l.line.pr),
    kept,
    refresh,
    changed,
  );
  // Those that may follow them up: the pull requests that refer to them.
  const referring = (l: PrLine) => {
    const refs = new Set((facts.get(l.pr)?.refs ?? []).map((k) => k.toLowerCase()));
    return after(l).filter((p) => refs.has(`${repoOf(l.pr)}#${p.number}`.toLowerCase()));
  };
  const more = new Set<string>();
  for (const l of merged) for (const p of referring(l)) more.add(`${repoOf(l.pr)}#${p.number}`);
  const them = forgeFacts(
    [...more].filter((k) => !facts.has(k)),
    kept,
    refresh,
    changed,
  );
  for (const [k, f] of them.facts) facts.set(k, f);
  for (const { line } of lines) {
    const f = facts.get(line.pr);
    if (f) Object.assign(line, { additions: f.additions, deletions: f.deletions, files: f.changed });
  }
  const now = Date.now() / 1000;
  // Each pull request a merged revert reverts, by number in its repository:
  // the first revert of it.
  const revertedBy = new Map<string, ForgePr>();
  for (const [repo, list] of repoPrs)
    for (const r of list.toSorted((a, b) => (timeOrNull(a.mergedAt) ?? 0) - (timeOrNull(b.mergedAt) ?? 0))) {
      const target = revertTarget(r, list);
      if (target && !revertedBy.has(`${repo}#${target.number}`)) revertedBy.set(`${repo}#${target.number}`, r);
    }
  for (const l of merged) {
    const n = Number(l.pr.slice(l.pr.lastIndexOf("#") + 1)),
      repo = repoOf(l.pr),
      at = when(l.merged!);
    const revert = revertedBy.get(`${repo}#${n}`),
      undone = revert && timeOrNull(revert.mergedAt)! - at <= FOLLOW_UP ? revert : undefined;
    const files = new Set(facts.get(l.pr)?.files ?? []);
    const candidates = referring(l).filter((p) => p !== revert);
    const followed = candidates
      .filter((p) => (facts.get(`${repo}#${p.number}`)?.files ?? []).some((f) => files.has(f)))
      .map((p) => `${repo}#${p.number}`);
    if (undone) l.reverted = `${repo}#${undone.number}`;
    if (followed.length) l.followedUp = followed;
    if (undone || followed.length) l.lasted = false;
    else if (
      now - at >= FOLLOW_UP &&
      facts.has(l.pr) &&
      whole(repo) &&
      candidates.every((p) => facts.has(`${repo}#${p.number}`))
    )
      l.lasted = true;
  }
  const placed = lines.flatMap((l) => l.effort?.reqs ?? []);
  return {
    spend: {
      placed: costPart(placed),
      unplaced: {
        ...costPart(work.unplacedReqs ?? []),
        ...(work.unplacedReqs?.length && {
          sessions: unplacedSessions(work.unplacedReqs, work.got.known, work.firsts),
        }),
      },
    },
    unsized: unsized.filter((k) => lines.some((l) => l.line.pr === k)).length,
  };
}

/** The kinds of prompt a person sends, which their reply to the agent
 * opens a turn with. */
const PERSON = new Set<string>(["human", "command", "shell"]);
/** The kinds of message that start what an agent reads afresh: no call's
 * result is what its next request reads. */
const FRESH_START = new Set<string>(["human", "command", "shell", "peer", "notification", "task"]);

/** The work on the pull requests prs lists, and with `effort` what it took:
 * each model request goes with the call it makes, else with the call whose
 * result it reads, in its agent's records; a turn's time goes, piece by
 * piece, to what the agent's requests and calls in it were on. */
function prWork(o: PrsOptions, answer: Answer = answering, effort = false): PrWork {
  const found = discover(o);
  const steps = prWorkSteps(o, answer, effort, found);
  const reading = steps.next();
  if (reading.done) return reading.value;
  const { onRecord, wanted } = reading.value;
  const done = steps.next(
    scoped(
      o,
      (sources, want) => readAll(sources, want ? onRecord : null, want ? wanted : () => false, { lean: true }),
      found,
    ),
  );
  if (!done.done) throw new Error("prs read twice");
  return done.value;
}

/** What prs reads each record with, and which lines of a transcript it
 * reads. */
interface Reading {
  onRecord: (r: SourceRecord) => void;
  wanted: ReturnType<typeof byCalls>;
}

/** prWork in two steps, about a read of `found`: the first gives what to
 * read each record with; the second, given what was read, what each pull
 * request took. */
function* prWorkSteps(
  o: PrsOptions,
  answer: Answer,
  effort: boolean,
  found: SessionSource[],
): Generator<Reading, PrWork, InScope> {
  const match = toolMatcher(o.tools);
  const queries = (o.args ?? []).map(parseQuery).filter((q) => q.length);
  const { toolOf } = callReader([...(o.reads?.plugins ?? [])]);
  const counted = (name: string, input: unknown) =>
    asksFor(match, name, toolOf(name, input)) &&
    (!queries.length || queries.some((q) => matchesAll(q, argsText(input))));
  const state = o.state?.trim().toLowerCase();
  if (state !== undefined && !["open", "merged", "closed"].includes(state))
    throw new ArgumentError(`takes open, merged or closed, not ${JSON.stringify(o.state)}`, "state");
  const repoWanted = o.repo?.trim().toLowerCase();
  const inTime = inTimeOf(o);

  const { hostOf, original } = readingOf(found);
  const wantedCalls = new Set<string>();
  // Claude Code writes each request's usage on its response's lines, which
  // read alone: those an hour or more out of time hold no request in it.
  // Codex may give a request as a change in a running total, which needs
  // every line before it.
  const near = (host: HostName, line: Buffer) => {
    const t = host === "claude" ? stampOf(line) : null;
    return t === null || ((o.since ?? -Infinity) - HOUR <= t && t < (o.until ?? Infinity) + HOUR);
  };
  const wanted = byCalls(found, (c, line, holds, host) => {
    // Every response holds its request's usage: those in time count.
    if (holds === "response") return c.calls.length > 0 || line.includes(PULL) || (effort && near(host, line));
    return holds === "result" && (c.results.some((id) => wantedCalls.has(id)) || line.includes(PULL));
  });
  interface Work extends RecordPlace {
    holder: string;
    cwd: string;
    place: string;
    recorded: string | null;
    branch: string | null;
    /** The repository of the checkout it acted in, where known. */
    repo: string | null;
    counted: boolean;
    /** What says its branch, once placed: see Evidence. */
    how: Evidence | null;
    /** Whether its repository is known by its branch's name alone. */
    named: boolean;
    end: number | null;
    error: boolean;
    /** Whether it waits for the person's answer. */
    waits: boolean;
    /** The pull request it is on, once placed. */
    pr: string | null;
  }
  const work: Work[] = [];
  const byId = new Map<string, Work>();
  const seen = new Set<string>();
  // The pull requests the sessions created, by owner/name#number in lower
  // case, from the address gh pr create answers, as it spells it; the calls
  // that ran it. Every call whose answer names one is kept until the forge
  // says which ran when it opened.
  type Made = {
    t: number;
    end: number;
    ref: string;
    host: HostName;
    holder: string;
    key: string;
    by: "address" | "time";
    standalone?: boolean;
  };
  const naming = new Map<string, Made[]>();
  const created = new Map<string, Made>();
  // The calls that ran gh pr create, and when each started; those whose
  // answer named a pull request.
  const creating = new Map<string, { t: number; command: string }>();
  const answered = new Set<string>();
  // The sessions that named each pull request alone in a tool's output, by
  // owner/name#number in lower case.
  const named = new Map<string, Set<string>>();
  // Each repository as first spelled, in whatever case: by a checkout's
  // remote, else by an address.
  const spelled = new Map<string, string>();
  const spell = (repo: string) => {
    const k = repo.toLowerCase();
    if (!spelled.has(k)) spelled.set(k, repo);
    return spelled.get(k)!;
  };
  // The branches the calls put folders on: the branch of a folder since
  // removed. The commands that may, read once the folders they name
  // answered.
  const added: { dir: string; branch: string | null; from?: string; t: number }[] = [];
  const moving: { command: string; cwd: string; t: number }[] = [];
  // The folders git ran in: a folder removed since was a checkout.
  const gitRan = new Set<string>();
  // The scripts the calls wrote with a here-document, by their files.
  const scripts = new Map<string, string>();
  // Their files' names, and how many of them have each; those that are
  // not one word, as "my script.sh", apart, looked for whole.
  const scriptNames = new Map<string, number>();
  const longNames = new Set<string>();
  const namesScript = (command: string) => {
    if (scriptNames.size) for (const w of command.match(WORDS) ?? []) if (scriptNames.has(fileName(w))) return true;
    for (const n of longNames) if (command.includes(n)) return true;
    return false;
  };
  const countName = (file: string, by: 1 | -1) => {
    const name = fileName(file),
      n = (scriptNames.get(name) ?? 0) + by;
    if (n) scriptNames.set(name, n);
    else scriptNames.delete(name);
    if (!ONE_WORD.test(name)) {
      if (n) longNames.add(name);
      else longNames.delete(name);
    }
  };
  const asking = currentTurn(o);
  // With effort: the requests, each with the call it goes with, by the
  // call's session, agent and id; null for none. Each agent's records, as
  // read: the last call, and a request whose calls come after it, as Claude
  // Code writes them, with the call before it.
  const reqs = new Map<string, Req>();
  const reqCall = new Map<Req, string | null>();
  const streams = new Map<string, { last: string | null; pending: { q: Req; before: string | null } | null }>();
  const streamOf = (r: SourceRecord) => {
    const k = `${r.session}\0${r.agent}`;
    let x = streams.get(k);
    if (!x) streams.set(k, (x = { last: null, pending: null }));
    return x;
  };
  const settle = (x: { pending: { q: Req; before: string | null } | null }, call?: string | null) => {
    if (x.pending) reqCall.set(x.pending.q, call === undefined ? x.pending.before : call);
    x.pending = null;
  };
  // The main agents' turns: when each started, by its session and id, and
  // those a person's prompt opened.
  const turnStarts = new Map<string, number>();
  const personTurns = new Set<string>();
  const follow = (r: SourceRecord, holder: string) => {
    const host = hostOf.get(holder) ?? "claude";
    if (r.type === "usage") {
      if (r.t === null) return;
      const q = takeUsage(reqs, { ...r, t: r.t }, host, holder);
      if (!q) return;
      const x = streamOf(r);
      if (USAGE_AFTER.has(host)) reqCall.set(q, x.last);
      else {
        settle(x);
        x.pending = { q, before: x.last };
      }
    } else if (r.type === "call") {
      const x = streamOf(r);
      const key = r.id === null ? null : `${r.session}\0${r.agent}\0${r.id}`;
      if (x.pending) settle(x, key);
      x.last = key;
    } else if (r.type === "message" && r.role === "user" && FRESH_START.has(r.kind) && !r.queued) {
      const x = streamOf(r);
      settle(x);
      x.last = null;
      if (r.agent === "" && r.turn !== null && PERSON.has(r.kind)) personTurns.add(`${r.session}\0${r.turn}`);
    } else if (r.type === "turn" && r.agent === "" && r.t !== null) {
      const k = `${r.session}\0${r.id}`;
      if (!turnStarts.has(k) || r.t < turnStarts.get(k)!) turnStarts.set(k, r.t);
    }
  };
  const firsts = new Firsts();
  const onRecord = (r: SourceRecord) => {
    const holder = original(r);
    if (holder === null) return;
    asking.see(r);
    firsts.add(r);
    if (effort) follow(r, holder);
    if (r.type === "call") {
      const command = shellOf(r.name, r.input) ?? "";
      if (r.cwd !== null && r.t !== null && MOVES.test(command)) moving.push({ command, cwd: r.cwd, t: r.t });
      // A script a call writes moves folders when a call, this one or a
      // later one, runs it, from the folder it runs in. A call writes one
      // with a here-document to cat > or tee, and runs one, or writes over
      // it, by its file's name: any other is not looked into.
      if (
        r.cwd !== null &&
        r.t !== null &&
        ((command.includes("<<") && WRITES_DOC.test(command) && MOVES.test(command)) || namesScript(command))
      )
        for (const e of scriptEvents(command, r.cwd))
          if ("write" in e) {
            if (MOVES.test(e.text)) {
              if (!scripts.has(e.write)) countName(e.write, 1);
              scripts.set(e.write, e.text);
            } else if (scripts.delete(e.write)) countName(e.write, -1);
          } else if (scripts.has(e.run)) moving.push({ command: scripts.get(e.run)!, cwd: e.at, t: r.t });
      if (r.cwd !== null && /\bgit\b/.test(command)) for (const g of gitPlaces(command, r.cwd)) gitRan.add(g);
      if (r.name === null || !inTime(r.t)) return;
      if (r.id !== null && /\bgh\s+pr\s+create\b/.test(command) && opener(command, r.cwd ?? "/")?.words[0] === "gh")
        creating.set(`${r.session}\0${r.agent}\0${r.id}`, { t: r.t!, command });
      if (r.id !== null) {
        const key = `${r.session}\0${r.agent}\0${r.id}`;
        if (seen.has(key)) return;
        seen.add(key);
        wantedCalls.add(r.id);
      }
      if (r.name !== null) match?.(r.name);
      // A folder that is no absolute path names no place.
      if (r.cwd === null || !path.isAbsolute(r.cwd)) return;
      const w: Work = {
        host: hostOf.get(holder) ?? "claude",
        session: r.session,
        holder,
        agent: r.agent,
        id: r.id,
        turn: r.turn,
        t: r.t,
        cwd: r.cwd,
        place: placeOf(r.name, r.input, r.cwd),
        recorded: r.branch,
        branch: null,
        repo: null,
        counted: counted(r.name, r.input),
        how: null,
        named: false,
        end: null,
        error: false,
        waits: waitsForUser(r.name, r.input),
        pr: null,
      };
      work.push(w);
      if (r.id !== null) byId.set(`${r.session}\0${r.agent}\0${r.id}`, w);
    } else if (r.type === "result") {
      const w = r.call === null ? undefined : byId.get(`${r.session}\0${r.agent}\0${r.call}`);
      if (w && w.end === null) {
        w.end = r.t;
        w.error = r.outcome === "error";
      }
      if (!inTime(r.t)) return;
      const making = creating.get(`${r.session}\0${r.agent}\0${r.call}`);
      // A call that failed may still have opened the pull request its answer
      // names, where a later step of its command failed: when the forge says
      // it opened tells.
      if (r.outcome === "error" && !making) return;
      const text = textOf(r.content);
      if (!text.includes("/pull/")) return;
      const keys = [
        ...new Map([...text.matchAll(PR_LINK)].map((m) => [`${m[1]}#${m[2]}`.toLowerCase(), `${m[1]}#${m[2]}`])),
      ];
      // An answer naming one pull request alone, as gh pr create's or gh
      // pr view's does; a list names none of its pull requests in particular.
      if (keys.length === 1) {
        if (!named.has(keys[0][0])) named.set(keys[0][0], new Set());
        named.get(keys[0][0])!.add(holder);
      }
      if (making && keys.length) answered.add(`${r.session}\0${r.agent}\0${r.call}`);
      // gh's answer when the pull request is open already names it too.
      const opened = making && !ALREADY_OPEN.test(text);
      if (opened)
        for (const [key, spelt] of keys) {
          const [repo, number] = spelt.split("#");
          const url = `https://github.com/${repo}/pull/${number}`;
          if (!naming.has(key)) naming.set(key, []);
          naming.get(key)!.push({
            t: making.t,
            standalone:
              keys.length === 1 &&
              !making.command.includes(url) &&
              text.split("\n").some((line) => line.trim() === url) &&
              couldOpen(making.command, repo, null),
            end: r.t,
            ref: refOf(hostOf.get(holder) ?? "claude", r.session, r.agent, partOf(r.call)),
            host: hostOf.get(holder) ?? "claude",
            holder,
            key: spelt,
            by: "address",
          });
        }
    }
  };
  const got = yield { onRecord, wanted };
  for (const x of streams.values()) settle(x);
  const ids = new Set(got.sessions.map((s) => s.id));
  // Every place looked into below, asked first, all at once: where the
  // calls acted and ran, the folders commands put on a branch and added
  // them from, and the words of theirs that may name a file, and where gh
  // pr create ran. A folder that did not answer is not looked into.
  const check = folderCheck(undefined, answer);
  const places = new Set<string>();
  const noted = (f: string) => {
    places.add(f);
    return false;
  };
  for (const m of moving)
    for (const a of branchMoves(m.command, m.cwd, noted)) {
      places.add(a.dir);
      if (a.from !== undefined) places.add(a.from);
    }
  for (const w of work) {
    places.add(w.place);
    places.add(w.cwd);
  }
  for (const [k, { command }] of creating) {
    const w = byId.get(k);
    const at = w && opener(command, w.cwd)?.at;
    if (at) places.add(at);
  }
  const held = checkoutsOf(places, check);
  // A place is looked at where it answered, and all its folders hang on.
  const answers = (p: string) => {
    const h = held.get(p);
    return h !== undefined && h !== false;
  };
  for (const m of moving)
    for (const a of branchMoves(m.command, m.cwd, (f) => answers(f) && isFile(f))) added.push({ ...a, t: m.t });
  // A call's branch is the branch of the checkout it acted in at the
  // time, which the host's record does not tell where the call acted
  // elsewhere than its folder; where the checkout is gone, the branch the
  // calls last put it on, else the host's record for a call in its own
  // folder, gone too. The forge is asked of the repositories worked on off their
  // trunk.
  const checkouts = new Map<string, Checkout | null | "gone">();
  const repos = new Set<string>();
  const mine: Work[] = [];
  const within = (place: string, dir: string) => place === dir || place.startsWith(dir + path.sep);
  const missing = new Map<string, boolean>();
  const isMissing = (d: string) => {
    if (!missing.has(d)) missing.set(d, answers(d) && !isDir(d));
    return missing.get(d)!;
  };
  // The folders the calls put on a branch, the deepest first, each with
  // the branches it was put on, in time order, and the checkouts it was
  // added from. Calls act in few places, many times: what each place is in
  // is asked once.
  const moves = new Map<string, { t: number; branch: string | null; from?: string }[]>();
  for (const a of [...added].sort((a, b) => a.t - b.t)) {
    if (!moves.has(a.dir)) moves.set(a.dir, []);
    moves.get(a.dir)!.push({ t: a.t, branch: a.branch, from: a.from });
  }
  const movedDirs = [...moves.keys()].sort((a, b) => b.length - a.length);
  const placed = new Map<string, { dir: string | undefined; gone: boolean }>();
  const placeOfCall = (place: string) => {
    let p = placed.get(place);
    if (!p) {
      const dirs = movedDirs.filter((d) => within(place, d));
      p = { dir: dirs[0], gone: dirs.some(isMissing) };
      placed.set(place, p);
    }
    return p;
  };
  const ranGit = [...gitRan];
  const gitIn = new Map<string, boolean>();
  const inGit = (place: string) => {
    if (!gitIn.has(place))
      gitIn.set(
        place,
        ranGit.some((g) => within(place, g)),
      );
    return gitIn.get(place)!;
  };
  // The commands that moved the folder of `place`, and how many of them ran
  // before `t`: a command after it says nothing of it.
  const movesTo = (place: string, t: number) => {
    const dir = placeOfCall(place).dir;
    const list = dir === undefined ? [] : moves.get(dir)!;
    let lo = 0,
      hi = list.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (list[mid].t <= t) lo = mid + 1;
      else hi = mid;
    }
    return { list, before: lo };
  };
  // The branch the last of them put it on.
  const addedAt = (place: string, t: number) => {
    const { list, before } = movesTo(place, t);
    return before ? list[before - 1].branch : null;
  };
  // The repository of the checkout the last of them added it from, where
  // that checkout is still there.
  const addedFrom = (place: string, t: number) => {
    const { list, before } = movesTo(place, t);
    let from: string | undefined;
    for (let k = before - 1; k >= 0 && from === undefined; k--) from = list[k].from;
    const c = from === undefined ? null : checkoutOf(from, checkouts, held, check);
    return c === null || c === "gone" || c.repo === null ? null : spell(c.repo);
  };
  let unplaced = 0;
  for (const w of work) {
    if (!ids.has(w.holder) || asking.asks(w.holder, w.t)) continue;
    let c = checkoutOf(w.place, checkouts, held, check);
    // A folder removed inside another checkout, as a worktree in its
    // repository's own folder, is gone: the checkout above is another's.
    const inGoneCwd = within(w.place, w.cwd) && isMissing(w.cwd);
    const inGoneAdded = placeOfCall(w.place).gone;
    if (c !== null && c !== "gone" && (inGoneCwd || inGoneAdded)) c = "gone";
    if (c === null) continue;
    if (c !== "gone") {
      // Before its reflog starts, a worktree's folder was not there, or was
      // another's, on the branch a command put it on; a checkout's own
      // reflog may have lost its oldest lines.
      const before = c.since !== null && w.t < c.since;
      const moved = before ? addedAt(w.place, w.t) : null;
      w.branch = before ? (moved ?? (c.linked ? null : c.branchAt(w.t))) : c.branchAt(w.t);
      w.how = c.since === null ? "head" : !before ? "reflog" : moved !== null ? "command" : "head";
      w.repo = c.repo === null ? null : spell(c.repo);
    } else {
      // The host's record, of the folder the call ran in, gone too, is what
      // the branch was; else what the commands that moved the folder say.
      const hosted = inGoneCwd && w.recorded !== null && w.recorded !== "HEAD" ? w.recorded : null;
      w.branch = hosted ?? addedAt(w.place, w.t);
      w.how = hosted !== null ? "host" : "command";
      w.repo = addedFrom(w.place, w.t);
    }
    if (c === "gone" && w.branch === null && w.counted && inGit(w.place)) unplaced++;
    if (w.branch === null || TRUNKS.has(w.branch)) continue;
    mine.push(w);
    if (w.repo) repos.add(w.repo);
  }
  // A created pull request's key, its repository spelled as the checkouts spell it.
  const keyOf = (made: { key: string }) => {
    const [repo, n] = made.key.split("#");
    return `${spell(repo)}#${n}`;
  };
  for (const list of naming.values())
    for (const made of list) if (ids.has(made.holder)) repos.add(keyOf(made).split("#")[0]);
  const kept = readKept();
  // The forge's pull requests back to the first a call could be on: one
  // merged or closed an hour or more before the first call is on none.
  let from = Infinity;
  for (const w of mine) from = Math.min(from, w.t - 3600);
  for (const list of naming.values()) for (const m of list) if (ids.has(m.holder)) from = Math.min(from, m.t - 3600);
  const forge = forgePrs(
    [...repos].filter((r) => !repoWanted || sameRepo(r, repoWanted)),
    from,
    kept,
    o.refresh === true,
  );
  // The pull requests by their branch, in each repository and in all.
  const byBranch = new Map<string, { repo: string; pr: ForgePr }[]>();
  for (const [repo, list] of forge.prs)
    for (const pr of list) {
      if (!pr.headRefName || TRUNKS.has(pr.headRefName)) continue;
      const k = pr.headRefName;
      byBranch.set(k, [...(byBranch.get(k) ?? []), { repo, pr }]);
    }
  for (const list of byBranch.values())
    list.sort((a, b) => (timeOrNull(a.pr.createdAt) ?? 0) - (timeOrNull(b.pr.createdAt) ?? 0));
  // One weak clue: the branch a checkout had before its reflog, or has now,
  // which it may not have had then; a repository by a branch's name, which
  // another may share.
  const isWeak = (w: Work) => w.how === "head" || w.named;
  const endOf = (pr: ForgePr) => (timeOrNull(pr.mergedAt) ?? timeOrNull(pr.closedAt) ?? Infinity) + 3600;
  const onIt = new Map<string, Work[]>();
  for (const w of mine) {
    const all = byBranch.get(w.branch!) ?? [];
    // The pull requests in its repository or from it, as a fork's; where no
    // repository is known, or none is and some pull request's head is not,
    // the branch's name alone, when it names one.
    let candidates = w.repo === null ? [] : all.filter((c) => c.repo === w.repo || sameRepo(c.pr.head ?? "", w.repo!));
    const named = !candidates.length;
    if (named) {
      candidates = w.repo === null ? all : all.filter((c) => !c.pr.head);
      if (new Set(candidates.map((c) => c.repo)).size !== 1) continue;
    }
    const hit = candidates.find((c) => endOf(c.pr) >= w.t);
    if (!hit) continue;
    w.named = named;
    const key = `${hit.repo}#${hit.pr.number}`;
    w.pr = key;
    onIt.set(key, [...(onIt.get(key) ?? []), w]);
  }
  const forgeOf = new Map<string, ForgePr>();
  for (const [repo, list] of forge.prs) for (const pr of list) forgeOf.set(`${repo}#${pr.number}`, pr);
  // An address names the pull request a call opened only where the forge
  // says it opened while the call ran (openedWhileRan): a later call's
  // answer may name it again. A confirmed opening can be the second in
  // one command or use a renamed repository. Check the command's repository
  // only for a lone address outside the time the forge's answer covers.
  const forgeByKey = new Map([...forgeOf].map(([k, pr]) => [k.toLowerCase(), pr]));
  for (const [key, list] of naming) {
    const opened = timeOrNull(forgeByKey.get(key)?.createdAt ?? null);
    list.sort((a, b) => a.t - b.t);
    const made =
      opened === null
        ? list.find((m) => m.standalone && !forge.covers(spell(key.split("#")[0]), m.t, m.end))
        : (list.find((m) => openedWhileRan(opened, m.t, m.end)) ??
          list.find((m) => openedWhileRan(opened, m.t, m.end, true)));
    if (made) created.set(key, made);
  }
  // The repository and branch of the checkout a folder is in at `t`.
  const checkoutAt = (place: string, t: number) => {
    const c = checkoutOf(place, checkouts, held, check);
    return c === null || c === "gone"
      ? { repo: null, branch: null }
      : {
          repo: c.repo === null ? null : spell(c.repo),
          branch: c.since !== null && t < c.since ? null : c.branchAt(t),
        };
  };
  // A pull request no answer names as created: the gh pr create running
  // when the forge says it opened, two seconds either side, that did not
  // fail and whose answer named none, run in a checkout of its repository,
  // or on its branch where the repository is unknown, and that could have
  // opened it (couldOpen); one alone. Its checkout is the one of the folder
  // gh runs in, cd followed.
  const makers = [...creating].flatMap(([k, { command }]) => {
    const w = byId.get(k);
    if (!w || w.error || answered.has(k)) return [];
    const at = opener(command, w.cwd)!.at;
    return [{ w, command, ...(at === w.place ? { repo: w.repo, branch: w.branch } : checkoutAt(at, w.t)) }];
  });
  // Each pull request with the makers that could have opened it, those
  // the answers credit already among them; a maker that could have opened
  // several opened the one of its branch, or none known.
  const could = new Map<string, typeof makers>();
  for (const [key, pr] of forgeOf) {
    const opened = timeOrNull(pr.createdAt);
    if (opened === null) continue;
    const repo = key.slice(0, key.lastIndexOf("#"));
    could.set(
      key,
      makers.filter(
        (m) =>
          m.w.t - 2 <= opened &&
          opened <= (m.w.end ?? m.w.t) + 2 &&
          (m.repo !== null ? sameRepo(m.repo, repo) : m.branch !== null && m.branch === pr.headRefName) &&
          couldOpen(m.command, repo, pr.headRefName ?? null, m.branch),
      ),
    );
  }
  const opens = new Map<(typeof makers)[number], string[]>();
  for (const [key, ms] of could) for (const m of ms) opens.set(m, [...(opens.get(m) ?? []), key]);
  const openedOne = (m: (typeof makers)[number], key: string) => {
    const keys = opens.get(m)!;
    if (keys.length === 1) return true;
    const own = keys.filter((k) => forgeOf.get(k)!.headRefName === m.branch);
    return own.length === 1 && own[0] === key;
  };
  for (const [key, ms] of could) {
    const running = ms.filter((m) => openedOne(m, key));
    if (running.length !== 1 || created.has(key.toLowerCase())) continue;
    const { w } = running[0];
    created.set(key.toLowerCase(), {
      t: w.t,
      end: w.end ?? w.t,
      ref: refOf(w.host, w.session, w.agent, partOf(w.id!)),
      host: w.host,
      holder: w.holder,
      key,
      by: "time",
    });
  }
  const keys = new Set([...onIt.keys(), ...[...created.values()].filter((m) => ids.has(m.holder)).map(keyOf)]);
  const lines: PrWork["lines"] = [];
  for (const key of keys) {
    const [repo, n] = key.split("#");
    if (repoWanted && !sameRepo(repo, repoWanted)) continue;
    const pr = forgeOf.get(key);
    if (state && pr?.state !== state) continue;
    const ws = onIt.get(key) ?? [];
    const calls = ws.filter((w) => w.counted);
    // A clue apart from a call's own placement: its session named the pull
    // request alone in a tool's output, as its creation does, or has a call
    // on it placed on surer ground.
    const backed = new Set(ws.filter((w) => !isWeak(w)).map((w) => w.holder));
    for (const holder of named.get(key.toLowerCase()) ?? []) backed.add(holder);
    const made = created.get(key.toLowerCase());
    const weak = calls.filter((w) => isWeak(w) && !backed.has(w.holder)).length;
    const weakHolders = new Set(ws.filter((w) => isWeak(w) && !backed.has(w.holder)).map((w) => w.holder));
    const evidence: Partial<Record<Evidence, number>> = {};
    for (const w of calls) evidence[w.how!] = (evidence[w.how!] ?? 0) + 1;
    const byName = calls.filter((w) => w.named).length;
    const sessions = [...new Set(ws.map((w) => refOf(w.host, w.holder)))];
    const turns = new Set(ws.map((w) => `${w.session}\0${w.turn}`)).size;
    const times = ws.map((w) => w.t);
    const active = Math.max(...times, timeOrNull(pr?.createdAt ?? null) ?? 0, made?.t ?? 0);
    lines.push({
      active,
      work: made && ids.has(made.holder) ? [...ws, made] : ws,
      weak: weakHolders,
      answered: pr && Object.hasOwn(kept.repos, repo) ? kept.repos[repo].at : null,
      line: {
        pr: key,
        url: pr?.url ?? `https://github.com/${repo}/pull/${n}`,
        ...(pr && {
          title: pr.title,
          state: pr.state,
          opened: stamp(timeOrNull(pr.createdAt)!),
          ...(pr.mergedAt && { merged: stamp(timeOrNull(pr.mergedAt)!) }),
          ...(pr.closedAt && !pr.mergedAt && { closed: stamp(timeOrNull(pr.closedAt)!) }),
          branch: pr.headRefName,
        }),
        sessions: sessions.slice(0, 5),
        ...(sessions.length > 5 && { others: sessions.length - 5 }),
        turns,
        calls: calls.length,
        ...(calls.length && { evidence }),
        ...(byName && { named: byName }),
        ...(weak && { weak }),
        failed: calls.filter((w) => w.error).length,
        secs: secs(calls.reduce((s, w) => s + (w.end === null ? 0 : w.end - w.t), 0)),
        ...(times.length && { first: stamp(Math.min(...times)), last: stamp(Math.max(...times)) }),
        ...(made && { created: made.ref, createdBy: made.by }),
      },
    });
  }
  const note = match?.note();
  return {
    got,
    lines,
    ...(note && { note }),
    ...(effort && { unplacedReqs: effortOf(lines) }),
    firsts,
    forge,
    kept,
    unplaced,
    unanswered: leftOut(check),
  };

  /** Gives each line the requests placed on it and the agent's and the
   * person's time on it; answers the requests in scope on none of them. */
  function effortOf(list: PrWork["lines"]): Req[] {
    const of = new Map<string, NonNullable<PrWork["lines"][number]["effort"]>>();
    for (const l of list) of.set(l.line.pr, (l.effort = { reqs: [], worktime: 0, waits: 0, replies: 0 }));
    const placeOf = (call: string | null | undefined) => {
      const key = call ? byId.get(call)?.pr : null;
      return key && of.has(key) ? key : null;
    };
    const inScope = (holder: string, t: number, start = t) =>
      ids.has(holder) && inTime(t) && !asking.asks(holder, start);
    const none: Req[] = [];
    // The main agents' turns, by session and id: their requests and calls.
    type Step = { t: number; end: number; call: boolean; waits: boolean; on: string | null };
    const turns = new Map<string, { session: string; holder: string; steps: Step[] }>();
    const turnOf = (holder: string, session: string, turn: string) => {
      const k = `${session}\0${turn}`;
      let x = turns.get(k);
      if (!x) turns.set(k, (x = { session, holder, steps: [] }));
      return x;
    };
    for (const q of reqs.values()) {
      // A request is in the asking session's current turn by when its turn
      // started, as cost says.
      if (!inScope(q.holder, q.t, (q.turn !== null && turnStarts.get(`${q.session}\0${q.turn}`)) || q.t)) continue;
      const on = placeOf(reqCall.get(q));
      if (on) of.get(on)!.reqs.push(q);
      else none.push(q);
      if (q.agent === "" && q.turn !== null)
        turnOf(q.holder, q.session, q.turn).steps.push({ t: q.t, end: q.t, call: false, waits: false, on });
    }
    for (const w of work)
      if (w.agent === "" && w.turn !== null && inScope(w.holder, w.t))
        turnOf(w.holder, w.session, w.turn).steps.push({
          t: w.t,
          end: w.end ?? w.t,
          call: true,
          waits: w.waits,
          on: w.pr && of.has(w.pr) ? w.pr : null,
        });
    // Each session's turns in time order: each from its start, its time
    // goes to what its steps were on, up to the next turn's start.
    const bySession = new Map<string, { key: string; start: number; steps: Step[] }[]>();
    for (const [key, x] of turns) {
      const first = Math.min(...x.steps.map((s) => s.t));
      const start = Math.max(turnStarts.get(key) ?? first, o.since ?? -Infinity);
      bySession.set(x.session, [...(bySession.get(x.session) ?? []), { key, start, steps: x.steps }]);
    }
    for (const list of bySession.values()) {
      list.sort((a, b) => a.start - b.start);
      let before: { end: number; on: Set<string> } | null = null;
      for (const [i, turn] of list.entries()) {
        const stop = list[i + 1]?.start ?? Infinity;
        // A request before the calls it makes, written at the same time.
        turn.steps.sort((a, b) => a.t - b.t || Number(a.call) - Number(b.call));
        let covered = turn.start;
        const on = new Set<string>();
        let firstOn: string | null = null;
        // A call that waits for the person, as a question asked from a
        // folder in no checkout, is on what the turn was on before it,
        // else on what it goes on to.
        let current: string | null = null;
        const waiting: { secs: number }[] = [];
        for (const s of turn.steps) {
          if (s.on) {
            on.add(s.on);
            firstOn ??= s.on;
            current = s.on;
            for (const w of waiting.splice(0)) of.get(s.on)!.waits += w.secs;
          }
          // The time since the step before is this step's: the model's
          // up to a request, the model writing a call then the call running.
          const end = Math.min(s.call ? s.end : s.t, stop);
          if (s.waits) {
            const secs = Math.max(0, end - Math.max(covered, s.t));
            if (s.on ?? current) {
              of.get((s.on ?? current)!)!.waits += secs;
              of.get((s.on ?? current)!)!.worktime += Math.max(0, Math.min(s.t, stop) - covered);
            } else waiting.push({ secs });
          } else if (s.on) of.get(s.on)!.worktime += Math.max(0, end - covered);
          covered = Math.max(covered, end);
        }
        // The person came back to the same pull request.
        if (before && firstOn && before.on.has(firstOn) && personTurns.has(turn.key))
          of.get(firstOn)!.replies += Math.max(0, turn.start - before.end);
        before = { end: covered, on };
      }
    }
    return none;
  }
}
