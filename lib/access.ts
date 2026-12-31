// What an agent asks of this machine's past sessions: the sessions, by
// project and time; the messages that hold some words, told by whose words
// they are; the turn around one of them; and what a reference names. Each
// answers a plain object, which the command line prints as JSON and a server
// can send as it is: the essentials first, texts cut, and counts of what was
// left out. The sessions are read in place through the hosts' readers
// (lib/sources.ts), or from a page of the timeline (lib/page-source.ts), and
// what is printed goes through the secrets' redactor, each text whole before
// it is cut.
//
// A reference is spelled from the source's own ids: host:session,
// host:session/record, host:session/agent and host:session/agent/record, the
// agent being a subagent's id in its session. A page that holds no ids for
// some names them by their place in it, call-N, prompt-N and agent-K, which
// hold in that page alone; a call's time and tool,
// host:session[/agent]/@TIME/TOOL[#N], holds wherever it ran, and show and
// resolve take it too.
// A record a fork copied keeps its parent's ids and is its parent's: its
// reference names the session that wrote it first.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { callReader, clipEnds, shellOf } from "./calls.ts";
import { ArgumentError, BuildError } from "./errors.ts";
import { textOf } from "./failures.ts";
import type { ChecksConfig } from "./checks.ts";
import type { Outcome } from "./outcomes.ts";
import { secretsRedactor } from "./redact.ts";
import type { Redactor } from "./redact.ts";
import { READERS } from "./hosts/index.ts";
import {
  NotFound,
  absent,
  discover,
  findSource,
  forksHolding,
  homesChosen,
  narrowed,
  readAll,
  readWhole,
  readerOf,
  refOf,
} from "./discovery.ts";
import type { Missing, Place, Read } from "./discovery.ts";
import { isPageLocator, isPageSource, lacksOnPage, pageHolding, readPage } from "./page-source.ts";
import { lacksCounted, lacksOfAll, recordsFileOf, recordsHolding, recordsHosts, recordsWarnings } from "./records.ts";
import type {
  CallRecord,
  HomeRead,
  HostName,
  LineHolds,
  LineSelection,
  MessageRecord,
  ResultRecord,
  ToolsRecord,
  Session,
  SessionSource,
  SourceReader,
  SourceRecord,
  SubagentSource,
} from "./sources.ts";
import { copiesOf, locatorsOf, shortId } from "./sources.ts";
import { StartsRead, shownSplit, tenth } from "./starts.ts";
import { toolsText } from "./tools.ts";
import { cut, dumps, firstText, floatText, oneLine, strip } from "./text.ts";
import { sessionsData } from "./build/sessions-data.ts";
import type { ForgesTaken } from "./build/forges.ts";
import type { PageData } from "./data.ts";
import { authorPattern } from "./git.ts";
import { githubUser } from "./forges.ts";
import { quietly } from "./log.ts";
import { readable } from "./probe.ts";
import { FilterError, facetsOf, fieldsOf, knownData, needsNoTranscript, parseFilter, passes } from "./filter.ts";
import type { FilterData } from "./filter.ts";
import type { Facets } from "./filter.ts";
import { localDay, offsetOf, pad } from "./time.ts";
import type { Plugin } from "./types.ts";

export type { Missing } from "./discovery.ts";

// --- References -------------------------------------------------------------

/** A reference as read: its host, the session's id or the start of it, and
 * what follows, a subagent's id, a record's, or both. */
export interface ParsedRef {
  host: HostName;
  session: string;
  rest: string[];
  /** A call named as a page names it where its data holds no call ids: the
   * second it started in, its tool's name, and which call of that tool its
   * agent started in that second, from 1. */
  at?: CallAt;
}
export interface CallAt {
  t: number;
  tool: string;
  n: number;
}

const PART = /^[\w.-]{1,200}$/;
const AT_TIME = /^@(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)(?:\.\d+)?Z$/;
const AT_TOOL = /^([^#]{1,400})(?:#([1-9]\d{0,5}))?$/;

/** A call's time and tool, as `@TIME` and `TOOL[#N]` spell them, or null. */
function callAt(time: string, tool: string): CallAt | null {
  const m = AT_TIME.exec(time),
    h = AT_TOOL.exec(tool);
  if (!m || !h) return null;
  let name: string;
  try {
    name = decodeURIComponent(h[1]);
  } catch {
    return null;
  }
  const t = Date.parse(m[1] + "Z") / 1000;
  return Number.isFinite(t) && name ? { t, tool: name, n: h[2] ? +h[2] : 1 } : null;
}

/** The name a reference gives a call's tool: an MCP tool's own name, after
 * the last `__`, or after its server where a page labels it `server · tool`. */
export const toolPart = (name: string) =>
  name.startsWith("mcp__") ? name.split("__").at(-1)! : name.split(" · ").at(-1)!;

/** A part of a reference, its characters but letters, digits, _, . and -
 * written as %XX of their UTF-8 bytes, as the page writes it. */
const encodePart = (s: string) =>
  s.replace(/[^\w.-]/gu, (c) =>
    [...new TextEncoder().encode(c)].map((b) => "%" + b.toString(16).toUpperCase().padStart(2, "0")).join(""),
  );

/** The `@TIME/TOOL[#N]` part of a call's reference, as a page whose data
 * holds no call ids writes it. */
export const atPart = (at: CallAt) =>
  `@${new Date(at.t * 1000).toISOString().slice(0, 19)}Z/${encodePart(at.tool)}${at.n > 1 ? "#" + at.n : ""}`;

/** A reference's parts; a BuildError says why a text is none. */
export function parseRef(text: string): ParsedRef {
  let s = strip(text).replace(/\/+$/, "");
  let host: HostName = "claude";
  const m = /^([a-z][a-z0-9-]*):/i.exec(s);
  if (m) {
    const name = m[1].toLowerCase();
    const hosts = new Set([...Object.keys(READERS), ...recordsHosts()]);
    if (!hosts.has(name))
      throw new BuildError(`no host ${JSON.stringify(m[1])}: a reference starts with ${[...hosts].join(", ")}`);
    host = name;
    s = s.slice(m[0].length);
  }
  const parts = s.split("/");
  const no = () =>
    new BuildError(`${JSON.stringify(text)} is no reference: host:session[/agent][/record], such as claude:<id>/<id>`);
  const i = parts.findIndex((p) => p.startsWith("@"));
  if (i >= 0) {
    const at = i === parts.length - 2 && (i === 1 || i === 2) ? callAt(parts[i], parts[i + 1]) : null;
    if (!at || !parts.slice(0, i).every((p) => PART.test(p)))
      throw new BuildError(
        `${JSON.stringify(text)} is no reference: a call by its time is host:session[/agent]/@TIME/TOOL[#N], such as claude:<id>/@2026-11-02T09:00:40Z/Bash`,
      );
    return { host, session: parts[0], rest: parts.slice(1, i), at };
  }
  // A prompt may be named by its number, last: host:session[/agent]/#N.
  const numbered = (p: string, i: number) => i > 0 && i === parts.length - 1 && /^#[1-9]\d*$/.test(p);
  if (parts.length > 3 || !parts.every((p, i) => PART.test(p) || numbered(p, i))) throw no();
  return { host, session: parts[0], rest: parts.slice(1) };
}

/** Whether an id can end a reference. A record the host wrote without an id
 * of its own has none: it is named by its turn, else by its session. */
const isPart = (id: string | null | undefined): id is string => typeof id === "string" && PART.test(id);

/** The first of the ids that can end a reference, or "". */
export const partOf = (...ids: (string | null | undefined)[]) => ids.find(isPart) ?? "";

// --- Who said it ------------------------------------------------------------

/** Whose words a message is: the person's, the session's agent's, a
 * subagent's or what it was told, a tool's result, or the host's, which no
 * one typed. */
export type Who = "user" | "agent" | "subagent" | "tool" | "host";

/** The kinds each Who's records are of. */
export const KINDS_OF: Record<Who, readonly string[]> = {
  user: ["human", "command", "shell"],
  agent: ["text"],
  subagent: ["text", "task"],
  tool: ["result", "error"],
  host: ["peer", "notification", "context", "summary", "interruption", "output", "host"],
};
export const WHO = Object.keys(KINDS_OF) as Who[];
/** Whose words a search reads unless told: the person's and the agent's. */
export const DEFAULT_WHO: readonly Who[] = ["user", "agent"];
const USER_KINDS: ReadonlySet<string> = new Set(KINDS_OF.user);

/** What keys a prompt the person sent in its session, which `#N` numbers, as
 * the page numbers it: its id, else its time; null for another message. */
export const personPrompt = (m: MessageRecord): string | null =>
  m.agent === "" && m.role === "user" && USER_KINDS.has(m.kind) && m.t !== null ? m.id || floatText(m.t) : null;

/** Whose words a message is, and its kind. */
function whoOf(m: MessageRecord): Who {
  const sub = m.agent !== "";
  if (m.role === "agent") return m.kind === "host" ? "host" : sub ? "subagent" : "agent";
  if (sub) return m.kind === "task" ? "subagent" : "host";
  return USER_KINDS.has(m.kind) ? "user" : "host";
}

const names = (values: readonly string[]) => values.flatMap((v) => v.toLowerCase().split(/[\s,]+/)).filter(Boolean);

/** The Whos named, with commas or spaces between them, in any case, a
 * plural for one, `all` for each; a BuildError for a name that is none. */
export function whoNames(values: readonly string[]): Who[] {
  const out = new Set<Who>();
  for (const n of names(values)) {
    const one = n.endsWith("s") && WHO.includes(n.slice(0, -1) as Who) ? n.slice(0, -1) : n;
    if (one === "all") for (const w of WHO) out.add(w);
    else if (WHO.includes(one as Who)) out.add(one as Who);
    else throw new BuildError(`who takes ${WHO.join(", ")} or all, not ${JSON.stringify(n)}`);
  }
  return [...out];
}

/** The pairs of Who and kind a search keeps: `who` as given, else the Whos
 * the kinds are of, else DEFAULT_WHO; `kinds` narrows them. A BuildError
 * says which name is none, or which kind no Who given has. */
export function whoAndKinds(who: readonly string[] = [], kinds: readonly string[] = []): Set<string> {
  const known = new Set(WHO.flatMap((w) => KINDS_OF[w]));
  const ks = names(kinds);
  for (const k of ks) if (!known.has(k)) throw new BuildError(`no kind ${JSON.stringify(k)}: ${[...known].join(", ")}`);
  const given = whoNames(who);
  const whos = given.length
    ? given
    : ks.length
      ? WHO.filter((w) => ks.some((k) => KINDS_OF[w].includes(k)))
      : DEFAULT_WHO;
  for (const k of ks)
    if (!whos.some((w) => KINDS_OF[w].includes(k)))
      throw new BuildError(
        `kind ${k} is ${WHO.filter((w) => KINDS_OF[w].includes(k)).join(" or ")}'s, not ${whos.join(" or ")}'s`,
      );
  return new Set(whos.flatMap((w) => KINDS_OF[w].filter((k) => !ks.length || ks.includes(k)).map((k) => `${w}:${k}`)));
}

// --- Matching ---------------------------------------------------------------

/** What a search looks for: each word, or a phrase in quotes, must be in a
 * message for it to match; `re` finds it, and `raw` each of its words as a
 * transcript's JSON writes it, which a line must hold to be worth parsing. */
interface Term {
  re: RegExp;
  raw: string[];
}

const WORD_CHAR = /^[\p{L}\p{N}_]/u;
export const escapeRe = (s: string) => s.replace(/[\\^$.*+?()[\]{}|/]/g, "\\$&");

/** The terms of a query: its words, and its phrases in double quotes. A word
 * matches at the start of a word, in any case: play finds Play and
 * playback, not display. A phrase matches as written, its words in that
 * order, any space between them, in any case. */
export function parseQuery(query: string): Term[] {
  const terms: Term[] = [];
  for (const m of query.matchAll(/"([^"]*)"?|([^\s"]+)/g)) {
    const words = (m[1] ?? m[2]).split(/\s+/).filter(Boolean);
    if (!words.length) continue;
    const start = WORD_CHAR.test(words[0]) ? "(?<![\\p{L}\\p{N}_])" : "";
    terms.push({
      re: new RegExp(start + words.map(escapeRe).join("\\s+"), "iu"),
      raw: words.map((w) => JSON.stringify(w).slice(1, -1)),
    });
  }
  return terms;
}

export const matchesAll = (terms: Term[], text: string) => terms.every((t) => t.re.test(text));

const ESCAPES: Record<string, string> = { b: "\b", f: "\f", n: "\n", r: "\r", t: "\t" };

/** A call's arguments as text to look for words in: their JSON, each escape
 * as the character it stands for, so that the first word of a line starts a
 * word there, not after the n of its line break's escape. */
export function argsText(input: unknown): string {
  if (typeof input === "string") return input;
  const json = JSON.stringify(input) ?? "";
  if (!json.includes("\\")) return json;
  return json.replace(/\\(?:u([0-9a-f]{4})|(.))/g, (_, hex: string | undefined, c: string) =>
    hex ? String.fromCharCode(parseInt(hex, 16)) : (ESCAPES[c] ?? c),
  );
}

// The letters other than ASCII ones that a case-insensitive Unicode match
// takes for an ASCII letter: the long s for s, the Kelvin sign for k, as
// UTF-8 writes them and Latin-1 reads them.
const FOLDS: Record<string, string> = { s: "Å¿", k: "â\u0084ª" };

