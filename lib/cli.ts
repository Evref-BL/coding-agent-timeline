// The command line as functions: the timeline's own, with open, and report,
// which another tool can make its own report command of, giving the evidence
// it knows of this machine. Each answers the exit status instead of exiting.
import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import v8 from "node:v8";
import type { ParseArgsOptionsConfig } from "node:util";
import { filterArg, parseRef } from "./access.ts";
import { ArgumentError, COMMANDS, answer, isMissing, timeArg } from "./ask.ts";
import type { Arg, Command, CommandName, Given } from "./ask.ts";
import { chooseClaudeHomes, claudeHomesGiven, discoverAll, homesWarnings } from "./discovery.ts";
import { REPORT_PARTS, build, checkEvidence, ensureTemplate, openPage } from "./build.ts";
import type { Evidence, EvidenceGiven } from "./build.ts";
import type { LeftOut } from "./data.ts";
import { BuildError } from "./errors.ts";
import { exportRecords } from "./export-records.ts";
import { fieldNames } from "./filter.ts";
import type { Served } from "./serve.ts";
import { openFile, opener } from "./terminal.ts";
import { shortId } from "./sources.ts";
import { cut } from "./text.ts";
import { SLOW_CALL } from "./outcomes.ts";
import { findSession, recentSessions } from "./transcripts.ts";

const TIMELINE = "coding-agent-timeline";

const TIMELINE_OPTIONS = {
  since: { type: "string" },
  "no-github": { type: "boolean" },
  refresh: { type: "boolean" },
  reuse: { type: "boolean" },
  spans: { type: "boolean" },
  records: { type: "string" },
  open: { type: "boolean" },
  help: { type: "boolean", short: "h" },
} as const satisfies ParseArgsOptionsConfig;
const REPORT_OPTIONS = {
  session: { type: "string" },
  from: { type: "string" },
  to: { type: "string" },
  keep: { type: "string", multiple: true },
  evidence: { type: "string", multiple: true },
  plugin: { type: "string", multiple: true },
  out: { type: "string" },
  open: { type: "boolean" },
  help: { type: "boolean", short: "h" },
} as const satisfies ParseArgsOptionsConfig;
const RECORDS_OPTIONS = {
  out: { type: "string" },
  all: { type: "boolean" },
  project: { type: "string" },
  session: { type: "string" },
  filter: { type: "string" },
  since: { type: "string" },
  until: { type: "string" },
  help: { type: "boolean", short: "h" },
} as const satisfies ParseArgsOptionsConfig;
/** What page takes with --follow: what page takes, but what makes a file. */
const FOLLOW_OPTIONS = {
  follow: { type: "boolean" },
  all: { type: "boolean" },
  project: { type: "string" },
  session: { type: "string" },
  filter: { type: "string" },
  since: { type: "string" },
  plugin: { type: "string", multiple: true },
  depth: { type: "boolean" },
  "no-github": { type: "boolean" },
  port: { type: "string" },
  records: { type: "string" },
  help: { type: "boolean", short: "h" },
} as const satisfies ParseArgsOptionsConfig;
const LIVE_OPTIONS = {
  plugin: { type: "string", multiple: true },
  port: { type: "string" },
  help: { type: "boolean", short: "h" },
} as const satisfies ParseArgsOptionsConfig;
/** What every command that reads this machine's sessions takes, before the
 * command reads its own: see homesTaken. */
const HOME = "claude-home";
const HOME_OPTIONS = { [HOME]: { type: "string", multiple: true } } as const satisfies ParseArgsOptionsConfig;
const OPEN_OPTIONS = {
  out: { type: "string" },
  open: { type: "boolean" },
  help: { type: "boolean", short: "h" },
} as const satisfies ParseArgsOptionsConfig;
/** The command line's options of an agent's command, from its arguments. */
function askOptions(name: CommandName): ParseArgsOptionsConfig {
  const options: ParseArgsOptionsConfig = { help: { type: "boolean", short: "h" }, records: { type: "string" } };
  for (const [k, a] of Object.entries(COMMANDS[name].args as Record<string, Arg>))
    options[k] =
      a.type === "boolean" ? { type: "boolean" } : { type: "string", ...(a.type === "list" && { multiple: true }) };
  return options;
}

