// A film of an export: who worked, what they said, called and made, told in
// a time to watch it. It is made from the export's data alone, so it holds
// what the export holds and nothing else: the texts Export's box leaves out
// are not in its data. Times are in milliseconds since 1970; a position is
// in milliseconds of film.

import type { PageData } from "../lib/data.ts";
import { hostLabel } from "../lib/host-labels.ts";

/** Who works: a session, or a subagent of one. */
export interface Actor {
  name: string;
  /** The session a subagent works for, which comes before it. */
  of?: number;
  /** When a subagent is done: when the call that started it was answered,
   * null while it is not, and undefined where the data does not say. */
  done?: number | null;
  host: string;
  project: string;
}

/** A plugin's resource that a call used, and when it ran. */
export interface Thing {
  name: string;
  /** What its type calls one, such as image. */
  one: string;
  /** When its state changed, in order: before the first, nothing tells it. */
  life: [at: number, state: "running" | "stopped" | "deleted"][];
}

export interface StoryCall {
  actor: number;
  tool: string;
  detail?: string;
  /** All that it was given, where the data holds it and it says more. */
  given?: string;
  answer?: string;
  thing?: number;
  from: number;
  /** When it was answered, if it was by then. */
  to?: number;
  failed?: true;
}

export interface Said {
  at: number;
  /** Whose work it is about. */
  actor: number;
  by: "person" | "agent";
  text: string;
}

export interface Made {
  at: number;
  actor: number;
  what: "commit" | "opened" | "merged";
  text: string;
  /** A commit's short hash, or a pull request's repository and number. */
  where: string;
}

export interface Story {
  from: number;
  to: number;
  actors: Actor[];
  /** The resources the calls used, and what their types are called. */
  things: Thing[];
  kinds: string[];
  /** In the order they were made. */
  calls: StoryCall[];
  /** In the order it was said. */
  said: Said[];
  /** In the order it was made. */
  made: Made[];
  /** Whether it ends at the present, where a call not answered still runs.
   * Elsewhere, such a call was stopped, or its answer is not known. */
  present?: boolean;
}

export const hostName = hostLabel;

/** The kinds of prompt a person sends: typed, a command, a shell command. */
const PERSON = 2;
// A call's integers: start, tenths, kind, session, flags, tool, detail, prompt.
const SIZE = 8;
const FLAG = { subagent: 1, failed: 2, unanswered: 4 };