/** Whether a raw line holds every word of the terms, in any case: a line that
 * does not cannot match, and stays unparsed. It takes every line the terms'
 * own matching would: it never leaves out a message that matches. */
export function lineFilter(terms: Term[]): (line: Buffer) => boolean {
  const words = [...new Set(terms.flatMap((t) => t.raw))].sort((a, b) => b.length - a.length);
  // ASCII words are found in the line's bytes read one a character, as
  // Latin-1 reads them, which costs less than decoding UTF-8; any other word
  // in the line decoded, with the matching of the terms themselves.
  // oxlint-disable-next-line no-control-regex -- the ASCII characters
  const ascii = words.every((w) => /^[\x00-\x7f]*$/.test(w));
  const res = words.map((w) =>
    ascii
      ? new RegExp(
          Array.from(w, (c) => (FOLDS[c.toLowerCase()] ? `(?:${c}|${FOLDS[c.toLowerCase()]})` : escapeRe(c))).join(""),
          "i",
        )
      : new RegExp(escapeRe(w), "iu"),
  );
  return (line) => {
    const s = line.toString(ascii ? "latin1" : "utf8");
    return res.every((re) => re.test(s));
  };
}

// --- Text as printed --------------------------------------------------------

const isHigh = (c: number) => c >= 0xd800 && c <= 0xdbff;
const isLow = (c: number) => c >= 0xdc00 && c <= 0xdfff;

/** How many characters JSON writes for the character at `i` of `s`, and how
 * many code units it takes there. */
function widthAt(s: string, i: number): [number, number] {
  const c = s.charCodeAt(i);
  if (c === 34 || c === 92) return [2, 1];
  if (c < 32) return [c === 8 || c === 9 || c === 10 || c === 12 || c === 13 ? 2 : 6, 1];
  if (isHigh(c) && i + 1 < s.length && isLow(s.charCodeAt(i + 1))) return [2, 2];
  if (isHigh(c) || isLow(c)) return [6, 1];
  return [1, 1];
}

/** How long a string is once JSON writes it, its quotes left out. */
function jsonLength(s: string): number {
  let n = 0;
  for (let i = 0; i < s.length;) {
    const [w, u] = widthAt(s, i);
    n += w;
    i += u;
  }
  return n;
}

/** The longest start of `s` that JSON writes in `n` characters. */
function headIn(s: string, n: number): string {
  let used = 0,
    i = 0;
  while (i < s.length) {
    const [w, u] = widthAt(s, i);
    if (used + w > n) break;
    used += w;
    i += u;
  }
  return s.slice(0, i);
}

/** The longest end of `s` that JSON writes in `n` characters. */
function tailIn(s: string, n: number): string {
  let used = 0,
    i = s.length;
  while (i > 0) {
    const pair = i >= 2 && isLow(s.charCodeAt(i - 1)) && isHigh(s.charCodeAt(i - 2));
    const at = pair ? i - 2 : i - 1;
    const [w] = widthAt(s, at);
    if (used + w > n) break;
    used += w;
    i = at;
  }
  return s.slice(i);
}

/** A text JSON writes in `n` characters at most: whole, or its head and an
 * ellipsis, or for a tool's answer its head and its end, where an error
 * usually is. */
function clip(s: string, n: number, ends: boolean): string {
  if (jsonLength(s) <= n) return s;
  if (n < 1) return "";
  if (!ends || n < 24) return headIn(s, n - 1) + "…";
  const tail = Math.floor(n / 4);
  return `${headIn(s, n - tail - 3)} … ${tailIn(s, tail)}`;
}

// How many matches of each term are looked at to place an excerpt, and what
// a piece of one takes at least.
const PLACES = 200;
const PIECE = 20;

/** Where a match is in a text: its first character, and the one after it. */
type Span = readonly [from: number, to: number];

/** Where up to `n` pieces of a text start that hold a match of each term,
 * each `places`' of one: at each step the first match from which the most
 * terms left have one that `fits`, the terms matched the least often where
 * several have as many. `all` where no term is left. */
function piecesAt(places: Span[][], n: number, fits: (at: number, match: Span) => boolean) {
  const starts: number[] = [];
  let pending = places;
  for (let i = 0; i < n && pending.length; i++) {
    const next = pending.map(() => 0);
    let best = pending[0][0][0],
      held: Span[][] = [],
      rarest = Infinity;
    for (const [at] of pending.flat().sort((a, b) => a[0] - b[0])) {
      const here = pending.filter((ps, k) => {
        while (next[k] < ps.length && ps[next[k]][0] < at) next[k]++;
        return next[k] < ps.length && fits(at, ps[next[k]]);
      });
      const least = Math.min(...here.map((ps) => ps.length));
      if (here.length > held.length || (here.length === held.length && least < rarest))
        [best, held, rarest] = [at, here, least];
    }
    starts.push(best);
    pending = pending.filter((ps) => !held.includes(ps));
  }
  return { starts, all: !pending.length };
}

/** A text on one line, about `width` characters of it around the matches of
 * the terms, an ellipsis where it was cut: in one piece where that holds
 * them all, else in as few as do, each around those that are together. Of
 * more terms than there is room for, those matched the least often. */
export function excerpt(text: string, terms: Term[], width = 200): string {
  const s = oneLine(text);
  // How long JSON writes the text up to each character.
  const upTo = new Uint32Array(s.length + 1);
  for (let i = 0; i < s.length;) {
    const [w, u] = widthAt(s, i);
    for (let k = 1; k <= u; k++) upTo[i + k] = upTo[i] + w;
    i += u;
  }
  if (upTo[s.length] <= width) return s;
  const within = (from: number, to: number, room: number) => upTo[to] - upTo[from] <= room;
  const before = (to: number, room: number) => {
    let from = to;
    while (from > 0 && within(from - 1, to, room)) from--;
    return isLow(s.charCodeAt(from)) && isHigh(s.charCodeAt(from - 1)) ? from + 1 : from;
  };
  const after = (from: number, room: number) => {
    let to = from;
    while (to < s.length && within(from, to + 1, room)) to++;
    return to;
  };
  const places = terms
    .map((t) =>
      [...s.matchAll(new RegExp(t.re, "giu"))].slice(0, PLACES).map((m): Span => [m.index, m.index + m[0].length]),
    )
    .filter((ps) => ps.length);
  const most = Math.max(1, Math.min(places.length, Math.floor(width / PIECE)));
  let room = 0,
    lead = 0,
    starts: number[] = [0];
  // The fewest pieces that hold them all. What comes before the matches has
  // a quarter of each, unless it takes the place of a match.
  look: for (let n = 1; places.length && n <= most; n++) {
    // An ellipsis at both ends, and one between two pieces with its spaces.
    room = Math.floor((width - 2 - 3 * (n - 1)) / n);
    for (lead of [Math.floor(width / 4 / n), 0]) {
      // A match longer than a piece is shown by its start.
      const got = piecesAt(
        places,
        n,
        (at, [from, to]) => within(at, to, room - lead) || (n > 1 && !lead && from === at && !within(from, to, room)),
      );
      starts = got.starts;
      if (got.all) break look;
    }
  }
  room ||= width - 2;
  const pieces: [from: number, to: number][] = [];
  for (const at of starts.sort((a, b) => a - b)) {
    let from = before(at, lead);
    const to = after(from, room);
    // The end of the text: as much of it as the width holds.
    if (to === s.length) from = before(to, room + 1);
    const last = pieces.at(-1);
    if (last && from <= last[1]) [last[0], last[1]] = [Math.min(last[0], from), Math.max(last[1], to)];
    else pieces.push([from, to]);
  }
  return (
    (pieces[0][0] > 0 ? "…" : "") +
    pieces.map(([from, to]) => strip(s.slice(from, to))).join(" … ") +
    (pieces.at(-1)![1] < s.length ? "…" : "")
  );
}

/** Each length given its share of `budget`, the shorter whole: what the
 * longer ones are cut to. A share never shrinks as the budget grows. */
function shares(lengths: number[], budget: number): number[] {
  const out = lengths.slice();
  const order = lengths.map((_, i) => i).sort((a, b) => lengths[a] - lengths[b]);
  let left = budget;
  order.forEach((i, k) => {
    out[i] = Math.min(lengths[i], Math.max(Math.floor(left / (order.length - k)), 0));
    left -= out[i];
  });
  return out;
}

/** A time in seconds, as local ISO 8601 with its offset. */
export function stamp(t: number): string {
  return clock(t, "") + offsetOf(t);
}

/** A time in seconds, local: its hour alone on the day `day`, else its day
 * and hour. */
