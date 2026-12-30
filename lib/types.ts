// The shapes the build's parts hand each other: what it takes of the
// sessions' records, and what a plugin gives. The page's data is
// lib/data.ts's contract, which a plugin's kinds and resources are part of.
import type { Kind, ResourceItem, ResourceType } from "./data.ts";
import type { Touched } from "./files.ts";
import type { Check } from "./checks.ts";
import type { CheckKind, CheckResult } from "./outcomes.ts";
import type { PromptKind, Session } from "./sources.ts";
import type { Dict } from "./text.ts";

export type { Kind, PromptKind, ResourceItem, ResourceType };

/** A call a plugin kept fields of, which its resources are made from. */
export interface PluginCall<F = unknown> {
  i: number;
  t: number;
  end: number;
  name: string;
  ok: boolean;
  project: number;
  cwd: string;
  fields: F;
}

/** A plugin: a module of plugins/, named in config.json's `plugins`. Each
 * export is optional but NAME and LABEL; plugins/pharo.ts says what each does. */
export interface Plugin<F = unknown> {
  NAME: string;
  LABEL: string;
  KINDS?: Kind[];
  kindOf?(name: string): number | null;
  serverLabel?(server: string): string | null;
  /** The tool a call is of, by one name, `mcp__server__tool`, whatever name
   * its host gives the server, and whichever tool of its own passed the call
   * on; null for a call of others' tools. A tool of another server that only
   * has the same name is another tool. */
  toolOf?(name: string, inp: unknown): string | null;
  FAIL_PATTERNS?: Record<string, string>;
  FAIL_SUBS?: [string, string][];
  FAIL_CLASS_SUBS?: [string, string][];
  /** Why a call of its tools failed, where the first line of its answer,
   * `text`, does not say it, as that of a call that does several things at
   * once; null where the answer tells no more. The message shows it after
   * that line. The text is given with its secrets blanked. */
  failReason?(name: string, text: string): string | null;
  SKIP_DIRS?: string[];
  callDetail?(name: string, inp: Dict): string | null;
  callFields?(name: string, inp: unknown): F | null;
  /** The kind of check a call of its tools is, as a test run; null for none.
   * Its call's own status says how it ended, unless checkPassed reads it. */
  checkOf?(name: string, inp: unknown): CheckKind | null;
  /** How a check of its tools ended, read from its answer's text, where its
   * call did not fail: true passed, false failed, null where it does not say.
   * It is given the answer's opening (lib/failures.ts, openingOf), which
   * is all the store keeps of it. */
  checkPassed?(name: string, inp: unknown, text: string): boolean | null;
  /** Whether a call of its tools changes the code, where it touches no file. */
  editsCode?(name: string, inp: unknown): boolean;
  resources?(calls: PluginCall<F>[], t0: number): ResourceType[];
  /** The state of its resources now, by their type's key, for the pages
   * served; null where it cannot tell. */
  now?(): Promise<ResourcesNow | null>;
  /** The resource a call of its tools names, by the name `now` gives it; null
   * where the call names none, undefined for a call of others' tools. The
   * live page knows by it which call uses which resource, where two may. */
  resourceOf?(name: string, inp: unknown): string | null | undefined;
  /** What one resource of each type `now` tells of is called, by the type's
   * key, for the live page: the key itself unless given. */
  RESOURCES?: Record<string, string>;
}

/** A resource type's items as they are now, by the type's key. */
export type ResourcesNow = Record<string, ResourceNow[]>;

export interface ResourceNow {
  /** The name calls give it. */
  name: string;
  /** What tells it apart from others of the same name, such as another project's. */
  key?: string;
  running: boolean;
  /** The sessions that used it, by the ids their host gives them, which place it in their project. */
  sessions: string[];
  /** When it was first seen running, and last seen, in seconds since 1970. */
  since?: number;
  until?: number;
  /** The latest calls that used it, and all that run, where they are known
   * before the transcripts tell. */
  calls?: ResourceCall[];
}

/** A call that used a resource, as the resource's keeper saw it. */
export interface ResourceCall {
  /** Its session, by the id its host gives it. */
  session: string;
  /** Its tool's own name, without its server's. */
  tool: string;
  /** When it was made, and answered, in seconds since 1970; no end while it
   * runs, or where that is not known. */
  t: number;
  end?: number;
  running: boolean;
  /** Whether it succeeded, once it ended, where known. */
  ok?: boolean;
}

/** A session read to its end: one with a record that has a time. */
export type StartedSession = Session & { folder: string; start: number; end: number };

/** A prompt: its session, time, kind and text as the page shows it, and the
 * branch and folder it was typed in, empty where not recorded. */
export interface Prompt {
  sid: string;
  /** Its message's id, where its host gave or named one. */
  id: string | null;
  t: number;
  kind: PromptKind;
  text: string;
  branch: string;
  cwd: string;
  /** Its number among the person's prompts in its session's whole
   * transcript, where its source holds only part of it. */
  n?: number;
}

/** A tool call as read. */
export interface Call {
  sid: string;
  /** Its id, as its host wrote or named it. */
  id: string;
  t: number;
  seq: number;
  name: string;
  /** The tool it is of, by the one name a plugin gives it, else its name. */
  tool: string;
  side: boolean;
  /** The turn it is in, by its id, as its reader gives it; null where it
   * gives none. */
  turn: string | null;
  detail: string;
  plugins: Record<string, unknown> | null;
  asks: boolean;
  cmd: string;
  agent: string;
  inp: unknown;
  /** The files its arguments name, each by its whole path where its folder
   * is known, and how it touched them. */
  files: Touched[];
  /** The check it runs, as a test run, or null. */
  check: Check | null;
  /** How its check ended, once its result is read. */
  checked: CheckResult | null;
  /** Whether a plugin says it edits the work; a file it edits in its
   * session's folder says so too, from `files`. */
  edits: boolean;
  /** A key of its whole arguments, to tell a call made again unchanged; ""
   * where they are not read. */
  args: string;
  /** Its work flags as a page holds them, where it was read from a page. */
  work: number | null;
}

/** A call's result: when it came, whether it failed, and why. */
export type Result = [t: number, failed: boolean, message: string | null];

/** A model request's usage: session, time, tokens in, out, read from the
 * cache, written to it, written for an hour, web searches, model, fast mode,
 * and of the output, the reasoning. */
export type Usage = [
  sid: string,
  t: number,
  i: number,
  o: number,
  cr: number,
  cw: number,
  cw1h: number,
  web: number,
  model: string,
  fast: boolean,
  reasoning: number,
];
