// The boundary between the hosts' records and what reads them. Each host's
// reader, in hosts/, finds the sessions the host keeps on this machine and
// reads their records into the shapes below, which the build and the
// commands share: a host's own format stays in its reader.
//
// A record keeps the source's own identity, the session's id whole and the
// message's or call's own id, and its whole text, as the host recorded it.
// Nothing is blanked: what leaves the process goes through a Redactor first,
// as readTranscripts' `redact` does for a report. A position in a list is
// never an identity, and the page's numeric indexes stay its own packing.
// The readers, by host, are in hosts/index.ts.

import type { Following, Tail } from "./follow.ts";

/** A host, by the one word that names it: one of those whose transcripts are
 * read here, in hosts/index.ts, or any other whose sessions records files
 * hold. */
export type HostName = string;

export { shortId } from "./data-rules.ts";

/** A recording format, and its version where the source says it. */
export interface SourceFormat {
  name: string;
  version: string | null;
}

/** A session's history, as discovery finds it before reading it. */
export interface SessionSource {
  host: HostName;
  /** The session's id, whole, as the host gives it. */
  id: string;
  /** Where its history is: its transcript. */
  locator: string;
  /** The host's folder that holds it, which names its project. */
  folder: string;
  /** When its history last changed, in seconds since the epoch: its latest
   * activity, as far as is known without reading it. */
  updated: number;
  /** When its history was created, where the file system keeps it. */
  created: number | null;
  format: SourceFormat;
  /** The session it was forked from, where the host says so without reading
   * its records. Claude Code says so only in them: Session's `fork`. */
  parent: string | null;
  /** The other parts of its history found: its subagents' transcripts. */
  subagents: SubagentSource[];
  /** Whether, of the subagents its host knows of, only those are to be
   * read; else all are, and where a host keeps them in the session's own
   * file, those found since too. */
  narrowed?: true;
  /** Where its history is in several transcripts, as one copied to another
   * of the host's homes: each, whole or gone on by itself since, this
   * source's own first. `subagents` and `updated` are then of them all. */
  copies?: readonly SessionSource[];
}

/** The transcripts a session is read from, each as a source of its own: its
 * copies, with the subagents it is narrowed to, or itself. */
export function copiesOf(s: SessionSource): SessionSource[] {
  if (!s.copies) return [s];
  if (!s.narrowed) return [...s.copies];
  const kept = new Set(s.subagents.map((a) => a.id));
  return s.copies.map((c) => ({ ...c, subagents: c.subagents.filter((a) => kept.has(a.id)), narrowed: true }));
}

/** The transcripts of a session, its own and its subagents', of each copy. */
export const locatorsOf = (s: SessionSource): string[] =>
  copiesOf(s).flatMap((c) => [c.locator, ...c.subagents.map((a) => a.locator)]);

/** A home of a host's that a person asked to be read, and what is there: how
 * many sessions, how many of them another home asked for holds too, and why
 * it, or some of it, could not be read. */
export interface HomeRead {
  home: string;
  sessions: number;
  shared?: number;
  error?: string;
}

/** A subagent's transcript: the subagent's id in its session, where, and the
 * workflow run it is one of the agents of, by the run's id. */
export interface SubagentSource {
  id: string;
  locator: string;
  run: string | null;
}

/** What reading says of a session. */
export interface Session {
  host: HostName;
  /** Its id, whole. */
  id: string;
  /** Its history, as discovery found it; null for a session known only from
   * records another session's transcript copied, as a fork's does. */
  source: SessionSource | null;
  /** The host's folder of the transcript its first record with a time was
   * read from. */
  folder: string | null;
  /** Its project's name: the name of the folder it started in, or what the
   * host's folders say of it. */
  project: string;
  /** When its first and last records were written, in seconds since the
   * epoch; null for a session with no record that has a time. */
  start: number | null;
  end: number | null;
  /** The folder it started in, and each folder it worked in. */
  cwd: string | null;
  cwds: Set<string>;
  /** The client it ran in, as the host names it, such as cli. */
  client: string | null;
  /** The agent's version, as the last record of its own transcript names it. */
  version: string | null;
  /** Its title and its agent's name, the last given; and those its
   * transcript copied from the session it was forked from. */
  title: string | null;
  name: string | null;
  copiedTitle: string | null;
  copiedName: string | null;
  /** The session it was forked from, and when: its last record copied. */
  fork: { session: string; t: number } | null;
}

