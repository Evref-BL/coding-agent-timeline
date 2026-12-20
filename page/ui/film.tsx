import { env } from "../environment.ts";
// The film of an export, in a dialog over the page: its picture, its
// controls and its transcript, and saving or sharing it. A page or a link
// saved from here holds the export, and opens on its film.

import type { ComponentChildren } from "preact";
import { signal } from "@preact/signals";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import type { PageData } from "../../lib/data.ts";
import { blankedWhole } from "../../lib/redact.ts";
import { REPORT } from "../data.ts";
import { $ } from "../dom.ts";
import { opens } from "../open.ts";
import { exportHtml, saveExport } from "../export.ts";
import { filmOf, positionOf, storyOf, timeOf, type Film } from "../film.ts";
import { copyLink, keepName, linking, nameKnown, sharedRedactor } from "../links.ts";
import {
  coloursOf,
  drawPart,
  frameOf,
  heightOf,
  pictureInWords,
  SIZE,
  stageEnd,
  type Look,
  type Part,
} from "../picture.ts";
import { colorsRead } from "../state.ts";
import { videoOf } from "../video.ts";
import { render } from "./render.ts";
import { closePopover } from "./popover.tsx";

interface Shown {
  /** Which opening it is: each starts as the film was saved. */
  id: number;
  data: PageData;
  title: string;
  /** In seconds, when one was chosen. */
  length?: number;
  /** Whether it plays as it opens. */
  play?: boolean;
  /** The time it opens at, in milliseconds since 1970, else its start. */
  at?: number;
  /** Whether it ends at the present it was made at, where a call not answered still runs. */
  present: boolean;
}
const shown = signal<Shown | null>(null);
opens(shown);
let opened = 0;
let back: HTMLElement | null = null;
/** The video being made, which closing the film stops. */
let making: AbortController | null = null;

/** Shows the film of `data`, an export, over the page, at `at`, playing where
 * `play` says, and ending at the present where `present` or the export says. */
export function openFilm(data: PageData, from: HTMLElement | null = null, play = false, at?: number, present = false) {
  env.adopt($("filmView"), from);
  closePopover("exp");
  back = from;
  // Blanked as a link is, for a video that cannot be taken back. A page that
  // shows the film does not tell whose it is either.
  const { who: _who, ...blanked } = blankedWhole(data, sharedRedactor());
  const film = blanked.init?.film;
  shown.value = {
    id: ++opened,
    data: blanked,
    title: film?.title || titleOf(blanked),
    length: film?.length,
    play,
    at,
    present: present || film?.present === true,
  };
}

/** Takes the film away, and stops the video being made. */
function closeFilm() {
  making?.abort();
  making = null;
  const dialog = $("filmView").querySelector("dialog");
  if (dialog?.open) dialog.close();
  shown.value = null;
}

/** What a film is called first: its session's title, else its project, else how many sessions. */
export function titleOf(d: PageData): string {
  if (d.sessions.length === 1 && !/^Session \S+$/.test(d.sessions[0].title)) return d.sessions[0].title;
  if (d.projects.length === 1) return d.projects[0];
  return `${d.sessions.length.toLocaleString()} sessions`;
}

/** A title as a file's name, on any system. */
const fileName = (title: string) =>
  title
    .replace(/[^\p{L}\p{N} _.-]+/gu, " ")
    .trim()
    .replace(/\s+/g, "-")
    .slice(0, 60) || "film";

const LENGTHS: [number | undefined, string][] = [
  [undefined, "As long as it takes to read"],
  [30, "30 seconds"],
  [60, "1 minute"],
  [120, "2 minutes"],
  [300, "5 minutes"],
];

function FilmView() {
  const s = shown.value;
  return s && <FilmDialog key={s.id} s={s} />;
}