const reportSynopsis = (
  command: string,
  indent: number,
) => `${command} [--session ID] [--from TIME] [--to TIME] [--keep PARTS]
${" ".repeat(indent + command.length + 1)}[--evidence FILE]... [--plugin NAME]... [--out FILE] [--open]`;
const timelineSynopsis = () => `usage: ${TIMELINE} [--since DAY] [--no-github] [--refresh] [--reuse] [--spans] [--open]
       ${" ".repeat(TIMELINE.length)} [--records PATH | --claude-home DIR...]
       ${reportSynopsis(`${TIMELINE} report`, 7)}
       ${TIMELINE} open FILE [--out FILE] [--open]
       ${TIMELINE} sessions [--all | --project NAME] [--filter QUERY] [--since TIME] [--until TIME] [--limit N]
       ${" ".repeat(TIMELINE.length)}          [--page FILE]
       ${TIMELINE} search WORDS... [--who WHO]... [--kind KIND]... [--page FILE]
       ${" ".repeat(TIMELINE.length)}        [--all | --project NAME | --session REF] [--filter QUERY] [--since TIME] [--until TIME]
       ${" ".repeat(TIMELINE.length)}        [--limit N]
       ${TIMELINE} show REF [--size CHARS] [--page FILE]
       ${TIMELINE} resolve REF [--page FILE]
       ${TIMELINE} calls [--tool NAME]... [--args WORDS]... [--who WHO] [--failed] [--file PATH]... [--check KIND]...
       ${" ".repeat(TIMELINE.length)}       [--slow] [--ran] [--order ORDER] [--sizes] [--by DIM]... [--split TIME] [--all | --project NAME | --session REF] [--filter QUERY] [--since TIME]
       ${" ".repeat(TIMELINE.length)}       [--until TIME] [--limit N] [--page FILE]
       ${TIMELINE} files [--file PATH]... [--touch TOUCH]...
       ${" ".repeat(TIMELINE.length)}       [--all | --project NAME | --session REF] [--filter QUERY] [--since TIME] [--until TIME]
       ${" ".repeat(TIMELINE.length)}       [--limit N]
       ${TIMELINE} cost [--who WHO] [--trigger TRIG]... [--basis BASIS] [--by DIM]... [--order ORDER] [--of REF] [--split TIME]
       ${" ".repeat(TIMELINE.length)}      [--all | --project NAME | --session REF] [--filter QUERY] [--since TIME] [--until TIME]
       ${" ".repeat(TIMELINE.length)}      [--limit N] [--page FILE]
       ${TIMELINE} events [--kind KIND]... [--tool NAME]... [--by DIM]... [--project NAME | --session REF] [--filter QUERY]
       ${" ".repeat(TIMELINE.length)}        [--since TIME] [--until TIME] [--limit N] [--page FILE]
       ${TIMELINE} prs [--repo NAME] [--state STATE] [--tool NAME]... [--args WORDS]... [--refresh] [--order ORDER]
       ${" ".repeat(TIMELINE.length)}     [--all | --project NAME | --session REF] [--filter QUERY] [--since TIME] [--until TIME]
       ${" ".repeat(TIMELINE.length)}     [--limit N]
       ${TIMELINE} compare (--group QUERY [--against QUERY] | --split TIME)
       ${" ".repeat(TIMELINE.length)}         [--all | --project NAME | --session REF] [--filter QUERY] [--since TIME] [--until TIME]
       ${" ".repeat(TIMELINE.length)}         [--page FILE]
       ${TIMELINE} summary [--by DIM] [--split TIME]
       ${" ".repeat(TIMELINE.length)}         [--all | --project NAME | --session REF] [--filter QUERY] [--since TIME] [--until TIME]
       ${" ".repeat(TIMELINE.length)}         [--page FILE]
       ${TIMELINE} page [--repo NAME] [--mark REF]... [--plugin NAME]... [--depth] [--changes FILE] [--out FILE]
       ${" ".repeat(TIMELINE.length)}      [--all | --project NAME | --session REF] [--filter QUERY] [--since TIME] [--until TIME]
       ${TIMELINE} page --follow [--all | --project NAME | --session REF] [--filter QUERY] [--since TIME]
       ${" ".repeat(TIMELINE.length)}      [--plugin NAME]... [--depth] [--no-github] [--port N] [--records PATH]
       ${TIMELINE} live [--plugin NAME]... [--port N]
       ${TIMELINE} records --out FOLDER [--all | --project NAME | --session REF] [--filter QUERY]
       ${" ".repeat(TIMELINE.length)}         [--since TIME] [--until TIME]
       ${TIMELINE} mcp [--project-env NAME] [--records PATH | --claude-home DIR...]`;

/** Text cut into lines of `width` at most, at spaces. */
const wrap = (text: string, width = 78) =>
  text
    .split(" ")
    .reduce((lines: string[], w) => {
      const last = lines.at(-1);
      if (last && last.length + 1 + w.length <= width) lines[lines.length - 1] = `${last} ${w}`;
      else lines.push(w);
      return lines;
    }, [])
    .join("\n");

/** An option's lines of the help: its name, and what it does beside it. */
const option = (name: string, text: string) =>
  wrap(text, 78 - 19)
    .split("\n")
    .map((line, i) => (i ? " ".repeat(19) : `  ${name}`.padEnd(19)) + line)
    .join("\n");

const reportHelp = (
  name: string,
  plugins: string[] | null = null,
  folder: string | null = null,
) => `${wrap(`${name} builds the page of one session, with each call's arguments and \
answer, as report-<id>.html in ${folder ?? "the current folder"}. It also holds what this machine runs: its system, its \
processor and the agent's version, and what the tools that ran say of it, such as their versions and logs. \
The home folder reads ~ in it, and strings shaped like secrets, emails, your name and the machine's are \
blanked, as a best effort. Its export, in the page, saves what you tick of it as a report to send to the maintainers who ask for it, never to post in public; without \
--keep, the page holds the session's prompts and answers too: keep it on this machine.`)}

  --session ID     the session: its id as the list shows it, or \`latest\`, the
                   last one active. Without it, the recent ones are listed.
  --from TIME      keep only what ran from then on: 14:05 on the session's
  --to TIME        first day, or a day and time, such as 2026-11-03T14:05; and
                   up to then
  --keep PARTS     write the report to send: the calls, their tools, times
                   and flags, what this machine runs, and of the parts below
                   only those named, with commas:
                     prompts   the prompts' text
                     answers   the agent's answers
                     titles    the session's title
                     branches  the git branch of each prompt
                     details   each call's command or path
                     fails     each failed call's message
                     depth     each call's arguments and answer
                     logs      the logs the evidence holds
                   or all, or none
  --evidence FILE  what a tool says of this machine, as JSON:
                   {"source": "the tool", "sections": [{"title": "Versions",
                   "facts": [["label", "value"]]}, {"title": "A log", "text":
                   "…"}]}; may be given again
  --plugin NAME    a plugin to build in, such as pharo; may be given again
                   (default: ${plugins ? plugins.join(", ") || "none" : "config.json's `plugins`, if the folder has one"})
  --out FILE       write the page there instead
  --open           open the page once written, in the app that opens .html
                   files`;