/** A prompt's kind: the person's own words, a command, a shell line,
 * another session's message, or a notification of work done. */
export type PromptKind = "human" | "command" | "shell" | "peer" | "notification";

/**
 * What a message is. A user's message is a prompt of a PromptKind; `task`,
 * what the agent running a subagent told it, when it started it or since; or
 * no one's words: `context`, what the host gives the agent to read or wrote
 * in the person's place, `summary`, a compaction's summary of what came
 * before, `interruption`, the host's mark of an interruption, and `output`,
 * what a command printed. An agent's message is `text`, its own words, or
 * `host`, what the host wrote in its place.
 */
export type MessageKind = PromptKind | "task" | "context" | "summary" | "interruption" | "output" | "text" | "host";

/** What every record says of where it is from. */
export interface RecordBase {
  /** The session that wrote it, by its id: a fork's transcript starts with
   * its parent's records, which stay the parent's. */
  session: string;
  /** The subagent that wrote it, by its id in the session; empty for the
   * session's own agent. */
  agent: string;
  /** When the source wrote it, in seconds since the epoch; null where it
   * holds no time. */
  t: number | null;
  /** Where it was read: its transcript, and its line there, from 1. */
  locator: string;
  line: number;
  /** Whether it is a copy: the same record as one read before, seen again.
   * A record is a copy when the session it names is not the one whose
   * transcript holds it, as a fork's copies of its parent's are, or when a
   * record with its id was read before, as when a transcript writes its
   * history again, or two subagents' transcripts hold the same record. The
   * record read first is the original: the sessions are read in the order
   * they were created, each with its subagents after it. */
  copied: boolean;
}

/**
 * A turn starting: what the session's agent was asked, and what it, and the
 * subagents it started, did for it until the next. A turn is the session's:
 * it opens at the first of the session's own records in it, and no copy
 * opens one. Where the host records which turn a record is in, as Claude
 * Code's promptId does, that is its turn. Where it does not, the reader's:
 * a prompt to the session's agent opens one, but not a prompt queued while
 * the agent works, which reaches it within the turn; and a subagent's
 * records are in the turn of the call that started it.
 */
export interface TurnRecord extends RecordBase {
  type: "turn";
  /** Its id: the host's where it records one, else its opening message's,
   * or else where that message is. */
  id: string;
  /** Whether its bounds are the reader's, from where the prompts are, rather
   * than recorded. */
  inferred: boolean;
  /** The id the host gives its prompt, where it records one, which is then
   * the turn's id: Claude Code's promptId. */
  prompt: string | null;
}

/** A message, the user's or the agent's. */
export interface MessageRecord extends RecordBase {
  type: "message";
  /** Its own id; null where it has none. */
  id: string | null;
  role: "user" | "agent";
  kind: MessageKind;
  /** Its whole text. A prompt's is what its kind reads: the person's words
   * without the context the host put before them, a command's name and
   * arguments, a shell line, a notification's summary; `[image]` for images
   * alone. Any other message's is its text as recorded; a forked subagent's
   * task, which its transcript holds only as a reference to the session's
   * records, is the prompt of the call that started it, at that call's
   * time. */
  text: string;
  /** The turn it is in, by the turn's id, which is the session's: a fork's
   * own records before its first turn continue the last turn it copied. */
  turn: string | null;
  /** Whether it was sent while the agent worked, and reached it within the
   * turn. */
  queued: boolean;
  /** The model's response it is part of, for an agent's message. */
  response: string | null;
  /** The folder and the git branch it was written in, where recorded. */
  cwd: string | null;
  branch: string | null;
  /** A prompt's number in its session's whole transcript, where the source
   * holds it but not the whole transcript, as a page cut to a window. */
  n?: number;
}

/** A tool call. */
export interface CallRecord extends RecordBase {
  type: "call";
  /** Its own id, which its result names. */
  id: string | null;
  /** The tool's name, as the agent called it; null where it is no string. */
  name: string | null;
  /** Its arguments, as recorded. */
  input: unknown;
  /** The agent's message that made it. */
  message: string | null;
  turn: string | null;
  /** The folder the agent worked in when it made it, and the git branch
   * checked out there, where the host records them. */
  cwd: string | null;
  branch: string | null;
  /** Read from a page: its work flags as the page holds them (see
   * workFlags), which its arguments, not on the page, told. */
  work?: number;
}