function FilmDialog({ s }: { s: Shown }) {
  const dialog = useRef<HTMLDialogElement>(null),
    close = useRef<HTMLButtonElement>(null),
    videoButton = useRef<HTMLButtonElement>(null),
    wasSavingRef = useRef(false);
  const [title, setTitle] = useState(s.title);
  const [length, setLength] = useState(s.length);
  /** How far the video is, or whether it is being saved. */
  const [saving, setSaving] = useState<number | "saving" | null>(null);
  const [said, setSaid] = useState<{ text: string; failed?: boolean } | null>(null);
  const page = colorsRead.value;
  const colours = useMemo(() => coloursOf(page), [page]);
  const look: Look = useMemo(() => ({ title, colours }), [title, colours]);
  useLayoutEffect(() => {
    dialog.current.showModal();
    close.current.focus();
  }, []);
  // The picture is as tall as the room under the bar and what it says, with
  // its controls in view: the bar takes more lines on a narrow screen.
  useLayoutEffect(() => {
    const d = dialog.current!,
      bar = d.querySelector<HTMLElement>(".bar")!;
    const film = d.querySelector<HTMLElement>(".film")!,
      row = film.querySelector<HTMLElement>(".row")!;
    // In whole pixels: the parts, each a whole number of pixels tall, then fit in it.
    const fit = () => {
      const above = film.getBoundingClientRect().top - d.getBoundingClientRect().top + d.scrollTop;
      d.style.setProperty("--room", `${Math.max(120, Math.floor(d.clientHeight - above - row.offsetHeight - 24))}px`);
    };
    fit();
    // The controls take another line as the picture narrows: they are watched too. Fitted
    // at the next frame, so that a fit is not itself a change the observer waits on.
    let queued = false,
      live = true;
    const observer = new env.ResizeObserver(() => {
      if (queued) return;
      queued = true;
      env.requestAnimationFrame(() => {
        queued = false;
        if (live) fit();
      });
    });
    for (const watched of [d, bar, row]) observer.observe(watched);
    return () => {
      live = false;
      observer.disconnect();
    };
  }, [said]);
  // The button a video was made with gets the focus back, where it held it.
  useLayoutEffect(() => {
    if (saving !== null) wasSavingRef.current = true;
    else if (wasSavingRef.current) {
      wasSavingRef.current = false;
      const root = dialog.current.getRootNode() as Document | ShadowRoot;
      if (!dialog.current.contains(root.activeElement)) videoButton.current?.focus();
    }
  }, [saving]);
  const story = useMemo(() => ({ ...storyOf(s.data), present: s.present }), [s]);
  const startAt = useMemo(() => (s.at === undefined ? undefined : () => s.at!), [s]);
  const film = useMemo(() => filmOf(story, length && length * 1000), [story, length]);

  const done = () => {
    closeFilm();
    (back?.isConnected ? back : $("expBtn"))?.focus();
  };
  // What a page or a link of the film holds: the export, opening on it.
  const kept = (): PageData => ({
    ...s.data,
    init: { ...s.data.init, film: { title, ...(length ? { length } : {}), ...(s.present ? { present: true } : {}) } },
  });
  const saveVideo = async () => {
    const stop = new AbortController();
    making = stop;
    setSaid(null);
    setSaving(0);
    try {
      // Its times are in UTC, so that it does not tell where it was made.
      const video = await videoOf(film, { ...look, zone: "UTC" }, setSaving, stop.signal);
      setSaving("saving");
      await saveExport(video, `${fileName(title)}.mp4`);
    } catch (e) {
      if ((e as Error).name !== "AbortError") setSaid({ text: (e as Error).message, failed: true });
    }
    if (making === stop) making = null;
    setSaving(null);
  };
  const lengths: [number | undefined, string][] = LENGTHS.some(([seconds]) => seconds === length)
    ? LENGTHS
    : [...LENGTHS, [length, `${length!.toLocaleString()} seconds`]];
  return (
    <dialog class="expView filmView" aria-label={`Film: ${title}`} ref={dialog} onCancel={done}>
      <div class="bar">
        <b>Film</b>
        <label>
          {"Title "}
          <input value={title} maxLength={120} onInput={(e) => setTitle(e.currentTarget.value)} />
        </label>
        <label>
          {"Length "}
          <select value={String(length ?? "")} onChange={(e) => setLength(Number(e.currentTarget.value) || undefined)}>
            {lengths.map(([seconds, text]) => (
              <option key={text} value={String(seconds ?? "")}>
                {text}
              </option>
            ))}
          </select>
        </label>
        <span class="note">{nameKnown && keepName.value ? "Your name is kept" : ""}</span>
        <button
          class="btn"
          data-a="page"
          onClick={async () => saveExport(await exportHtml(kept()), `${fileName(title)}.html`)}
        >
          Save as a page
        </button>
        {saving === null ? (
          <button
            class="btn"
            data-a="video"
            ref={videoButton}
            title="In the page's theme, its times in UTC"
            onClick={saveVideo}
          >
            Save as a video
          </button>
        ) : saving === "saving" ? (
          <span class="row">Saving the video…</span>
        ) : (
          <span class="row">
            {"Making the video "}
            <progress value={saving} />
            <button class="btn" data-a="cancel" onClick={() => making?.abort()}>
              Cancel
            </button>
          </span>
        )}
        {env.share !== null && (
          <button
            class="btn"
            data-a="link"
            aria-disabled={linking.value}
            onClick={() => void copyLink(kept(), `Film: ${title}`, (text, failed) => setSaid({ text, failed }))}
          >
            {linking.value ? "Making the link…" : "Copy a link"}
          </button>
        )}
        <button class="btn" data-a="close" ref={close} onClick={done}>
          Close
        </button>
      </div>
      {REPORT && (
        <p class="note warn">
          A report and its film are for the maintainers you send them to, never for a public issue, a gist or a paste
          service.
        </p>
      )}
      {said && (
        <p class={said.failed ? "note warn" : "note"} role={said.failed ? "alert" : "status"}>
          {said.text}
        </p>
      )}
      <Player
        film={film}
        look={look}
        label={`The film of ${look.title}, whose transcript is below`}
        told
        playing={s.play}
        at={startAt}
      />
    </dialog>
  );
}