/** The story of all an export holds. */
export function storyOf(d: PageData): Story {
  const ms = (t: number) => (d.t0 + t) * 1000;
  const actors: Actor[] = [];
  const places = new Map<string, number>();
  /** The actor of a session, or of one of its subagents, by its place in agents. */
  const actorOf = (session: number, agent = -1): number => {
    const key = `${session} ${agent}`;
    const known = places.get(key);
    if (known !== undefined) return known;
    const of = agent === -1 ? undefined : actorOf(session);
    const { title, host = "claude", p } = d.sessions[session];
    const done = of === undefined ? undefined : doneOf(d, agent);
    const place =
      actors.push({
        name: of === undefined ? tidied(title) || "Session" : subagentName(d, agent),
        ...(of === undefined ? {} : { of }),
        ...(done === undefined ? {} : { done }),
        host,
        project: d.projects[p] ?? "",
      }) - 1;
    places.set(key, place);
    return place;
  };

  const said: Said[] = [];
  const say = (at: number, actor: number, by: Said["by"], text: string | undefined) => {
    const words = tidied(text ?? "");
    if (words) said.push({ at, actor, by, text: words });
  };
  type Turn = Pick<PageData["prompts"][number], "t" | "a" | "aa" | "am" | "mx"> & { e?: number };
  /** Says an answer, whose time is that of its last message, else of the turn's end, else of its last work. */
  const answer = ({ t, e, a, aa, am, mx = [] }: Turn, actor: number, worked = 0) => {
    for (const [after = 0, text] of mx) say(ms(t + after), actor, "agent", text);
    // Several messages make an answer, which is whole with the last.
    const last = aa?.at(-1);
    say(
      last !== undefined ? ms(t + last) : e !== undefined ? ms(e) : Math.max(ms(t + (am?.at(-1) ?? 0)), worked),
      actor,
      "agent",
      a,
    );
  };
  for (const prompt of d.prompts) {
    const actor = actorOf(prompt.s);
    if (prompt.k <= PERSON) say(ms(prompt.t), actor, "person", prompt.x);
    answer(prompt, actor);
  }
  // A subagent's turn has no end in the data: its answers are told once its calls are known.
  const asked = (d.agentPrompts ?? []).flatMap((prompt) => {
    const session = d.agents?.[prompt.g]?.[0];
    return session === undefined ? [] : [{ prompt, actor: actorOf(session, prompt.g) }];
  });

  // Each plugin's resources, as one list: a call is tied to one item of a type.
  const things: Thing[] = [];
  const kinds: string[] = [];
  const thingOf = new Map<number, number>();
  for (const plugin of Object.values(d.plugins ?? {}))
    for (const type of plugin.resources) {
      const used = new Map<number, number>();
      for (let i = 0; i < type.calls.length; i += 3) {
        const [call, item] = [type.calls[i], type.calls[i + 1]];
        if (thingOf.has(call)) continue;
        let place = used.get(item);
        if (place === undefined) {
          const { n, r, d: deleted } = type.items[item];
          place = things.push({ name: tidied(n), one: type.one, life: lifeOf(r, deleted, ms) }) - 1;
          used.set(item, place);
        }
        thingOf.set(call, place);
      }
      if (used.size && !kinds.includes(type.name)) kinds.push(type.name);
    }

  // What starts a subagent is given what it is asked, and answered with its last message.
  const calls: StoryCall[] = [];
  for (let i = 0; i * SIZE < d.calls.length; i++) {
    const at = (field: number) => d.calls[i * SIZE + field];
    const from = ms(at(0));
    const flags = at(4);
    const actor = actorOf(at(3), agentOf(d, i));
    const detail = tidied(d.details[at(6)] ?? "");
    const given = givenIn(d.depth?.args[i]);
    const answer = (d.depth?.answers[i] ?? "").trim();
    const thing = thingOf.get(i);
    const known = !(flags & FLAG.unanswered);
    calls.push({
      actor,
      tool: (d.tools[at(5)] ?? "").split(" · ").at(-1) ?? "",
      ...(detail ? { detail } : {}),
      ...(given && tidied(given) !== detail ? { given } : {}),
      ...(known && answer ? { answer } : {}),
      ...(thing === undefined ? {} : { thing }),
      from,
      ...(known ? { to: from + at(1) * 100 } : {}),
      ...(known && flags & FLAG.failed ? { failed: true as const } : {}),
    });
  }

  const turnsOf = byActor(asked);
  const callsOf = byActor(calls);
  for (const { prompt, actor } of asked) {
    const next = Math.min(...turnsOf.get(actor)!.map(({ prompt: { t } }) => (t > prompt.t ? t : Infinity)));
    let worked = 0;
    for (const { from, to = from } of callsOf.get(actor) ?? [])
      if (from >= ms(prompt.t) && from < ms(next)) worked = Math.max(worked, to);
    answer(prompt, actor, worked);
  }

  const made: Made[] = [];
  const make = (at: number | null | undefined, session: number, what: Made["what"], text: string, where: string) => {
    if (at != null) made.push({ at: ms(at), actor: actorOf(session), what, text: tidied(text), where });
  };
  for (const [written, , hash, subject, session, , committed] of d.commits)
    if (session >= 0) make(committed ?? written, session, "commit", subject, hash.slice(0, 7));
  for (const { r, n, x, a, m, s } of d.prs)
    if (s != null && s >= 0) {
      // One opened before the range starts at it: that is no opening.
      if (a > 0) make(a, s, "opened", x, `${r}#${n}`);
      make(m, s, "merged", x, `${r}#${n}`);
    }

  // Each subagent after its session, and nobody who did nothing.
  const works = new Set([...said, ...calls, ...made].map(({ actor }) => actor));
  const order = [...actors.keys()]
    .filter((place) => works.has(place) || [...works].some((other) => actors[other].of === place))
    .sort((a, b) => (actors[a].of ?? a) - (actors[b].of ?? b) || a - b);
  const placeOf = new Map(order.map((place, index) => [place, index]));
  for (const each of [...said, ...calls, ...made]) each.actor = placeOf.get(each.actor)!;

  const inOrder = (a: { at: number }, b: { at: number }) => a.at - b.at;
  said.sort(inOrder);
  made.sort(inOrder);
  calls.sort((a, b) => a.from - b.from);
  const times = [...said, ...made].map(({ at }) => at).concat(calls.flatMap(({ from, to = from }) => [from, to]));
  const start = ms(0);
  return {
    from: times.reduce((a, b) => Math.min(a, b), times.length ? Infinity : start),
    to: times.reduce((a, b) => Math.max(a, b), times.length ? -Infinity : start),
    actors: order.map((place) => {
      const { of, ...actor } = actors[place];
      return of === undefined ? actor : { ...actor, of: placeOf.get(of)! };
    }),
    things,
    kinds,
    calls,
    said,
    made,
  };
}