/** A tool call's result. A result whose call is not read stays one. It has
 * no id of its own: a call has one result, which its call's id names. */
export interface ResultRecord extends RecordBase {
  type: "result";
  /** The call it answers, by its id. */
  call: string | null;
  /** The tool its call called, as the call, read before it in its
   * transcript, names it; null where none was. */
  tool: string | null;
  outcome: "ok" | "error";
  /** What the tool answered, as recorded. Its time is when the host wrote it,
   * once the tool answered: from its call's, the time the call took,
   * waiting for the user's leave included. */
  content: unknown;
  turn: string | null;
  /** The subagent the call started, by its id, where the host names it. */
  subagent: string | null;
  /** The workflow run the call started, by its id, where the host names it:
   * its agents are the subagents whose source has that run. */
  run: string | null;
  /** Set by the store where it keeps the opening of `content` or none: the
   * characters of text that the whole held. */
  size?: number;
  /** Read from a page: the class the page gave its failure. */
  failure?: string;
  /** Its host does not tell how the command it ran ended, as when it
   * stopped waiting for it. */
  untold?: true;
}

/** When the host noted that it started a call it was asked for, where it
 * writes one: after the request, whatever it waited for in between, which it
 * does not say. A host may write it before the call's own line, and write
 * none for many calls: none says nothing of the call. */
export interface StartRecord extends RecordBase {
  type: "start";
  /** The call it started, by its id. */
  call: string | null;
  /** The tool it names; null where it names none. */
  tool: string | null;
}

/** What a usage record's counts are of: one model response whole, one so far,
 * as a response written in parts repeats them, growing, or the session so far. */
export type UsageScope = "response" | "response-so-far" | "session-so-far";

/** What a response id a reader made up starts with: for a request its
 * transcript gives no id, but its count of tokens or its place. */
export const COUNTED = "counted:";
/** What the id of a request the timeline estimated starts with, then the
 * id of the record it was estimated from. */
export const ESTIMATED = "estimated:";
/** What the id of a request the host's telemetry counts, not its
 * transcript, starts with, then the API's id of the request. */
export const TELEMETRY = "telemetry:";
/** A response's id where its source gives ids that another session, or
 * another agent of the session, may give too: its own, then whose it is. */
export const responseOf = (id: string, session: string, agent: string) => `${id}\0${session}/${agent}`;
/** A response's id as its source gives it. */
export const responseName = (id: string): string => id.split("\0", 1)[0];
/** Whether a response id names no response of the host's. */
export const madeUp = (id: string): boolean =>
  id.startsWith(COUNTED) || id.startsWith(ESTIMATED) || id.startsWith(TELEMETRY);

/** A model request's usage, in tokens: `input` neither read from the cache nor
 * written to it, so that the input sent is input + cacheRead + cacheWrite;
 * cacheWrite1h is the part of cacheWrite kept for an hour. */
export interface UsageRecord extends RecordBase {
  type: "usage";
  /** The response it counts, by its id; else the request's, else the record's. */
  response: string | null;
  scope: UsageScope;
  model: string | null;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  cacheWrite1h: number;
  webSearches: number;
  /** Of the output, the tokens the model reasoned in, where the host says. */
  reasoning: number;
  /** How hard the model was asked to reason, as the host names it, such as
   * high, where it says. */
  effort?: string;
  /** Whether it ran in fast mode. */
  fast: boolean;
  turn: string | null;
  /** Whether the timeline estimated it, as a compaction's request that no
   * record counts. */
  estimated?: boolean;
}

/** A compaction of the agent's context. */
export interface CompactionRecord extends RecordBase {
  type: "compaction";
  id: string | null;
  /** The response id of the request that made its summary, where a usage
   * record counts it. */
  request?: string | null;
  /** Whether it was asked for, or the host did it as the context filled;
   * null where not known. */
  manual: boolean | null;
  /** The context's size before it, in tokens; 0 where not recorded. */
  tokensBefore: number;
}

/** A model request that failed, which the host retries. */
export interface ApiErrorRecord extends RecordBase {
  type: "api-error";
  id: string | null;
  /** Which attempt it was; 0 where not known. */
  attempt: number;
  retries: number;
  /** Why, as a code: its HTTP status, or the connection's error code. */
  reason: string;
}

