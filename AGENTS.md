# Agent guide for coding-agent-timeline

Read `README.md` first. The build reads one machine's coding-agent sessions,
with the commits, pull requests and releases they led to, and writes one page.
Plugins add a context, as `plugins/pharo.ts` does; the base names none.
Other tools add evidence to a session's report, through `--evidence` or the
package's `report` function, and the timeline names none of them either:
what `lib/index.ts` exports is the package's promise to them, under semver.

## What stays on the machine

`config.json`, `.data.json`, `.gitlab.json`, `timeline.html`, `spans/` and
the pages the export writes hold the user's prompts. They are git-ignored:
never commit or push them, and never copy their text into an issue, a pull
request, a test or a fixture. The tests make up a machine of their own.

## Code

The build, its plugins, scripts and tests are TypeScript, strict, in erasable
syntax only: Node runs the sources as they are, stripping the types, from
22.18 on; on 22.15 to 22.17, set
`NODE_OPTIONS="--experimental-strip-types --disable-warning=ExperimentalWarning"`.
`npm run build` compiles them into `dist/`, with their declarations, and the
package ships `dist/`; `npm pack` builds it first. From a clone, run
`npm run build` before `npm link`: the package runs no script when it is
installed, which npm 12 would warn of. A test imports the package by name
through its `timeline-source` export condition, which points at the
sources.

Oxlint checks the code with its type-aware rules, and Prettier formats it.
Fix what Oxlint finds; turn a rule off only on its line, with the reason after
`--`.

## The page

The page is `page/`: `index.html`, its shell and markup; `style.css`;
TypeScript modules, one per area, from the data to the export; and its
surfaces, in `ui/`. `main.ts` is the entry: it imports every module, then
draws. Modules run once each,
depth first as their imports reach them, and esbuild makes their top-level
`let`s `var`s: a module that reads another's value at its top level gets
`undefined` if that module has not run yet. Read other modules' values in
functions; constants every module needs live in `dom.ts`, which imports
nothing. `npm run build:page` bundles them with esbuild into one inline
module of `dist/template.html`, the template the build writes each page
with; `npm run build`, `npm test` and the page tests build it first. Keep
the bundle one module, with no `import()`: the page's policy runs one script,
named by its hash, and an export is the page cloning itself.

A module's top level runs once, as the page opens: there it declares and
wires, and leaves drawing to `main.ts`. A `let` is set only in the module
that declares it; another module calls a setter it exports. The page is
type-checked without strict mode so far, by `page/tsconfig.json`.

`npm run watch:page` rebuilds on each change to `page/` and writes
`dist/dev/timeline.html`, the tests' made-up machine, to open in a browser
and reload.

## The page's surfaces

The timeline is canvas code. The DOM around it, the page's surfaces, is
written with Preact, and the surfaces still built from strings of HTML move
to it one by one, as the keys sheet, `ui/keys.tsx`, did.

- A surface is a component in `page/ui/`, in a `.tsx` file named after it.
- `index.html` holds an empty element where it goes, by an id of its own;
  the surface renders into it and owns everything in it. Its module exports
  a function that mounts it, which `main.ts` calls with the first draw. An
  export clones the page as it was served, which keeps what a surface
  renders out of it.
- What a surface shows is in signals, which its component reads and renders
  again on. Its own state, such as whether it is open, is a signal in its
  module; a value another module keeps in a `let` becomes a signal there
  when a surface shows it. As with a `let`, the module that declares a
  signal sets it: it exports it as a `ReadonlySignal`, with functions that
  change it, as `keysOpen` and `openKeys`.
- The canvas code opens and changes a surface through those functions, and
  reads its state through those signals.
- A surface that opens renders what it holds while it is open.
- A surface writes its markup in JSX, its text and attributes as values,
  which Preact escapes: the page opens pages other people send.

Preact and `@preact/signals` are bundled into the template, so they are
devDependencies: the package's users install neither.

## The data

The data the build packs into the page, and the page and `open` read, has
its contract in `lib/data.ts`: a Zod schema, with each field's meaning as its
description, which the build's and the page's types are read off. A field
the build or the page starts writing is added there first; `npm run schema`
then rewrites `docs/data.schema.json`, which a test compares with it. The
page imports values from `lib/data-rules.ts` only, which holds no Zod; a
test checks that the built template holds none.
[The page's data](docs/data.md) says what is checked, and when a change
takes a new version.

## Validation

```sh
npm ci
npm run typecheck                             # the types
npm run lint                                  # Oxlint
npm run format:check                          # Prettier; npm run format rewrites
npm test                                      # the build
npx playwright install --only-shell chromium  # once, for the page's tests
npm run test:page                             # the page, in a headless browser
npm run package:check                         # the package, packed and installed
```

`npm test` runs the build as its users run it, on a machine made up for it
by `test/fixture/make.ts`: git repositories, and Claude Code transcripts that
hold each kind of record the build reads, with stand-ins for `gh` and `glab`
that answer from `test/fixture/forges.json`. What the build writes is
compared with `test/fixture/expected/`. `npm run test:page` opens the page on
that data, goes through its views and controls, and compares what it shows
with `test/fixture/expected/page.json`. It runs `@playwright/test`, each test
in a fresh browser context; a failed test keeps its trace in `test-results/`,
which `npx playwright show-trace` opens. `npm run package:check` packs the
package, installs it as its users do, runs its command and imports its
library.

A change meant to change what the build writes or what the page shows
rewrites them with `UPDATE_EXPECTED=1 npm test` or
`UPDATE_EXPECTED=1 npm run test:page`; the pull request's diff of
`test/fixture/expected/` then shows what changed. A kind of record the build
learns to read goes into the fixture in the same change.

The README's picture, `docs/timeline.png`, is a made-up day the build draws
with the same stand-ins: a change to how the page looks draws it again with
`npm run screenshot`.

CI checks the types, the lint and the formatting on every change. It runs
`npm test` and the package check on Linux and Windows with the oldest Node the
package supports, and the page's tests on Linux, keeping a failed test's trace
with the run. Its `All jobs passed` check is the one a merge requires.

## Releases

A release is the version `package.json` declares on main once it has no tag:
a person sets it in a pull request, and when CI passes on main the automation
app tags and releases it, and Publish puts it on npm by trusted publishing.
`.github/workflows/release.yml`, `version.yml` and `.github/release/check.sh`
are pharo-release-tools' copies: change them there.

## Issues and pull requests

Read `CONTRIBUTING.md` before opening either. `gh issue create --body` and
`gh pr create --body` skip the forms in `.github/`: write their headings
yourself.
