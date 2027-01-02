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
import type { Served } from "./serve.ts";
import { openFile, opener } from "./terminal.ts";
import { shortId } from "./sources.ts";
import { cut } from "./text.ts";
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
  "help-build": { type: "boolean" },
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
  wrap(text, 78 - 22)
    .split("\n")
    .map((line, i) => (i ? " ".repeat(22) : `  ${name} `.padEnd(22)) + line)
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

const timelineHelp = () => `usage: ${TIMELINE} [COMMAND] [OPTIONS]

Ask about sessions in this folder. Add --all to look across projects.
  sessions          List recent sessions, titles and outcomes.
  search            Find messages or list prompts with --kind human.
  show REF          Read a turn, call or session.
  resolve REF       Find a reference in its transcript.
  calls             List tool calls. Try --failed --by tool or --full.
  files             See which files the agents read or changed.
  cost              Find costly work with --by turn or --by prompt.
  events            See what changed, including tools and settings.
  prs               List pull requests and the work on each.
  compare           Compare two groups or periods.
  summary           Sum up the work over a period.

  page              Write a timeline or serve it with --follow.
  live              Watch active sessions.
  report            List sessions or write a report with --session latest.
  open FILE         Read a saved page in this version.
  records --out DIR Export sessions.
  mcp               Serve the commands as MCP tools.

With no command, build timeline.html here. Keep it private. It holds prompts.
  --since DAY  --no-github  --refresh  --reuse  --spans  --open  --records PATH
Run ${TIMELINE} --help-build for build options or COMMAND --help.`;

const homeHelp = option("--claude-home DIR", "read this Claude Code home. Repeat for more homes");
const sourceHelp = `${option("--records PATH", "read a records file or folder instead of local sessions")}
${homeHelp}`;

const buildHelp = `usage: ${TIMELINE} [OPTIONS]

Build timeline.html in this folder. Keep it private. It holds prompts.
${option("--since DAY", "read git, GitHub and GitLab history from this day (YYYY-MM-DD)")}
${option("--no-github", "skip GitHub and GitLab")}
${option("--refresh", "ask git and GitHub again even when their cached answers are fresh")}
${option("--reuse", "rebuild the page from .data.json without reading sessions again")}
${option("--spans", "write calls and model requests as OpenTelemetry spans in spans/host.jsonl")}
${option("--open", "open the page in a browser after writing it")}
${sourceHelp}`;

// The command and its tool share the same arguments and descriptions.
function commandHelp(name: CommandName, follow = false) {
  const command: Command = COMMANDS[name];
  const takes = command.takes?.name === "ref" ? " REF" : command.takes ? " [WORDS...]" : "";
  const value = { boolean: "", string: " TEXT", count: " N", time: " TIME", list: " VALUE..." };
  const lines = [
    `usage: ${TIMELINE} ${name}${follow ? " --follow" : takes} [OPTIONS]`,
    "",
    wrap(
      follow
        ? "Serve a timeline that follows new work. It starts with the last 24 hours unless given a session or --since."
        : command.help,
    ),
    "",
  ];
  if (command.takes) lines.push(option(command.takes.name.toUpperCase(), command.takes.help));
  for (const [k, arg] of Object.entries(command.args)) {
    if (follow && !Object.hasOwn(FOLLOW_OPTIONS, k)) continue;
    lines.push(option(`--${k}${value[arg.type]}`, arg.help));
  }
  if (follow)
    lines.push(
      option("--port N", "listen on this port (default 4343, 0 for any free port)"),
      option("--no-github", "skip GitHub and GitLab"),
    );
  else if (name === "page") lines.push(option("--follow", "serve the timeline as it grows. See page --follow --help"));
  lines.push(sourceHelp);
  return lines.join("\n");
}

const liveHelp = `usage: ${TIMELINE} live [--plugin NAME]... [--port N]

Watch active sessions, their calls and resources until stopped.
  --plugin NAME    ask this plugin about resources, such as pharo. Repeat
                   for more plugins. Defaults to those in config.json.
  --port N         listen on this port (default 4342, 0 for any free port)
${homeHelp}`;

const recordsHelp = `usage: ${TIMELINE} records --out DIR [OPTIONS]

Write session records to a folder. They hold prompts. Keep them private.
  --all            include all projects
  --project NAME   include this project
  --session REF    include this session
  --filter QUERY   keep matching sessions, as in sessions --help
  --since TIME     include records from this day or time
  --until TIME     stop after this day or before this time
${homeHelp}`;

const openHelp = `usage: ${TIMELINE} open FILE [--out FILE] [--open]

Read only the data of a saved page and write it into this version's viewer.
  --out FILE       write there instead of opened-<name> in this folder
  --open           open the new page in a browser`;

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
  if (args.help || args["help-build"]) {
    process.stdout.write((args["help-build"] ? buildHelp : timelineHelp()) + "\n");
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
    process.stdout.write(commandHelp("page", true) + "\n");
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
    process.stdout.write(liveHelp + "\n");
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
    process.stdout.write(recordsHelp + "\n");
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
    process.stdout.write(openHelp + "\n");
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
    process.stdout.write(commandHelp(name) + "\n");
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
  const synopsis = `usage: ${reportSynopsis(command, synopsisIndent ?? 7)}`;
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
    process.stdout.write(`${synopsis}\n\n${reportHelp(command, plugins, folder)}\n${own ? homeHelp + "\n" : ""}`);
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