const SPEEDS = [0.5, 1, 2, 4];
/** How far behind its end a live film may be, in milliseconds, before it plays faster to keep up. */
const CATCH_MS = 3000;

const PARTS: Part[] = ["top", "stage", "bottom"];

/** The player that plays, if one does. */
const playingNow = signal<symbol | null>(null);

/** How large the picture is drawn in a box `width` pixels wide: at full size
 * from a video's width, and at 0.7 of it at the least. */
const scaleIn = (width: number) => Math.min(Math.max(width / SIZE.width, 0.7), 1);

/** Draws a film's picture at a position in the box of its parts, a part on
 * each canvas, with as many pixels as the screen shows of it. The picture is
 * the box's size: its stage fits in every card there is at that position, and
 * scrolls only where they do not fit at the smallest they get. The stage's canvas is as tall as what
 * is in view of it, drawn from where the box is scrolled to: a canvas as tall
 * as a long stage would be too large to draw. */
function paint(box: HTMLElement | null, film: Film, look: Look, position: number) {
  const shown = box?.clientWidth,
    room = box?.clientHeight;
  if (!box || !shown || !room) return;
  const [top, stage, bottom] = PARTS.map((part) => box.querySelector<HTMLCanvasElement>(`[data-part="${part}"]`)!);
  const at = Math.min(position, film.length),
    css = scaleIn(shown),
    frame = frameOf(shown / css, room / css),
    end = stageEnd(film, frame, at);
  const ratio = env.window.devicePixelRatio || 1,
    width = Math.round(shown * ratio);
  // Each part is a whole number of the page's pixels tall, so that they meet
  // with no seam, and all three no taller than the picture: rounded at their
  // edges, the last one down.
  const toStage = heightOf("top", end),
    toBottom = toStage + heightOf("stage", end),
    edges = [
      Math.round(toStage * css),
      Math.round(toBottom * css),
      Math.floor((toBottom + heightOf("bottom", end)) * css),
    ];
  const tall = (part: Part) =>
    Math.max(1, part === "top" ? edges[0] : part === "stage" ? edges[1] - edges[0] : edges[2] - edges[1]);
  const draw = (canvas: HTMLCanvasElement, part: Part, from: number, high: number) => {
    const height = Math.max(1, Math.round(high * ratio));
    if (canvas.width !== width || canvas.height !== height) {
      canvas.setAttribute("width", String(width));
      canvas.setAttribute("height", String(height));
    }
    canvas.style.height = `${high}px`;
    const context = canvas.getContext("2d")!;
    context.setTransform(width / frame.width, 0, 0, (height * css) / high, 0, 0);
    drawPart(context, part, film, at, look, frame, end, from / css, high / css);
  };
  const above = tall("top"),
    below = tall("bottom"),
    whole = tall("stage");
  stage.parentElement!.style.height = `${whole}px`;
  stage.style.top = `${above}px`;
  draw(top, "top", 0, above);
  draw(bottom, "bottom", 0, below);
  const seen = Math.max(1, Math.min(whole, box.clientHeight - above - below));
  draw(stage, "stage", Math.min(box.scrollTop, whole - seen), seen);
}

