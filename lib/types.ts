// The shapes the build's parts hand each other: what the transcripts are read
// into, and what a plugin gives. They type the build as it is; the page's
// data has no written contract of its own yet.
import type { Dict } from "./text.ts";

/** A kind of call, in the page's legend: its name and its colour token. */
export interface Kind {
  n: string;
  c: string;
}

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

/** An item of a resource type: a lane in the page, keyed by project and name. */
export interface ResourceItem {
  n: string;
  p: number;
  [more: string]: unknown;
}

/** A plugin's kind of resource, such as Pharo images. */
export interface ResourceType {
  key: string;
  name: string;
  one: string;
  many: string;
  how: string[];
  items: ResourceItem[];
  calls: number[];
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
}

/** A prompt's kind, as classify reads it. */
export type PromptKind = "human" | "command" | "shell" | "peer" | "notification";

/** What the transcripts say of a session. A title is as the transcript holds
 * it, which is a string when Claude Code writes it. */
export interface SessionInfo {
  dir?: string;
  start?: number;
  end?: number;
  cwd?: string;
  cwds?: Set<string>;
  entry?: string;
  version?: string;
  said?: number[];
  fork?: [sid: string, t: number];
  title?: unknown;
  copiedTitle?: unknown;
  agentName?: unknown;
  copiedAgentName?: unknown;
}

/** A session read to its end: one with a record that has a time. */
export type StartedSession = SessionInfo & { dir: string; start: number; end: number };

/** A prompt: its session, time, kind and text, and the branch and folder it
 * was typed in, as the transcript holds them. */
export interface Prompt {
  sid: string;
  t: number;
  kind: PromptKind;
  text: string;
  branch: unknown;
  cwd: unknown;
}

/** A tool call as read. */
export interface Call {
  sid: string;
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
}

/** A call's result: when it came, whether it failed, and why. */
export type Result = [t: number, failed: boolean, message: string | null];

/** A model request's usage: session, time, tokens in, out, read from the
 * cache, written to it, written for an hour, web searches, model, fast mode. */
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
];
