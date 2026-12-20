// A film's picture at a position, drawn from nothing but that position. A
// video holds it at its size, and leaves out what its stage has no room for;
// the page shows it in parts, at the size of its room, and fits every card in.

import {
  CALL_MS,
  hostName,
  positionOf,
  same,
  timeOf,
  upTo,
  waitAt,
  type Caption,
  type Film,
  type FilmCall,
  type Made,
  type Said,
  type StoryCall,
  type Thing,
} from "./film.ts";

/** A video's picture's size, which its canvas can be any multiple of. */
export const SIZE = { width: 1280, height: 720 };

export interface Look {
  title: string;
  colours: Colours;
  /** The time zone its times are in, in English, else the browser's, in its language. */
  zone?: string;
}

/** The picture's colours. */
export type Colours = Record<
  "page" | "card" | "text" | "soft" | "edge" | "wire" | "blue" | "green" | "amber" | "red" | "violet" | "other",
  string
>;
/** The picture's colours in the page's theme, from those read from its stylesheet. */
export const coloursOf = (page: Record<string, string>): Colours => ({
  page: page.page,
  card: page.surface,
  text: page.ink,
  soft: page["ink-2"],
  edge: page.border,
  wire: page.axis,
  blue: page.accent,
  green: page["film-made"],
  amber: page["film-prompt"],
  red: page.critical,
  violet: page["film-subagent"],
  other: page["ink-3"],
});

const SANS = "system-ui, -apple-system, 'Segoe UI', sans-serif";
const MONO = "ui-monospace, 'SF Mono', Menlo, Consolas, monospace";
const MARGIN = 32;
/** Where the agents and the resources are in a video, above what is said. */
const STAGE = { top: 118, bottom: 492, left: 660, right: 440 };
/** What is said and the strip, from where the stage ends. */
const SPEECH = { top: 14, height: 104 };
const STRIP = { top: 140, height: 46 };
/** How tall what is under the stage is. */
const UNDER = SIZE.height - STAGE.bottom;
/** How wide the mark of a prompt is on the strip, and of what an agent wrote. */
const SAID_WIDTH = { person: 4, agent: 2 };
const ROW = 24;
const MOVE_MS = 350;
const MORE = 18;
/** Where the stage's part starts, under the header, as the page shows it apart. */
const STAGE_PART = 92;
/** How tall a card is with its header alone, and the room between two. */
const LEAST = 44;
const GAP = 10;
/** The smallest that cards get to fit the room: past it, the stage grows. */
const FLOOR = 0.5;
/** How many commits and pull requests the page lists at least, the last ones. */
const LISTED = 3;
/** How long a subagent stays, after its last call, before it leaves the stage. */
const STAYS_MS = 1500;
/** How long a session rests, in its own time, before it leaves the stage until it works again. */
const REST_MS = 3_600_000;

/** A picture's size, where its stage ends, and how wide its columns are. */
export interface Frame {
  width: number;
  height: number;
  /** Where the stage ends, and what is said starts. */
  bottom: number;
  /** The column of who works, and the one of what they work with. */
  left: number;
  right: number;
}

const clamp = (value: number, least: number, most: number) => Math.min(Math.max(value, least), most);

/** Where a picture's parts are at a size, a video's by default. A wider
 * picture has wider columns, not larger text. */
export function frameOf(width = SIZE.width, height = SIZE.height): Frame {
  const inner = width - 2 * MARGIN,
    video = SIZE.width - 2 * MARGIN;
  const right = Math.round(clamp((inner * STAGE.right) / video, 280, 520));
  const between = Math.round(clamp((inner * (video - STAGE.left - STAGE.right)) / video, 80, 160));
  return { width, height, bottom: Math.max(STAGE.top + LEAST, height - UNDER), left: inner - right - between, right };
}
const VIDEO = frameOf();

/** A picture's parts, top to bottom: the page scrolls the stage between the other two. */
export type Part = "top" | "stage" | "bottom";

/** How tall each part is, its stage ending at `end`. */
export const heightOf = (part: Part, end: number) =>
  part === "top" ? STAGE_PART : part === "stage" ? end - STAGE_PART : UNDER;

