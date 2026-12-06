// What an agent asks of this machine's past sessions: the sessions, by
// project and time; the messages that hold some words, told by whose words
// they are; the turn around one of them; and what a reference names. Each
// answers a plain object, which the command line prints as JSON and a server
// can send as it is: the essentials first, texts cut, and counts of what was
// left out. The sessions are read in place through the hosts' readers
// (lib/sources.ts), and what is printed goes through the secrets' redactor.
//
// A reference is spelled from the source's own ids, never a position:
// host:session, host:session/record, host:session/agent and
// host:session/agent/record, the agent being a subagent's id in its session.
// A record a fork copied keeps its parent's ids and is its parent's: its
// reference names the session that wrote it first.
import fs from "node:fs";
import path from "node:path";
import { callReader } from "./calls.ts";
import { BuildError } from "./errors.ts";
import { textOf } from "./failures.ts";
import { secretsRedactor } from "./redact.ts";
import type { Redactor } from "./redact.ts";
import { READERS } from "./sources.ts";
import type {
  CallRecord,
  HostName,
  LineHolds,
  LineSelection,
  MessageRecord,
  ResultRecord,
  Session,
  SessionSource,
  SourceRecord,
  SubagentSource,
} from "./sources.ts";
import { cut, dumps, firstText, length, strip } from "./text.ts";
import { localDay } from "./time.ts";

// --- References -------------------------------------------------------------

/** A reference as read: its host, the session's id or the start of it, and
 * what follows, a subagent's id, a record's, or both. */
export interface ParsedRef {
  host: HostName;
  session: string;
  rest: string[];
}

const PART = /^[\w.-]{1,200}$/;

/** A reference's parts; a BuildError says why a text is none. */
export function parseRef(text: string): ParsedRef {
  let s = strip(text).replace(/\/+$/, "");
  let host: HostName = "claude";
  const m = /^([a-z][a-z0-9-]*):/i.exec(s);
  if (m) {
    const name = m[1].toLowerCase();
    if (!Object.hasOwn(READERS, name))
      throw new BuildError(
        `no host ${JSON.stringify(m[1])}: a reference starts with ${Object.keys(READERS).join(", ")}`,
      );
    host = name as HostName;
    s = s.slice(m[0].length);
  }
  const parts = s.split("/");
  if (parts.length > 3 || !parts.every((p) => PART.test(p)))
    throw new BuildError(
      `${JSON.stringify(text)} is no reference: host:session[/agent][/record], such as claude:<id>/<id>`,
    );
  return { host, session: parts[0], rest: parts.slice(1) };
}

/** A reference's text. */
export const refOf = (host: HostName, session: string, agent = "", id = "") =>
  [`${host}:${session}`, agent, id].filter(Boolean).join("/");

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

/** Whose words a message is, and its kind. */
function whoOf(m: MessageRecord): Who {
  const sub = m.agent !== "";
  if (m.role === "agent") return m.kind === "host" ? "host" : sub ? "subagent" : "agent";
  if (sub) return m.kind === "task" ? "subagent" : "host";
  return USER_KINDS.has(m.kind) ? "user" : "host";
}

/** The pairs of Who and kind a search keeps: `who` as given, else the Whos
 * the kinds are of, else DEFAULT_WHO; `kinds` narrows them. A BuildError
 * says which kind no Who given has. */
