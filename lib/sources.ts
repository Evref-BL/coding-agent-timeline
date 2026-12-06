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
import { claude } from "./hosts/claude.ts";

/** A host whose sessions are read, by the one word that names it. */
export type HostName = "claude";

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
}

/** A subagent's transcript: the subagent's id in its session, and where. */
export interface SubagentSource {
  id: string;
  locator: string;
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
  /** Its project's name: the folder it worked in, or what the host's
   * folders say of it. */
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
  /** The agent's version, as its last record names it. */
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
 * what an agent told a subagent; or no one's words: `context`, what the host
 * gives the agent to read, `summary`, a compaction's summary of what came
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
  /** Whether it was read from another session's transcript, which copied it:
   * the same record as the original, seen again. */
  copied: boolean;
}

/** A turn starting: a prompt, and what the agent did for it until the next. */
export interface TurnRecord extends RecordBase {
  type: "turn";
  /** Its id: the host's where it records one, else its opening message's. */
  id: string;
  /** Whether its bounds are the reader's, from where the prompts are, rather
   * than recorded. */
  inferred: boolean;
  /** The id the host gives its prompt, where it records one, which needs not
   * be the turn's own: Claude Code's promptId, which a command and the prompt
   * after it may share. */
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
   * alone. Any other message's is its text as recorded. */
  text: string;
  /** The turn it is in, by the turn's id. */
  turn: string | null;
  /** Whether it was sent while the agent worked, and reached it within the
   * turn. */
  queued: boolean;
  /** The model's response it is part of, for an agent's message. */
  response: string | null;
  /** The folder and the git branch it was written in, where recorded. */
  cwd: string | null;
  branch: string | null;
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
}

/** A tool call's result. A result whose call is not read stays one. */
export interface ResultRecord extends RecordBase {
  type: "result";
  /** The call it answers, by its id. */
  call: string | null;
  outcome: "ok" | "error";
  /** What the tool answered, as recorded. Its time is when the host wrote it,
   * once the tool answered: from its call's, the time the call took,
   * waiting for the user's leave included. */
  content: unknown;
  turn: string | null;
  /** The subagent the call started, by its id, where the host names it. */
  subagent: string | null;
}

/** What a usage record's counts are of: one model response whole, one so far,
 * as a response written in parts repeats them, growing, or the session so far. */
export type UsageScope = "response" | "response-so-far" | "session-so-far";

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
  /** Whether it ran in fast mode. */
  fast: boolean;
  turn: string | null;
}

/** A compaction of the agent's context. */
export interface CompactionRecord extends RecordBase {
  type: "compaction";
  id: string | null;
  /** Whether it was asked for, or the host did it as the context filled. */
  manual: boolean;
  /** The context's size before it, in tokens; 0 where not recorded. */
  tokensBefore: number;
}

/** A model request that failed, which the host retries. */
export interface ApiErrorRecord extends RecordBase {
  type: "api-error";
  id: string | null;
  attempt: number;
  retries: number;
  /** Why, as a code: its HTTP status, or the connection's error code. */
  reason: string;
}

/** A pull request the host tied to the session. */
export interface LinkRecord extends RecordBase {
  type: "link";
  url: string | null;
}

/** A record, as a reader hands it on. */
export type SourceRecord =
  TurnRecord | MessageRecord | CallRecord | ResultRecord | UsageRecord | CompactionRecord | ApiErrorRecord | LinkRecord;

/** What was read of a transcript, and what of it was not. */
export interface Coverage {
  locator: string;
  /** Its session, and its subagent; empty for the session's own transcript. */
  session: string;
  agent: string;
  lines: number;
  /** Lines that are no JSON object: how many, and the first ones' numbers. */
  malformed: { count: number; lines: number[] };
  /** Records not read, by type: those the reader leaves, and those it does
   * not know. */
  unread: Record<string, number>;
  /** Records left for holding no time to place them at. */
  untimed: number;
  /** Why it could not be read, where it could not. */
  error: string | null;
}

/** What a read answers, beside the records it handed on. */
export interface ReadResult {
  sessions: Map<string, Session>;
  coverage: Coverage[];
}

/** A host's reader. */
export interface SourceReader {
  host: HostName;
  /** The host's name, as a person reads it. */
  label: string;
  /** Where the host keeps its sessions on this machine. */
  home(): string;
  /** The sessions under `home`, the host's own unless given, the last
   * changed first. */
  discover(home?: string): SessionSource[];
  /** Reads the sessions' records, handing each on as it is read, in an order
   * the host's format needs: a session is read with those whose records it
   * copied, as a fork with its parent. */
  read(sources: SessionSource[], onRecord: (record: SourceRecord) => void): ReadResult;
}

/** The readers, by host. */
export const READERS: Record<HostName, SourceReader> = { claude };