function clock(t: number, day: string): string {
  const d = new Date(Math.floor(t) * 1000);
  const hour = `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
  const today = localDay(Math.floor(t));
  return today === day ? hour : `${today}T${hour}`;
}

// --- Where to look ----------------------------------------------------------

/** Which sessions an operation reads: those started in `cwd`, the current
 * folder unless given, or a folder under it, else in the nearest folder
 * above it that has some, below the home folder; `all` of them; a
 * `project`'s, by its name; or one `session` by its reference. `filter`
 * keeps those that pass it: see lib/filter.ts. `since` and `until` keep what
 * was written from then on, and before then, in seconds. `current` names
 * the session asking, whose current turn is the question itself. A `page`'s
 * sessions, or those of `records` files, are read instead of this
 * machine's, whatever the folder. */
export interface Scope extends Place {
  all?: boolean;
  project?: string;
  session?: string;
  filter?: string;
  since?: number;
  until?: number;
  cwd?: string;
  current?: string;
  /** What a filter's fields are read with, as a page's build reads them:
   * the plugins, and the checks of config.json where the commands look. */
  reads?: { plugins: readonly Plugin[]; checks?: ChecksConfig };
}

/** The scope an answer names: where it looked, how many sessions it read
 * there in the time asked for, the session asking where it is one of them,
 * and what to do where there is none. */
export type ScopeAnswer = ScopeName & {
  sessions: number;
  current?: string;
  note?: string;
  /** The homes of Claude Code chosen, where some were: what each holds, and
   * why one could not be read. */
  homes?: HomeRead[];
  /** What the page or the records files read do not hold. */
  lacks?: string[];
  /** The page's text that is not text, read as empty; what of the records
   * files is not read. */
  warnings?: string[];
};

/** Where a scope looked: a folder, every session, a project's, a session,
 * or a page's or records files', which a project or a session may narrow. */
export type ScopeName = (
  { dir: string } | { all: true } | { project: string } | { session: string } | { page: string } | { records: string }
) & { project?: string; session?: string; filter?: string };

const under = (cwd: string | null, dir: string) =>
  cwd !== null && (cwd === dir || cwd.startsWith(dir.endsWith(path.sep) ? dir : dir + path.sep));

/** What the source of a page's session did not tell, but what its host's
 * transcripts never do: the page's session is no file of the host's, so
 * what one of them may tell is the host's to say, not the session's. */
const pageLacks = (src: SessionSource) => {
  const reader = Object.hasOwn(READERS, src.host) ? READERS[src.host] : null;
  const known = reader ? (reader.mayCover ?? reader.covers(src)) : null;
  return lacksOnPage(src).filter((k) => !known || k.includes(".") || (known as readonly string[]).includes(k));
};

/** What a record not found says of a page that holds no call ids. */
const idsNote = (src: SessionSource) =>
  isPageSource(src) && readPage(src.folder).lacks.includes("ids")
    ? ": its page holds no call ids, and names each call call-N, or by its time and tool"
    : "";

/** How an operation reads sources into its own state: with what it wants
 * of them, or, for those that hold nothing of the time asked for, only what
 * places the records. */
export type ReadInto = (sources: SessionSource[], wanted: boolean) => Read;

/** A session read, with a transcript of its own and a first record. */
export type Found = Session & { source: SessionSource; start: number };

/** The sessions of a scope, read: what it names, every session read by
 * id, those in it whatever their time, and those of its transcripts that
 * could not be read, with why. */
export interface InScope {
  scope: ScopeName;
  lacks?: string[];
  warnings?: string[];
  known: Map<string, Session>;
  sessions: Found[];
  failed: { source: SessionSource; error: string }[];
  note?: string;
  /** Each session's fields as the filter read them, where one was given. */
  facets?: (s: Found) => Facets | undefined;
}

/**
 * Reads a scope's sources, each once, and tells which sessions are in it.
 * The folder is chosen from the sessions that started there, whatever their
 * time: from `cwd` up, the first folder with some, below the home folder.
 * In the home folder or above it, only those started in that very folder.
 * A transcript last changed before `since` holds nothing from then on, and
 * is read only where it says whether a folder has sessions.
 */
export function scoped(scope: Scope, read: ReadInto, found = discover(scope), plugins: Plugin[] = []): InScope {
  const got = unfiltered(scope, read, found);
  // Where a read skipped lines, a session whose last record read is before
  // the window may still have one in it.
  if (scope.since !== undefined) {
    const since = scope.since;
    settleEnds(got.sessions, (s) => (s.end ?? -Infinity) < since);
  }
  return scope.filter === undefined
    ? got
    : passing(got, scope, scope.filter, plugins.length ? plugins : [...(scope.reads?.plugins ?? [])]);
}

/** The sessions of a scope that pass a filter, as a page of the scope would
 * show them: active in the time asked for, their fields read from the
 * sessions' part of the page's data, the page's own with `--page`, else
 * what the build makes of them, their tools named by these plugins. A
 * filter of the fields known from where a session is found reads no
 * transcript. An ArgumentError for a filter that does not read. */
function passing(got: InScope, scope: Scope, text: string, plugins: Plugin[]): InScope {
  const filter = filterArg(text) && parseFilter(text);
  if (!filter) return got;
  const active = got.sessions.filter((s) => inWindow(s, scope));
  const readsForges =
    scope.page === undefined && [...fieldsOf(filter)].some((name) => ["repo", "commits", "prs"].includes(name));
  const data =
    scope.page === undefined && needsNoTranscript(filter)
      ? knownData(active)
      : scopeData(scope, new Set(active.map((s) => s.id)), {
          window: [scope.since ?? null, scope.until ?? null],
          plugins,
          ...(readsForges && { forges: {} }),
        });
  const of = facetsBy(data);
  return {
    ...got,
    // A filter that needs no transcript read no outcome.
    ...((scope.page !== undefined || !needsNoTranscript(filter)) && { facets: of }),
    scope: { ...got.scope, filter: text },
    sessions: active.filter((s) => {
      const f = of(s);
      return f !== undefined && passes(filter, f);
    }),
  };
}

/** The data of the sessions `ids` of a scope, as a page of them holds it:
 * the page's own with `--page`, else what the build makes of them in
 * `window`, their tools named by `plugins`. With `forges`, the person's
 * commits and pull requests too, asked as these options of the build's
 * say; with `effort`, what each pull request took; `quiet`, without a word
 * on the terminal. */
export function scopeData(
  o: Scope,
  ids: Set<string>,
  {
    window,
    plugins,
    forges,
    effort = false,
    quiet = false,
  }: {
    window: readonly [number | null, number | null];
    plugins: Plugin[];
    forges?: Pick<ForgesTaken, "window" | "cwds" | "allRepos">;
    effort?: boolean;
    quiet?: boolean;
  },
): FilterData & Partial<Pick<PageData, "built" | "span">> {
  if (o.page !== undefined) return readPage(o.page).data;
  const build = () => {
    const dir = o.cwd ?? process.cwd();
    const github = forges ? githubUser() : null;
    const page = { sessions: ids, window, id: "", ...(github && { github }) };
    return sessionsData(
      ids,
      [...window],
      plugins,
      forges && {
        session: false,
        page,
        since: "",
        me: authorPattern({}, dir, true),
        plugins,
        ghUser: page.github,
        gitlabHost: undefined,
        github: true,
        refresh: false,
        dir,
        ...forges,
      },
      effort,
      o.records,
      o.reads?.checks,
    );
  };
  return quiet ? quietly(build) : build();
}

/** Each session's fields, as a filter reads them, from a page's data. */
function facetsBy(data: FilterData): (s: Found) => Facets | undefined {
  const facets = new Map<string, Facets>();
  const facetList = facetsOf(data);
  data.sessions.forEach((s, i) => {
    const host = s.host ?? "claude";
    facets.set(`${host}:${s.id}`, facetList[i]);
    if (s.uid) facets.set(`${host}:${s.uid}`, facetList[i]);
  });
  return (s) => facets.get(`${s.host}:${s.id}`) ?? facets.get(`${s.host}:${shortId(s.host, s.id)}`);
}

/** A filter given, read: an ArgumentError for one that does not read. */
export function filterArg(text: string | undefined): string | undefined {
  try {
    if (text !== undefined) parseFilter(text);
  } catch (e) {
    if (e instanceof FilterError) throw new ArgumentError(e.message, "filter");
    throw e;
  }
  return text;
}

function unfiltered(scope: Scope, read: ReadInto, found: SessionSource[]): InScope {
  const known = new Map<string, Session>();
  const failed = new Map<string, string>();
  const done = new Set<string>();
  const recent = (s: SessionSource) => scope.since === undefined || s.updated >= scope.since;
  const readNew = (list: SessionSource[], old: boolean) => {
    const fresh = list.filter((s) => !done.has(s.locator) && (old || recent(s)));
    for (const s of fresh) done.add(s.locator);
    for (const wanted of [true, false]) {
      const part = fresh.filter((s) => recent(s) === wanted);
      if (!part.length) continue;
      const got = read(part, wanted);
      for (const [id, s] of got.sessions) {
        const had = known.get(id);
        if (!had || (had.source === null && s.source !== null)) known.set(id, s);
      }
      for (const [loc, e] of got.failed) failed.set(loc, e);
    }
  };
  const inScope = (list: SessionSource[], keep: (s: Session) => boolean, named: InScope["scope"]): InScope => {
    const ids = new Set(list.map((s) => s.id));
    return {
      scope: named,
      known,
      sessions: [...known.values()].filter(
        (s): s is Found => s.source !== null && s.start !== null && ids.has(s.id) && keep(s),
      ),
      failed: list.flatMap((source) => {
        const at = copiesOf(source).find((c) => failed.has(c.locator));
        return at ? [{ source, error: failed.get(at.locator)! }] : [];
      }),
    };
  };
  if (scope.page !== undefined || scope.records !== undefined) {
    // A page's sessions, or those of records files, are the scope: a project
    // or a session narrows it, and the folder plays no part, as a page holds
    // none, and the files' are another machine's.
    const page = scope.page === undefined ? null : readPage(scope.page);
    const name = scope.project === undefined ? null : strip(scope.project).toLowerCase();
    const list =
      scope.session !== undefined
        ? [findSource(found, parseRef(scope.session), scope.session, false)]
        : found.filter((s) => name === null || readerOf(s).mayBelongTo(s, name));
    readNew(list, false);
    const named: ScopeName = {
      ...(page ? { page: page.file } : { records: scope.records! }),
      ...(scope.session !== undefined && { session: refOf(list[0].host, list[0].id) }),
      ...(scope.project !== undefined && { project: scope.project }),
    };
    const lacks = page ? [...page.lacks, ...lacksCounted(list.map(pageLacks))] : lacksOfAll(list);
    const warnings = page ? page.warnings : recordsWarnings(scope.records!, list);
    return {
      ...inScope(list, (s) => name === null || s.project.toLowerCase() === name, named),
      ...(lacks.length && { lacks }),
      ...(warnings?.length && { warnings }),
    };
  }
  if (scope.session !== undefined) {
    const src = findSource(found, parseRef(scope.session), scope.session);
    readNew([src], false);
    return inScope([src], (s) => s.id === src.id, { session: refOf(src.host, src.id) });
  }
  if (scope.all) {
    readNew(found, false);
    return inScope(found, () => true, { all: true });
  }
  if (scope.project !== undefined) {
    const name = strip(scope.project).toLowerCase();
    const maybe = found.filter((s) => readerOf(s).mayBelongTo(s, name));
    readNew(maybe, false);
    // A session the host moved to another folder is its project's too: the
    // others' first records say whose they are, and where they do not, a
    // read of their own. One last written before the window is in none.
    const others = found.filter(
      (s) => !done.has(s.locator) && (scope.since === undefined || s.updated >= scope.since - 1),
    );
    const told = new Map(others.map((s) => [s, readerOf(s).projectOf(s)]));
    const untold = others.filter((s) => told.get(s) === null);
    const peek = untold.length ? read(untold, false) : null;
    const moved = others.filter((s) => (told.get(s) ?? peek?.sessions.get(s.id)?.project ?? "").toLowerCase() === name);
    readNew(moved, false);
    return inScope([...maybe, ...moved], (s) => s.project.toLowerCase() === name, { project: scope.project });
  }
  const start = path.resolve(scope.cwd ?? process.cwd());
  const home = path.resolve(os.homedir());
  const high = (dir: string) =>
    dir === home || path.dirname(dir) === dir || home.startsWith(dir.endsWith(path.sep) ? dir : dir + path.sep);
  for (let dir = start; ;) {
    const top = high(dir);
    const keep = top ? (s: Session) => s.cwd === dir : (s: Session) => under(s.cwd, dir);
    const here = found.filter((s) => readerOf(s).mayHaveStartedIn(s, dir));
    readNew(here, false);
    let got = inScope(here, keep, { dir });
    if (!got.sessions.length && here.some((s) => !done.has(s.locator))) {
      // None in the time asked for: whether any started here at all says
      // whether to look higher.
      readNew(here, true);
      got = inScope(here, keep, { dir });
    }
    const up = path.dirname(dir);
    if (got.sessions.length || top || high(up))
      return got.sessions.length
        ? got
        : {
            ...inScope([], () => false, { dir: start }),
            note: `no session started in ${start}${top ? "" : " or under it"}: --all looks in every session on this machine`,
          };
    dir = up;
  }
}

/** When a session was last active: its last record with a time, where a
 * read saw every record; else its transcript's last change where later, as
 * a read of its prompts alone leaves its agent's last answer unread. A host
 * may add lines with no time long after, as a title. */
function lastActive(s: Session | null, src: SessionSource | null = s?.source ?? null): number {
  const known = s ? sureEnd.get(s) : undefined;
  if (known !== undefined) return known;
  if (s && s.end !== null && readWhole.has(s)) return s.end;
  return Math.max(s?.end ?? 0, src?.updated ?? 0);
}

/** The last record with a time of sessions read in part, as a read of
 * every record found it. */
const sureEnd = new WeakMap<Session, number>();

/** Finds when the sessions `need` asks of ended, of those a read that
 * skipped lines left unsure: their transcripts changed after the last record
 * read. Reads them whole, as the store keeps them: each from where `whole`
 * says it is, with all its subagents. */
function settleEnds(
  sessions: readonly Session[],
  need: (s: Session) => boolean,
  whole: (s: Session) => SessionSource = (s) => s.source!,
): void {
  const unsure = sessions.filter(
    (s) =>
      s.source !== null &&
      !readWhole.has(s) &&
      !sureEnd.has(s) &&
      (s.end === null || s.source.updated > s.end) &&
      need(s),
  );
  if (!unsure.length) return;
  const read = readAll(unsure.map(whole), null, () => false, { lean: true }).sessions;
  for (const s of unsure) {
    const end = read.get(s.id)?.end;
    if (end !== null && end !== undefined) sureEnd.set(s, end);
  }
}

/** Whether a session was active in the time asked for. */
export const inWindow = (s: Found, o: Scope) =>
  (o.until === undefined || s.start < o.until) && (o.since === undefined || lastActive(s) >= o.since);

/** The session asking, by its id, among those read. */
export function currentOf(o: Scope, sessions: Found[]): Found | undefined {
  if (!o.current) return undefined;
  const id = o.current.includes(":") ? parseRef(o.current).session : o.current;
  return sessions.find((s) => s.id === id);
}

/** The scope as an answer names it. */
export function scopeAnswer(got: InScope, sessions: number, current: Found | undefined): ScopeAnswer {
  const homes = "page" in got.scope || "records" in got.scope ? null : homesChosen();
  return {
    ...got.scope,
    sessions,
    ...(current && { current: refOf(current.host, current.id) }),
    ...(got.note && { note: got.note }),
    ...(homes && { homes }),
    ...(got.lacks && { lacks: got.lacks }),
    ...(got.warnings && { warnings: got.warnings }),
  };
}

/** The scope as a command's answer names it: the sessions active in the
 * time asked for, and the session asking where it is one of them. */
export const scopeOf = (got: InScope, o: Scope): ScopeAnswer =>
  scopeAnswer(got, got.sessions.filter((s) => inWindow(s, o)).length, currentOf(o, got.sessions));

/** How many sessions of a scope have a transcript that could not be read,
 * where some have, as an answer gives it. */
export function unreadableOf(got: InScope): { unreadable?: number } {
  const unreadable = new Set(got.failed.map((f) => f.source.id)).size;
  return unreadable ? { unreadable } : {};
}

/** What `work` answers, or the Missing that a NotFound it throws says. */
export function orMissing<T>(work: () => T): T | Missing {
  try {
    return work();
  } catch (e) {
    if (e instanceof NotFound) return e.missing;
    throw e;
  }
}

// --- What a command reads ---------------------------------------------------

/** Whether a time is in the time asked for, `since` on and before `until`;
 * no time is. */
export const inTimeOf =
  (o: { since?: number; until?: number }) =>
  (t: number | null): t is number =>
    t !== null && (o.since === undefined || t >= o.since) && (o.until === undefined || t < o.until);

/** The records of a read that are not copies, or that stand for an original
 * no longer on this machine, each with the session whose transcript holds
 * it, which says whether it is in the scope. */
export function originals(present: Set<string>, holderOf: Map<string, string>) {
  return (r: SourceRecord): string | null => {
    if (!r.copied) return r.session;
    return present.has(r.session) ? null : (holderOf.get(r.locator) ?? r.session);
  };
}

/** Where each transcript is, by the session it is of. */
export function holders(found: readonly SessionSource[]) {
  const holderOf = new Map<string, string>();
  for (const s of found) for (const loc of locatorsOf(s)) holderOf.set(loc, s.id);
  return holderOf;
}

/** What a command reads the sessions `found` with: each one's host, by its
 * id, and the session each record is of, as `originals` tells it. */
export function readingOf(found: readonly SessionSource[]) {
  return {
    hostOf: new Map(found.map((s) => [s.id, s.host])),
    original: originals(new Set(found.map((s) => s.id)), holders(found)),
  };
}

/** The asking session's current turn, the question itself, which the
 * answers leave out: `see` each turn as it is read, then `asks` says
 * whether a record of a session, by its holder, at a time is in it. */
export function currentTurn(o: Scope) {
  const id = o.current ? (o.current.includes(":") ? parseRef(o.current).session : o.current) : null;
  let from = Infinity;
  return {
    see(r: SourceRecord) {
      if (id !== null && r.type === "turn" && r.session === id && r.agent === "" && !r.copied && r.t !== null)
        from = from === Infinity ? r.t : Math.max(from, r.t);
    },
    asks: (holder: string, t: number) => holder === id && t >= from,
  };
}

/** Each session's first prompt, the person's own words, which titles it
 * where it has no title: from its own transcript, else from a fork's
 * copies. Every operation titles a session with it. */
export class Firsts {
  private own = new Map<string, string>();
  private copied = new Map<string, string>();

  add = (r: SourceRecord) => {
    if (r.type !== "message" || r.role !== "user" || r.agent !== "" || r.kind !== "human") return;
    const m = r.copied ? this.copied : this.own;
    if (!m.has(r.session)) m.set(r.session, r.text);
  };

  /** A session's title: its own, its agent's name, else its first prompt,
   * blanked whole, then cut. */
  title(s: Session | undefined, id: string, redact: Redactor): string {
    const text = firstText(s?.title, s?.name, this.own.get(id) ?? this.copied.get(id), s?.copiedTitle);
    return cut(oneLine(redact(text)), 80);
  }
}

// --- search -----------------------------------------------------------------

/** What search takes: the words, whose words and of what kind, how many
 * hits at most, and where. */
export interface SearchOptions extends Scope {
  query?: string;
  who?: readonly string[];
  kinds?: readonly string[];
  limit?: number;
}

/** A message that matched, or a tool's result, with its reference. */
export interface Hit {
  ref: string;
  t: string;
  who: Who;
  kind: string;
  /** The subagent that wrote it, or was told it, by its id. */
  subagent?: string;
  /** The tool whose result it is. */
  tool?: string;
  /** The fork whose copy was read, where the session that wrote it is gone. */
  copy?: string;
  excerpt: string;
}

/** What search answers: where it looked, each hit's session once, by its
 * reference, which starts each hit's, the hits newest first, and how many
 * more matched past the limit. */
export interface SearchAnswer {
  scope: ScopeAnswer;
  sessions: Record<string, { project: string; title: string }>;
  hits: Hit[];
  more: number;
  /** Transcripts that could not be read. */
  unreadable?: number;
}

/** What a command lists of a record: its host, the session and agent that
 * wrote it, its id and turn, where they are known, and when. */
export interface RecordPlace {
  host: HostName;
  session: string;
  agent: string;
  id: string | null;
  turn: string | null;
  t: number;
}

/** A hit before it is printed: its whole text, as read. */
interface Match extends RecordPlace {
  /** The session whose transcript it was read from, which differs from its
   * own for a copy. */
  holder: string;
  who: Who;
  kind: string;
  call: string | null;
  /** The tool whose result it is. */
  tool: string | null;
  locator: string;
  text: string;
}

/** The messages of the scope that hold every word of `query`, newest first:
 * the person's and the agent's unless `who` or `kinds` say otherwise. A
 * record a fork copied is its parent's, and a hit of the fork's only where
 * the parent's transcript is gone. The current turn of the session asking
 * is left out. */
export function search(o: SearchOptions): SearchAnswer | Missing {
  const terms = parseQuery(o.query ?? "");
  if (!terms.length && !names(o.who ?? []).length && !names(o.kinds ?? []).length)
    throw new BuildError("search takes words to look for, who or kind");
  const keepPairs = whoAndKinds(o.who, o.kinds);
  const limit = o.limit ?? 10;
  const words = lineFilter(terms);
  const tools = [...keepPairs].some((p) => p.startsWith("tool:"));
  // A response holds the agents' words, and the host's in their place.
  const responses = [...keepPairs].some((p) => /^(?:agent|subagent):text$|^host:host$/.test(p));
  // A host may write a call's result in a response, as Codex does a call its
  // exec tool made, which the reader's reading of its bytes tells.
  const wanted = (reader: SourceReader) => (line: Buffer, holds: LineHolds) =>
    (holds === "result"
      ? tools
      : holds === "response" && (responses || (tools && reader.lineCalls(line, holds).results.length > 0))) &&
    words(line);
  const inTime = inTimeOf(o);
  const found = discover(o);
  const { hostOf, original } = readingOf(found);
  const currentId = o.current ? (o.current.includes(":") ? parseRef(o.current).session : o.current) : null;
  // Each session's newest hits, `limit` at most but the asking session's,
  // whose current turn is known only once read; and how many matched.
  const best = new Map<string, Match[]>();
  const counts = new Map<string, number>();
  const add = (m: Match) => {
    let list = best.get(m.holder);
    if (!list) best.set(m.holder, (list = []));
    list.push(m);
    if (m.holder !== currentId && list.length > 2 * limit + 8) {
      list.sort((a, b) => b.t - a.t);
      list.length = limit;
    }
    counts.set(m.holder, (counts.get(m.holder) ?? 0) + 1);
  };
  // A record a session wrote twice, as one that writes its history again
  // does, or two forks copied, is a hit once.
  const seen = new Set<string>();
  const once = (r: SourceRecord, id: string | null) => {
    if (id === null) return true;
    const key = `${r.session}\0${r.agent}\0${id}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  };
  const firsts = new Firsts();
  // When the asking session's current turn started. Where no turn of it is
  // read, all its hits are left out, which `currentTurn` would keep.
  let askedFrom = -Infinity;
  const onRecord = (r: SourceRecord) => {
    firsts.add(r);
    if (r.type === "turn") {
      if (r.session === currentId && r.agent === "" && !r.copied && r.t !== null) askedFrom = Math.max(askedFrom, r.t);
      return;
    }
    // The original is read where it is; a copy stands for it where gone.
    const holder = original(r);
    if (holder === null) return;
    const base = {
      host: hostOf.get(holder) ?? "claude",
      session: r.session,
      holder,
      agent: r.agent,
      locator: r.locator,
    };
    if (r.type === "message") {
      const who = whoOf(r);
      if (!keepPairs.has(`${who}:${r.kind}`) || !inTime(r.t) || !matchesAll(terms, r.text) || !once(r, r.id)) return;
      add({ ...base, t: r.t, id: r.id, turn: r.turn, who, kind: r.kind, call: null, tool: null, text: r.text });
    } else if (r.type === "result" && tools) {
      const kind = r.outcome === "error" ? "error" : "result";
      if (!keepPairs.has(`tool:${kind}`) || !inTime(r.t)) return;
      const text = textOf(r.content);
      if (!matchesAll(terms, text) || !once(r, r.call)) return;
      add({ ...base, t: r.t, id: r.call, turn: r.turn, who: "tool", kind, call: r.call, tool: r.tool, text });
    }
  };
  return orMissing(() => {
    const byReader = new Map<SourceReader, ReturnType<typeof wanted>>();
    const partOfReader = new Map<string, ReturnType<typeof wanted>>();
    for (const s of found) {
      const reader = readerOf(s);
      if (!byReader.has(reader)) byReader.set(reader, wanted(reader));
      for (const loc of locatorsOf(s)) partOfReader.set(loc, byReader.get(reader)!);
    }
    const got = scoped(
      o,
      (sources, want) =>
        readAll(sources, onRecord, want ? (loc) => partOfReader.get(loc) ?? wanted(READERS.claude) : () => false),
      found,
    );
    const ids = new Set(got.sessions.map((s) => s.id));
    // The asking session's current turn is the question itself.
    const kept = (m: Match) => !(m.holder === currentId && m.t >= askedFrom);
    const lists = [...ids].map((id) => (best.get(id) ?? []).filter(kept));
    const all = lists.flat().sort((a, b) => b.t - a.t);
    const total = [...ids].reduce((n, id, i) => n + (id === currentId ? lists[i].length : (counts.get(id) ?? 0)), 0);
    const top = all.slice(0, limit);
    const redact = secretsRedactor();
    const sessions: SearchAnswer["sessions"] = {};
    const hits = top.map((m): Hit => {
      const key = refOf(m.host, m.session);
      if (!Object.hasOwn(sessions, key)) {
        const s = got.known.get(m.session);
        const project = s?.project || got.known.get(m.holder)?.project || "";
        sessions[key] = { project, title: firsts.title(s, m.session, redact) };
      }
      return {
        ref: refOf(m.host, m.session, m.agent, partOf(m.id, m.turn)),
        t: stamp(m.t),
        who: m.who,
        kind: m.kind,
        ...(m.agent && { subagent: m.agent }),
        ...(m.tool && { tool: m.tool }),
        ...(m.holder !== m.session && { copy: refOf(m.host, m.holder) }),
        excerpt: excerpt(redact(m.text), terms),
      };
    });
    return { scope: scopeOf(got, o), sessions, hits, more: total - hits.length, ...unreadableOf(got) };
  });
}