type Canvas = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** What a picture looks up, once for each film. */
interface Index {
  /** The places in the film's calls of each actor's calls, and of each thing's, in order. */
  byActor: number[][];
  byThing: number[][];
  /** The longest that a call is shown. */
  longest: number;
  /** Each actor and thing that a call joins, from when the first is shown. */
  wires: { actor: number; thing: number; from: number }[];
  /** Each actor's captions, in order. */
  captions: Caption[][];
  /** What people asked, and what agents wrote, in order. */
  asked: Said[];
  written: Said[];
  /** Of the first calls, how many went to a resource, elsewhere, or failed. */
  tally: (readonly [resource: number, elsewhere: number, failed: number])[];
  /** When each actor is on the stage, as positions: a session from when it
   * works until it has rested an hour, a subagent until it is done. One that
   * stays to the end, as a subagent whose last call has no answer, ends at
   * Infinity. */
  spans: (readonly [from: number, to: number])[][];
  /** When each resource is on the stage: from its first call until it has rested an hour. */
  thingSpans: (readonly [from: number, to: number])[][];
  /** When each session's subagents leave, done, in order. */
  done: number[][];
}
const indexes = new WeakMap<Film, Index>();
function indexOf(film: Film): Index {
  const known = indexes.get(film);
  if (known) return known;
  const { actors } = film.story;
  const index: Index = {
    byActor: actors.map(() => []),
    byThing: film.story.things.map(() => []),
    captions: actors.map(() => []),
    longest: 0,
    wires: [],
    asked: film.story.said.filter(({ by }) => by === "person"),
    written: film.story.said.filter(({ by }) => by === "agent"),
    tally: [[0, 0, 0]],
    spans: [],
    thingSpans: [],
    done: actors.map(() => []),
  };
  for (const caption of film.captions) index.captions[caption.actor].push(caption);
  const wired = new Set<string>();
  for (const [place, call] of film.calls.entries()) {
    const { actor, thing, shown, failed } = call;
    index.byActor[actor].push(place);
    if (thing !== undefined) {
      index.byThing[thing].push(place);
      if (!wired.has(`${actor} ${thing}`)) {
        wired.add(`${actor} ${thing}`);
        index.wires.push({ actor, thing, from: shown[0] });
      }
    }
    index.longest = Math.max(index.longest, shown[1] - shown[0]);
    const [resource, elsewhere, failures] = index.tally[place];
    index.tally.push(
      failed
        ? [resource, elsewhere, failures + 1]
        : thing === undefined
          ? [resource, elsewhere + 1, failures]
          : [resource + 1, elsewhere, failures],
    );
  }
  const said = actors.map((): number[] => []);
  for (const { at, actor } of film.story.said) said[actor].push(at);
  // A call that is not answered runs to the end where that is the present;
  // elsewhere, it is seen as it starts.
  const { present = false } = film.story;
  const usedBy = ({ from, to = present ? film.story.to : from }: StoryCall) => [from, to] as const;
  for (const [place, actor] of actors.entries()) {
    const calls = index.byActor[place].map((call) => film.calls[call]);
    const used = [...calls.map(usedBy), ...said[place].map((at) => [at, at] as const)];
    const spans: [number, number][] = [];
    index.spans.push(spans);
    if (used.length === 0) continue;
    if (actor.of !== undefined) {
      // A subagent works until the call that started it is answered, and
      // its own calls are: one started in the background is answered at once.
      // Where the present ends the story, a call not answered still runs.
      const first = Math.min(...used.map(([from]) => from)),
        last = Math.max(...used.map(([, to]) => to));
      const leaves =
        present && (actor.done === null || calls.some(({ to }) => to === undefined))
          ? Infinity
          : Math.max(positionOf(film, last), positionOf(film, actor.done ?? 0)) + STAYS_MS;
      spans.push([Math.min(calls[0]?.shown[0] ?? Infinity, positionOf(film, first)), leaves]);
      if (leaves < Infinity) index.done[actor.of].push(leaves);
      continue;
    }
    spans.push(...whileUsed(film, used));
  }
  for (const places of index.byThing)
    index.thingSpans.push(
      whileUsed(
        film,
        places.map((place) => usedBy(film.calls[place])),
      ),
    );
  for (const each of index.done) each.sort((a, b) => a - b);
  indexes.set(film, index);
  return index;
}

/** When what is used from and to these times of the story is on the stage,
 * as positions: while it is used, and an hour after, as long as the film lasts. */
function whileUsed(film: Film, used: readonly (readonly [from: number, to: number])[]): [number, number][] {
  const spans: [number, number][] = [];
  const close = (start: number, end: number) =>
    spans.push([positionOf(film, start), end + REST_MS >= film.story.to ? Infinity : positionOf(film, end + REST_MS)]);
  const sorted = [...used].sort(([a], [b]) => a - b);
  if (sorted.length === 0) return spans;
  let [start, end] = sorted[0];
  for (const [from, to] of sorted) {
    if (from - end > REST_MS) {
      close(start, end);
      start = from;
    }
    end = Math.max(end, to);
  }
  close(start, end);
  return spans;
}

/** The span of these that holds a position, or that left the stage just before it. */
const spanAt = (spans: readonly (readonly [number, number])[], position: number) =>
  spans.find(([from, to]) => from <= position && position < to + MOVE_MS);

/** A position of a film, and what is there. */
interface Moment {
  position: number;
  /** The story's time there. */
  now: number;
  /** How many calls are shown by then. */
  come: number;
  running: ReadonlySet<FilmCall>;
  index: Index;
  formats: Formats;
  frame: Frame;
}

function momentOf(film: Film, position: number, zone?: string, frame = VIDEO): Moment {
  const index = indexOf(film);
  const { come, running } = runningAt(film, position, index);
  return { position, now: timeOf(film, position), come, running, index, formats: formatsIn(zone), frame };
}

/** The picture at its size, as a video holds it: what its stage has no room for is left out. */
export function draw(canvas: Canvas, film: Film, position: number, look: Look): void {
  const colours = look.colours;
  const at = momentOf(film, position, look.zone);
  canvas.textBaseline = "alphabetic";
  canvas.globalAlpha = 1;
  canvas.fillStyle = colours.page;
  canvas.fillRect(0, 0, SIZE.width, SIZE.height);
  drawHeader(canvas, film, at, look.title, colours);
  drawStage(canvas, film, at, colours, STAGE.bottom, false);
  drawSpeech(canvas, film, at, colours);
  drawStrip(canvas, film, at, colours);
}

/** A part of the picture of `frame`'s size that fits every card in, its
 * stage ending at `end`, which `stageEnd` gives, at its canvas's origin. */
export function drawPart(
  canvas: Canvas,
  part: Part,
  film: Film,
  position: number,
  look: Look,
  frame: Frame,
  end: number,
  from = 0,
  height = heightOf(part, end) - from,
): void {
  const colours = look.colours;
  const at = momentOf(film, position, look.zone, frame);
  const top = (part === "top" ? 0 : part === "stage" ? STAGE_PART : frame.bottom) + from;
  canvas.save();
  canvas.translate(0, -top);
  canvas.textBaseline = "alphabetic";
  canvas.globalAlpha = 1;
  canvas.fillStyle = colours.page;
  canvas.fillRect(0, top, frame.width, height);
  if (part === "top") drawHeader(canvas, film, at, look.title, colours);
  else if (part === "stage") drawStage(canvas, film, at, colours, end, true);
  else {
    drawSpeech(canvas, film, at, colours);
    drawStrip(canvas, film, at, colours);
  }
  canvas.restore();
}

/** How tall `count` cards are with their headers alone, at the smallest they get. */
/** How much of a card shows: it fades in as it comes and out as it leaves. */
const alphaOf = ({ since, until }: Card, position: number) =>
  Math.max(0, Math.min(since === 0 ? 1 : (position - since) / MOVE_MS, (until - position) / MOVE_MS, 1));

const leastFor = (count: number) => (count === 0 ? 0 : (count * (LEAST + GAP) - GAP) * FLOOR);

