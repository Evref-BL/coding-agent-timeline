# The live page

The live page shows what the coding agents of this machine do now: which
sessions and subagents work, what each one runs, what they use, and who sends
what to whom. It shows the present only. For the past, use the
[timeline](reading-the-page.md), or [ask about it](investigating.md).

```sh
coding-agent-timeline live                  # prints the address to open
coding-agent-timeline live --plugin pharo   # with the Pharo images in use
```

Open the address in a browser. The page is there until you stop the command
with Ctrl+C.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="live-page-dark.png">
  <img src="live-page.png" alt="Nine sessions in three projects, on two sides of a column with You and four databases. Lines join the sessions to the databases they use. A prompt goes from You to a session, and a call from a session to a database. The latest calls are listed below.">
</picture>

## The picture

- **Each session is a card**, with those of its project. The card shows its
  name, its host, the call that runs and for how long, and what was said
  last. Its subagents are lines in the card.
- **You and the resources are in the middle.** A line joins a resource to each
  session that used it. The line is blue while a call runs there. Two
  resources of the same name show the project that uses them.
- **A message is seen to go**: a prompt from you to a session, a call from an
  agent to a resource and its answer back, and a message from one agent to
  another. If your system asks for less motion, the message shows without
  moving.
- **The dot says what an agent does.** Blue: it works. Orange: it waits for
  your answer. Grey: it rests, or what it does is not known.
- **What is quiet steps back.** A session at rest for a minute takes one line,
  and a project where all is quiet goes after the others. A session leaves the
  page after 20 minutes at rest, and a subagent after two minutes. A session
  comes back when it works again.
- **A session that waits for your answer stays** for a day, even if you open
  the page later.
- **The resources in use come first.** Other resources that run show below
  them while there is room. The last line counts the rest.

## How many sessions fit

The page fits everything in its window. With many sessions, the cards first
say less, then take one line each.

| Window               | All fit     | With every detail |
| -------------------- | ----------- | ----------------- |
| 1440 × 900           | 36 sessions | 20 sessions       |
| 1920 × 1080          | 72 sessions | 36 sessions       |
| 390 × 800, a phone's | 5 sessions  | 2 sessions        |

This counts sessions at work, four in each project, every second one with a
subagent, and five resources. With more sessions than that, the picture
scrolls. A test checks these numbers.

## The latest calls

The table under the picture lists the latest calls, the newest first: when,
by which agent, what, on which resource, and how long it took. A call that
runs shows its time so far. A failed call shows in red, with the reason where
the host gives one.

With the Pharo plugin, a call through `image_call` or `tool_call` shows the
tool that ran.
Point at the tool to see its name in the transcript. The resource column
shows the image named in the call. When PLexus reports the same call, the
image becomes a button that selects it. The call stays in one row.

## Look at one session or resource

Click a session or a resource. The page then keeps only what touches it. The
address of the page changes too, so a reload keeps your choice. **Show all**
or Esc goes back.

**Open in the timeline** opens the session you chose in the timeline, on the
same server. That page grows with the session, as
[`page --follow`](reading-the-page.md#a-timeline-that-grows) does.

## What it knows, and when

The page reads the transcripts that the hosts write. It looks once a second,
and reads only what was added.

- **It shows a line within two seconds** after the host writes it. A host
  writes a call when the model has finished asking for it, and words when they
  are complete.
- **It follows Claude Code and Codex.** The transcripts of Copilot and
  Antigravity can only be read again from the start, so their sessions do not
  show here. `page --follow` shows them.
- **Resources come from plugins.** Without a plugin, the page shows sessions
  and calls only. A plugin can also know a call before the transcript does.
  With `--plugin pharo`, PLexus tells which images run and which calls they
  answer. A plugin that is slow holds up nothing else. If it says nothing for
  ten seconds, its resources leave the page until it answers. Install PLexus
  beside the timeline:

  ```sh
  npm install --global @evref-bl/coding-agent-timeline @evref-bl/plexus
  ```

- **It never guesses.** When a host does not write that something ended, the
  page says so. A call without an answer, in a turn that is over, shows
  **end not known**. An agent that writes nothing for ten minutes, or for one
  hour while a call runs, shows **not known if it works**: its host may have
  been stopped. It leaves the page 20 minutes after that. When two calls run at
  once and nothing says which resource each one uses, the page shows none.
- **It opens on the last part of each transcript**, two megabytes of it. What
  happened before that is in the timeline.
- **One agent shows its last words only.** If it writes two messages between
  two looks, you see the second one.

Without `--plugin`, the page takes the plugins that the folder's `config.json`
names. `--port` serves it on another port than 4342, and `--port 0` on any
free one.

## Leave it open

The server can run for days. It forgets what left the page, so its memory
stays level. When no page has looked for half a minute, it stops reading.
A page in a hidden tab lets go of the server after a minute, and takes it up
again when you look.

The page connects again by itself after the server started again or the
machine slept. Until then, it says that it is not connected and shows what it
last knew. For this, the address stays the same each time the command starts:
the port, and the key, which is kept in the `live.key` file of the cache
folder. Delete that file to get a new key.

## Who can open it

The page is served on `127.0.0.1` only. It shows parts of your prompts, so the
server sends them only to a page opened at the address the command printed,
which holds the key.