// --- sessions ---------------------------------------------------------------

/** A session as sessions lists it. */
export interface SessionLine {
  ref: string;
  project: string;
  title: string;
  start: string;
  /** Its last activity: its last record, or its transcript's last change. */
  end: string;
  /** Its turns: the prompts that opened them. */
  turns: number;
  /** How many subagents it ran, each a transcript of its own. */
  subagents?: number;
  /** How many transcripts hold its history, where several of the homes read
   * do: what they share is counted once. */
  copies?: number;
  /** The session it was forked from. */
  fork?: string;
  /** Why a part of its history that is here cannot be read, as of a thread
   * whose later rollout cannot be. */
  unreadable?: string;
  /** What came of its work: see OUTCOMES. */
  outcome?: Outcome;
}

/** A session whose transcript is here and cannot be read: why, and when it
 * last changed. */
export interface UnreadableLine {
  ref: string;
  end: string;
  unreadable: string;
}

/** What sessions answers: where it looked, the sessions the last active
 * first, and how many more past the limit; of a report, its evidence: its
 * own facts and what tools said of the machine, a log cut to its ends. */
export interface SessionsAnswer {
  scope: ScopeAnswer;
  sessions: (SessionLine | UnreadableLine)[];
  more: number;
  evidence?: { source?: string; title: string; facts?: [string, string][]; text?: string }[];
}

// How much of a report's log sessions answers: its first and last characters.
const LOG_CHARS = 2000;

/** The scope's sessions, the last active first: what reading only their
 * prompts and titles tells. */
export function sessions(o: Scope & { limit?: number }): SessionsAnswer | Missing {
  const limit = o.limit ?? 20;
  const turns = new Map<string, number>();
  const firsts = new Firsts();
  // A turn a session wrote twice counts once.
  const seen = new Set<string>();
  const onRecord = (r: SourceRecord) => {
    firsts.add(r);
    if (r.copied || r.agent !== "" || r.type !== "turn" || seen.has(`${r.session}\0${r.id}`)) return;
    seen.add(`${r.session}\0${r.id}`);
    turns.set(r.session, (turns.get(r.session) ?? 0) + 1);
  };
  return orMissing(() => {
    const got = scoped(o, (sources) => readAll(sources, onRecord, () => false, { lean: true }));
    const foundBy = new Map<string, Found>();
    const inWin = got.sessions.filter((s) => inWindow(s, o));
    const redact = secretsRedactor();
    const lines: { at: number; line: SessionLine | UnreadableLine }[] = inWin.map((s) => ({
      at: lastActive(s),
      line: {
        ref: refOf(s.host, s.id),
        project: s.project,
        title: firsts.title(s, s.id, redact),
        start: stamp(s.start),
        end: stamp(lastActive(s)),
        turns: turns.get(s.id) ?? 0,
        ...(s.source.subagents.length && { subagents: s.source.subagents.length }),
        ...(s.source.copies && { copies: s.source.copies.length }),
        ...(s.fork && { fork: refOf(s.host, s.fork.session) }),
      },
    }));
    for (const s of inWin) foundBy.set(refOf(s.host, s.id), s);
    const byRef = new Map(lines.map((x) => [x.line.ref, x.line as SessionLine]));
    for (const { source, error } of got.failed) {
      const ref = refOf(source.host, source.id);
      const read = byRef.get(ref);
      if (read) read.unreadable = error;
      else if (o.since === undefined || source.updated >= o.since)
        lines.push({ at: source.updated, line: { ref, end: stamp(source.updated), unreadable: error } });
    }
    lines.sort((a, b) => b.at - a.at);
    const list = lines.slice(0, limit).map((x) => x.line);
    outcomesOf(list, foundBy, o, got.facets);
    const evidence = o.page ? readPage(o.page).data.evidence : undefined;
    return {
      scope: scopeAnswer(got, inWin.length, currentOf(o, got.sessions)),
      sessions: list,
      more: lines.length - list.length,
      ...(evidence?.length && {
        evidence: evidence.map((x) => ({
          ...(x.source && { source: x.source }),
          title: x.title,
          ...(x.facts && { facts: redact.deep(x.facts) }),
          ...(x.text !== undefined && { text: redact(clipEnds(x.text, LOG_CHARS)) }),
        })),
      }),
    };
  });
}