/** Where the stage of a picture of `frame`'s size ends at a position: at the
 * frame's, unless the cards on it then do not fit at the smallest they get. */
export function stageEnd(film: Film, frame: Frame, position: number): number {
  const index = indexOf(film);
  const there = (spans: (readonly (readonly [number, number])[])[]) =>
    spans.reduce((sum, each) => sum + (spanAt(each, position) ? 1 : 0), 0);
  const actors = there(index.spans),
    things = there(index.thingSpans);
  // The last commits and pull requests that are listed at least: under the
  // resources, else from the top of their column.
  const made = upTo(film.story.made, timeOf(film, position), ({ at }) => at),
    listed = Math.min(made, LISTED),
    list = listed && (things ? MORE + 4 + listHeight(listed) : listHeight(listed) - 9);
  return Math.ceil(Math.max(frame.bottom, STAGE.top + leastFor(actors), STAGE.top + leastFor(things) + list));
}

/** How many calls have come at a position, and those that run then. */
function runningAt(film: Film, position: number, index = indexOf(film)) {
  const come = upTo(film.calls, position, ({ shown }) => shown[0]);
  // Only those that came in the time the longest is shown can still run. In order: the last is drawn on top.
  const running = new Set<FilmCall>();
  for (let place = upTo(film.calls, position - index.longest, ({ shown }) => shown[0]); place < come; place++)
    if (position < film.calls[place].shown[1]) running.add(film.calls[place]);
  return { come, running };
}

/** What the picture at a position shows, in words: when, and the calls that run. */
export function pictureInWords(film: Film, position: number, zone?: string): string {
  const formats = formatsIn(zone);
  const { running } = runningAt(film, position);
  const actors = new Set([...running].map(({ actor }) => actor)).size;
  const when = `${formats.day.format(timeOf(film, position))}, ${formats.time.format(timeOf(film, position))}`;
  if (!running.size) return `${when}: no call runs.`;
  const where = actors === 1 ? "one session or subagent" : `${formats.number.format(actors)} sessions or subagents`;
  return `${when}: ${count(running.size, "call", formats)} running, in ${where}.`;
}

interface Formats {
  number: Intl.NumberFormat;
  /** The time, with its zone where it is not the browser's. */
  clock: Intl.DateTimeFormat;
  time: Intl.DateTimeFormat;
  day: Intl.DateTimeFormat;
  moment: Intl.DateTimeFormat;
}
const formats = new Map<string, Formats>();
/** How numbers and times are written in a time zone: one that is not the browser's is named with the time. */
function formatsIn(zone?: string): Formats {
  const key = zone ?? "";
  let known = formats.get(key);
  if (!known) {
    const [locale, timeZone] = zone ? ["en-GB", { timeZone: zone }] : [undefined, {}];
    known = {
      number: new Intl.NumberFormat(locale),
      clock: new Intl.DateTimeFormat(locale, { timeStyle: zone ? "long" : "medium", ...timeZone }),
      time: new Intl.DateTimeFormat(locale, { timeStyle: "medium", ...timeZone }),
      day: new Intl.DateTimeFormat(locale, { dateStyle: "long", ...timeZone }),
      moment: new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short", ...timeZone }),
    };
    formats.set(key, known);
  }
  return known;
}

/** A count and its thing: "1 call", "2 calls". */
const count = (n: number, thing: string, { number }: Formats) => `${number.format(n)} ${thing}${n === 1 ? "" : "s"}`;

/** A length of time, to the second. */
export function inWords(ms: number): string {
  const s = Math.round(ms / 1000);
  return s < 60
    ? `${s} s`
    : s < 3600
      ? `${Math.floor(s / 60)} min ${s % 60} s`
      : `${Math.floor(s / 3600)} h ${Math.floor((s % 3600) / 60)} min`;
}

