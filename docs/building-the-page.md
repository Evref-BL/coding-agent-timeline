# Building the page

The build needs Node.js 22.15 or later and git; `gh` to read GitHub, `glab` to
read GitLab. Run it in a folder of its own: it reads `config.json` there and
writes the page there.

```sh
coding-agent-timeline           # a few minutes
coding-agent-timeline --reuse   # the page again from the last run's data
```

From a clone of this repository, after `npm ci`, `node
bin/coding-agent-timeline.ts` does the same in the folder it runs in, on
Node.js 22.18 or later; it builds the page first when `page/` changed.
`AGENTS.md` gives the flag earlier versions need. `--help` lists every option.

## What it writes

It writes `timeline.html`, a page of every session the agents' transcripts on
this machine hold, all projects together, and `.data.json`. Both hold your
prompts in full: keep them on your machine, and share views through the
export, which [Reading the page](reading-the-page.md#export-a-view) describes.

The page is static: it holds its data, packed to about a third of its size,
and needs no server, only a browser from 2023 or later. It sends nothing
until you press **Copy a link** in its export. Any view of it exports
as a page of its own, holding only what that view shows, to send or to host
anywhere.

`--open` opens the page once it is written, as it does for `report` and
`open`. In a terminal that shows links, the path it prints opens it too:
`FORCE_HYPERLINK=1` prints that link anywhere, `FORCE_HYPERLINK=0` never.

## config.json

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
- `share`: the service that keeps what
  [**Copy a link**](reading-the-page.md#export-a-view) shares, by its address.
  Without it, `https://timeline.evref-bl.workers.dev`. With `false`, the page
  shares with no service. [share/](../share/README.md) is the service, to run
  your own.
- `checks`: a project's own commands that check the work, by kind: `test`,
  `build`, `lint` or `types`, each with a list of patterns matched without
  case, as `{"test": ["npm run check\\b"]}`. The common tools' commands are
  checks without it, as `npm test`, `cargo clippy` or `tsc`. A pattern
  matches a command from its start, after a `cd DIR &&` and its variables,
  with its runner, such as `npx` or `uv run`, or without. The agent
  commands read the `checks` of the `config.json` in the folder they look
  from.

## Plugins

A plugin adds a context to the page: kinds of calls, and resources, what the
calls create, run and send work to, each drawn in a group of its own. The page
has no plugin code: it draws what the data says.

- **pharo**: the calls to Pharo's tools as a kind, and the Pharo images they
  made and ran. Its failure rules, Smalltalk's exceptions among them, class
  the failures whether it is named or not. Its `test_run` is a test and its
  `critique_run` a lint, each read from its answer for how it ended, and
  its tools that change code, as `method_compile`, edit the work, named or
  not. A call through `tool_call` or `image_call` counts for the tool it
  names and the image it runs on. For `image_call`, `arguments` can be an
  object or the same object written as JSON text. Without `arguments`,
  `image_call` lists tools or describes one. It starts no run. On the
  [live page](live-page.md), it also shows which images run now and the
  calls they answer, from PLexus.

`plugins/pharo.ts` says what a plugin can bring.
