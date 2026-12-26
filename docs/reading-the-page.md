# Reading the page

![The page, each part named: the header, the counts, the legend, the range strip, the timeline with its time axis, a group header, a group, a lane, a lane header, a row and an element, and the panel with a section and a fact](page-parts.png)

Each part of the page has one name, the same in these docs, on the page and
in its code:

- [**header**](#the-header): the bar at the top, with the title and the
  controls.
- [**counts**](#the-panel): the line under the header that counts what is
  in view.
- [**legend**](#the-legend): above the timeline, each mark with what it
  belongs to.
- [**range strip**](#moving-through-time): the band above the time axis, to
  drag across for a range.
- [**timeline**](#the-lanes): the time axis, and the groups of lanes under it.
- [**time axis**](#moving-through-time): the times along the timeline's top,
  with the markers' flags.
- [**group**](#the-lanes): a group of lanes: the sessions, the repositories,
  a plugin's resources such as Pharo images.
- [**group header**](#the-lanes): a group's own heading, with its − and +.
- [**lane**](#the-lanes): one session, repository or resource.
- [**lane header**](#the-lanes): left of a lane, its name, details, **S**, ×
  and activity bar.
- [**row**](#the-lanes): one strip of a lane: a session's prompt row, a row
  per kind of call, a subagent's row of its own, a repository's pull
  requests.
- [**element**](#references): one thing a row draws at its time, such as a
  prompt, a call, a commit, a pull request or a release. A click opens it in
  the panel, a marker can be anchored to it, and a reference names it.
- [**panel**](#the-panel): right of the timeline: what is in view, or what
  is open in it, such as a turn, a call, a session or what a search found.
- [**section**](#the-panel): a part of the panel under a heading that folds it,
  such as Agent work.
- [**fact**](#the-panel): a label and its value, such as Model requests.
- [**pull request sheet**](#what-each-pull-request-took): what each pull
  request took, and whether it lasted, opened from the counts.

## The header

The header holds the title, the line that counts all the data, and the
controls: the range and **Replay** beside it, the zoom, the rows' height, the
project, the filter, the search, and the buttons the sections below detail,
such as **Locations**, **Align**, **Order** and **Export**. The
button beside ‹ › folds it, and the counts, the legend and the range strip
under it, into its title line. The page remembers it.

The page is light or dark as the system is; the dark theme takes Catppuccin
Mocha's colours. The button beside **?** makes it light, then dark, then the
system's again; its tooltip names the theme in use. The page remembers the
choice.

## The lanes

Each session is a lane: ▼ marks a prompt, a tick on its row each message the
agent wrote, half its height, and its whole height for its answer, and the thin rows below are the tool calls
it led to, one row per kind, as wide as the call took. A red line
under a call marks a failure. A dashed line across the lane marks where the
agent's context was compacted; point at it for what its summary cost, which
the timeline may have estimated. A red ring on the prompt row marks a request to
the model's API that failed and was retried. A session forked or resumed from
another sits under it, indented. Point at a message's tick to read it, at the
taller one to read the answer; click either to open its turn.

A subagent's calls are drawn faded in its session's rows, over the main
agent's. **▸ 3 subagents**, on the session's lane header, gives each subagent
a row of its own under the session, its calls taken out of the session's rows. The
row is named by the description of the call that started it; click its name
to open that call. A ▼ in the colour of the Agents calls marks what the
subagent was told: the prompt that started it, and each sent to it after,
with the messages it wrote under it. Click one to open its turn.

Above the sessions, the repositories, those of the project chosen if one is: their commits as ticks, their releases
as diamonds, and their pull requests as bars from opening to merge. Each
plugin's resources, such as Pharo images, have a group of their own: a lane
per resource, with a thin line from its making to its deletion, a bar, or its
last call, its runs over it and a tick for each of its calls; or, folded, how
many ran at once.

Each group header has a − and a + that collapse and expand its group a step:
from the group header alone to one lane for all, then to a lane each; the
sessions then to a lane each with its subagents' rows. Point at one to see
what it does. A click on the group header hides its lanes, and another shows
them again as they were.

The **S** on a lane header, beside its ×, solos the lane: its group shows it
alone, and counts only it. ⌘-click (ctrl-click off a Mac) adds a lane or
takes it out, and ⇧-click adds the lanes from the last one clicked; while the
key is held, the group's other lanes come back, dimmed, to be picked, and ⌘-
or ⇧-scroll over the lane headers scrolls through them. The **S** on the
group header shows all its lanes again. Each group solos on its own: soloing sessions hides
no repository. A reload shows every lane again. ⌥-click (Alt-click off a Mac)
on an **S** makes its lane solo safe, drawn dashed: no solo in its group hides
it. The page remembers solo safe lanes.

A bar along the foot of each lane header meters its activity in view against
the busiest lane of its group: a session's or a resource's calls, a
repository's commits, pull requests and releases. A subagent's meters its
calls against the busiest subagent's. The lane header's tooltip
gives the figures.

Drag a session's lane header by its lower edge, or ⌥-scroll over it, to make
that session's rows taller or shorter; double-click the edge to give it the
others' size again. Right-click a lane header to give its lane a colour: a
strip on the lane header and a faint band across the lane. The page remembers heights and colours, and
an export starts from them.

**Compact**, beside the row heights, gives each session and subagent one band
of calls of every kind under its prompts, so that a session with dozens of
subagents fits on a screen. Each lane keeps its colours
and failures; pointing at the band names the other calls under the one shown.
☰ on a lane header, while the page is compact, gives that lane its rows by
kind again, the others keeping their band.

**Fit** sizes the rows so that the lanes shown fill the timeline's height,
in Compact where rows by kind cannot fit; **Fit session**, in a session's
panel, does the same for that session in a lane of its own, its subagents'
rows opened, and scrolls to it, bringing it into the time shown where it is
out of it. Where Fit turns Compact on, it says so in a note under the
buttons; where even Compact's shortest rows cannot fit, it says how much room
they lack, and the rest scrolls. **Restore**, in Fit's place, gives back the
row height and the detail from before, and shuts what Fit opened. It stays
while the lanes are as Fit laid them out: change the row height, Compact, the
lanes shown or the window, and the button says **Fit** again. Rows shorter
than the shortest take Compact: the shorter-rows button says so once there.

Point at a call to outline it in every lane that shows it: its session's or
subagent's row, and the lane of each resource it was tied to, which lights
up; where the resources share one lane, the call's resource is named at it.
The call open in the panel stays outlined in all of them.

## Moving through time

Drag or scroll sideways to move, ⌘-scroll or pinch to zoom. ⌥-scroll over the
timeline changes row height; over an eligible session header it changes only
that session's rows. In the range strip, click or drag to move the range
there, drag an edge to resize it, or **⇧**-drag to pick a new range. The
strip previews the range while you drag, and **Esc** drops the drag. A range
set there falls on whole days, hours or minutes, by how wide it is. **Week**
and **Day** count days on your clock, so a week across a clock change ends
at the same time of day.

The two fields over the timeline set an exact range. A range typed applies
on **Enter**, or as you leave the field; a day picked in the calendar applies
at once. The page then shows what the fields say: from the start of the first
minute to the start of the last. When the clock goes back, it shows one hour
twice: the page takes the time nearest to the one the field had. You can type
an end far from all that the page holds: the other end stays, and the timeline
is drawn to two days from what it holds.

**Home** and **End** move the range to the start or end of the whole period.
With no selection, **←** and **→** move the view by a tenth of its
width; **⇧←** and **⇧→** move it by its full width. With a selection, these
keys still step through the selected items. Double-click the time axis to add
a marker. **Z** and **⇧Z**, or ↶ and ↷ beside + and −, go back and forth
through the ranges you looked at.
A line follows the pointer down every lane, with its time on the time axis,
to read what happened at the same moment elsewhere. **?** groups keys and
gestures by the timeline, selection and panel history, lanes and layout,
Align, markers and views, and the page.

## A timeline that grows

`page --follow` serves the page on this machine and builds it again as the
sessions write to their transcripts:

```sh
coding-agent-timeline page --follow --all                     # every session of the last 24 hours
coding-agent-timeline page --follow --all --since 2026-12-18  # since a day or a time
coding-agent-timeline page --follow --session claude:1a2b3c4d      # all of one session
```

The command prints an address, such as `http://127.0.0.1:4343/#key=…`. Open
it in a browser, also in a tab that shows the page of an earlier run. The
page is there until you stop the command with Ctrl+C.

- **It follows the present.** The present stays in the range: a range that
  ends now moves on as time goes, and one that reaches past now stays where
  you put it until now reaches its end.
- **Move back in time** and the range stays where you put it.
  **Follow the present** brings it back. A range typed to end before now
  stays too. The fields show no seconds: this minute, typed as the end, is
  before now.
- **New data shows without a jolt.** What you see stays as it is until the
  new data is drawn: where you scrolled, the replay playing, the tip under
  the mouse.
- **What you open stays open.** While a dialog, Align or the film is open,
  the page shows newer data once you close it. While you type a range, it
  shows newer data once you leave the field.
- **The sessions at work come first.** The command reads them as it starts,
  before the page opens, then the other sessions of the range.
- **It is a moment late.** The page is built again a moment after a
  transcript changes, at most every five seconds. Each build reads only what
  a Claude Code transcript added since the build before. A Codex thread is
  read again whole each time, so a very long one takes longer.
- **Plugins tell what runs now.** With `--plugin pharo`, the page shows the
  images that run now, in the project of the sessions that used them.

It takes the sessions as `page` does: those started in the current folder,
or `--all`, `--project`, `--session` and `--filter`. `--plugin`, `--depth`,
`--no-github` and `--records` do what they do for the timeline. Without
`--plugin`, it builds in the plugins that the folder's `config.json` names.
`--port` serves it on another port, and `--port 0` on any free one.

It is served on `127.0.0.1` only. Its data holds your prompts, so the server
gives it only to a page opened at the address the command printed, which
holds a key. The key is new each time the command starts.

To see who works now, what runs and who talks to whom, open the
[live page](live-page.md) instead.

## The legend

The legend above the timeline puts each mark with what it belongs to: a
session's lane, its calls, the repositories, each plugin's resources. Click a
mark to hide it on the timeline, a group's name to hide all of its marks, and
again to show them; the counts stay as they are. **Notification** shows the
notifications the agent got as prompts.

**Measure** adds a row under each lane's calls for each measure shown, in
this order, each on its own scale:

- **Context**: the size of the context turn by turn, a subagent's prompt by
  prompt, on one scale: the page's largest.
- **Cost**, **Input** and **Output**: each model request as a line at its
  time, as tall as its cost, its input or its output. A dotted Cost line is
  a request whose model has no known price. Input is in three parts, bottom
  to top: read from the cache, written to it, and new.

The top of a request row is the request that 1 in 100 of the page's pass,
or its largest on a page of 100 requests or fewer. A request above it
reaches the top, marked in black. Where requests are closer
than a pixel, the tallest shows. Each lane shows its own requests: a
subagent's are in its own row, not in its session's. Point at a line for the
request's figures, and whether the timeline estimated them; click it to open
its turn. **Subagent**, under Calls, hidden, takes the subagents' calls off
the page: their rows, the search and Align. A kind of call hidden gives
its row to the others, and with none left a session's lane keeps only its
prompts. The page remembers what you
hid, and an export starts from it.

## The panel

The panel beside the timeline shows one thing at a time. It opens on **In
view**, what happened in view, in sections: the agent's work, calls by kind,
the tools used most with the time they took, and the failed calls, by class,
by what the agent did next, by tool, and by error message when the same one
repeats. Click one to outline its calls and list them. A section's heading
folds it.

Three sections say what came of the work in view:

- **Outcomes** counts the person's turns that started in view and made
  calls, by what came of them: a prompt with the notifications that follow
  it, its subagents' calls included. The first rule that holds
  names it: `unfinished`, its last call has no result, as when it was
  stopped or still runs, or the person declined that call; `unedited`, no
  call edited the work; `unchecked`, no check ran after the last edit;
  `failing`, after the last edit the last check of some kind failed;
  `unclear`, after the last edit how one of the last checks ended is not
  told; `verified`, after the last edit the last check of each kind passed.
- **Checks** counts the calls that checked the work, by kind: `test`,
  `build`, `lint` and `types`, each passed, failed or unclear. A check is a
  command that runs one, as `npm test` or `cargo clippy`, a plugin's tool,
  as Pharo's `test_run`, or a project's own command that `checks` in
  `config.json` names. A check is unclear where its command's status is not
  its own, as when its output went through a pipe or a loop ran it.
- **Waits** gives the time in slow calls, 30 seconds or more of the agent's
  own work, by tool, and in slow answers, 60 seconds or more of the model's
  time before a call; each moment once where calls ran at once. A question
  to the person, a call they declined and a subagent's task are not the
  agent's own work.

Under **After a failure**, a line counts the failed calls an agent made again
within its next five calls, with the same tool and the same arguments:
after an edit, or with nothing edited between. A turn's facts give its
outcome, by its own calls. A page built before outcomes were read shows
none of these.

What a click or a search lights stays lit while you move around: the failed
calls outlined, what is open in the panel, the search's matches. **Clear**,
beside the search, or Esc takes them all off; its tooltip names what it will
clear.

Each selection is a step in the browser's history: its back and forward, or
‹ and › beside the title, go back to what you selected before and forth
again, clearing included. What they go to comes into view if it is out of it,
and a reload keeps the selection.
⌥-scroll over the right panel goes back or forward through those selections:
up goes back, down goes forward. A wheel burst takes one step.

» at the panel's top right folds it away, giving its room to the timeline;
« at the right end of the time axis brings it back, and its tooltip names what
is open in it. The page remembers it.

**Lanes**, a section of In view, lists each group's lanes in view, busiest first, as a
mixer lists its channels: a session's worktime, calls, failures and cost, a
repository's commits, pull requests and releases, a resource's calls, each
with a meter, its **S** and its ×. A lane a solo hides stays listed, dimmed,
for its **S** to bring it back. Click a name to open it.

The facts of **Agent work** are the agent's worktime, the sum of its turns
less the time it waited for your answers, beside the sessions' length; how
much of it went to the main agent's tool calls; the models it ran; the largest
context it sent; the compactions of that context; and the API's errors. The
counts under the header also give the worktime in view, the output tokens,
and the cost at API list prices, whose tooltip gives the list prices of the models it ran and
where they come from. The line under the title counts the same for all the
data.

**Cost**, the section after it, says what the turns started in view would
cost at API list prices, and where it went: the input sent fresh, what was
written to the cache, what was read from it, and the output, each with its
tokens, and of the output the reasoning where the host says, then the part
the subagents' requests cost. A turn holds its subagents' requests, even
those made after its next prompt. **No price known** counts the requests on
a model the page has no price for: their tokens count, their cost does not.
A long run on a large context shows as cache reads; many fresh starts as
writes. A turn's **At API prices** names its subagents' part too. The `cost`
command answers the same with `--basis turns`, by agent, turn, session or
hour, and lists the requests one by one: see [agent access](agent-access.md).

Click a prompt to see its turn: the agent's messages, its answer, what it
wrote after its last call, the subagents it told, and the calls, tokens, time
in tools, resources, commits and pull requests the turn led to. Click a
message or the answer to mark it on the timeline, and a subagent to open what
it was told. A turn lasts until the subagents it
started have answered. **← Previous** and **Next →** go through every turn of
the session, whatever started it: your prompt, a notification, another
session's message; **← Prompt** and **Prompt →** through your prompts only.
Your prompts are numbered in their session from 1, those sent while the
agent worked too: the panel and the tooltip say **Prompt 5 of 12**, and a
subagent's prompts are numbered the same way in their subagent.
The arrow keys do the same, with ⇧ for your prompts. A compaction or an API
error opens the turn it came in. Click anything else, a call, a commit, a pull request, a
release, a session's name or a resource's, to open it in the panel: what the
timeline knows of it, a session's work among it, a link to it on GitHub or GitLab, its turn, and ← → to
the one before and after it. A commit's or a pull request's panel names
its session, and **Found by** says how: its hash or its address in the
answer of the call that made it, a strong clue; the agent
host's own record of a pull request's address, which names no turn; or
only the time a call of that session ran, which may be another's: the
tooltip marks such a session **(by time)**. A release lights the commits written and the pull
requests merged since the one before it; a commit or a merged pull request
lights the **Next release**, the repository's first after it. Both go by
time alone, not by the release's tag, so a commit of another branch can be
lit with a release that does not hold it. See
[How sure each link is](where-the-data-comes-from.md#how-sure-each-link-is). A session lists its
subagents, and the call that started a subagent names it. In a session's report, and in a page made with
`--depth`, a call's panel also shows its arguments and its answer.

**Files**, in a turn's panel and a session's, lists the files their calls
read, searched or edited, the most touched first, with how many calls did
each. A file is the one a call's arguments name, as the
[`files`](agent-access.md#files) command finds it, by its path from the
session's folder. Click one to search for it: the search finds the calls
that touched it, and looks in tool calls where its scope left them out.

The page of all sessions keeps a summary of each call: the start of a command,
a file's name, with … where it is cut. A call's panel and a session's give the
command that makes the session's report, with a **Copy** button. Run it in the
page's folder: it writes the report and opens it. The button beside the **S**
on a session's lane header copies the session's
[reference](#references).

## Filter

**Filter sessions** keeps the sessions whose fields match a query, and what
is theirs: their lanes, their calls in the resources' lanes, the counts, the
panel, the search, the overview and an export. Repositories, pull requests
and releases stay, as the project leaves them. The field counts the
sessions the filter keeps. A query is written as Kibana and Elasticsearch
take one:

- `field:value`, such as `host:codex`. A value matches in part and in any
  case: `project:lab` keeps the project `collab` too. A list, such as a
  session's models or tools, matches where one of its values does.
- A value between slashes is a pattern: `project:/^lab$/` keeps the project
  `lab` alone.
- Terms joined by `AND`, `OR`, `NOT` or `-`, and parentheses. Terms side by
  side are joined by `AND`.
- A number equal to one, such as `calls:3`, compared with `>`, `>=`, `<` and
  `<=`, or in a range such as `[1 TO 5]`. A number that a session's source
  does not tell is unknown, and passes none of them: `errors:0` keeps no
  thread of Codex's, whose transcripts tell of no API error.
- A word alone, looked for in every field of text.

For example:

- `host:codex` keeps Codex's threads; `host:copilot`, Copilot's sessions;
  `host:antigravity`, Antigravity's conversations.
- `model:opus-5.5 AND cost:>2` keeps the sessions where Opus 5.5 answered
  that cost more than $2. A model is named as people write it: `Opus 5.5`,
  `opus-5.5` and `claude-opus-5-5` are the same.
- `tool:github` keeps the sessions that called the GitHub MCP server. A
  tool is named as the page names it, such as `github · create_issue`, or
  as the host does, `mcp__github__create_issue`.
- `(tool:Agent OR subagents:>0) -project:lab` keeps the sessions that
  started subagents, outside the lab project.
- `start:>=2026-12-01` selects sessions starting on or after that local day;
  a bare month selects its whole month. Quote a time of day, as
  `start:>"2026-12-01 12:00"`.
- `duration:>2h` selects sessions longer than two hours. `worktime` and
  `waiting` use the same units. `context:>500k` selects sessions whose
  largest context was above 500,000 tokens; `output` counts turn output.
- `repo:"owner/name"` selects work in that repository. `commits`, `prs` and
  `errors` count commits, pull requests and API errors. `fork:true` selects
  forks, and `id` matches a short or whole session id.
- `file:lib/store.ts` keeps the sessions whose calls touched a file whose
  path, as the panel's **Files** lists it, ends with `lib/store.ts`. A file
  in the session's folder is listed from there; a whole path, or one from
  `~`, names a file outside it. A path matches as written, in its case. `file:edit:lib/store.ts` keeps those that edited it, and
  `read:` and `search:` those that read or searched it.

The field's tooltip lists the fields and what each holds. A query the page
cannot read is marked, with why beside it, and every session shows until it
is fixed. A saved view keeps the filter. The commands take the same query
with `--filter`.

## Compare two ways of working

The field's count of the sessions kept opens the comparison: the sessions
the filter keeps against the others, by what a unit of their work took. The
units are a person's turn, from their prompt to their next with its
subagents' work, and a merged pull request that the group's sessions worked
on. A line for each group says what it holds: its turns, sessions and pull
requests, and the hosts, models and projects of its turns.

Each row is a measure: its median in each group, or the share of turns that
ran subagents, asked the person, had a failed call or made one again with
nothing changed, or of the edited turns those whose checks passed, with its
95% interval
from six units on. Beside them, both groups on one scale from 0: a band for
the interval and a tick for the median, dashed where too few units make no
interval. ≠ marks the measures whose two intervals do not overlap. The sheet
takes the filter in its own field. The groups chose themselves: a difference
says where to look, not why. `compare` answers the same.

## What each pull request took

The count of pull requests merged, in the counts, opens the pull request
sheet: what each of the page's pull requests took, from the requests that
ran on its branch, and what followed its merge. It has three views:

- **Pull requests** lists them by repository: the cost at API prices, as a
  bar split by kind of token; the agent's time; the person's time, waiting
  for the person's answer and then replying; what followed the merge; the
  size. A row opens that pull request's work on the timeline. The last rows
  say what the requests cost on these pull requests, on others and on none.
- **Over time** gives, for each week, the median cost of a merged pull
  request, with its 95% interval, beside the share that lasted. It can also
  give the median cost per 100 changed lines, or all the week's spend, on a
  branch or not, by pull request merged that week, for weeks of 6 merges or
  more. A week's share counts only the pull requests whose 14 days have run:
  a follow-up can come the next day, but a pull request lasts only after its
  days.
- **Two groups** splits the merged pull requests by the filter, which it
  takes in its own field: those that a session it keeps worked on, and
  those that another session worked on; one both worked on is in both.
  Their cost is by pull request or by 100 changed lines, left out where
  their models have no price.

**Table** shows the last two views as tables. A pull request lasted when, 14
days after its merge, no pull request had reverted it or followed it up.
"Not known" means GitHub did not answer all that may have followed it. A
follow-up is a later pull request of its repository that refers to it and
changes one of its files. The panel of a pull request gives the same
figures. [What a pull request took](agent-access.md#what-a-pull-request-took)
says how the requests are placed.

## Search

The search looks in everything, or in the kinds chosen beside it: sessions
(by name, project or id, whole or its start), prompts, agent answers, repositories (by name),
commits, pull requests, releases, each kind of resource, tool calls (by
tool, detail or a file they touched), or any few of them. What it finds is
blue on the timeline and listed in the panel.

Each kind found offers **Show only** and **Hide** for its lanes: its own for
sessions, repositories and resources, their sessions for prompts, answers and
calls, their repositories for commits, pull requests and releases. **Show only
all found** and **Hide all found**, above them, take every kind's lanes at
once. A panel open on one thing offers them for its lane. Show only solos the lanes in their
group, as their **S** would; Hide hides them, as their × would.

A [reference](#references) pasted into the search box, or typed and entered,
opens what it names.

## Markers and views

A marker is a dashed line down the lanes and a numbered flag on the time
axis, with a name and, if you write one, a comment. To make one:

- **Mark**, in the panel, marks what the panel shows: a turn, a call, a
  session, a subagent's prompt, a commit, a pull request, a release or a
  resource.
- **M** marks what the pointer is on in the timeline; where it is on no such
  thing, such as an agent's message, it drops a marker at the pointer's time.

A marker on an element keeps the element's ids, never its place in the page,
so it stays on the element when the page is built again. It sits at the
element's time, rings the element on the timeline, and its flag opens the
element in the panel. A marker whose element is not in the page, such as a
session another build left out, marks its time only, keeps its element, and
says so in its tooltip. A flag centres the view on its marker; **,** and
**.** go to the marker before and after the middle of the view.

**Locations**, at the top, lists the markers: rename one, write its comment,
**Open** its element, or **Go** to a marker of a time only, **Copy** it, or
delete it. **Shift-click** a flag to delete that marker on the timeline;
**Undo** restores the last deleted marker, including its comment and anchor,
for ten seconds after the pointer leaves it; its **×** closes it.
**Copy markers** copies every marker
in view as text, to paste into a prompt, an issue or a chat: each marker's
number, name and time, its element's reference, and its comment. The panel
lists the markers on what it shows under **Markers**, and In view lists those
in view, with the same controls.

Locations also saves the view as it is: its range, the lanes hidden and
soloed, the groups open, the marks the legend hides, the project and the
folds. **1** to **9** bring the first nine views back; **Update** keeps the
view as it is now under the same name. The page remembers markers, their
comments and views, and an export starts from the markers in its range.

## References

A reference names one element for good: it is made of the ids the
transcripts and the forges give, never of a place in the page, so it names
the same element in any page that holds it and outside any page. The panel
copies the reference of what it opens with the copy icon among its buttons,
named for what it copies: the element's own, or its turn's or its session's
where the page holds no id for the element. Where the browser refuses to
copy, the reference shows in a field, selected, to copy by hand. A copied
marker carries its element's reference. A resource has none: no source names
it.

- Paste a reference into the search box to open what it names, or type it
  and press Enter.
- Add `#ref=` and the reference, URL-encoded, to the page's address to open
  it as the page opens.
- Add `#view=FROM..TO` to show a range: days, such as
  `2026-12-02..2026-12-06`, from the first one's midnight to the end of the
  last, or times, such as `2026-12-02T14:00`. Add `mark=` and a reference,
  given again for more, to put a marker on what each names, unless one is
  there already. Join them with `&`:
  `#view=2026-12-02..2026-12-06&mark=REF&mark=REF&ref=REF`.
- Give it to an agent: `coding-agent-timeline show REF` gives the agent what
  it names.

A session's, a turn's and a call's reference take its host's ids, from
`claude:` for a Claude Code session, `codex:` for a Codex thread,
`copilot:` for a Copilot session and `antigravity:` for an Antigravity
conversation:

| Element                | Reference                                 |
| ---------------------- | ----------------------------------------- |
| session                | `claude:SESSION`                          |
| turn                   | `claude:SESSION/PROMPT`                   |
| subagent's prompt      | `claude:SESSION/AGENT/PROMPT`             |
| prompt, by its number  | `claude:SESSION/#N`, `…/AGENT/#N`         |
| call, in a report      | `claude:SESSION/CALL`                     |
| call, in other pages   | `claude:SESSION/@TIME/TOOL`               |
| subagent's call        | the call's, with `/AGENT` after `SESSION` |
| commit, PR and release | its page on GitHub or GitLab              |

- `SESSION` is the session's id, the UUID its transcript is named after; a
  Codex thread's, its rollout's; a Copilot session's or an Antigravity
  conversation's, its folder's. The short id the page shows names it too.
- `PROMPT` is the `uuid` of the prompt's record in the transcript; in a
  Codex thread, the message's id, else its place in the thread, such as
  `o25`; in a Copilot session, its interaction's id; in an Antigravity
  conversation, its step, such as `s0`.
- `AGENT` is the subagent's id, the name of its transcript, such as
  `agent-a1b2c3`; a Codex subagent's, its thread's id; a Copilot
  subagent's, the id Copilot gives it; an Antigravity subagent's, its
  conversation's id.
- `CALL` is the call's `tool_use` id, such as `toolu_01AbC`, or a Codex
  call's `call_id`; the item's id of a call Codex's exec tool made itself;
  the place in the thread of a web search; a Copilot call's `toolCallId`.
  An Antigravity call's is the step that made it and its place there, such
  as `s8.1`. A subagent's starts with the first 8 characters of its id and
  a dot. A report holds each call's id; other pages do not, and name a call
  by its time and tool.
- `TIME` is when the call started, the timestamp of the record that holds
  its `tool_use`, in UTC to the second, its fraction dropped:
  `2026-11-02T09:00:20Z`.
- `TOOL` is the tool's name, or an MCP tool's own name: the part after the
  last `__` of `mcp__SERVER__NAME`. A character other than a letter, a digit,
  `_`, `.` and `-` is written `%` and the two hex digits of each of its UTF-8
  bytes. `#N` follows it for the N-th call of a tool of that name its agent
  started in that second, in the order they started, those at the same instant in the
  order the transcript records them: `@2026-11-02T09:00:20Z/Bash#2`. The
  first has no `#N`.

A turn, a subagent's prompt or a call that a page holds no id for shows its
turn's or its session's reference, and says so. So does a call at the very
start of an export's range: the export cut there what started before it.

## Align

**Align** lays what is in view from its own start, a row each, on a ruler of
time elapsed: the sessions, the turns, the repositories (from their first
activity) or each kind of resource (from its making), chosen at its top left,
by start or longest first. It compares how long like work took. It has its own
zoom and scroll, so the timeline's range, counts and export stay as they were;
point at anything for what it is, click to open it in the panel. A line follows
the pointer across the plot, labelled with elapsed time from the aligned start;
negative times are before that start. The label does not change the event's
source time. **Related lanes** shows linked repository or resource activity
under each session, or linked sessions under a repository or resource. It
keeps the subject's start as the anchor, so related events can be before it;
hidden lanes stay hidden, and the tooltip names a folded group or activity
outside the visible time range. These rows do not change counts or exports.
**Align** or Esc leaves.

**Along tokens** or **Along cost** lays sessions and turns along their model
requests instead of their time: each row starts at 0, and a mark sits where
the row's requests made before it add up to. Between two requests the place
does not move, so a call is only as wide as the requests made while it ran.
A session counts its subagents' requests, and a turn the requests of the
subagents it started; pointing at a row's name gives their part. A request
with no known price counts $0 along cost, and the row says how many there
are. The order then puts the most tokens or the costliest first. It compares
what like work consumed, and what each had done after the same amount.

## Replay

**Replay**, beside the range, shows what is in view as it happened, in place
of the timeline: the sessions and their subagents at work, the resources their
calls go to, such as Pharo images, the calls that run, and what was just said.
The counts and the legend give it their room. It is the picture of the
[film](#save-it-as-a-film).

![The replay of a morning, stopped at 10:30: three sessions and two subagents with the call each one runs, the commits made so far, what was just said, and the whole range below with the place in it.](replay.png)

- The button opens it at the start of the range. Point at the timeline and
  press P to open it at that moment.
- **Play** goes on from there to the end of the range. Waits are cut short, as
  in the film.
- Move the range, or change the filters, the projects or the lanes shown, and
  the replay follows, at the same time. The legend's marks are the
  timeline's: the replay shows every call.
- A session is in the picture while it works, and for an hour after. So is a
  resource while it is used. A subagent leaves once it is done, and its
  session counts it. A resource sits beside the sessions that call it.
- The picture takes all its room. Its cards shrink to fit, down to half their
  size. Past that, the picture scrolls between its header and its captions.
- **Film…** saves what it shows as a film.
- It stops at the end of the range. To watch the work as it happens, open the
  [live page](live-page.md): it is a page of its own.

**Replay**, P or Esc leaves.

## Order

**Order** sorts each group's lanes:

- repositories by first activity (the default), last activity, activity in
  view, or name;
- resources, such as images, by creation (the default), newest first, last
  use, calls in view, or name;
- sessions by start (the default), newest first, last activity, calls in view,
  cost, project, or title. A session's branches stay under it, sorted the same
  way.

Drag a lane by its lane header to move it by hand: a group by its group
header among the groups, a repository or a resource within its group, a
session among the sessions branching from the same one, its branches moving
with it. A lane moved by hand
keeps its place on top of the sort. Picking a sort, or **Put back** in the
menu, returns that group's lanes to the sort. **Default order** resets
everything. The page remembers all of it.

Point at a lane header and click its × to hide the lane; **Hidden** brings it
back.

## Export a view

**Export** saves what the view shows as a page of its own, to send or to
host anywhere static. It is the same page, with every control, holding only
the data in range on the lanes shown. Other projects, hidden lanes, and
anything before or after the range are not in the file, so no one can read
them from it. Folded groups are kept, and so are subagent calls and
notifications, which the legend only draws or hides. The export opens on the
same range, panel, search, search scope, legend, lane order and subagents'
rows.

Times in it count from the range's start, and what crosses its edges is cut
there: a pull request merged after the range is open in the export.

The markers in range go with it, with their comments unless **Comments** is
unticked. A marker stays on its element where the export holds the element;
on one the export leaves out, it marks its time only, and the export does not
name the element.

Before saving, the dialog counts what the export holds and can leave out
prompt text, agent answers, session titles, branch names, commit messages and
pull request titles, call details with the files the calls touched, failure
messages, the search text and the markers' comments. The
names of projects, repositories and resources, release tags and commit hashes
always stay. It also lists the plugins: one left out takes its kinds and resources
out of the file, and its calls show as the base's kinds, their details and
failure messages kept unless left out too. **Preview** shows the file as
someone opening it would. Save from a browser such as Chrome or Safari.

**Copy a link** shares the same export without a file: it copies a link that
anyone can open in a browser, with no account. Send it as you would send the
file, since whoever has the link can read what it opens.

- The page blanks the export first, as a report is: the keys and tokens, the
  emails, your name and your machine's. Tick **Your name, in a link and a
  film** to keep your name and login, when you want to be named as the
  author; the film then says "Your name is kept". A saved export does
  not know your name, so a link made from one blanks only the keys, tokens and
  emails. No pattern catches every secret, so leave out the parts you do not
  want to show.
- It then encrypts the export, and sends it to the service the box names. The
  key is in the link, after the `#`, and the browser does not send that part
  to the service.
- The link works for 90 days. **Links shared**, under the buttons, lists the
  links made in this browser: **Stop** has the service delete what one opens.
- A link holds up to 10 MB, compressed: a day, a week or a session's report.
  For more, save the file.

`share` in [config.json](building-the-page.md#configjson) names another
service, or takes the button away.

### Change before sharing

**Change…**, among the panel's buttons, changes one item in what you share:
the export, its film and its link. The page itself keeps showing the item as
it is, and says what was changed under its buttons.

- Of a turn, it replaces the prompt, a message or the answer, or leaves any of
  them out. Edit the text in place to replace a passage.
- Of a session, it replaces the title or leaves it out.
- A commit, a pull request or a release can be left out whole. A commit's
  subject and a pull request's title can be replaced.

Under the texts, **Elsewhere too** lists the words you changed. Those ticked
are changed wherever else the export writes them, such as in another turn, a
call's command or a marker's name. It ticks for you what looks like a name, an
address, a number or a phrase; a common word, such as "the" for "this", is not
ticked. A text you leave out or replace whole, of two words or more, is
changed too where it is quoted whole, such as in a title or a command; a
turn's text, not in other turns. A marker on an item you change, or that quotes a text the
export leaves out, is named as a marker of its own.

The Export box lists what was changed, with **Undo** for each item. The page
keeps the changes in the browser, by the items' references, as it keeps
markers: a page built again keeps them. Where a change no longer finds its
text, the panel says so.

An agent makes the same changes with
[`page --changes`](agent-access.md#page).

### Save it as a film

**Film…**, in the replay or in the Export dialog, plays what is in view as a
film: the sessions and their subagents at work, what each one calls, the
resources the calls go to, such as Pharo images, and the commits and pull
requests the sessions made. What was said comes as captions, as many as there
is time to read. The film holds only what the export holds, blanked as a link
is: a part left out in the dialog is not in the film either.

The page shows the picture as the [replay](#replay) does: as large as its
room, with every card on it at that time, and the last commits and pull
requests, as many as fit. A video has one size: it leaves out the sessions and
resources that rested the longest, and says how many.

- **Length** makes the film last as long as you choose. By default it takes
  the time needed to read the captions, and 3 minutes at most.
- **Transcript**, under the picture, lists all that the film tells, each call
  whole, and a time there moves the film to it.
- **Save as a page** saves the export, which opens on its film. **Copy a link**
  shares it the same way.
- **Save as a video** saves an MP4 file in the page's theme. Its times are in
  UTC and its dates in English, so that it does not tell where it was made.

Open a page that someone sent you with
[`open`](reports.md#opening-one): it runs nothing of theirs.
Opened directly, their page can read what your browser keeps for local files,
such as your links.

A session's report opens on its session, and its export is the report to
send, with the markers in its range. A report built again for the same
session keeps the markers made on it. That export starts with what holds nothing private: the calls, their
tools, times, details and failures. Prompt text, agent answers, the session's
title, branch names and each call's arguments and answer start left out, and
the dialog says, before anything is ticked, that the report is for the
maintainers it is sent to, never for a public issue, a gist or a paste
service. It also counts the strings the report command blanked in what the
file holds.

The panel of a report also says what the machine runs: the system, the
processor and the agent's version, and what the tools that ran in the session
say of it, each under its name, such as their versions and logs. Facts are
always in the export; logs, which can print the user's data, are a part that
starts left out.