/** How long a call took, as long as it is told. */
const took = (ms: number) =>
  ms >= 9950 ? inWords(ms) : ms < 100 ? "less than 100 ms" : ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1)} s`;

function drawHeader(canvas: Canvas, film: Film, at: Moment, title: string, c: Colours): void {
  const { position, now, running, index, formats, frame } = at;
  const right = frame.width - MARGIN,
    wide = Math.min(900, right - MARGIN - 290);
  write(canvas, formats.clock.format(now), right, 46, {
    font: `600 22px ${SANS}`,
    colour: c.text,
    align: "right",
    width: 260,
  });
  // A long call is no wait: its card says that it runs.
  const busy = [...running].some(({ from, to = from }) => from <= now && now < to);
  const wait = position < film.track.length && !busy ? waitAt(film, now) : 0;
  write(canvas, wait >= 60_000 ? `nothing for ${inWords(wait)}` : formats.day.format(now), right, 72, {
    font: `15px ${SANS}`,
    colour: c.soft,
    align: "right",
    width: 260,
  });
  write(canvas, title, MARGIN, 48, { font: `700 26px ${SANS}`, colour: c.text, width: wide });
  const asked = index.asked[upTo(index.asked, now, ({ at }) => at) - 1];
  if (asked) write(canvas, `“${asked.text}”`, MARGIN, 76, { font: `17px ${SANS}`, colour: c.soft, width: wide });
}

/** A card of the picture. */
interface Card {
  /** Its height without the rows that it has room for. */
  height: number;
  rows: number;
  /** The rows its calls so far fill. */
  filled: number;
  /** The heights it takes as it is given room, from its header alone, where the page fits every card in. */
  steps: number[];
  /** When it came, to make its place smoothly, and when it leaves: a subagent once it is done. */
  since: number;
  until: number;
  /** When it last did something: what rested the longest leaves its place to others. */
  last: number;
  /** Its place in the story, among the cards of its kind. */
  order: number;
  /** The actors that called it so far, for a resource. */
  users: number[];
  indent: number;
  place(box: Box): void;
  /** Draws it at the canvas's origin. */
  draw(width: number, height: number): void;
}

/** The most calls a card shows: those of 13 rows, and the one that comes. */
const SHOWN_CALLS = 16;

/** The cards of the stage at a moment, those that just left it, and the
 * commits and pull requests made by then; drawn on `canvas` in `c`. */
function stageOf(film: Film, at: Moment, canvas?: Canvas, c?: Colours) {
  const { story } = film;
  const { position, now, come, running, index } = at;
  const actorBoxes = new Map<number, Box>();
  const thingBoxes = new Map<number, Box>();
  /** How many of these places of calls are shown by then. */
  const shownOf = (places: readonly number[]) => upTo(places, come - 1, same);

  const actors: Card[] = [],
    leaving: Card[] = [];
  for (const [place, actor] of story.actors.entries()) {
    const small = actor.of !== undefined;
    // On the stage, or just left it.
    const span = spanAt(index.spans[place], position);
    if (span === undefined) continue;
    const [since, until] = span;
    const all = index.byActor[place];
    const shown = shownOf(all);
    const its = all.slice(Math.max(0, shown - SHOWN_CALLS), shown).map((call) => film.calls[call]);
    const spoke = index.captions[place].slice(
      0,
      upTo(index.captions[place], position, ({ from }) => from),
    );
    // The newest call's row opens as it comes, as a card does.
    const filled =
      shown === 0 || shown > 13
        ? Math.min(shown, 13)
        : shown - 1 + ease(Math.min(1, (position - film.calls[all[shown - 1]].shown[0]) / MOVE_MS));
    const rows = Math.min(all.length, 13),
      opened = Math.min(rows, filled);
    const done = small ? 0 : upTo(index.done[place], position, same);
    const card: Card = {
      height: 52,
      rows,
      filled,
      steps: [LEAST, ...Array.from({ length: Math.ceil(opened) }, (_, k) => 52 + ROW * Math.min(k + 1, opened))],
      since,
      until,
      last: Math.max(its.at(-1)?.shown[1] ?? 0, spoke.at(-1)?.from ?? 0),
      order: place,
      users: [],
      indent: small ? 28 : 0,
      place: (box) => actorBoxes.set(place, box),
      draw: (width, height) => {
        if (!canvas || !c) return;
        const what = small
          ? "subagent"
          : [hostName(actor.host), actor.project, done && `${done} subagent${done === 1 ? "" : "s"} done`]
              .filter(Boolean)
              .join(" · ");
        // The name first, up to three fifths of the card: what it is takes the rest.
        const font = `600 ${small ? 16 : 18}px ${SANS}`,
          named = Math.min(widthOf(canvas, actor.name, font), (width - 48) * 0.6);
        const used = write(canvas, what, width - 16, 28, {
          font: `14px ${SANS}`,
          colour: small ? c.violet : c.soft,
          align: "right",
          width: Math.min(300, width - 48 - named),
        });
        write(canvas, actor.name, 16, 29, { font, colour: c.text, width: width - used - 48 });
        if (height > 50)
          drawCalls(canvas, its, running, position, { x: 16, y: 40, width: width - 32, height: height - 50 }, c);
      },
    };
    (position < until ? actors : leaving).push(card);
  }
  // Who called each resource so far.
  const users = story.things.map((): number[] => []);
  for (const { actor, thing, from } of index.wires) if (from <= position) users[thing].push(actor);
  const things = story.things.flatMap((thing, place): Card[] => {
    const all = index.byThing[place];
    const shown = shownOf(all),
      span = spanAt(index.thingSpans[place], position);
    if (shown === 0 || span === undefined) return [];
    // The last that runs, else the last.
    let call = film.calls[all[shown - 1]];
    for (let i = shown - 1; i >= 0 && film.calls[all[i]].shown[0] > position - index.longest; i--)
      if (running.has(film.calls[all[i]])) {
        call = film.calls[all[i]];
        break;
      }
    return [
      {
        height: 70,
        rows: 0,
        filled: 0,
        steps: [LEAST, 70],
        since: Math.max(span[0], film.calls[all[0]].shown[0]),
        until: span[1],
        last: call.shown[1],
        order: place,
        users: users[place],
        indent: 0,
        place: (box) => thingBoxes.set(place, box),
        draw: (width, height) =>
          canvas && c && drawThing(canvas, thing, call, running.has(call), now, width, height, c),
      },
    ];
  });

  const outcomes = story.made.slice(
    0,
    upTo(story.made, now, ({ at }) => at),
  );
  return { actors, leaving, things, outcomes, actorBoxes, thingBoxes };
}

/** Where each card is, and how large. */
interface Layout {
  cards: { card: Card; box: Box; scale: number }[];
  end: number;
  left: number;
}

/** How a list of commits and pull requests of `count` rows takes room, from its heading's line. */
const listHeight = (count: number) => (count === 0 ? 0 : 4 + count * ROW + 12);

/** The stage, down to `bottom`. With `fit`, as the page shows it: every card,
 * as large as `bottom` has room for, a resource beside who called it. */
function drawStage(canvas: Canvas, film: Film, at: Moment, c: Colours, bottom: number, fit: boolean): void {
  const { story } = film;
  const { position, running, index, frame } = at;
  const { actors, leaving, things, outcomes, actorBoxes, thingBoxes } = stageOf(film, at, canvas, c);
  // Who works has all the width where nothing is beside it.
  const beside = story.things.length + story.made.length > 0;
  const right = frame.width - MARGIN;
  const columns = {
    left: { x: MARGIN, width: beside ? frame.left : right - MARGIN },
    right: { x: right - frame.right, width: frame.right },
  };
  let listed: number, listTop: number;
  let placedActors: Layout, placedThings: Layout;
  if (fit) {
    placedActors = placed(actors, leaving, (cards) => fitted(cards, { ...columns.left, bottom }), position);
    // A resource sits at the middle of who called it, a subagent that left counting as its session.
    const boxes = new Map(placedActors.cards.map(({ card, box }) => [card.order, box]));
    const middleOf = (actor: number) => {
      const box = boxes.get(actor) ?? boxes.get(story.actors[actor].of ?? -1);
      return box && box.y + box.height / 2;
    };
    const targetOf = (card: Card) => {
      const middles = card.users.map(middleOf).filter((y) => y !== undefined);
      return middles.length ? middles.reduce((sum, y) => sum + y, 0) / middles.length : Infinity;
    };
    // The commits and pull requests take the room the resources leave, the last ones first.
    const room = bottom - STAGE.top,
      need = (step: (card: Card) => number) =>
        things.length === 0 ? -GAP : things.reduce((sum, card) => sum + step(card) + GAP, 0) + MORE;
    const rows = (left: number) => Math.max(0, Math.floor((left - 16) / ROW));
    // The last few at least, which the stage keeps room for.
    listed = Math.min(outcomes.length, Math.max(LISTED, rows(room - need((card) => card.steps.at(-1)!))));
    listTop = things.length === 0 ? STAGE.top - 9 : bottom - listHeight(listed) + 4;
    const thingsBottom = listed === 0 || things.length === 0 ? bottom : listTop - MORE - 4;
    placedThings = placed(
      things,
      [],
      (cards) => besideUsers(cards, { ...columns.right, bottom: thingsBottom }, targetOf),
      position,
    );
  } else {
    listed = Math.min(outcomes.length, things.length === 0 ? 13 : 5);
    placedActors = placed(actors, leaving, (cards) => arranged(cards, { ...columns.left, bottom }), position);
    placedThings = placed(
      things,
      [],
      (cards) => arranged(cards, { ...columns.right, bottom: bottom - (listed === 0 ? 0 : 34 + listed * ROW) }),
      position,
    );
    listTop = things.length === 0 ? STAGE.top - 9 : placedThings.end + (placedThings.left > 0 ? MORE : 0) + 18;
  }

  const heading = (words: string, x: number, y: number) =>
    write(canvas, words, x, y, { font: `600 14px ${SANS}`, colour: c.soft, width: 400 });
  if (actors.length + leaving.length > 0)
    heading(story.actors.length > 1 ? "Agents" : "Agent", columns.left.x, STAGE.top - 9);
  if (things.length > 0) heading(story.kinds.join(", "), columns.right.x, STAGE.top - 9);
  const cards = [...placedActors.cards, ...placedThings.cards];
  // What has faded out has no place to wire to.
  for (const { card, box } of cards) if (alphaOf(card, position) > 0) card.place(box);
  drawWires(
    canvas,
    index.wires.filter(({ from }) => from <= position),
    running,
    position,
    actorBoxes,
    thingBoxes,
    c,
  );
  for (const { card, box, scale } of cards) {
    const alpha = alphaOf(card, position);
    if (alpha <= 0) continue;
    canvas.save();
    canvas.globalAlpha = alpha;
    round(canvas, box, 10 * scale);
    canvas.fillStyle = c.card;
    canvas.fill();
    canvas.strokeStyle = c.edge;
    canvas.lineWidth = 1.25;
    canvas.stroke();
    canvas.clip();
    canvas.translate(box.x, box.y);
    canvas.scale(scale, scale);
    card.draw(box.width / scale, box.height / scale);
    canvas.restore();
  }
  for (const [{ left, end }, { x }] of [
    [placedActors, columns.left],
    [placedThings, columns.right],
  ] as const)
    if (left > 0) write(canvas, `and ${left} more`, x, end + 5, { font: `14px ${SANS}`, colour: c.soft, width: 200 });
  if (listed > 0) {
    const more = outcomes.length - listed;
    heading(`Commits and pull requests${more > 0 ? `, the last ${listed}` : ""}`, columns.right.x, listTop);
    for (const [index, each] of outcomes.slice(-listed).entries())
      drawMade(canvas, each, columns.right.x, listTop + 4 + ROW * (index + 1), columns.right.width, c);
  }
}

interface Column {
  x: number;
  width: number;
  bottom: number;
}

/** Where each card goes, as `layout` places them. One that comes pushes the
 * others away, and one that leaves lets them close up. */
function placed(cards: Card[], leaving: Card[], layout: (cards: Card[]) => Layout, position: number): Layout {
  const newest = cards.reduce((last, { since }) => Math.max(last, since), 0);
  const gone = leaving.reduce((last, { until }) => Math.max(last, until), 0);
  const change = Math.max(newest, gone);
  const now = layout(cards);
  const part = ease(Math.min(1, (position - change) / MOVE_MS));
  if (change === 0 || part === 1) return now;
  const before = new Map(
    layout(
      gone > newest
        ? [...cards, ...leaving.filter(({ until }) => until === gone)].sort((a, b) => a.order - b.order)
        : cards.filter(({ since }) => since !== newest),
    ).cards.map(({ card, ...place }) => [card, place]),
  );
  const mix = (from: number, to: number) => from + (to - from) * part;
  return {
    ...now,
    cards: now.cards.map(({ card, box, scale }) => {
      const was = before.get(card);
      return was === undefined
        ? { card, box, scale }
        : {
            card,
            box: {
              x: mix(was.box.x, box.x),
              y: mix(was.box.y, box.y),
              width: mix(was.box.width, box.width),
              height: mix(was.box.height, box.height),
            },
            scale: mix(was.scale, scale),
          };
    }),
  };
}

/** As large as fits, without those that rested the longest where none would be legible: as a video has them. */
function arranged(cards: Card[], { x, width, bottom }: Column): Layout {
  let room = bottom - STAGE.top;
  const given = new Map(cards.map((card) => [card, Math.min(card.rows, 1)]));
  const heightOf = (card: Card) => card.height + given.get(card)! * ROW + GAP;
  let height = cards.reduce((sum, card) => sum + heightOf(card), -GAP);
  let shown = cards;
  if (cards.length > 1 && height * 0.7 > room) {
    // Some is kept to say how many are left out.
    room = bottom - STAGE.top - MORE;
    const out = new Set<Card>();
    for (const oldest of [...cards].sort((a, b) => a.last - b.last)) {
      if (cards.length - out.size <= 1 || height * 0.7 <= room) break;
      out.add(oldest);
      height -= heightOf(oldest);
    }
    shown = cards.filter((card) => !out.has(card));
  }
  // The room left goes to their rows, one each in turn: a row that is opening
  // takes the part of one it holds.
  for (let more = true; more;) {
    more = false;
    for (const card of shown) {
      const has = given.get(card)!,
        step = Math.min(1, card.rows - has);
      if (step > 0 && height + step * ROW <= room) {
        given.set(card, has + step);
        height += step * ROW;
        more = true;
      }
    }
  }
  const scale = Math.min(1, room / height);
  let y = STAGE.top;
  return {
    cards: shown.map((card) => {
      const height = (card.height + given.get(card)! * ROW) * scale;
      const box = { x: x + card.indent * scale, y, width: width - card.indent * scale, height };
      y += height + GAP * scale;
      return { card, box, scale };
    }),
    end: y,
    left: cards.length - shown.length,
  };
}

/** How tall each card is to fit `room`: its header alone first, then a step
 * more each in turn, the latest to work first, while there is room; all
 * smaller where the headers alone do not fit, down to FLOOR. */
function sized(cards: Card[], room: number) {
  const given = new Map(cards.map((card) => [card, 0]));
  let height = cards.length * (LEAST + GAP) - GAP;
  const latest = [...cards].sort((a, b) => b.last - a.last || a.order - b.order);
  for (let more = height <= room; more;) {
    more = false;
    for (const card of latest) {
      const has = given.get(card)!;
      if (has + 1 >= card.steps.length) continue;
      const step = card.steps[has + 1] - card.steps[has];
      if (height + step <= room) {
        given.set(card, has + 1);
        height += step;
        more = true;
      }
    }
  }
  const scale = height <= room ? 1 : Math.max(FLOOR, room / height);
  return { tall: (card: Card) => card.steps[given.get(card)!] * scale, scale };
}

/** Every card, in the order of the story, as large as `bottom` has room for. */
function fitted(cards: Card[], { x, width, bottom }: Column): Layout {
  const { tall, scale } = sized(cards, bottom - STAGE.top);
  let y = STAGE.top;
  return {
    cards: cards.map((card) => {
      const box = { x: x + card.indent * scale, y, width: width - card.indent * scale, height: tall(card) };
      y += box.height + GAP * scale;
      return { card, box, scale };
    }),
    end: y,
    left: 0,
  };
}

/** Every card, each as near the height `targetOf` gives it as the others let
 * it be, as large as `bottom` has room for. Those with no height go last. */
function besideUsers(cards: Card[], { x, width, bottom }: Column, targetOf: (card: Card) => number): Layout {
  const { tall, scale } = sized(cards, bottom - STAGE.top);
  const gap = GAP * scale;
  const wanted = cards
    .map((card) => ({ card, at: targetOf(card), height: tall(card) }))
    .sort((a, b) => a.at - b.at || a.card.order - b.card.order);
  // Down, each at its target, under the one before; then up, none past the
  // bottom; then down again, none above the top, where they do not fit.
  const tops: number[] = [];
  let y = STAGE.top;
  for (const { at, height } of wanted) {
    tops.push(Number.isFinite(at) ? Math.max(y, at - height / 2) : y);
    y = tops.at(-1)! + height + gap;
  }
  let limit = bottom;
  for (let i = wanted.length - 1; i >= 0; i--) {
    tops[i] = Math.min(tops[i], limit - wanted[i].height);
    limit = tops[i] - gap;
  }
  y = STAGE.top;
  for (const [i, { height }] of wanted.entries()) {
    tops[i] = Math.max(tops[i], y);
    y = tops[i] + height + gap;
  }
  return {
    cards: wanted.map(({ card, height }, i) => ({ card, box: { x, y: tops[i], width, height }, scale })),
    end: y,
    left: 0,
  };
}

/** What an agent called, the last first. */
function drawCalls(
  canvas: Canvas,
  calls: Film["calls"],
  running: ReadonlySet<StoryCall>,
  position: number,
  { x, y, width, height }: Box,
  c: Colours,
): void {
  const most = Math.ceil(height / ROW) + 1;
  const last = calls.at(-1);
  // The last comes in, and the others make place for it.
  const part = last === undefined ? 1 : Math.min(1, (position - last.shown[0]) / 180);
  canvas.save();
  canvas.beginPath();
  canvas.rect(x - 4, y, width + 8, height);
  canvas.clip();
  for (const [index, call] of calls.slice(-most).reverse().entries()) {
    const { tool, detail = "", failed } = call;
    const runs = running.has(call);
    const line = y + 17 + (index - 1 + part) * ROW;
    const colour = failed && !runs ? c.red : runs ? c.blue : c.soft;
    const used = write(canvas, tool, x, line, { font: `${runs ? 600 : 400} 15px ${MONO}`, colour, width: width / 2 });
    write(canvas, detail, x + used + 12, line, {
      font: `15px ${MONO}`,
      colour: runs ? c.text : c.soft,
      width: width - used - 12,
    });
  }
  canvas.restore();
}

type Point = { x: number; y: number };
type Curve = readonly [Point, Point, Point, Point];

function drawWires(
  canvas: Canvas,
  wires: readonly { actor: number; thing: number }[],
  running: ReadonlySet<FilmCall>,
  position: number,
  actors: ReadonlyMap<number, Box>,
  things: ReadonlyMap<number, Box>,
  c: Colours,
): void {
  const wireOf = ({ actor, thing }: { actor: number; thing?: number }): Curve | undefined => {
    const from = actors.get(actor);
    const to = thing === undefined ? undefined : things.get(thing);
    if (from === undefined || to === undefined) return undefined;
    const start = { x: from.x + from.width, y: from.y + from.height / 2 };
    const end = { x: to.x, y: to.y + to.height / 2 };
    const middle = (start.x + end.x) / 2;
    return [start, { x: middle, y: start.y }, { x: middle, y: end.y }, end];
  };
  const stroke = ([start, one, two, end]: Curve, colour: string, width: number) => {
    canvas.beginPath();
    canvas.moveTo(start.x, start.y);
    canvas.bezierCurveTo(one.x, one.y, two.x, two.y, end.x, end.y);
    canvas.strokeStyle = colour;
    canvas.lineWidth = width;
    canvas.stroke();
  };
  for (const each of wires) {
    const wire = wireOf(each);
    if (wire) stroke(wire, c.wire, 1.5);
  }
  for (const call of running) {
    const wire = wireOf(call);
    if (!wire) continue;
    const [from, to] = call.shown;
    const way = CALL_MS / 2;
    const back = position > to - way;
    const along = back ? (to - position) / way : Math.min(1, (position - from) / way);
    const colour = back && call.failed ? c.red : c.blue;
    stroke(wire, colour, 2.75);
    const { x, y } = pointOf(wire, ease(along));
    canvas.beginPath();
    canvas.arc(x, y, 6, 0, 2 * Math.PI);
    canvas.fillStyle = colour;
    canvas.fill();
  }
}

function pointOf([a, b, c, d]: Curve, t: number): Point {
  const s = 1 - t;
  const on = (key: keyof Point) =>
    s * s * s * a[key] + 3 * s * s * t * b[key] + 3 * s * t * t * c[key] + t * t * t * d[key];
  return { x: on("x"), y: on("y") };
}

const ease = (part: number) => (part < 0.5 ? 2 * part * part : 1 - (2 - 2 * part) ** 2 / 2);

/** A resource's card: its name and state, and its last call where it is tall enough. */
function drawThing(
  canvas: Canvas,
  thing: Thing,
  call: StoryCall,
  running: boolean,
  now: number,
  width: number,
  height: number,
  c: Colours,
): void {
  const state = thing.life.findLast(([since]) => since <= now)?.[1];
  let used = 0;
  if (state) {
    const colour = state === "running" ? c.green : c.soft;
    used = write(canvas, state, width - 16, 28, { font: `15px ${SANS}`, colour, align: "right", width: 120 });
    canvas.beginPath();
    canvas.arc(width - 16 - used - 10, 23, 4, 0, 2 * Math.PI);
    canvas.fillStyle = colour;
    canvas.fill();
  }
  write(canvas, thing.name, 16, 29, { font: `600 17px ${SANS}`, colour: c.text, width: width - used - 60 });
  if (height < 60) return;
  const tool = write(canvas, call.tool, 16, 55, {
    font: `15px ${MONO}`,
    colour: running ? c.blue : call.failed ? c.red : c.soft,
    width: width / 2,
  });
  const words = running
    ? "runs"
    : call.to === undefined
      ? "has no answer"
      : `${call.failed ? "failed after" : "took"} ${took(call.to - call.from)}`;
  write(canvas, words, 26 + tool, 55, {
    font: `15px ${SANS}`,
    colour: !running && call.failed ? c.red : c.soft,
    width: width / 2 - 40,
  });
}

const MADE: Record<Made["what"], string> = { commit: "", opened: "opened ", merged: "merged " };

function drawMade(canvas: Canvas, { what, text, where }: Made, x: number, y: number, width: number, c: Colours): void {
  const colour = what === "commit" ? c.green : c.violet;
  canvas.beginPath();
  canvas.arc(x + 6, y - 5, 4.5, 0, 2 * Math.PI);
  canvas.fillStyle = colour;
  canvas.fill();
  // The repository's owner says little, and takes the title's room.
  const used = write(canvas, `${MADE[what]}${where.replace(/^[^/]+\//, "")}`, x + 20, y, {
    font: `13px ${MONO}`,
    colour,
    width: 300,
  });
  write(canvas, text, x + 30 + used, y, { font: `15px ${SANS}`, colour: c.text, width: width - used - 30 });
}