interface Played {
  film: Film;
  look: Look;
  /** What the picture says to who does not see it. */
  label: string;
  /** Whether that is followed by what it shows, when it does not play. */
  said?: boolean;
  /** The time it starts at, and goes back to when the film changes, else the film's start. */
  at?: () => number;
  /** Takes the time it shows as it changes. */
  onAt?: (time: number) => void;
  /** Whether its transcript is under it. */
  told?: boolean;
  /** Whether it plays as it comes, and how fast. */
  playing?: boolean;
  speed?: number;
  /** Whether it follows the present: at its end, it waits for what comes, rather than stopping. */
  follows?: boolean;
  /** Whether it starts live: it keeps up with what comes, as it does once it reaches its end. */
  live?: boolean;
  /** Takes whether it plays, how fast, and whether it is live, as they change. */
  onState?: (playing: boolean, speed: number, live: boolean) => void;
  /** Where its picture is scrolled to first, once it has its room. */
  scroll?: number;
  /** More controls, after its own. */
  children?: ComponentChildren;
}

/** A film's picture, which leaves nothing out, and its controls. */
export function Player({
  film,
  look,
  label,
  said,
  at,
  onAt,
  told,
  playing: playsFirst = false,
  speed: first = 1,
  follows = false,
  live: livesFirst = false,
  onState,
  scroll = 0,
  children,
}: Played) {
  const startOf = (of: Film) => (at === undefined ? 0 : positionOf(of, at()));
  // Another cut of the same work starts over, or at the time it was at.
  const [cut, setCut] = useState(() => ({ film, start: startOf(film) }));
  const [position, setPosition] = useState(cut.start);
  if (cut.film !== film) {
    const start = startOf(film);
    setCut({ film, start });
    setPosition(start);
  }
  const [playing, setPlaying] = useState(playsFirst);
  // One plays at a time: the replay pauses as the film plays.
  const [me] = useState(() => Symbol("player"));
  const other = playingNow.value;
  useEffect(() => {
    if (!playing) return;
    playingNow.value = me;
    return () => {
      if (playingNow.peek() === me) playingNow.value = null;
    };
  }, [playing, me]);
  useEffect(() => {
    const now = playingNow.peek();
    if (playing && now !== null && now !== me) setPlaying(false);
  }, [other, playing, me]);
  const [speed, setSpeed] = useState(first);
  const parts = useRef<HTMLDivElement>(null);
  const latestRef = useRef({ film, look, position });
  const ended = position >= film.length;
  // Live, from when it reaches its end until it is moved or paused: what comes
  // in the meantime plays faster, the further it is behind.
  const [chasing, setChasing] = useState(livesFirst);
  const live = chasing && playing && follows;
  // Where it follows the present, it waits at its end for what comes, and is
  // live once there. Elsewhere it stops there: a range moved back from the
  // present ends the chase. One that does not follow it for a moment, as new
  // data comes before the range moves on, keeps it: it is behind its end.
  useEffect(() => {
    if (ended && follows && playing && !chasing) setChasing(true);
    if (ended && !follows && (playing || chasing)) {
      setChasing(false);
      setPlaying(false);
    }
  }, [ended, follows, playing, chasing]);
  // Told as it is shown, for new data that comes before the next frame.
  useLayoutEffect(() => onState?.(playing, speed, live), [onState, playing, speed, live]);
  useEffect(() => {
    if (!playing) return;
    let before = performance.now(),
      going = true;
    const next = (now: number) => {
      if (!going) return;
      const passed = Math.min(now - before, 250);
      before = now;
      // The film shown, which may be newer than this loop until its effects run.
      const { length } = latestRef.current.film;
      setPosition((p) => {
        const behind = length - p;
        return Math.min(p + passed * speed * (chasing && follows ? Math.max(1, behind / CATCH_MS) : 1), length);
      });
      env.requestAnimationFrame(next);
    };
    env.requestAnimationFrame(next);
    return () => {
      going = false;
    };
  }, [playing, speed, chasing, follows]);
  // The scroll it is to take, until its parts have their height: hidden, they have none.
  const scrollRef = useRef(scroll);
  const repaint = useCallback(() => {
    const { film, look, position } = latestRef.current,
      box = parts.current;
    paint(box, film, look, position);
    if (box?.clientHeight && scrollRef.current) {
      box.scrollTo({ top: scrollRef.current, behavior: "instant" });
      scrollRef.current = 0;
      paint(box, film, look, position);
    }
  }, []);
  useLayoutEffect(() => {
    latestRef.current = { film, look, position };
    repaint();
  }, [film, look, position, repaint]);
  // Only a move tells the time: a cut that does not reach the time keeps it, for the next.
  // It tells it as it is shown, for new data that comes before the next frame.
  useLayoutEffect(() => {
    if (position !== cut.start) onAt?.(timeOf(film, position));
  }, [film, position, onAt, cut]);
  useLayoutEffect(() => {
    const observer = new env.ResizeObserver(repaint);
    observer.observe(parts.current!);
    return () => observer.disconnect();
  }, [repaint]);
  const play = () => {
    if (ended && !follows) setPosition(0);
    if (playing) setChasing(false);
    setPlaying(!playing);
  };
  // A move by hand leaves the present.
  const seek = useCallback((to: number) => {
    setChasing(false);
    setPosition(to);
  }, []);
  // The transcript stays as it is while the film plays.
  const transcript = useMemo(() => told && <Transcript film={film} onSeek={seek} />, [film, told, seek]);
  return (
    <div class="film">
      <div class="picture">
        {/* The stage scrolls between the header and what is said, which stay in view. */}
        <div
          class="parts"
          ref={parts}
          role="img"
          // A tab stop, to scroll it with the keys.
          tabIndex={0}
          aria-label={said && !playing ? `${label}. ${pictureInWords(film, position, look.zone)}` : label}
          onClick={play}
          onScroll={repaint}
        >
          <canvas data-part="top" />
          <div class="stage">
            <canvas data-part="stage" />
          </div>
          <canvas data-part="bottom" />
        </div>
        {/* Its first picture looks like any other. The button below says it to who does not see this. */}
        {position === 0 && !playing && <span class="start" aria-hidden="true" />}
      </div>
      <div class="row">
        <button class="btn play" data-a="play" onClick={play}>
          {playing ? "Pause" : "Play"}
        </button>
        <input
          type="range"
          aria-label="Position"
          aria-valuetext={stamp.format(timeOf(film, position))}
          min={0}
          max={Math.ceil(film.length)}
          step={100}
          value={position}
          onInput={(e) => seek(Math.min(Number(e.currentTarget.value), film.length))}
        />
        <span class="note length" title={live ? "It keeps up with what comes" : undefined}>
          {live ? "Live" : `${minutes(position)} / ${minutes(film.length)}`}
        </span>
        <label>
          {"Speed "}
          <select value={String(speed)} onChange={(e) => setSpeed(Number(e.currentTarget.value))}>
            {SPEEDS.map((x) => (
              <option key={x} value={String(x)}>{`${x}×`}</option>
            ))}
          </select>
        </label>
        {children}
      </div>
      {transcript}
    </div>
  );
}