const timelineHelp = () => `${timelineSynopsis()}

Builds timeline.html in the current folder: every session of Claude Code,
Codex, Copilot and Antigravity on this machine, the commits, pull requests and
releases they led to, and what the plugins named in the folder's config.json add. The page and .data.json hold
your prompts: keep them on this machine.

options:
  --since DAY   read git and the forges from this day on, such as 2026-10-01
                (default: config.json's \`since\`, else the first session's day)
  --no-github   skip GitHub and GitLab, even when config.json names them
  --refresh     ask git and GitHub everything again, not only what may have
                changed
  --reuse       rebuild the page from the last run's data
  --spans       also write the calls as an agent host's OpenTelemetry spans,
                in spans/host.jsonl
  --open        open the page once written, in the app that opens .html files
  --records PATH
                read the sessions of these records files, a folder's or one
                file's, instead of this machine's: every command that answers
                an agent, page and mcp take it too. docs/records.md describes
                the files, which any tool can write
  --claude-home DIR
                read the sessions of this home of Claude Code, such as
                ~/.claude, instead of the one it uses here; given again, of
                each. Every command but open takes it, and mcp for all its
                tools. An answer's scope names each home, how many sessions
                it holds and why one could not be read. Codex's, Copilot's
                and Antigravity's sessions are read once, whatever the homes
  -h, --help    show this help

${reportHelp("report")}

${wrap(
  "open FILE writes a page of the timeline that someone sent you, such as a session's report, as opened-<name> \
in the current folder. It reads only the data the file holds, and writes it into this version's page, which runs \
its own script and nothing else: nothing the sender wrote runs on your machine.",
)}

  --out FILE       write the page there instead
  --open           open it once written, in the app that opens .html files

${wrap(
  "sessions, search, show, resolve, calls, files, cost, events and prs answer an agent's questions about this machine's past sessions, or a page's, \
in one line of JSON. They tell the person's own words from what the host adds to them, name each session, message and call by \
a reference that show and resolve take back, and blank strings shaped like secrets. docs/agent-access.md says what \
each answers. page writes the timeline page of what they found, for the person to open. records writes the sessions \
in scope as records files in the folder --out names: whole, or their records in --since and --until.",
)}

  sessions         the sessions, the last active first: each one's reference,
                   title, start, end, turns and outcome
  search WORDS...  the messages that hold every word, newest first: a word
                   matches the start of a word, in any case, and "a phrase" in
                   quotes, one argument, matches as written
  --who WHO        whose words: user, agent, subagent, tool (the tools'
                   results) or host (what the host adds); may be given again
                   (default: user and agent)
  --kind KIND      of this kind only, such as command or error; may be given
                   again
  --all            every project's sessions, not only those started in the
                   current folder or under it
  --project NAME   the sessions of the project of this name
${option(
  "--filter QUERY",
  `only the sessions that pass this query, such as host:codex, model:opus-5.5 AND cost:>2, start:>=2026-12-01, duration:>2h or context:>500k. Join field:value terms with AND, OR, NOT or - and parentheses; values match in part and in any case, /^lab$/ matches a whole value, file:lib/store.ts a file by its path from its session's folder or its end, and numbers compare with >, < or a range in brackets. Its fields: ${fieldNames()}`,
)}
  --session REF    one session alone, and its subagents
  --since TIME     from a day, such as 2026-11-01, or a time, such as
  --until TIME     2026-11-01T14:05, of this machine's zone unless it ends
                   in Z, as UTC; and before then, the day given included
  --limit N        at most N hits (default 10) or sessions (default 20)
  --page FILE      the sessions of a page of the timeline, such as a session's
                   report someone sent, instead of this machine's; not for prs
                   or page
  show REF         the turn around a reference: its prompt, the agent's text,
                   the calls with their arguments in short and their results;
                   of a call, its arguments whole, such as the exact command;
                   for a session, its turns
  --size CHARS     how many characters of JSON to print at most (default 4000,
                   1000 at the least); left.size in an answer is the one that
                   shows whole what the reference names
  resolve REF      what a reference names, and where, or why it cannot be found
  calls            the calls, newest first, such as a command run before:
                   each one's reference, tool, what the agent said it is
                   for, arguments in short, seconds until its result, and
                   before and after its start where the host noted it,
                   else those that other calls of its session overlap,
                   whether it failed and why, a check's kind and how it
                   ended, whether it edited the work, and the failed call it
                   makes again
  --tool NAME      calls of this tool only, in any case, * for any
                   characters, such as LSP, 'mcp__scales__*' or '*weigh';
                   may be given again
  --full           calls: give the whole command or arguments in args
  --args WORDS     calls whose arguments hold every word, matched as search
                   matches them, each shown around those words; given again,
                   those holding either
  --who WHO        calls and cost: agent (the session's own) or subagent
  --failed         only the calls that failed; with --by pattern, each form
                   of failure and its newest call as its example
  --check KIND     calls: only the checks of this kind, test, build, lint or
                   types; may be given again
  --slow           calls: only those of ${SLOW_CALL} seconds or more until their
                   result, not waiting for the person or for subagents,
                   whatever else they waited for; counted, as with --ran
  --ran            calls: only those that ran ${SLOW_CALL} seconds or more themselves:
                   after their start, or where none is noted, with no other
                   call of the session open; with --by, the rows that ran
                   the longest first, each with the call that ran longest:
                   --ran --by tool finds the slow tools
  --sizes          calls: also how large the tools' answers were, in
                   characters of text: a call's size; with --by, each row's
                   median, max and sum, and its largest answer's call as its
                   example
  --file PATH      calls and files: of this file, by its whole path or the
                   end of one, such as lib/store.ts; may be given again
  --by DIM         count the calls by tool, day, week, hour, session, who,
                   agent, project, failure (its class), pattern or check
                   (its kind) instead; may be given twice, as day then tool
  --split TIME     count each side of a time apart, with its sessions and
                   turns, by tool unless --by says otherwise
  files            the files the calls read, searched or edited, most touched
                   first, and how often an agent read one again with no edit
                   between; with --file, the sessions that touched it, each
                   with the files it read or searched before it first edited
                   it
  --touch TOUCH    files only: read, search or edit; may be given again
  cost             what the model requests would cost at API list prices:
                   their tokens of each kind and what each kind cost, their
                   context, and the agents that made them with what their
                   first requests cost; by who made them, the sessions' own
                   agents or their subagents
  --prefix N       cost: group by the first N characters with --by prompt
  --trigger TRIG   cost: only the requests that read this first since their
                   agent's previous one: prompt, peer, notification, task,
                   follow-up, compaction, subagent, tool, context or none;
                   may be given again
  --basis BASIS    cost: which requests --since and --until hold: requests,
                   those made in that time (the default); or turns, all
                   the requests of the turns started in it, as on a page
  --by DIM         cost: count by who, agent, session, turn, model, effort,
                   project, day, week, hour or trigger instead; may be given
                   twice; or by request alone, each request a row with its
                   reference
  --order ORDER    calls: rank the rows by calls (the default), secs or ran
                   (the default with --slow or --ran), or the calls listed
                   by time (the default), secs or ran; cost: rank the rows
                   by cost (the default), time, requests, tokens, input,
                   cacheRead, cacheWrite, cacheWrite1h, output or context;
                   prs: by active (the default), cost, worktime or size
  --of REF         cost: only the requests of this session, subagent or turn
  --split TIME     cost: count each side of a time apart
  events           what changed on this machine, newest first: plugins
                   installed, the host's version, settings and guidance
                   written, releases tagged; and with --kind tools, the
                   tools that the host took from an agent, gave back or
                   added, and the MCP servers it did not reach, each with a
                   reference: show opens it, with what the agent did next
  --kind KIND      events: plugin, host, config, guidance or release; or
                   tools, for tools-lost, tools-back, tools-new,
                   server-failed and instructions, each a kind too; may be
                   given again
  --tool NAME      events: the changes of this tool only, as for calls;
                   --session, --project and --filter say whose tools
  --by DIM         events: count by kind, session or day; may be given twice
  prs              the pull requests the sessions worked on, the last active
                   first: the sessions whose calls ran on each one's branch,
                   their turns, calls, failures and seconds, what places the
                   calls and how many rest on one weak clue; the requests on
                   it, their cost, the agent's time and the person's; and
                   from GitHub its title, state, dates, size, checks and
                   reviews, and after a merge whether it lasted; and a
                   summary of all those kept, time to merge, median work,
                   cost and time, how many lasted, and of those listed,
                   failed checks
  --repo NAME      prs and page: of this repository, owner/name or name
  --state STATE    prs only: open, merged or closed
  --refresh        prs only: ask GitHub everything again, not only what
                   changed since it answered
  compare          two ways of working, by what a unit of their work took: a
                   person's turn and a merged pull request; for each group,
                   what it holds, and for each measure, the median, its 95%
                   interval and how many units it counts, apart where the
                   two intervals share no value
  --group QUERY    compare: the first group, the sessions that pass this
                   query, as --filter takes
  --against QUERY  compare: the second group, the sessions that pass this
                   query; by default, those --group leaves
  --split TIME     compare: the work before a time against the work from it
  summary          what the work of a time came to: of the person's turns,
                   as compare counts them, the projects, sessions, prompts,
                   subagents, calls and failed ones, the agent's worktime
                   and waits, model requests, tokens and cost; and the
                   person's commits, pull requests opened and merged, and
                   the releases: all of them for every session, else those
                   the sessions made and their repositories' releases
  --by DIM         summary: count rows by project, host, day or week too
  --split TIME     summary: count each side of a time apart, such as this
                   week against the one before
  page             the timeline page of the sessions in scope, or with --repo
                   of the work on its pull requests, cut to the window and
                   opening on it, outside the project: its path, the address
                   that opens it, and what it holds
  --mark REF       page only: mark what the reference names; may be given
                   again
  --plugin NAME    page only: build this plugin in, such as pharo; may be
                   given again. With --follow, those config.json names where
                   none is given
  --depth          page only: keep each call's arguments and answer
  --changes FILE   page only: leave out or replace what this JSON file lists,
                   to share the page; docs/agent-access.md says how
  --out FILE       page only: write it there, not in this package's cache
                   folder
  --follow         page only: serve the page on this machine instead of
                   writing it, built again as its sessions' transcripts grow,
                   until the command stops: its address, which holds a key.
                   It holds the last 24 hours, or since --since, or all of
                   one session, and follows the present until moved back in
                   time
  --port N         page --follow only: serve on this port, 4343 by default;
                   0 for any free one
  live             serve the live page on this machine, until the command
                   stops: its address, which holds a key. It shows what the
                   agents do now: the sessions, the resources they use, the
                   messages between them and the latest calls
  --plugin NAME    live only: ask this plugin which resources are in use, such
                   as pharo; may be given again. Those config.json names
                   where none is given
  --port N         live only: serve on this port, 4342 by default; 0 for any
                   free one
  mcp              serve these commands as an MCP server's tools over stdio
  --project-env V  mcp only: look from the folder in the variable V, such as
                   CLAUDE_PROJECT_DIR, not the folder it runs in`;

/** A command's answer to a mistake in its arguments: what is wrong, in one
 * line, and status 2. --help gives the usage. */
function usageError(command: string, message: string): number {
  process.stderr.write(`${command}: ${message}; --help says more\n`);
  return 2;
}

/** What a mistake in the arguments is, in one line. An option's value that
 * starts with a dash reads as another option, so it is given after a `=`. */
function argumentProblem(e: unknown): string {
  const { message } = e as Error;
  const name = /^Option '(-[^' ]+)/.exec(message)?.[1];
  if (name && /argument is ambiguous/.test(message))
    return `${name} takes a value: for one that starts with a dash, write ${name}=VALUE`;
  if (name && /argument missing/.test(message)) return `${name} takes a value`;
  return message.replace(/\s*\n\s*/g, " ");
}

/** The option an unknown-option error names, or null. */
const unknownOption = (e: unknown) => {
  const { code, message } = e as NodeJS.ErrnoException;
  return code === "ERR_PARSE_ARGS_UNKNOWN_OPTION" ? (/'([^']+)'/.exec(message)?.[1] ?? null) : null;
};

/** Opens the page written, as --open asks, or says it cannot: the page is
 * written all the same. */
async function show(page: string): Promise<void> {
  if (!(await openFile(page)))
    process.stderr.write(`cannot open the page: ${opener(page)[0]} did not start; open it in a browser\n`);
}

/** Runs what failed with a BuildError as a message and status 1. */
async function running(work: () => Promise<void>): Promise<number> {
  try {
    await ensureTemplate();
    await work();
    return 0;
  } catch (e) {
    if (!(e instanceof BuildError)) throw e;
    process.stderr.write(e.message + "\n");
    return 1;
  }
}

const tokensOf = (argv: string[]) =>
  parseArgs({
    args: argv,
    options: { ...TIMELINE_OPTIONS, ...REPORT_OPTIONS, ...HOME_OPTIONS },
    allowPositionals: true,
    strict: false,
    tokens: true,
  }).tokens;

/** Chooses the homes of Claude Code that --claude-home names, whichever the
 * command, and answers the arguments without them; the one Claude Code uses
 * here where it names none. An ArgumentError for a value that names none, or
 * beside what says where the sessions are itself. */
function homesTaken(argv: string[]): string[] {
  const tokens = tokensOf(argv);
  const homes: string[] = [];
  const taken = new Set<number>();
  for (const t of tokens) {
    if (t.kind !== "option" || t.name !== HOME) continue;
    if (!t.value?.trim() || (!t.inlineValue && t.value.startsWith("-")))
      throw new ArgumentError("takes a home of Claude Code, a folder such as ~/.claude", HOME);
    homes.push(t.value);
    taken.add(t.index);
    if (!t.inlineValue) taken.add(t.index + 1);
  }
  if (homes.length) {
    const other = tokens.find((t) => t.kind === "option" && ["page", "records", "reuse"].includes(t.name));
    if (other?.kind === "option")
      throw new ArgumentError("each say where the sessions are: give one", HOME, other.name);
    if (tokens.find((t) => t.kind === "positional")?.value === "open")
      throw new ArgumentError("is not open's: a page holds its sessions", HOME);
  }
  chooseClaudeHomes(homes.length ? homes : null);
  return argv.filter((_, i) => !taken.has(i));
}

/** Says on stderr which of the homes chosen are not read whole, which no
 * answer of a command that prints no JSON would say. */
function warnOfHomes(): void {
  if (!claudeHomesGiven()) return;
  discoverAll();
  for (const w of homesWarnings()) process.stderr.write(`${w}\n`);
}

/**
 * The timeline's command line: `argv` without node and the script. Answers
 * the exit status.
 */
export async function main(argv: string[]): Promise<number> {
  let tokens;
  try {
    argv = homesTaken(argv);
    tokens = tokensOf(argv);
  } catch (e) {
    return usageError(TIMELINE, e instanceof ArgumentError ? e.worded((a) => `--${a}`) : argumentProblem(e));
  }
  const first = tokens.find((t) => t.kind === "positional");
  if (first?.value === "report") {
    return report(
      argv.filter((_, i) => i !== first.index),
      { command: `${TIMELINE} report`, synopsisIndent: 7, own: true },
    );
  }
  if (first?.value === "open") return open(argv.filter((_, i) => i !== first.index));
  if (first?.value === "records") return records(argv.filter((_, i) => i !== first.index));
  if (first?.value === "mcp") return mcp(argv.filter((_, i) => i !== first.index));
  if (first?.value === "live") return live(argv.filter((_, i) => i !== first.index));
  if (first?.value === "page" && tokens.some((t) => t.kind === "option" && t.name === "follow"))
    return follow(argv.filter((_, i) => i !== first.index));
  if (first && Object.hasOwn(COMMANDS, first.value))
    return ask(
      first.value as CommandName,
      argv.filter((_, i) => i !== first.index),
    );
  let args, positionals;
  try {
    ({ values: args, positionals } = parseArgs({ args: argv, allowPositionals: true, options: TIMELINE_OPTIONS }));
  } catch (e) {
    const option = unknownOption(e);
    const name = option?.replace(/^-+/, "");
    return usageError(
      TIMELINE,
      name && Object.hasOwn(REPORT_OPTIONS, name)
        ? `${option} is not an option of the timeline; report takes it`
        : argumentProblem(e),
    );
  }
  if (args.help) {
    process.stdout.write(timelineHelp() + "\n");
    return 0;
  }
  if (positionals.length) return usageError(TIMELINE, `no command ${JSON.stringify(positionals[0])}`);
  if (blank(args.records)) return usageError(TIMELINE, NO_RECORDS);
  return running(async () => {
    warnOfHomes();
    const page = await build({
      since: args.since,
      github: !args["no-github"],
      refresh: args.refresh,
      reuse: args.reuse,
      spans: args.spans,
      records: args.records,
    });
    if (args.open) await show(page);
  });
}

const blank = (given: string | undefined) => given !== undefined && !given.trim();
const NO_RECORDS = "--records takes a folder of records files, or one file";

/** The mcp command: serves the agent's commands as MCP tools over stdio,
 * from the folder it runs in, or the folder `--project-env NAME` holds. */
async function mcp(argv: string[]): Promise<number> {
  const synopsis = `usage: ${TIMELINE} mcp [--project-env NAME] [--records PATH | --claude-home DIR...]`;
  let args;
  try {
    ({ values: args } = parseArgs({
      args: argv,
      options: {
        "project-env": { type: "string" },
        records: { type: "string" },
        help: { type: "boolean", short: "h" },
      },
    }));
  } catch (e) {
    return usageError(`${TIMELINE} mcp`, argumentProblem(e));
  }
  if (args.help) {
    process.stdout.write(`${synopsis}\n\n${MCP_HELP}\n`);
    return 0;
  }
  const env = args["project-env"];
  const cwd = env ? process.env[env] || undefined : undefined;
  // A host's log shows what a server writes on stderr.
  if (env && !cwd) process.stderr.write(`${TIMELINE} mcp: ${env} is not set: looking from ${process.cwd()}\n`);
  const { serve } = await import("./mcp.ts");
  if (blank(args.records)) return usageError(`${TIMELINE} mcp`, NO_RECORDS);
  serve({
    cwd,
    current: process.env.CLAUDE_CODE_SESSION_ID,
    ...(args.records !== undefined && { records: path.resolve(args.records) }),
  });
  return 0;
}

const MCP_HELP = wrap(
  "Serves the commands that answer an agent's questions, and page, as an MCP server's tools over stdio, each answering \
as the command does. They look from the folder the server runs in, or from the folder in the variable --project-env \
names, such as CLAUDE_PROJECT_DIR. --claude-home, given once for each, names the homes of Claude Code they read, \
instead of the one it uses here.",
);

/** What serving a page takes from its options: the port, and a since. */
function servedArgs(args: { port?: string; since?: string; records?: string }): { port?: number; since?: number } {
  if (blank(args.records)) throw new ArgumentError(NO_RECORDS);
  const port = args.port === undefined ? undefined : Number(args.port);
  if (port !== undefined && !(args.port!.trim() && Number.isInteger(port) && port >= 0 && port < 65536))
    throw new ArgumentError("takes a port number, from 0 to 65535", "port");
  const since = args.since === undefined ? undefined : timeArg("since", args.since);
  return { ...(port !== undefined && { port }), ...(since !== undefined && { since }) };
}

/** Serves a page until the command is stopped, once it said its address. */
async function serving(name: string, port: number, serve: () => Promise<Served>): Promise<number> {
  let served: Served;
  try {
    served = await serve();
  } catch (e) {
    if (e instanceof BuildError) {
      process.stderr.write(e.message + "\n");
      return 1;
    }
    if ((e as NodeJS.ErrnoException).code === "EADDRINUSE") {
      process.stderr.write(`port ${port} is taken: give another with --port, or 0 for any free one\n`);
      return 1;
    }
    throw e;
  }
  process.stdout.write(`The ${name}, until this command stops: ${served.url}\n`);
  await new Promise<void>((done) => {
    for (const signal of ["SIGINT", "SIGTERM"] as const) process.once(signal, () => void served.close().then(done));
  });
  return 0;
}

/** The page command with --follow: serves the page of the sessions in scope,
 * built again as they grow, until stopped. */
async function follow(argv: string[]): Promise<number> {
  const fail = (message: string) => usageError(`${TIMELINE} page --follow`, message);
  let args, positionals;
  try {
    ({ values: args, positionals } = parseArgs({ args: argv, allowPositionals: true, options: FOLLOW_OPTIONS }));
  } catch (e) {
    const option = unknownOption(e);
    return fail(option ? `${option} is not an option of page --follow` : argumentProblem(e));
  }
  if (args.help) {
    process.stdout.write(timelineHelp() + "\n");
    return 0;
  }
  if (positionals.length) return fail(`takes no ${JSON.stringify(positionals[0])}`);
  const scopes = (["all", "project", "session"] as const).filter((k) => args[k] !== undefined);
  if (scopes.length > 1) return fail(`${scopes.map((k) => `--${k}`).join(" and ")} each name the sessions: give one`);
  try {
    const given = servedArgs(args);
    filterArg(args.filter);
    if (args.session !== undefined) parseRef(args.session);
    const { followPage, PORT } = await import("./page-server.ts");
    warnOfHomes();
    return await serving("timeline", given.port ?? PORT, () =>
      followPage({
        ...given,
        all: args.all,
        project: args.project,
        session: args.session,
        filter: args.filter,
        plugins: args.plugin,
        depth: args.depth,
        github: !args["no-github"],
        ...(args.records !== undefined && { records: path.resolve(args.records) }),
      }),
    );
  } catch (e) {
    if (e instanceof ArgumentError) return fail(e.worded((a) => `--${a}`));
    if (e instanceof BuildError) return fail(e.message);
    throw e;
  }
}

/** The live command: serves the live page, until stopped. */
async function live(argv: string[]): Promise<number> {
  const fail = (message: string) => usageError(`${TIMELINE} live`, message);
  let args, positionals;
  try {
    ({ values: args, positionals } = parseArgs({ args: argv, allowPositionals: true, options: LIVE_OPTIONS }));
  } catch (e) {
    const option = unknownOption(e);
    if (!option) return fail(argumentProblem(e));
    // What it took while it served the timeline.
    return fail(
      Object.hasOwn(FOLLOW_OPTIONS, option.replace(/^-+/, ""))
        ? `${option} is not an option of live, which shows every session at work; page --follow takes it`
        : `${option} is not an option of live`,
    );
  }
  if (args.help) {
    process.stdout.write(timelineHelp() + "\n");
    return 0;
  }
  if (positionals.length) return fail(`takes no ${JSON.stringify(positionals[0])}`);
  try {
    const { port } = servedArgs(args);
    const { serveLive, PORT } = await import("./live.ts");
    warnOfHomes();
    // It runs for days on little data. V8 would let the room it gives new
    // objects grow to tens of megabytes, which it does not give back.
    v8.setFlagsFromString("--semi-space-growth-factor=1");
    return await serving("live page", port ?? PORT, () =>
      serveLive({ plugins: args.plugin, ...(port !== undefined && { port }) }),
    );
  } catch (e) {
    if (e instanceof ArgumentError) return fail(e.worded((a) => `--${a}`));
    throw e;
  }
}

/** The records command: writes the sessions in scope as records files in
 * the folder --out names, and answers in one line of JSON what it wrote. */
function records(argv: string[]): number {
  const fail = (message: string) => usageError(`${TIMELINE} records`, message);
  let args, positionals;
  try {
    ({ values: args, positionals } = parseArgs({ args: argv, allowPositionals: true, options: RECORDS_OPTIONS }));
  } catch (e) {
    return fail(argumentProblem(e));
  }
  if (args.help) {
    process.stdout.write(timelineHelp() + "\n");
    return 0;
  }
  if (positionals.length) return fail(`takes no ${JSON.stringify(positionals[0])}: --out names the folder`);
  if (!args.out?.trim()) return fail("--out is to name the folder to write in");
  try {
    const got = exportRecords({
      out: path.resolve(args.out),
      ...(args.all && { all: true }),
      ...(args.project !== undefined && { project: args.project }),
      ...(args.session !== undefined && { session: args.session }),
      ...(args.filter !== undefined && { filter: filterArg(args.filter) }),
      ...(args.since !== undefined && { since: timeArg("since", args.since) }),
      ...(args.until !== undefined && { until: timeArg("until", args.until, true) }),
    });
    process.stdout.write(JSON.stringify(got) + "\n");
    return isMissing(got) ? 1 : 0;
  } catch (e) {
    if (e instanceof ArgumentError) return fail(e.worded((a) => `--${a}`));
    if (!(e instanceof BuildError)) throw e;
    process.stderr.write(e.message + "\n");
    return 1;
  }
}

/** The open command: `argv` its arguments, after its name. */
function open(argv: string[]): number | Promise<number> {
  const fail = (message: string) => usageError(TIMELINE, message);
  let args, positionals;
  try {
    ({ values: args, positionals } = parseArgs({ args: argv, allowPositionals: true, options: OPEN_OPTIONS }));
  } catch (e) {
    const option = unknownOption(e);
    return fail(option ? `${option} is not open's` : argumentProblem(e));
  }
  if (args.help) {
    process.stdout.write(timelineHelp() + "\n");
    return 0;
  }
  if (positionals.length !== 1)
    return fail(`open takes the page to open, one file${positionals.length ? `, not ${positionals.length}` : ""}`);
  const [file] = positionals;
  return running(async () => {
    const page = openPage(file, path.resolve(args.out ?? `opened-${path.basename(file)}`));
    if (args.open) await show(page);
  });
}

