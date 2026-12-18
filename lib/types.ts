// The shapes the build's parts hand each other: what it takes of the
// sessions' records, and what a plugin gives. The page's data is
// lib/data.ts's contract, which a plugin's kinds and resources are part of.
import type { Kind, ResourceItem, ResourceType } from "./data.ts";
import type { Touched } from "./files.ts";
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
  FAIL_PATTERNS?: Record<string, string>;
  FAIL_SUBS?: [string, string][];
  SKIP_DIRS?: string[];
  callDetail?(name: string, inp: Dict): string | null;
  callFields?(name: string, inp: unknown): F | null;
  resources?(calls: PluginCall<F>[], t0: number): ResourceType[];
  /** The state of its resources now, by their type's key, for the live page;
   * null where it cannot tell. */
  now?(): Promise<ResourcesNow | null>;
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
  side: boolean;
  detail: string;
  plugins: Record<string, unknown> | null;
  asks: boolean;
  cmd: string;
  agent: string;
  inp: unknown;
  /** The files its arguments name, each by its whole path where its folder
   * is known, and how it touched them. */
  files: Touched[];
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
