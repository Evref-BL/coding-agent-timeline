// The replay of what is in view, in place of the timeline: the sessions and
// subagents at work, joined to the resources they use, with the calls that
// run. It is the film's picture, of what is in view as the panel takes it,
// and it plays on from the time it opens at. It follows the range and the
// filters, at the time it shows; the legend's marks are the timeline's.
// Where the data grows with the present and the range ends after it was
// built, it follows the present: once at its end, it keeps up with what comes.

import { untracked } from "@preact/signals";
import { UNCHANGED } from "../changes.ts";
import { env } from "../environment.ts";
import { useCallback, useLayoutEffect, useMemo, useRef } from "preact/hooks";
import { D, T0 } from "../data.ts";
import { $ } from "../dom.ts";
import { ALL_PLUGINS, KEEP_ALL, makeExport } from "../export.ts";
import { filmOf, storyOf } from "../film.ts";
import { closeReplay, replayShown, showReplay, type Opening } from "../replay.ts";
import { coloursOf, type Look } from "../picture.ts";
import { closeAlign } from "../align.ts";
import { colorsRead, settled, state, view } from "../state.ts";
import { openFilm, Player, titleOf } from "./film.tsx";
import { render } from "./render.ts";

/** When the data was built, in seconds since 1970; never, where it does not say. */
const built = D.built ? Date.parse(D.built) / 1000 : Infinity;
/** Whether a range that ends at `end`, in seconds from the page's start, follows the present. */
const following = (end: number) => env.live && T0 + end >= built;

/** Shows the replay at `time`, in seconds from the page's start; else, where
 * it follows the present, at the end of what is in view, playing; else at
 * its start. */
export function openReplay(time?: number) {
  closeAlign();
  const follows = time === undefined && following(view.b);
  showReplay({
    at: (T0 + (time ?? (follows ? view.b : view.a))) * 1000,
    playing: follows,
    speed: 1,
    live: follows,
    focus: PLAY,
    scroll: 0,
  });
}
/** Gives the timeline its place back, and the focus the button, where the replay had it. */
export function leaveReplay() {
  const inside = $("replay").contains(env.active());
  closeReplay();
  if (inside) $("replayBtn").focus();
}
export const toggleReplay = (time?: number) => (replayShown.value === null ? openReplay(time) : leaveReplay());

/** The replay's controls that can have the focus, the first the one it opens on. */
const CONTROLS = ["[data-a=play]", "[data-a=film]", "[type=range]", "select", ".parts"];
const PLAY = CONTROLS[0];
/** Which of them has the focus, if one does. */
function focused(): string | null {
  const active = env.active();
  return active && $("replay").contains(active) ? (CONTROLS.find((control) => active.matches(control)) ?? null) : null;
}

/** Where the replay is, as its player tells it. */
const now = { at: 0, playing: false, speed: 1, live: false };

/** What a core that replaces this one takes over: null where the replay is closed. */
export interface CarriedReplay {
  at: number;
  playing: boolean;
  speed: number;
  live: boolean;
  /** When this core's data was built, in milliseconds since 1970. */
  built: number;
  focus: string | null;
  scroll: number;
}
const where = (): CarriedReplay => ({
  ...now,
  built: built * 1000,
  focus: focused(),
  scroll: env.query<HTMLElement>("#replay .parts")?.scrollTop ?? 0,
});
/** Where it was as the core last put away what it had open, which comes before it hands over. */
let left: CarriedReplay | null = null;
export function carryReplay(): CarriedReplay | null {
  return replayShown.peek() === null ? left : where();
}
/** Opens the replay as the core before had it. One that was live goes on
 * from when that core's data was built, at the latest: what came since is
 * seen to happen. */
export function resumeReplay(carried: CarriedReplay) {
  const { at, playing, speed, live, built: before, focus, scroll } = carried;
  showReplay({ at: live && Number.isFinite(before) ? Math.min(at, before) : at, playing, speed, live, focus, scroll });
}

function ReplayView() {
  const opening = replayShown.value;
  useLayoutEffect(() => {
    $("replayBtn").setAttribute("aria-pressed", String(opening !== null));
    $("replay").hidden = opening === null;
    // The counts and the legend are the timeline's: the replay takes their room.
    env.rootClass("replaying", opening !== null);
    // The replay takes the timeline's place, and the focus with it; the
    // replay of new data, the focus and the scroll the one before had. The
    // picture has painted its parts, as tall as they are, before.
    if (opening?.focus) env.query<HTMLElement>(`#replay ${opening.focus}`)?.focus();
    const parts = opening?.scroll ? env.query<HTMLElement>("#replay .parts") : null;
    if (parts) parts.scrollTop = opening!.scroll;
  }, [opening]);
  return opening && <Replay key={opening.id} opening={opening} />;
}

function Replay({ opening }: { opening: Opening }) {
  // What is in view: the range as it settled, and what the filters show.
  const range = settled.value,
    { project, filter, hiddenLanes, solo, soloSafe } = state;
  const follows = following(range.b);
  const { film, title } = useMemo(
    () => inView(follows, range, project, filter, hiddenLanes, solo, soloSafe),
    [follows, range, project, filter, hiddenLanes, solo, soloSafe],
  );
  const page = colorsRead.value;
  const look: Look = useMemo(() => ({ title, colours: coloursOf(page) }), [title, page]);
  const timeRef = useRef(opening.at);
  const at = useCallback(() => timeRef.current, []);
  const show = useCallback((time: number) => (now.at = timeRef.current = time), []);
  const told = useCallback((playing: boolean, speed: number, live: boolean) => {
    Object.assign(now, { playing, speed, live });
  }, []);
  useLayoutEffect(() => {
    now.at = opening.at;
  }, [opening]);
  return (
    <Player
      film={film}
      look={look}
      label="The replay of what is in view: who works, with what, and the calls that run"
      said
      at={at}
      onAt={show}
      onState={told}
      playing={opening.playing}
      speed={opening.speed}
      live={opening.live}
      follows={follows}
    >
      <button
        class="btn"
        data-a="film"
        aria-haspopup="dialog"
        title="Save what is in view as a video or a page, or share it by a link. It holds what Export keeps"
        onClick={(e) => openFilm(makeExport().data, e.currentTarget, false, timeRef.current)}
      >
        Film…
      </button>
    </Player>
  );
}

/** The film of what is in view, which these say, and its title: at its
 * natural pace where it follows the present, so that what comes takes the
 * time it takes. */
function inView(follows: boolean, ..._shown: unknown[]) {
  return untracked(() => {
    // The page as it is: the changes made to share it are not its own.
    const { data } = makeExport(KEEP_ALL, ALL_PLUGINS, false, UNCHANGED);
    // From the range's start to its end, where nothing happens too.
    const story = storyOf(data),
      [from, to] = data.span.map((t: number) => (data.t0 + t) * 1000);
    return {
      film: filmOf({ ...story, from: Math.min(story.from, from), to: Math.max(story.to, to) }, undefined, follows),
      title: titleOf(data),
    };
  });
}

/** Puts the replay in its place, shown while it is open. */
export function mountReplay() {
  render(<ReplayView />, $("replay"));
  $("replayBtn").onclick = () => toggleReplay();
}
// A surface taken out takes the replay away, and stops it playing. New
// data puts it away too, and the core that shows it opens it again.
env.onLeave(() => {
  left = replayShown.peek() === null ? null : where();
  closeReplay();
});