function drawSpeech(canvas: Canvas, film: Film, { position, frame }: Moment, c: Colours): void {
  const right = frame.width - MARGIN,
    top = frame.bottom + SPEECH.top;
  const caption = film.captions.find(({ from, to }) => from <= position && (position < to || to === film.length));
  if (caption === undefined) return;
  const { by, actor, text } = caption;
  const its = film.story.actors[actor];
  const colour = by === "person" ? c.amber : its.of === undefined ? c.blue : c.violet;
  canvas.save();
  round(canvas, { x: MARGIN, y: top, width: right - MARGIN, height: SPEECH.height }, 10);
  canvas.fillStyle = c.card;
  canvas.fill();
  canvas.strokeStyle = c.edge;
  canvas.lineWidth = 1.25;
  canvas.stroke();
  round(canvas, { x: MARGIN + 12, y: top + 14, width: 4, height: SPEECH.height - 28 }, 2);
  canvas.fillStyle = colour;
  canvas.fill();
  // Its words come in. The first are there at once: a player shows that picture before it plays.
  canvas.globalAlpha = caption.from === 0 ? 1 : Math.min(1, (position - caption.from) / 200);
  const x = MARGIN + 30;
  write(canvas, by === "person" ? "Prompt" : its.name, x, top + 29, {
    font: `600 14px ${SANS}`,
    colour,
    width: 900,
  });
  const font = `19px ${SANS}`;
  for (const [index, line] of linesOf(canvas, text, font, right - x - 20, 2).entries())
    write(canvas, line, x, top + 56 + index * 27, { font, colour: c.text, width: right - x - 16 });
  canvas.restore();
}