interface Told {
  /** The same for the same line, whatever else is told. */
  key: string;
  at: number;
  who: string;
  tool?: string;
  text: string;
  given?: string;
  answer?: string;
}

const STATES = { running: "started", stopped: "stopped", deleted: "deleted" } as const;
const capital = (word: string) => word.charAt(0).toUpperCase() + word.slice(1);

/** All that the film tells, whole, where its picture cuts it short. */
function Transcript({ film, onSeek }: { film: Film; onSeek: (position: number) => void }) {
  const { story } = film;
  const [open, setOpen] = useState(false);
  const told = useMemo((): Told[] => {
    const lines: Omit<Told, "key">[] = [
      ...story.said.map(({ at, actor, by, text }) => ({
        at,
        who: by === "person" ? "Prompt" : story.actors[actor].name,
        text,
      })),
      ...story.calls.map(({ from, actor, tool, detail = "", given, answer, thing, failed }) => ({
        at: from,
        who: story.actors[actor].name,
        tool: thing === undefined ? tool : `${tool} on ${story.things[thing].name}`,
        text: [detail, failed ? "(failed)" : ""].filter(Boolean).join(" "),
        given,
        answer,
      })),
      ...story.made.map(({ at, what, where, text }) => ({
        at,
        who: { commit: "Commit", opened: "Pull request opened", merged: "Pull request merged" }[what],
        text: [where, text].filter(Boolean).join(": "),
      })),
      // What became of each resource, from the first call to it.
      ...story.things.flatMap(({ name, one, life }, thing) => {
        const first = story.calls.find((call) => call.thing === thing)?.from ?? Infinity;
        return life
          .filter(([at]) => at >= first)
          .map(([at, state]) => ({ at, who: `${capital(one || "resource")} ${STATES[state]}`, text: name }));
      }),
    ];
    const met = new Map<string, number>();
    return lines
      .sort((a, b) => a.at - b.at)
      .map((line) => {
        const kind = `${line.at} ${line.tool ?? line.who}`;
        const same = met.get(kind) ?? 0;
        met.set(kind, same + 1);
        return { key: `${kind} ${same}`, ...line };
      });
  }, [story]);
  return (
    <details class="words" onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>Transcript</summary>
      {open && (
        <ol>
          {told.map(({ key, at, who, tool, text, ...whole }) => (
            <li key={key} class={tool && "call"}>
              <button class="btn" onClick={() => onSeek(positionOf(film, at))}>
                {clock.format(at)}
              </button>
              <Line {...whole}>
                <strong>{who}</strong> {tool && <code>{tool}</code>} {text}
              </Line>
            </li>
          ))}
        </ol>
      )}
    </details>
  );
}