/** What a host tells an agent of its tools. */
export interface ToolsTold {
  /** The tools told of, and those taken away, as calls name them. */
  added: string[];
  removed: string[];
  /** The servers whose instructions it gave, and those whose it took away. */
  instructed: string[];
  uninstructed: string[];
  /** The servers it did not reach, each with why where it says so. */
  failed: { server: string; reason: string | null }[];
}

/** The host telling an agent which tools it can call from then on, which it
 * no longer can, and which servers it did not reach. It may tell again of a
 * tool it told of before, as after a compaction: `ToolHistory`, in
 * `lib/tools.ts`, tells what changed. */
export interface ToolsRecord extends RecordBase, ToolsTold {
  type: "tools";
  id: string | null;
  turn: string | null;
  /** What it had told the agent before, where its records are not all read,
   * as a records file of a part of a session says. */
  before?: ToolsTold;
}

/** A pull request the host tied to the session. */
export interface LinkRecord extends RecordBase {
  type: "link";
  url: string | null;
}

/** A record, as a reader hands it on. */
export type SourceRecord =
  | TurnRecord
  | MessageRecord
  | CallRecord
  | StartRecord
  | ResultRecord
  | UsageRecord
  | CompactionRecord
  | ApiErrorRecord
  | ToolsRecord
  | LinkRecord;

/** What was read of a transcript, and what of it was not. */
export interface Coverage {
  locator: string;
  /** Its session, and its subagent; empty for the session's own transcript. */
  session: string;
  agent: string;
  lines: number;
  /** Lines that are no JSON object: how many, and the first ones' numbers. */
  malformed: { count: number; lines: number[] };
  /** Records the reader knows and leaves, by type. */
  unread: Record<string, number>;
  /** Records of a type the reader does not know, by type: a type the host
   * added since, which may hold what a record is to say. */
  unknown: Record<string, number>;
  /** Records left for holding no time to place them at. */
  untimed: number;
  /** Lines left unparsed because the read's selection did not want them. */
  unwanted: number;
  /** Whether its session was read in the order of its last change, for want
   * of its creation time: a fork resumed after its parent is then read
   * before it, and some of its parent's records taken for its own. */
  byLastChange: boolean;
  /** Why it could not be read, where it could not. */
  error: string | null;
}

/** What is said of sessions in several places, together: of each, the
 * earliest start, the last end, each folder, and what the first that says
 * it says; but its title and its version, which are the last's. */
function together(said: Iterable<ReadonlyMap<string, Session>>): Map<string, Session> {
  const out = new Map<string, Session>();
  for (const view of said)
    for (const [id, b] of view) {
      const a = out.get(id);
      if (!a) {
        out.set(id, { ...b, cwds: new Set(b.cwds) });
        continue;
      }
      if (b.start !== null) a.start = Math.min(a.start ?? Infinity, b.start);
      if (b.end !== null) a.end = Math.max(a.end ?? -Infinity, b.end);
      if (a.cwd === null && b.cwd !== null) [a.cwd, a.project, a.folder] = [b.cwd, b.project, b.folder];
      for (const c of b.cwds) a.cwds.add(c);
      a.source = b.source ?? a.source;
      a.folder ??= b.folder;
      a.client ??= b.client;
      a.fork ??= b.fork;
      a.version = b.version ?? a.version;
      a.title = b.title ?? a.title;
      a.name = b.name ?? a.name;
      a.copiedTitle = b.copiedTitle ?? a.copiedTitle;
      a.copiedName = b.copiedName ?? a.copiedName;
    }
  return out;
}

/** What sessions are, from what the files of each one given, in the order
 * they are read in, say of those they name: one given by its own files, and
 * by the others' too where its own could not be read whole, `partly`; the
 * others by those that name them. */
