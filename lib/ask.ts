// The commands an agent asks, defined once: each one's arguments, with
// their type and what they say, which the command line parses and the MCP
// server advertises, and what each answers. A mistake in the arguments is
// an ArgumentError, which each side words in its own spelling.
import path from "node:path";
import { filterArg, isMissing, parseRef, resolve, search, sessions, show } from "./access.ts";
import type { Scope } from "./access.ts";
import { BuildError } from "./errors.ts";
import { discover } from "./discovery.ts";
import type { Place } from "./discovery.ts";
import { ArgumentError } from "./errors.ts";
import { fieldNames } from "./filter.ts";
import { dayNumber, timeOf } from "./time.ts";
import { shippedPlugins } from "./build.ts";
import { page } from "./page.ts";
import { compare } from "./compare.ts";
import { summary } from "./summary.ts";
import { TRIGGERS, cost } from "./spend.ts";
import { calls, events, prs } from "./work.ts";
import { checksIn } from "./checks.ts";
import type { Plugin } from "./types.ts";
import { SLOW_CALL } from "./outcomes.ts";
import { files } from "./touched.ts";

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

const WHERE = {
  all: { type: "boolean", help: "every project's sessions, not only those started in the working folder or under it" },
  project: { type: "string", help: "the sessions of the project of this name, as sessions names it" },
  filter: {
    type: "string",
    help: `only the sessions that pass this filter, such as host:codex, model:opus-5.5 AND cost:>2, start:>=2026-12-01, duration:>2h or context:>500k, a value matching in part and in any case, /^lab$/ a whole value, file:lib/store.ts a file by its path from its session's folder or its end; its fields: ${fieldNames()}`,
  },
  since: {
    type: "time",
    help: "from a day, such as 2026-11-01, or a time, such as 2026-11-01T14:05, of this machine's zone, or 2026-11-01T14:05Z, of UTC",
  },
  until: { type: "time", help: "before a day, that day included, or a time" },
} as const satisfies Record<string, Arg>;
const SESSION = { type: "string", help: "one session's reference: its messages, and its subagents'" } as const;
const PAGE = {
  type: "string",
  help: "a page of the timeline, such as a session's report someone sent: its sessions instead of this machine's",
} as const;
const TOOL = {
  type: "list",
  help: "calls of these tools only, by their whole names in any case, * for any characters, such as LSP, mcp__scales__* or *weigh; note names those that no call is of, with the names like it",
} as const;
const ARGS = {
  type: "list",
  help: "calls whose arguments hold every word of one of these, matched as search matches",
} as const;
const FILE = {
  type: "list",
  help: "a file, by its whole path or the end of one, such as lib/store.ts, which any path ending with it matches",
} as const;
const REF = "a reference, such as claude:<session id>/<record id>, as an answer or a page gives it";