/** Each actor's, in order. */
function byActor<T extends { actor: number }>(all: readonly T[]): Map<number, T[]> {
  const mine = new Map<number, T[]>();
  for (const each of all) {
    const list = mine.get(each.actor);
    if (list) list.push(each);
    else mine.set(each.actor, [each]);
  }
  return mine;
}

/** When an item ran, stopped and was deleted, from its runs. */
type Item = PageData["plugins"][string]["resources"][number]["items"][number];
function lifeOf(runs: Item["r"], deleted: number | null, ms: (t: number) => number): Thing["life"] {
  const life: Thing["life"] = [];
  for (const [start = 0, end = start, open] of runs) {
    life.push([ms(start), "running"]);
    if (!open) life.push([ms(end), "stopped"]);
  }
  if (deleted != null) life.push([ms(deleted), "deleted"]);
  return life.sort((a, b) => a[0] - b[0]);
}

/** The place of the subagent that made a call, or -1 for the session's own. */
function agentOf({ callAgents, calls }: PageData, call: number): number {
  const agent = callAgents?.[call];
  // Data without them still tells that a subagent made it.
  return agent === undefined ? (calls[call * SIZE + 4] & FLAG.subagent ? Infinity : -1) : agent - 1;
}

/** When the call that started a subagent was answered, in milliseconds since
 * 1970: null while it is not, undefined where the data does not say. */
function doneOf({ agents, calls, t0 }: PageData, agent: number): number | null | undefined {
  const start = agents?.[agent]?.[1] ?? -1;
  if (start === -1) return undefined;
  return calls[start * SIZE + 4] & FLAG.unanswered
    ? null
    : (t0 + calls[start * SIZE]) * 1000 + calls[start * SIZE + 1] * 100;
}

/** What the call that started a subagent says it is for. */
function subagentName({ agents, calls, details }: PageData, agent: number): string {
  const start = agents?.[agent]?.[1] ?? -1;
  return (start !== -1 && tidied(details[calls[start * SIZE + 6]] ?? "")) || "Subagent";
}

/** A call's arguments as a person reads them: the only one as it is, else each under its name. */
function givenIn(args: unknown): string {
  const told = (value: unknown) => (typeof value === "string" ? value : JSON.stringify(value, null, 2));
  if (args == null) return "";
  if (typeof args !== "object" || Array.isArray(args)) return told(args);
  const all = Object.entries(args);
  return all.length === 1
    ? told(all[0][1])
    : all
        .map(([name, value]) => [name, told(value)])
        .map(([name, text]) => `${name}:${text.includes("\n") ? "\n" : " "}${text}`)
        .join("\n");
}