/**
 * An agent's command, `name`, with its arguments after its name: one line
 * of JSON on stdout. Status 1 where what it names cannot be found, which the
 * JSON says why; 2 for a mistake in its arguments.
 */
function ask(name: CommandName, argv: string[]): number | Promise<number> {
  const fail = (message: string) => usageError(TIMELINE, message);
  let args: Given, positionals: string[];
  try {
    const parsed = parseArgs({ args: argv, allowPositionals: true, options: askOptions(name) });
    args = parsed.values as Given;
    positionals = parsed.positionals;
  } catch (e) {
    const option = unknownOption(e);
    return fail(option ? `${option} is not an option of ${name}` : argumentProblem(e));
  }
  if (args.help) {
    process.stdout.write(timelineHelp() + "\n");
    return 0;
  }
  delete args.help;
  const from = args.records as string | undefined;
  delete args.records;
  if (from !== undefined && args.page !== undefined)
    return fail("--page and --records each say where the sessions are: give one");
  const takes = (COMMANDS[name] as Command).takes;
  if (!takes && positionals.length) {
    const what = {
      calls: ": --tool names a tool",
      events: ": --kind names a kind",
      prs: ": --repo names a repository",
    };
    return fail(`${name} takes no ${JSON.stringify(positionals[0])}${(what as Record<string, string>)[name] ?? ""}`);
  }
  if (takes?.name === "words") {
    args.words = positionals;
  }
  if (takes?.name === "ref") {
    if (positionals.length !== 1)
      return fail(
        `${name} takes one reference${positionals.length ? `, not ${positionals.length}` : ""}, such as claude:<session id>/<record id>`,
      );
    args.ref = positionals[0];
  }
  const refused = (e: unknown) => {
    if (e instanceof ArgumentError) return fail(e.worded((a) => `--${a}`));
    if (!(e instanceof BuildError)) throw e;
    return fail(e.message);
  };
  // A page that cannot be written: what it found to show is not there.
  const unwritten = (e: unknown) => {
    if (e instanceof ArgumentError || !(e instanceof BuildError)) return refused(e);
    process.stderr.write(e.message + "\n");
    return 1;
  };
  const print = (got: object) => {
    process.stdout.write(JSON.stringify(got) + "\n");
    return isMissing(got) ? 1 : 0;
  };
  let got: object | Promise<object>;
  try {
    got = answer(name, args, { current: process.env.CLAUDE_CODE_SESSION_ID, records: from });
  } catch (e) {
    return refused(e);
  }
  return got instanceof Promise ? got.then(print, name === "page" ? unwritten : refused) : print(got);
}

