# Coding agent timeline

[![CI](https://github.com/Evref-BL/coding-agent-timeline/actions/workflows/ci.yml/badge.svg?branch=main&event=push)](https://github.com/Evref-BL/coding-agent-timeline/actions/workflows/ci.yml?query=branch%3Amain+event%3Apush)
[![npm](https://img.shields.io/npm/v/@evref-bl/coding-agent-timeline.svg)](https://www.npmjs.com/package/@evref-bl/coding-agent-timeline)

One page that lines up, on one time axis, the sessions of AI coding agents on a
machine and what they led to:

- each prompt, the agent's answer, and the tool calls it led to by kind (shell,
  files, agents, web, other), with their durations, failures, tokens and cost;
- how long the agent worked and how much of it went to tools, the models it
  ran, the compactions of its context and the API's errors;
- the commits, pull requests, merge requests and releases of the repositories
  the sessions worked in;
- what the plugins add: kinds of calls, and resources the calls made and ran,
  such as Pharo images.

The page is static: it holds its data, packed to about a third of its size,
and needs no server, only a browser from 2023 or later. Any view of it exports
as a page of its own, holding only what that view shows, to send or to host
anywhere.

The page shows Claude Code's sessions and Codex's threads, which the [agent commands](docs/agent-access.md) read too.

![A day of six sessions over three repositories: each session's prompts and tool calls by kind, the Pharo image they ran, and the commits, pull requests and release they led to; beside it, the calls in view by kind and tool.](docs/timeline.png)

The picture is a made-up day, which `npm run screenshot` draws again.

Other applications can [embed the same viewer](docs/embedding.md), whole or
its parts in their own layout, through the package's browser entry.

## Build

It needs Node.js 22.15 or later and git; `gh` to read GitHub, `glab` to read
GitLab. Run it in a folder of its own: it reads `config.json` there and writes
the page there.

```sh
npx @evref-bl/coding-agent-timeline          # a few minutes
npx @evref-bl/coding-agent-timeline --reuse  # the page again from the last run's data
```

From a clone of this repository, after `npm ci`, `node
bin/coding-agent-timeline.ts` does the same in the folder it runs in, on
Node.js 22.18 or later; it builds the page first when `page/` changed.
`AGENTS.md` gives the flag earlier versions need. `--help` lists every option.

It writes `timeline.html`, a page of every session the agents' transcripts on
this machine hold, all projects together, and `.data.json`. Both hold your
prompts in full: keep them on your machine, and share views through the
export. `--open` opens the page once it is written, as it does for `report`
and `open` below.
In a terminal that shows links, the path it prints opens it too:
`FORCE_HYPERLINK=1` prints that link anywhere, `FORCE_HYPERLINK=0` never.

Without a `config.json`, it reads your commits by git's `user.name` and
`user.email`, and no forge. To read GitHub or GitLab, or to add a plugin, write
a `config.json` such as this one, which `config.example.json` holds too:

```json
{
  "github": {"user": "<your GitHub login>"},
  "gitlab": {"host": "<your GitLab's host, such as gitlab.com>"},
  "plugins": ["pharo"]
}
```

It stays on your machine too, and each of its fields can be left out:

- `author`: a pattern, matched without case, that picks your commits by their
  author's name or email. Without it, git's own `user.name` and `user.email`.
- `since`: the day git and the forges are read from. Without it, the first
  session's day.
- `github.user`: read GitHub's pull requests and releases, through `gh`, as
  this user. Without it, GitHub is not read.
- `gitlab.host`: read the merge requests and releases of this GitLab, through
  `glab`. Without it, GitLab is not read.
- `plugins`: the plugins built into the page, by name, from `plugins/`.

## Plugins

A plugin adds a context to the page: kinds of calls, and resources, what the
calls create, run and send work to, each drawn in a group of its own. The page
has no plugin code: it draws what the data says.

- **pharo**: the calls to Pharo's tools as a kind, and the Pharo images they
  made and ran. It also adds Smalltalk's exceptions to the failure classes.

`plugins/pharo.ts` says what a plugin can bring.

## Export a view

**Export view** saves what the view shows as a page of its own. It is the same
page, with every control, holding only the data in range on the lanes shown:
other projects, hidden lanes, and anything before or after the range are not in
the file, so no one can read them from it.

The dialog counts what the export holds, and can leave out prompt text, agent
answers, session titles, branch names, commit messages and pull request titles,
call details, failure messages, the search text and any plugin.
**Preview** shows the file as someone opening it would.

## Report a session

When a tool misbehaves, `report` builds the page of that one session, with
what the overview leaves out: each call's arguments and its answer, an answer
cut to its head and its end past 4,000 characters.

```sh
npx @evref-bl/coding-agent-timeline report                    # the recent sessions
npx @evref-bl/coding-agent-timeline report --session 1a2b3c4d # one of them
npx @evref-bl/coding-agent-timeline report --session latest   # the last one active
```

It writes `report-<id>.html` in the current folder, or where `--out` says, and
needs no `config.json`: `--plugin pharo` builds a plugin in. It reads no git
and no forge. Click a call to see its arguments and answer.

A report is for the maintainers you send it to, never for a public issue, a
gist or a paste service. The home folder reads `~` in it, and strings shaped
like keys and tokens, emails, your name and the machine's are blanked, as a
best effort. The page still holds the session's prompts and answers: keep it
on your machine, and send what its **Export view** saves. The export starts
with only the calls, their tools, times, details and failures; tick what else
to send, and preview it first.

An agent writes the report to send without the page:

```sh
npx @evref-bl/coding-agent-timeline report --session latest --from 14:05 --to 14:20 --keep details,fails
```

`--from` and `--to` keep what ran between them, and `--keep` names the parts
to keep beside the calls: `prompts`, `answers`, `titles`, `branches`,
`details`, `fails`, `depth` (each call's arguments and answer), `logs` (the
logs in the evidence), `all` or `none`.

A report also says what the machine runs: the system, the processor and the
agent's version. The tools that ran in the session add what they know, such
as their versions and logs: `--evidence FILE` reads it as JSON, and a Node
tool makes its own report command of the package's `report` function.
[Evidence from other tools](docs/evidence-from-other-tools.md) says how.

A maintainer opens a report someone sent them with `open`. It reads only the
report's data, checks that it holds what the page reads, and writes it into
their own copy of the page, as `opened-<name>`: nothing the sender wrote runs
on their machine. An agent asks it what it asks of this machine's sessions, with `--page`:
[Agent access](docs/agent-access.md#a-page) says how.

```sh
npx @evref-bl/coding-agent-timeline open report-1a2b3c4d.html
```

## More

- [Reading the page](docs/reading-the-page.md): the page's parts by name,
  then the lanes, the panel, the search, the order of the lanes and the
  export in full.
- [Agent access](docs/agent-access.md): what `sessions`, `search`, `show`,
  `resolve`, `calls`, `cost`, `events` and `prs` answer an agent about
  this machine's past sessions and the work in them, in JSON, and the page
  `page` writes of what they found, as commands or as an MCP server's tools.
- [Where the data comes from](docs/where-the-data-comes-from.md): sessions,
  commits, pull requests, cost and failures, and how each is tied to a session.
- [Evidence from other tools](docs/evidence-from-other-tools.md): what a tool
  adds to a report, as JSON or through the package's `report` function.
- [The page's data](docs/data.md): what a page holds, its contract and its
  JSON Schema.
- [Contributing](CONTRIBUTING.md): issues and pull requests.
- [Building and testing](AGENTS.md): the tests, and the made-up machine they
  run the build on.