/** When each did what, a row each, and when something was said, under them. What is still to come is dimmed. */
function drawStrip(canvas: Canvas, film: Film, at: Moment, c: Colours): void {
  const { story } = film;
  const { now, index, formats, frame } = at;
  const right = frame.width - MARGIN;
  const span = Math.max(story.to - story.from, 1);
  const xOf = (time: number) => MARGIN + ((time - story.from) / span) * (right - MARGIN);
  const { height } = STRIP,
    top = frame.bottom + STRIP.top;
  const lane = story.said.length === 0 ? 0 : 10;
  const row = Math.min((height - lane) / Math.max(story.actors.length, 1), 14);
  const start = top + (height - lane - row * story.actors.length) / 2;
  const { asked: prompts, written: messages } = index;
  canvas.fillStyle = c.card;
  canvas.fillRect(MARGIN, top - 4, right - MARGIN, height + 8);
  // A prompt's line goes behind the rows: what comes after it is its work. Many lines would hide the calls.
  const few = prompts.length <= 30;
  canvas.fillStyle = c.amber;
  for (const { at } of few ? prompts : []) {
    canvas.globalAlpha = at <= now ? 0.75 : 0.2;
    canvas.fillRect(xOf(at) - 1, top - 4, 2, height + 4 - lane);
  }
  for (const call of story.calls) {
    const x = xOf(call.from);
    canvas.globalAlpha = call.from <= now ? 1 : 0.22;
    canvas.fillStyle = call.failed ? c.red : call.thing === undefined ? c.other : c.blue;
    canvas.fillRect(x, start + call.actor * row + 1, Math.max(2, xOf(call.to ?? call.from) - x), Math.max(1, row - 2));
  }
  for (const [said, colour, width] of [
    [messages, c.text, SAID_WIDTH.agent],
    [prompts, c.amber, few ? SAID_WIDTH.person : SAID_WIDTH.agent],
  ] as const) {
    canvas.fillStyle = colour;
    for (const { at } of said) {
      canvas.globalAlpha = at <= now ? 1 : 0.25;
      canvas.fillRect(xOf(at) - width / 2, top + height - lane + 2, width, lane);
    }
  }
  for (const { at, what } of story.made) {
    canvas.globalAlpha = at <= now ? 1 : 0.3;
    canvas.beginPath();
    canvas.arc(xOf(at), top - 4, 4, 0, 2 * Math.PI);
    canvas.fillStyle = what === "commit" ? c.green : c.violet;
    canvas.fill();
  }
  canvas.globalAlpha = 1;
  canvas.fillStyle = c.text;
  canvas.fillRect(xOf(now) - 1, top - 8, 2, height + 16);

  const under = { font: `14px ${SANS}`, colour: c.soft, width: 300 };
  const y = top + height + 25;
  const ends = formats.day.format(story.from) === formats.day.format(story.to) ? formats.time : formats.moment;
  const first = ends.format(story.from),
    last = ends.format(story.to);
  // What was done so far, which tells what the colours mean too.
  const soFar = (said: Said[]) => upTo(said, now, ({ at }) => at);
  const made = upTo(story.calls, now, ({ from }) => from);
  const [resource, elsewhere, failed] = index.tally[made];
  const counted = (n: number, colour: string, words: string, width = 10) =>
    n === 0 ? [] : [{ mark: { colour, width }, text: words }];
  const calls = (n: number, colour: string, words: string) =>
    counted(n, colour, `${formats.number.format(n)} ${words}`);
  const resources = story.kinds.length === 1 ? story.kinds[0] : "resources";
  const told: { mark?: { colour: string; width: number }; text: string }[] = [
    { text: inWords(now - story.from) },
    ...counted(soFar(prompts), c.amber, count(soFar(prompts), "prompt", formats), SAID_WIDTH.person),
    ...counted(soFar(messages), c.text, count(soFar(messages), "message", formats), SAID_WIDTH.agent),
    { text: `${count(made, "call", formats)}${made === 0 ? "" : ":"}` },
    ...calls(resource, c.blue, `to ${resources}`),
    ...calls(elsewhere, c.other, story.kinds.length ? "elsewhere" : "done"),
    ...calls(failed, c.red, "failed"),
  ];
  const room = ({ width }: { width: number }) => width + 6;
  const widths = told.map(({ mark, text }) => widthOf(canvas, text, under.font) + 14 + (mark ? room(mark) : 0));
  let x = (frame.width - widths.reduce((sum, each) => sum + each, -14)) / 2;
  // The ends of the film, where what was done leaves them room: the header tells the time too.
  const beside = Math.max(widthOf(canvas, first, under.font), widthOf(canvas, last, under.font)) + 20;
  if (x >= MARGIN + beside) {
    write(canvas, first, MARGIN, y, under);
    write(canvas, last, right, y, { ...under, align: "right" });
  }
  for (const [index, { mark, text }] of told.entries()) {
    if (mark) {
      canvas.fillStyle = mark.colour;
      canvas.fillRect(x, y - 10, mark.width, 10);
    }
    write(canvas, text, x + (mark ? room(mark) : 0), y, under);
    x += widths[index];
  }
}