export function told(
  given: Iterable<{ source: SessionSource; says: ReadonlyMap<string, Session>; partly: boolean }>,
): Map<string, Session> {
  const own: Map<string, Session>[] = [],
    others: Map<string, Session>[] = [],
    sources = new Map<string, SessionSource>(),
    partly = new Set<string>();
  for (const { source, says, partly: part } of given) {
    sources.set(source.id, source);
    if (part) partly.add(source.id);
    own.push(new Map([...says].filter(([id]) => id === source.id)));
    others.push(new Map([...says].filter(([id]) => id !== source.id)));
  }
  const out = together(others),
    theirs = together(own);
  for (const [id, source] of sources) {
    const says = [theirs, ...(partly.has(id) ? [out] : [])].flatMap((m) => m.get(id) ?? []);
    out.delete(id);
    for (const [, s] of together(says.map((x) => new Map([[id, x]])))) out.set(id, { ...s, source });
  }
  return out;
}

/** How a read reads: `exact`, the default, reads each session with those it
 * may have copied, so that its records are those it gives read with the
 * others of its folder; not exact, only the sessions given are read, faster,
 * and a fork's copies of records whose session is not read are its own, as
 * a list of the sessions' times and titles can have them. */
export interface ReadOptions {
  exact?: boolean;
  /** The sessions known to share records with those given, as the keys of
   * their files tell: read for their sake, without handing on their
   * records, in place of those an exact read would look for. */
  sharing?: SessionSource[];
  /** With `sharing`, the lines of their files that may hold what the
   * sessions given share, by where each starts: no other is read. Null for
   * a file any line of which may. */
  lines?: ReadonlyMap<string, readonly number[] | null>;
  /** Whether the read goes on: it reads each file to its last whole line,
   * keeps apart what the files' ends give, and answers `following`, which
   * reads on from there. Of a reader that `follows`, and with no selection. */
  follow?: boolean;
}

/** What a read answers, beside the records it handed on. */
export interface ReadResult {
  sessions: Map<string, Session>;
  coverage: Coverage[];
  /** Of a read given `sharing`, what the files of each session read say of
   * the sessions they name, by its locator. */
  views?: ReadonlyMap<string, ReadonlyMap<string, Session>>;
  /** Of a read that follows: the records the ends of the files give, which
   * more lines may change, and the read that goes on from there. */
  tail?: SourceRecord[];
  following?: Following;
}

/** What a line a read can do without holds: an agent's response, with its
 * words and calls, a tool's result, or what the host attached. */
export type LineHolds = "response" | "result" | "attachment";

/**
 * What of each transcript a read parses, by its locator: `true` all of it;
 * `false` only the records that place the others, the prompts that open
 * turns and the session's title and name; or a function, given each other
 * line's bytes as the host wrote them, before they are decoded and parsed,
 * and what it holds, that says whether to parse it. A search reads only the
 * lines that hold its words, of the records it looks in. What a read says of
 * a session, such as when it ended, is what the lines parsed say; a result
 * still names its call's tool, read from the call's bytes, and a subagent is
 * still tied to the call that started it. A turn opens at its first record
 * whatever the selection: a line that may open one is parsed though the
 * selection leaves it.
 */
export type LineSelection = (locator: string) => boolean | ((line: Buffer, holds: LineHolds) => boolean);

/** What a line's bytes say of the calls it holds, read without parsing it:
 * the calls it makes, each one's id and tool where its bytes tell (null
 * where a call may be there and they do not), and the ids of the calls
 * whose results it holds; and whether it tells of the tools there are. */
export interface LineCalls {
  calls: { id: string | null; name: string | null }[];
  results: string[];
  /** Whether it tells the agent of its tools, as a `ToolsRecord` says. */
  tools?: boolean;
}

/** A change to the host on this machine, in seconds since the epoch, said
 * in a few words: a plugin installed or updated. */
export interface HostChange {
  t: number;
  kind: "plugin";
  what: string;
}