/** What one did, and for a call that says more, all of it once it is opened. */
function Line({ given, answer, children }: Pick<Told, "given" | "answer"> & { children: ComponentChildren }) {
  const [open, setOpen] = useState(false);
  if (given === undefined && answer === undefined) return <div>{children}</div>;
  return (
    <details onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>{children}</summary>
      {open && given !== undefined && <Whole name="Arguments">{given}</Whole>}
      {open && answer !== undefined && (
        <>
          <h4>Answer</h4>
          <Whole name="Answer">{answer}</Whole>
        </>
      )}
    </details>
  );
}

/** A text that can be long: it scrolls, also with the keyboard. */
const Whole = ({ name, children }: { name: string; children: string }) => (
  <pre role="group" aria-label={name} tabIndex={0}>
    {children}
  </pre>
);

const clock = new Intl.DateTimeFormat(undefined, { timeStyle: "medium" }),
  stamp = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "medium" });

/** A length as players write it: 1:05. */
function minutes(ms: number): string {
  const seconds = Math.round(ms / 1000);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

/** Puts the film's dialog in its place, shown while there is a film. */
export function mountFilm() {
  render(<FilmView />, $("filmView"));
}
// A surface taken out takes the film away, closed, and stops its video.
env.onLeave(closeFilm);
