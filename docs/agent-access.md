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
the current folder or under it. Where no session started there, they look in
the nearest folder above that has some. The answer's `scope` says where it
looked and how many sessions it read:

```json
{"scope":{"dir":"/Users/x/work/shop","sessions":3}, …}
```

- `--all` looks in every session on this machine.
- `--project NAME` looks in the sessions of the project of that name, as each
  hit's `project` names it.
- `--session REF` looks in one session, its subagents included.
- `--since TIME` and `--until TIME` keep what was written from a day, such as
  `2026-11-01`, or a time, such as `2026-11-01T14:05`, and before then. A day
  given to `--until` is included. `--since` also leaves unread the
  transcripts that last changed before it.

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
is its last activity. `--limit N` keeps the N last active, and `more` counts
the others.

## search

```sh
coding-agent-timeline search totals --who tool --all
```

```json
{"scope":{"all":true,"sessions":7},
 "hits":[{"ref":"claude:aaaa1111-0000-4000-8000-000000000001/toolu_a07","t":"2026-11-02T10:06:00+01:00",
          "project":"shop","title":"Price list","who":"tool","kind":"result","tool":"Agent",
          "excerpt":"The totals are in prices.md."}],
 "more":0}
```

A message is a hit when it holds every word, in any order: a word matches
the start of a word, in any case, so `play` finds "Playback" but not
"Display". Words in quotes, `"pull request"`, match in that order, with any
spaces between them. The hits come newest first, at most `--limit` (10
unless said), and `more` counts the others. Each one's `excerpt` is the text
around its first match, on one line.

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
the parent's.

## show

`show` opens what a reference names. For a record, it is the turn the
record is in: its prompt, the agent's text, each call with its arguments in
short and its result. The item the reference names has `"at":true`. `--size`
says about how many characters of text to show (4000 unless said): a smaller
size keeps fewer items around that one, and cuts their texts shorter. `left`
counts the items and characters left out:

```sh
coding-agent-timeline show claude:aaaa1111-0000-4000-8000-000000000001/toolu_a05 --size 300
```

```json
{"ref":"claude:aaaa1111-0000-4000-8000-000000000001/toolu_a05",
 "session":{"ref":"claude:aaaa1111-0000-4000-8000-000000000001","project":"shop","title":"Price list"},
 "turn":"claude:aaaa1111-0000-4000-8000-000000000001/aaaa1111-u001",
 "items":[{"ref":"claude:aaaa1111-0000-4000-8000-000000000001/aaaa1111-u001","t":"2026-11-02T10:00:00+01:00",
           "who":"user","kind":"human","text":"Add the price list"},
          {"ref":"claude:aaaa1111-0000-4000-8000-000000000001/toolu_a04","t":"2026-11-02T10:00:30+01:00",
           "who":"agent","call":"Bash","args":"gh pr create --fill","result":"https://github.com/example/shop/pull/7\n"},
          {"ref":"claude:aaaa1111-0000-4000-8000-000000000001/toolu_a05","t":"2026-11-02T10:00:40+01:00",
           "who":"agent","call":"Bash","args":"npm test","result":"Exit code 1\nnpm error Missing script: \"test\"",
           "error":true,"at":true}],
 "left":{"before":4,"after":2}}
```

For a session, it is its turns, by their prompts, and its subagents'
references. For a subagent, it is its first turn: what it was told, what it
did and what it answered. A call that started a subagent names it in
`subagent`, a reference `show` takes.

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

| Reference                     | Names                                                                                    |
| ----------------------------- | ---------------------------------------------------------------------------------------- |
| `claude:SESSION`              | a session                                                                                |
| `claude:SESSION/RECORD`       | a message, by its id; a call or its result, by the call's id; a turn, by its prompt's id |
| `claude:SESSION/AGENT`        | a subagent, such as `agent-a1b2c3`                                                       |
| `claude:SESSION/AGENT/RECORD` | a subagent's record                                                                      |

None of these parts is a position, so a reference stays the same as the
session goes on, as other sessions come, and from one build to the next.
`show` and `resolve` also take the start of a session's id where no other
session starts the same way, a reference without `claude:`, and a subagent's
record named without its subagent.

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
  machine's, or older than what the host keeps. `copies` names the forks that
  copied some of it.
- `ambiguous`: the start of an id that several sessions share. `candidates`
  names them.
- `no-record`: the session is here, and holds no record or subagent of that
  id.

## What it prints

Strings shaped like keys, tokens and passwords are blanked in all it
prints, as `[redacted secret]`, with the patterns of a session's report.
Everything else is printed as the transcripts hold it, the person's prompts
included: the answers are for the agent working on this machine.
