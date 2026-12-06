# Probing the page

Three tools in `scripts/probe/` look at the page as a change leaves it: a
page as large as asked, what a change does to what the page shows, and how
long the page takes to do what a user does most. They open made-up pages
only, and are not in the package. The browser is the page tests' own:
`npx playwright install --only-shell chromium` installs it once.

## A generated page

```sh
npm run generate:page -- big.html --sessions 2000
npm run generate:page -- big.json --seed 7 --days 14
```

It makes up a page of the days before its end: projects and their
repositories, sessions with their turns and prompts, tool calls of each kind
and their failures, subagents and their prompts, forks, commits, pull
requests, releases, markers and a plugin's resource. The same seed and size
make the same data, which keeps to the contract of `lib/data.ts`. A `.json`
path gets the data, any other path the page, built with the template of
`page/` unless `--template` names another.

`generate` in `scripts/probe/generate.ts` gives the data to a script of its
own.

## What a change shows

```sh
npm run compare:page                          # the merge base with origin/HEAD against the working tree
npm run compare:page -- my-base               # another branch against the working tree
npm run compare:page -- my-base my-branch     # two refs
npm run compare:page -- --only 'turn|dark'    # the states whose name matches
npm run compare:page -- --list                # the states
npm run compare:page -- --help                # the options
```

The base is by default the merge base of HEAD with origin/HEAD, the remote's
default branch: pass a ref to compare against another branch. The head is by
default the working tree, changes included. A ref missing here is looked for
on `origin`.

It checks out each ref in a temporary worktree, builds its template, and
writes with it the fixture's page, a generated page and a session's report.
It brings both sides' pages to each of the states of
`scripts/probe/states.ts`, and compares the text they show, with the range,
the search and the focus, and their screenshots, taken with Chromium's
partial and GPU raster off so that a page draws the same pixels each time.

`probe-results/compare/report.txt` says which states are the same, which
differ and how, which could not be reached, and the errors a page threw or
logged. For each state that differs, the folder holds both screenshots and
texts, the text's diff, and `<state>.diff.png`: the base, the head and the
pixels that differ in red, side by side. `--keep` keeps them for every state,
`--out` writes them elsewhere, and `--sessions` and `--seed` size the
generated page. A run first clears the files of these names that an earlier
run wrote, and no other.

It exits with 0 when each state is the same on both sides and no page logged
an error, 1 when a state differs or failed or a page logged one, and 2 when
it could not run, as for a ref it cannot find or build: it says why in one
line.

A worktree uses the working tree's packages where `package-lock.json` is the
same but for the package's version, and installs its own with `npm ci` where
it is not. The worktrees, and the folder they are in, are taken away when it
ends.

### Adding a state

A state is an entry of `STATES`: its name, the page it opens, and `go`, what
brings that page to it, from Playwright's `Page`. `dark`, `width` and
`height` set the window, and `mask` names what differs whatever the change,
as the export's size. The pointer moves off the page before the screenshot,
unless `pointer` says the state shows what it is on, as a tooltip. The
helpers beside it press a range, search, open the first of what a search
found of a kind, and move the pointer onto a tooltip. Add a state where a
change shows something no state does.

## How long the page takes

```sh
npm run bench:page                          # the working tree
npm run bench:page -- main .                # a ref and the working tree, side by side
npm run bench:page -- --runs 9 --sessions 2000
```

On a generated page whose data ends now, it times opening the page, to its
first draw, the redraw as the pointer moves onto a call, a session's card and
a marker, a click on a call, a zoom, Esc back to In view, and a search. A
redraw is the mean of many. A click, a zoom, an Esc and a search each count
what the action does, then what the page puts off for a moment after it, in
a frame or a short timer, as the counts that follow the view or the search
that waits for the typing to pause: the work, not the wait.

Each figure, in milliseconds, is the median of `--runs` runs, with the least
and the most beside it. A first run warms the browser up and is not counted;
the refs then take turns, each going first as often as the others.