export function whoAndKinds(who: Who[] = [], kinds: string[] = []): Set<string> {
  const known = new Set(WHO.flatMap((w) => KINDS_OF[w]));
  for (const k of kinds)
    if (!known.has(k)) throw new BuildError(`no kind ${JSON.stringify(k)}: ${[...known].join(", ")}`);
  const whos = who.length
    ? who
    : kinds.length
      ? WHO.filter((w) => kinds.some((k) => KINDS_OF[w].includes(k)))
      : DEFAULT_WHO;
  for (const k of kinds)
    if (!whos.some((w) => KINDS_OF[w].includes(k)))
      throw new BuildError(
        `--kind ${k} is ${WHO.filter((w) => KINDS_OF[w].includes(k)).join(" or ")}'s, not ${whos.join(" or ")}'s`,
      );
  return new Set(
    whos.flatMap((w) => KINDS_OF[w].filter((k) => !kinds.length || kinds.includes(k)).map((k) => `${w}:${k}`)),
  );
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
const escapeRe = (s: string) => s.replace(/[\\^$.*+?()[\]{}|/]/g, "\\$&");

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

const matchesAll = (terms: Term[], text: string) => terms.every((t) => t.re.test(text));

/** Whether a raw line holds every word of the terms, in any case: a line that
 * does not cannot match, and stays unparsed. */
function lineFilter(terms: Term[]): (line: Buffer) => boolean {
  const words = [...new Set(terms.flatMap((t) => t.raw.map((w) => w.toLowerCase())))].sort(
    (a, b) => b.length - a.length,
  );
  // An ASCII word is found in any case in the line's bytes read one a
  // character, as Latin-1 reads them, which costs less than decoding UTF-8.
  // oxlint-disable-next-line no-control-regex -- the ASCII characters
  const ascii = words.every((w) => /^[\x00-\x7f]*$/.test(w));
  const res = words.map((w) => new RegExp(escapeRe(w), ascii ? "i" : "iu"));
  return (line) => {
    const s = line.toString(ascii ? "latin1" : "utf8");
    return res.every((re) => re.test(s));
  };
}

// --- Text as printed --------------------------------------------------------

const SPACES = /\s+/gu;
const oneLine = (s: string) => strip(s.replace(SPACES, " "));

/** The characters of `s` from `a` to `b`, moved off the middle of an emoji. */
function slice(s: string, a: number, b: number): string {
  const low = (i: number) => i > 0 && i < s.length && /[\udc00-\udfff]/.test(s[i]);
  if (low(a)) a--;
  if (low(b)) b++;
  return s.slice(a, b);
}

/** A text on one line, about `width` characters of it around the first
 * match of the terms, an ellipsis where it was cut. */
export function excerpt(text: string, terms: Term[], width = 200): string {
  const s = oneLine(text);
  if (length(s) <= width) return s;
  let at = s.length;
  for (const t of terms) {
    const m = t.re.exec(s);
    if (m && m.index < at) at = m.index;
  }
  if (at === s.length) at = 0;
  let a = Math.max(0, at - Math.floor(width / 4));
  const b = Math.min(s.length, a + width);
  a = Math.max(0, b - width);
  return (a > 0 ? "…" : "") + strip(slice(s, a, b)) + (b < s.length ? "…" : "");
}

/** A text cut to `n` characters: its head, or for a tool's answer its head
 * and its end, where an error usually is. */
function clipTo(s: string, n: number, ends: boolean): string {
  const len = length(s);
  if (len <= n) return s;
  if (n < 2) return "…";
  if (!ends) return cut(s, n - 1) + "…";
  const tail = Math.floor(n / 4),
    head = n - tail - 3;
  return `${cut(s, head)} … ${Array.from(s).slice(-tail).join("")}`;
}

/** Each length given its share of `budget`, the shorter whole: what the
 * longer ones are cut to. */
function shares(lengths: number[], budget: number): number[] {
  const out = lengths.slice();
  const order = lengths.map((_, i) => i).sort((a, b) => lengths[a] - lengths[b]);
  let left = budget;
  order.forEach((i, k) => {
    const share = Math.floor(left / (order.length - k));
    out[i] = Math.min(lengths[i], Math.max(share, 0));
    left -= out[i];
  });
  return out;
}

const pad = (n: number) => String(n).padStart(2, "0");

/** A time in seconds, as local ISO 8601 with its offset. */
export function stamp(t: number): string {
  const d = new Date(Math.floor(t) * 1000);
  const off = -d.getTimezoneOffset();
  return (
    `${localDay(Math.floor(t))}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}` +
    `${off < 0 ? "-" : "+"}${pad(Math.floor(Math.abs(off) / 60))}:${pad(Math.abs(off) % 60)}`
  );
}

// --- Where to look ----------------------------------------------------------

/** Which sessions an operation reads: those started in `cwd`, the current
 * folder unless given, or a folder under it, else in the nearest folder
 * above it that has some; `all` of them; a `project`'s, by its name; or one
 * `session` by its reference. `since` and `until` keep what was written
 * from then on, and before then, in seconds. */
export interface Scope {
  all?: boolean;
  project?: string;
  session?: string;
  since?: number;
  until?: number;
  cwd?: string;
}

/** The scope an answer names: where it looked, and how many sessions it
 * read there. */
export type ScopeAnswer = ({ dir: string } | { all: true } | { project: string } | { session: string }) & {
  sessions: number;
};

/** An answer for what cannot be found, and why: `absent`, no transcript of
 * that session on this machine; `no-record`, its session holds no record of
 * that id; `ambiguous`, the start of an id that several sessions share. */
export interface Missing {
  ref: string;
  error: "absent" | "no-record" | "ambiguous";
  message: string;
  candidates?: string[];
  copies?: string[];
}

/** A Missing, thrown by what reads a scope and caught by the operation. */
class NotFound extends Error {
  readonly missing: Missing;
  constructor(missing: Missing) {
    super(missing.message);
    this.missing = missing;
  }
}

/** Each host's sessions on this machine, the last changed first. */
const discoverAll = (): SessionSource[] =>
  Object.values(READERS)
    .flatMap((r) => r.discover())
    .sort((a, b) => b.updated - a.updated);

/** Reads sources of any host, handing on each record. */
function readAll(
  sources: SessionSource[],
  onRecord: (r: SourceRecord) => void,
  select?: LineSelection,
): { sessions: Map<string, Session>; unreadable: number } {
  const sessions = new Map<string, Session>();
  let unreadable = 0;
  const byHost = new Map<HostName, SessionSource[]>();
  for (const s of sources) byHost.set(s.host, [...(byHost.get(s.host) ?? []), s]);
  for (const [host, list] of byHost) {
    const got = READERS[host].read(list, onRecord, select);
    for (const [id, s] of got.sessions) sessions.set(id, s);
    unreadable += got.coverage.filter((c) => c.error !== null).length;
  }
  return { sessions, unreadable };
}

const under = (cwd: string | null, dir: string) =>
  cwd !== null && (cwd === dir || cwd.startsWith(dir.endsWith(path.sep) ? dir : dir + path.sep));

/** The session a reference or the start of its id names among those found;
 * a NotFound where none or several do. */
function findSource(found: SessionSource[], ref: ParsedRef, given: string): SessionSource {
  const id = ref.session.toLowerCase();
  const exact = found.filter((s) => s.host === ref.host && s.id.toLowerCase() === id);
  const matches = exact.length ? exact : found.filter((s) => s.host === ref.host && s.id.toLowerCase().startsWith(id));
  if (matches.length === 1) return matches[0];
  if (matches.length > 1) {
    throw new NotFound({
      ref: given,
      error: "ambiguous",
      message: `${matches.length} sessions' ids start with ${ref.session}: give more of it`,
      candidates: matches.slice(0, 5).map((s) => refOf(s.host, s.id)),
    });
  }
  throw new NotFound(absent(found, ref, given));
}

/** Why a session is not here, and the forks that hold copies of its records. */
function absent(found: SessionSource[], ref: ParsedRef, given: string, copies: SessionSource[] = []): Missing {
  const oldest = found.reduce((t, s) => Math.min(t, s.updated), Infinity);
  return {
    ref: given,
    error: "absent",
    message:
      `no transcript of session ${ref.session} on this machine: ` +
      (copies.length ? "the forks named in copies hold some of its records; " : "") +
      (found.length
        ? `the oldest here was last active on ${localDay(oldest)}, and the host deletes them after a while;`
        : "there is none here;") +
      " a session of another machine is not here",
    ...(copies.length && { copies: copies.map((s) => refOf(s.host, s.id)) }),
  };
}

/** The sources a scope reads, what it says of itself, and which of the
 * sessions read are in it. `dir` scopes are tried from the folder up, by
 * `run`, until one holds sessions. */
function scoped<T>(
  scope: Scope,
  run: (sources: SessionSource[], keep: (s: Session) => boolean) => { answer: T; sessions: number },
): { answer: T; scope: ScopeAnswer } {
  const found = discoverAll();
  // A transcript last changed before `since` holds nothing from then on. Its
  // creation time says nothing of `until`: a copied file is created anew.
  const inTime = (list: SessionSource[]) => list.filter((s) => scope.since === undefined || s.updated >= scope.since);
  if (scope.session !== undefined) {
    const ref = parseRef(scope.session);
    const src = findSource(found, ref, scope.session);
    const r = run(inTime([src]), (s) => s.id === src.id);
    return { answer: r.answer, scope: { session: refOf(src.host, src.id), sessions: r.sessions } };
  }
  if (scope.all) {
    const r = run(inTime(found), () => true);
    return { answer: r.answer, scope: { all: true, sessions: r.sessions } };
  }
  if (scope.project !== undefined) {
    const name = strip(scope.project).toLowerCase();
    // A project is named after its folder, which names the host's folder.
    const plain = /^[\w.-]+$/.test(name) ? name.replace(/[^a-z0-9]/g, "-") : null;
    const r = run(
      inTime(found.filter((s) => plain === null || s.folder.toLowerCase().includes(plain))),
      (s) => s.project.toLowerCase() === name,
    );
    return { answer: r.answer, scope: { project: scope.project, sessions: r.sessions } };
  }
  const start = path.resolve(scope.cwd ?? process.cwd());
  let first: { answer: T; scope: ScopeAnswer } | null = null;
  for (let dir = start; ;) {
    const here = found.filter((s) => READERS[s.host].mayHaveStartedIn(s, dir));
    if (here.length) {
      const r = run(inTime(here), (s) => under(s.cwd, dir));
      const got = { answer: r.answer, scope: { dir, sessions: r.sessions } };
      first ??= got;
      if (r.sessions) return got;
    }
    const up = path.dirname(dir);
    if (up === dir) break;
    dir = up;
  }
  return first ?? { answer: run([], () => false).answer, scope: { dir: start, sessions: 0 } };
}

/** When a session was last active: its last record read, or its
 * transcript's last change where later, as a read of its prompts alone
 * leaves its agent's last answer unread. */
function lastActive(s: Session | null, src: SessionSource | null = s?.source ?? null): number {
  return Math.max(s?.end ?? 0, src?.updated ?? 0);
}

/** A session's title: its own, its agent's name, else its first prompt. */
const titleOf = (s: Session | undefined, firstPrompt: string | undefined) =>
  cut(oneLine(firstText(s?.title, s?.name, firstPrompt, s?.copiedTitle)), 80);

// --- search -----------------------------------------------------------------

/** What search takes: the words, whose words and of what kind, how many
 * hits at most, and where. */
export interface SearchOptions extends Scope {
  query: string;
  who?: Who[];
  kinds?: string[];
  limit?: number;
}

/** A message that matched, or a tool's result, with its reference. */
export interface Hit {
  ref: string;
  t: string;
  project: string;
  title: string;
  who: Who;
  kind: string;
  /** The subagent that wrote it, or was told it, by its id. */
  subagent?: string;
  /** The tool whose result it is. */
  tool?: string;
  excerpt: string;
}

/** What search answers: where it looked, the hits newest first, and how
 * many more matched past the limit. */
export interface SearchAnswer {
  scope: ScopeAnswer;
  hits: Hit[];
  more: number;
  /** Transcripts that could not be read. */
  unreadable?: number;
}

/** A hit before it is printed: its text near the match, kept as read. */
interface Found {
  t: number;
  host: HostName;
  session: string;
  agent: string;
  id: string | null;
  turn: string | null;
  who: Who;
  kind: string;
  call: string | null;
  text: string;
}

// What of a text a hit keeps, around its first match, to redact before it
// is cut: a secret runs over the excerpt's ends, rarely past this.
const KEPT = 2000;

/** The messages of the scope that hold every word of `query`, newest first:
 * the person's and the agent's unless `who` or `kinds` say otherwise. */
export function search(o: SearchOptions): SearchAnswer | Missing {
  const terms = parseQuery(o.query);
  if (!terms.length) throw new BuildError("search takes words to look for");
  const keepPairs = whoAndKinds(o.who, o.kinds);
  const limit = o.limit ?? 10;
  const words = lineFilter(terms);
  const tools = [...keepPairs].some((p) => p.startsWith("tool:"));
  // A response holds the agents' words, and the host's in their place.
  const responses = [...keepPairs].some((p) => /^(?:agent|subagent):text$|^host:host$/.test(p));
  const wanted = (line: Buffer, holds: LineHolds) =>
    (holds === "result" ? tools : holds === "response" && responses) && words(line);
  try {
    const { answer, scope } = scoped<{ hits: Hit[]; more: number; unreadable: number }>(o, (sources, keep) => {
      // Each session's newest hits, `limit` at most, and how many matched.
      const best = new Map<string, Found[]>();
      const firstPrompt = new Map<string, string>();
      const add = (f: Found) => {
        let list = best.get(f.session);
        if (!list) best.set(f.session, (list = []));
        list.push(f);
        if (list.length > 2 * limit + 8) {
          list.sort((a, b) => b.t - a.t);
          list.length = limit;
        }
        counts.set(f.session, (counts.get(f.session) ?? 0) + 1);
      };
      const counts = new Map<string, number>();
      const inTime = (t: number | null): t is number =>
        t !== null && (o.since === undefined || t >= o.since) && (o.until === undefined || t < o.until);
      const near = (text: string) => {
        let at = text.length;
        for (const t of terms) {
          const m = t.re.exec(text);
          if (m && m.index < at) at = m.index;
        }
        return text.length <= 2 * KEPT ? text : slice(text, Math.max(0, at - KEPT), at + KEPT);
      };
      // A record a session wrote twice, as one that writes its history again
      // does, is a hit once: the reader marks only another session's copies.
      const seen = new Set<string>();
      const once = (r: SourceRecord, id: string | null) => {
        if (id === null) return true;
        const key = `${r.session}\0${r.agent}\0${id}`;
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      };
      const hosts = new Map(sources.map((s) => [s.id, s.host]));
      const host = (r: SourceRecord): HostName => hosts.get(r.session) ?? "claude";
      const { sessions, unreadable } = readAll(
        sources,
        (r) => {
          if (r.copied) return;
          if (r.type === "message") {
            if (r.role === "user" && r.agent === "" && r.kind === "human" && !firstPrompt.has(r.session))
              firstPrompt.set(r.session, cut(r.text, 200));
            const who = whoOf(r);
            if (!keepPairs.has(`${who}:${r.kind}`) || !inTime(r.t) || !matchesAll(terms, r.text) || !once(r, r.id))
              return;
            add({
              t: r.t,
              host: host(r),
              session: r.session,
              agent: r.agent,
              id: r.id,
              turn: r.turn,
              who,
              kind: r.kind,
              call: null,
              text: near(r.text),
            });
          } else if (r.type === "result" && tools) {
            const kind = r.outcome === "error" ? "error" : "result";
            if (!keepPairs.has(`tool:${kind}`) || !inTime(r.t)) return;
            const text = textOf(r.content);
            if (!matchesAll(terms, text) || !once(r, r.call)) return;
            add({
              t: r.t,
              host: host(r),
              session: r.session,
              agent: r.agent,
              id: r.call,
              turn: r.turn,
              who: "tool",
              kind,
              call: r.call,
              text: near(text),
            });
          }
        },
        () => wanted,
      );
      const inScope = [...sessions.values()].filter((s) => s.source !== null && s.start !== null && keep(s));
      const all = inScope.flatMap((s) => best.get(s.id) ?? []).sort((a, b) => b.t - a.t);
      const total = inScope.reduce((n, s) => n + (counts.get(s.id) ?? 0), 0);
      const top = all.slice(0, limit);
      const names = tools ? callNames(sources, top) : new Map<string, string>();
      const redact = secretsRedactor();
      const hits = top.map((f): Hit => {
        const s = sessions.get(f.session);
        return {
          ref: refOf(f.host, f.session, f.agent, f.id ?? f.turn ?? ""),
          t: stamp(f.t),
          project: s?.project ?? "",
          title: redact(titleOf(s, firstPrompt.get(f.session))),
          who: f.who,
          kind: f.kind,
          ...(f.agent && { subagent: f.agent }),
          ...(f.call && names.has(f.call) && { tool: names.get(f.call) }),
          excerpt: excerpt(redact(f.text), terms),
        };
      });
      return { answer: { hits, more: total - hits.length, unreadable }, sessions: inScope.length };
    });
    return {
      scope,
      hits: answer.hits,
      more: answer.more,
      ...(answer.unreadable && { unreadable: answer.unreadable }),
    };
  } catch (e) {
    if (e instanceof NotFound) return e.missing;
    throw e;
  }
}

/** The tools of the calls whose results are hits, read again from the
 * transcripts that hold them, only the lines that name them. */
function callNames(sources: SessionSource[], hits: Found[]): Map<string, string> {
  const ids = new Set(hits.map((h) => h.call).filter((c): c is string => c !== null));
  const names = new Map<string, string>();
  if (!ids.size) return names;
  const files = new Set(hits.map((h) => h.session));
  const list = sources.filter((s) => files.has(s.id));
  const needles = [...ids];
  readAll(
    list,
    (r) => {
      if (r.type === "call" && r.id !== null && ids.has(r.id) && r.name) names.set(r.id, r.name);
    },
    () => (line) => needles.some((id) => line.includes(id)),
  );
  return names;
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
  /** The session it was forked from. */
  fork?: string;
}

/** What sessions answers: where it looked, the sessions the last active
 * first, and how many more past the limit. */
export interface SessionsAnswer {
  scope: ScopeAnswer;
  sessions: SessionLine[];
  more: number;
}

/** The scope's sessions, the last active first: what reading only their
 * prompts and titles tells. */
export function sessions(o: Scope & { limit?: number }): SessionsAnswer | Missing {
  const limit = o.limit ?? 20;
  try {
    const { answer, scope } = scoped<{ list: SessionLine[]; more: number }>(o, (sources, keep) => {
      const turns = new Map<string, number>();
      const firstPrompt = new Map<string, string>();
      // A turn a session wrote twice counts once.
      const seen = new Set<string>();
      const { sessions } = readAll(
        sources,
        (r) => {
          if (r.copied || r.agent !== "") return;
          if (r.type === "turn" && !seen.has(`${r.session}\0${r.id}`)) {
            seen.add(`${r.session}\0${r.id}`);
            turns.set(r.session, (turns.get(r.session) ?? 0) + 1);
          }
          if (r.type === "message" && r.role === "user" && r.kind === "human" && !firstPrompt.has(r.session))
            firstPrompt.set(r.session, cut(r.text, 200));
        },
        () => false,
      );
      const inScope = [...sessions.values()]
        .filter(
          (s): s is Session & { source: SessionSource; start: number } =>
            s.source !== null &&
            s.start !== null &&
            keep(s) &&
            (o.until === undefined || s.start < o.until) &&
            (o.since === undefined || lastActive(s) >= o.since),
        )
        .sort((a, b) => lastActive(b) - lastActive(a));
      const redact = secretsRedactor();
      const list = inScope.slice(0, limit).map((s): SessionLine => ({
        ref: refOf(s.host, s.id),
        project: s.project,
        title: redact(titleOf(s, firstPrompt.get(s.id))),
        start: stamp(s.start),
        end: stamp(lastActive(s)),
        turns: turns.get(s.id) ?? 0,
        ...(s.source.subagents.length && { subagents: s.source.subagents.length }),
        ...(s.fork && { fork: refOf(s.host, s.fork.session) }),
      }));
      return { answer: { list, more: inScope.length - list.length }, sessions: inScope.length };
    });
    return { scope, sessions: answer.list, more: answer.more };
  } catch (e) {
    if (e instanceof NotFound) return e.missing;
    throw e;
  }
}

// --- Finding what a reference names -----------------------------------------

type TurnPart = MessageRecord | CallRecord | ResultRecord;

/** The records of the turn that holds a record of a given id, as they are
 * read: each (session, agent)'s current turn is kept until the next opens,
 * and the one holding the record is kept whole. With no id, the record is
 * the prompt that opens `agent`'s first turn. */
class TurnOf {
  readonly id: string | null;
  readonly agent: string;
  /** The record found, the turn it is in, and the turn's records. */
  target: TurnPart | null = null;
  turn: string | null = null;
  records: TurnPart[] = [];
  /** The turns of `agent` read, its own, each once. */
  turns = 0;
  private turnIds = new Set<string>();
  private live = new Map<string, { turn: string | null; records: TurnPart[] }>();

  constructor(id: string | null, agent = "") {
    this.id = id;
    this.agent = agent;
  }

  /** Whether a record is the one looked for: a message by its id, a call by
   * its own, and a result by its call's where the call was not read. */
  private isTarget(r: TurnPart): boolean {
    if (this.id === null) return r.type === "message" && r.agent === this.agent && !r.copied && r.id === r.turn;
    return r.type === "result" ? r.call === this.id : r.id === this.id;
  }

  add = (r: SourceRecord) => {
    const key = `${r.session}\0${r.agent}\0${r.copied ? 1 : 0}`;
    if (r.type === "turn") {
      if (r.agent === this.agent && !r.copied && !this.turnIds.has(r.id)) {
        this.turnIds.add(r.id);
        this.turns += 1;
      }
      this.live.set(key, { turn: r.id, records: [] });
      return;
    }
    if (r.type !== "message" && r.type !== "call" && r.type !== "result") return;
    let cur = this.live.get(key);
    if (!cur) this.live.set(key, (cur = { turn: r.turn, records: [] }));
    if (cur.turn !== r.turn) {
      // A record of a turn that has ended, as a late result.
      if (this.target && this.turn === r.turn && r.turn !== null) this.records.push(r);
      return;
    }
    cur.records.push(r);
    // A call comes before its result, and is found first.
    if (!this.target && this.isTarget(r)) {
      this.target = r;
      this.turn = r.turn;
      this.records = cur.records;
    }
  };

  reset() {
    this.target = null;
    this.turn = null;
    this.records = [];
    this.turns = 0;
    this.turnIds.clear();
    this.live.clear();
  }
}

/** What a session's own records say: its turns, each with its prompt, and
 * what the first prompt was. */
class Outline {
  readonly session: string;
  readonly agent: string;
  turns: { id: string; t: number; kind: string; text: string }[] = [];

  constructor(session: string, agent = "") {
    this.session = session;
    this.agent = agent;
  }

  add = (r: SourceRecord) => {
    if (r.copied || r.session !== this.session || r.agent !== this.agent || r.type !== "message") return;
    // A turn a session wrote twice is one.
    if (r.id !== null && r.id === r.turn && r.t !== null && !this.turns.some((x) => x.id === r.id))
      this.turns.push({ id: r.id, t: r.t, kind: r.kind, text: r.text });
  };
}

/** The files among `files` whose bytes hold one of `needles`, read without
 * parsing them: a transcript that holds a record holds its id as written. */
export function holding(files: string[], needles: string[]): string[] {
  const bufs = needles.map((n) => Buffer.from(n));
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

/** Where a session and one of its subagents are, as a source to read. */
const narrowed = (src: SessionSource, part: SubagentSource | null): SessionSource => ({
  ...src,
  subagents: part ? [part] : [],
});

/**
 * Reads a session, and one of its subagents' transcripts, handing the
 * records to `sink`: the subagent's whole, or the session's own where `full`
 * and none is given, and of the others only what places the rest. A fork's
 * records copied from its parent are the parent's, marked `copied`, read
 * alone as with its folder.
 */
function readSession(
  src: SessionSource,
  part: SubagentSource | null,
  sink: { add: (r: SourceRecord) => void },
  full: boolean,
): Map<string, Session> {
  const whole = part ? part.locator : full ? src.locator : null;
  return readAll([narrowed(src, part)], sink.add, (loc) => loc === whole).sessions;
}

/** What a reference names, found: the session, its subagent where it names
 * one, and the record where it names one, with the turn it is in. */
interface Located {
  src: SessionSource;
  session: Session | undefined;
  part: SubagentSource | null;
  agent: string;
  turn: TurnOf | null;
  /** The fork whose copy it was read from, where its own transcript is gone. */
  copy: SessionSource | null;
}

/** Finds what a reference names, and reads the turn it is in where it names
 * a record, or with `firstTurn` a subagent; a NotFound says why it cannot. */
function locate(given: string, { firstTurn = false, depth = 0 } = {}): Located {
  const ref = parseRef(given);
  const found = discoverAll();
  let src: SessionSource;
  try {
    src = findSource(found, ref, given);
  } catch (e) {
    if (e instanceof NotFound && e.missing.error === "absent") return fromCopies(found, ref, given);
    throw e;
  }
  const [a, b] = ref.rest;
  const agentId = b !== undefined ? a : a !== undefined && isAgent(src, a) ? a : "";
  const id = b ?? (agentId ? "" : (a ?? ""));
  const part = src.subagents.find((s) => s.id === agentId) ?? null;
  if (agentId && !part && agentId !== "sidechain")
    throw new NotFound({ ref: given, error: "no-record", message: `session ${src.id} has no subagent ${agentId}` });
  if (!id && !(agentId && firstTurn)) return { src, session: undefined, part, agent: agentId, turn: null, copy: null };
  const turn = new TurnOf(id || null, agentId);
  let sessions = readSession(src, part, turn, true);
  let where = part;
  if (!turn.target && !agentId && src.subagents.length) {
    // A subagent's record named without its subagent.
    const files = holding(
      src.subagents.map((s) => s.locator),
      [id],
    );
    where = src.subagents.find((s) => s.locator === files[0]) ?? null;
    if (where) {
      turn.reset();
      sessions = readSession(src, where, turn, true);
    }
  }
  const t = turn.target;
  if (!t)
    throw new NotFound({
      ref: given,
      error: "no-record",
      message: `session ${src.id}${agentId ? `'s subagent ${agentId}` : ""} holds no ${
        !id ? "turn" : ref.rest.length === 1 ? `record or subagent ${id}` : `record ${id}`
      }`,
    });
  if (t.copied && depth < 4 && found.some((s) => s.host === src.host && s.id === t.session)) {
    // A copy: the record is the session's that wrote it first.
    return locate(refOf(src.host, t.session, t.agent, recordId(t)), { depth: depth + 1 });
  }
  return { src, session: sessions.get(t.session), part: where, agent: t.agent, turn, copy: t.copied ? src : null };
}

/** A record's own id, which its reference ends with: a result's is its
 * call's. */
const recordId = (r: TurnPart) => (r.type === "result" ? r.call : r.id) ?? r.turn ?? "";

/** Whether a reference's second part names a subagent of the session. */
const isAgent = (src: SessionSource, part: string) => part === "sidechain" || src.subagents.some((s) => s.id === part);

/** A record of a session whose transcript is gone, read from the forks that
 * copied it; a NotFound where none holds it. */
function fromCopies(found: SessionSource[], ref: ParsedRef, given: string): Located {
  const id = ref.rest.at(-1);
  const holders = found
    .filter((s) => s.host === ref.host && holding([s.locator], [id ?? ref.session]).length)
    .sort((a, b) => (a.created ?? a.updated) - (b.created ?? b.updated));
  if (!id || !holders.length) throw new NotFound(absent(found, ref, given, holders));
  const turn = new TurnOf(id);
  const { sessions } = readAll(
    holders.map((s) => narrowed(s, null)),
    turn.add,
  );
  const t = turn.target;
  if (!t || !t.session.toLowerCase().startsWith(ref.session.toLowerCase()))
    throw new NotFound(absent(found, ref, given, holders));
  const copy = holders.find((s) => s.locator === t.locator)!;
  return { src: copy, session: sessions.get(t.session), part: null, agent: t.agent, turn, copy };
}

// --- show -------------------------------------------------------------------

/** A part of what show prints: a message, or a call with its result. */
export interface Item {
  ref: string;
  t: string;
  who: Who;
  kind?: string;
  text?: string;
  /** A call's tool, its arguments in short, and what it answered. */
  call?: string;
  args?: string;
  result?: string;
  error?: true;
  /** The subagent the call started, by its reference. */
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

/** What show answers for a record: the turn it is in, as items, and what was
 * left out of them. */
export interface TurnAnswer {
  ref: string;
  session: SessionBrief;
  turn?: string;
  /** A subagent's turns, where it had more than the one shown. */
  turns?: number;
  items: Item[];
  left?: { before?: number; after?: number; chars?: number };
  /** The fork whose copy was read, where the record's own transcript is gone. */
  copy?: string;
}

/** What show answers for a session or a subagent: its turns, by their
 * prompts. */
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
}

// What show gives each item at least, and a call's arguments at most.
const ITEM_CHARS = 100;
const ARGS_CHARS = 120;
const PROMPT_CHARS = 160;

/** The turn around what a reference names, its items' text cut to about
 * `size` characters; for a session or a subagent, its turns. */
export function show(given: string, { size = 4000 }: { size?: number } = {}): TurnAnswer | OutlineAnswer | Missing {
  try {
    const at = locate(given, { firstTurn: true });
    if (!at.turn) return outline(at, size);
    return turnAnswer(at, at.turn, size);
  } catch (e) {
    if (e instanceof NotFound) return e.missing;
    throw e;
  }
}

/** The turns of a session or a subagent, each by its prompt. */
function outline(at: Located, size: number): OutlineAnswer {
  const o = new Outline(at.src.id, at.agent);
  const sessions = readSession(at.src, at.part, o, false);
  const s = sessions.get(at.src.id);
  const redact = secretsRedactor();
  const host = at.src.host;
  const firstPrompt = o.turns.find((x) => x.kind === "human")?.text;
  const turnItems = o.turns.map((x): Item => ({
    ref: refOf(host, at.src.id, at.agent, x.id),
    t: stamp(x.t),
    who: at.agent ? "subagent" : USER_KINDS.has(x.kind) ? "user" : "host",
    kind: x.kind,
    text: clipTo(oneLine(redact(x.text)), PROMPT_CHARS, false),
  }));
  const room = Math.max(2, Math.floor(size / (PROMPT_CHARS + 60)));
  const head = Math.ceil(room / 2);
  const items =
    turnItems.length <= room
      ? turnItems
      : [...turnItems.slice(0, head), ...turnItems.slice(turnItems.length - (room - head))];
  const subs = at.agent ? [] : at.src.subagents.map((x) => refOf(host, at.src.id, x.id));
  const shownSubs = subs.slice(0, Math.max(5, room));
  const left = {
    ...(turnItems.length > items.length && { turns: turnItems.length - items.length }),
    ...(subs.length > shownSubs.length && { subagents: subs.length - shownSubs.length }),
  };
  const times = o.turns.map((x) => x.t);
  return {
    ref: refOf(host, at.src.id, at.agent),
    project: s?.project ?? "",
    title: redact(titleOf(s, firstPrompt)),
    ...(times.length && { start: stamp(Math.min(...times)) }),
    end: stamp(at.part ? Math.max(fileTime(at.part.locator), ...times) : lastActive(s ?? null, at.src)),
    turns: o.turns.length,
    ...(!at.agent && s?.fork && { fork: refOf(host, s.fork.session) }),
    items,
    ...(shownSubs.length && { subagents: shownSubs }),
    ...(Object.keys(left).length && { left }),
  };
}

const fileTime = (file: string) => {
  try {
    return fs.statSync(file).mtimeMs / 1000;
  } catch {
    return 0;
  }
};

const calls = callReader([]);

/** A call's arguments in short: what the build shows of it, else its JSON. */
function argsOf(redact: Redactor, name: string, input: unknown): string {
  const inp = redact.args(input);
  const detail = calls.detailOf(name, inp);
  return clipTo(oneLine(detail || dumps(inp, { ascii: false })), ARGS_CHARS, false);
}

/** The turn a record is in, as items cut to about `size` characters. */
function turnAnswer(at: Located, turn: TurnOf, size: number): TurnAnswer {
  const t = turn.target!;
  const host = at.src.host;
  const session = t.session;
  const redact = secretsRedactor();
  const ref = (agent: string, id: string | null) => refOf(host, session, agent, id ?? turn.turn ?? "");
  const results = new Map<string, ResultRecord>();
  for (const r of turn.records) if (r.type === "result" && r.call !== null) results.set(r.call, r);
  const called = new Set(turn.records.filter((r) => r.type === "call").map((r) => r.id));
  // A message the reference names that holds no text, only calls: its calls
  // stand for it.
  const byCalls = t.type === "message" && !t.text && turn.records.some((r) => r.type === "call" && r.message === t.id);
  const isAt = (r: TurnPart) => r === t || (byCalls && r.type === "call" && r.message === t.id);
  // Each item, with its texts whole, to be cut once all are known.
  const items: {
    item: Omit<Item, "at" | "error"> & { at: boolean; error?: boolean };
    text?: string;
    result?: string;
  }[] = [];
  for (const r of turn.records) {
    if (r.t === null) continue;
    if (r.type === "message") {
      const who = whoOf(r);
      // The turn's prompt, words, and what the reference names; not what
      // the host adds, nor a message that only holds calls.
      const shown = r.id === turn.turn || (r === t && !byCalls) || (who !== "host" && r.text !== "");
      if (!shown) continue;
      items.push({
        item: { ref: ref(r.agent, r.id), t: stamp(r.t), who, kind: r.kind, at: isAt(r) },
        text: redact(r.text),
      });
    } else if (r.type === "call") {
      const res = r.id !== null ? results.get(r.id) : undefined;
      items.push({
        item: {
          ref: ref(r.agent, r.id),
          t: stamp(r.t),
          who: r.agent ? "subagent" : "agent",
          call: r.name ?? "?",
          args: argsOf(redact, r.name ?? "", r.input),
          error: res?.outcome === "error",
          ...(res?.subagent && { subagent: refOf(host, session, res.subagent) }),
          at: isAt(r),
        },
        ...(res && { result: redact(answerOf(res.content)) }),
      });
    } else if (!called.has(r.call)) {
      // A result whose call is not in the turn.
      items.push({
        item: {
          ref: ref(r.agent, r.call),
          t: stamp(r.t),
          who: "tool",
          kind: r.outcome === "error" ? "error" : "result",
          at: isAt(r),
        },
        result: redact(answerOf(r.content)),
      });
    }
  }
  // The turn's first item, and a window around the record, as many items as
  // the size holds.
  const room = Math.max(3, Math.floor(size / ITEM_CHARS));
  const target = Math.max(
    0,
    items.findIndex((x) => x.item.at),
  );
  let from = 1,
    to = items.length;
  if (items.length > room) {
    from = Math.max(1, Math.min(target - Math.floor((room - 1) / 2), items.length - (room - 1)));
    to = from + room - 1;
  }
  const kept = items.length ? [items[0], ...items.slice(from, to)] : [];
  // The texts share what the arguments leave of the size.
  const lens = kept.flatMap((x) => [x.text, x.result].filter((v) => v !== undefined).map(length));
  const args = kept.reduce((n, x) => n + (x.item.args ? length(x.item.args) : 0), 0);
  const allowed = shares(lens, Math.max(0, size - args));
  let k = 0,
    chars = 0;
  const clip = (s: string, ends: boolean) => {
    chars += Math.max(0, lens[k] - allowed[k]);
    return clipTo(s, allowed[k++], ends);
  };
  const out = kept.map(({ item, text, result }): Item => {
    const said = text !== undefined ? clip(text, false) : undefined;
    const answered = result !== undefined ? clip(result, true) : undefined;
    return {
      ref: item.ref,
      t: item.t,
      who: item.who,
      ...(item.kind && { kind: item.kind }),
      ...(said !== undefined && { text: said }),
      ...(item.call && { call: item.call, args: item.args }),
      ...(answered !== undefined && { result: answered }),
      ...(item.error && { error: true as const }),
      ...(item.subagent && { subagent: item.subagent }),
      ...(item.at && { at: true as const }),
    };
  });
  const before = from - 1,
    after = items.length - to;
  const left = { ...(before > 0 && { before }), ...(after > 0 && { after }), ...(chars && { chars }) };
  const s = at.session;
  const prompt = turn.records.find((r) => r.type === "message" && r.kind === "human") as MessageRecord | undefined;
  return {
    ref: ref(t.agent, recordId(t)),
    session: { ref: refOf(host, session), project: s?.project ?? "", title: redact(titleOf(s, prompt?.text)) },
    ...(turn.turn && { turn: ref(t.agent, turn.turn) }),
    ...(turn.id === null && turn.turns > 1 && { turns: turn.turns }),
    items: out,
    ...(Object.keys(left).length && { left }),
    ...(at.copy && { copy: refOf(host, at.copy.id) }),
  };
}

/** What a tool answered, as text: `[image]` for images alone. */
const answerOf = (content: unknown) => textOf(content) || (Array.isArray(content) && content.length ? "[image]" : "");

// --- resolve ----------------------------------------------------------------

/** What resolve answers: what the reference names, its reference as
 * spelled from the record's own session, and where it is. */
export interface ResolveAnswer {
  ref: string;
  type: "session" | "subagent" | "turn" | "message" | "call";
  project: string;
  title: string;
  t?: string;
  who?: Who;
  kind?: string;
  /** A call's tool, and whether it failed. */
  call?: string;
  error?: true;
  turn?: string;
  turns?: number;
  file: string;
  line?: number;
  copy?: string;
}

/** What a reference names, or why it cannot be found. */
export function resolve(given: string): ResolveAnswer | Missing {
  try {
    const at = locate(given);
    const host = at.src.host;
    const redact = secretsRedactor();
    if (!at.turn) {
      const o = new Outline(at.src.id, at.agent);
      const sessions = readSession(at.src, at.part, o, false);
      const s = sessions.get(at.src.id);
      return {
        ref: refOf(host, at.src.id, at.agent),
        type: at.agent ? "subagent" : "session",
        project: s?.project ?? "",
        title: redact(titleOf(s, o.turns.find((x) => x.kind === "human")?.text)),
        turns: o.turns.length,
        file: at.part ? at.part.locator : at.src.locator,
      };
    }
    const t = at.turn.target!;
    const s = at.session;
    const id = t.type === "result" ? (t.call ?? "") : (t.id ?? "");
    const call = t.type === "call" ? t : null;
    const res =
      t.type === "result"
        ? t
        : call
          ? (at.turn.records.find((r) => r.type === "result" && r.call === call.id) as ResultRecord | undefined)
          : undefined;
    const firstPrompt = at.turn.records.find((r) => r.type === "message" && r.kind === "human") as
      MessageRecord | undefined;
    return {
      ref: refOf(host, t.session, t.agent, id),
      type: t.type === "message" ? (t.id === t.turn ? "turn" : "message") : "call",
      project: s?.project ?? "",
      title: redact(titleOf(s, firstPrompt?.text)),
      ...(t.t !== null && { t: stamp(t.t) }),
      who: t.type === "message" ? whoOf(t) : t.agent ? "subagent" : "agent",
      ...(call?.name && { call: call.name }),
      ...(t.type === "message" && { kind: t.kind }),
      ...(res?.outcome === "error" && { error: true as const }),
      ...(at.turn.turn && at.turn.turn !== id && { turn: refOf(host, t.session, t.agent, at.turn.turn) }),
      file: t.locator,
      line: t.line,
      ...(at.copy && { copy: refOf(host, at.copy.id) }),
    };
  } catch (e) {
    if (e instanceof NotFound) return e.missing;
    throw e;
  }
}

/** Whether an answer is a Missing. */
export const isMissing = (a: object): a is Missing => "error" in a && typeof (a as Missing).error === "string";