/** Each listed session's outcome, as `--filter outcome:` reads it: from
 * the page's data, else from what a page of them in the window asked for
 * would hold. */
function outcomesOf(
  list: (SessionLine | UnreadableLine)[],
  foundBy: Map<string, Found>,
  o: Scope,
  filtered?: (s: Found) => Facets | undefined,
): void {
  const listed = list.flatMap((l) => foundBy.get(l.ref) ?? []);
  if (!listed.length) return;
  // Where a filter read the sessions, its fields: the outcome it kept them by.
  const of =
    filtered ??
    facetsBy(
      scopeData(o, new Set(listed.map((s) => s.id)), {
        window: [o.since ?? null, o.until ?? null],
        plugins: [...(o.reads?.plugins ?? [])],
      }),
    );
  for (const l of list) {
    const s = foundBy.get(l.ref),
      outcome = s && of(s)?.outcome;
    if (typeof outcome === "string" && !("unreadable" in l && l.unreadable))
      (l as SessionLine).outcome = outcome as Outcome;
  }
}

// --- Finding what a reference names -----------------------------------------

type TurnPart = MessageRecord | CallRecord | ResultRecord | ToolsRecord;

/** The records of the turn that holds a record of a given id, as they are
 * read: each (session, agent)'s current turn is kept until the next opens,
 * and the one holding the record is kept whole. With no id, the record is
 * the prompt that opens `agent`'s first turn. */
/** Where a record is: its transcript and line. A turn opens where its
 * record is, and the message there is its prompt. */
const placeOf = (r: SourceRecord) => `${r.locator}\0${r.line}`;

/** Whether a message is what a subagent was told: its records are in the
 * turn of the call that started it, and each task it is given is shown as a
 * turn of its own. A forked subagent's first task has no id: it is named by
 * the subagent. */
const isTold = (r: MessageRecord) => r.agent !== "" && r.role === "user" && r.kind === "task";
const isTask = (r: MessageRecord) => isTold(r) && r.id !== null;
/** Whether a message is a prompt: the person's words, a command, a shell
 * line, another session's message or a notification, which the host may
 * write after a summary or context it gives the same turn. */
const PROMPTS: ReadonlySet<string> = new Set(["human", "command", "shell", "peer", "notification"]);
export const isPrompt = (r: MessageRecord) => r.role === "user" && PROMPTS.has(r.kind);
/** Whether a message opens its group, the one the group has given: a
 * subagent's task; a session's prompt, else the message where its turn
 * opens, as a copied turn has no turn record and no place. */
function opens(r: MessageRecord, group: Group): boolean {
  if (r.agent) return group.opener === null && isTask(r);
  if (isPrompt(r)) return group.opener === null || !isPrompt(group.opener);
  return group.opener === null && group.opensAt === placeOf(r);
}

/** A turn's records, as read, and the message that opened it. */
interface Group {
  records: TurnPart[];
  opener: MessageRecord | null;
  opensAt: string | null;
}

const isPartOfTurn = (r: SourceRecord): r is MessageRecord | CallRecord | ResultRecord =>
  r.type === "message" || r.type === "call" || r.type === "result";

class TurnOf {
  readonly id: string | null;
  readonly agent: string;
  /** The record found, the turn it is in, the turn's records, and the
   * message that opened it: a session's prompt, or a subagent's task. */
  turn: string | null = null;
  records: TurnPart[] = [];
  private found: TurnPart | null = null;
  private byTurn = false;
  private group: Group | null = null;
  get opener(): MessageRecord | null {
    return this.group?.opener ?? null;
  }
  /** A turn named by its id stands for its opener, once read. */
  get target(): TurnPart | null {
    return this.byTurn ? (this.opener ?? this.found) : this.found;
  }
  /** The turns of `agent` read, its own, each once. */
  turns = 0;
  private turnIds = new Set<string>();
  /** Each turn's records by session, agent, copy or not, and turn; a
   * subagent's by its task. */
  private groups = new Map<string, Group>();
  private tasks = new Map<string, number>();
  /** The turns the reference names, by their own id. */
  private named = new Set<string>();
  readonly starts = new StartsRead();

  constructor(id: string | null, agent = "") {
    this.id = id;
    this.agent = agent;
  }

  /** Whether a record is the one looked for: a message by its id, a call by
   * its own, and a result by its call's where the call was not read; with
   * no id, a subagent's first task. */
  private isTarget(r: TurnPart): boolean {
    if (this.id === null) return r.type === "message" && r.agent === this.agent && !r.copied && isTold(r);
    return r.type === "result" ? r.call === this.id : r.id === this.id;
  }

  private count(id: string) {
    if (this.turnIds.has(id)) return;
    this.turnIds.add(id);
    this.turns += 1;
  }

  add = (r: SourceRecord) => {
    const key = `${r.session}\0${r.agent}\0${r.copied ? 1 : 0}`;
    if (r.type === "turn") {
      if (r.agent === this.agent && !r.copied) this.count(r.id);
      const g = `${key}\0${r.id}`;
      if (this.found || this.groups.has(g)) return;
      this.groups.set(g, { records: [], opener: null, opensAt: placeOf(r) });
      if (r.id === this.id) this.named.add(g);
      return;
    }
    this.starts.see(r);
    // What the host tells of its tools is in the turn only where asked for.
    if (!isPartOfTurn(r) && !(r.type === "tools" && this.id !== null && r.id === this.id)) return;
    const task = r.type === "message" && isTold(r);
    if (task) {
      if (r.agent === this.agent && !r.copied) this.count(r.id ?? "");
      this.tasks.set(key, (this.tasks.get(key) ?? 0) + 1);
    }
    const g = r.agent ? `${key}\0#${this.tasks.get(key) ?? 0}` : `${key}\0${r.turn}`;
    let group = this.groups.get(g);
    if (this.found) {
      // Only the target's turn is kept from here: a late record of it, as a
      // result answered after the next prompt, or its prompt after a
      // summary, joins it.
      if (group && group === this.group) {
        group.records.push(r);
        if (r.type === "message" && opens(r, group)) group.opener = r;
      }
      return;
    }
    if (!group) {
      this.groups.set(g, (group = { records: [], opener: null, opensAt: null }));
      // A copied turn has no turn record: its first record names it.
      if (r.copied && !r.agent && r.turn !== null && r.turn === this.id) this.named.add(g);
    }
    group.records.push(r);
    if (r.type === "message" && opens(r, group)) group.opener = r;
    // A call comes before its result, and is found first; a turn named by
    // its id is found at its first record.
    const byTurn = !this.isTarget(r) && this.named.has(g) && group.records.length === 1;
    if (byTurn || this.isTarget(r)) {
      this.found = r;
      this.byTurn = byTurn;
      this.turn = r.turn;
      this.records = group.records;
      this.group = group;
      for (const [k, other] of this.groups) if (other !== group) this.groups.delete(k);
    }
  };

  /** A call's seconds until its result, where it is read, and either side
   * of its start, where its host noted one. */
  took(call: CallRecord, end: ResultRecord | undefined): Partial<Pick<Item, "secs" | "beforeStart" | "afterStart">> {
    const { t } = call,
      at = end?.t ?? null;
    if (t === null) return {};
    return {
      ...(at !== null && { secs: tenth(at - t) }),
      ...shownSplit(this.starts.of({ ...call, tool: call.name, end: at })),
    };
  }

  reset() {
    this.starts.clear();
    this.found = null;
    this.byTurn = false;
    this.turn = null;
    this.records = [];
    this.group = null;
    this.turns = 0;
    this.turnIds.clear();
    this.groups.clear();
    this.tasks.clear();
    this.named.clear();
  }
}

/** What a session's own records say: its turns, each with its prompt, by
 * the turn's own id; or a subagent's tasks, by their ids. */
class Outline {
  readonly session: string;
  readonly agent: string;
  /** Each with the message that opens it, by its id, where it has one. */
  turns: { id: string; t: number; kind: string; text: string; said?: string }[] = [];
  /** A session's prompts a person sent, the queued ones too, each once. */
  sent = new Map<string, number>();
  /** The prompts' numbers the source holds, by id, else time. */
  held = new Map<string, number>();
  /** The prompts in `sent` that have an id, which a reference can end with. */
  named = new Set<string>();
  private opensAt = new Map<string, number>();
  private byId = new Map<string, number>();

  constructor(session: string, agent = "") {
    this.session = session;
    this.agent = agent;
  }

  add = (r: SourceRecord) => {
    if (r.copied || r.session !== this.session || r.agent !== this.agent) return;
    // A turn a session wrote twice is one.
    const has = (id: string) => this.turns.some((x) => x.id === id);
    if (r.type === "turn") {
      if (this.agent || r.t === null || has(r.id)) return;
      this.opensAt.set(placeOf(r), this.turns.length);
      this.byId.set(r.id, this.turns.length);
      this.turns.push({ id: r.id, t: r.t, kind: "", text: "" });
      return;
    }
    if (r.type !== "message") return;
    const key = this.agent ? null : personPrompt(r);
    if (key !== null && !this.sent.has(key)) {
      this.sent.set(key, r.t!);
      if (r.id) this.named.add(key);
      if (r.n !== undefined) this.held.set(key, r.n);
    }
    if (this.agent) {
      if (isTold(r) && r.t !== null && !has(r.id ?? ""))
        this.turns.push({ id: r.id ?? "", t: r.t, kind: r.kind, text: r.text });
      return;
    }
    // Its prompt, else the message where it opens: a summary or context
    // the host gave the turn before it.
    const i = this.opensAt.get(placeOf(r)),
      j = r.turn === null ? undefined : this.byId.get(r.turn);
    const opened = { kind: r.kind, text: r.text, ...(r.id && { said: r.id }) };
    if (j !== undefined && isPrompt(r) && !PROMPTS.has(this.turns[j].kind)) Object.assign(this.turns[j], opened);
    else if (i !== undefined && this.turns[i].kind === "") Object.assign(this.turns[i], opened);
  };
}

/** The prompts an outline numbers, by id, else time, as the page numbers
 * them: a session's prompts a person sent, the queued ones too, or a
 * subagent's prompts, each, from 1 in time order; from the number the source
 * holds where it holds one, as a page cut to a window does. */
function promptNumbers(o: Outline): Map<string, number> {
  const sent: [string, number][] = o.agent ? o.turns.map((x) => [x.id, x.t]) : [...o.sent];
  return numbered(sent.map(([id, t]) => [id, t, o.held.get(id)]));
}

/** Prompts' numbers, by their keys: each from 1 in time order, but where
 * a source holds a number, from that number on, as a page cut to a window
 * holds them. */
export function numbered(prompts: readonly (readonly [key: string, t: number, held?: number])[]): Map<string, number> {
  let last = 0;
  return new Map(
    [...prompts].sort((a, b) => a[1] - b[1]).map(([key, , held]) => [key, (last = Math.max(held ?? 0, last + 1))]),
  );
}

/** The transcripts of `host` among `files` whose bytes hold one of
 * `needles`, read without parsing them: a transcript that holds a record
 * holds its id as written. */
export function holding(files: string[], needles: string[], host: HostName = "claude"): string[] {
  // A page's are its records, which hold the ids as read.
  if (files.some(isPageLocator)) return pageHolding(files, needles);
  if (files.some((f) => recordsFileOf(f) !== null)) return recordsHolding(files, needles);
  const bufs = needles.map((n) => Buffer.from(n));
  const reader = READERS[host];
  if (reader.bytes)
    return files.filter((f) => {
      try {
        const b = reader.bytes!(f);
        return bufs.some((n) => b.includes(n));
      } catch {
        return false;
      }
    });
  const overlap = Math.max(0, ...bufs.map((b) => b.length - 1));
  const chunk = Buffer.allocUnsafe(8 << 20);
  return files.filter((f) => {
    let fd: number;
    try {
      fd = fs.openSync(f, "r");
    } catch {
      return false;
    }
    try {
      for (let kept = 0; ;) {
        const n = fs.readSync(fd, chunk, kept, chunk.length - kept, null);
        if (n === 0) return false;
        const view = chunk.subarray(0, kept + n);
        if (bufs.some((b) => view.includes(b))) return true;
        kept = Math.min(overlap, view.length);
        view.copy(chunk, 0, view.length - kept);
      }
    } finally {
      fs.closeSync(fd);
    }
  });
}

/** The transcripts of what a session is narrowed to, in each of its copies:
 * the subagent's, or its own. */
const wholeOf = (asked: SessionSource): string[] =>
  copiesOf(asked).flatMap((c) => (asked.subagents.length ? c.subagents.map((a) => a.locator) : [c.locator]));

/**
 * Reads a session, and one of its subagents' transcripts, handing the
 * records to `sink` and to `firsts`: the subagent's whole, or the session's
 * own where `full` and none is given, and of the others only what places the
 * rest. Answers what was read, and the transcripts not read, as `unreadOf`
 * tells them.
 */
function readSession(
  src: SessionSource,
  part: SubagentSource | null,
  sink: { add: (r: SourceRecord) => void },
  full: boolean,
  firsts: Firsts,
): Read & { unread: string[] } {
  const asked = narrowed(src, part);
  const whole = new Set(part || full ? wholeOf(asked) : []);
  const got = readAll(
    [asked],
    (r) => {
      firsts.add(r);
      sink.add(r);
    },
    (loc) => whole.has(loc),
  );
  return { ...got, unread: unreadOf(asked, part, got) };
}

