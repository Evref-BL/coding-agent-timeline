# Agent guide for coding-agent-timeline

Read `README.md` first. The build reads one machine's coding-agent sessions,
with the commits, pull requests and releases they led to, and writes one page.
Plugins add a context, as `plugins/pharo.ts` does; the base names none.
Other tools add evidence to a session's report, through `--evidence` or the
package's `report` function, and the timeline names none of them either:
what `lib/index.ts` exports is the package's promise to them, under semver.
The `/viewer` and `/data` exports are the browser and dataset promises;
`docs/embedding.md` describes their ownership and lifecycle.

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

## The sessions' records

The build reads the sessions through one boundary, `lib/sources.ts`, which
each host's reader implements in `lib/hosts/`, listed by host in
`lib/hosts/index.ts`: Claude Code's is `lib/hosts/claude.ts`, Codex's
`lib/hosts/codex.ts`, Copilot's `lib/hosts/copilot.ts` and Antigravity's
`lib/hosts/antigravity.ts`. A session's
host is a field of it, and a host's format stays in its reader, so that
another host's reader feeds the same build. A reader finds the host's
sessions, `discover`: each with its host, its id whole, its transcript, its
folder, when it last changed, its format and its subagents' transcripts. It
reads them, `read`, handing on each record as it reads it: turns, messages,
tool calls, their starts and results, usage, compactions, failed API requests
and pull requests tied to the session. It answers what it read of each session, and
what of each transcript it did not read. A read's selection leaves
unparsed the lines a question needs not: the agents' responses, the tools'
results and what the host attached, each given as its bytes before it is
decoded.

Records files are one more source: `lib/record-format.ts` is their contract, a
Zod schema that `docs/records.schema.json` is written from, `lib/records.ts`
their reader, and `lib/export-records.ts` writes a host's sessions as them. A
field a reader starts handing on is added to the three. A change that is more
than an optional field, a type of record or a value is a new major version.

- A record keeps the source's own ids: the session's whole, the message's,
  the call's, which its result names. A position in a list is no id: the
  page's numeric indexes are the build's packing. A record the host numbers
  but gives no id, as Codex numbers each item of a thread, is named by the
  host's number.
- A message's text is whole, and its kind says whose words it is: a prompt
  of a person, a command, a shell line, another session or a notification;
  what an agent told a subagent; the agent's own; or no one's, as the
  context the host adds, a compaction's summary, an interruption or what a
  command printed. The page cuts a prompt as it shows it, and names a
  session's project, in `lib/transcripts.ts`.
- A turn is the session's, and the host's where it records it, as Claude
  Code's promptId; where it does not, the reader's, marked `inferred`: a
  prompt to the session's agent opens it, a queued one does not.
- A subagent's records carry its id and are in the turn of the call that
  started it, whose result names it, or names the workflow run whose agent
  it is.
- A record is `copied` when it was read before: a fork's copies of its
  parent's, a history written again. A session read alone gives the records
  it gives read with the others of its folder: a fork is read with the
  sessions it may have copied, in the lines it may have copied. A read that
  need not be exact, as the list of recent sessions, reads the sessions
  given alone.
- Discovery alone tells which sessions may have started in a folder or be
  of a project, and the reader which session this process runs in: the
  host's folder names and environment stay in its reader.
- What a host tells an agent of its tools is a record as the host wrote it,
  a list told again with it. `lib/tools.ts` tells what changed: a list told
  again that leaves a tool out does not say that the tool is gone.
- A reader says the homes its host keeps sessions in, `homes`, and Claude
  Code's takes those a person chose, `choose`. A session that several of them
  hold is one source, whose `copies` are its transcripts: its files are
  `locatorsOf` it, never its `locator` alone.
- A start is a record of its own, which may stand before its call's: match it
  by the session, the agent and the call's id once all is read, as
  `lib/starts.ts` does. A call without one, or with one that its records
  contradict, has a wait that is not known, never 0.
  `lib/overlaps.ts` says how much of it other calls of its session overlap:
  it is given every call read, before any filter.
- A line that is no JSON, a record of a type it does not know, one with no
  time, a transcript it cannot open: the read goes on, its coverage says
  so, and the build's log counts them. The records it leaves knowingly are
  in its coverage, not in the log.