/** The commands, by name. */
export const COMMANDS = {
  sessions: {
    help: "The coding agent sessions on this machine, or on a page, the last active first: each one's reference, project, title, start, end, turns, and outcome: what came of its work, as the filter's outcome field reads it.",
    args: {
      ...WHERE,
      page: PAGE,
      limit: { type: "count", help: "at most this many sessions (default 20)" },
    },
  },
  search: {
    help: "The messages of the coding agent sessions on this machine, or on a page, that hold every word, newest first: each hit's reference, time, who said it and an excerpt. A word matches the start of a word, in any case.",
    takes: {
      name: "words",
      help: 'words to look for, optional with who or kind; "a phrase" in quotes matches as written',
    },
    args: {
      who: {
        type: "list",
        help: "whose words: user, agent, subagent, tool (the tools' results), host (what the host adds) or all (default user and agent)",
      },
      kind: { type: "list", help: "of these kinds only, such as command or error" },
      ...WHERE,
      session: SESSION,
      page: PAGE,
      limit: { type: "count", help: "at most this many hits (default 10)" },
    },
  },
  show: {
    help: "The turn around a reference: its prompt, the agent's text, each call with its arguments in short and its result; of a call named, its arguments whole, such as the exact command, with left.size the size that shows them where they are cut. For a session, its turns; for a subagent, what it was told, did and answered.",
    takes: { name: "ref", help: REF },
    args: {
      all: { type: "boolean", help: "accepted for convenience since a reference already looks in every folder" },
      size: { type: "count", help: "the most characters of JSON to answer (default 4000, 1000 at the least)" },
      page: PAGE,
    },
  },
  resolve: {
    help: "What a reference names, and where its transcript holds it, or why it cannot be found. For a call, page is its reference as the timeline page opens it.",
    takes: { name: "ref", help: REF },
    args: { page: PAGE },
  },
  calls: {
    help: "The tool calls of the coding agent sessions on this machine, or on a page, newest first, such as a command run before: each one's reference, which show takes to give its arguments whole, tool, what the agent said it is for (about), arguments in short, around the words of args where given, seconds until its result (secs), which hold what it waited for too, those before and after its start where the host noted it (beforeStart, afterStart), else those that other calls of its session overlap (overlapped), and whether it failed, with its failure class and message; a check's kind and how it ended, whether it edited the work, and the failed call it makes again; or counts of them. To find the slow tools, count by tool with ran: a row's secs may be mostly waits, and its ran are the seconds its calls ran, after their starts, or where none is noted, those that no other call overlaps. A tool that hosts name in several ways is one row, names listing them. starts says how many calls each rests on: how many starts are known, with the seconds before and after them, how many are unknown, with the seconds of theirs that others overlap, and how many of those ran alone, with their seconds.",
    args: {
      tool: TOOL,
      args: ARGS,
      full: {
        type: "boolean",
        help: "show whole commands or other arguments in args, with secrets blanked, when listing calls",
      },
      who: { type: "string", help: "agent (the session's own calls) or subagent" },
      failed: {
        type: "boolean",
        help: "only the calls that failed; by pattern, each form of failure with its newest call as example, or the one that ran longest with slow or ran",
      },
      file: { ...FILE, help: `calls that read, searched or edited this file: ${FILE.help}` },
      check: {
        type: "list",
        help: "only the checks of these kinds: test, build, lint or types; config.json's checks name a project's own commands",
      },
      slow: {
        type: "boolean",
        help: `only the calls of ${SLOW_CALL} seconds or more until the result, whatever they waited for, but not the person or subagents: a fast tool whose calls waited is among them, which ran leaves out; counted, as with ran`,
      },
      ran: {
        type: "boolean",
        help: `only the calls that ran ${SLOW_CALL} seconds or more themselves, after their start, or where none is noted, with no other call of the session open; counted, the rows that ran the longest come first, each with the call that ran longest as example`,
      },
      order: {
        type: "string",
        help: "rank the rows by calls (the default), secs or ran (the default with slow or ran), times counted by staying in order; or the calls listed by time (the default), secs or ran",
      },
      sizes: {
        type: "boolean",
        help: "also how large the tools' answers were, in characters of text: a call's size; counted, each row's answers, median, max and sum, with the call of the largest answer as example, but with slow, ran or an order by time taken",
      },
      by: {
        type: "list",
        help: "count by tool, day, week, hour, session, who (the sessions' own agents or their subagents), agent, project, failure (its class), pattern or check (its kind) instead; two, as day then tool",
      },
      split: { type: "time", help: "count each side of this time apart, with its sessions and turns" },
      ...WHERE,
      session: SESSION,
      page: PAGE,
      limit: { type: "count", help: "at most this many calls (default 20) or rows (default 50)" },
    },
  },
  files: {
    help: "The files the coding agent sessions on this machine read, searched or edited, most touched first: each one's project, path from its sessions' folder, how many sessions touched it, and how many calls read, searched and edited it, and read it again: its agent had read it, with no edit of it since. Given a file: the sessions that touched it, newest first, each with those counts, when it first edited the file, and the files it read or searched before that edit. A call's files are those its arguments name: a file tool's, a patch's, and a plain shell command's, such as cat, sed -n, rg or a > to a file.",
    args: {
      file: { ...FILE, help: `the sessions that touched this file instead: ${FILE.help}` },
      touch: { type: "list", help: "only these touches: read, search or edit" },
      ...WHERE,
      session: SESSION,
      limit: { type: "count", help: "at most this many files or sessions (default 20)" },
    },
  },
  cost: {
    help: "What the model requests of the coding agent sessions on this machine, or on a page, would cost at API list prices, to tell why some work cost what it did: their tokens of each kind (input, written to the cache, read from it, output) and what each kind cost, the mean and largest context sent, and the agents that made them with what their first requests cost; counted by who made them, the sessions' own agents or their subagents, or as asked, or one by one with a reference to each.",
    args: {
      who: { type: "string", help: "agent (the sessions' own requests) or subagent" },
      trigger: {
        type: "list",
        help: `only the requests that read this first since their agent's previous one: ${TRIGGERS.join(", ")}; never on a page, which does not hold it`,
      },
      prefix: {
        type: "count",
        help: "with by prompt, group by this many characters of the opening prompt (default 40)",
      },
      basis: {
        type: "string",
        help: "which requests --since and --until hold: requests (the default), those made in that time; or turns, all the requests of the turns started in it, their subagents' included; turns on a page by default",
      },
      by: {
        type: "list",
        help: "count by who (the default), agent, session, turn, prompt (its first characters), model, effort (how hard the model was asked to reason), project, day, week, hour or trigger, what each request read before it; two, as session then who; or request alone, each request a row; on a page, by turn by default, and never by model, effort or trigger, which a page does not hold",
      },
      order: {
        type: "string",
        help: "rank the rows by cost (the default), time, requests, tokens, input, cacheRead, cacheWrite, cacheWrite1h, output or context; times counted by stay in order",
      },
      of: {
        type: "string",
        help: "only the requests of this session, subagent or turn, by its reference or its prompt's",
      },
      split: { type: "time", help: "count each side of this time apart" },
      ...WHERE,
      session: SESSION,
      page: PAGE,
      limit: { type: "count", help: "at most this many rows (default 20)" },
    },
  },
  events: {
    help: "What changed on this machine, or in a page's sessions, newest first: plugins installed, the host's version, settings and guidance written, releases tagged. And, asked for by kind tools, by session or by tool, which tools the host took from an agent, gave back or added, and the MCP servers it did not reach: each with a reference that show opens, with what the agent did next.",
    args: {
      kind: {
        type: "list",
        help: "plugin, host, config, guidance or release; or tools, for what changed in the agents' tools: tools-lost, tools-back, tools-new, server-failed and instructions, each a kind too",
      },
      tool: { type: "list", help: "the changes of these tools only, * for any characters, such as mcp__scales__*" },
      by: { type: "list", help: "count by kind, session or day instead; two, as session then kind" },
      all: { type: "boolean", help: "every project's events: events looks at all of them unless told where" },
      project: { type: "string", help: "the changes of tools in the sessions of this project" },
      session: { type: "string", help: "the changes of tools in this session, by its reference, and its subagents" },
      filter: {
        type: "string",
        help: "the changes of tools in the sessions that pass this filter, as the others take it",
      },
      since: WHERE.since,
      until: WHERE.until,
      page: PAGE,
      limit: { type: "count", help: "at most this many events or rows (default 30)" },
    },
  },
  prs: {
    help: "The pull requests the sessions worked on, the last active first: the sessions whose calls ran on each one's branch, their turns, calls, failures and seconds, what places the calls and how many rest on one weak clue; the model requests placed on it and their cost at API list prices, by kind; the agent's time on it and the person's, their waits and replies; and from GitHub its title, state, dates, size, checks and reviews, and after a merge whether it was reverted or followed up within 14 days. A summary of all those kept, listed or not: how many by state, the time to merge, the median work, cost and time on one, how many lasted, and of those listed how many failed a check, each with how many it rests on; and what the requests in scope cost on the pull requests and on none.",
    args: {
      repo: { type: "string", help: "of this repository, owner/name or name" },
      state: { type: "string", help: "open, merged or closed" },
      tool: TOOL,
      args: ARGS,
      refresh: { type: "boolean", help: "ask GitHub everything again, not only what changed since it answered" },
      order: {
        type: "string",
        help: "rank them by active (the default, the last active first), cost, worktime or size",
      },
      ...WHERE,
      session: SESSION,
      limit: { type: "count", help: "at most this many pull requests (default 10)" },
    },
  },
  compare: {
    help: "Two ways of working compared, by what one unit of their work took: the sessions a filter keeps against those another keeps, or those it leaves; or the work before a time against the work after it. For each group, its sessions, a person's turns (a prompt and all the agent did up to the next, its subagents' work included) and merged pull requests, with the hosts, models and projects of its turns. For each measure, the median, or the share of units that have it, with its 95% interval from 6 units on and how many units it counts: of a turn, its cost at API list prices, tokens, requests, largest context, share of input read from the cache, the agent's time, the person's reply before it, and its time in slow calls and slow answers; the share of turns that ran subagents, asked the person, had a failed call, or made a failed call again with nothing edited between; and of the turns that edited the work, the share verified, its last check of each kind passed after its last edit; of a merged pull request, its cost, cost per 100 changed lines, the agent's time and the person's, and how many lasted 14 days. Costs are in US dollars, times in seconds. `apart` marks the measures whose two intervals share no value. The groups chose themselves: a difference says where to look, not what caused it.",
    args: {
      group: {
        type: "string",
        help: "the first group: the sessions that pass this filter, as --filter takes, such as host:codex or subagents:>0",
      },
      against: {
        type: "string",
        help: "the second group: the sessions that pass this filter; by default, those --group leaves",
      },
      split: { type: "time", help: "instead of filters, the work before this time against the work from it" },
      ...WHERE,
      session: SESSION,
      page: PAGE,
    },
  },
  summary: {
    help: "What the work of a time came to, in one answer: of the person's turns, as compare counts them, each where it started, whole, with its subagents' work, the projects and sessions they were in, their prompts, subagents, tool calls and failed ones, the agent's worktime and its waits for the person, in seconds, the model requests, tokens and cost at API list prices, in US dollars; and, each by its own time, as git and GitHub answer on this machine, the person's commits, pull requests opened and merged, and releases: for every session, all of them; for a narrower scope, those its sessions made; and the releases of the repositories they are in. Work outside a person's turn, such as a session another session's message opened, is left out: calls and cost count it. What is not known is left out: what git or GitHub did not answer, and with a page, which holds only what its build kept, the commits, pull requests and releases. Counted by project, host, day or week as asked, or either side of a time, such as this week against the one before.",
    args: {
      by: { type: "list", help: "count rows by project, host, day or week too" },
      split: {
        type: "time",
        help: "count each side of this time apart, a day or a time between since and until, such as a week's start, with since a week before it",
      },
      ...WHERE,
      session: SESSION,
      page: PAGE,
    },
  },
  page: {
    help: "Writes the timeline page of the sessions in scope, or of the work on a repository's pull requests, cut to the window and opening on it, with what the references name marked: answers its path, the address that opens it and what it holds. The page holds prompts: it is written outside the project, for the person to open.",
    args: {
      repo: {
        type: "string",
        help: "the sessions whose calls ran on this repository's pull requests, owner/name or name, with its commits, pull requests and releases alone",
      },
      mark: { type: "list", help: "references to mark, as the other tools and the page give them" },
      plugin: { type: "list", help: "plugins to build in, such as pharo" },
      depth: { type: "boolean", help: "keep each call's arguments and answer, as a report does" },
      changes: {
        type: "string",
        help: 'a JSON file of what the page leaves out or replaces, to share it: a list of {"ref", "part", "find", "text"}, as docs/agent-access.md says',
      },
      out: { type: "string", help: "the file to write, instead of a page in this package's cache folder" },
      ...WHERE,
      session: SESSION,
    },
  },
} as const satisfies Record<string, Command>;

