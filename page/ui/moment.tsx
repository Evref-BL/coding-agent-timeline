// The picture of a moment of what is in view, in place of the timeline: the
// sessions and subagents at work, joined to the resources they use, with the
// calls that run. It is the film's picture, of what is in view as the panel
// takes it, and it plays on from the moment. It follows the range and the
// filters, at the time it shows; the legend's marks are the timeline's.

import { untracked } from "@preact/signals";
import { UNCHANGED } from "../changes.ts";
import { env } from "../environment.ts";
import { useCallback, useLayoutEffect, useMemo, useRef } from "preact/hooks";
import { PLUGINS, T0 } from "../data.ts";
import { $ } from "../dom.ts";
import { opens } from "../open.ts";
import { makeExport, type Keep } from "../export.ts";
import { filmOf, storyOf } from "../film.ts";
import { closeMoment, momentAt, showMoment } from "../moment.ts";
import { coloursOf, type Look } from "../picture.ts";
import { closeAlign } from "../align.ts";
import { colorsRead, settled, state, view } from "../state.ts";
import { Player, titleOf } from "./film.tsx";
import { render } from "./render.ts";

/** All that the page shows of what is in view. */
const EVERYTHING: Keep = {
  prompts: true,
  answers: true,
  titles: true,
  branches: true,
  subjects: true,
  details: true,
  fails: true,
  logs: true,
};
const ALL_PLUGINS = Object.fromEntries(PLUGINS.map(([name]) => [name, true]));

opens(momentAt);

/** Shows the picture at `time`, in seconds from the page's start, else at the start of what is in view. */
export function openMoment(time: number = view.a) {
  closeAlign();
  showMoment((T0 + time) * 1000);
}
/** Gives the timeline its place back, and the focus the button, where the picture had it. */
export function leaveMoment() {
  const inside = $("moment").contains(env.active());
  closeMoment();
  if (inside) $("momentBtn").focus();
}
export const toggleMoment = (time?: number) => (momentAt.value === null ? openMoment(time) : leaveMoment());

function MomentView() {
  const at = momentAt.value;
  useLayoutEffect(() => {
    $("momentBtn").setAttribute("aria-pressed", String(at !== null));
    $("moment").hidden = at === null;
    // The picture takes the timeline's place, and the focus with it.
    if (at !== null) env.query<HTMLElement>("#moment .play")?.focus();
  }, [at]);
  return at !== null && <Moment key={at} at={at} />;
}

function Moment({ at }: { at: number }) {
  // What is in view: the range as it settled, and what the filters show.
  const range = settled.value,
    { project, filter, hiddenLanes, solo, soloSafe } = state;
  const { film, title } = useMemo(
    () => inView(range, project, filter, hiddenLanes, solo, soloSafe),
    [range, project, filter, hiddenLanes, solo, soloSafe],
  );
  const page = colorsRead.value;
  const look: Look = useMemo(() => ({ title, colours: coloursOf(page) }), [title, page]);
  const timeRef = useRef(at);
  const now = useCallback(() => timeRef.current, []);
  const show = useCallback((time: number) => (timeRef.current = time), []);
  return (
    <Player
      film={film}
      look={look}
      label="The picture of the moment: who works, with what, and the calls that run"
      said
      at={now}
      onAt={show}
    />
  );
}

/** The film of what is in view, which these say, and its title. */
function inView(..._shown: unknown[]) {
  return untracked(() => {
    // The page as it is: the changes made to share it are not its own.
    const { data } = makeExport(EVERYTHING, ALL_PLUGINS, false, UNCHANGED);
    // From the range's start to its end, where nothing happens too.
    const story = storyOf(data),
      [from, to] = data.span.map((t: number) => (data.t0 + t) * 1000);
    return {
      film: filmOf({ ...story, from: Math.min(story.from, from), to: Math.max(story.to, to) }),
      title: titleOf(data),
    };
  });
}

/** Puts the picture in its place, shown while it is open. */
export function mountMoment() {
  render(<MomentView />, $("moment"));
  $("momentBtn").onclick = () => toggleMoment();
}
// A surface taken out takes the picture away, and stops it playing.
env.onLeave(closeMoment);
