# Agent access

Run `coding-agent-timeline --help` for the short list of commands.
Use `coding-agent-timeline --help-build` for the options that apply
when you build the timeline without a command.
Ask for one command's options with `coding-agent-timeline cost --help`
or `coding-agent-timeline search --help`. The same names work in MCP
without the leading dashes.

The commands answer an agent's questions about the sessions this machine
keeps: what was asked, what was said, what was done, and where; and of the
work itself, the calls counted, the files they read and changed, what the
work cost, what changed around it,
the pull requests it went into, two ways of working side by side, and what
the work of a time came to. Each
prints one JSON object on one line. `page` writes the timeline page of what
they found, for the person to open.

```sh
coding-agent-timeline sessions                       # this folder's sessions, the last active first
coding-agent-timeline search release notes           # the messages that hold both words
coding-agent-timeline show claude:6f0c…/toolu_01X…   # the turn around a reference
coding-agent-timeline resolve claude:6f0c…           # what a reference names, and where
coding-agent-timeline calls --tool LSP --by day      # the calls of a tool, counted by day
coding-agent-timeline files --file lib/store.ts      # the sessions that touched a file, and what each read first
coding-agent-timeline cost --since 2026-12-05        # what the work cost, the sessions' own agents and their subagents apart
coding-agent-timeline events --kind plugin           # the plugins installed and updated
coding-agent-timeline events --session claude:6f0c…  # the tools a session lost and got back, and when
coding-agent-timeline prs --state merged             # the pull requests worked on, with the work on each
coding-agent-timeline compare --all --group host:codex  # Codex's turns and pull requests against the others'
coding-agent-timeline summary --all --since 2026-12-05 --by project  # what the work came to, by project
coding-agent-timeline page --repo shop --all         # the page of the work on a repository's pull requests
coding-agent-timeline calls --page report-6f0c1a2b.html  # the calls of a report someone sent
```