export type CommandName = keyof typeof COMMANDS;

/** What a command was given: each argument as the caller gave it, a text
 * for a time or a count from the command line, a number for a count from a
 * tool call, a text or texts for a list. */
export type Given = Record<string, string | number | boolean | readonly string[] | undefined>;

/** Where the command runs: the folder it looks from, and the session
 * asking, whose current turn is the question itself; and the records files
 * whose sessions are read instead of this machine's, a folder or one. */
export interface Context {
  cwd?: string;
  current?: string;
  records?: string;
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

/** The words looked for, as a query: a text as it is, or the texts a shell
 * passes, of which one holding a space was "a phrase" whose quotes the shell
 * took. */
export function wordsOf(words: Given[string]): string {
  if (typeof words === "string") return words;
  if (!Array.isArray(words)) return "";
  return (words as readonly unknown[])
    .filter((p): p is string => typeof p === "string")
    .map((p) => (/\s/.test(p.trim()) && !p.includes('"') ? `"${p}"` : p))
    .join(" ");
}

/**
 * A command's answer: a plain object, a Missing (`isMissing`) where what it
 * names cannot be found; page's once it is written. An ArgumentError, or a
 * BuildError, for a mistake in what it was given.
 */
export function answer(name: CommandName, given: Given, context: Context = {}): object | Promise<object> {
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

  // A page and records files are found from the folder the command runs in,
  // and hold no session asking: its current turn is in neither.
  const from = path.resolve(context.cwd ?? process.cwd());
  const pageFile = str("page");
  if (pageFile !== undefined && !pageFile.trim()) throw new ArgumentError("takes a page's file", "page");
  if (context.records !== undefined && !context.records.trim())
    throw new BuildError("--records takes a folder of records files, or one file");
  const place: Place =
    pageFile !== undefined
      ? { page: path.resolve(from, pageFile) }
      : context.records !== undefined
        ? { records: path.resolve(from, context.records) }
        : {};
  // Found first, so that a reference may start with one of their hosts.
  if (place.records !== undefined) discover(place);
  const elsewhere = place.page !== undefined || place.records !== undefined;
  const scope: Scope = {
    ...place,
    // --all and --session agree: the session is looked for everywhere.
    all: given.session === undefined ? flag("all") : undefined,
    project: str("project"),
    session: str("session"),
    filter: filterArg(str("filter")),
    since: time("since"),
    until: time("until", true),
    ...(context.cwd !== undefined && { cwd: context.cwd }),
    current: elsewhere ? undefined : context.current || undefined,
  };
  const scopes = ["all", "project", "session"].filter(
    (k) => given[k] !== undefined && given[k] !== false && (k !== "all" || given.session === undefined),
  );
  if (scopes.length > 1) throw new ArgumentError("each say where to look: give one", scopes[0], scopes[1]);
  const limit = count("limit");
  // A filter's fields, and an outcome, are read with every plugin's rules
  // and the checks of config.json here, as a page built here would.
  const read = <T>(run: (scope: Scope, plugins: Plugin[]) => T): Promise<T> =>
    shippedPlugins().then((plugins) => run({ ...scope, reads: { plugins, checks: checksIn(from) } }, plugins));
  const filtered = <T>(run: (scope: Scope) => T): T | Promise<T> =>
    scope.filter === undefined ? run(scope) : read(run);
  switch (name) {
    case "sessions":
      return read((s) => sessions({ ...s, limit }));
    case "search": {
      const query = wordsOf(given.words);
      if (!query.trim() && !list("who").length && !list("kind").length)
        throw new ArgumentError('search takes the words to look for, such as price list or "a phrase", or who or kind');
      return filtered((s) => search({ ...s, query, who: list("who"), kinds: list("kind"), limit }));
    }
    case "calls": {
      const o = {
        ...scope,
        tools: list("tool"),
        args: list("args"),
        full: flag("full"),
        who: str("who"),
        failed: flag("failed"),
        files: list("file"),
        checks: list("check"),
        slow: flag("slow"),
        ran: flag("ran"),
        order: str("order"),
        sizes: flag("sizes"),
        by: list("by"),
        split: time("split"),
        limit,
      };
      // Every plugin's failure rules, checks and edits: they read its tools'
      // calls wherever they appear.
      return read((s, plugins) => calls({ ...o, ...s, plugins }));
    }
    case "files":
      return filtered((s) => files({ ...s, files: list("file"), touches: list("touch"), limit }));
    case "cost":
      return filtered((s) =>
        cost({
          ...s,
          who: str("who"),
          triggers: list("trigger"),
          basis: str("basis"),
          prefix: count("prefix"),
          by: list("by"),
          order: str("order"),
          of: str("of"),
          split: time("split"),
          limit,
        }),
      );
    case "events":
      return filtered((s) => events({ ...s, kinds: list("kind"), tools: list("tool"), by: list("by"), limit }));
    case "prs":
      // Which tool a call is of, a plugin may say.
      return (given.tool === undefined ? filtered : read)((s: Scope) =>
        prs({
          ...s,
          repo: str("repo"),
          state: str("state"),
          tools: list("tool"),
          args: list("args"),
          refresh: flag("refresh"),
          order: str("order"),
          limit,
        }),
      );
    case "summary":
      return read((s, plugins) => summary({ ...s, by: list("by"), split: time("split"), plugins }));
    case "compare":
      return read((s, plugins) =>
        compare({ ...s, group: str("group"), against: str("against"), split: time("split"), plugins }),
      );
    case "page":
      return filtered((s) =>
        page({
          ...s,
          repo: str("repo"),
          marks: list("mark"),
          plugins: list("plugin"),
          depth: flag("depth"),
          changes: str("changes"),
          out: str("out"),
        }),
      );
    case "show":
    case "resolve": {
      const ref = str("ref");
      if (ref === undefined || !ref.trim())
        throw new ArgumentError(`${name} takes a reference, such as claude:<session id>/<record id>`);
      parseRef(ref);
      return name === "show" ? show(ref, { size: count("size"), ...place }) : resolve(ref, place);
    }
  }
}

export { ArgumentError, isMissing };
