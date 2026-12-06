// The commands an agent asks, defined once: each one's arguments, with
// their type and what they say, which the command line parses and the MCP
// server advertises, and what each answers. A mistake in the arguments is
// an ArgumentError, which each side words in its own spelling: --since on
// the command line, since in a tool call.
import { isMissing, parseRef, resolve, search, sessions, show } from "./access.ts";
import type { Scope } from "./access.ts";
import { BuildError } from "./errors.ts";
import { dayNumber, timeOf } from "./time.ts";
import { calls, events, prs } from "./work.ts";

/** What an argument takes: a text, a flag, a whole number of 1 or more, a
 * day or a time, or texts, each given again or with commas. */
export type ArgType = "string" | "boolean" | "count" | "time" | "list";

export interface Arg {
  type: ArgType;
  /** What it says, for a tool's description: lower case, no full stop. */
  help: string;
}

export interface Command {
  /** What it answers, for a tool's description. */
  help: string;
  /** What it takes besides its arguments: the words looked for, or a
   * reference. */
  takes?: { name: "words" | "ref"; help: string };
  args: Record<string, Arg>;
}

/** A mistake in the arguments: `arg` names the argument, and `says` what it
 * takes, after its name. Without `arg`, `says` stands alone. */
export class ArgumentError extends BuildError {
  readonly says: string;
  readonly arg: string | undefined;
  readonly other: string | undefined;
  constructor(says: string, arg?: string, other?: string) {
    super(arg ? `${arg}${other ? ` and ${other}` : ""} ${says}` : says);
    this.says = says;
    this.arg = arg;
    this.other = other;
  }
  /** Its message, the arguments named as `spell` spells them. */
  worded(spell: (arg: string) => string): string {
    if (!this.arg) return this.says;
    return this.other ? `${spell(this.arg)} and ${spell(this.other)} ${this.says}` : `${spell(this.arg)} ${this.says}`;
  }
}

const WHERE = {
  all: { type: "boolean", help: "every project's sessions, not only those started in the working folder or under it" },
  project: { type: "string", help: "the sessions of the project of this name, as sessions names it" },
  since: { type: "time", help: "from a day, such as 2026-11-01, or a time, such as 2026-11-01T14:05" },
  until: { type: "time", help: "before a day, that day included, or a time" },
} as const satisfies Record<string, Arg>;
const SESSION = { type: "string", help: "one session's reference: its messages, and its subagents'" } as const;
const TOOL = {
  type: "list",
  help: "calls of these tools only, in any case, * for any end, such as LSP or mcp__pharo*",
} as const;
const ARGS = {
  type: "list",
  help: "calls whose arguments hold every word of one of these, matched as search matches",
} as const;
const REF = "a reference, such as claude:<session id>/<record id>, as an answer or a page gives it";

/** The commands, by name. */
export const COMMANDS = {
  sessions: {
    help: "This machine's coding agent sessions, the last active first: each one's reference, project, title, start, end and turns.",
    args: { ...WHERE, limit: { type: "count", help: "at most this many sessions (default 20)" } },
  },
  search: {
    help: "The messages of this machine's coding agent sessions that hold every word, newest first: each hit's reference, time, who said it and an excerpt. A word matches the start of a word, in any case.",
    takes: { name: "words", help: 'the words to look for; "a phrase" in quotes matches as written' },
    args: {
      who: {
        type: "list",
        help: "whose words: user, agent, subagent, tool (the tools' results), host (what the host adds) or all (default user and agent)",
      },
      kind: { type: "list", help: "of these kinds only, such as command or error" },
      ...WHERE,
      session: SESSION,
      limit: { type: "count", help: "at most this many hits (default 10)" },
    },
  },
  show: {
    help: "The turn around a reference: its prompt, the agent's text, each call with its arguments in short and its result. For a session, its turns; for a subagent, what it was told, did and answered.",
    takes: { name: "ref", help: REF },
    args: { size: { type: "count", help: "the most characters of JSON to answer (default 4000, 1000 at the least)" } },
  },
  resolve: {
    help: "What a reference names, and where its transcript holds it, or why it cannot be found. For a call, page is its reference as the timeline page opens it.",
    takes: { name: "ref", help: REF },
    args: {},
  },
  calls: {
    help: "The tool calls of this machine's coding agent sessions, newest first: each one's reference, tool, arguments in short, seconds until its result, and whether it failed; or counts of them.",
    args: {
      tool: TOOL,
      args: ARGS,
      who: { type: "string", help: "agent (the session's own calls) or subagent" },
      failed: { type: "boolean", help: "only the calls that failed" },
      by: { type: "list", help: "count by tool, day, week, hour, session or project instead; two, as day then tool" },
      split: { type: "time", help: "count each side of this time apart, with its sessions and turns" },
      ...WHERE,
      session: SESSION,
      limit: { type: "count", help: "at most this many calls or rows (default 20)" },
    },
  },
  events: {
    help: "What changed on this machine, newest first: plugins installed, the host's version, settings and guidance written, releases tagged.",
    args: {
      kind: { type: "list", help: "plugin, host, config, guidance or release" },
      since: WHERE.since,
      until: WHERE.until,
      limit: { type: "count", help: "at most this many events (default 20)" },
    },
  },
  prs: {
    help: "The pull requests the sessions worked on, the last active first: the sessions whose calls ran on each one's branch, their turns, calls, failures and seconds, and from GitHub its title, state, dates, checks and reviews.",
    args: {
      repo: { type: "string", help: "of this repository, owner/name or name" },
      state: { type: "string", help: "open, merged or closed" },
      tool: TOOL,
      args: ARGS,
      refresh: { type: "boolean", help: "ask GitHub again, not what it answered in the last 15 minutes" },
      ...WHERE,
      session: SESSION,
      limit: { type: "count", help: "at most this many pull requests (default 20)" },
    },
  },
} as const satisfies Record<string, Command>;