The status is 0 for an answer, 1 for a reference that cannot be found, with
its reason in the JSON, and 2 for a mistake in the arguments, said on stderr.
The same commands are an MCP server's tools: see [The MCP server](#the-mcp-server).
Its prompt runs [a retrospective](#a-retrospective) with them.

The functions behind them return the same objects: `sessions`, `search`,
`show`, `resolve`, and `isMissing` to tell an answer from what cannot be
found, in `lib/access.ts`; `calls`, `events` and `prs` in `lib/work.ts`; `files`
in `lib/touched.ts`;
`cost` in `lib/spend.ts`; `compare` in `lib/compare.ts`; `summary` in
`lib/summary.ts`; `page` in
`lib/page.ts`.

## Hosts

The commands read the sessions of Claude Code, Codex, Copilot and
Antigravity alike, each named by a reference that starts with its host:
`claude:`, `codex:`, `copilot:` or `antigravity:`.
Codex keeps its threads in `~/.codex`, or the folder `CODEX_HOME` names:
`sessions/` and `archived_sessions/`, one rollout of JSON lines per
thread, compressed with zstd or not, a long thread in several. A thread's
title is the last name Codex's index gives it, else its first prompt.

What Codex records is read as Claude Code's is:

- Messages, calls and results are the model's history. What Codex adds to
  a user message for the agent to read (its environment, `AGENTS.md`,
  skills, the editor's context before the person's words) is the host's
  context, and its notices of a subagent's end are notifications, which
  read as the subagent's state and answer.
- A subagent's thread is its session's subagent, a subagent's own subagent
  too. A fork's thread starts with the lines it copied of the thread it
  was forked from: those are that thread's records, as a Claude Code
  fork's copies are, at the times they were first written, and the fork's
  own start after them. Where the thread
  forked from is gone, the copies cannot be told from the fork's own.
- The calls the `exec` tool makes itself, MCP tools', shell commands and
  file changes, are calls too, of the agent that ran `exec`, named as the
  model names them: `mcp__SERVER__TOOL`, `exec_command`, `apply_patch`.
- A call failed where Codex says so: a shell's exit code other than 0, a
  patch's, its words for a call that could not run or was aborted, or an
  MCP call that Codex marked failed.
- Codex names to the tools it runs no thread, so a Codex session's current
  turn is not left out of `calls` and `prs`.

Copilot, as VS Code's agent host and the Copilot CLI run it, keeps a
folder for each session in `~/.copilot/session-state`, or under
`COPILOT_HOME`: its events, one JSON line each, and `workspace.yaml`, which
gives its folder, its client and its title. An older Copilot wrote one
`ID.jsonl` file a session. What Copilot records is read as Claude Code's
is:

- A turn is Copilot's interaction. A message sent to steer the agent as it
  works is queued in its turn. What Copilot sends in the person's place, as
  an autopilot's nudge, is the host's context.
- A subagent is the one a `task` call started. Its records are in its
  session's file; what it was told is the call's prompt.
- A call failed where Copilot says so: a tool that did not succeed, or a
  shell's exit code other than 0.
- A request's tokens are those Copilot recorded of it. An older Copilot
  recorded none, and a Copilot may keep a subagent's to itself: the
  subagent's end then tells that it spent tokens. Such a session's cost is
  unknown, not 0.
- Copilot's background requests on a small model, such as to name a
  session, are not counted: Copilot's own totals leave them out.
- Copilot writes no failed request in its file.

Antigravity's CLI, `agy`, keeps each conversation's steps in
`~/.gemini/antigravity-cli/brain`, and the folder each worked in, its title
and the conversation that started it in `conversation_summaries.db` beside
it, which the commands read with Node's SQLite. A conversation that agy's
summaries do not name has no folder, so no project. What agy records is
read as Claude Code's is:

- agy names no turn, call or request, and the commands name each by its
  step. A turn is named by its prompt's step, such as
  `antigravity:CONVERSATION/s0`. A call is named by the step that made it
  and its place there, such as `s8.1`, from when it is made. A call's
  result is the next result after it, in the order of the steps. In agy's
  own files, the step of a call's result names the call too: a page and
  records files keep no steps.
- A subagent is a conversation of its own, started by an `invoke_subagent`
  call whose result names it; its records are in the turn that was open
  when it started. Its records' ids start with the first 8 characters of
  its own id and a dot, as `antigravity:CONVERSATION/SUBAGENT/8a6a0002.s1.0`.
- A call failed where agy says so: an error, or a command's exit code other
  than 0. Its time is to the second, when its tool started; its result's,
  when it ended.
- agy writes no compaction, and does not say how many tokens a model
  reasoned with.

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
- `--session REF` looks in one session, wherever it started, its subagents
  included.
- `--filter QUERY` keeps the sessions that pass a query, wherever the
  command looks, as the page's [filter](reading-the-page.md#filter) does:
  `host:codex`, `model:opus-5.5 AND cost:>2`, or
  `(tool:Agent OR subagents:>0) -project:lab`. A value matches in part and
  in any case; `project:/^lab$/` matches a whole value. `sessions --help` lists the
  fields, and the MCP tools' `filter` names them. `scope.filter` repeats
  it.
  - `start` and `end` take local dates such as `start:>=2026-12-01`; a day
    or month names its whole span. Quote a time of day, as
    `end:<"2026-12-01 12:00"`.
  - `duration`, `worktime` and `waiting` take seconds or `min`, `h` and `d`,
    as `duration:>2h`. `output` and `context` take token counts, as
    `context:>500k`.
  - `repo` names a repository; `commits`, `prs` and `errors` are counts;
    `fork:true` selects forks; `id` matches a short or whole session id.
  - `file` names a file the session's calls touched, by its path as
    [`files`](#files) shows it: from the session's folder, else from `~`,
    else whole. `file:lib/store.ts` is any such path that ends with
    `lib/store.ts`; a whole path, or one from `~`, is that file alone, outside
    the session's folder. It matches the path as written, in its case.
    `file:edit:lib/store.ts` keeps the sessions that edited it; `read:` and
    `search:` keep those that read or searched it. A pattern, as
    `file:/\.st$/`, is tested on the paths.
  - The fields are read as a page of the sessions in the time asked for
    would show them: a session with no prompt or call in that time passes
    no filter.
  - A number that a session's source does not tell is unknown, not 0, and
    passes no comparison: Codex's transcripts tell of no API error, so
    `errors:0` keeps none of its threads; an older Copilot counts no
    tokens, so `cost:>=0` keeps none of its sessions.
  - A filter of `host` alone reads no transcript. Any other field reads
    the sessions' transcripts as a page does: `--since` makes it read
    fewer.
- `--since TIME` and `--until TIME` keep what was written from a day, such as
  `2026-11-01`, or a time, such as `2026-11-01T14:05`, and before then. A day
  given to `--until` is included. A time is of this machine's zone, or of UTC
  where it ends in `Z`, as `2026-11-01T14:05Z`.

The session asking, named by `CLAUDE_CODE_SESSION_ID` in the agent's
environment, is named once in `scope.current`. Its current turn, the question
being asked, is never a hit; its earlier turns are.

## Several homes of Claude Code

Claude Code keeps its sessions in one home: `~/.claude`, or the folder
`CLAUDE_CONFIG_DIR` names. A person with two profiles has two homes, and the
commands read the one in use where they run. `--claude-home DIR` reads the
home it names instead; given again, each of them:

```sh
coding-agent-timeline calls --failed --by tool --claude-home ~/.claude --claude-home ~/.claude-shop
```

```json
{"scope":{"dir":"/Users/x/work/shop","sessions":9,
          "homes":[{"home":"/Users/x/.claude","sessions":120,"shared":1},
                   {"home":"/Users/x/.claude-shop","sessions":31,"shared":1}]}, …}
```

- Nothing looks for homes: only those given are read. The home in use is read
  too only where it is one of them.
- Every command but `open` takes it, so a page, a report and records files are
  made of the same sessions. `mcp` takes it for all its tools: they have no
  argument for it, so an agent cannot read a home that the person did not
  give. `--page`, `--records` and `--reuse` say where the sessions are, and
  are not given with it.
- `scope.homes` names each home, how many sessions it holds, whatever the
  scope, and how many of those another home holds too, `shared`. `error` says
  why a home, or a part of it, could not be read; the others still answer. A
  command that prints no JSON says so on stderr.
- A home given twice, or by a link, is read once.
- A session that several homes hold is one session, and each of its records
  counts once. Where each home's transcript went on by itself, the session
  holds what both say. `sessions` gives it `copies`, how many transcripts hold
  it.
- Where two transcripts of a session tell a record of one id differently,
  `show` and `resolve` answer `ambiguous`, with the `files` that hold it.
- Where one home's transcript of a session cannot be read, `show`, `resolve`
  and `report` answer from the others. `show` and `resolve` name the files
  not read in `unreadable`; `report` counts them on stderr.
- The other hosts have one home each, read once, however many homes of Claude
  Code are given. So do not add the answers of two runs, one a home: they both
  count the other hosts' work.

## A page

`--page FILE` reads a page of the timeline instead of this machine: a
session's report someone sent, or a whole timeline. `sessions`, `search`,
`show`, `resolve`, `calls`, `cost` and `events` take it, and answer what they
would of the same sessions here, as far as the page holds them. Only the
page's data is read, as the page reads it; none of its script runs. A page
of another version of the data, or whose data the page cannot read, is
refused.

```json
{"scope":{"page":"/Users/x/Downloads/timeline.html","sessions":9,"lacks":["depth","ids"]}, …}
```

- The page's sessions are the scope: `--project`, `--session` and
  `--filter` narrow it;
  the folder plays no part, and a relative `FILE` is read from it. A page
  names a project as it shows it, such as `Probe · work`: `--project` takes
  that name. No session asks: a page's turns are all answered.
- `scope.lacks` names what the page does not hold: the parts a report left
  out, as `--keep` names them; `depth`, each call's arguments and answer,
  which a whole timeline never holds; `ids`, its calls' own ids; and
  `files`, the files its calls touched, which a page without `details` does
  not hold, nor one made before pages held them: there a `file` filter
  keeps no session. A call
  without its arguments gives what it acted on as its `args`, or none, and
  an empty answer; a prompt a report left out reads empty.
- A call without its id is `call-N`, a prompt `prompt-N` and a subagent
  `agent-K`, their places in the page: references only that page answers.
  `resolve` gives each call's `page` reference, by its time and tool, which
  holds in any page of the session and on the machine it ran on. Its `file`
  is the page and the session, `timeline.html#claude:ID`, and its `line`
  the record's place in what the page holds of that session.
- A prompt keeps its number in its session's whole transcript, as the page
  shows it, even in a report cut to a window: `#38` is the prompt the page
  labels 38.
- `scope.warnings` names the page's text that is not text, read as empty.
- A turn is a prompt and what followed until the next, as the page draws it:
  a prompt queued while the agent worked opens one of its own, and a Codex
  turn is named by its prompt. An agent's answer is one message, however
  many it was written in, and a message is named by its turn's reference: a
  page holds no message's id. A subagent's messages and calls are in the
  turn of its prompt before them, where the page holds that prompt's id.
- A tool is named as the page shows it, such as `pharo · evaluate`, which
  `--tool` takes; a reference by time and tool takes its own name,
  `evaluate`, as here.
- `sessions` adds a report's `evidence`: its sections, each with its facts
  and its text, a long text cut in its middle, blanked as all answers are.
- `cost` counts by `turn` by default, from each turn's figures. A turn
  counts whole at its prompt's time, for `--since`, `--until`, `--split` and
  the times it is counted by: its `window` says `turns`. `webSearch` is what
  a turn cost beyond its tokens.
- `cost` counts the page's requests one by one for `--by who`, `agent` or
  `request`, `--who`, `--basis requests`, and `--of` a subagent. A page holds
  each request's tokens and cost, its session or subagent, and its turn, but
  not its model nor what it read before: `--by model` and `--by trigger` are
  refused, and these answers have no `costs` by kind, `model`, `trigger`,
  `reasoning`, `fresh` or `unpriced`. A request's reference opens its turn,
  or the prompt its subagent worked for: the requests of one turn, or of one
  such prompt, share it. A request made before its session's first prompt
  counts here, in no turn's figures. An older page holds no request: build
  it again.
- On a page, a cache write for an hour counts in `cacheWrite`. A page's turn
  opens at a prompt; on this machine, a turn is the one the host records,
  and Claude Code also opens one where it gives the agent context itself, as
  after a compaction. There, `--basis turns` on this machine and on a page
  count the requests in different turns.
- `events` answers the page's releases and the settings and guidance its
  calls wrote, as far as what they acted on names the file: without
  `depth`, a call holds only the file's name, which tells `CLAUDE.md`,
  `AGENTS.md`, `SKILL.md` and `.mcp.json` alone. Its `lacks` names `plugin`
  and `host`, which only this machine holds.
- The MCP server keeps the two pages it read last, and reads a page again
  when its file changes.

## Records files

`--records PATH` reads the sessions of records files, which another tool may
have written, instead of this machine's: a folder's, or one file's. The
commands that answer an agent take it, and `mcp` for all its tools. Those sessions are the scope,
as a page's are. `scope.lacks` names what their source does not tell, such as
`usage`, and `scope.warnings` the files and lines that are not read.
[Records files](records.md) describes them.

## sessions

```json
{"scope":{"all":true,"sessions":7},
 "sessions":[{"ref":"claude:bbbb2222-0000-4000-8000-000000000002","project":"shop","title":"Fix the totals",
              "start":"2026-11-02T11:30:00+01:00","end":"2026-11-02T12:40:20+01:00","turns":2,
              "fork":"claude:aaaa1111-0000-4000-8000-000000000001","outcome":"verified"},
             {"ref":"claude:aaaa1111-0000-4000-8000-000000000001","project":"shop","title":"Price list",
              "start":"2026-11-02T10:00:00+01:00","end":"2026-11-02T10:21:00+01:00","turns":7,"subagents":1,
              "outcome":"unchecked"}],
 "more":5}
```

Each session's `turns` counts the prompts that opened its turns, `subagents`
the subagents it ran, and `fork` names the session it was forked from.
`outcome` says what came of its work, by its calls in the time asked for,
its subagents' included, as `--filter outcome:` reads it: `unfinished`,
`unedited`, `unchecked`, `failing`, `unclear` or `verified`, the first of
these rules that holds:

- `unfinished`: its last call has no result, as when it was stopped or
  still runs, or the person declined that call.
- `unedited`: no call edited the work.
- `unchecked`: no check ran after the last edit.
- `failing`: after the last edit, the last check of some kind failed.
- `unclear`: after the last edit, how one of the last checks ended is not
  told, as when its output went through a pipe.
- `verified`: after the last edit, the last check of each kind passed.

What edits and what checks the work is said under [`calls`](#calls). A
page built before outcomes were read gives none. `end`
is its last activity: its last record with a time, not a line its host
added later, such as a title. A session whose transcript cannot be read is listed
with `unreadable`, saying why, and when it last changed; a Codex thread
whose later rollout cannot be read is listed as read, with `unreadable`
too. `--limit N` keeps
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

To list messages without a search word, give `--who` or `--kind`.
For example, `search --kind human` lists the person's prompts and
`search --who user` also lists commands and shell lines. The excerpt
starts at the beginning of each message.

A message is a hit when it holds every word, in any order: a word matches
the start of a word, in any case, so `play` finds "Playback" but not
"Display". Words in quotes, `"pull request"`, match in that order, with any
spaces between them; an argument that holds spaces is such a phrase, as a
shell passes `search "pull request"`. The hits come newest first, at most
`--limit` (10 unless said), and `more` counts the others. Each one's
`excerpt` is the text around its matches, on one line, with an ellipsis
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

`show` opens what a reference names. It accepts `--all` for convenience.
A reference already looks in every project of the selected source. For a record, it is the turn the
record is in: its prompt, the agent's text, each call with its arguments in
short and its result. The item the reference names has `"at":true`. For a
call whose short arguments do not show them whole, that item also has
`input`: its arguments by their names, such as the exact command. The
answer's `t` is that record's time; each item's `t` is its hour on that day,
or its day and hour on another. Each item's `ref` follows its session's:
`toolu_a05` in the session `claude:aaaa1111-…` is
`claude:aaaa1111-…/toolu_a05`. Of a call, that item also has `secs`, the
seconds until its result, and `beforeStart` and `afterStart`, as
[`calls`](#a-calls-start) gives them.

`--size` says how many characters of JSON to print at most (4000 unless
said, 1000 at the least). The turn's prompt, the record and the agent's final answer are always
shown, in short at the least; the items nearest the record come next, as
many as fit. A larger size never shows less of a text. `left` counts the
items left out before and after those shown, and in `chars` the characters
of text not shown. A call of more arguments than fit, each in short, has
them in `input` as one text, their JSON, cut. Where the item the reference names was cut, `left.size`
is the `--size` that shows it whole:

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
           "result":"Exit code 1\nnpm error Missing script: \"test\"","error":true,
           "secs":1.2,"beforeStart":0.9,"afterStart":0.3,"at":true},
          {"ref":"aaaa1111-u022","t":"10:00:45","who":"agent","kind":"text",
           "text":"Done: the price list is in, and pull request 7 holds it."}],
 "left":{"before":4,"after":1,"chars":171}}
```

For a session, it is its turns, by their prompts, the first and the last
first, and its subagents' ids. A turn the person's prompt opens has its
number, `n`; a prompt sent while the agent worked opens no turn, and
`claude:SESSION/#N` opens the turn it came in. For a subagent, it is its first task: what it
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
 "page":"claude:aaaa1111-0000-4000-8000-000000000001/@2026-11-02T09:00:04Z/Read",
 "file":"/Users/x/.claude/projects/-Users-x-work-shop/aaaa1111-0000-4000-8000-000000000001.jsonl","line":4}
