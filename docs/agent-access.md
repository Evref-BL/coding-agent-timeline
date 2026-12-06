# Agent access

Four commands answer an agent's questions about the sessions this machine
keeps: what was asked, what was said, what was done, and where. Each prints
one JSON object on one line.

```sh
coding-agent-timeline sessions                       # this folder's sessions, the last active first
coding-agent-timeline search release notes           # the messages that hold both words
coding-agent-timeline show claude:6f0c…/toolu_01X…   # the turn around a reference
coding-agent-timeline resolve claude:6f0c…           # what a reference names, and where
```

The status is 0 for an answer, 1 for a reference that cannot be found, with
its reason in the JSON, and 2 for a mistake in the arguments, said on stderr.

The functions behind them, in `lib/access.ts`, return the same objects:
`sessions`, `search`, `show`, `resolve`, and `isMissing` to tell an answer
from what cannot be found.

## Where it looks

Without an option, `sessions` and `search` look in the sessions started in
the current folder or under it. Where none started there, they look in the
nearest folder above that has some, up to the folder just under the home
folder. In the home folder, or above it, they look only at the sessions
started in that very folder. The folder is chosen from the sessions that
started there, whatever `--since` and `--until` say; a session the host has
moved to a folder of another name is found with `--project` or `--all`. The
answer's `scope` says where it looked and how many of its sessions were active in the time
asked for:

```json
{"scope":{"dir":"/Users/x/work/shop","sessions":3}, …}
```

Where no session started in the folder or under it, `scope` says so in
`note`, with the option that looks further.

- `--all` looks in every session on this machine.
- `--project NAME` looks in the sessions of the project of that name, as
  `sessions` names it.
- `--session REF`, for `search`, looks in one session, its subagents
  included.
- `--since TIME` and `--until TIME` keep what was written from a day, such as
  `2026-11-01`, or a time, such as `2026-11-01T14:05`, and before then. A day
  given to `--until` is included.

The session asking, named by `CLAUDE_CODE_SESSION_ID` in the agent's
environment, is named once in `scope.current`. Its current turn, the question
being asked, is never a hit; its earlier turns are.

## sessions

```json
{"scope":{"all":true,"sessions":7},
 "sessions":[{"ref":"claude:bbbb2222-0000-4000-8000-000000000002","project":"shop","title":"Fix the totals",
              "start":"2026-11-02T11:30:00+01:00","end":"2026-11-02T12:40:20+01:00","turns":2,
              "fork":"claude:aaaa1111-0000-4000-8000-000000000001"},
             {"ref":"claude:aaaa1111-0000-4000-8000-000000000001","project":"shop","title":"Price list",
              "start":"2026-11-02T10:00:00+01:00","end":"2026-11-02T10:21:00+01:00","turns":7,"subagents":1}],
 "more":5}
```

Each session's `turns` counts the prompts that opened its turns, `subagents`
the subagents it ran, and `fork` names the session it was forked from. `end`
is its last activity. A session whose transcript cannot be read is listed
with `unreadable`, saying why, and when it last changed. `--limit N` keeps
the N last active, and `more` counts the others.

## search

```sh
coding-agent-timeline search totals --who tool --all
```

```json
{"scope":{"all":true,"sessions":7},
 "sessions":{"claude:aaaa1111-0000-4000-8000-000000000001":{"project":"shop","title":"Price list"}},
 "hits":[{"ref":"claude:aaaa1111-0000-4000-8000-000000000001/toolu_a07","t":"2026-11-02T10:06:00+01:00",
          "who":"tool","kind":"result","tool":"Agent","excerpt":"The totals are in prices.md."}],
 "more":0}
```

A message is a hit when it holds every word, in any order: a word matches
the start of a word, in any case, so `play` finds "Playback" but not
"Display". Words in quotes, `"pull request"`, match in that order, with any
spaces between them; an argument that holds spaces is such a phrase, as a
shell passes `search "pull request"`. The hits come newest first, at most
`--limit` (10 unless said), and `more` counts the others. Each one's
`excerpt` is the text around its first match, on one line, with an ellipsis
where it was cut. `sessions` says each hit's session once: its key is the
reference each of its hits starts with.

`--who` says whose words to look in, and may be given again or with commas:

| `--who`    | Its words                                                                                             | `kind`                                                                         |
| ---------- | ----------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| `user`     | the person's own: what they typed, without what the host put before it                                | `human`, `command`, `shell`                                                    |
| `agent`    | the agent's own text                                                                                  | `text`                                                                         |
| `subagent` | what a subagent was told, and its text; the hit names it in `subagent`                                | `task`, `text`                                                                 |
| `tool`     | what the tools answered; the hit names the tool in `tool`                                             | `result`, `error`                                                              |
| `host`     | what the host adds: context, reminders, compaction summaries, notifications, other sessions' messages | `context`, `summary`, `notification`, `peer`, `interruption`, `output`, `host` |

Without it, search looks in the person's words and the agent's. `all` takes
every one. `--kind` keeps one kind, such as `--kind command` or
`--kind error`, and may be given again.

A fork's transcript starts with its parent's records: they are hits once, as
the parent's. Where the parent's transcript is gone, they are hits of the
fork's copy, and `copy` names the fork.

