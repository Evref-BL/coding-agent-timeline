# Reading the page

![The page, each part named: the header, the counts, the legend, the range strip, the timeline with its time axis, a group header, a group, a lane, a lane header and a row, and the panel with a section and a fact](page-parts.png)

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
- [**panel**](#the-panel): right of the timeline: what is in view, or what
  is open in it, such as a turn, a call, a session or what a search found.
- [**section**](#the-panel): a part of the panel under a heading that folds it,
  such as Agent work.
- [**fact**](#the-panel): a label and its value, such as Model requests.

## The header

The header holds the title, the line that counts all the data, and the
controls: the range, the zoom, the rows' height, the project, the search, and
the buttons the sections below detail, such as **Locations**, **Align**,
**Order** and **Export view**. The button beside ‹ › folds it, and the
counts, the legend and the range strip under it, into its title line. The
page remembers it.

## The lanes

Each session is a lane: ▼ marks a prompt, a tick under it each message the
agent wrote, taller for its answer, and the thin rows below are the tool calls
it led to, one row per kind, as wide as the call took. A red line
under a call marks a failure. A dashed line across the lane marks where the
agent's context was compacted, and a red ring on the prompt row a request to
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
repository's commits, pull requests and releases. The lane header's tooltip
gives the figures.

Drag a session's lane header by its lower edge, or ⌥-scroll over it, to make
that session's rows taller or shorter; double-click the edge to give it the
others' size again. Right-click a lane header to give its lane a colour: a
strip on the lane header and a faint band across the lane. The page remembers heights and colours, and
an export starts from them.

Point at a call to outline it in every lane that shows it: its session's or
subagent's row, and the lane of each resource it was tied to, which lights
up; where the resources share one lane, the call's resource is named at it.
The call open in the panel stays outlined in all of them.

## Moving through time

Drag or scroll sideways to move, ⌘-scroll or pinch to zoom, ⌥-scroll for
taller rows, and drag across the range strip to pick a range. **Z** and **⇧Z**,
or ↶ and ↷ beside + and −, go back and forth through the ranges you looked at.
A line follows the pointer down every lane, with its time on the time axis,
to read what happened at the same moment elsewhere. **?** lists every key and
gesture.

## The legend

The legend above the timeline puts each mark with what it belongs to: a
session's lane, its calls, the repositories, each plugin's resources. Click a
mark to hide it on the timeline, a group's name to hide all of its marks, and
again to show them; the counts stay as they are. **Context**, off until
clicked, adds a row under each session's calls: the size of its context turn
by turn, on one scale for every session, dropping where it was compacted. A kind of call hidden gives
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

What a click or a search lights stays lit while you move around: the failed
calls outlined, what is open in the panel, the search's matches. **Clear**,
beside the search, or Esc takes them all off; its tooltip names what it will
clear.

Each selection is a step in the browser's history: its back and forward, or
‹ and › beside the title, go back to what you selected before and forth
again, clearing included. What they go to comes into view if it is out of it,
and a reload keeps the selection.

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

Click a prompt to see its turn: the agent's messages, its answer, what it
wrote after its last call, the subagents it told, and the calls, tokens, time
in tools, resources, commits and pull requests the turn led to. Click a
message or the answer to mark it on the timeline, and a subagent to open what
it was told. A turn lasts until the subagents it
started have answered. **← Previous** and **Next →** go through every turn of
the session, whatever started it: your prompt, a notification, another
session's message; **← Prompt** and **Prompt →** through your prompts only.
The arrow keys do the same, with ⇧ for your prompts. A compaction or an API
error opens the turn it came in. Click anything else, a call, a commit, a pull request, a
release, a session's name or a resource's, to open it in the panel: what the
timeline knows of it, a session's work among it, a link to it on GitHub or GitLab, its turn, and ← → to
the one before and after it. A release lights the commits written and the
pull requests merged since the one before it; a commit or a merged pull
request lights the release it went out in, and names it. A session lists its
subagents, and the call that started a subagent names it. In a session's report, a call's panel also shows
its arguments and its answer.

The page of all sessions keeps a summary of each call: a command's first line,
a file's name, with … where it is cut. A call's panel and a session's give the
command that makes the session's report, with a **Copy** button, and so does
the button beside the **S** on a session's lane header. Run it in the page's
folder: it writes the report and opens it.

## Search

The search looks in everything, or in the kinds chosen beside it: sessions
(by name, project or id), prompts, agent answers, repositories (by name),
commits, pull requests, releases, each kind of resource, tool calls, or any
few of them. What it finds is blue on the timeline and listed in the panel.

Each kind found offers **Show only** and **Hide** for its lanes: its own for
sessions, repositories and resources, their sessions for prompts, answers and
calls, their repositories for commits, pull requests and releases. **Show only
all found** and **Hide all found**, above them, take every kind's lanes at
once. A panel open on one thing offers them for its lane. Show only solos the lanes in their
group, as their **S** would; Hide hides them, as their × would.

## Markers and views

**M** drops a marker where the pointer is on the timeline: a dashed line down
the lanes, and a numbered flag on the time axis that centres the view when
clicked. **,** and **.** go to the marker before and after the middle of the
view.

**Locations**, at the top, renames and deletes markers, and saves the view as
it is: its range, the lanes hidden and soloed, the groups open, the marks the
legend hides, the project and the folds. **1** to **9** bring the first nine
views back; **Update** keeps the view as it is now under the same name. The page
remembers markers and views, and an export starts from the markers in its
range.

## Align

**Align** lays what is in view from its own start, a row each, on a ruler of
time elapsed: the sessions, the turns, the repositories (from their first
activity) or each kind of resource (from its making), chosen at its top left,
by start or longest first. It compares how long like work took. It has its own
zoom and scroll, so the timeline's range, counts and export stay as they were;
point at anything for what it is, click to open it in the panel. **Align** or
Esc leaves.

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

**Export view** saves what the view shows as a page of its own, to send or to
host anywhere static. It is the same page, with every control, holding only
the data in range on the lanes shown. Other projects, hidden lanes, and
anything before or after the range are not in the file, so no one can read
them from it. Folded groups are kept, and so are subagent calls and
notifications, which their toggles only draw or hide. The export opens on the
same range, panel, search, search scope, toggles, lane order and subagents'
rows.

Times in it count from the range's start, and what crosses its edges is cut
there: a pull request merged after the range is open in the export.

Before saving, the dialog counts what the export holds and can leave out
prompt text, agent answers, session titles, branch names, commit messages and
pull request titles, call details, failure messages and the search text. The
names of projects, repositories and resources, release tags and commit hashes
always stay. It also lists the plugins: one left out takes its kinds and resources
out of the file, and its calls show as the base's kinds, their details and
failure messages kept unless left out too. **Preview** shows the file as
someone opening it would. Save from a browser such as Chrome or Safari.

A session's report opens on its session, and its export is the report to
send. That export starts with what holds nothing private: the calls, their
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
