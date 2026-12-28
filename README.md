# Coding agent timeline

[![CI](https://github.com/Evref-BL/coding-agent-timeline/actions/workflows/ci.yml/badge.svg?branch=main&event=push)](https://github.com/Evref-BL/coding-agent-timeline/actions/workflows/ci.yml?query=branch%3Amain+event%3Apush)
[![npm](https://img.shields.io/npm/v/@evref-bl/coding-agent-timeline.svg)](https://www.npmjs.com/package/@evref-bl/coding-agent-timeline)

A retrospection tool for AI coding agents. It reads the agents' sessions on
your machine. For each session, it shows what the agent was asked, what it
answered, what it did and what it cost. It also shows the commits, pull
requests and releases that came out of the session.

You can use it in two ways:

- **Agents** ask it questions, through commands or an MCP server.
- **You** open a page that shows everything on one timeline.

It reads the sessions of Claude Code, Codex, Copilot and Antigravity, git
repositories, GitHub and GitLab.
It needs Node.js 22.15 or later and git. To read GitHub, it also needs `gh`.
To read GitLab, it needs `glab`.

```sh
npm install -g @evref-bl/coding-agent-timeline
```

You can also run each command with `npx @evref-bl/coding-agent-timeline`
instead of installing it.

## Ask it questions

Each command prints one JSON object about the past sessions on this machine
and the work done in them:

```sh
coding-agent-timeline sessions                       # this folder's sessions, most recent first
coding-agent-timeline search release notes           # the messages that contain both words
coding-agent-timeline show claude:6f0c…/toolu_01X…   # the prompt, answer and calls around a reference
coding-agent-timeline calls --args "docker run"      # the commands that hold these words; show gives one whole
coding-agent-timeline events --kind tools-lost       # which tools the host took away from an agent, and when
coding-agent-timeline calls --failed --by pattern    # what failed, by its message, each with its newest call
coding-agent-timeline calls --ran --by tool          # which tools are slow, without what their calls waited for
coding-agent-timeline files --file lib/store.ts      # the sessions that changed a file, and what they read first
coding-agent-timeline cost --since 2026-12-05        # what the work cost
coding-agent-timeline cost --all --filter host:codex # what the Codex threads cost
coding-agent-timeline prs --state merged             # the merged pull requests, with the work on each
coding-agent-timeline compare --all --group host:codex  # Codex's turns and pull requests against the others'
coding-agent-timeline summary --all --since 2026-12-05 --by project  # what the work came to, by project
coding-agent-timeline page --repo shop --all         # a page of the work on one repository's pull requests
```

The same commands are also the tools of an MCP server. To add it to Claude
Code:

```sh
claude mcp add timeline -- npx -y @evref-bl/coding-agent-timeline mcp --project-env CLAUDE_PROJECT_DIR
```

For other agents, add it to their MCP settings:

```json
{ "mcpServers": { "timeline": { "command": "npx", "args": ["-y", "@evref-bl/coding-agent-timeline", "mcp"] } } }
```

The server also offers a `retrospective` prompt. It looks back at a period,
a project or a session, finds which tools failed and what cost the most, and
proposes fixes.

Each command reads the one home that Claude Code uses. If you have several
profiles, name the home of each:

```sh
coding-agent-timeline sessions --claude-home ~/.claude --claude-home ~/.claude-work
```

[Finding what failed and what took long](docs/investigating.md) follows one
investigation. [Agent access](docs/agent-access.md) describes every command
and its answer.

## See it on a page

![A day of seven sessions in three repositories, from Claude Code and Codex: the prompts of each session and its tool calls by kind, two subagents that worked side by side, a compaction, the commits, pull requests and release they led to, and a summary of what is in view.](docs/timeline.png)

The page shows every session on the machine on one timeline. For each
session, you see each prompt, the agent's answer and the tool calls it made,
by kind: shell, files, agents, web and other. Each call shows how long it
took and whether it failed. The page also counts the tokens and the cost of
the work. The commits, pull requests, merge requests and releases of the
repositories that the sessions worked in appear on the same timeline.

To build the page, run the tool in a new folder. It reads its settings from
that folder and writes the page there:

```sh
coding-agent-timeline           # takes a few minutes
coding-agent-timeline --reuse   # builds the page again from the last run's data
```

It writes two files: `timeline.html`, the page, and `.data.json`, the data
behind it. The page opens in a recent browser, with no server. Both files
contain the full text of your prompts, so keep them on your machine. To
share part of the page, use its **Export** button: it saves a page with
only what you see and the parts you choose, or copies a link to it.
**Change…**, in the panel, leaves one item out of what you share, or replaces
its text. [**Replay**](docs/reading-the-page.md#replay), beside the range, plays what you
see as it happened, and its **Film…** saves it as a video.

To read GitHub and GitLab, add a `config.json` file to the same folder:

```json
{
  "github": {"user": "<your GitHub login>"},
  "gitlab": {"host": "<your GitLab host, such as gitlab.com>"}
}
```

[Building the page](docs/building-the-page.md) lists the other settings.
[Reading the page](docs/reading-the-page.md) explains each part of the page.

To see what your agents do now, serve the [live page](docs/live-page.md): the
sessions at work, what each one runs, and who sends what to whom.

```sh
coding-agent-timeline live    # prints the address to open
```

## Report a session

When a tool does not work as expected during a session, `report` builds a
page of that session alone, with the arguments and the answer of each call. You can send
it to the tool's maintainers:

```sh
coding-agent-timeline report --session latest      # the most recent session
coding-agent-timeline open report-1a2b3c4d.html    # opens a report someone sent you
```

A report contains the session's prompts. Send only what its **Export**
saves, and send it privately, never in a public issue. [Reports](docs/reports.md)
explains what a report contains and hides, how an agent writes one, and what
other tools can add to it.

## More

- [Agent access](docs/agent-access.md): every command, its options and its
  answer, and the MCP server.
- [Finding what failed and what took long](docs/investigating.md): an example,
  from choosing the sessions to reading a failure, and what the times cannot
  say.
- [Building the page](docs/building-the-page.md): what the build needs, what
  it reads and writes, its settings, and plugins.
- [Reading the page](docs/reading-the-page.md): each part of the page, the
  side panel, search, and export.
- [The live page](docs/live-page.md): what the agents of this machine do now.
- [Reports](docs/reports.md): how to write a session's report, and how to
  open one.
- [Where the data comes from](docs/where-the-data-comes-from.md): how the tool
  finds sessions, commits, pull requests, costs and failures, and how it
  links each one to a session.
- [Evidence from other tools](docs/evidence-from-other-tools.md): what a tool
  can add to a report.
- [The page's data](docs/data.md): what a page contains, its format and its
  JSON Schema.
- [Records files](docs/records.md): how another tool gives its sessions to
  the timeline, from all or part of what it knows.
- [Embedding](docs/embedding.md): how to show the same viewer in another
  application.
- [Changelog](CHANGELOG.md): what changed for users.
- [Contributing](CONTRIBUTING.md): issues and pull requests.
- [Building and testing](AGENTS.md): the tests, and the fake machine they run
  on.