- A read can leave lines unparsed that a question needs not, by their bytes:
  its `LineSelection`.
- The records are as the host wrote them: what leaves the process goes
  through a `Redactor` first, as a report does through `readTranscripts`'
  `redact`.

`lib/transcripts.ts` takes from the records what the page, the spans and the
report command need, and the plugins read the calls from there. The boundary
is the package's own: `lib/index.ts` does not export it.

`lib/discovery.ts` is where the agent commands, the build and the report
command find sessions: every host's, a page's, the one a reference names,
and the sources a set of sessions needs read, a fork with what it copied.
No other module of `lib/` calls a reader's `discover`; a reader's own tests do.
A reader also says the order its read hands sessions on, `order`, and the
files a session's records are read from, `files`; and its read says the
other files the given sessions' records depend on, `besides`, and reads for
their sake the sessions `with` names. `lib/kept.ts` keeps, in the MCP server, each
session's records that `calls` and `cost` read, while its files, the
sessions read before it and those `besides` files stay as they were. From
the first session that changed, it reads the sessions again, with those
before it read for their sake. A read that takes kept records reads no
content of a result that succeeded.

What happens now is data of its own. `lib/now.ts` holds it: the agents, the
calls, what was said last and the resources, and the events that change them,
with `apply`, which the server and the live page both run, so that they hold
the same. It imports nothing. `lib/present.ts` makes the events: `Transcripts`
follows the transcripts that change and `Recorder` turns their records, and
what a plugin's `now()` tells, into events.

- A reader whose host adds to a transcript gives a `tail`: it reads about the
  last part of a transcript, then only the bytes added, and gives the records
  a whole read gives. Claude Code's and Codex's do. A host without one is not
  on the live page.
- A call that a plugin tells is the transcript's once it is written: they are
  matched by their session, the tool's own name, their time and the resource
  that the plugin's `resourceOf` reads in the arguments. Where two calls may
  use two resources and nothing tells them apart, neither is given one.
- A plugin is asked by itself, and never waited for: what it tells comes as it
  answers. After ten seconds without an answer, what it told is not known.
- What no record tells is null and shows as not known.
- What left is dropped: a list or a map that grows with time is a leak, and so
  is a transcript still followed. `probe:live -- soak` shows it: its processor
  time a minute grows with it.

`lib/serve.ts` is what the served pages share: 127.0.0.1, the key, the
streams. `lib/live.ts` serves the live page, and `lib/page-server.ts` the
timeline that follows, `page --follow`, which `lib/page-build.ts` builds again
in a thread of its own.

The build, `lib/build.ts`, runs as steps, in `lib/build/` but for the read:
the sources it reads (`scope.ts`), the read (`readTranscripts`, in
`lib/transcripts.ts`), the sessions it holds and their window
(`sessions.ts`), their turns and calls (`turns.ts`), a report's evidence
(`evidence.ts`), git and the forges (`forges.ts`); it then packs the data
and writes the page.

`lib/access.ts` answers an agent's questions from the same records:
`sessions`, `search`, `show` and `resolve`, and `lib/work.ts` those about
the work, `calls`, `events` and `prs`, and `lib/spend.ts` what it cost, `cost`,
which the commands of the same names print
and [docs/agent-access.md](docs/agent-access.md) describes. `lib/ask.ts`
defines each command's arguments once, for the command line and for the MCP
server of `lib/mcp.ts`, whose tools answer as the commands do. Their
references are spelled from the records' own ids, and a copied record's names
the session that wrote it first.

## The page

The page's parts are named as [the glossary](docs/reading-the-page.md) names
them, in the code, the docs, the page's text and the commits.

What a page shares by a link goes through `browser/share.ts`, which encrypts
it, and `share/`, the service that keeps it, a package of its own with its
tests. Both are exported, for a tool to share something else with a page of
its own. The sealed form is numbered by its first byte: the links already
shared must still open, which `share/test/shared-1.json` checks.
`lib/share-rules.ts` holds what they and the build agree on.

