# Agent guide for coding-agent-timeline

Read `README.md` first. The build reads one machine's coding-agent sessions,
with the commits, pull requests and releases they led to, and writes one page.
Plugins add a context, as `plugins/pharo.js` does; the base names none.
Other tools add evidence to a session's report, through `--evidence` or the
package's `report` function, and the timeline names none of them either:
what `lib/index.js` exports is the package's promise to them, under semver.

## What stays on the machine

`config.json`, `.data.json`, `.gitlab.json`, `timeline.html`, `spans/` and
the pages the export writes hold the user's prompts. They are git-ignored:
never commit or push them, and never copy their text into an issue, a pull
request, a test or a fixture. The tests make up a machine of their own.

## Validation

```sh
npm ci
npm test                                      # the build
npx playwright install --only-shell chromium  # once, for the page's tests
npm run test:page                             # the page, in a headless browser
```

`npm test` runs the build as its users run it, on a machine made up for it
by `test/fixture/make.js`: git repositories, and Claude Code transcripts that
hold each kind of record the build reads, with stand-ins for `gh` and `glab`
that answer from `test/fixture/forges.json`. What the build writes is
compared with `test/fixture/expected/`. `npm run test:page` opens the page on
that data, goes through its views and controls, and compares what it shows
with `test/fixture/expected/page.json`.

A change meant to change what the build writes or what the page shows
rewrites them with `UPDATE_EXPECTED=1 npm test` or
`UPDATE_EXPECTED=1 npm run test:page`; the pull request's diff of
`test/fixture/expected/` then shows what changed. A kind of record the build
learns to read goes into the fixture in the same change.

The README's picture, `docs/timeline.png`, is a made-up day the build draws
with the same stand-ins: a change to how the page looks draws it again with
`npm run screenshot`.

CI runs `npm test` on Linux and Windows with the oldest Node the package
supports, and the page's tests and the package's checks on Linux. Its
`All jobs passed` check is the one a merge requires.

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
