# Reports

When a tool misbehaves, `report` builds the page of that one session, with
what the overview leaves out: each call's arguments and its answer, an answer
cut to its head and its end past 4,000 characters.

```sh
coding-agent-timeline report                    # the recent sessions
coding-agent-timeline report --session 1a2b3c4d # one of them
coding-agent-timeline report --session latest   # the last one active
```

It writes `report-<id>.html` in the current folder, or where `--out` says, and
needs no `config.json`: `--plugin pharo` builds a plugin in. It reads no git
and no forge. Click a call to see its arguments and answer.

## What it holds

A report is for the maintainers you send it to, never for a public issue, a
gist or a paste service. The home folder reads `~` in it, and strings shaped
like keys and tokens, emails, your name, the machine's and those of other home
folders are blanked, as a best effort. The page still holds the session's prompts and answers: keep it
on your machine, and send what its **Export** saves. The export starts
with only the calls, their tools, times, details and failures; tick what else
to send, and preview it first.

A report also says what the machine runs: the system, the processor and the
agent's version. The tools that ran in the session add what they know, such
as their versions and logs: `--evidence FILE` reads it as JSON, and a Node
tool makes its own report command of the package's `report` function.
[Evidence from other tools](evidence-from-other-tools.md) says how.

## Written by an agent

An agent writes the report to send without the page:

```sh
coding-agent-timeline report --session latest --from 14:05 --to 14:20 --keep details,fails
```

`--from` and `--to` keep what ran between them, and `--keep` names the parts
to keep beside the calls: `prompts`, `answers`, `titles`, `branches`,
`details`, `fails`, `depth` (each call's arguments and answer), `logs` (the
logs in the evidence), `all` or `none`.

## Opening one

A maintainer opens a report someone sent them with `open`. It reads only the
report's data, checks that it holds what the page reads, and writes it into
their own copy of the page, as `opened-<name>`: nothing the sender wrote runs
on their machine.

```sh
coding-agent-timeline open report-1a2b3c4d.html
```

An agent asks it what it asks of this machine's sessions, with `--page`:
[Agent access](agent-access.md#a-page) says how.