/** A text as a film shows it: on one line, and without Markdown's marks. */
export function tidied(text: string): string {
  return (
    text
      .replace(/<\/?pasted_content[^>]*>/g, " ")
      .replace(/```\w*/g, " ")
      // What an address has blanked holds a space.
      .replace(/!?\[([^\]]*)\]\((?:[^)\s]|\[redacted \w+\])*\)/g, "$1")
      .replace(/\*\*|`/g, "")
      .replace(/^\s*(?:#+|[-*])\s+/gm, "")
      .replace(/\s+/g, " ")
      .trim()
  );
}

// ---- Its time ---------------------------------------------------------------

export interface Caption extends Said {
  /** Its positions on the film. */
  from: number;
  to: number;
}

/** When something changes, and the position of each on the film. */
export interface Track {
  times: readonly number[];
  positions: readonly number[];
  length: number;
}

export type FilmCall = StoryCall & { shown: readonly [from: number, to: number] };

export interface Film {
  story: Story;
  track: Track;
  /** The story's calls, with how long each is shown, in the same order. */
  calls: readonly FilmCall[];
  captions: readonly Caption[];
  length: number;
}

/** The longest that a caption is, in characters. */
const CAPTION = 230;
/** How long a call is seen going to its resource and back, at least. */
export const CALL_MS = 900;
/** The last picture stays, to be looked at. */
const LAST_MS = 2500;
/** How long a change is waited for: a call is seen on its own, and a wait does not bore. */
const WAIT_MS = { least: 120, most: 1500 };
/** The longest that a film is when no length is asked. */
const MOST_MS = 180_000;
/** How late words may come, after a caption that is still being read: what a person asked may be later. */
const LATE_MS = { person: 4000, agent: 1500 };

/** How long a caption takes to read. */
const readMs = (text: string) => Math.min(Math.max(1400 + 38 * text.length, 2200), 7000);
/** How long a caption is there at least, for who reads fast. */
const leastMs = ({ text }: Said) => readMs(text) * 0.55;

/** Tells a story in a time of one's choosing, else in the time it takes to
 * follow it: when that is not too long, unless `whole` says to take it all. */
export function filmOf(story: Story, length?: number, whole = false): Film {
  const said = story.said.map((each) => ({ ...each, text: cut(each.text) }));
  const times = [
    ...new Set([
      story.from,
      story.to,
      ...said.map(({ at }) => at),
      ...story.made.map(({ at }) => at),
      ...story.calls.flatMap(({ from, to = from }) => [from, to]),
    ]),
  ].sort((a, b) => a - b);
  const waits = times.slice(1).map((time, i) => Math.min(Math.max((time - times[i]) / 8, WAIT_MS.least), WAIT_MS.most));
  const placeOf = new Map(times.map((time, place) => [time, place]));
  // A call is seen as long as it takes to see, in its own time: not in the
  // wait after it, when it no longer runs.
  for (const { from, to = from } of story.calls) {
    const [start, end] = [placeOf.get(from)!, placeOf.get(to)!];
    let has = 0,
      last = start;
    while (last < end && has < CALL_MS) has += waits[last++];
    if (has > 0 && has < CALL_MS) for (let j = start; j < last; j++) waits[j] *= CALL_MS / has;
  }
  // What is done while a caption is read shares the time that takes.
  const needs = new Map<number, number>();
  for (const { at, text } of said) needs.set(at, (needs.get(at) ?? 0) + readMs(text));
  const spoken = [...needs.keys()].map((at) => placeOf.get(at)!);
  let tail = 0;
  for (const [i, start] of spoken.entries()) {
    const end = spoken[i + 1] ?? waits.length;
    const need = needs.get(times[start])!;
    let has = 0;
    for (let j = start; j < end; j++) has += waits[j];
    if (start === end) tail = need;
    else if (has < need) for (let j = start; j < end; j++) waits[j] *= need / has;
  }
  let end = 0;
  const positions = [0, ...waits.map((wait) => (end += wait))];
  const rest = Math.max(tail, LAST_MS);
  const natural = end + rest;
  // Asked for a time, it all goes faster, or slower, but for the last picture,
  // which stays as long as its captions take to read, and half the film at most.
  const asked = length ?? (whole ? natural : Math.min(natural, MOST_MS));
  const pace = asked === natural || end === 0 ? 1 : (asked - Math.min(rest, asked / 2)) / end;
  const track: Track = { times, positions: positions.map((each) => each * pace), length: end * pace };
  // All at one time, it is one picture, as long as asked.
  const lasts = end === 0 ? (length ?? natural) : asked;
  const at = (time: number) => between(times, track.positions, time);
  return {
    story,
    track,
    calls: story.calls.map((call) => {
      const from = at(call.from);
      return { ...call, shown: [from, Math.max(from + CALL_MS, at(call.to ?? call.from))] as const };
    }),
    captions: captionsOf(
      said.map((each) => ({ ...each, from: at(each.at) })),
      lasts,
    ),
    length: lasts,
  };
}

/** The captions that stay long enough to be read, each until the next. Those that come too fast are left out. */
function captionsOf(said: ReadonlyArray<Said & { from: number }>, end: number): Caption[] {
  const captions: Caption[] = [];
  let free = 0;
  for (const [i, each] of said.entries()) {
    const start = Math.max(each.from, free);
    const fits = start - each.from <= LATE_MS[each.by] || (said[i + 1]?.from ?? end) - start >= leastMs(each);
    if (fits && i < said.length - 1) {
      captions.push({ ...each, from: start, to: end });
      free = start + leastMs(each);
    }
  }
  // The last tells how it ended: it is there whatever was being read.
  const last = said.at(-1);
  if (last !== undefined) {
    const from = Math.min(Math.max(last.from, free), Math.max(last.from, end - LAST_MS));
    for (let before = captions.at(-1); before && before.from + leastMs(before) > from + 1; before = captions.at(-1))
      captions.pop();
    captions.push({ ...last, from, to: end });
  }
  return captions.map((caption, i) => ({ ...caption, to: captions[i + 1]?.from ?? end }));
}

/** The time of the story at a position of its film. */
export const timeOf = ({ track }: Film, position: number) => between(track.positions, track.times, position);
/** The position of a time of the story on its film. */
export const positionOf = ({ track }: Film, time: number) => between(track.times, track.positions, time);

/** How long nothing changes around a time, where the film cuts it short. */
export function waitAt({ track }: Film, time: number): number {
  const { times } = track;
  const next = upTo(times, time, same);
  return next === 0 || next === times.length ? 0 : times[next] - times[next - 1];
}

/** How many of `list`, in the order of `key`, are at `value` or before. */
export function upTo<T>(list: readonly T[], value: number, key: (each: T) => number): number {
  let [low, high] = [0, list.length];
  while (low < high) {
    const middle = (low + high) >> 1;
    if (key(list[middle]) <= value) low = middle + 1;
    else high = middle;
  }
  return low;
}
export const same = (value: number) => value;

/** A value's counterpart, where `from` and `to` go up together. */
function between(from: readonly number[], to: readonly number[], value: number): number {
  const next = upTo(from, value, same);
  if (next === 0) return to[0] ?? 0;
  if (next === from.length) return to.at(-1) ?? 0;
  const part = (value - from[next - 1]) / (from[next] - from[next - 1]);
  return to[next - 1] + part * (to[next] - to[next - 1]);
}

/** A text cut where a sentence ends, else a word. */
export function cut(text: string, most = CAPTION): string {
  if (text.length <= most) return text;
  const start = text.slice(0, most);
  const space = start.lastIndexOf(" ");
  const sentence = start.search(/[.!?:](?=\s[^.!?]*$)/);
  return sentence > most / 3
    ? start.slice(0, sentence + 1).replace(/:$/, ".")
    : `${start.slice(0, space === -1 ? most : space).replace(/[\s.,;:]+$/, "")}…`;
}
