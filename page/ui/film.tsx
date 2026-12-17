import { env } from "../environment.ts";
// The film of an export, in a dialog over the page: its picture, its
// controls and its transcript, and saving or sharing it. A page or a link
// saved from here holds the export, and opens on its film.

import type { ComponentChildren } from "preact";
import { signal } from "@preact/signals";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import type { PageData } from "../../lib/data.ts";
import { $ } from "../dom.ts";
import { exportHtml, saveExport } from "../export.ts";
import { filmOf, positionOf, storyOf, timeOf, type Film } from "../film.ts";
import { copyLink, linkSaid, linking } from "../links.ts";
import { draw, SIZE } from "../picture.ts";
import { onSystemTheme, shownTheme } from "../theme.ts";
import { videoOf } from "../video.ts";
import { render } from "./render.ts";
import { closePopover } from "./popover.tsx";

interface Shown {
  data: PageData;
  title: string;
  /** In seconds, when one was chosen. */
  length?: number;
}
const shown = signal<Shown | null>(null);
let back: HTMLElement | null = null;

/** Plays the film of `data`, an export, over the page. */
export function openFilm(data: PageData, from: HTMLElement | null = null) {
  const film = data.init?.film;
  env.adopt($("filmView"), from);
  closePopover("exp");
  back = from;
  shown.value = { data, title: film?.title || titleOf(data), length: film?.length };
}

/** What a film is called first: its session's title, else its project, else how many sessions. */
function titleOf(d: PageData): string {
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
  const s = shown.value,
    dialog = useRef<HTMLDialogElement>(null),
    close = useRef<HTMLButtonElement>(null);
  const [title, setTitle] = useState("");
  const [length, setLength] = useState<number>();
  const [saving, setSaving] = useState<{ part: number; stop: AbortController } | null>(null);
  const [problem, setProblem] = useState("");
  const [dark, setDark] = useState(shownTheme() === "dark");
  useLayoutEffect(() => {
    if (!s) return;
    setTitle(s.title);
    setLength(s.length);
    setProblem("");
    setDark(shownTheme() === "dark");
    if (!dialog.current.open) dialog.current.showModal();
    close.current.focus();
  }, [s]);
  useEffect(() => onSystemTheme(() => setDark(shownTheme() === "dark")), []);
  const story = useMemo(() => s && storyOf(s.data), [s]);
  const film = useMemo(() => story && filmOf(story, length && length * 1000), [story, length]);
  if (!s || !film) return null;

  const done = () => {
    saving?.stop.abort();
    if (dialog.current.open) dialog.current.close();
    shown.value = null;
    back?.focus();
  };
  // What a page or a link of the film holds: the export, opening on it.
  const kept = (): PageData => ({
    ...s.data,
    init: { ...s.data.init, film: { title, ...(length ? { length } : {}) } },
  });
  const saveVideo = async () => {
    const stop = new AbortController();
    setProblem("");
    setSaving({ part: 0, stop });
    try {
      const video = await videoOf(film, { title, dark }, (part) => setSaving({ part, stop }), stop.signal);
      await saveExport(video, `${fileName(title)}.mp4`);
    } catch (e) {
      if ((e as Error).name !== "AbortError") setProblem((e as Error).message);
    }
    setSaving(null);
  };
  const said = linkSaid.value;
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
            {LENGTHS.map(([seconds, text]) => (
              <option key={text} value={String(seconds ?? "")}>
                {text}
              </option>
            ))}
          </select>
        </label>
        <span class="note" />
        <button
          class="btn"
          data-a="page"
          onClick={async () => saveExport(await exportHtml(kept()), `${fileName(title)}.html`)}
        >
          Save as a page
        </button>
        {saving ? (
          <span class="row">
            {"Making the video "}
            <progress value={saving.part} />
            <button class="btn" data-a="cancel" onClick={() => saving.stop.abort()}>
              Cancel
            </button>
          </span>
        ) : (
          <button class="btn" data-a="video" title="In the page's theme" onClick={saveVideo}>
            Save as a video
          </button>
        )}
        {env.share !== null && (
          <button
            class="btn"
            data-a="link"
            aria-disabled={linking.value}
            onClick={() => void copyLink(kept(), `Film: ${title}`)}
          >
            {linking.value ? "Making the link…" : "Copy a link"}
          </button>
        )}
        <button class="btn" data-a="close" ref={close} onClick={done}>
          Close
        </button>
      </div>
      {(problem || said) && (
        <p class={problem || said?.failed ? "note warn" : "note"} role={problem || said?.failed ? "alert" : "status"}>
          {problem || said?.text}
        </p>
      )}
      <Player film={film} title={title} dark={dark} />
    </dialog>
  );
}

