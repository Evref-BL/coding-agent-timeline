# The live page

The live page shows the sessions at work on this machine. It is the
timeline page, built again each time a session writes to its transcript.

```sh
coding-agent-timeline live                         # the sessions of the last 24 hours
coding-agent-timeline live --since 2026-12-18      # the sessions since a day or a time
coding-agent-timeline live --plugin pharo --depth  # with Pharo's images and each call's arguments
```

The command prints an address, such as `http://127.0.0.1:4342/#key=…`. Open
it in a browser, also in a tab that shows the page of an earlier run. The
page is there until you stop the command with Ctrl+C.

- **It follows the present.** The present stays in the range: a range that
  ends now moves on as time goes, and one that reaches past now stays where
  you put it until now reaches its end.
- **Move back in time** and the range stays where you put it.
  **Follow the present** brings it back.
- **New data shows without a jolt.** What you see stays as it is until the
  new data is drawn: where you scrolled, the replay playing, the tip under
  the mouse.
- **Replay shows the present.** It opens at the end of the range and plays.
  Its time says Live while it keeps up with what comes, and newer data does
  not close it. Move it back in time and it plays on from there.
- **What you open stays open.** While a dialog, Align or the film is open,
  the page shows newer data once you close it.
- **The sessions at work come first.** The command reads them as it starts,
  before the page opens, then the other sessions of the range.
- **A session at work shows within seconds.** The page is built again a moment
  after a transcript changes, at most every five seconds. Each build reads
  only what a Claude Code transcript added since the build before. A Codex
  thread is read again whole each time, so a very long one takes longer.
- **Plugins show what runs now.** With `--plugin pharo`, the page shows the
  images that run now, in the project of the sessions that used them. While
  the page is open, it asks PLexus every two seconds: PLexus knows that an
  image runs before the transcript says it. Install PLexus beside the
  timeline for this:

  ```sh
  npm install --global @evref-bl/coding-agent-timeline @evref-bl/plexus
  ```

  Without PLexus, the page shows the images as the transcripts tell.

The page takes the same `--plugin`, `--depth`, `--no-github` and `--records`
options as the timeline. Without `--plugin`, it builds in the plugins that the
folder's `config.json` names, as the timeline does. `--port` serves it on another port; `--port 0`
takes any free port.

## Who can open it

The page is served on `127.0.0.1` only. Its data holds your prompts, so the
server gives it only to a page opened at the address the command printed,
which holds a key. The key is new each time the command starts.
