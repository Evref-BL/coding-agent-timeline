# Changelog

What changed for users. The
[releases](https://github.com/Evref-BL/coding-agent-timeline/releases) say
what changed up to 0.12.0.

## Unreleased

- `--help` fits on one screen. Use `--help-build` for the default build
  options or `COMMAND --help` for one command.
- `calls --failed --by pattern` groups missing Pharo repositories by cause.
  A repository registered elsewhere counts separately from a missing name.
- `calls --full` shows whole commands in the list. `show` accepts `--all`,
  which leaves the reference's scope unchanged.
- `search --kind human` lists prompts without a search word. Group the
  cost of similar turns with `cost --by prompt --prefix 20`.
- `cost --by session` and `cost --by turn` give the title, the start of
  the prompt and its reference. Open it directly with `show`.
  `cost --of` follows references in the selected records files too.
- `prs` checks links printed by creation commands against GitHub's answer.
  A link made from another repository's issue number could add a pull
  request that did not exist.
- Pharo critiques no longer count as checks. A critique finding or a
  failed critique call no longer makes a session read as `failing`.
- A daily check proposes list price changes from Anthropic and OpenAI in
  a pull request. It also checks cache write rates. Long GPT cache writes
  use OpenAI's 12-hour rate. The table covers more of the older GPT models.

## 0.15.1

- **Opus 5.6 and Sonnet 5.6 cost their own list prices**, not those of Opus 5
  and Sonnet 5, which made Opus 5.6 cost about two thirds more than it does. A
  Claude version whose price the timeline does not know now has no price, and
  is said to have none, instead of an earlier version's.
- **More of OpenAI's models have a price**: GPT-6.3 Astra, 6.2 Astra and Sol,
  6.1 Terra, 6 Astra and Sol, 5.4 mini and nano. Since GPT-5.6, their cache
  writes cost 1.25 times the input's price, as OpenAI lists them.

## 0.15.0

- **A missing Pharo selector or key counts as an exception** even when
  a name or suggestion contains `timeout`. The message still shows the
  suggestion.
- **The timeline shows when a Pharo image ran** even if it only received
  calls through `image_call`, including arguments written as JSON text.
  Asking for a tool's schema starts no run. The live page shows a single
  row even when PLexus reports the call under a different name.

- **`calls` says how much of a call others overlap** where its host noted no
  start: in `overlapped`, the seconds during which another call of its session
  was open too. Each row's `starts` adds them up, and gives apart the calls
  that ran `alone`, with their seconds in `aloneSecs`. A fast tool whose calls
  are asked many at once no longer reads as a slow one. A call that only waits,
  as for a subagent, for the person or for the calls that a Codex script makes,
  is no such other call.
- **`calls` finds the tools that are slow, not those that waited.** `ran`, in
  the total and in each row, adds up the seconds the calls ran: after the
  start their host noted, or where it noted none, those that no other call
  overlaps. `--ran` keeps the calls that ran 30 seconds or more, and `--order`
  ranks the rows by `calls`, `secs` or `ran`, and the calls listed by `time`,
  `secs` or `ran`. With `--slow`, the rows are now ranked by `ran`, each with
  the call that ran longest as its example; `--order secs` ranks them by the
  whole time.
- **`calls` counts a tool once, whatever name its host gives it.** The Pharo
  tools of Claude Code's plugin and those of other hosts are one row, and a
  Codex call through `image_call` counts for the tool it was passed on to. The
  row's `names` lists the hosts' names, and `--tool` takes them too. A call
  listed says that tool in `runs`, and is a check or an edit where it is one,
  on a page too. Tools of two servers that share a name stay apart. A plugin
  tells it with `toolOf()`.
- **`calls --by pattern` counts one kind of Pharo failure in one row.** The
  names it gives no longer split it: the variables not declared, wherever the
  tool says them, the classes, methods and packages that do not exist, the
  keys not found and the images called. A call that failed for each of its
  targets, as `Compiled 0 of 2 methods. 2 failed.`, counts with the calls for
  one target that failed for the same reason.
- **A failure has the class of its cause**, whether its call had one target or
  several. A Pharo method that a critique blocks is a `compilation` failure,
  no longer an `exception` where it was compiled alone. A class or a method
  that does not exist is a `domain` failure, no longer a `compilation` one
  where several methods were compiled in it. The names in a message do not
  decide: `Class ConnectionTimeout does not exist.` is no `timeout`.

## 0.14.0

- **A range typed on the page is the one it shows.** A range typed within half
  a minute of the one in view was dropped, so that From could stay a minute
  early. A range typed key by key was applied at each key, which could move
  both ends: it now applies on Enter, or as you leave the field, and
  `page --follow` shows newer data after that. An end typed far away leaves
  the other where it is, through new data too. An end typed before now stays,
  if only by a second. In the hour the clock shows twice, a field left as it
  is keeps its time.
- **A failed call of several targets says why.** Where a Pharo tool answers
  `Compiled 0 of 2 methods. 2 failed.` and gives the reasons further down, the
  message now shows them: `… · Class Pear does not exist.` So
  `calls --failed --by pattern` counts the classes that do not exist apart
  from the names not declared and the critiques that block. Patterns also
  leave out the class, the name and the method that these reasons name. A
  plugin tells it with `failReason()`.
- **A page's failure messages hold no key.** The page of the whole machine now
  blanks strings shaped like secrets in them before it cuts them, as `calls`
  does. A secret at the cut was kept in part, and `calls --page` showed it.
- **`show` gives a call's arguments whole**, such as the exact command run,
  for the call its reference names: in `input`, where the short `args` do
  not show them. Where they are cut, `left.size` is the `--size` that shows
  them whole.
- **`calls` shows what a call is for** in `about`, where the agent said so,
  and with `--args`, its arguments around each of the words asked for, so that
  commands that start alike can be told apart.
- **`events --kind tools` tells which tools an agent lost**, when, and when
  they came back, with the MCP servers the host did not reach. `--session`,
  `--project` and `--tool` say whose and which, `--by` counts them, and `show`
  opens each with what the agent did next. Claude Code records it; for the
  other hosts, `untold` says that it is not known, and `partial` where records
  files say they hold only some of it. See
  [the tools an agent lost](docs/agent-access.md#the-tools-an-agent-lost).
- The help says that a time ending in `Z` is of UTC, any other of the
  machine's zone.
- Records files are of contract 1.5, which adds what the host told an agent
  of its `tools`. Older files read as before.
- **`calls --sizes` tells how large the tools' answers were**: a call's
  `size`, and for each row counted the median, the largest and the sum, with
  the call of the largest answer as its example.
- **A failed command is named by its error**, not by the first line it
  printed: `Exit code 1 · KeyError: 'scale'` where it was
  `Exit code 1 · Traceback (most recent call last):`. The page, the live page
  and `calls --failed --by pattern` show it.
- `--args` also finds a word that starts a line of a command. It missed
  those.
- **`--tool` takes `*` anywhere**, as in `'*weigh'`, not only at the end.
  Where no call is of a tool asked for, `note` says so and names the tools of
  a like name, instead of a silent 0.
- `calls --failed` blanks a secret in a long message before it cuts it. A
  secret at the cut was shown in part.

## 0.13.0

- **`live` serves another page.** It now shows what the agents of this machine
  do at this moment: the sessions and subagents at work, the resources they
  use, the messages between them and the latest calls. See
  [the live page](docs/live-page.md).
- **`page --follow --all` is what `live` was**: the timeline of every session,
  built again as the sessions grow. It takes the options that `live` took. See
  [a timeline that grows](docs/reading-the-page.md#a-timeline-that-grows).
- **Replay** takes the place of **Play** and **Moment**. One button plays what
  is in view in the timeline's place, and **Film…** saves it as a video.
- The timeline that grows shows new data without a jolt: the scroll, the
  replay and the tooltip stay as they are.
- A plugin's `now()` can tell the calls that run on a resource, `resourceOf()`
  says which resource a call names, and `RESOURCES` names its types of
  resources for the live page.
- **`--claude-home DIR`** reads the sessions of another home of Claude Code,
  such as the folder a second profile keeps in `CLAUDE_CONFIG_DIR`; given
  again, of each. Every command that reads this machine's sessions takes it,
  and `mcp` for all its tools. A session that several homes hold is counted
  once, and so is what the other hosts keep. Without it, the one home Claude
  Code uses is read, as before. See
  [several homes of Claude Code](docs/agent-access.md#several-homes-of-claude-code).
- **How long a call waited to start.** `calls`, `show` and `resolve` tell a
  call's seconds before and after the start that Claude Code noted, in
  `beforeStart` and `afterStart`. `starts` counts the calls whose start is
  known, and those whose is not. `secs` is the whole time, as before. With
  `--slow` and `--by tool`, `calls` names each tool's longest call, and the
  retrospective asks for it. See
  [a call's start](docs/agent-access.md#a-calls-start) and
  [an example](docs/investigating.md).
- Records files are of contract 1.4, which adds the `start` of a call. Older
  files read as before.
