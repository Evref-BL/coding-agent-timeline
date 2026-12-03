#!/usr/bin/env node
import { parseArgs } from "node:util";
import { build } from "../lib/build.js";
import { BuildError } from "../lib/errors.js";

const SYNOPSIS = "usage: coding-agent-timeline [--since DAY] [--no-github] [--reuse] [--spans]";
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
  -h, --help    show this help`;

let args;
try {
  ({ values: args } = parseArgs({
    options: {
      since: { type: "string" },
      "no-github": { type: "boolean" },
      reuse: { type: "boolean" },
      spans: { type: "boolean" },
      help: { type: "boolean", short: "h" },
    },
  }));
} catch (e) {
  process.stderr.write(`${SYNOPSIS}\ncoding-agent-timeline: ${e.message}; --help says more\n`);
  process.exit(2);
}
if (args.help) {
  process.stdout.write(USAGE + "\n");
  process.exit(0);
}
try {
  await build({ since: args.since, github: !args["no-github"], reuse: args.reuse, spans: args.spans });
} catch (e) {
  if (!(e instanceof BuildError)) throw e;
  process.stderr.write(e.message + "\n");
  process.exit(1);
}