export type CommandName = keyof typeof COMMANDS;

/** What a command was given: each argument as the caller gave it, a text
 * for a time or a count from the command line, a number for a count from a
 * tool call, a text or texts for a list. */
export type Given = Record<string, string | number | boolean | readonly string[] | undefined>;

/** Where the command runs: the folder it looks from, and the session
 * asking, whose current turn is the question itself. */
export interface Context {
  cwd?: string;
  current?: string;
}

/** A time given as an argument, in seconds: a day starts at its local
 * midnight, and as an end, `until`, ends at the next. */
export function timeArg(arg: string, value: string, until = false): number {
  const v = value.trim();
  const day = /^\d{4}-\d{2}-\d{2}$/.test(v);
  const hour = /^.{10}[T ](\d{2}):(\d{2})(?::(\d{2}))?/.exec(v);
  const t = timeOf(v);
  if (
    t === null ||
    dayNumber(v.slice(0, 10)) === null ||
    (hour !== null && (+hour[1] > 23 || +hour[2] > 59 || +(hour[3] ?? 0) > 59))
  )
    throw new ArgumentError("takes a day, such as 2026-11-01, or a time, such as 2026-11-01T14:05", arg);
  return until && day ? new Date(new Date(t * 1000).setDate(new Date(t * 1000).getDate() + 1)).getTime() / 1000 : t;
}

/** A count given as an argument: a whole number, 1 or more. */
export function countArg(arg: string, value: string | number): number {
  const n = typeof value === "number" ? value : value.trim() === "" ? NaN : Number(value);
  if (!Number.isInteger(n) || n < 1) throw new ArgumentError("takes a whole number, 1 or more", arg);
  return n;
}

/**
 * A command's answer: a plain object, a Missing (`isMissing`) where what it
 * names cannot be found. An ArgumentError, or a BuildError, for a mistake
 * in what it was given.
 */
export function answer(name: CommandName, given: Given, context: Context = {}): object {
  const command: Command = COMMANDS[name];
  for (const k of Object.keys(given))
    if (given[k] !== undefined && !Object.hasOwn(command.args, k) && k !== command.takes?.name)
      throw new ArgumentError(`is not an argument of ${name}`, k);
  const str = (k: string) => {
    const v = given[k];
    if (v === undefined) return undefined;
    if (typeof v !== "string") throw new ArgumentError("takes a text", k);
    return v;
  };
  const list = (k: string): string[] => {
    const v = given[k];
    if (v === undefined) return [];
    if (typeof v === "string") return [v];
    if (Array.isArray(v) && v.every((x) => typeof x === "string")) return [...(v as string[])];
    throw new ArgumentError("takes a text or a list of texts", k);
  };
  const flag = (k: string) => {
    const v = given[k];
    if (v === undefined || typeof v === "boolean") return v === true;
    throw new ArgumentError("takes true or false", k);
  };
  const time = (k: string, until = false) => (str(k) === undefined ? undefined : timeArg(k, str(k)!, until));
  const count = (k: string) => {
    const v = given[k];
    if (v === undefined) return undefined;
    if (typeof v !== "string" && typeof v !== "number") throw new ArgumentError("takes a whole number, 1 or more", k);
    return countArg(k, v);
  };

  const scope: Scope = {
    all: flag("all"),
    project: str("project"),
    session: str("session"),
    since: time("since"),
    until: time("until", true),
    ...(context.cwd !== undefined && { cwd: context.cwd }),
    current: context.current || undefined,
  };
  const scopes = ["all", "project", "session"].filter((k) => given[k] !== undefined && given[k] !== false);
  if (scopes.length > 1) throw new ArgumentError("each say where to look: give one", scopes[0], scopes[1]);
  const limit = count("limit");
  switch (name) {
    case "sessions":
      return sessions({ ...scope, limit });
    case "search": {
      const words = given.words;
      const query = (typeof words === "string" ? [words] : Array.isArray(words) ? (words as string[]) : [])
        // A shell passes "a phrase" as one argument, its quotes gone.
        .map((p) => (/\s/.test(p.trim()) && !p.includes('"') ? `"${p}"` : p))
        .join(" ");
      if (!query.trim())
        throw new ArgumentError('search takes the words to look for, such as price list or "a phrase"');
      return search({ ...scope, query, who: list("who"), kinds: list("kind"), limit });
    }
    case "calls":
      return calls({
        ...scope,
        tools: list("tool"),
        args: list("args"),
        who: str("who"),
        failed: flag("failed"),
        by: list("by"),
        split: time("split"),
        limit,
      });
    case "events":
      return events({ kinds: list("kind"), since: scope.since, until: scope.until, limit });
    case "prs":
      return prs({
        ...scope,
        repo: str("repo"),
        state: str("state"),
        tools: list("tool"),
        args: list("args"),
        refresh: flag("refresh"),
        limit,
      });
    case "show":
    case "resolve": {
      const ref = str("ref");
      if (ref === undefined || !ref.trim())
        throw new ArgumentError(`${name} takes a reference, such as claude:<session id>/<record id>`);
      parseRef(ref);
      return name === "show" ? show(ref, { size: count("size") }) : resolve(ref);
    }
  }
}

export { isMissing };
