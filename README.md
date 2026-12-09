# Coding agent timeline

[![CI](https://github.com/Evref-BL/coding-agent-timeline/actions/workflows/ci.yml/badge.svg?branch=main&event=push)](https://github.com/Evref-BL/coding-agent-timeline/actions/workflows/ci.yml?query=branch%3Amain+event%3Apush)
[![npm](https://img.shields.io/npm/v/@evref-bl/coding-agent-timeline.svg)](https://www.npmjs.com/package/@evref-bl/coding-agent-timeline)

Retrospection on AI coding agents' work: what their sessions on a machine
were asked, answered and did, what it cost, and the commits, pull requests
and releases it led to. Agents look back through its commands or its MCP
server; people, on one page.

It reads Claude Code's sessions and Codex's threads, with git, GitHub and
GitLab. It needs Node.js 22.15 or later and git; `gh` to read GitHub, `glab`
to read GitLab.

```sh
npm install -g @evref-bl/coding-agent-timeline   # or run each command through npx @evref-bl/coding-agent-timeline
```

## Ask it

Each command prints one JSON object, about this machine's past sessions and
the work in them:

```sh
coding-agent-timeline sessions                       # this folder's sessions, the last active first
coding-agent-timeline search release notes           # the messages that hold both words
coding-agent-timeline show claude:6f0c…/toolu_01X…   # the turn around a reference
coding-agent-timeline cost --since 2026-12-05        # what the work cost
coding-agent-timeline prs --state merged             # the pull requests worked on, with the work on each
coding-agent-timeline page --repo shop --all         # the page of the work on a repository's pull requests
```

The same commands are an MCP server's tools. In Claude Code:

```sh
claude mcp add timeline -- npx -y @evref-bl/coding-agent-timeline mcp --project-env CLAUDE_PROJECT_DIR
```

Other hosts take it in their MCP settings:

```json
{ "mcpServers": { "timeline": { "command": "npx", "args": ["-y", "@evref-bl/coding-agent-timeline", "mcp"] } } }
```

[Agent access](docs/agent-access.md) lists every command and what it answers.

## See it on a page

![A day of six sessions over three repositories: each session's prompts and tool calls by kind, the Pharo image they ran, and the commits, pull requests and release they led to; beside it, the calls in view by kind and tool.](docs/timeline.png)

One page lines up, on one time axis, every session on the machine and what it
led to: each prompt, the agent's answer and the tool calls by kind (shell,
files, agents, web, other), with their durations, failures, tokens and cost,
and the commits, pull requests, merge requests and releases of the repositories
the sessions worked in. Plugins add their own context, such as the Pharo images
the calls made and ran.

Build it in a folder of its own:

```sh
coding-agent-timeline           # a few minutes
coding-agent-timeline --reuse   # the page again from the last run's data
```

It writes `timeline.html`, a static page that needs no server, and
`.data.json`, the data it was made from. Both hold your prompts in full: keep
them on your machine. To share a view, the page's **Export view** saves only
what the view shows and what you tick.

To read GitHub and GitLab, or to add a plugin, write a `config.json` in that
folder:

```json
{
  "github": {"user": "<your GitHub login>"},
  "gitlab": {"host": "<your GitLab's host, such as gitlab.com>"},
  "plugins": ["pharo"]
}
```

[Building the page](docs/building-the-page.md) says what else it reads and
writes, and [Reading the page](docs/reading-the-page.md) how to read it.

## Report a session

When a tool misbehaves, `report` builds the page of that one session, with
each call's arguments and answer, for the maintainers you send it to:

```sh
coding-agent-timeline report --session latest      # the last session active
coding-agent-timeline open report-1a2b3c4d.html    # a report someone sent you
```

A report holds the session's prompts: send what its **Export view** saves,
privately, never in a public issue. [Reports](docs/reports.md) says what a
report holds and blanks, how an agent writes one, and what other tools add.

## More

- [Agent access](docs/agent-access.md): every command, its options and its
  answer, and the MCP server.
- [Building the page](docs/building-the-page.md): what the build needs, reads
  and writes, `config.json`, and plugins.
- [Reading the page](docs/reading-the-page.md): the page's parts by name, then
  the lanes, the panel, the search, the order of the lanes and the export.
- [Reports](docs/reports.md): a session's report, from writing it to opening
  one someone sent.
- [Where the data comes from](docs/where-the-data-comes-from.md): sessions,
  commits, pull requests, cost and failures, and how each is tied to a session.
- [Evidence from other tools](docs/evidence-from-other-tools.md): what a tool
  adds to a report, as JSON or through the package's `report` function.
- [The page's data](docs/data.md): what a page holds, its contract and its
  JSON Schema.
- [Embedding](docs/embedding.md): the same viewer in another application,
  whole or its parts in its own layout.
- [Contributing](CONTRIBUTING.md): issues and pull requests.
- [Building and testing](AGENTS.md): the tests, and the made-up machine they
  run the build on.