```

`type` is `session`, `subagent`, `turn`, `message`, `call` or `tools`, what
the host told the agent of [its tools](#the-tools-an-agent-lost). A call's
`page` is its reference as the timeline page opens it, by its time and tool:
give it to a person with the page, as `timeline.html#ref=` followed by it. A
call also has its `secs`, `beforeStart` and `afterStart`, as in `show`.

## calls

```sh
coding-agent-timeline calls --tool bash --args grep --all --since 2026-11-01
```

```json
{"scope":{"all":true,"sessions":7},"total":{"sessions":3,"turns":12,"calls":41,"failed":2,"secs":63.5,"ran":60.1},
 "calls":[{"ref":"claude:aaaa1111-0000-4000-8000-000000000001/toolu_a09","t":"2026-11-02T10:12:00+01:00",
           "tool":"Bash","args":"grep -rn total lib/","secs":0.4}, …],
 "more":31}
```

The calls, newest first, each with its reference, which `show` and `resolve`
take, its tool, its arguments in short, `about`, what the agent said the
call is for where it said so, the seconds until its result, and
`error`, `waits` (it waited for the person's answer, as a question does) and
`subagent` where they hold. A failed call also has `failure`, its class, and
`message`, what it answered on one line, as the page shows them:

```json
{"ref":"codex:019a…/call_sh2","t":"2026-11-03T10:00:09+01:00","tool":"exec_command","args":"git push",
 "secs":1.2,"error":true,"failure":"exit code","message":"Exit code 1 · rejected"}
```

A call that checks the work has `check`, its kind: `test`, `build`, `lint`
or `types`, and `result`, how it ended: `passed`, `failed`, or `unclear`
where nothing tells. A call that edited the work has `edit`. A call that
makes a failed call again has `repeats`, that call's reference, and
`attempt`, 2 for the first time again; `loop` says that nothing was edited
between them:

```json
{"ref":"claude:aaaa…/toolu_b12","t":"2026-11-03T10:04:00+01:00","tool":"Bash","args":"npm test","secs":41.2,
 "error":true,"failure":"exit code","message":"Exit code 1 · 2 failed","check":"test","result":"failed",
 "repeats":"claude:aaaa…/toolu_b10","attempt":2,"loop":true}
```

- A check is a shell command that runs one, as `npm test`, `cargo clippy`
  or `tsc`, also after `cd DIR &&`, variables, a runner such as `npx` or
  `uv run`, or a package manager's options, as `pnpm -r test`; or a
  plugin's tool, as Pharo's `test_run`. A project's own scripts, as
  `npm run check`, are checks where `checks` in the folder's `config.json`
  names them: each kind with a list of patterns, each matching a command
  from its start, with its runner or without. A command that runs several
  checks counts as the first kind of test, lint, types and build it runs.
- A check's result is its call's status: it failed where its call failed.
  Where the command's status is not the check's, how it ended is
  `unclear`: a pipe after it, as `npm test | tail`, unless `pipefail` is
  set; a command after it but for `&&`, as `npm test || echo FAIL`; a loop
  in the command; a run in the background, asked by its call or after a
  timeout; or a command whose host does not tell how it ended: Copilot's
  without an exit code, agy's it stopped waiting for. A later call that
  reads how such a command ended, as agy's `command_status`, does not settle
  the check. A plugin may read how its tool's check ended from its answer,
  as Pharo's `test_run` says how many tests failed. Its `critique_run` gives
  advice. Neither its findings nor a failure of that tool changes the
  checks that decide `outcome`. A tool error still appears in `calls --failed`.
- A call edited the work where it did not fail and either wrote a file in
  the folder its session started in, wherever the call ran, or is a
  plugin's tool that changes code. Where that folder is not known, any file
  is the work but the hosts' own, as their plans and memory. A file
  outside that folder, as a scratch file or the agent's memory, is not the
  work.
- A repeat is a later call of the same agent, in the same turn, among its
  next five calls: the first with the same tool and the same detail as the
  failed one, where its arguments are the same too. The detail is what the
  page shows of a call.

`total` counts the sessions and turns in the
time asked for, and the calls kept, their failures, their seconds and those
they [ran](#which-tools-are-slow). The current
turn of the session asking, the question itself, is left out, here and in
`prs`. A call's
seconds run from it to its result: calls made at once each count theirs,
where a session's report merges them.

### A call's start

Claude Code notes when it starts a call, in its recent versions. A call may
wait a long time between its request and that start. Where the note is there,
the call's seconds are also told in two:

```json
{"ref":"claude:5a1e0002-…/toolu_01reset","t":"2026-12-14T10:00:02+00:00","tool":"mcp__scales__reset",
 "args":"{\"all\": true}","secs":200.6,"beforeStart":200.4,"afterStart":0.2}
```

- `beforeStart` runs from the request to the start, and `afterStart` from the
  start to the result. `secs`, `--slow` and the totals keep the whole time.
- No record says what the call waited for, nor when a server received it. So
  a long call does not prove that its tool or its server is slow.
- A call without them has a start that is not known: its wait is not 0. The
  host noted none; or it noted two at different times, one before the request
  or after the result, or one of another tool. Two calls of one id in a
  session have none either. That holds where a filter or a time leaves out one
  of the two. A page holds no starts, and a records file leaves out one that
  is contradicted.
- Such a call has `overlapped` instead, where it holds: the seconds during
  which at least one other call of its session was also waiting for its
  result. It does not say that the call waited. It says that these seconds may
  be the other calls' work, and that only the rest is surely not.
  - Every other call of the session counts, its subagents' too, also those that
    a filter or a time leaves out, but not those of another session, nor a
    call without a result.
  - A call that only waits does not count either: for subagents, for the
    person's answer, or, in Codex, for the calls that a script makes. `exec`
    runs that script and `wait` waits for it. Each call that the script makes
    counts itself.
  - A page holds the time of a call to the second. There, a call may seem to
    overlap the one before it by less than a second.
- `total` and each row have `starts`, for the calls with a result:
  - `known` counts the calls with a known start, and `beforeStart` and
    `afterStart` add up their seconds. Without a known one, no seconds are
    given.
  - `unknown` counts the others, and `overlapped` adds up the seconds that
    other calls overlap. `alone` counts those that no other call overlaps, and
    `aloneSecs` adds up their seconds: the best sign of how long the tool
    itself takes.
- The seconds are added call by call. Calls made at once overlap, so the sum
  is not time on the clock.

Here a tool looks slow, with 23 seconds a call. The calls that ran alone took
less than 2 seconds each. The others were asked at once:

```json
{"calls":2400,"failed":15,"secs":56000,"ran":3000,
 "starts":{"known":0,"unknown":2400,"overlapped":53000,"alone":350,"aloneSecs":570},"tool":"mcp__scales__check"}
```

### Which tools are slow

`secs` holds what a call waited for, so it does not say which tool is slow.
`ran`, in `total` and in each row, adds up the seconds the calls ran:

- `afterStart`, where the host noted the start;
- else the seconds that no other call of the session overlaps: `secs` without
  `overlapped`. That is the least that may be the tool's own work. A tool that
  is always asked together with others may have worked for longer.

`--ran` keeps the calls that ran 30 seconds or more, and `--order ran` ranks
the rows or the calls listed by it:

```sh
coding-agent-timeline calls --ran --by tool
```

```json
{"scope":{…},"total":{"sessions":2,"turns":2,"calls":1,"failed":0,"secs":42,"ran":41.8,"starts":{…}},
 "rows":[{"calls":1,"failed":0,"secs":42,"ran":41.8,
          "starts":{"known":1,"unknown":0,"beforeStart":0.2,"afterStart":41.8},
          "tool":"mcp__scales__weigh","example":"claude:5a1e0001-…/toolu_01pears"}]}
```

[Finding what failed and what took long](investigating.md) shows them in use.

### One tool with several names

Hosts may name one tool in several ways. The Pharo plugin's `evaluate` is
`mcp__plugin_pharo-agent_pharo__evaluate` in Claude Code, and
`mcp__pharo__evaluate` elsewhere. In Codex, `image_call` passes a call on to
the tool that its arguments name. `--by tool` counts these as one tool:

```json
{"calls":4,"failed":0,"secs":8,"ran":8,"tool":"mcp__pharo__evaluate",
 "names":["mcp__pharo__evaluate","mcp__pharo__image_call","mcp__plugin_pharo-agent_pharo__evaluate"]}
```

- `names` lists the names that the hosts give, where one is not `tool`.
- `--tool mcp__pharo__evaluate` keeps the calls of all of them, and `--tool`
  with a host's name keeps the calls of that name only. `prs --tool` does the
  same.
- A call listed keeps its host's name in `tool`. `runs` names the tool that it
  was passed on to. It is a check, or an edit, where that tool makes one.
- Two servers may each have a tool of the same name. These stay apart, as
  `mcp__scales__evaluate` and `mcp__pharo__evaluate`.
- A plugin says which names are one tool, in its `toolOf()`. The base joins
  none.

### Its options

- `--tool NAME` keeps the calls of that tool, in any case, each `*`
  matching any characters, as `mcp__scales__*`, `*weigh` or `mcp__*__save`;
  given again, of either. Quote it, so that the shell leaves `*` as it is.
  A name that no call read is of is named in `note`, with the tools of a like
  name, so that a mistake does not read as "never called":

  ```json
  {"scope":{…},"note":"no call read here is of a tool named weigh; like it: mcp__scales__weigh",
   "total":{"sessions":0,"turns":0,"calls":0,"failed":0,"secs":0,"ran":0},"calls":[]}
  ```

  A tool with [several names](#one-tool-with-several-names) is found by the
  name its rows give, and a call also by the name its host gives.

- `calls --full` gives the whole command in `args`, with line breaks and
  secrets blanked as in `show`. Other arguments and command vectors are
  given as JSON text. A page can only give what it kept. Use `--limit`
  to keep the answer short. This option is for individual calls, so it
  cannot be used with `--by` or `--split`.
- `--args WORDS` keeps the calls whose arguments hold every word, matched as
  `search` matches them; given again, those that hold either. It filters
  every call kept, the other tools' too. Each call's `args` then shows the
  arguments around those words: in one piece, or where they are far apart,
  in a short piece around each. Of more words than there is room for, those
  that the arguments hold the least often are shown.
- `--who agent` keeps the session's own agent's calls; `--who subagent`, its
  subagents'.
- `--failed` keeps the calls that failed.
- `--check KIND` keeps the checks of that kind; given again, of either.
- `--slow` keeps the slow calls: 30 seconds or more until their result,
  and neither a question to the person, a call the person declined, nor a
  call that waits for subagents. A fast tool whose calls waited is among
  them.
- `--ran` keeps those of them that [ran](#which-tools-are-slow) 30 seconds or
  more.
- `--order ORDER` ranks the rows by `calls`, `secs` or `ran`, the most first:
  by `ran` with `--slow` or `--ran`, else by `calls`. Times counted by stay in
  order. It ranks the calls listed by `time`, the newest first, which is the
  default, or by `secs` or `ran`.
- `--sizes` also says how large the tools' answers were, in characters of
  text, as the agent was given them: `size` for a call, and for the total and
  each row counted, `sizes`, with the number of `answers`, their `median`,
  `max` and `sum`. A picture counts for nothing, and an answer that a
  records file leaves out is of a size not known. Not on a page, which does
  not hold the answers whole.
- `--file PATH` keeps the calls that read, searched or edited that file, as
  [`files`](#files) finds them; given again, either. On a page, it needs
  the calls' arguments, which a page holds with `depth`.
- On a page, a call's class is the one its page gave; its pattern is made
  from its message.
- A `pattern` is a failure's message without what varies from one call to the
  next, so that one kind of failure is one row. The base takes out paths,
  numbers and quoted text, and a plugin the names that its tools' messages
  give. `Undeclared variable: weight` counts as `Undeclared variable: <name>`.
  - A Pharo call for several targets counts with the calls for one that failed
    for the same reason. Its `message` still opens with how many failed.
  - A call that failed for two reasons counts once, in a row of its own.
  - A message not understood keeps its class and its selector, which say what
    to correct.
- `--by DIM` counts them instead, by `tool`, `day`, `week`, `hour`,
  `session`, `who` (`agent` or `subagent`), `agent` (each agent's
  reference), `project`, `failure` (the class), `pattern` (the message
  without its names and numbers) or `check` (its kind); given twice, by
  both, as `--by day --by tool`. A call that did not fail counts under
  `ok`, and a call that is no check under `none`. A row's `example` is the
  reference of one of its calls, which `show` opens. Ranked by `ran`, it is
  the call that ran longest; ranked by `secs`, or with `--slow`, the call with
  the most `secs`; else, with `--sizes`, the call of the largest answer; else
  a row by pattern has its newest failed call. Times come in order, the rest
  as `--order` says:

  ```json
  {"scope":{"all":true,"sessions":7},"total":{"sessions":3,"turns":12,"calls":41,"failed":2,"secs":63.5,"ran":60.1},
   "rows":[{"calls":30,"failed":2,"secs":50.1,"ran":47,"day":"2026-11-02","tool":"Bash"}, …]}
  ```

- `--split TIME` answers each side of a time apart, `before` and `after`,
  each with its sessions, turns and calls, so that a rate compares; counted
  by tool unless `--by` says otherwise:

  ```json
  {"scope":{"all":true,"sessions":7},"split":"2026-12-06T10:54:00+01:00",
   "before":{"sessions":39,"turns":870,"calls":8802,"failed":0,"secs":0,"ran":0,"rows":[{"tool":"Bash","calls":8802,…}]},
   "after":{"sessions":2,"turns":35,"calls":940,"failed":0,"secs":0,"ran":0,"rows":[…]}}
  ```

- `--limit N` keeps N calls (default 20) or rows (default 50); `more` counts
  the others.

The scope is that of `search`: this folder's sessions, `--all`,
`--project`, `--session`, `--filter`, `--since` and `--until`.

## files

```sh
coding-agent-timeline files --all --since 2026-12-01
```

```json
{"scope":{"all":true,"sessions":7},"total":{"sessions":5,"files":212,"calls":640,"reads":380,"rereads":95},
 "files":[{"project":"shop","path":"lib/price.ts","sessions":3,"reads":14,"searches":2,"edits":5,"rereads":6,
           "last":"2026-12-03T16:20:11+01:00"}, …],
 "more":192}
```

The files the calls read, searched or edited, the most touched first, each
by its project and its path from the folder its sessions started in, else
from the home folder as `~`. `sessions` counts the sessions that touched it;
`reads`, `searches` and `edits` the calls that did; `rereads`, of the reads,
those of a file its agent had read before, also before `--since`, with no
edit of it by any agent between, whatever part of it each read. `total` counts the sessions, files, calls,
reads and reads again kept.

A call's files are those its arguments name:

- a file tool's: Claude Code's Read, Edit, Write, Grep and the like, Codex's
  patches, a moved file's new name too, Copilot's `view`, `edit` and
  `grep`, Antigravity's `read_file`, `write_to_file` and `grep_search`, and
  the tools of the MCP servers of
  this machine's files, such as `filesystem`'s `read_file`;
- a shell command's, where its words name them plainly: `cat`, `head`,
  `sed -n` and the like read; `rg`, `grep`, `find` and `ls` search the paths
  they are given, not their pattern; `sed -i`, `tee` and a `>` to a file
  edit. A word with a variable, a substitution, a glob or braces names no
  file, nor do other programs, nor what `xargs` runs.

A path is whole from the folder the call ran in, and from the folder a `cd`
before it went to. After a `cd` to a folder no word names plainly, as
`cd "$TMPDIR"` or `cd -`, a relative path names no file. A search with no
path given names no file. A call of a file tool that failed touched
nothing; a shell command that failed counts, as some of it may have run.

- `--file PATH` answers the sessions that touched that file instead, the
  last first. A whole path, or one from `~`, asks of that file alone;
  another, such as `lib/price.ts`, of every file whose path ends with it.
  Given again, of either. A session that edited it also has `edited`, when
  it first did, and `before`, the files it read or searched in that turn
  before that edit, in order, at most 10, `more` counting the others:

  ```json
  {"scope":{"all":true,"sessions":7},"total":{"sessions":2,"files":1,"calls":21},
   "sessions":[{"session":"claude:aaaa1111-0000-4000-8000-000000000001","project":"shop",
                "title":"Fix the total","path":"lib/price.ts","reads":3,"searches":1,"edits":2,
                "first":"2026-12-03T09:00:05+01:00","edited":"2026-12-03T09:03:00+01:00",
                "before":["lib","lib/tax.ts","test/price.test.ts"]}, …]}
  ```

- `--touch TOUCH` keeps the touches of that kind: `read`, `search` or
  `edit`; given again, either.
- `--limit N` keeps N files or sessions (default 20); `more` counts the
  others.

The scope is that of `calls`, without `--page`.

## cost

```sh
coding-agent-timeline cost --all --since 2026-12-05T23:00
```

```json
{"scope":{"all":true,"sessions":3},
 "window":{"basis":"requests","zone":"Europe/Paris","since":"2026-12-05T23:00:00+01:00"},
 "total":{"sessions":3,"requests":7667,"cost":611.1,
          "costs":{"input":0.06,"cacheWrite":95.41,"cacheWrite1h":33.39,"cacheRead":318.22,"output":164.02},
          "tokens":{"input":15420,"cacheWrite":19159500,"cacheWrite1h":4173419,"cacheRead":1591367368,"output":8206080},
          "context":{"mean":210606,"max":367037},"agents":51,"fresh":7.66},
 "rows":[{"who":"subagent","requests":5857,"cost":459.26,…,"context":{"mean":203059,"max":367037},"agents":48,"fresh":7.66},
         {"who":"agent","requests":1810,"cost":151.84,…,"agents":3}]}
```

What the model requests would cost at API list prices, in US dollars, to
tell why some work cost what it did. Each row and the total give:

- `requests`, and their `cost`;
- `tokens` of each kind, and what each kind cost, in `costs`: `input` neither
  read from the cache nor written to it, `cacheWrite` for short writes,
  `cacheWrite1h` for long writes, `cacheRead` read from it, `output`, and
  `webSearch` where the requests searched the web. Claude's write rates
  are for five minutes and one hour. OpenAI's are for 30 minutes and
  12 hours. Codex reports a single write count, priced at the shorter
  rate. A kind with no tokens is left out;
- `reasoning`: of the output, the tokens the model reasoned with, where the
  host says how many, as Claude Code, Codex and Copilot do;
- `context`: the mean and the largest input a request sent, in tokens: what
  it read from the cache, wrote to it, and the rest;
- `agents`: how many made them, the sessions' own agents and their
  subagents; and `fresh`, what the first request of each of those agents
  cost, where it is among them: the price of starting fresh. An agent whose
  first request is before `--since` has none in the answer;
- `noPrice`: how many were made on a model with no price. Their tokens
  count; their cost is not known, and is not in `cost`;
- `estimated`: how many of them the timeline estimated, and their `cost`:
  Claude Code's compactions' requests, which its transcripts do not count
  (see [Where the data comes from](where-the-data-comes-from.md)). A page
  built before the timeline estimated them holds none.

A daily job checks the table against [Anthropic's model prices](https://platform.claude.com/docs/en/about-claude/pricing.md)
and [OpenAI's standard text and Codex prices](https://developers.openai.com/api/docs/pricing.md).
It proposes new or changed input, output, cache read and long prompt rates
in a pull request. It keeps older models for historical sessions. A model
without a published cache read price stays out. The job stops if it cannot
read a table or if a published cache write price disagrees with the
multiplier the cost calculation uses. Run `node scripts/update-prices.ts`
in a checkout to see the proposed changes in `lib/cost.ts`.

Prices are those of `lib/cost.ts`, the models' list prices: an estimate of
what the requests would cost through the API. It is not what was billed,
nor a share of a subscription's quota, which follows no published formula;
the tokens are the measure that needs no price. `unpriced` names the models
with no price, by how many requests they made. The current turn of the
session asking is left out, its subagents' requests with it, as in `calls`.

`window` names which requests the answer holds, the time zone of its days
and hours, and the `since` and `until` given, the end left out:

- `--basis requests`, the default, holds the requests made in the window,
  at the time each was first recorded;
- `--basis turns` holds the turns started in it, each whole: all its
  requests, its subagents' included, even those made after the window.

A turn holds its subagents' requests, even those made after its next
prompt started.

- `--who agent` keeps the sessions' own agents' requests; `--who subagent`,
  their subagents'.
- `--trigger TRIGGER` keeps the requests of that trigger, of the list
  below; given again, of either. A page does not hold them.
- `--by DIM` counts them by `who` (the default: `agent` or `subagent`),
  `agent` (each agent's reference, `claude:SESSION` or
  `claude:SESSION/AGENT`, which `show` takes), `session`, `turn`, `model`,
  `effort` (how hard the model was asked to reason, as the host names it),
  `project`, `day`, `week`, `hour` or `trigger`; given twice, by both, as
  `--by session --by who`. An hour carries its offset from UTC, as
  `2026-12-05T21+01:00`, so the hour a clock change repeats is two.
- With `--by session` or `--by turn`, each row gives the session's `title`
  and, when available, the opening `prompt` on one line, up to 120
  characters. Its `ref` is the message reference `search` returns and
  `show` opens. A session uses its first prompt. A turn uses its own,
  even for a subagent that answered during a later turn. The `session`
  and `turn` values are still references too. Pass the same `--records`
  or `--page` to `show` or `cost --of` to look there again.
- `cost --by prompt` groups requests by the first 40 characters of the
  prompt that opened their turn. Set the length with `--prefix N`.
  For example, `cost --by prompt --prefix 8` adds up the cost of turns
  with the same first eight characters, including their subagents.
  Secrets are blanked before counting. Spaces and line breaks between
  words count as one space. Case matters. An empty string groups requests
  with no known prompt. With `--by session --by prompt`, the prompt is the
  group name and there is no single message reference.
- `--by request` lists the requests one by one: `request`, a reference that
  `show` opens; `response`, its id as the host wrote it; its `turn`, and
  its `agent` where a subagent made it; `t`; its `trigger`, and `after`, the
  reference of the last record of it; `gap`, the seconds since its agent's
  previous request, and `retries`, the requests that failed between;
  `model` and `effort`, `cost` and `costs` to the hundredth of a cent,
  `tokens`, `reasoning` and `context`; `fresh` for its agent's first,
  `noPrice`, and `estimated`.
- `--order ORDER` ranks the rows by `cost` (the default), `time`, the
  earliest first, `requests`, `tokens` of every kind, `input`, `cacheRead`,
  `cacheWrite`, `cacheWrite1h`, `output` or `context`, the largest. Times
  counted by stay in order.
- `--of REF` keeps the requests of one session, subagent or turn, by the
  reference a row gives, or a turn by its prompt's: from an agent to its
  turns, from a turn to its requests. A reference it cannot find is
  answered as `show` answers it.
- `--split TIME` answers each side of a time apart, `before` and `after`,
  each with its sessions, totals and rows.
- `--limit N` keeps N rows (default 20); `more` counts the others, and
  `rest` sums their requests, cost and tokens: the rows and `rest` add up to
  the total, its cost but for rounding.

A request's `trigger` is what its agent read since its previous request,
in its transcript. When it read several kinds, it is the first of these,
so that the rows by trigger add up to the total:

- `prompt`: a person's prompt, command or shell line;
- `peer`: another session's message;
- `notification`: background work done, a shell's or a subagent's, or the
  note of a session this one started;
- `task`: a subagent's first instruction, which started it; `follow-up`, a
  later one;
- `compaction`: a compaction: the request that writes its summary, and the
  request that reads it;
- `subagent`: a call's result about a subagent: the call started it, sent it
  a message, waited for it or closed it;
- `tool`: another call's result;
- `context`: what the host gave alone;
- `none`: nothing, as when the host makes a request again.

It is what came before a request, not proof of what made it. To tell what
subagents cost, `--by turn` counts each turn with its subagents' requests,
`--by turn --by who` splits it into the agent's own and its subagents', and
`--by trigger --by who` tells a subagent's start (`task`) and work (`tool`)
from the agent reading its reports (`subagent`, `notification`).

The scope is that of `search`: this folder's sessions, `--all`,
`--project`, `--session`, `--filter`, `--since` and `--until`.

## events

```json
{"events":[{"t":"2026-12-06T10:54:00+01:00","kind":"plugin","what":"installed typescript7-lsp@local 1.0.0"},
           {"t":"2026-12-06T09:12:30+01:00","kind":"guidance","what":"wrote ~/work/shop/AGENTS.md",
            "ref":"claude:aaaa1111-0000-4000-8000-000000000001/toolu_a12","n":3}, …],
 "more":12}
```

What changed on this machine, newest first, by `kind`:

- `plugin`: a plugin installed or updated, from the host's registry, which
  keeps each plugin's install and its last update only, and the version it
  has now.
- `host`: the host's version, when a session first ran it, with the client
  that ran it; `ref` names that session.
- `config`: a settings file, `.mcp.json` or a hook written by a call.
- `guidance`: a CLAUDE.md, an AGENTS.md, a memory, a skill, an agent or a
  command written by a call.
- `release`: a tag in a repository the sessions worked in. A folder is
  looked into only once it answers, as the build's are: `unanswered` names
  those that did not within 4 s, whose tags are not listed.

A file written several times in one turn is one change, `n` counting the
writes; `ref` names the first call, which `show` opens. A write that failed
is not one. Writes by a shell command are not seen, only those by the
writing tools. `events` looks at every session on this machine:
`--kind KIND` (given again, either), `--since`, `--until` and `--limit N`
(default 30) narrow it. `--by kind`, `--by session` or `--by day` counts
them instead, in `rows`; given twice, by both.

### The tools an agent lost

A host may take tools from an agent while it works, as when an MCP server
stops, and give them back later. `events` tells it where asked for, by
`--kind tools`, by `--session REF` or by `--tool NAME`:

```sh
coding-agent-timeline events --session claude:5a1e0002
```

```json
{"scope":{"session":"claude:5a1e0002-0000-4000-8000-000000000002","sessions":1},
 "events":[{"t":"2026-12-14T10:20:11+00:00","kind":"tools-back","what":"mcp__scales__* (3)",
            "ref":"claude:5a1e0002-0000-4000-8000-000000000002/5a1e0002-u031","n":3},
           {"t":"2026-12-14T10:12:40+00:00","kind":"tools-lost","what":"mcp__scales__* (3)",
            "ref":"claude:5a1e0002-0000-4000-8000-000000000002/5a1e0002-u024","n":3},
           {"t":"2026-12-14T10:12:40+00:00","kind":"server-failed","what":"scales: CONNECTION_CLOSED",
            "ref":"claude:5a1e0002-0000-4000-8000-000000000002/5a1e0002-u024"}]}
```

- `tools-lost`: tools the host took away; `n` counts them.
- `tools-back`: tools it had taken away, and gave back.
- `tools-new`: tools it had not told this agent of, after its first ones.
- `server-failed`: an MCP server it did not reach, and why. A server that
  fails again the same way is told once.
- `instructions`: a server's instructions taken away, or given after the
  first ones.

`scope` says which sessions were looked at, and how many. Where it says 0, an
empty list does not mean that no tool was lost. `show` with an event's `ref`
names each tool, and what the agent did next.

- `--kind tools` stands for all five. Without it, `--session`, `--project`,
  `--filter` or `--tool`, no answer holds them.
- `--session`, `--project` and `--filter` say whose tools, and look at a
  session's subagents too. `--tool` keeps the changes of a tool, `*` matching
  any characters, as for [`calls`](#its-options). `mcp__scales__*` also keeps
  what is said of that server.
- The host tells an agent again of the tools it has, as after a compaction.
  That is no change, and is not told.
- Only Claude Code records it, of the tools an agent loads when it needs
  them. `untold` names the hosts of the other sessions looked at: whether
  those lost tools is not known. `partial` names those of the
  [records files](records.md) that say they hold only some of it. A page does
  not hold it, and says so in `lacks`.
- To find which sessions lost a server's tools:
  `events --kind tools-lost --tool 'mcp__scales__*' --by session`.

The answer to whether a change helped is in these two: `events` dates the
change, `calls --split` at its time counts each side, and the sessions,
turns and other changes in each side say how far the counts can tell.

## prs

```json
{"scope":{"dir":"/home/me/work"},
 "summary":{"prs":14,"open":3,"merged":10,"closed":1,
            "merge":{"n":13,"merged":10,"open":3,"hours":{"q1":0.8,"median":2.5,"q3":20.1,"interval":[1.2,null]}},
            "work":{"n":12,"calls":{"median":41,"interval":[18,96]},"turns":{"median":4,"interval":[2,7]},
                    "failed":{"median":2,"interval":[0,5]},"secs":{"median":63.4,"interval":[30.2,180]}},
            "effort":{"n":12,"cost":{"median":2.9,"interval":[1.4,6.2]},"worktime":{"median":194,"interval":[90,310]},
                      "waits":{"median":0,"interval":[0,0]},"replies":{"median":0,"interval":[0,120]}},
            "outcome":{"n":10,"lasted":6,"reverted":0,"followedUp":1,"waiting":3,"unknown":0},
            "checks":{"n":9,"failed":2}},
 "prs":[{"pr":"example/shop#7","url":"https://github.com/example/shop/pull/7","title":"Feature X",
         "state":"merged","opened":"2026-12-01T11:40:00+01:00","merged":"2026-12-01T13:00:00+01:00",
         "branch":"feature-x","sessions":["claude:aaaa1111-0000-4000-8000-000000000001"],"turns":2,
         "calls":3,"evidence":{"reflog":3},"failed":1,"secs":7,
         "first":"2026-12-01T11:31:00+01:00","last":"2026-12-01T12:00:05+01:00",
         "created":"claude:aaaa1111-0000-4000-8000-000000000001/toolu_p3","createdBy":"address",
         "requests":14,"cost":3.12,"costs":{"input":0.01,"cacheWrite":0.84,"cacheRead":1.6,"output":0.67},
         "worktime":220,"person":{"waits":120,"replies":240},
         "additions":10,"deletions":2,"files":2,"followedUp":["example/shop#9"],"lasted":false,
         "checks":{"runs":2,"failed":1},"reviews":1}, …],
 "more":4,
 "spend":{"placed":{"requests":160,"cost":41.5,"costs":{…}},"unplaced":{"requests":230,"cost":62.3,"costs":{…},
                                                                    "sessions":[{"session":"claude:…","project":"shop","title":"Tidy the docs","requests":80,"cost":21.4}, …]}},
 "unplaced":12}
```

The pull requests the sessions in scope worked on, the last active first:
for each, the sessions, turns and calls on its branch, what places those
calls, the calls that failed, their seconds until their results, the first
and last of them, the call that created it, and from GitHub its title, state,
dates, checks on its last commit and reviews. Then what it took, and whether
it lasted: see [What a pull request took](#what-a-pull-request-took).

A call acts in a checkout: that of the file it read or wrote, of the folder
it searched, or of the folder its shell command went to with `cd`, `pushd`
or `git -C` before anything else, else of the folder it ran in. Its branch is
the one the checkout had when the call ran, and `evidence` counts each pull
request's calls by what says it:

- `reflog`: the call ran after the checkout's reflog starts, which names the
  branch at each time after.
- `host`: the call acted in the folder it ran in, since removed, and the host
  recorded that folder's branch. This comes before any command.
- `command`: the call ran before the reflog starts, or in a folder since
  removed, even one inside its repository's own folder: the branch the last
  call before it put that folder on. `git worktree add` puts it on the branch
  it names, or on a new branch named after the folder when it names none,
  and detached at a branch's tip on that branch; `git checkout` and
  `git switch` there put it on theirs.
- `head`: the call ran before the reflog starts, where no call moved the
  folder: the branch the reflog's first move left, or, where the reflog has
  no move or the checkout no reflog, the branch it has now. A worktree's
  folder before its reflog starts was not there yet: its calls then are on
  none.

`unplaced` counts the calls in removed folders that git ran in that nothing
placed. A place is looked into only once it answers, as the build's folders
are ([Where the data comes from](where-the-data-comes-from.md)):
`unanswered` names the folders that did not within 4 s, whose calls are on
no branch known.

A checkout's repository is that of its GitHub remote; a worktree since
removed is of the checkout it was added from. A call is on a pull request of
its branch in that repository, or from it, as a fork's. Where no repository
is known, as in a checkout with no GitHub remote, or the known one has no
pull request of the branch and some pull request's fork is unknown, the
branch's name alone places the call, when the pull requests of that name are
all in one repository: `named` counts those calls.

A pull request's span ends an hour after it was merged or closed, and has no
start, as the work on a branch comes before its pull request opens; where
several pull requests had the branch, the call is on the first whose span
holds it. Calls on `main`, `master`, `develop` or `trunk` are on none. A pull
request created by a session, through `gh pr create`, is listed even with no
call on its branch: `created` names the call, and `createdBy` what says it,
`address` where the call's answer names the pull request, or `time` where it
ran when GitHub says the pull request opened, under the conditions
[A pull request by time](where-the-data-comes-from.md#a-pull-request-by-time)
lists. Each address in the output counts if GitHub confirms the opening
time, even when the command opens several pull requests or gives an old
repository name.

A list that covers the call rules out a missing number. A list read before
the call ended or a partial list that stops short of the call cannot do
that. In those cases, as when GitHub is unavailable, `prs` accepts a single
address on its own line if it agrees with the command's repository and
does not appear in the command itself. Such a row has no state.

A shell command's folders are read from its words, quotes taken off: `cd`,
`pushd` and `git -C` followed, a subshell's `cd` ending with it; `~` at a
folder's start expanded, and `$HOME`, `$PWD` and `$(pwd)` there too,
outside single quotes. A folder in another variable is none known. A
command run through a wrapper, as `env`, `timeout` or `rtk`, is read as
itself. Comments are left out, and so is a here-document's
text, unless a shell reads it; a script a call writes with one is read when
a call runs it, from the folder it runs in.
[How sure each link is](where-the-data-comes-from.md#how-sure-each-link-is)
says what each of these clues is worth.

`weak` counts the calls resting on one weak clue, `head` evidence or the
branch's name, that nothing else of their session backs: none of its calls
on the pull request placed on surer ground, and no tool's output naming that
pull request's address alone, as `gh pr create`'s does; a list naming
several backs none of them. Read those calls' sessions before counting them
as work on it.

GitHub is asked through `gh` for the pull requests of every repository
worked on off its trunk, the last updated first, a hundred at a time, back
to an hour before the first call, twenty pages at most; and once more for
the checks and reviews of those listed, fifty at a time. A query GitHub does
not answer is asked once more. `unchecked` counts those listed whose checks
and reviews GitHub did not answer: they have no `checks` or `reviews`.

Its answers are kept in `~/.cache/coding-agent-timeline/forges.json`
(`XDG_CACHE_HOME` or `LOCALAPPDATA` where set), with the build's. For
fifteen minutes they are taken as they are; after, GitHub is asked only for
the pull requests updated since, ten minutes to spare, and the rest is taken
from what was kept.
The checks and reviews of a pull request merged or closed are kept for
good. `--refresh` asks everything again.

- `cached` names the repositories answered from what was kept because
  GitHub could not be asked;
- `unasked`, those it could not be asked about at all;
- `partial`, those whose answer reaches back only to `since`, after the
  first call: GitHub failed a page of them, or they hold more pull requests
  than twenty pages. A pull request older than that is missing, or as it was
  when kept.

`summary` is of every pull request kept, listed or not, but for `checks`;
with `--repo`, a repository's:

- `prs`, and `open`, `merged` and `closed`: how many, by the state GitHub
  gave.
- `merge`: how long they took to merge, in hours from opening, as of the
  scope's end (`--until`, else now), or of GitHub's answer where it came
  before, as one kept from before. Those not merged by then count as
  waiting so far, `open`, so the slow ones are not left out; those closed
  unmerged by then never merge, and those opened after, are left out.
  `q1`, `median` and `q3` are the times by which a quarter, half and three
  quarters had merged, by Kaplan–Meier; one is absent where too few merged
  to reach it, and `hours` where none is reached. A time under an hour
  keeps two digits: 0.05 is three minutes.
- `work`: the median calls, turns, failed calls and seconds on a pull
  request, over the `n` with calls.
- `checks`: of the `n` listed whose checks ran on their last commit, how
  many failed one.

Medians, not means: a few heavy pull requests would carry a mean. From six
pull requests on, each median has a 95% `interval`: two of the values ranked,
which hold the median 95% of the time whatever their spread. The time to
merge's comes from resampling them two thousand times, the same resamples
each time: its high end is `null` where the resamples do not reach that
median, and the interval absent where even its low end is not reached. Fewer
give the median and `n` only.
`--state` narrows the summary too: the time to merge of `--state merged`
leaves out those still open, which is the bias the curve corrects. These
figures say what the work was, not why: tool use beside an outcome is no
cause of it.

`--repo NAME`, owner/name or name, and `--state open|merged|closed` narrow the
pull requests; `--tool` and `--args`, as `calls` takes them, the calls
counted; the scope, `--since`, `--until` and `--limit N` (default 10) as
elsewhere. `--order` ranks them: `active`, the last active first (the
default), `cost`, `worktime` or `size`, the most first.

### What a pull request took

Each pull request with work on it gives what that work took:

- `requests`: the model requests placed on it, its subagents' included.
  A request goes with the call it makes: the first, where it makes several;
  the last in Codex, which writes a request after its calls. A request
  that makes no call goes
  with the call whose result it read: the last call of its agent before
  it, since the last prompt. An answer to a prompt that reads no result
  goes with none.
- `cost` and `costs`: what those requests would cost at API list prices,
  in all and by kind, as [cost](#cost) counts them.
- `worktime`: the agent's time on it, in seconds. Each turn of a session's
  own agent is cut at its requests and calls. The time up to a request
  goes where the request goes; the time up to a call and the call's own
  time, where the call goes. The time a call waits for the person is not
  the agent's.
- `person`: the person's time on it, in seconds, in two parts. `waits`:
  the calls that waited for their answer, as a question or a plan's
  approval. A call that acts in no checkout, as a question asked from the
  workspace, goes with what the turn worked on before it, else after it.
  `replies`: from the end of a turn to the person's next prompt, where both
  turns worked on it: the next turn's first request or call is on it. A
  reply says when the person came back, not how long they worked on it.
- `additions`, `deletions` and `files`: its size, from GitHub.

A merged pull request then says whether it lasted:

- `reverted`: the later pull request of its repository that reverted it
  within 14 days, titled `Revert "TITLE"` as GitHub titles one, or
  `Revert "TITLE (#N)"` as git titles the revert of a squashed one. Where
  several merged pull requests have that title, it reverts the last merged
  before it.
- `followedUp`: the pull requests of its repository that followed it up:
  each refers to it, as GitHub's cross-references tell, was opened after it
  merged and merged within 14 days of it, and changes one of its files. A
  follow-up is no defect: it may add to the work.
- `lasted`: true once 14 days passed with neither, false where either
  came. It is absent while the 14 days run, and where GitHub did not
  answer all that may have followed it.

Files are read up to 100 a pull request, and the pull requests that refer
to it up to 50. GitHub is asked once for those of a pull request closed,
or merged 14 days ago. The others are asked again once the pull request
changed, or a later pull request of its repository merged that may follow
it up, as the repository's list tells; where the list does not tell, after
fifteen minutes. `unsized` counts the pull requests listed of which GitHub
answered none of these.

`spend` is of every request in scope: `placed`, on the pull requests kept,
listed or not; `unplaced`, on none of them, as work on a trunk, outside a
checkout, or on a pull request `--repo` or `--state` leaves out, with its
`sessions`: the ten that spent the most there, each with its `project`,
`title`, `requests` and `cost`, which `cost --of` breaks down. The two add
up to what `cost` answers for the same scope.

In the summary, `effort` gives the median cost, worktime, waits and replies
of the `n` pull requests with requests, the cost of those whose models have
a price; `outcome`, of the `n` merged, how
many lasted, were reverted, followed up but not reverted, are still
`waiting` out their 14 days, or are `unknown`: GitHub did not answer all
that may have followed them.

## records

`records --out FOLDER` writes the sessions in scope as files that
`--records` reads, on this machine or another: each session whole, or with
`--since` and `--until` only its records in that window. It answers how many sessions
and records it wrote, how many sessions were `unreadable`, and how many it
left as `unnamed`: their id could not be a file's name. [Records
files](records.md) describes them.

## compare

`compare` puts two ways of working side by side, by what one unit of their
work took. `--group QUERY` keeps the sessions that pass a filter, as
`--filter` takes one, and `--against QUERY` the second group: by default, the
sessions the first leaves. `--split TIME` compares instead the work before a
time with the work from it, such as before and after a change of model or of
tools. The other options choose the sessions and the time, as for the other
commands, and `--page` reads a page.

```sh
coding-agent-timeline compare --all --group host:codex
coding-agent-timeline compare --all --group "subagents:>0" --against "subagents:0"
coding-agent-timeline compare --all --split 2026-12-01
```

There are two units. A person's turn runs from their prompt to their next,
with the notifications between and its subagents' work; a turn that made no
model request and no call, such as `/clear`, counts for nothing. A turn
that made calls but whose requests were not recorded counts, with its cost
unknown. The asking
session's current turn is left out. A turn is in the time asked for, or on a
side of `--split`, by its start, and counts whole. A merged pull request is
a group's when one of its sessions worked on it, so one may be in both; its
merge says its time. A group's query reads each session's fields over its
whole time.

`groups` says, for each group, what keeps it, its `sessions` with a turn, its
`turns` and `prs`, the hosts, models and projects of its turns with their
shares, and of its pull requests how many `lasted` their 14 days. Each
measure gives `a` and `b`: the units counted, `n`, and their `median`, or
for a share of turns its `share`, with a 95% `interval` from six units on.
`apart` marks the measures whose two intervals do not overlap.

- `turn`: its `cost` at API list prices, left out where a model it used has
  no price; `tokens`, model `requests`, largest `context`, the share of its
  input `cached`, the `agent`'s time in seconds without the person's
  answers, the person's `reply` before it, from the end of the turn
  before, and its `slow` time: its slow calls, of 30 seconds or more, and
  its slow answers, 60 seconds or more of the model's time before a call,
  each moment once where calls ran at once.
  Then the share of turns that ran `subagents`, `asked` the person, had a
  `failed` call, or made a failed call again with nothing edited between, a
  `loop`: most turns have none, so their median would say nothing. And of
  the turns that edited the work, the share `verified`: after the last
  edit, the last check of each kind passed. A page built before outcomes
  were read gives neither `loop` nor `verified`.
- `pr`: its `cost`, its cost per 100 changed lines, `size`, and the `agent`'s
  time and the `person`'s, as `prs` gives them; absent where neither group
  merged one.

```json
{"cost": {"a": {"n": 412, "median": 0.84, "interval": [0.71, 0.97]}, "b": {"n": 1630, "median": 1.32, "interval": [1.22, 1.41]}, "apart": true}}
```

A median's interval is two of the values ranked, which hold the median 95%
of the time whatever their spread; a share's is Wilson's. The groups chose
themselves: a difference says where to look, not what caused it. Harder
tasks cost more in any way of working.

## summary

`summary` answers what the work of a time came to, in one answer. It reads
the sessions as `compare` does, and counts:

- the person's turns, each where it started, whole, with its subagents'
  work, as `compare` counts them: `prompts`, the prompts that opened them;
  the `sessions` and `projects` they were in; the `subagents` they ran;
  their tool `calls` and the `failed` ones; the agent's `worktime` and its
  `waiting` for the person's answers, in seconds to the tenth; their model
  `requests`, `tokens`, and `cost` at API list prices, in US dollars, the
  sum of each prompt's cost to the tenth of a cent. `unknown` counts the
  turns whose cost, tokens or requests are not known, a model with no price
  or a source that does not tell them, which count as 0. Work outside a
  person's turn, such as a session that another session's message opened,
  is left out: `calls` and `cost` count it;
- each by its own time, the person's `commits`, pull requests opened
  (`prs`) and `merged`, and the `releases`, as git and GitHub answer on
  this machine when it runs: from `--since`, else the first session's
  start, to `--until`, else the last session's end. With `--all`, all of
  them: the commits in every folder of the sessions, those no session made
  too, and every pull request of the person on GitHub, one opened from a
  fork too. A narrower scope counts those its sessions made. The releases
  are those of the repositories where the commits and pull requests counted
  are. The commits are git's on every branch, so a pull request's commits
  count, and its squashed commit too. GitLab is not read.

  A figure that is not known is absent. `commits` is absent where a folder
  worked in, or git in its repository, did not answer; `prs` and `merged`
  where GitHub was not read, as without gh, or did not answer, or answered
  only with an old copy of what could have changed since; `releases` where
  either is absent. All four are absent with `--page`, as a page holds only
  what its build kept, of its own repositories and time, and for a time in
  which no session in scope worked, as then neither is read.

```sh
coding-agent-timeline summary --all --since 2026-12-05T21:00 --until 2026-12-12T21:00
```

```json
{"scope":{"all":true,"sessions":12},"window":{"since":"2026-12-05T21:00:00+01:00","until":"2026-12-12T21:00:00+01:00"},
 "total":{"projects":3,"sessions":12,"prompts":140,"subagents":21,"calls":3912,"failed":88,"worktime":61200.4,"waiting":540,
          "requests":4100,"tokens":410000000,"cost":402.514,"commits":61,"prs":30,"merged":28,"releases":2}}
```

- `--by DIM` counts rows too, by `project`, `host`, `day` or `week`, given
  in any case: times in order, the others the most worktime first. A row
  holds the figures of the total but `projects`. Its rows add up to the
  total, but `sessions`: a session that worked on two days counts on each.
  A commit or pull request that no session in scope made, and every
  release, counts under `null` by project or host, last.
- `--split TIME` counts each side of a time apart, `before` and `after`,
  each with its figures and rows, such as this week against the one before;
  the two add up to the whole time, but `sessions` and `projects`.
- The scope is that of `search`, with `--page` for a page's sessions: all
  that the page holds counts, whatever scope it was built for. A page built
  for a time holds that time's calls alone, so a turn that runs past its end
  counts its calls and worktime up to it, and its cost whole. The asking
  session's current turn is left out, with the commits and pull requests it
  made, and the merges of the pull requests it opened then. `scope.current`
  names it.

## page

```json
{"page":"/home/me/.cache/coding-agent-timeline/pages/shop-1a2b3c4d5e.html",
 "open":"file:///home/me/.cache/coding-agent-timeline/pages/shop-1a2b3c4d5e.html",
 "from":"2026-12-02T09:14:00+01:00","to":"2026-12-06T18:40:00+01:00",
 "sessions":6,"turns":212,"calls":4810,"commits":96,"prs":52,"releases":3}
```

Writes the timeline page of the sessions in scope and answers where it is,
the address that opens it, the window it holds and what it holds. Give the
person the address: the page holds their prompts, and is theirs to open.

With `--follow`, on the command line only, it serves the page instead, built
again as the sessions grow, until it is stopped:
[a timeline that grows](reading-the-page.md#a-timeline-that-grows).

- **Sessions**: the sessions in scope, of every host, as
  `sessions` finds them; with `--repo NAME`, owner/name or name, those whose
  calls ran on that repository's pull requests, or created one, as `prs`
  places them; `unanswered` names the folders that did not answer, as
  `prs` does.
- **Window**: `--since` and `--until`, else from the start of the first of
  those calls to the end of the last with `--repo`, else from the sessions'
  first record to their last, a minute wider each side. The page holds what
  ran in it, and opens on it.
- **Git and GitHub**: of the repositories those sessions worked in, or of
  `--repo` alone, the commits and releases in the window and the pull
  requests open in it; the commits of git's own author, else anyone's, and
  GitHub through `gh`, as the user it is logged in as.
- **Markers**: `--mark REF`, given again for more, marks what each
  reference names, named as the panel names it: as the page first opens,
  and as `open` opens it, unless a marker is on it already.
- **Where**: `--out FILE`, else `pages/` in the cache folder that keeps
  GitHub's answers, named for the scope. Written again for the same
  scope, it is the same page, and keeps the markers and views its reader
  added.
- `--plugin NAME`, given again for more, builds a plugin in, such as `pharo`.
- `--depth` keeps each call's arguments and answer, which the panel shows for
  the call picked. They are blanked as a report's are: secrets, emails, your
  name and your machine's. **Export** leaves them out until they are ticked.
- **To share it**: `--changes FILE` leaves out or replaces what a JSON file
  lists. Each change names an item by its reference, as the other commands
  give it:

  ```json
  [{"ref":"claude:6f1c2d3e-…/#12","find":"the pasted email","text":"[An email, left out]"},
   {"ref":"claude:6f1c2d3e-…/#14","part":"answer"},
   {"ref":"https://github.com/acme/shop/pull/52"}]
  ```

  - With `find`, each place that holds it as words is replaced by `text`,
    or taken out where there is no `text`.
  - Else, no `text` leaves the item out: a commit, a pull request or a
    release whole; a session's title, or a turn's texts, emptied. A `text`
    replaces the whole text: a turn's prompt, a session's title, a commit's
    subject or a pull request's title.
  - Of a turn, `part` is `prompt`, `answer` or `message`. With no `part`,
    what is left out or found is in all the turn's texts. A message the
    agent wrote before its answer is named by its whole text, as `find`,
    with `part` `message`; `text` `""` leaves it out.
  - Each change reads the texts as they were. A text replaced whole is
    shared as the change writes it.
  - What a change takes out is taken out wherever else the page writes it
    as words, never inside a word, whatever spaces or line breaks are
    between them: in the other texts, a call's command or failure, a
    subagent's prompt, evidence or a marker's name. A passage found with
    `find` is taken out wherever it is. A text left out or replaced whole
    is taken out where it is quoted whole, when it has two words or more;
    a turn's text, not from another turn's texts, which were written apart.
  - So a name in a text replaced whole is taken out elsewhere by a change
    of its own that finds it.
  - A change that names nothing the page holds, or finds nothing there,
    writes no page: the answer says which.
  - The page with changes is written apart from the page of the same scope
    without them, with markers of its own.

  The page itself does the same: **Change…** in the panel. See [Change
  before sharing](reading-the-page.md#change-before-sharing).

The page's address shows a range and marks references too, in this page or
the person's own: see [References](reading-the-page.md#references).

## The MCP server

`coding-agent-timeline mcp` serves the commands as an MCP server's
tools, over stdio. `page` is the one that writes: its tool says so to the
host, which may ask the person first. Each tool has its command's name and
takes its options as arguments of the same names; `search` takes its words as `words`, and `show`
and `resolve` their reference as `ref`. Each answers its command's JSON as
its text. A reference that cannot be found is a tool error holding the same
JSON, and a mistake in the arguments a tool error saying what to give.

```sh
claude mcp add timeline -- npx -y @evref-bl/coding-agent-timeline mcp --project-env CLAUDE_PROJECT_DIR
```

```json
{ "mcpServers": { "timeline": { "command": "npx", "args": ["-y", "@evref-bl/coding-agent-timeline", "mcp"] } } }
```

The tools look from the folder the server runs in, as the commands look
from the current folder. `--project-env NAME` makes it the folder in that
variable, such as `CLAUDE_PROJECT_DIR`, which Claude Code gives the servers
it starts, with `CLAUDE_CODE_SESSION_ID`, the session asking. Where that
variable is not set, the server says so in the host's log and looks from the
folder it runs in.

To read [several homes of Claude Code](#several-homes-of-claude-code), give
them to the server:

```sh
claude mcp add timeline -- npx -y @evref-bl/coding-agent-timeline mcp --project-env CLAUDE_PROJECT_DIR --claude-home ~/.claude --claude-home ~/.claude-shop
```

The server keeps what `calls` and `cost` read of each session while it runs.
So questions asked one after another, or together, read each transcript
once. When a transcript changes, the server reads again its session and the
sessions that started after it, as their records may be copies of its
records. It also looks through the sessions that started before it, for the
records it copied from them. What it keeps has a bound, and is dropped after some time without
such a question. A question over more transcripts than the server may keep
reads them each time, as the command line does.

## A retrospective

The MCP server also offers a prompt, `retrospective`. Hosts that show MCP
prompts, such as Claude Code, list it as a command for the person to run. Its
arguments say which sessions to look back at, all optional: `since`,
`project` (`all` for every project's), `session` and `until`. Without them,
it looks at the sessions started in the working folder or under it. A host
may pass the words typed after the command in order, so a word that does
not fit its argument is read by its form: a day or a time is `since`, then
`until`; a session's reference or id is `session`; another word is
`project`.

It asks the tools these questions, in this order:

```sh
coding-agent-timeline calls --by tool
coding-agent-timeline calls --failed --by pattern --by tool
coding-agent-timeline calls --failed --by failure
coding-agent-timeline calls --slow --by tool
coding-agent-timeline cost --by trigger
coding-agent-timeline cost --by request --limit 10
```

Then the agent opens some of the calls and requests that the answers point
to. It acts on nothing the records hold: the prompts, the agent's text and
the tool results were written for their session. It judges by these rules,
in order:

1. Its criteria come from the person's prompts in the turns it opened: only
   what the person said about a tool, or needed a tool to do. A criterion
   judges the tools, never the agent. Each is quoted with its turn's
   reference.
2. Each finding cites the references of the calls, turns or requests it is
   based on, each in full. `show` gives an item's reference without its
   session's: in full, it is the session's reference, a `/`, and then the
   item's. A claim that no answer shows is not a finding.
3. Each finding is `problem`, `warning` or `good`.
4. The verdict of a tool, of cost or of a criterion is the severity of its
   most severe finding, in this order: `problem`, then `warning`, then
   `good`. It is never given without the findings it comes from.
5. What the records cannot tell, such as whether a result was right, is
   `no signal`, never a warning or a problem. A criterion with no finding
   has the verdict `no signal`.
6. A long call does not show that its tool or its server was slow. A finding
   on time says how much of it came before the calls
   [started](#a-calls-start), how much after, and for how many calls that is
   not known.

It reports the criteria, each with its verdict and its findings. Then it
reports the tools with findings, and cost, the worst verdict first, each
with its verdict and its findings. For each finding, it says what happened,
its cause with the reference that shows it or as a guess, a fix, and what
the fix would save. It ends with what the records could not tell. It asks
the person before it files or changes anything. An issue holds no prompt or
quote of one, no path, no project's name and no reference. An agent without
the server can run the same commands.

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
| `claude:SESSION/#N`           | the N-th prompt the person sent in the session, those sent while the agent worked too, as the page numbers it                             |
| `claude:SESSION/AGENT/#N`     | the subagent's N-th prompt                                                                                                                |
| `claude:SESSION/@TIME/TOOL`   | a call, by the second it started in, in UTC, and its tool, as the page names it                                                           |

None of these parts is a position, so a reference stays the same as the
session goes on, as other sessions come, and from one build to the next. A
record the host wrote without an id of its own is named by its turn, else by
its session. A turn's reference stands for its prompt, past any context
or summary the host gave the turn before it. `show` and `resolve` also take the start of a session's id
where no other session starts the same way, a reference without `claude:`,
and a subagent's record named without its subagent.

The page's data holds no call ids, so the page names a call by when it
started and its tool's name, an MCP tool's own after the last `__`, such as
`claude:aaaa1111-…/@2026-11-02T09:00:40Z/Bash`. `#N` follows the tool where
its agent started several calls of it in that second: `#2` is the second of
them. A subagent's call has the subagent's id before `@`. `show` and
`resolve` take it, and answer the call by its id.

Codex's threads are named the same way, from `codex:`: `codex:THREAD` for
a thread, `codex:THREAD/RECORD` for a message by its id, a call or its
result by its `call_id`, and a turn by Codex's turn id. A subagent is a
thread of its own that Codex starts from another; it is that thread's
subagent, `codex:THREAD/SUBAGENT/RECORD`, its id the subagent thread's.
Where Codex gave a message no id, as it did before version 0.142, the
message is named by `o` and its ordinal, the number Codex gives each item
of a thread's history, such as `codex:019a…/o31`.

Copilot's sessions are named from `copilot:`, their records by the ids
Copilot gives them, a turn by its interaction's, and a subagent by the id
Copilot gives it. Antigravity's are named from `antigravity:`, their
records by their steps: see [Hosts](#hosts).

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
  machine's, of a home of Claude Code that was not read, or older than what
  the host keeps. `copies` names the forks
  whose transcripts hold copies of its records, the first few of them.
- `ambiguous`: the start of an id that several sessions share, which
  `candidates` names; or a record that the transcripts of its session, in
  several homes, tell differently: `files` names them.
- `no-record`: the session is here, and holds no record or subagent of that
  id.
- `unreadable`: the session's transcript is here and cannot be read, in any
  of the homes that hold it. `files` names them.

## What it prints

Strings shaped like keys, tokens and passwords are blanked in all it prints,
as `[redacted secret]`, with the patterns of a session's report: each text is
blanked whole before it is cut. Everything else is printed as the
transcripts hold it, the person's prompts included: the answers are for the
agent working on this machine.