interface Writing {
  font: string;
  colour: string;
  width: number;
  align?: "left" | "right" | "center";
}

/** Writes a text on one line, cut to a width, and answers the width it took. */
function write(canvas: Canvas, text: string, x: number, y: number, { font, colour, width, align = "left" }: Writing) {
  const [line = ""] = linesOf(canvas, text, font, width, 1);
  canvas.font = font;
  canvas.fillStyle = colour;
  canvas.textAlign = align;
  canvas.fillText(line, x, y);
  return widthOf(canvas, line, font);
}

const widths = new Map<string, number>();

function widthOf(canvas: Canvas, text: string, font: string): number {
  const key = `${font}\n${text}`;
  const known = widths.get(key);
  if (known !== undefined) return known;
  canvas.font = font;
  const { width } = canvas.measureText(text);
  if (widths.size > 20_000) widths.clear();
  widths.set(key, width);
  return width;
}

/** A text's lines in a width, the last cut where there is more. */
function linesOf(canvas: Canvas, text: string, font: string, width: number, most: number): string[] {
  const fits = (line: string) => widthOf(canvas, line, font) <= width;
  const lines: string[] = [];
  let rest = text;
  while (rest !== "" && lines.length < most) {
    if (fits(rest)) return [...lines, rest];
    // The longest start that fits, by halves.
    const last = lines.length === most - 1;
    let [least, over] = [0, rest.length];
    while (over - least > 1) {
      const middle = (least + over) >> 1;
      if (fits(rest.slice(0, middle) + (last ? "…" : ""))) least = middle;
      else over = middle;
    }
    const space = last ? -1 : rest.lastIndexOf(" ", least);
    const end = space > 0 ? space : Math.max(least, 1);
    lines.push(last ? `${rest.slice(0, end).trimEnd()}…` : rest.slice(0, end));
    rest = rest.slice(end).trimStart();
  }
  return lines;
}

function round(canvas: Canvas, { x, y, width, height }: Box, radius: number): void {
  canvas.beginPath();
  canvas.roundRect(x, y, width, height, radius);
}
