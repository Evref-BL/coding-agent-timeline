#!/usr/bin/env node
import { parseArgs } from "node:util";
import { REPORT_PARTS, build } from "../lib/build.js";
import { BuildError } from "../lib/errors.js";
import { cut } from "../lib/text.js";
import { findSession, recentSessions } from "../lib/transcripts.js";

const SYNOPSIS = `usage: coding-agent-timeline [--since DAY] [--no-github] [--reuse] [--spans]
       coding-agent-timeline report [--session ID] [--from TIME] [--to TIME] [--keep PARTS]
                                    [--plugin NAME]... [--out FILE]`;
const USAGE = `${SYNOPSIS}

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
  -h, --help    show this help

report builds the page of one session, with each call's arguments and answer,
and what its plugins find on this machine, such as versions and logs, as
report-<id>.html in the current folder. The home folder reads ~ in it, and
strings shaped like secrets, emails, your name and the machine's are blanked,
as a best effort. Its export, in the page, saves what you tick of it as a
report to share; without --keep, the page holds the session's prompts and
answers too: keep it on this machine.

  --session ID  the session: its id, or the start of it, or \`latest\`, the
                last one written to. Without it, report lists the recent ones.
  --from TIME   keep only what ran from then on: 14:05 on the session's first
  --to TIME     day, or a day and time, such as 2026-11-03T14:05; and up to then
  --keep PARTS  write the report to share: the calls, their tools, times and
                flags, and of the parts below only those named, with commas:
                  prompts   the prompts' text
                  answers   the agent's answers
                  titles    the session's title
                  branches  the git branch of each prompt
                  details   each call's command or path
                  fails     each failed call's message
                  depth     each call's arguments and answer
                  logs      the logs plugins find, such as an image's
                            debug log during the session
                or all, or none
  --plugin NAME a plugin to build in, such as pharo; may be given again
                (default: config.json's \`plugins\`, if the folder has one)
  --out FILE    write the page there instead`;

const fail = (message, status) => {
  process.stderr.write(`${SYNOPSIS}\ncoding-agent-timeline: ${message}; --help says more\n`);
  process.exit(status);
};

let args, positionals;
try {
  ({ values: args, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      since: { type: "string" },
      "no-github": { type: "boolean" },
      reuse: { type: "boolean" },
      spans: { type: "boolean" },
      session: { type: "string" },
      plugin: { type: "string", multiple: true },
      out: { type: "string" },
      from: { type: "string" },
      to: { type: "string" },
      keep: { type: "string", multiple: true },
      help: { type: "boolean", short: "h" },
    },
  }));
} catch (e) {
  fail(e.message, 2);
}
if (args.help) {
  process.stdout.write(USAGE + "\n");
  process.exit(0);
}
const report = positionals[0] === "report";
if (positionals.length > (report ? 1 : 0)) fail(`no command ${JSON.stringify(positionals.at(-1))}`, 2);
const own = report ? ["since", "no-github", "reuse", "spans"] : ["session", "plugin", "out", "from", "to", "keep"];
const stray = own.find((o) => o in args);
if (stray) fail(`--${stray} is not ${report ? "report's" : "an option of the timeline; report takes it"}`, 2);
const narrowing = ["from", "to", "keep", "out"].find((o) => o in args);
if (report && narrowing && args.session === undefined) fail(`--${narrowing} needs --session, which names the session to report`, 2);
// The parts kept: names with commas or spaces between them, in any case.
let keep = null;
if (args.keep) {
  const names = args.keep.flatMap((k) => k.toLowerCase().split(/[\s,]+/)).filter(Boolean);
  const bad = names.find((k) => !REPORT_PARTS.includes(k) && k !== "all" && k !== "none");
  if (bad) fail(`--keep takes ${REPORT_PARTS.join(", ")}, all or none, not ${JSON.stringify(bad)}`, 2);
  keep = names.includes("all") ? REPORT_PARTS : names.filter((k) => k !== "none");
}

try {
  if (!report) {
    await build({ since: args.since, github: !args["no-github"], reuse: args.reuse, spans: args.spans });
  } else if (args.session === undefined) {
    const day = new Intl.DateTimeFormat("en-CA", { year: "numeric", month: "2-digit", day: "2-digit",
      hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
    const recent = recentSessions();
    if (!recent.length) throw new BuildError("no Claude Code sessions on this machine");
    const lines = recent.map((s) => `  ${cut(s.id, 8)}  ${day.format(new Date(s.end * 1000)).replace(",", "")}  ` +
      `${cut(s.project, 24).padEnd(24)}  ${cut(s.title.replace(/\s+/g, " ").trim(), 60)}`);
    process.stdout.write(`The recent sessions, the last active first:\n${lines.join("\n")}\n\n` +
      "Build one's report: coding-agent-timeline report --session <id>\n");
  } else {
    await build({ session: findSession(args.session), out: args.out, plugins: args.plugin, from: args.from, to: args.to, keep });
  }
} catch (e) {
  if (!(e instanceof BuildError)) throw e;
  process.stderr.write(e.message + "\n");
  process.exit(1);
}