const SPEEDS = [0.5, 1, 2, 4];

function Player({ film, title, dark }: { film: Film; title: string; dark: boolean }) {
  const [position, setPosition] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState(1);
  const canvas = useRef<HTMLCanvasElement>(null);
  const ended = position >= film.length;
  // Another cut of the same work starts over.
  useLayoutEffect(() => setPosition(0), [film]);
  useEffect(() => {
    if (!playing) return;
    let before = performance.now();
    let frame = requestAnimationFrame(function next(now) {
      const passed = Math.min(now - before, 250);
      before = now;
      setPosition((p) => Math.min(p + passed * speed, film.length));
      frame = requestAnimationFrame(next);
    });
    return () => cancelAnimationFrame(frame);
  }, [playing, speed, film]);
  useEffect(() => {
    if (ended) setPlaying(false);
  }, [ended]);
  useLayoutEffect(() => {
    const el = canvas.current;
    const paint = () => {
      // As many pixels as the screen shows of it.
      const width = Math.round(el.clientWidth * devicePixelRatio) || SIZE.width;
      const height = Math.round((width * SIZE.height) / SIZE.width);
      if (el.width !== width || el.height !== height) {
        el.setAttribute("width", String(width));
        el.setAttribute("height", String(height));
      }
      const context = el.getContext("2d")!;
      context.setTransform(width / SIZE.width, 0, 0, height / SIZE.height, 0, 0);
      draw(context, film, Math.min(position, film.length), { title, dark });
    };
    paint();
    const observer = new ResizeObserver(paint);
    observer.observe(el);
    return () => observer.disconnect();
  }, [film, title, dark, position]);
  const play = () => {
    if (ended) setPosition(0);
    setPlaying(!playing);
  };
  return (
    <div class="film">
      <div class="picture">
        <canvas ref={canvas} role="img" aria-label={`The film of ${title}, whose transcript is below`} onClick={play} />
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
          aria-valuetext={clock.format(timeOf(film, position))}
          min={0}
          max={Math.ceil(film.length)}
          step={100}
          value={position}
          onInput={(e) => setPosition(Math.min(Number(e.currentTarget.value), film.length))}
        />
        <span class="note length">{`${minutes(position)} / ${minutes(film.length)}`}</span>
        <label>
          {"Speed "}
          <select value={String(speed)} onChange={(e) => setSpeed(Number(e.currentTarget.value))}>
            {SPEEDS.map((x) => (
              <option key={x} value={String(x)}>{`${x}×`}</option>
            ))}
          </select>
        </label>
      </div>
      <Transcript film={film} onSeek={setPosition} />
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
    ];
    const met = new Map<string, number>();
    return lines
      .sort((a, b) => a.at - b.at)
      .map((line) => {
        const kind = `${line.at} ${line.tool ?? ""}`;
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

const clock = new Intl.DateTimeFormat(undefined, { timeStyle: "medium" });

/** A length as players write it: 1:05. */
function minutes(ms: number): string {
  const seconds = Math.round(ms / 1000);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

/** Puts the film's dialog in its place, shown while there is a film. */
export function mountFilm() {
  render(<FilmView />, $("filmView"));
}
// A surface taken out takes the film away, closed.
env.onLeave(() => {
  shown.value = null;
});
