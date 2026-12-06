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
npm run compare:page                       # the branch's merge base against the working tree
npm run compare:page -- main my-branch     # two refs
npm run compare:page -- --only 'turn|dark' # the states whose name matches
npm run compare:page -- --list             # the states
```

It checks out each ref in a temporary worktree, builds its template, and
writes with it the fixture's page, a generated page and a session's report.
It brings both sides' pages to each of the states of
`scripts/probe/states.ts`, and compares the text they show, with the range,
the search and the focus, and their screenshots, taken with Chromium's
partial and GPU raster off so that a page draws the same pixels each time.

`probe-results/compare/report.txt` says which states are the same, which
differ and how, and which could not be reached. For each state that differs,
the folder holds both screenshots and texts, the text's diff, and
`<state>.diff.png`: the base, the head and the pixels that differ in red,
side by side. `--keep` keeps them for every state, `--out` writes them
elsewhere, and `--sessions` and `--seed` size the generated page. The
worktrees are taken away when it ends.

A ref missing here is looked for on `origin`. A worktree uses the working
tree's packages where `package-lock.json` is the same, and installs its own
with `npm ci` where it is not.

### Adding a state

A state is an entry of `STATES`: its name, the page it opens, and `go`, what
brings that page to it, from Playwright's `Page`. `dark`, `width` and
`height` set the window, and `mask` names what differs whatever the change,
as the export's size. The helpers beside it press a range, search, and open
the first of what a search found of a kind. Add a state where a change shows
something no state does.

## How long the page takes

```sh
npm run bench:page                          # the working tree
npm run bench:page -- main .                # a ref and the working tree, side by side
npm run bench:page -- --runs 9 --sessions 2000
```

On a generated page whose data ends now, it times opening the page, the
redraw as the pointer moves onto a call, a session's card and a marker, a
click on a call, the counts that settle after a zoom, Esc back to In view,
and a search. Each figure, in milliseconds, is the median of `--runs` runs,
the refs' runs taking turns. A redraw is the mean of many; a click, a settle,
an Esc and a search each count what the action does and what the page puts
off for a moment after it, without the wait.