/** The transcripts of a session narrowed to `part` that could not be read,
 * where another copy of each was, in another home; a NotFound where none was. */
function unreadOf(asked: SessionSource, part: SubagentSource | null, { failed }: Read): string[] {
  const copies = copiesOf(asked);
  const each = [copies.map((c) => c.locator)];
  if (part) each.push(copies.flatMap((c) => c.subagents.map((a) => a.locator)));
  const unread = each.flatMap((files) => {
    const shut = files.filter((f) => failed.has(f));
    if (shut.length && shut.length === files.length)
      throw new NotFound({
        ref: refOf(asked.host, asked.id, part?.id ?? ""),
        error: "unreadable",
        message: `the transcript of session ${asked.id}${part ? `'s subagent ${part.id}` : ""} is here and cannot be read: ${failed.get(shut[0])}`,
        files: shut,
      });
    return shut;
  });
  return [...new Set(unread)];
}

/** What a reference names, found: the session, its subagent where it names
 * one, and the record where it names one, with the turn it is in. */
interface Located {
  src: SessionSource;
  session: Session | undefined;
  part: SubagentSource | null;
  agent: string;
  turn: TurnOf | null;
  firsts: Firsts;
  /** The fork whose copy it was read from, where its own transcript is gone. */
  copy: SessionSource | null;
  /** The other transcripts of its session that hold the record too. */
  also?: string[];
  /** Those that could not be read. */
  unread?: string[];
}

/** Finds what a reference names, among this machine's sessions or a
 * place's, and reads the turn it is in where it names a record, or with
 * `firstTurn` a subagent; a NotFound says why it cannot. */