The page is `page/`: `index.html`, its shell and markup; `style.css`;
TypeScript modules, one per area, from the data to the export; and its
surfaces, in `ui/`. `main.ts` is the entry: it imports every module, then
draws. Modules run once each inside a statically bundled factory,
depth first as their imports reach them, and esbuild makes their top-level
`let`s `var`s: a module that reads another's value at its top level gets
`undefined` if that module has not run yet. Read other modules' values in
functions; constants every module needs live in `dom.ts`. `environment.ts`
receives the instance's data, its roots and owned browser effects from the
factory. An embedded page is split across roots, one per surface a host
placed (`browser/surfaces.ts`), so a module reaches the page through `env`:
`env.byId`, `env.query`, `env.active()` for the focus, `env.modal()` for an
open dialog, `env.listenRoot` for the keys and presses, and `env.adopt` to
bring an overlay into the surface that opens it; never `document`. A region
of `index.html` a host may place apart is one of the surfaces' regions.
`npm run build:page` bundles them with esbuild into one inline
module of `dist/template.html`, the template the build writes each page
with; `npm run build`, `npm test` and the page tests build it first. Keep
the bundle one module, with no `import()`: the page's policy runs one script,
named by its hash, and an export is the page cloning itself.

A module's top level runs once, as the page opens: there it declares and
wires, and leaves drawing to `main.ts`. A `let` is set only in the module
that declares it; another module calls a setter it exports. The page is
type-checked without strict mode so far, by `page/tsconfig.json`.

`npm run watch:page` rebuilds the template and public browser runtimes when
`page/`, `browser/` or the data contract changes. It also writes
`dist/dev/timeline.html`, the tests' made-up machine, to open in a browser
and reload. Browser TypeScript emits declarations only; esbuild owns its
runtime outputs and checks every build layer against the bundled dependency
notice and audit list.

## The page's surfaces

The timeline is canvas code. The DOM around it, the page's surfaces, is
written with Preact: the keys sheet, `ui/keys.tsx`, the header's totals,
`ui/totals.tsx`, the project, `ui/project.tsx`, the counts, `ui/stats.tsx`,
the legend, `ui/legend.tsx`, Align's bar, `ui/align.tsx`, the tooltip,
`ui/tip.tsx`, the toolbar's popovers and the panel's views.

- A surface is a component in `page/ui/`, in a `.tsx` file named after it.
- `index.html` holds an empty element where it goes, by an id of its own;
  the surface renders into it and owns everything in it. A place that holds
  only a control laid out among others, as the project's `#proj`, is
  `display: contents`. Its module exports a function that mounts it, which
  `main.ts` calls before the first draw, so that a draw that throws leaves
  the surfaces working. An export clones the page as it was served, before
  any module ran, which keeps what a surface renders out of it.
