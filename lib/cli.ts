// The command line as functions: the timeline's own, with open, and report,
// which another tool can make its own report command of, giving the evidence
// it knows of this machine. Each answers the exit status instead of exiting.
import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import type { ParseArgsOptionsConfig } from "node:util";
import { REPORT_PARTS, build, checkEvidence, ensureTemplate, openPage } from "./build.ts";
import type { Evidence, EvidenceGiven } from "./build.ts";
import type { LeftOut } from "./data.ts";
import { BuildError } from "./errors.ts";
import { openFile, opener } from "./terminal.ts";
import { cut } from "./text.ts";
import { findSession, recentSessions } from "./transcripts.ts";

const TIMELINE = "coding-agent-timeline";

const TIMELINE_OPTIONS = {
  since: { type: "string" },
  "no-github": { type: "boolean" },
  reuse: { type: "boolean" },
  spans: { type: "boolean" },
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
const OPEN_OPTIONS = {
  out: { type: "string" },
  open: { type: "boolean" },
  help: { type: "boolean", short: "h" },
} as const satisfies ParseArgsOptionsConfig;

const reportSynopsis = (
  command: string,
  indent: number,
) => `${command} [--session ID] [--from TIME] [--to TIME] [--keep PARTS]
${" ".repeat(indent + command.length + 1)}[--evidence FILE]... [--plugin NAME]... [--out FILE] [--open]`;
const timelineSynopsis = () => `usage: ${TIMELINE} [--since DAY] [--no-github] [--reuse] [--spans] [--open]
       ${reportSynopsis(`${TIMELINE} report`, 7)}
       ${TIMELINE} open FILE [--out FILE] [--open]`;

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

  --session ID     the session: its id, or the start of it, or \`latest\`, the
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

Builds timeline.html in the current folder: every Claude Code session on this
machine, the commits, pull requests and releases they led to, and what the
plugins named in the folder's config.json add. The page and .data.json hold
your prompts: keep them on this machine.

options:
  --since DAY   read git and the forges from this day on, such as 2026-10-01
                (default: config.json's \`since\`, else the first session's day)
  --no-github   skip GitHub and GitLab, even when config.json names them
  --reuse       rebuild the page from the last run's data
  --spans       also write the calls as an agent host's OpenTelemetry spans,
                in spans/host.jsonl
  --open        open the page once written, in the app that opens .html files
  -h, --help    show this help

${reportHelp("report")}

${wrap(
  "open FILE writes a page of the timeline that someone sent you, such as a session's report, as opened-<name> \
in the current folder. It reads only the data the file holds, and writes it into this version's page, which runs \
its own script and nothing else: nothing the sender wrote runs on your machine.",
)}

  --out FILE       write the page there instead
  --open           open it once written, in the app that opens .html files`;

/** A command's answer to a mistake in its arguments: status 2. */
function usageError(synopsis: string, command: string, message: string): number {
  process.stderr.write(`${synopsis}\n${command}: ${message}; --help says more\n`);
  return 2;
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

/**
 * The timeline's command line: `argv` without node and the script. Answers
 * the exit status.
 */
export async function main(argv: string[]): Promise<number> {
  let tokens;
  try {
    ({ tokens } = parseArgs({
      args: argv,
      options: { ...TIMELINE_OPTIONS, ...REPORT_OPTIONS },
      allowPositionals: true,
      strict: false,
      tokens: true,
    }));
  } catch (e) {
    return usageError(timelineSynopsis(), TIMELINE, (e as Error).message);
  }
  const first = tokens.find((t) => t.kind === "positional");
  if (first?.value === "report") {
    return report(
      argv.filter((_, i) => i !== first.index),
      { command: `${TIMELINE} report`, synopsisIndent: 7, own: true },
    );
  }
  if (first?.value === "open") return open(argv.filter((_, i) => i !== first.index));
  let args, positionals;
  try {
    ({ values: args, positionals } = parseArgs({ args: argv, allowPositionals: true, options: TIMELINE_OPTIONS }));
  } catch (e) {
    const option = unknownOption(e);
    const name = option?.replace(/^-+/, "");
    return usageError(
      timelineSynopsis(),
      TIMELINE,
      name && Object.hasOwn(REPORT_OPTIONS, name)
        ? `${option} is not an option of the timeline; report takes it`
        : (e as Error).message,
    );
  }
  if (args.help) {
    process.stdout.write(timelineHelp() + "\n");
    return 0;
  }
  if (positionals.length)
    return usageError(timelineSynopsis(), TIMELINE, `no command ${JSON.stringify(positionals[0])}`);
  return running(async () => {
    const page = await build({ since: args.since, github: !args["no-github"], reuse: args.reuse, spans: args.spans });
    if (args.open) await show(page);
  });
}

/** The open command: `argv` its arguments, after its name. */
function open(argv: string[]): number | Promise<number> {
  const fail = (message: string) => usageError(timelineSynopsis(), TIMELINE, message);
  let args, positionals;
  try {
    ({ values: args, positionals } = parseArgs({ args: argv, allowPositionals: true, options: OPEN_OPTIONS }));
  } catch (e) {
    const option = unknownOption(e);
    return fail(option ? `${option} is not open's` : (e as Error).message);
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
  const fail = (message: string) => usageError(synopsis, own ? TIMELINE : command, message);
  let args, positionals;
  try {
    ({ values: args, positionals } = parseArgs({ args: argv, allowPositionals: true, options: REPORT_OPTIONS }));
  } catch (e) {
    const option = unknownOption(e);
    const name = option?.replace(/^-+/, "");
    if (own && name && Object.hasOwn(TIMELINE_OPTIONS, name)) return fail(`${option} is not report's`);
    return fail(option ? `no option ${option}` : (e as Error).message);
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
      if (!recent.length) throw new BuildError("no Claude Code sessions on this machine");
      const lines = recent.map(
        (s) =>
          `  ${cut(s.id, 8)}  ${day.format(new Date(s.end * 1000)).replace(",", "")}  ` +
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
