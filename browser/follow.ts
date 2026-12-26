// The script of the timeline that follows: the timeline of what the server built, shown again
// each time it builds anew. A range that reaches the present keeps it in
// view; a range moved back in time stays where it was put.

import { mountTimeline, type Timeline, type TimelineView } from "./index.ts";

interface FollowAnswer {
  version: number;
  since: number | null;
  session: string | null;
  data: unknown;
  whole: boolean;
  problem: string | null;
}

const keyOf = () => new URLSearchParams(location.hash.slice(1)).get("key") ?? "";
const key = keyOf();
// The address of another run, pasted where the page of an earlier one
// shows, changes only what follows its #: the browser loads nothing. The
// page loads again, with its key.
addEventListener("hashchange", () => {
  if (keyOf() !== key) location.reload();
});
const status = document.getElementById("status")!,
  host = document.getElementById("timeline")!;
let timeline: Timeline | null = null,
  shown = -1,
  // When the data shown was built, when the range last followed the present,
  // and where it ended when it was last moved, by the person or to follow, in
  // seconds since 1970.
  built = 0,
  followed = 0,
  end = 0,
  following = true,
  loading: Promise<void> = Promise.resolve(),
  // What the page says: how it stands, why the last build failed, and what
  // keeps it from the server.
  note = "",
  problem: string | null = null,
  trouble: string | null = null,
  // Whether the person holds the timeline or has something open on it, as a
  // range being typed, and the version that waits until they are done.
  pressed = false,
  busy = false,
  waiting: FollowAnswer | null = null;

/** A session that wrote nothing for as long, in seconds, is shown to its end. */
const ENDED = 900;
const clock = new Intl.DateTimeFormat(undefined, { timeStyle: "medium" }),
  day = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });

/** Whether the person is in one of the range's fields. */
const fillsRange = () => !!host.firstElementChild?.shadowRoot?.activeElement?.matches("#from, #to");

function render() {
  const parts: (string | Node)[] = [trouble ?? note];
  if (waiting && busy && !trouble)
    parts.push(
      fillsRange()
        ? "Newer data shows once you leave the range's field."
        : "Newer data shows once you close what is open.",
    );
  if (timeline && !following) {
    const button = document.createElement("button");
    button.textContent = "Follow the present";
    button.onclick = () => {
      following = true;
      follow();
      render();
    };
    parts.push(button);
  }
  if (problem) parts.push(`The last build failed: ${problem}`);
  status.replaceChildren(...parts);
}

/** Keeps the present in the range: a range that reaches past it stays where
 * the person put it, and one it has passed moves on to end at it, as long
 * as it was. */
function follow() {
  if (!timeline) return;
  const view = timeline.getView(),
    now = Date.now() / 1000;
  if (view.to < now) timeline.setView({ ...view, from: now - (view.to - view.from), to: now });
  followed = now;
  end = timeline.getView().to;
}

// A range that ends before the present, as the person moved it, stays; one
// whose end they left, which time alone passes, follows as it did. So does
// one whose end a zoom or a drag moves no further back than where the range
// last followed the present, which is up to some seconds ago. An end on a
// whole minute is one they set, in a field or on the strip: it is before the
// present or it is not. The timeline tells of a range a moment after it
// rests: the range is read again before it is moved, so as not to undo a move
// it has not told of yet.
const onView = (view: TimelineView) => {
  // The same end, but for what is lost as it is told from another start.
  if (Math.abs(view.to - end) < 0.001) return;
  const was = following;
  end = view.to;
  const set = Math.abs(end - Math.round(end / 60) * 60) < 0.001;
  following = end >= (following && !set ? followed - 1 : Date.now() / 1000);
  if (was !== following) render();
};
const stillFollowing = () => {
  if (timeline) onView(timeline.getView());
  return following;
};

// A version that comes while the person drags waits until they let go, and
// until the timeline has said where they left the range.
host.addEventListener("pointerdown", () => (pressed = true), true);
const release = () => {
  if (!pressed) return;
  pressed = false;
  setTimeout(() => {
    const got = waiting;
    if (!got || pressed) return;
    waiting = null;
    show(got);
  });
};
// A version that comes while something is open waits until it closes: new
// data would close it.
const onBusy = (now: boolean) => {
  busy = now;
  const got = waiting;
  if (busy || !got) return render();
  waiting = null;
  show(got);
};
addEventListener("pointerup", release);
addEventListener("pointercancel", release);

/** Loads what the server built; false where it refuses the key. */
async function load(): Promise<boolean> {
  let got: FollowAnswer;
  try {
    const response = await fetch("data", { headers: { authorization: `Bearer ${key}` }, cache: "no-store" });
    if (!response.ok) {
      note = await response.text();
      render();
      return response.status !== 403;
    }
    got = (await response.json()) as FollowAnswer;
  } catch {
    trouble = "The server does not answer.";
    render();
    return true;
  }
  show(got);
  return true;
}

function show(got: FollowAnswer) {
  if (got.version === shown) return;
  if (pressed || busy) {
    waiting = got;
    return render();
  }
  shown = got.version;
  problem = got.problem;
  const since = got.since === null ? "" : ` since ${day.format(got.since * 1000)}`;
  if (!got.data) {
    if (!timeline)
      note = got.whole ? `No session${since} yet: the page shows each as it starts.` : `Reading the sessions${since}…`;
    return render();
  }
  built = Date.now() / 1000;
  try {
    if (!timeline) {
      timeline = mountTimeline(host, { data: got.data, onView, onBusy });
      // From the time asked for, to now; and of one session, from its start,
      // to now or to its end where it ended a while ago.
      const now = Date.now() / 1000;
      following = true;
      followed = now;
      if (got.since !== null) timeline.setView({ from: Math.min(got.since, now - 3600), to: now, ref: null });
      else {
        const { t0, sessions } = got.data as { t0: number; sessions: { a: number; b: number }[] };
        const last = t0 + Math.max(...sessions.map((s) => s.b)) + 60;
        following = last >= now - ENDED;
        timeline.setView({
          from: t0 + Math.min(...sessions.map((s) => s.a)) - 60,
          to: following ? now : last,
          ref: got.session,
        });
      }
      end = timeline.getView().to;
    } else {
      stillFollowing();
      timeline.replaceData(got.data);
    }
  } catch (e) {
    problem = e instanceof Error ? e.message : String(e);
  }
  if (following) follow();
  note = `Updated at ${clock.format(built * 1000)}.${got.whole ? "" : ` Reading the other sessions${since}…`}`;
  render();
}

// The range moves with the present between updates too, unless something
// open shows what is in it.
setInterval(() => !pressed && !busy && stillFollowing() && follow(), 5000);

// Each version the server tells of is loaded, one after the other, once it
// takes the key.
void load().then((taken) => {
  if (!taken) return;
  const events = new EventSource(`events?key=${encodeURIComponent(key)}`);
  events.onmessage = (event) => {
    if (Number(event.data) !== shown) loading = loading.then(load).then(() => {});
  };
  // The browser connects again by itself while it can: until a server
  // answers that does not take the key.
  events.onerror = () => {
    trouble =
      events.readyState === EventSource.CLOSED
        ? "The server stopped: start coding-agent-timeline page --follow again, and open the address it prints."
        : "The server does not answer: if coding-agent-timeline page --follow stopped, start it again and open the address it prints.";
    render();
  };
  events.onopen = () => {
    trouble = null;
    render();
  };
});
