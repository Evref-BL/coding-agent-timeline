# Where the data comes from

- **Sessions:** the Claude Code transcripts in `~/.claude/projects`, or under
  `CLAUDE_CONFIG_DIR`. `cleanupPeriodDays` in Claude Code's settings keeps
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
  text.
- **A report's evidence:** read when the report is built, so it says how the
  machine is then. The base adds the system and processor, and the agent's
  version from the transcript. The Pharo plugin adds the pharo-agent plugin's
  version from Claude Code's record of installed plugins, which keeps no
  history: a plugin updated after the session started is said to be. PLexus's
  version is the one the plugin pins. Each image the session used is looked
  up in `plexus image list` (that PLexus, through `npx`), and its debug log,
  `PharoDebug.log` beside it, gives the entries dated within the session.
- **Commits:** `git log --all` of every repository under the sessions'
  folders, stashes aside, by the author `config.json` names. A commit is tied to the session
  whose git command ran when it was committed.
- **Pull requests and releases:** GitHub, through `gh` as `github.user`. Pull
  requests are tied to the session that opened them.
- **Merge requests and releases on GitLab:** through `glab`, from
  `gitlab.host`. When it does not answer, as off the network it sits on, the
  build reuses its last answer, kept in `.gitlab.json`.
- **Cost:** each model request's tokens at API list prices (`PRICES` in
  `lib/cost.js`), added to its session and to the turn it belongs to. Claude
  Code's own counter (`cost-state`) carries a parent's cost into its forks and
  resumes, so it is not read; on unforked sessions the two agree within a few
  percent.
- **Call details:** one short label a call, what it acts on: a shell
  command's first line, a file's name, a subagent's description; for another
  tool, the first text among its common arguments (a name, a class, a path, a
  query, code), or what a plugin reads from them, such as `Class>>selector` for
  a Pharo method or the classes a test run ran. The arguments themselves are
  not kept.
- **Failures:** what each failed call answered, cut to its first line, and a
  class read from that text (`FAIL_BASE` in `lib/failures.js`, with what the plugins
  add): exception, compilation, input schema, domain, timeout and unreachable
  for what the tool answered; exit code, refused by the host and declined for
  what only the host sees. A pattern, the message without its names and
  numbers, groups the calls that gave the same error ("Repeated failures"). "After a failure" is the main agent's next
  call in the same turn; "same call again" means the same tool and the same
  detail, since the arguments are not kept.

`--spans` also writes the calls and model requests as an agent host's
OpenTelemetry spans, by the GenAI conventions, in `spans/host.jsonl`, for any
tool that reads OTLP JSON. The spans hold each call's arguments, long strings
cut: keep the file on your machine like the page.

Not read yet: Codex and OpenCode sessions.