- What a surface shows is in signals, which its component reads and renders
  again on. Each lives in one of three places:
  - A surface's own state, such as whether it is open, is a signal in its
    module; a toolbar popover's is the one `ui/popover.tsx` holds, below.
  - An area's data, which its module keeps and changes, stays in that
    module, as signals: Locations shows the `markers` and `views` of
    `markers.ts`, which keeps them in storage, and the canvas draws the
    markers from the same signal.
  - How the page is looked at, from the project and the filters to the
    selection and the lanes and marks shown, is on `state`, read and set as
    plain fields through the accessors `state.ts` defines, as
    [the page's shared state](#the-pages-shared-state) says.

  In the first two, as with a `let`, the module that declares a signal sets
  it: others call the functions it exports, as `openKeys` or `saveView`, and
  read it as a `ReadonlySignal` it exports.

- A signal changes by taking a new value: give it a new array or object,
  built from the old one, for it tells no one of a change made in place.
- A surface that opens renders what it holds while it is open. A dialog
  opens modal, and the page's keys wait while
  `document.querySelector("dialog:modal")` finds one, which Esc clears at
  once. Its signal goes false on `cancel`, which Esc fires as the dialog
  closes, and on a `close` that finds the dialog closed: `close` comes after
  the next key, which may have opened it again.
- A list rendered from an array gives each item a `key`: an id that names
  it, or its place in a list that never changes order. An item that has
  neither gets a key kept beside it, as `keyOf` in `markers.ts` gives, and
  the item that takes its place, renamed or updated, takes its key. Oxlint
  checks that each item has one.
- A surface writes its markup in JSX, its text and attributes as values,
  which Preact escapes: the page opens pages other people send. Oxlint
  refuses `dangerouslySetInnerHTML`, and in `page/` the names of the
  properties that write a string as markup or parse it, on any object:
  `innerHTML`, `outerHTML`, `insertAdjacentHTML`, `setHTMLUnsafe`,
  `parseHTMLUnsafe`, `createContextualFragment`, `parseFromString`,
  `srcdoc`, `write` and `writeln`. It guards against a mistake and is no
  sandbox: a name looked up another way passes it. The export reads the
  page's `outerHTML` and writes its file by `write`, each marked where it
  does; its preview gives the export to its frame by the `srcdoc`
  attribute, which the rule does not read.
- What a click does on a control, a key does: what a click acts on outside
  the canvases is a button, or a field, which the keyboard reaches and
  presses, even where it looks like text, as the legend's marks, the
  panel's rows and the lanes' names do. The canvases draw; the keys the
  sheet lists move through them. A control that shows or hides something,
  or picks it in and out, says so by `aria-pressed`, as the legend's marks,
  S and a failure's class do: a legend's group is `mixed` while some of its
  marks show. One that folds a part of the page, as a section's title, says
  so by `aria-expanded`. Enter and Space press the control that has the
  focus, and the page gives Space no shortcut of its own.

The toolbar's popovers, each a button and a box under it, are written on
`ui/popover.tsx`: the search's scope in `ui/search.tsx`, Hidden in
`ui/hidden.tsx`, Locations in `ui/locations.tsx`, Order in `ui/order.tsx`
and Export in `ui/export.tsx`. So is a lane's colours, in `ui/colors.tsx`:
a box with no button, which a right-click on the lane header opens at the
pointer, and one on the lane's name in the panel's Lanes, or the context
menu's key or ⇧F10 there, under the name, through `openColors`, which
leaves them as they are where they are open for the lane already: the key
opens them as it goes down, and a browser may send its menu's event too.
The browser's menu never opens over them.

- What the box shows is in signals, set where the page sets it: the lanes'
  order is a signal of `lanes.ts`, which the layout reads too, and Hidden's
  lanes are `state.hiddenLanes`. What the button shows, a label, a count or
  a pressed state, is worked out from them: Order's pressed state is
  `orderChanged`, a `computed` of the order, and Hidden's count reads
  `state.hiddenLanes`. No module writes the button or the box: the modules
  run before the surface mounts, and would write an element not there yet.
- The surface renders a `Popover`: its `label`, `title` and `pressed` are
  what the button shows, each a value or a signal, its `onOpen` runs as the
  button opens it, as Export runs a search still waiting for its moment, and
  its children are what the box holds, rendered only while it is open: work out what the box shows
  there, not in a handler of the button. A box that works out something
  costly, as Export packs its file, does it as it opens and again on its own
  choices only, in a `useMemo` on them, and everything its buttons act on
  takes that same result. When what it was worked out from changes while
  the box is open, the box says so and waits for Update: Export makes its
  export in a signals `effect`, which follows all it reads, the view's range
  and the lanes' heights and colours among them. Its `name` gives the button
  and the box their ids, `${name}Btn` and `${name}Pop`, which the stylesheet
  and the tests name.
- Its place is the element of `index.html` that holds the button, the box
  and all that a press may land on and leave it open. It is left empty, and
  the surface mounts in it and owns all of it: scope's place is `#find`, and
  its surface owns the search field, `#q`, with its button and box. A place
  shown at times only, as Hidden's while lanes are hidden, goes while its
  surface renders nothing, by a rule that hides it when `:empty`. A
  `Popover` that goes closes, so that it comes back closed, and no press or
  key looks for its box once it is gone.
- `ui/popover.tsx` holds whether a popover is open: one signal names the
  popover open, a toolbar's or the colours, so opening one closes the
  other, from the keyboard as with the pointer. `openPopover` opens one,
  with what the focus goes back to from inside its box: a toolbar
  popover's button, or what had the focus before the press that opened the
  colours, which `focusBack` gives as the button of the toolbar popover the
  press closed where the focus was in its box. The focus goes back only to
  an element still in the page. A toolbar popover's button opens and closes
  it, a press outside its place closes it, and so does Esc, before the
  page's keys see it and doing nothing else: the next Esc is the page's, or
  the search field's, which keeps what it holds until then. From inside the
  box, Esc gives the focus back; from elsewhere, as the search field, the
  focus stays. The Esc that ends a composition, in a field typed with an
  input method, is the field's. Closing blurs first the field in the box
  that has the focus, which commits what was typed in it. Code that closes
  a popover from elsewhere, as the export's preview does, calls
  `closePopover` with its name; a choice in the box that closes it, as a
  colour does, gives the focus back too, with `closePopover(name, true)`.
- `PopBox` is a popover's box, the one a `Popover` renders under its
  button: its `onShow` runs as it shows, before the paint, and places it.
  The colours render one as a dialog, its swatches buttons, the lane's
  colour pressed, else None: its `onShow` places it at the pointer and
  moves the focus to the button pressed. A lane's colour is a name of
  `PALETTE`: `draw.ts` keeps no other as it reads the storage or a page's
  data, and the dialog takes any other for none. The focus leaving the
  colours closes them, as a press outside does, for a control outside them
  or by Tab out of the page; the focus the window loses leaves them open,
  and so does the focus leaving a toolbar popover.
- The focus never drops to the page:
  - A button that takes its row away, as × does in Locations and Show in
    Hidden, calls `removeRow`, which gives the focus to the same button in
    the next row, else the one before, else to the popover's button.
  - A button that takes only itself away, its row staying, as Put back does
    in Order, calls `removeSelf`, which gives the focus to the row's first
    other control, else to the popover's button.
  - A button that takes the popover itself away, as the last Show and Show
    all do in Hidden, calls `removePopover`, which gives the focus to the
    first control after the popover's place in the toolbar.
  - Elsewhere the focus stays where the click or the key left it.
- A popover is not modal: the page's keys work while it is open, but in its
  fields.

The tooltip, over the timeline and Align's view, is `ui/tip.tsx`.

- `showTip` gives it what the pointer is on and the function that says what
  it is, `timelineTip` of `ui/tip.tsx` or `alignTip` of `ui/align.tsx`, and
  renders it before it returns, for what reads it at once, as the tests do.
  It renders again for what `showTip` gives it only, not for the signals
  what it says reads: by a change to those, what the pointer was on may be
  gone, as a marker deleted, and the next move gives it what the pointer is
  on then.
- It reads its size as it renders, once for each content, and `placeTip`
  only moves it: the timeline's `hover` and Align's view call `showTip`
  only where what the tooltip says changes, `placeTip` elsewhere. Each
  content is keyed by its count, and renders afresh: text kept from the one
  before, moved by a fraction of a pixel, can keep its old antialiasing.

The panel beside the timeline, `#panel`, shows what is in view, what a
search found, the turn selected or what a click picked, in `ui/panel.tsx`:
a pick's view, a commit's, a call's or a session's, in `ui/picks.tsx`, the
lanes in view as a mixer's channels in `ui/mixer.tsx`, and the parts they
share, sections that fold, facts, bars and lists, in `ui/parts.tsx`.

- `renderPanel`, in `panel.ts`, renders the panel once the page changed what
  it shows, then reads it: its title for the history and the fold, the
  message to scroll to. Preact renders a component again on its signals in a
  microtask, and renders nothing under a `render()` of its parent where its
  props and signals did not change: code that reads what a surface shows
  right after changing it calls `flushRenders`, of `ui/flush.ts`, first.
- What is in view, the counts over the timeline and Align's bar follow
  `settled`, the view as it last settled, not the view itself: `updateStats`,
  of `stats.ts`, settles it a moment after the last draw, `renderPanel` as
  it renders and Align as it opens, so that they render once a drag or a
  zoom rests, not at each move. They follow the filters too, through the
  fields of `state` they read. Align's bar lays Align's rows out again as it
  renders, which keeps its zoom where the rows stay the same. The panel's
  fold follows its scrollbar by itself.
- The counts are one live region, `aria-atomic`: a screen reader reads them
  whole, each with its label, where one changes, and nothing where none
  does.
- A colour the theme sets is a CSS variable in the markup, as
  `var(--k0, var(--ink-2))` for a kind's, which a theme switch changes
  without a render. `colors`, read from the stylesheet, is the canvas's.
- A run of text is one string, ``{`${a} · ${b}`}``, not `{a} · {b}`: each
  part is a text node of its own, which the browser lays out apart, a pixel
  off at their joins.
- A box that scrolls is keyed by what it shows, a turn's prompt and answer
  by the turn, a pick's body by the pick: the same element would keep the
  scroll of the one before.
- A reference, and a marker's anchor, name an element by the ids its source
  gives it, never by its index in the data, which another build changes:
  `refs.ts` makes and reads both.
- What a page someone sent links to goes through `webUrl`, which keeps an
  http(s) address only. The command for a session's report shows only where
  `reportCommand` takes its id for a session's, and its Copy button copies
  the same value the panel shows, and says so on itself only.
- The panel's controls that look as text are buttons of class `plain`,
  which the stylesheet lays out as the text was, and whose text is
  selected as text: a row a press acts on is a `ClickRow`, or an `OpenRow`
  that opens what it names, its button filling it, which holds phrasing
  content only, a line of it a `span` of class `line`. A name in a line,
  which a button would keep from wrapping, and a box of text that scrolls,
  as a turn's answer, take `pressable` instead: the role of a button, the
  focus, and Enter and Space, as a button takes them. A row that links to
  a forge has its link beside its button, not in it, the two sharing the
  line: where both are long, each has half of it, cut with an ellipsis.
- The focus never drops to the page from the panel: a button in it acts
  through `keepFocus`, in `ui/parts.tsx`, which renders what the action
  changed, and so do Esc and ← and → where the focus is in the panel,
  through `keyKeepsFocus`. Each call says what the press shows, never
  guessed from what the render kept, since Preact keeps the elements of
  one pick for the next.
  - `"other"`, another view: a row, a name or a link that opens an item in
    the panel, Close, and Esc from a search, a pick or a turn. The panel
    scrolls to its top and takes the focus, which shows a ring only where
    a key moved it, and Tab goes on from it to its controls.
  - `"same"`, the view it was in: Previous, Next, ← and →, a pick in or
    out, S and ×, and a repository's row in a search or its name in Lanes,
    which shows its lane on the timeline. The scroll stays; where the press
    took the control away, disabled it or hid it in a section shut, the
    focus goes to the control now at its place, the next one, else the one
    before.

  A Copy button stays, and takes the focus back from the field it copies
  from where the clipboard refuses.

`BUNDLED`, in `scripts/build-page.ts`, names the packages admitted to every
browser build layer, including the validator. Each script opens with their
licences, read from their LICENSE files, and `npm run audit:page` audits
them. Some are devDependencies compiled into the page, so an audit that omits
development dependencies misses shipped code. The build fails when any layer
bundles a package `BUNDLED` does not name.

## The live page

`live/` is the page of what happens now, a bundle of its own, `dist/live.js`
and `dist/live.css`, which `liveBuild` makes in `scripts/build-page.ts`. It
imports from `lib/now.ts` and `lib/duration.ts`, and nothing of `page/` or
`browser/`; the timeline imports nothing of it. A test asserts both, and
`package:check` holds each to a budget. The rules for surfaces above hold here
too: components, signals, buttons, colours as variables.

- `state.ts` keeps the state, its stream and the messages that go;
  `stage.tsx` draws the picture, `calls.tsx` the table and `main.tsx` the
  rest. `touched.ts` says what a click keeps.
- `layout.ts` places the cards from sizes alone, without the DOM: the heights
  it counts with are those the style sheet gives. Change both together. The
  number of sessions that fit, in `docs/live-page.md`, is checked against it.
- A card stays in its column while all fit, so that a person can follow it.

`test/fixture/live.ts` makes up a machine whose sessions write their
transcripts line by line, and `test/fixture/live-work.ts` keeps them at work.
`npm run probe:live` measures the page on it, as
[Probing the page](docs/probing-the-page.md#the-live-page) says: run `timing`
and `soak` for a change to how it follows or what it keeps.

## The page's shared state

`state`, in `page/state.ts`, holds how the page is looked at: the project,
the filters, the search, the selection, the groups' rows, the lanes hidden
and soloed, and the marks the legend hides. What of it a surface shows is a
signal on `state`, in its `Shared` interface, unless the pointer sets it at
each move; a surface's own state and an area's data stay in their modules,
as [the page's surfaces](#the-pages-surfaces) says. Plain fields beside the
signals hold:

- `msgScroll`, a flag set before the panel renders a message selected on
  the timeline, to scroll to it. `renderPanel` scrolls to it after the
  render and clears it: a render that read it would write what it reads,
  and a layout effect runs only where the component renders, which a click
  on the message already selected does not make it do.
- `hover`, `gut` and `copied`, which each move of the pointer sets or clears,
  and which the canvas draws. The tooltip is given what the pointer is on by
  `hover`, which shows it only where it changed: a signal would render it
  at each move.
- `vz`, the rows' height, which no surface shows.

`view`, the range in view, is a signal read as `view.a` and `view.b`.
`placeView`, in `state.ts`, gives it a new range, which `setView` in
`pointer.ts` and a drag call. The lanes' heights, `laneScale` of
`layout.ts`, and colours, `laneColors` of `draw.ts`, are signals too. A
draw reads the view once as it starts, into the range it draws, which
`xOf` and `tOf` place everything against: read through the signal for each
call, the view slowed every redraw.

- Read a field as `state.sel`, anywhere: a component that reads it renders
  again when it is set.
- Change it by setting it, as `state.sel = k`, which sets its signal: a
  search for `state.sel =` finds every module that changes it.
- Give a Set or an object a new one, built from the old:
  `state.shut = toggled(state.shut, [key], true)`, or
  `state.open = { ...state.open, [key]: true }`.
  - The setter freezes a plain object: a change made in place to one, as
    `state.pick.i = 2` or `Object.assign(state.open, v)`, throws, the page's
    code being strict, and the page tests fail on the error.
  - A Set cannot be frozen: typed `ReadonlySet`, `state.shut.add(key)` fails
    the type check, but an `add` on it where its type is not known passes.
- Setting a field draws nothing: the code that sets it calls the draw it
  needs.
- Code that reads a field for each of many things, as the draw does for each
  call, reads it once before: a read through a signal costs more than a
  plain field's, and more again in a component, which tracks it. In view
  works out once whether each session is shown, not for each of its calls.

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
npm run audit:page                            # the packages the page bundles
cd share && npm ci && npm run check           # the service behind Copy a link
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
library. `share` has packages and tests of its own, which run the service as
Cloudflare does, and share from a page to it: CI's Share job.

A change meant to change what the build writes or what the page shows
rewrites them with `UPDATE_EXPECTED=1 npm test` or
`UPDATE_EXPECTED=1 npm run test:page`; the pull request's diff of
`test/fixture/expected/` then shows what changed. A kind of record the build
learns to read goes into the fixture in the same change.

The README's picture, `docs/timeline.png`, is a made-up day the build draws
with the same stand-ins, and `docs/replay.png` its Replay. The live page's,
`docs/live-page.png` and its dark one, show the made-up machine at work. The glossary's, `docs/page-parts.png`, outlines and
names each part of a generated page. CI draws them again on each pull request
that changes what they show. Run `npm run docs:screenshots` locally to look
at them.

- Before writing a script to probe the page, for a large page, what a change
  does to what it shows, or how long it takes, use or extend the tools of
  `scripts/probe/`: [Probing the page](docs/probing-the-page.md) says what
  each does and how to add a state.

CI checks the types, the lint and the formatting on every change. It runs
`npm test` and the package check on Linux and Windows with the oldest Node the
package supports, then audits on Linux what the package installs and what the
page bundles. It runs the page's tests on Linux, keeping a failed test's trace
with the run. Its `All jobs passed` check is the one a merge requires.

## Releases

A change that users see goes in `CHANGELOG.md`, under Unreleased.

A release is the version `package.json` declares on main once it has no tag:
a person sets it in a pull request, and when CI passes on main the automation
app tags and releases it, and Publish puts it on npm by trusted publishing.
`.github/workflows/release.yml`, `version.yml` and `.github/release/check.sh`
are pharo-release-tools' copies: change them there.

The tests prove the rules that place work on pull requests, not how often
they are right. A release whose changes touch `lib/work.ts` is checked first
against pull requests whose sessions are known:
`npm run check:placement -- LABELS.json` answers the precision and recall of
`prs` on them, and names each session it placed wrong or missed. The labels
name the maintainer's sessions, so they stay on that machine, with the
timeline's data; `scripts/check-placement.ts` says their form. The version's
pull request gives the figures.

## Issues and pull requests

Read `CONTRIBUTING.md` before opening either. `gh issue create --body` and
`gh pr create --body` skip the forms in `.github/`: write their headings
yourself.