/** A host's reader. */
export interface SourceReader {
  host: HostName;
  /** The host's name, as a person reads it. */
  label: string;
  /** Where the host keeps its sessions on this machine: its one place, or
   * that of each home chosen. */
  homes(): string[];
  /** Reads these homes of the host in place of the one it uses; null for
   * that one again. A host without it has one home. */
  choose?(homes: readonly string[] | null): void;
  /** What the last `discover` found in each home chosen; null where none
   * was. */
  chosen?(): HomeRead[] | null;
  /** The folders it writes its sessions in as they run, under `homes`; all
   * of them unless given. */
  writes?(): string[];
  /** The sessions under `home`, or under each of `homes` where none is
   * given, the last changed first, each session once: see `copies`. */
  discover(home?: string): SessionSource[];
  /** Whether a session found may have started in the folder `dir` or one
   * under it, as far as discovery tells: true for each that did, but one the
   * host has moved since to a folder outside it and keeps where it moved;
   * and maybe for others, which the session's `cwd`, once read, tells apart. */
  mayHaveStartedIn(source: SessionSource, dir: string): boolean;
  /** Whether a session found may be of the project named `project`, as far
   * as discovery tells: true for each that is, but one the host has moved
   * since to another folder and keeps where it moved; and maybe for others,
   * which the session's `project`, once read, tells apart. */
  mayBelongTo(source: SessionSource, project: string): boolean;
  /** The project of a session found, read from as little of it as tells;
   * null where that little does not, and a full read must. */
  projectOf(source: SessionSource): string | null;
  /** The session this process runs in, by its id, where the host runs it and
   * says so; null where not. */
  current(): string | null;
  /** What changed in the host on this machine that its sessions do not
   * record, as far as the host keeps it: the plugins installed and updated. */
  changes?(): HostChange[];
  /** What the bytes of a line a read can do without, holding `holds`, say
   * of its calls: a superset of the calls and results its records hold. The
   * transcript it is a line of, `locator`, is given where it is known. */
  lineCalls(line: Buffer, holds: LineHolds, locator?: string): LineCalls;
  /** The id of the record of a session, or of its subagent `agent`, that a
   * reference names by another of its names, as a call by the step of its
   * result where the host names a call by its own step; null where `id` is
   * no such name. */
  named?(source: SessionSource, agent: string, id: string): string | null;
  /** A transcript's bytes as the host wrote its lines, where its files hold
   * them otherwise, such as compressed or in several files; of its start
   * only, as far as the first `head` bytes of its file, where given.
   * Without it, a transcript's bytes are its file's. */
  bytes?(locator: string, head?: number): Buffer;
  /** What a file of a session's, from byte `from` on, holds that another
   * session's may hold too: the ids of its records and of the sessions they
   * name, as a read that tells copies apart looks for them, each with the
   * lines that hold it, by where they start; and the end of the last line
   * read whole, from which a later call goes on. A host whose sessions say
   * what they copied has none. */
  keysOf?: (file: string, from: number) => { keys: Map<string, number[]>; to: number };
  /** What a read of a session depends on beside its own files: other
   * files, as those of the session it was forked from, where they are here;
   * and what else it takes, as its title from the host's list of them. */
  inputs?(source: SessionSource): { files: string[]; values: (string | null)[] };
  /** The types of record a session's history can hold: one named here that a
   * read does not hand on did not happen. */
  covers(source: SessionSource): readonly SourceRecord["type"][];
  /** The types of record a session of this host may hold whole, where
   * `covers` differs from one session to another, as Copilot's usage does;
   * left out, `covers` of any session says it. */
  mayCover?: readonly SourceRecord["type"][];
  /** The sessions given, in the order a read of them hands them on. */
  order(sources: SessionSource[]): SessionSource[];
  /** The files a session's records are read from, its subagents' included:
   * the locators its records and its coverage name. */
  files(source: SessionSource): string[];
  /** Reads the sessions' records, handing each on as it is read, in an order
   * the host's format needs, `order`'s: a session is read with those whose records it
   * may have copied, as a fork with its parent, which are read whether given
   * or not, so that a session gives the same records read alone as with the
   * others of its folder. Only the records of the sessions given are handed
   * on, and only their transcripts covered. Of a session read for another's
   * sake, only the lines that may hold a record a session given holds, or
   * name one, are read, and what the read answers of it is what those say.
   * `select` leaves lines of the sessions given unparsed: see
   * LineSelection; and `options` say whether the read is exact: see
   * ReadOptions. */
  read(
    sources: SessionSource[],
    onRecord: (record: SourceRecord) => void,
    select?: LineSelection,
    options?: ReadOptions,
  ): ReadResult;
  /** Whether its reads can follow: see ReadOptions. */
  follows?: boolean;
  /** Reads a transcript of a session as it grows, the session's own or a
   * subagent's, from about its last `last` bytes on, for what looks at the
   * present: see Tail. Null for one that no longer grows, as a compressed
   * one. A host without it writes no transcript that can be read so. */
  tail?(source: SessionSource, part: SubagentSource, last: number): Tail | null;
}
