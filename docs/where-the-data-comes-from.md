# Where the data comes from

- **Sessions:** the Claude Code transcripts in `~/.claude/projects`, or under
  `CLAUDE_CONFIG_DIR`, or in
  [each home given](agent-access.md#several-homes-of-claude-code).
  `cleanupPeriodDays` in Claude Code's settings keeps
  them; at its default, 30 days, Claude Code deletes a session's transcript a
  month after its last activity. A forked or resumed session starts its file
  with a copy of its parent's records; each record counts for the session that
  wrote it (its `sessionId`, or the first file holding its `uuid`), and the
  branch sits under its parent. A prompt sent while the agent works starts a
  turn when the agent reads it; a notification that arrives so starts none,
  and neither does stopping the agent. Of the agent's side, the page keeps when it
  wrote, its tool calls, and its answer to each prompt: what it wrote after its
  last call in the turn. Its other messages show only as marks, and its
  reasoning is not kept: Claude Code stores most thinking blocks without their
  text. It also notes which tools it gave an agent and took away: the page
  does not show them, [`events`](agent-access.md#the-tools-an-agent-lost) does.
- **Codex threads:** the rollouts in `~/.codex`, or under `CODEX_HOME`, read
  as Claude Code's transcripts are: see [Hosts](agent-access.md#hosts). A
  subagent is the thread a `spawn_agent` call started, its message naming its
  row. Codex's compactions say no size. A model request's tokens are those
  Codex recorded of it; a thread written before Codex recorded them has
  only its running counts, and a request is each count where the thread's
  total grew. A call the user stopped ends when Codex says it did, not when
  its output was written.
- **Copilot sessions:** the events Copilot writes for each session, as VS
  Code's agent host and the Copilot CLI run it, in
  `~/.copilot/session-state`, or under `COPILOT_HOME`, read as Claude Code's
  transcripts are: see [Hosts](agent-access.md#hosts). Each session's
  `workspace.yaml` gives its folder, its client and its title. A subagent is
  the one a `task` call started, the call's description naming its row; its
  events are in its session's file, and what it was told is the call's
  prompt. It works where that call was made: in the folder, on the branch
  and with the model and effort of the agent that made it. Its starts, its
  configuration and its own model changes change its model and effort, the
  one written last counting. One the file does not say it started works where the main agent
  is. The session's folders are the main agent's. A model request's
  tokens are those Copilot recorded of it. An older Copilot recorded none,
  and a Copilot may keep a subagent's to itself, which the subagent's end
  then tells: such a session's cost is unknown, not 0.
  Copilot's background requests on a small model, such as to name a
  session, are not counted, as Copilot's own totals leave them out. A
  compaction counts its own request, unless a usage record counts it too,
  and says the tokens before it. It says it was asked for where Copilot
  says what started it, or where it was asked for with words of focus.
  Copilot writes no failed request. What Copilot writes only to show
  progress, and a checkpoint's copies of earlier events, are not read.
- **Antigravity conversations:** the steps that Antigravity's CLI, `agy`,
  writes for each conversation, in `~/.gemini/antigravity-cli/brain`. The
  folder each worked in, its title and the conversation that started it are
  read from agy's `conversation_summaries.db`, with Node's SQLite; a
  conversation it does not name has no folder, so no project. The commands
  write nothing beside that database. While agy writes it, they read a copy
  of it, in a temporary folder only your user can read, and delete the copy
  at once. A command stopped as it read leaves its copy: a command that
  reads the database some minutes later deletes it. agy names no turn, call
  or request: each is named by its step, a call by the step that made it and
  its place there. A call's result is the next result after it, in the order
  of the steps. A subagent is a conversation of its own, which an
  `invoke_subagent` call started and its result names; its records are in
  the turn open when it started. A step's time is to the second. A result
  starts with when its tool started and ended, which are its call's times,
  not its output. agy counts each request's input, cache reads and output,
  not its reasoning, and writes no compaction.
- **What is kept of every host's:** what each transcript holds, in
  `sessions-<version>.db` in the cache folder
  (`~/.cache/coding-agent-timeline`, `XDG_CACHE_HOME` or `LOCALAPPDATA` where
  set). The first command reads the transcripts; the next ones read again
  only those that changed. It holds prompts and calls, so only your user can
  read it, and its size follows your transcripts'. The transcripts stay the
  source: delete it at any time, and the next command makes it again. A
  checkout that runs from its sources keeps its own,
  `sessions-<version>+<checkout>.db`, read again after each edit of them.
  A store of another version or checkout unused for three days is deleted.
  Beside it, `copilot-scans-<format>.json` keeps what discovery found in
  each Copilot file, its subagents and whether it counts their tokens, so
  that the next command reads only what was added to a file since; one of
  another format unused for three days is deleted.
  `CODING_AGENT_TIMELINE_CACHE` names another folder for both, or is `off`
  to keep neither.
- **A report's evidence:** read when the report is built, so it says how the
  machine is then: the system and processor, and the agent's version from the
  transcript. The rest is what the tools that ran give it, which the timeline
  takes as it is, blanked like the rest of the report; see
  [Evidence from other tools](evidence-from-other-tools.md).
- **Commits:** `git log --all` of every repository in the folders the
  sessions worked in or up to two levels below, stashes aside, by the author
  `config.json` names. Each is tied to the session that made it where one is
  found: see [How sure each link is](#how-sure-each-link-is). A folder that
  does not answer within 4 s is left out, and the build says which: on
  macOS, one its privacy settings keep from the app running the build (allow
  it in System Settings > Privacy & Security > Files and Folders); anywhere,
  a network mount whose server is gone. Each repository's commits are kept in
  `forges.json` (below) and asked of git again only once its refs moved, or
  a week after; `--refresh` asks them all.
- **Pull requests and releases:** GitHub, through `gh` as `github.user`. Each
  pull request is tied to the session that opened it where one is found: see
  [How sure each link is](#how-sure-each-link-is). GitHub's answers are kept
  in `forges.json` in the cache folder (`~/.cache/coding-agent-timeline`,
  `XDG_CACHE_HOME` or `LOCALAPPDATA` where set): a week's pull requests,
  once the week has ended and none is open, for a week; the others and the
  releases for fifteen minutes. After that, one search of the pull requests
  updated since brings the weeks still open up to date. `--refresh` asks
  everything again. A search GitHub does not answer takes its last answer
  kept, and the build says so.
- **Merge requests and releases on GitLab:** through `glab`, from
  `gitlab.host`. When it does not answer, as off the network it sits on, the
  build reuses its last answer, kept in the same file.
- **Cost:** each model request's tokens at API list prices (`PRICES` in
  `lib/cost.ts`), added to its session and to the turn it belongs to, which
  keeps it by kind (input, written to the cache, read from it, output) and
  its subagents' part apart. The output holds the reasoning, as it is billed;
  where the host says how much, as Claude Code, Codex and Copilot do, the
  turn keeps that too. A response written in several parts is counted once, at the
  largest of each count. Claude
  Code's own counter (`cost-state`) carries a parent's cost into its forks and
  resumes, so it is not read; on unforked sessions the two agree within a few
  percent. OpenAI's models are priced at its standard tier, a prompt past
  its long-prompt threshold at its long-prompt rates. Older models keep
  their last listed prices. For a model missing from the table, the
  requests show and the cost is unknown. This includes other providers'
  models, such as the Gemini models Antigravity runs. The page
  holds the prices of the models the data names, and their sources,
  [Anthropic's pricing page](https://platform.claude.com/docs/en/about-claude/pricing)
  and [OpenAI's](https://developers.openai.com/api/docs/pricing).
- **Work:** a turn's work runs from its prompt to the main agent's last
  message or the end of its last call, whichever is later, and never past the
  next prompt. A subagent's calls do not stretch it: one working in the
  foreground is in the call that started it, and one in the background counts
  when its notification starts a turn. The worktime is the turns, less the
  calls that wait for the user's answer: a question (`AskUserQuestion`), a
  plan's approval (`ExitPlanMode`), and in the desktop app a branch it
  proposes or a session it offers to start. A call held on a permission prompt
  has no record of the wait, which stays in the worktime and in the call's
  time. The time in tools is the main agent's other calls in its turns, those
  that ran at once counted once.
- **Subagents:** each subagent's calls come from its own transcript, under
  its session's folder, and Claude Code's answer to the `Agent` call that
  started it names that transcript: the call's description names its row.
  Older transcripts keep a subagent's records in the session's own file,
  marked as a sidechain; those are one subagent of the session, started by no
  call. A subagent's calls and requests count in the turn that started it,
  even those made after the next prompt. What a subagent was told is each
  user record of its transcript, and its answer in a turn what it wrote
  after its last call, as for the main agent. A turn's messages are the
  agent's text before its last call.
- **Models and context:** each model request's model, subagents' included;
  the largest context a main-agent request sent in each turn, and a
  subagent's request until its next prompt: its input tokens, with those read
  from the cache and written to it.
- **Requests:** each model request's time, its agent, its turn, its tokens of
  each kind and its cost at list prices, unknown when its model has no known
  price. A page cut to a time range holds the requests in it, and a
  subagent's only when the subagent has a lane. A turn's totals count all
  its requests.
- **A compaction's request:** Claude Code compacts with a request of its
  own, which its transcript does not count. The timeline reads it in Claude
  Code's telemetry, where the files that `CODING_AGENT_TIMELINE_TELEMETRY`
  names hold it. Name files or folders, separated as in `PATH`. The files
  hold OTLP JSON, as the OpenTelemetry Collector's file exporter writes it,
  compressed or not, or such a file compressed whole with zstd. In a folder,
  the timeline reads the files named `.json`, `.jsonl` or `.zst`. Claude
  Code exports the events when
  [its telemetry](https://code.claude.com/docs/en/monitoring-usage) is on.
  Else the timeline estimates the request, and says so: the context before
  the compaction, read from the cache if it was still there and written to
  it if not, plus 1,900 tokens of instruction; and the summary's characters
  divided by four, as output. The model is the agent's previous request's;
  a compaction with no request before it in its file is not estimated.
- **A call's start:** Claude Code's `call-started` records, matched to their
  call by its session, its agent and its id, wherever they stand in the
  transcript. The commands tell from them how long a call waited to start:
  see [a call's start](agent-access.md#a-calls-start). The page does not hold
  them.
- **Compactions and API errors:** Claude Code's `compact_boundary` records of
  the main agent, their time, whether asked for and the tokens before; and its
  `api_error` records, their time, attempt, retries allowed and reason, the
  HTTP status or the connection's error code. Copilot's compactions, and
  Antigravity's failed requests, the same where they say it; Antigravity
  does not say how many retries were allowed. The text they hold,
  the compacted turn's prompt or an error's message, is not kept.
- **Call details:** one short label a call, what it acts on: a shell
  command, a file's name, a subagent's description; for another
  tool, the first text among its common arguments (a name, a class, a path, a
  query, code), or what a plugin reads from them, such as `Class>>selector` for
  a Pharo method or the classes a test run ran. It is on one line, with `…`
  where a command or code is cut. The arguments themselves are
  not kept.
- **Failures:** what each failed call answered, cut to one line, and a
  class read from that text (`FAIL_BASE` in `lib/failures.ts`, with what every
  plugin adds, whether its lanes are built in or not): exception, compilation,
  input schema, domain, timeout and unreachable for what the tool answered;
  exit code, refused by the host and declined for what only the host sees.
  For a Pharo `MessageNotUnderstood`, the message keeps the suggestions.
  The class and pattern ignore them. The pattern keeps the missing selector.
  A selector, receiver or dictionary named after a timeout does not make
  a missing message or key a timeout.
  Codex writes lines of its own before a tool's output (`Chunk ID`, `Wall
time`, `Output:`); the message is read after them, and a shell's exit code
  is written as Claude Code writes it, `Exit code 1 ·` and the line that says why: the last that reads as an
  error, as `cat: jars.txt: No such file or directory` or the end of a
  Python traceback, and of several in a row the first. Where no line does,
  it is the first that holds a word. A tool that does several things in one
  call may answer one line for all of them, such as
  `Compiled 0 of 3 methods. 3 failed.`, and say why further down. A plugin that knows the tool reads the
  reasons there, and the message shows them after that line: each kind of
  reason once, two at most, then how many others there are, and how many are
  not known, as when the answer was cut short. It is still one failed
  call. Its class is read from these reasons, as for a call that does one
  thing: a method that a critique blocks is a compilation failure, and a class
  that does not exist a domain one. An answer that gives no reason keeps its line alone. Strings shaped
  like keys, tokens and passwords are blanked in the message, on every page,
  before it is cut.
  A pattern, the message without its names and
  numbers, groups the calls that gave the same error ("Repeated failures"). "After a failure" is the main agent's next
  call in the same turn; "same call again" means the same tool and the same
  detail, since the arguments are not kept.

`--spans` also writes the calls and model requests as an agent host's
OpenTelemetry spans, by the GenAI conventions, in `spans/host.jsonl`, for any
tool that reads OTLP JSON. Each session's spans name its host as their
service, `claude-code`, `codex`, `copilot` or `antigravity`, and its models'
provider where the host has one: Anthropic for Claude Code, OpenAI for
Codex. The spans hold each call's arguments, long strings cut: keep the
file on your machine like the page.

Not read yet: OpenCode sessions, the chats VS Code keeps itself, outside
its agent host, and the conversations of the Antigravity editor.

## How sure each link is

The transcripts hold the sessions, their turns and their calls: what a
session did is certain. What it led to, the commits, pull requests and
releases, is found afterwards from git and the forges, which name no session,
so each link is read from a clue. A hash or an address in a call's answer is
a strong clue, though not proof; time and branches are a guess. The page and
`prs` say which clue each link rests on.

| Link                                                | Made from                                                                                                                                                                                                                                                                                                                                                                                                                                    | How it can be wrong                                                                                                                                                                                                             |
| --------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A commit to its session and turn, `hash`            | The commit's hash in the answer of the git command that made it (`git commit` prints it unless told to be quiet)                                                                                                                                                                                                                                                                                                                             | Two commits whose hashes start with the same seven characters, the short hash git prints.                                                                                                                                       |
| A commit to its session and turn, `time`            | A git command of the session that commits, merges, rebases or cherry-picks ran when the commit was committed, two seconds either side; one naming the repository's folder first                                                                                                                                                                                                                                                              | Another session's git command, or one the person ran by hand, ran in the same seconds. A rebase gives every commit it rewrites to the command that rewrote it.                                                                  |
| A pull request to its session and turn, `address`   | Its address in the answer of the `gh pr create` or `glab mr create` that opened it, if that call ran when the forge says it opened, two seconds either side, and its answer did not say it was open already. A later step of its command may have failed. A call of a minute at most may be a whole number of hours off, where the machine's clock was; where the forge gives no answer, `prs` takes the first call that named it, unchecked | The call's answer names another pull request opened in the same seconds, as a `gh pr list` after `gh pr create` in one command can.                                                                                             |
| A pull request to its session, `host`               | The host's own record of the pull request's address (Claude Code's `pr-link`); on the page, it comes before time                                                                                                                                                                                                                                                                                                                             | The host records an address the session saw, which is not always one it opened; it names no turn.                                                                                                                               |
| A pull request to its session and turn, `time`      | A `gh pr create` or `glab mr create` that ran when the forge says the pull request opened: [see below](#a-pull-request-by-time)                                                                                                                                                                                                                                                                                                              | A bot or another tool opened a pull request of the same repository and branch in the same seconds, while the call that ran then opened none, its failure hidden by a pipe; or the call's branch, folder or flags are not known. |
| A call to a pull request (`prs`)                    | The branch of the checkout the call acted in, at that time, and the pull request of that branch: see [prs](agent-access.md#prs)                                                                                                                                                                                                                                                                                                              | Its `evidence` says what told the branch; `weak` counts the calls that rest on one weak clue alone.                                                                                                                             |
| A request to a pull request (`prs`)                 | The call it makes, else the call of its agent whose result it read last, since the last prompt; that call's pull request                                                                                                                                                                                                                                                                                                                     | A request that makes several calls goes with the first; in Codex, which writes a request after its calls, with the last. Work a request did between calls, as reading what the person wrote, goes with the call it made next.   |
| A pull request's follow-up (`prs`)                  | A later pull request of its repository that refers to it, as GitHub's cross-references tell, opened after it merged, merged within 14 days of it, and changing one of its files                                                                                                                                                                                                                                                              | A pull request that names it in passing, as a release's notes do, and changes a file it changed too. One that fixes it without naming it is missed.                                                                             |
| A release to the commits and pull requests it holds | Time alone: those written, or merged, in its repository between the release before and it                                                                                                                                                                                                                                                                                                                                                    | A commit of another branch, or one written before the release and merged after it, is listed with a release that does not hold it. The release's tags are not read.                                                             |

A commit or a pull request no clue ties is tied to no session: one made by
hand, by another tool, or on another machine.

### A pull request by time

A pull request no answer names is tied to a call when:

- the call is a `gh pr create` or `glab mr create` that ran when the forge
  says the pull request opened, two seconds either side;
- it did not fail, and its answer named no pull request;
- its `--repo` or `-R`, if it gives one, names the pull request's
  repository; its `--head` or `-H` (glab's `--source-branch` or `-s`), if
  it gives one, the pull request's branch; a value a variable or a command
  gives, such as `--head "$(git branch --show-current)"`, is none known;
- giving no branch, it was on the pull request's branch, where its branch
  is known, unless a `git checkout` or `git switch` ran before it in the
  same command;
- it ran in a checkout of the pull request's repository, the folder `gh`
  or `glab` runs in, `cd` followed; in `prs`, where that folder is in no
  checkout found, it was on the pull request's branch;
- it is the only call that could have opened that pull request, and could
  have opened no other, or that one alone of those of its branch; the pull
  requests an address or the host ties count among those.

A call's branch is known in `prs` from the checkout `gh` runs in, at that
time; on the page, only where `gh` runs in the call's own folder, from the
host's record.

The command that opens a pull request, for both links, is read from the
shell command's words: `gh` or `glab` at a command's start or after a
wrapper such as `env`, `sudo`, `timeout`, `xargs` or `rtk`; in `$(…)`,
backticks or a function's body; in a script given to `bash -c`, or one the
same command writes and then runs. Words in quotes, a comment or a
here-document's text open nothing.