/** What report takes beside its arguments: see report. */
export interface ReportOptions {
  command?: string;
  evidence?: EvidenceGiven;
  plugins?: string[] | null;
  folder?: string | null;
  /** @internal */
  synopsisIndent?: number;
  /** @internal */
  own?: boolean;
}

/**
 * The report command: `argv` its arguments, after the command's own name.
 * Answers the exit status. `command` is its name in its help and messages;
 * `evidence` what the calling tool says of this machine, for the report to
 * hold beside its own facts: {source, sections}, or a function answering
 * one, called with the session's folder and range once it is picked (see
 * build); `plugins` the plugins built in when no --plugin is given, instead
 * of config.json's; `folder` the folder the page is written to when no
 * --out is given, instead of the current one, made if missing.
 */
export async function report(
  argv: string[],
  {
    command = `${TIMELINE} report`,
    evidence = [],
    plugins = null,
    folder = null,
    synopsisIndent,
    own = false,
  }: ReportOptions = {},
): Promise<number> {
  // Another tool's report reads no config.json, which may be that tool's.
  plugins = plugins == null ? (own ? null : []) : [plugins].flat();
  const synopsis = own ? timelineSynopsis() : `usage: ${reportSynopsis(command, synopsisIndent ?? 7)}`;
  const fail = (message: string) => usageError(own ? TIMELINE : command, message);
  let args, positionals;
  try {
    ({ values: args, positionals } = parseArgs({ args: argv, allowPositionals: true, options: REPORT_OPTIONS }));
  } catch (e) {
    const option = unknownOption(e);
    const name = option?.replace(/^-+/, "");
    if (own && name && Object.hasOwn(TIMELINE_OPTIONS, name)) return fail(`${option} is not report's`);
    return fail(option ? `no option ${option}` : argumentProblem(e));
  }
  if (args.help) {
    process.stdout.write(own ? timelineHelp() + "\n" : `${synopsis}\n\n${reportHelp(command, plugins, folder)}\n`);
    return 0;
  }
  if (positionals.length) return fail(`no command ${JSON.stringify(positionals[0])}`);
  const narrowing = ["from", "to", "keep", "evidence", "out"].find((o) => o in args);
  if (narrowing && args.session === undefined)
    return fail(`--${narrowing} needs --session, which names the session to report`);
  // The parts kept: names with commas or spaces between them, in any case.
  let keep: string[] | null = null;
  if (args.keep) {
    const names = args.keep.flatMap((k) => k.toLowerCase().split(/[\s,]+/)).filter(Boolean);
    const bad = names.find((k) => !REPORT_PARTS.includes(k as LeftOut) && k !== "all" && k !== "none");
    if (bad) return fail(`--keep takes ${REPORT_PARTS.join(", ")}, all or none, not ${JSON.stringify(bad)}`);
    keep = names.includes("all") ? REPORT_PARTS : names.filter((k) => k !== "none");
  }

  return running(async () => {
    warnOfHomes();
    if (args.session === undefined) {
      const day = new Intl.DateTimeFormat("en-CA", {
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        hourCycle: "h23",
      });
      const recent = recentSessions();
      if (!recent.length) throw new BuildError("no sessions on this machine");
      const lines = recent.map(
        (s) =>
          `  ${shortId(s.source.host, s.id)}  ${day.format(new Date(s.end * 1000)).replace(",", "")}  ` +
          `${cut(s.project, 24).padEnd(24)}  ` +
          (s.error ? `could not be read: ${s.error}` : cut(s.title.replace(/\s+/g, " ").trim(), 60)),
      );
      process.stdout.write(
        `The recent sessions, the last active first:\n${lines.join("\n")}\n\n` +
          `Build one's report: ${command} --session <id>\n`,
      );
      return;
    }
    const files = (args.evidence ?? []).map(evidenceFile);
    const page = await build({
      session: findSession(args.session),
      out: args.out,
      folder,
      plugins: args.plugin ?? plugins ?? undefined,
      from: args.from,
      to: args.to,
      keep,
      evidence: [...files, evidence],
    });
    if (args.open) await show(page);
  });
}

/** A file's text: UTF-8, or UTF-16 after its byte-order mark, which
 * Windows PowerShell 5.1 writes when it redirects a command's output. */
function text(bytes: Buffer): string {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return bytes.subarray(2).toString("utf16le");
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return Buffer.from(bytes.subarray(2)).swap16().toString("utf16le");
  return bytes.toString("utf8").replace(/^\uFEFF/, "");
}

/** The evidence a file holds, checked. */
function evidenceFile(file: string): Evidence[] {
  let given: unknown;
  try {
    given = JSON.parse(text(fs.readFileSync(file)));
  } catch (e) {
    const err = e as NodeJS.ErrnoException;
    throw new BuildError(`--evidence ${file}: ${err.code === "ENOENT" ? "no such file" : err.message}`);
  }
  try {
    return checkEvidence(given);
  } catch (e) {
    throw new BuildError(`--evidence ${file}: ${(e as Error).message}`);
  }
}