## show

`show` opens what a reference names. For a record, it is the turn the
record is in: its prompt, the agent's text, each call with its arguments in
short and its result. The item the reference names has `"at":true`. The
answer's `t` is that record's time; each item's `t` is its hour on that day,
or its day and hour on another. Each item's `ref` follows its session's:
`toolu_a05` in the session `claude:aaaa1111-…` is
`claude:aaaa1111-…/toolu_a05`.

`--size` says how many characters of JSON to print at most (4000 unless
said, 1000 at the least). The turn's prompt, the record and the agent's final answer are always
shown, in short at the least; the items nearest the record come next, as
many as fit. A larger size never shows less of a text. `left` counts the
items left out before and after those shown, and in `chars` the characters
of text not shown:

```sh
coding-agent-timeline show claude:aaaa1111-0000-4000-8000-000000000001/toolu_a05 --size 1000
```

```json
{"ref":"claude:aaaa1111-0000-4000-8000-000000000001/toolu_a05","t":"2026-11-02T10:00:40+01:00",
 "session":{"ref":"claude:aaaa1111-0000-4000-8000-000000000001","project":"shop","title":"Price list"},
 "turn":"aaaa1111-u001",
 "items":[{"ref":"aaaa1111-u001","t":"10:00:00","who":"user","kind":"human","text":"Add the price list"},
          {"ref":"toolu_a04","t":"10:00:30","who":"agent","call":"Bash","args":"gh pr create --fill",
           "result":"https://github.com/example/shop/pull/7\n"},
          {"ref":"toolu_a05","t":"10:00:40","who":"agent","call":"Bash","args":"npm test",
           "result":"Exit code 1\nnpm error Missing script: \"test\"","error":true,"at":true},
          {"ref":"aaaa1111-u022","t":"10:00:45","who":"agent","kind":"text",
           "text":"Done: the price list is in, and pull request 7 holds it."}],
 "left":{"before":4,"after":1,"chars":171}}
```

For a session, it is its turns, by their prompts, the first and the last
first, and its subagents' ids. For a subagent, it is its first task: what it
was told, what it did and what it answered; each other time it was told
something counts in `turns`. A call that started a subagent names it in
`subagent`.

## resolve

`resolve` says what a reference names, and where its transcript holds it,
without its text:

```json
{"ref":"claude:aaaa1111-0000-4000-8000-000000000001/toolu_a01","type":"call","project":"shop",
 "title":"Price list","t":"2026-11-02T10:00:04+01:00","who":"agent","call":"Read",
 "turn":"claude:aaaa1111-0000-4000-8000-000000000001/aaaa1111-u001",
 "file":"/Users/x/.claude/projects/-Users-x-work-shop/aaaa1111-0000-4000-8000-000000000001.jsonl","line":4}
```

`type` is `session`, `subagent`, `turn`, `message` or `call`.

## References

A reference is spelled from what the host itself records: the host, the
session's whole id, and the record's own id, with the subagent's id between
them for a subagent's record.

| Reference                     | Names                                                                                                                                     |
| ----------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `claude:SESSION`              | a session                                                                                                                                 |
| `claude:SESSION/RECORD`       | a message, by its id; a call or its result, by the call's id; a turn, by the host's id for it, Claude Code's prompt id, else its prompt's |
| `claude:SESSION/AGENT`        | a subagent, such as `agent-a1b2c3`                                                                                                        |
| `claude:SESSION/AGENT/RECORD` | a subagent's record                                                                                                                       |

None of these parts is a position, so a reference stays the same as the
session goes on, as other sessions come, and from one build to the next. A
record the host wrote without an id of its own is named by its turn, else by
its session. A turn's reference stands for its prompt, past any context
or summary the host gave the turn before it. `show` and `resolve` also take the start of a session's id
where no other session starts the same way, a reference without `claude:`,
and a subagent's record named without its subagent.

A fork's transcript copies its parent's records with their ids. A copied
record is the session's that wrote it first: its reference names that
session, and `show` and `resolve` answer the parent's record when given the
fork's. Where the parent's transcript is gone, they answer from the fork's
copy, and `copy` names the fork.

## What cannot be found

A reference that cannot be found gets status 1 and says why in `error`:

```json
{"ref":"claude:9999aaaa-0000-4000-8000-000000000999","error":"absent",
 "message":"no transcript of session 9999aaaa-0000-4000-8000-000000000999 on this machine: the oldest here was last active on 2026-11-01, and the host deletes them after a while; a session of another machine is not here"}
```

- `absent`: no transcript of that session on this machine. It may be another
  machine's, or older than what the host keeps. `copies` names the forks
  whose transcripts hold copies of its records, the first few of them.
- `ambiguous`: the start of an id that several sessions share. `candidates`
  names them.
- `no-record`: the session is here, and holds no record or subagent of that
  id.
- `unreadable`: the session's transcript is here and cannot be read.

## What it prints

Strings shaped like keys, tokens and passwords are blanked in all it prints,
as `[redacted secret]`, with the patterns of a session's report: each text is
blanked whole before it is cut. Everything else is printed as the
transcripts hold it, the person's prompts included: the answers are for the
agent working on this machine.
