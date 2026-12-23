# Changelog

What changed for users. The
[releases](https://github.com/Evref-BL/coding-agent-timeline/releases) say
what changed up to 0.12.0.

## Unreleased

- **`live` serves another page.** It now shows what the agents of this machine
  do at this moment: the sessions and subagents at work, the resources they
  use, the messages between them and the latest calls. See
  [the live page](docs/live-page.md).
- **`page --follow --all` is what `live` was**: the timeline of every session,
  built again as the sessions grow. It takes the options that `live` took. See
  [a timeline that grows](docs/reading-the-page.md#a-timeline-that-grows).
- **Replay** takes the place of **Play** and **Moment**. One button plays what
  is in view in the timeline's place, and **Film…** saves it as a video.
- The timeline that grows shows new data without a jolt: the scroll, the
  replay and the tooltip stay as they are.
- A plugin's `now()` can tell the calls that run on a resource, `resourceOf()`
  says which resource a call names, and `RESOURCES` names its types of
  resources for the live page.