function locate(
  given: string,
  { firstTurn = false, depth = 0, ...place }: { firstTurn?: boolean; depth?: number } & Place = {},
): Located {
  const ref = parseRef(given);
  const found = discover(place);
  let src: SessionSource;
  try {
    src = findSource(found, ref, given, false);
  } catch (e) {
    if (e instanceof NotFound && e.missing.error === "absent") return fromCopies(found, ref, given);
    throw e;
  }
  if (ref.at) return locate(callNamed(src, ref, given), { depth: depth + 1, ...place });
  const [a, b] = ref.rest;
  const agentId = b !== undefined ? a : a !== undefined && isAgent(src, a) ? a : "";
  const written = b ?? (agentId ? "" : (a ?? ""));
  // A record the host names by another of its names too, by its own.
  const id = (written && readerOf(src).named?.(src, agentId, written)) || written;
  const part = src.subagents.find((s) => s.id === agentId) ?? null;
  if (agentId && !part && agentId !== "sidechain")
    throw new NotFound({ ref: given, error: "no-record", message: `session ${src.id} has no subagent ${agentId}` });
  const firsts = new Firsts();
  const numbered = /^#([1-9]\d*)$/.exec(id);
  if (numbered) {
    // A prompt by its number: the turn it opens, by its id.
    const o = new Outline(src.id, agentId);
    readSession(src, part, o, false, firsts);
    const numbers = [...promptNumbers(o)],
      n = +numbered[1],
      hit = numbers.find(([, k]) => k === n);
    if (!hit) {
      const all = numbers.map(([, k]) => k);
      throw new NotFound({
        ref: given,
        error: "no-record",
        message: `session ${src.id}${agentId ? `'s subagent ${agentId}` : ""} has no prompt ${n}: it has ${
          !all.length ? 0 : all[0] === 1 ? all.length : `prompts ${all[0]} to ${all.at(-1)}`
        }`,
      });
    }
    if (!agentId && !o.named.has(hit[0]))
      throw new NotFound({ ref: given, error: "no-record", message: `prompt ${n} of session ${src.id} has no id` });
    return locate(refOf(src.host, src.id, agentId, hit[0]), { firstTurn, depth: depth + 1, ...place });
  }
  if (!id && !(agentId && firstTurn))
    return { src, session: undefined, part, agent: agentId, turn: null, firsts, copy: null };
  const look: Looking = { given, ref, found, id, agentId, depth, place };
  return src.copies ? amongCopies(src, look) : recordIn(src, look);
}

/** What a reference asks for in a session, as `locate` read it. */
interface Looking {
  given: string;
  ref: ParsedRef;
  found: SessionSource[];
  id: string;
  agentId: string;
  depth: number;
  place: Place;
}

/** What of a record is its evidence: what was said or asked, and when; and
 * the answer of a call, null where its transcript holds none. */
function evidenceOf(turn: TurnOf): { asked: string; answered: string | null } {
  const t = turn.target!;
  const answer = (r: ResultRecord) => JSON.stringify([r.t, r.outcome, r.content]);
  if (t.type === "result") return { asked: "", answered: answer(t) };
  if (t.type === "message") return { asked: JSON.stringify([t.t, t.role, t.kind, t.text]), answered: null };
  if (t.type === "tools") return { asked: JSON.stringify([t.t, toolsText(t)]), answered: null };
  const res = turn.records.find((r): r is ResultRecord => r.type === "result" && r.call === t.id);
  return { asked: JSON.stringify([t.t, t.name, t.input]), answered: res ? answer(res) : null };
}

/** A record of a session that several transcripts hold: in the one that has
 * most of its turn, its answer first, where those that hold it agree; a
 * NotFound names them where they do not. */
function amongCopies(src: SessionSource, look: Looking): Located {
  const got: (Located & { turn: TurnOf })[] = [];
  const missing: NotFound[] = [];
  for (const c of copiesOf(src))
    try {
      if (isAgent(c, look.agentId) || !look.agentId) got.push(recordIn(c, look) as Located & { turn: TurnOf });
    } catch (e) {
      if (!(e instanceof NotFound)) throw e;
      missing.push(e);
    }
  const shut = missing.filter((e) => e.missing.error === "unreadable");
  // A copy without the subagent asked for was not read; whether it could be.
  const closed = copiesOf(src).flatMap((c) => (readable(c.locator) ? [] : [c.locator]));
  const unread = [...new Set([...shut.flatMap((e) => e.missing.files ?? []), ...closed])];
  if (!got.length) throw shut.length ? new NotFound({ ...shut[0].missing, files: unread }) : missing[0];
  const told = got.map((x) => evidenceOf(x.turn));
  const files = [...new Set(got.map((x) => x.turn.target!.locator))];
  const differ = (values: (string | null)[]) => new Set(values.filter((v) => v !== null)).size > 1;
  if (differ(told.map((x) => x.asked)) || differ(told.map((x) => x.answered)))
    throw new NotFound({
      ref: look.given,
      error: "ambiguous",
      message: `${files.length} transcripts of session ${src.id} are here, and they tell this record differently: read the home of one alone`,
      files,
    });
  const [best] = got
    .map((x, i) => ({ x, i }))
    .sort(
      (a, b) =>
        +(told[b.i].answered !== null) - +(told[a.i].answered !== null) ||
        b.x.turn.records.length - a.x.turn.records.length ||
        a.i - b.i,
    );
  // What the copies say of a start is told together, as calls tells it.
  for (const { turn } of got) if (turn !== best.x.turn) best.x.turn.starts.join(turn.starts);
  const also = files.filter((f) => f !== best.x.turn.target!.locator);
  return {
    ...best.x,
    ...(best.x.src.id === src.id && { src }),
    ...(also.length && { also }),
    ...(unread.length && { unread }),
  };
}

/** A record in one transcript of its session, or in a subagent's of it. */
function recordIn(src: SessionSource, { given, ref, found, id, agentId, depth, place }: Looking): Located {
  const part = src.subagents.find((s) => s.id === agentId) ?? null;
  const firsts = new Firsts();
  // An id as the host writes it, which a transcript that holds the record
  // holds as bytes: a session whose files, all read, hold none of it has no
  // record. One that cannot be read is read, to say so.
  const files = [src.locator, ...src.subagents.map((s) => s.locator)];
  if (/^[\w-]{8,}$/.test(id) && files.every(readable) && !holding(files, [id], src.host).length)
    throw new NotFound({
      ref: given,
      error: "no-record",
      message: `session ${src.id}${agentId ? `'s subagent ${agentId}` : ""} holds no ${ref.rest.length === 1 ? `record or subagent ${id}` : `record ${id}`}${idsNote(src)}`,
    });
  const turn = new TurnOf(id || null, agentId);
  let { sessions } = readSession(src, part, turn, true, firsts);
  let where = part;
  if (!turn.target && !agentId && src.subagents.length) {
    // A subagent's record named without its subagent.
    const files = holding(
      src.subagents.map((s) => s.locator),
      [id],
      src.host,
    );
    where = src.subagents.find((s) => s.locator === files[0]) ?? null;
    if (where) {
      turn.reset();
      ({ sessions } = readSession(src, where, turn, true, firsts));
    }
  }
  const t = turn.target;
  if (!t)
    throw new NotFound({
      ref: given,
      error: "no-record",
      message: `session ${src.id}${agentId ? `'s subagent ${agentId}` : ""} holds no ${
        !id ? "turn" : ref.rest.length === 1 ? `record or subagent ${id}` : `record ${id}`
      }${idsNote(src)}`,
    });
  if (t.copied && depth < 4 && found.some((s) => s.host === src.host && s.id === t.session)) {
    // A copy: the record is the session's that wrote it first.
    return locate(refOf(src.host, t.session, t.agent, recordId(t)), { depth: depth + 1, ...place });
  }
  return {
    src,
    session: sessions.get(t.session),
    part: where,
    agent: t.agent,
    turn,
    firsts,
    copy: t.copied ? src : null,
  };
}

/** The name a reference gives a call's tool, "?" for a call whose tool has
 * no name, as the page names it; "" where it names none. */
const toolOfCall = (r: CallRecord) => toolPart(r.name ?? "?");

/** The calls of `calls` that `session`'s agent `agent` started in the second
 * `t`, of a tool a reference names `tool`, as a page counts them: each once,
 * the first read, in the order they started. */
function sameSecond(calls: readonly CallRecord[], session: string, agent: string, t: number, tool: string) {
  const seen = new Set<string>();
  return calls
    .filter((r) => {
      if (r.session !== session || r.agent !== agent || r.t === null || Math.floor(r.t) !== t) return false;
      if (toolOfCall(r) !== tool) return false;
      const key = r.id ?? `${r.locator}:${r.line}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .sort((x, y) => x.t! - y.t!);
}

/** Of a read, only the lines that may hold a call: the agent's responses. */
const callLines: LineSelection = () => (_line, holds) => holds === "response";

/** The calls of a session, or of its subagent `part`, as its transcripts
 * hold them. */
function callsOf(src: SessionSource, part: SubagentSource | null): CallRecord[] {
  const calls: CallRecord[] = [];
  const asked = narrowed(src, part);
  const whole = new Set(wholeOf(asked));
  const got = readAll(
    [asked],
    (r) => r.type === "call" && calls.push(r),
    (loc) => (whole.has(loc) ? callLines(loc) : false),
  );
  unreadOf(asked, part, got);
  return calls;
}

/** The reference by its id of the call that a reference names by its time
 * and tool; a NotFound where the session holds none. */
function callNamed(src: SessionSource, ref: ParsedRef, given: string): string {
  const at = ref.at!;
  const agentId = ref.rest[0] ?? "";
  const part = src.subagents.find((s) => s.id === agentId) ?? null;
  const of = `session ${src.id}${agentId ? `'s subagent ${agentId}` : ""}`;
  if (agentId && !part)
    throw new NotFound({ ref: given, error: "no-record", message: `session ${src.id} has no subagent ${agentId}` });
  const call = sameSecond(callsOf(src, part), src.id, agentId, at.t, at.tool)[at.n - 1];
  if (!call || !isPart(call.id))
    throw new NotFound({
      ref: given,
      error: "no-record",
      message: `${of} holds no ${at.n > 1 ? `call ${at.n} ` : "call "}of ${at.tool} started at ${stamp(at.t)}`,
    });
  return refOf(src.host, src.id, agentId, call.id);
}

/** A record's own id, which its reference ends with: a result's is its
 * call's; for a record the host wrote without one, its turn's. */
const recordId = (r: TurnPart) => partOf(r.type === "result" ? r.call : r.id, r.turn);

/** The id of the call a reference names by its time and tool, of a session
 * whose transcript is gone, as the forks that copied it hold it; undefined
 * where they hold none. */
function copiedCall(holders: SessionSource[], ref: ParsedRef): string | undefined {
  const at = ref.at!;
  const calls: CallRecord[] = [];
  readAll(
    holders.map((s) => narrowed(s, null)),
    (r) => r.type === "call" && calls.push(r),
  );
  const prefix = ref.session.toLowerCase();
  const session = calls.find((r) => r.session.toLowerCase().startsWith(prefix))?.session;
  if (!session) return undefined;
  const id = sameSecond(calls, session, ref.rest[0] ?? "", at.t, at.tool)[at.n - 1]?.id;
  return isPart(id) ? id : undefined;
}

/** Whether a reference's second part names a subagent of the session. */
const isAgent = (src: SessionSource, part: string) => part === "sidechain" || src.subagents.some((s) => s.id === part);

/** A record of a session whose transcript is gone, read from the forks that
 * copied it; a NotFound, naming them, where none holds it. */
function fromCopies(found: SessionSource[], ref: ParsedRef, given: string): Located {
  const holders = forksHolding(found, ref);
  const missing = absent(found, ref, given, holders);
  if (!holders.length) throw new NotFound(missing);
  const id = ref.at ? copiedCall(holders, ref) : ref.rest.at(-1);
  if (!id) throw new NotFound(missing);
  const turn = new TurnOf(id);
  const firsts = new Firsts();
  const { sessions } = readAll(
    holders.map((s) => narrowed(s, null)),
    (r) => {
      firsts.add(r);
      turn.add(r);
    },
  );
  const t = turn.target;
  if (!t || !t.session.toLowerCase().startsWith(ref.session.toLowerCase())) throw new NotFound(missing);
  const copy = holders.find((s) => locatorsOf(s).includes(t.locator))!;
  return { src: copy, session: sessions.get(t.session), part: null, agent: t.agent, turn, firsts, copy };
}

// --- show -------------------------------------------------------------------

/** A part of what show prints: a message, or a call with its result. Its
 * reference follows its session's, and its time is its hour on the day of
 * the answer's `t`, else its day and hour. */
export interface Item {
  ref: string;
  /** A prompt's number: among those a person sent in its session, or among
   * its subagent's prompts, as the page shows it and `#N` names it. */
  n?: number;
  t: string;
  who: Who;
  kind?: string;
  text?: string;
  /** A call's tool, its arguments in short, and what it answered. */
  call?: string;
  args?: string;
  /** Of the call the reference names, its arguments, where `args` does not
   * show them whole: each by its name, as text where it is cut. */
  input?: unknown;
  result?: string;
  error?: true;
  /** Of the call the reference names, its seconds until its result; and
   * where its host noted its start, those before it and after. */
  secs?: number;
  beforeStart?: number;
  afterStart?: number;
  /** The subagent the call started, by its id. */
  subagent?: string;
  /** The item the reference names. */
  at?: true;
}

/** The session a shown record is in, in short. */
export interface SessionBrief {
  ref: string;
  project: string;
  title: string;
}

/** The fewest characters show prints, which a turn's essentials fit in. */
export const MIN_SIZE = 1000;

/** What show answers for a record: the turn it is in, as items, and what was
 * left out of them. */
export interface TurnAnswer {
  ref: string;
  t: string;
  session: SessionBrief;
  turn?: string;
  /** A subagent's turns, where it had more than the one shown. */
  turns?: number;
  items: Item[];
  /** The items left out before and after those shown, and the characters
   * of text not shown, theirs and what was cut of the others; where the item
   * the reference names was cut, the size that shows it whole. */
  left?: { before?: number; after?: number; chars?: number; size?: number };
  /** The fork whose copy was read, where the record's own transcript is gone. */
  copy?: string;
  /** The transcripts of its session, in other homes, that could not be read. */
  unreadable?: string[];
}

/** What show answers for a session or a subagent: its turns, by their
 * prompts, and its subagents, their references following its own. */
export interface OutlineAnswer {
  ref: string;
  project: string;
  title: string;
  start?: string;
  end: string;
  turns: number;
  fork?: string;
  items: Item[];
  subagents?: string[];
  left?: { turns?: number; subagents?: number };
  /** The transcripts of the session, in other homes, that could not be read. */
  unreadable?: string[];
}

// What show gives a text at least, the record's, the prompt's and the final
// answer's, then each other item's, before it gives any of them more; a
// call's arguments in short at most; and a turn's prompt in a session's
// outline. A call named whose arguments are given beside their short form has
// CALL_CAP for them and its result, of which the result RESULT_CAP. Of each
// character asked for past USUAL_SIZE, half goes to the record while it is
// cut.
const MIN_TEXT = 40;
const TARGET_CAP = 1500;
const CALL_CAP = 2500;
const RESULT_CAP = 1000;
const USUAL_SIZE = 4000;
const MUST_CAP = 500;
const ITEM_CAP = 160;
const ARGS_CHARS = 120;
const PROMPT_CHARS = 160;
const SUBAGENTS = 10;
// What `left` takes, at most.
const LEFT = 80;

/** The turn around what a reference names, in about `size` characters of
 * JSON; for a session or a subagent, its turns. */
export function show(
  given: string,
  { size = USUAL_SIZE, ...place }: { size?: number } & Place = {},
): TurnAnswer | OutlineAnswer | Missing {
  // Less than a turn's prompt, record and final answer take, cut short.
  size = Math.max(size, MIN_SIZE);
  return orMissing(() => {
    const at = locate(given, { firstTurn: true, ...place });
    return at.turn ? turnAnswer(at, at.turn, size) : outline(at, size);
  });
}

/** The turns of a session or a subagent, each by its prompt: the first and
 * the last, then those next to them, as many as `size` holds. */
function outline(at: Located, size: number): OutlineAnswer {
  const o = new Outline(at.src.id, at.agent);
  const { sessions, unread } = readSession(at.src, at.part, o, false, at.firsts);
  const s = sessions.get(at.src.id);
  if (s && !at.part)
    settleEnds(
      [s],
      () => true,
      () => at.src,
    );
  const redact = secretsRedactor();
  const host = at.src.host;
  const times = o.turns.map((x) => x.t);
  const day = times.length ? localDay(Math.min(...times)) : "";
  const subs = at.agent ? [] : at.src.subagents.map((x) => x.id);
  const shownSubs = subs.slice(0, SUBAGENTS);
  const base: OutlineAnswer = {
    ref: refOf(host, at.src.id, at.agent),
    project: s?.project ?? "",
    title: at.firsts.title(s, at.src.id, redact),
    ...(times.length && { start: stamp(Math.min(...times)) }),
    end: stamp(at.part ? Math.max(fileTime(at.part.locator), ...times) : lastActive(s ?? null, at.src)),
    turns: o.turns.length,
    ...(!at.agent && s?.fork && { fork: refOf(host, s.fork.session) }),
    ...(unread.length && { unreadable: unread }),
    items: [],
    ...(shownSubs.length && { subagents: shownSubs }),
  };
  const numbers = promptNumbers(o);
  const turnItem = (x: Outline["turns"][number]): Item => ({
    ref: partOf(x.id),
    ...(numbers.has(x.said ?? x.id) && { n: numbers.get(x.said ?? x.id) }),
    t: clock(x.t, day),
    who: at.agent ? "subagent" : USER_KINDS.has(x.kind) ? "user" : "host",
    kind: x.kind,
    text: clip(oneLine(redact(x.text)), PROMPT_CHARS, false),
  });
  let budget = size - JSON.stringify(base).length - LEFT;
  const n = o.turns.length;
  const order: number[] = [];
  for (let i = 0; order.length < n; i++) {
    order.push(i);
    if (order.length < n) order.push(n - 1 - i);
  }
  const shown = new Map<number, Item>();
  for (const i of order) {
    const item = turnItem(o.turns[i]);
    const cost = JSON.stringify(item).length + 1;
    if (cost > budget && shown.size) break;
    shown.set(i, item);
    budget -= cost;
  }
  const items = [...shown.keys()].sort((a, b) => a - b).map((i) => shown.get(i)!);
  const left = {
    ...(n > items.length && { turns: n - items.length }),
    ...(subs.length > shownSubs.length && { subagents: subs.length - shownSubs.length }),
  };
  return { ...base, items, ...(Object.keys(left).length && { left }) };
}

const fileTime = (file: string) => {
  try {
    return fs.statSync(file).mtimeMs / 1000;
  } catch {
    return 0;
  }
};

const calls = callReader([]);

// How much of a call's arguments, on one line, is blanked before it is cut:
// what is printed is its head.
const ARGS_READ = 4000;

/** A call's arguments in short, blanked: what the build shows of it, else
 * its JSON. */
export function argsOf(redact: Redactor, name: string, input: unknown): string {
  const inp = redact.args(input);
  // A page without its calls' arguments holds what each acted on, as text.
  if (typeof inp === "string") return clip(oneLine(cut(inp, ARGS_READ)), ARGS_CHARS, false);
  const detail = calls.detailOf(name, inp);
  return clip(oneLine(cut(detail || dumps(inp, { ascii: false }), ARGS_READ)), ARGS_CHARS, false);
}

/** A call's arguments in short, as `argsOf` gives them where they show what
 * one of `queries` looks for; else about as much of them around its words. */
export function argsFound(redact: Redactor, name: string, input: unknown, queries: Term[][]): string {
  const head = argsOf(redact, name, input);
  if (!queries.length || queries.some((q) => matchesAll(q, head))) return head;
  const inp = redact.args(input);
  const texts = [shellOf(name, inp) ?? "", argsText(inp)];
  for (const text of texts) for (const q of queries) if (matchesAll(q, text)) return excerpt(text, q, ARGS_CHARS);
  return head;
}

/** What the agent said a call is for, where it says so in an argument of its
 * own and `args`, its arguments in short, do not start with it. */
export function aboutOf(redact: Redactor, input: unknown, args: string): string {
  const about = input && typeof input === "object" ? (input as { description?: unknown }).description : null;
  if (typeof about !== "string") return "";
  const text = clip(oneLine(redact(about)), ARGS_CHARS, false);
  return args.startsWith(text.slice(0, 40)) ? "" : text;
}

/** A text of an item: of a call's arguments given whole, one, by its name,
 * its value blanked already, and where that is no text, its JSON. */
interface Field {
  name: "text" | "result" | "input";
  raw: string;
  length: number;
  of?: { key: string | null; value: unknown };
}

const field = (name: Field["name"], raw: string, of?: Field["of"]): Field => ({
  name,
  raw,
  // A value that is no text is written as it is where it is whole.
  length: of && typeof of.value !== "string" ? raw.length : jsonLength(raw),
  ...(of && { of }),
});

/** The arguments of a call, each a field; none where `argsOf` shows them
 * whole. */
function inputFields(redact: Redactor, name: string, input: unknown): Field[] {
  if (input == null) return [];
  const inp = redact.args(input);
  const args = argsOf(redact, name, input);
  if (typeof inp !== "object" || Array.isArray(inp)) {
    const raw = typeof inp === "string" ? inp : JSON.stringify(inp);
    return raw === args ? [] : [field("input", raw, { key: null, value: inp })];
  }
  const each = Object.entries(inp as Record<string, unknown>);
  if ((each.length === 1 && each[0][1] === args) || args === dumps(inp, { ascii: false })) return [];
  return each.map(([key, value]) =>
    field("input", typeof value === "string" ? value : (JSON.stringify(value) ?? "null"), { key, value }),
  );
}

/** Makes the arguments of a call one text, their JSON, where they are too
 * many for each to have its own; whether it did. */
function joinInput(draft: Draft): boolean {
  const input = draft.fields.flatMap((f) => (f.of && f.of.key !== null ? [[f.of.key, f.of.value] as const] : []));
  if (!input.length) return false;
  const value = Object.fromEntries(input);
  draft.fields = [field("input", JSON.stringify(value), { key: null, value }), ...draft.fields.filter((f) => !f.of)];
  return true;
}

/** The arguments as shown: each whole as its value, or its text, cut. */
function shownInput(shown: { of: NonNullable<Field["of"]>; whole: boolean; text: string }[]): unknown {
  const valueOf = (x: (typeof shown)[number]) => (x.whole ? x.of.value : x.text);
  if (shown.length === 1 && shown[0].of.key === null) return valueOf(shown[0]);
  return Object.fromEntries(shown.map((x) => [x.of.key ?? "", valueOf(x)]));
}

/** An item of a turn, before it is cut: its texts whole, not blanked yet. */
interface Draft {
  item: Item;
  /** Its texts as recorded, and what JSON writes of each. */
  fields: Field[];
  /** The call's arguments, blanked when the item is shown, and about how
   * long JSON writes them then. */
  input?: { name: string; value: unknown; estimate: number };
}

// What blanking may add to a call's arguments in short: a short secret
// becomes "[redacted secret]".
const BLANKING = 24;

/** About how long JSON writes a call's arguments in short, blanked, from
 * what they say unblanked, which is not printed. */
function argsLength(name: string, input: unknown): number {
  const detail = typeof input === "string" ? input : calls.detailOf(name, input) || (JSON.stringify(input) ?? "");
  return Math.min(ARGS_CHARS, jsonLength(oneLine(cut(detail, 4 * ARGS_CHARS))) + BLANKING);
}

/** The turn a record is in, as items in `size` characters of JSON: the
 * turn's prompt, the record and the final answer, then the items nearest the
 * record, as many as fit; each text cut to its share, which never shrinks as
 * the size grows. */
function turnAnswer(at: Located, turn: TurnOf, size: number): TurnAnswer {
  const t = turn.target!;
  const host = at.src.host;
  const session = t.session;
  const redact = secretsRedactor();
  const rel = (agent: string, id: string | null) => [agent, partOf(id, turn.turn)].filter(Boolean).join("/");
  const day = t.t !== null ? localDay(Math.floor(t.t)) : "";
  const results = new Map<string, ResultRecord>();
  for (const r of turn.records) if (r.type === "result" && r.call !== null) results.set(r.call, r);
  const called = new Set(turn.records.filter((r) => r.type === "call").map((r) => r.id));
  // A message the reference names that holds no text, only calls: its calls
  // stand for it.
  const byCalls = t.type === "message" && !t.text && turn.records.some((r) => r.type === "call" && r.message === t.id);
  const isAt = (r: TurnPart) => r === t || (byCalls && r.type === "call" && r.message === t.id);
  const drafts: (Draft & { at: boolean; opener: boolean; final: boolean })[] = [];
  const speaker = t.agent ? "subagent" : "agent";
  for (const r of turn.records) {
    if (r.t === null) continue;
    const base = { ref: rel(r.agent, r.type === "result" ? r.call : r.id), t: clock(r.t, day) };
    if (r.type === "message") {
      const who = whoOf(r);
      // The turn's prompt, words, and what the reference names; not what
      // the host adds, nor a message that only holds calls.
      const opener = r === turn.opener;
      if (!(opener || (r === t && !byCalls) || (who !== "host" && r.text !== ""))) continue;
      drafts.push({
        item: { ...base, who, kind: r.kind },
        fields: [field("text", r.text)],
        at: isAt(r),
        opener,
        final: who === speaker && r.kind === "text" && r.agent === t.agent,
      });
    } else if (r.type === "call") {
      const res = r.id !== null ? results.get(r.id) : undefined;
      drafts.push({
        item: {
          ...base,
          who: r.agent ? "subagent" : "agent",
          call: r.name ?? "?",
          ...(res?.outcome === "error" && { error: true as const }),
          ...(isAt(r) && turn.took(r, res)),
          ...(res?.subagent && { subagent: res.subagent }),
        },
        fields: [
          ...(r === t ? inputFields(redact, r.name ?? "", r.input) : []),
          ...(res ? [field("result", answerOf(res.content))] : []),
        ],
        ...(r.input != null && {
          input: { name: r.name ?? "", value: r.input, estimate: argsLength(r.name ?? "", r.input) },
        }),
        at: isAt(r),
        opener: false,
        final: false,
      });
    } else if (r.type === "tools") {
      drafts.push({
        item: { ...base, who: "host", kind: "tools" },
        fields: [field("text", toolsText(r))],
        at: isAt(r),
        opener: false,
        final: false,
      });
    } else if (!called.has(r.call)) {
      // A result whose call is not in the turn.
      drafts.push({
        item: { ...base, who: "tool", kind: r.outcome === "error" ? "error" : "result" },
        fields: [field("result", answerOf(r.content))],
        at: isAt(r),
        opener: false,
        final: false,
      });
    }
  }
  const target = Math.max(
    0,
    drafts.findIndex((d) => d.at),
  );
  const prompt = Math.max(
    0,
    drafts.findIndex((d) => d.opener),
  );
  const finalAt = drafts.findLastIndex((d) => d.final);
  const envelope: Omit<TurnAnswer, "items"> & { items: Item[] } = {
    ref: refOf(host, session, t.agent, recordId(t)),
    t: t.t !== null ? stamp(t.t) : "",
    session: {
      ref: refOf(host, session),
      project: at.session?.project ?? "",
      title: at.firsts.title(at.session, session, redact),
    },
    ...(turn.turn && isPart(turn.turn) && { turn: rel(t.agent, turn.turn) }),
    ...(turn.id === null && turn.turns > 1 && { turns: turn.turns }),
    items: [],
    ...(at.copy && { copy: refOf(host, at.copy.id) }),
    ...(at.unread && { unreadable: at.unread }),
  };
  const must = [...new Set([target, prompt, finalAt].filter((i) => i >= 0 && i < drafts.length))];
  const near: number[] = [];
  for (let d = 1; d < drafts.length; d++)
    for (const i of [target - d, target + d]) if (i >= 0 && i < drafts.length && !must.includes(i)) near.push(i);
  // What JSON writes of an item but its texts, its arguments about as long
  // as once blanked.
  const skeleton = (d: Draft) =>
    JSON.stringify({
      ...d.item,
      ...Object.fromEntries(d.fields.filter((f) => !f.of).map((f) => [f.name, ""])),
      ...(d.fields.some((f) => f.of) && {
        input: Object.fromEntries(d.fields.flatMap((f) => (f.of ? [[f.of.key, ""]] : []))),
      }),
      ...(d.input && { args: "" }),
      at: true,
    }).length +
    1 +
    (d.input?.estimate ?? 0);
  const plan = (budget: number) => {
    const allot = drafts.map((d) => d.fields.map(() => 0));
    const placed = new Set<number>();
    const place = (i: number, force: boolean) => {
      const cost = skeleton(drafts[i]) + drafts[i].fields.reduce((n, f) => n + Math.min(f.length, MIN_TEXT), 0);
      if (!force && cost > budget) return false;
      placed.add(i);
      budget -= cost;
      drafts[i].fields.forEach((f, k) => (allot[i][k] = Math.min(f.length, MIN_TEXT)));
      return true;
    };
    const raise = (i: number, cap: number, of = drafts[i].fields) =>
      drafts[i].fields.forEach((f, k) => {
        if (!of.includes(f)) return;
        const give = Math.max(0, Math.min(Math.min(f.length, cap) - allot[i][k], budget));
        allot[i][k] += give;
        budget -= give;
      });
    /** Gives the texts of `cells` still cut `most` more in all, evenly. */
    const share = (cells: (readonly [i: number, k: number])[], most: number) => {
      const more = shares(
        cells.map(([i, k]) => drafts[i].fields[k].length - allot[i][k]),
        Math.max(0, Math.min(budget, most)),
      );
      cells.forEach(([i, k], j) => {
        allot[i][k] += more[j];
        budget -= more[j];
      });
    };
    const cellsOf = (i: number, name?: Field["name"]) =>
      drafts[i].fields.flatMap((f, k) => (name === undefined || f.name === name ? [[i, k] as const] : []));
    for (const i of must) place(i, true);
    if (cellsOf(target, "input").length) {
      const results = drafts[target].fields.filter((f) => f.name === "result");
      const result = results.reduce((n, f) => n + Math.min(f.length, RESULT_CAP), 0);
      share(cellsOf(target, "input"), CALL_CAP - result);
      raise(target, RESULT_CAP, results);
    } else raise(target, TARGET_CAP);
    for (const i of must) if (i !== target) raise(i, MUST_CAP);
    share(cellsOf(target), Math.floor((size - USUAL_SIZE) / 2));
    let all = true;
    for (const i of near) {
      if (!place(i, false)) {
        all = false;
        break;
      }
      raise(i, ITEM_CAP);
    }
    if (all) {
      // Every item is shown: what is left goes to the texts still cut,
      // shared evenly.
      share(
        drafts.flatMap((_, i) => cellsOf(i)),
        budget,
      );
    }
    return { allot, placed };
  };
  const render = (budget: number): TurnAnswer => {
    const { allot, placed } = plan(budget);
    let chars = 0,
      atCut = 0;
    const items: Item[] = [];
    drafts.forEach((d, i) => {
      if (!placed.has(i)) {
        chars += d.fields.reduce((n, f) => n + f.length, 0);
        return;
      }
      const texts: { text?: string; result?: string } = {};
      const input: Parameters<typeof shownInput>[0] = [];
      d.fields.forEach((f, k) => {
        const whole = redact(f.raw);
        const asIs = f.of !== undefined && f.length <= allot[i][k];
        const shown = asIs ? whole : clip(whole, allot[i][k], f.name === "result");
        const cut = Math.max(0, jsonLength(whole) - jsonLength(shown));
        chars += cut;
        if (i === target) atCut += cut;
        if (f.name === "input") input.push({ of: f.of!, whole: shown === whole, text: shown });
        else texts[f.name] = shown;
      });
      const { ref, t: when, who, kind, call, error, secs, beforeStart, afterStart, subagent } = d.item;
      items.push({
        ref,
        t: when,
        who,
        ...(kind && { kind }),
        ...(texts.text !== undefined && { text: texts.text }),
        ...(call && { call }),
        ...(d.input && { args: argsOf(redact, d.input.name, d.input.value) }),
        ...(input.length && { input: shownInput(input) }),
        ...(texts.result !== undefined && { result: texts.result }),
        ...(error && { error }),
        ...(secs !== undefined && { secs }),
        ...(beforeStart !== undefined && { beforeStart }),
        ...(afterStart !== undefined && { afterStart }),
        ...(subagent && { subagent }),
        ...(d.at && { at: true as const }),
      });
    });
    const shownAt = [...placed];
    const before = drafts.filter((_, i) => i < target && !placed.has(i)).length;
    const after = drafts.length - before - shownAt.length;
    const left = {
      ...(before > 0 && { before }),
      ...(after > 0 && { after }),
      ...(chars > 0 && { chars }),
      ...(atCut > 0 && { size: Math.ceil((Math.max(size, USUAL_SIZE) + 2 * atCut) / 1000 + 1) * 1000 }),
    };
    return { ...envelope, items, ...(Object.keys(left).length && { left }) };
  };
  // Blanking may make arguments longer than planned: planned again with
  // what they took over.
  const fitted = (): TurnAnswer => {
    let room = size - JSON.stringify(envelope).length - LEFT;
    let out = render(room);
    for (let tries = 0; tries < 3; tries++) {
      const over = JSON.stringify(out).length - size;
      if (over <= 0) break;
      room -= over;
      out = render(room);
    }
    return out;
  };
  const out = fitted();
  if (JSON.stringify(out).length <= size || !joinInput(drafts[target])) return out;
  return fitted();
}

/** What a tool answered, as text: `[image]` for images alone. */
const answerOf = (content: unknown) => textOf(content) || (Array.isArray(content) && content.length ? "[image]" : "");

// --- resolve ----------------------------------------------------------------

/** What resolve answers: what the reference names, its reference as
 * spelled from the record's own session, and where it is. */
export interface ResolveAnswer {
  ref: string;
  type: "session" | "subagent" | "turn" | "message" | "call" | "tools";
  project: string;
  title: string;
  t?: string;
  who?: Who;
  kind?: string;
  /** A call's tool, whether it failed, and its seconds, as show gives them. */
  call?: string;
  error?: true;
  secs?: number;
  beforeStart?: number;
  afterStart?: number;
  turn?: string;
  turns?: number;
  /** A call's reference as a page whose data holds no call ids names it. */
  page?: string;
  file: string;
  line?: number;
  copy?: string;
  /** The other transcripts of its session that hold it, where its homes hold
   * several, and those that could not be read. */
  also?: string[];
  unreadable?: string[];
}

/** The file a locator is of: a records file holds its subagents' records. */
const fileOf = (locator: string) => recordsFileOf(locator) ?? locator;

/** What a reference names, or why it cannot be found. */
export function resolve(given: string, o: Place = {}): ResolveAnswer | Missing {
  return orMissing(() => {
    const at = locate(given, o);
    const host = at.src.host;
    const redact = secretsRedactor();
    if (!at.turn) {
      const o = new Outline(at.src.id, at.agent);
      const { sessions, unread } = readSession(at.src, at.part, o, false, at.firsts);
      const s = sessions.get(at.src.id);
      const [file, ...also] = wholeOf(narrowed(at.src, at.part)).filter((f) => !unread.includes(f));
      return {
        ref: refOf(host, at.src.id, at.agent),
        type: at.agent ? "subagent" : "session",
        project: s?.project ?? "",
        title: at.firsts.title(s, at.src.id, redact),
        turns: o.turns.length,
        file: fileOf(file),
        ...(also.length && { also }),
        ...(unread.length && { unreadable: unread }),
      };
    }
    const t = at.turn.target!;
    const s = at.session;
    const id = recordId(t);
    const call = t.type === "call" ? t : null;
    const res =
      t.type === "result"
        ? t
        : call
          ? (at.turn.records.find((r) => r.type === "result" && r.call === call.id) as ResultRecord | undefined)
          : undefined;
    // The page names a call by its time and tool where its tool has a name a
    // reference can end with, and its agent an id: an inline sidechain's
    // calls it names by none.
    let page: string | undefined;
    if (call?.t != null && call.agent !== "sidechain" && toolOfCall(call)) {
      const t = Math.floor(call.t),
        tool = toolOfCall(call);
      const same = sameSecond(callsOf(at.src, at.part), call.session, call.agent, t, tool);
      const n = same.findIndex((r) => r.id === call.id) + 1;
      if (n > 0) page = `${refOf(host, call.session, call.agent)}/${atPart({ t, tool, n })}`;
    }
    return {
      ref: refOf(host, t.session, t.agent, id),
      type:
        t.type === "message"
          ? t === at.turn.opener && !t.agent
            ? "turn"
            : "message"
          : t.type === "tools"
            ? "tools"
            : "call",
      project: s?.project ?? "",
      title: at.firsts.title(s, t.session, redact),
      ...(t.t !== null && { t: stamp(t.t) }),
      who: t.type === "message" ? whoOf(t) : t.type === "tools" ? "host" : t.agent ? "subagent" : "agent",
      ...(call?.name && { call: call.name }),
      ...(t.type === "message" && { kind: t.kind }),
      ...(res?.outcome === "error" && { error: true as const }),
      ...(call && at.turn.took(call, res)),
      ...(isPart(at.turn.turn) && at.turn.turn !== id && { turn: refOf(host, t.session, t.agent, at.turn.turn) }),
      ...(page && { page }),
      file: fileOf(t.locator),
      line: t.line,
      ...(at.copy && { copy: refOf(host, at.copy.id) }),
      ...(at.also && { also: at.also }),
      ...(at.unread && { unreadable: at.unread }),
    };
  });
}

/** Whether an answer is a Missing. */
export const isMissing = (a: object): a is Missing => "error" in a && typeof (a as Missing).error === "string";
