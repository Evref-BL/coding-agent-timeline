// The film's picture: a video's leaves out what its stage has no room for,
// the page's fits every card in. test/page/film.test.ts draws it in a browser.
import assert from "node:assert/strict";
import test from "node:test";
import { filmOf, positionOf, type Story } from "../page/film.ts";
import { SIZE, coloursOf, draw, drawPart, frameOf, heightOf, stageEnd, type Look } from "../page/picture.ts";

const t0 = Date.UTC(2026, 11, 16, 10);
const colour = new Proxy({}, { get: () => "#000" }) as Record<string, string>;
const look: Look = { title: "Shop", colours: coloursOf(colour) };

/** `sessions` sessions, each calling a resource of its own once, a second apart, and a commit each. */
function story(sessions: number): Story {
  const range = Array.from({ length: sessions }, (_, i) => i);
  return {
    from: t0,
    to: t0 + sessions * 1000,
    actors: range.map((i) => ({ name: `Session ${i}`, host: "claude", project: "shop" })),
    things: range.map((i) => ({ name: `image-${i}`, one: "image", life: [] })),
    kinds: ["images"],
    calls: range.map((i) => ({ actor: i, tool: "evaluate", thing: i, from: t0 + i * 1000, to: t0 + i * 1000 + 500 })),
    said: [],
    made: range.map((i) => ({ at: t0 + i * 1000 + 600, actor: i, what: "commit", text: `Fix ${i}`, where: `${i}` })),
  };
}

/** A canvas that keeps the texts written on it, each as wide as 8 pixels a
 * character, and where: the place it is written at, as the canvas's
 * translations and scales move it. */
function writing() {
  const texts: string[] = [];
  const placed: string[] = [];
  let m = [1, 0, 0, 1, 0, 0];
  const saved: number[][] = [];
  const calls: Record<string, (...args: number[]) => unknown> = {
    save: () => saved.push([...m]),
    restore: () => (m = saved.pop() ?? m),
    translate: (x, y) => (m = [m[0], m[1], m[2], m[3], m[4] + m[0] * x + m[2] * y, m[5] + m[1] * x + m[3] * y]),
    scale: (x, y) => (m = [m[0] * x, m[1] * x, m[2] * y, m[3] * y, m[4], m[5]]),
    measureText: (text) => ({ width: String(text).length * 8 }),
  };
  const canvas = new Proxy(
    {},
    {
      get: (_, key) =>
        key === "fillText"
          ? (text: string, x: number, y: number) => {
              texts.push(text);
              placed.push(
                `${text} @${Math.round(m[0] * x + m[2] * y + m[4])},${Math.round(m[1] * x + m[3] * y + m[5])}`,
              );
            }
          : (calls[key as string] ?? (() => {})),
      set: () => true,
    },
  ) as unknown as CanvasRenderingContext2D;
  return { canvas, texts, placed };
}

/** Where a text was written, from what `writing` kept: its place, or undefined. */
const whereIs = (placed: string[], text: string) => {
  const found = placed.find((each) => each.startsWith(`${text} @`));
  if (!found) return undefined;
  const [x, y] = found
    .slice(found.lastIndexOf("@") + 1)
    .split(",")
    .map(Number);
  return { x, y };
};

test("a video leaves out what its stage has no room for, the page none", () => {
  const film = filmOf(story(30));
  const video = writing();
  draw(video.canvas, film, film.length, look);
  assert.ok(video.texts.some((text) => /^and \d+ more$/.test(text)));
  assert.ok(video.texts.includes("Commits and pull requests, the last 5"));

  // At the video's size, 30 sessions do not fit even at half size: the stage grows.
  const frame = frameOf();
  const end = stageEnd(film, frame, film.length);
  assert.ok(end > frame.bottom, "the stage grows");
  const page = writing();
  drawPart(page.canvas, "stage", film, film.length, look, frame, end);
  assert.ok(!page.texts.some((text) => text.endsWith("more")));
  for (let i = 0; i < 30; i++)
    for (const name of [`Session ${i}`, `image-${i}`]) assert.ok(page.texts.includes(name), name);
  // The commits take the room the images leave, the last ones first.
  assert.ok(page.texts.includes("Fix 29"));
  assert.ok(page.texts.some((text) => /^Commits and pull requests, the last \d+$/.test(text)));
});

test("the page fits the cards of a taller picture in, with no scroll", () => {
  const film = filmOf(story(12));
  const frame = frameOf(1280, 1000);
  assert.equal(stageEnd(film, frame, film.length), frame.bottom);
  assert.equal(
    (["top", "stage", "bottom"] as const).reduce((sum, part) => sum + heightOf(part, frame.bottom), 0),
    frame.height,
  );
  const page = writing();
  drawPart(page.canvas, "stage", film, film.length, look, frame, frame.bottom);
  for (let i = 0; i < 12; i++) assert.ok(page.texts.includes(`Session ${i}`));
  // A wider picture has wider columns, not larger text.
  const wide = frameOf(1800, 1000);
  assert.ok(wide.left > frame.left && wide.right >= frame.right);
});

test("a resource sits beside who called it", () => {
  const film = filmOf({ ...story(9), made: [] });
  const frame = frameOf(1280, 1200);
  const page = writing();
  drawPart(page.canvas, "stage", film, film.length, look, frame, frame.bottom);
  for (const i of [0, 4, 8]) {
    const session = whereIs(page.placed, `Session ${i}`)!,
      image = whereIs(page.placed, `image-${i}`)!;
    assert.ok(Math.abs(session.y - image.y) < 30, `image-${i} at ${image.y}, its session at ${session.y}`);
  }
});

test("a subagent leaves the stage once it is done, and its session counts it", () => {
  const base = story(1);
  const film = filmOf({
    ...base,
    to: t0 + 60_000,
    actors: [...base.actors, { name: "Helper", of: 0, host: "claude", project: "shop" }],
    calls: [
      { actor: 1, tool: "Bash", from: t0 + 100, to: t0 + 200 },
      ...base.calls,
      { actor: 0, tool: "Bash", from: t0 + 59_000, to: t0 + 59_500 },
    ].sort((a, b) => a.from - b.from),
  });
  const frame = frameOf();
  const early = writing();
  const helps = film.calls.find(({ actor }) => actor === 1)!;
  drawPart(early.canvas, "stage", film, helps.shown[0] + 100, look, frame, frame.bottom);
  assert.ok(early.texts.includes("Helper"));
  const late = writing();
  drawPart(late.canvas, "stage", film, film.length, look, frame, frame.bottom);
  assert.ok(!late.texts.includes("Helper"));
  assert.ok(late.texts.some((text) => text.endsWith("1 subagent done")));
});

test("a page's picture at a size is drawn in parts, its stage scrolled as moved up", () => {
  const film = filmOf(story(2));
  const frame = frameOf(1100, 640);
  const end = stageEnd(film, frame, film.length / 2);
  const scrolled = writing();
  scrolled.canvas.translate(0, heightOf("top", end) + 100);
  drawPart(scrolled.canvas, "stage", film, film.length / 2, look, frame, end, 100, 200);
  const stage = writing();
  stage.canvas.translate(0, heightOf("top", end));
  drawPart(stage.canvas, "stage", film, film.length / 2, look, frame, end);
  assert.deepEqual(scrolled.placed, stage.placed);
  // At the video's size, its parts are the video's.
  const video = writing();
  draw(video.canvas, film, film.length / 2, look);
  const top = writing();
  drawPart(top.canvas, "top", film, film.length / 2, look, frameOf(), stageEnd(film, frameOf(), film.length / 2));
  assert.deepEqual(top.placed, video.placed.slice(0, top.placed.length));
  assert.equal(SIZE.height, frameOf().height);
});

test("a session and its resource leave the stage after an hour of rest, and come back as it works", () => {
  const hour = 3_600_000;
  const film = filmOf({
    from: t0,
    to: t0 + 4 * hour,
    actors: [0, 1].map((i) => ({ name: `Session ${i}`, host: "claude", project: "shop" })),
    things: [0, 1].map((i) => ({ name: `image-${i}`, one: "image", life: [] })),
    kinds: ["images"],
    calls: [
      { actor: 0, tool: "evaluate", thing: 0, from: t0, to: t0 + 500 },
      { actor: 1, tool: "evaluate", thing: 1, from: t0 + 1.5 * hour, to: t0 + 1.5 * hour + 500 },
      { actor: 0, tool: "evaluate", thing: 0, from: t0 + 3 * hour, to: t0 + 3 * hour + 500 },
    ],
    said: [],
    made: [],
  });
  const frame = frameOf();
  const at = (time: number) => {
    const page = writing();
    drawPart(page.canvas, "stage", film, positionOf(film, time), look, frame, frame.bottom);
    return page.texts;
  };
  const resting = at(t0 + 2 * hour);
  assert.ok(!resting.includes("Session 0") && !resting.includes("image-0"));
  assert.ok(resting.includes("Session 1") && resting.includes("image-1"));
  const back = at(t0 + 3 * hour + 400);
  assert.ok(back.includes("Session 0") && back.includes("image-0"));
  assert.ok(!back.includes("Session 1") && !back.includes("image-1"));
  // Two cards fit: the stage does not scroll.
  assert.equal(stageEnd(film, frame, positionOf(film, t0 + 2 * hour)), frame.bottom);
});

const hour = 3_600_000;

/** A session that starts a subagent and calls an image, as a story of
 * `hours`, and what its stage says at a time: at Infinity, its last picture. */
function helped(hours: number, present: boolean, done: number | null, ...calls: Story["calls"]) {
  const film = filmOf({
    from: t0,
    to: t0 + hours * hour,
    present,
    actors: [
      { name: "Session 0", host: "claude", project: "shop" },
      { name: "Helper", of: 0, done, host: "claude", project: "shop" },
    ],
    things: [{ name: "image-0", one: "image", life: [] }],
    kinds: ["images"],
    calls,
    said: [],
    made: [],
  });
  const frame = frameOf();
  return (time: number) => {
    const page = writing();
    const position = time === Infinity ? film.length : positionOf(film, time);
    drawPart(page.canvas, "stage", film, position, look, frame, frame.bottom);
    return page.texts;
  };
}

test("at the present, a subagent stays while its start or a call of its own runs, and a call of hours keeps its session", () => {
  // The call that started it is not answered.
  const started = helped(
    3,
    true,
    null,
    { actor: 0, tool: "Agent", from: t0, to: undefined },
    { actor: 1, tool: "Bash", from: t0 + 1000, to: t0 + 2000 },
    { actor: 0, tool: "evaluate", thing: 0, from: t0 + 3000, to: t0 + 2 * hour },
  );
  for (const time of [t0 + 1.5 * hour, Infinity]) {
    const texts = started(time);
    assert.ok(texts.includes("Helper"), String(time - t0));
    assert.ok(!texts.some((text) => text.endsWith("done")));
  }
  // An hour and a half into a call of two hours, its session and its image are there.
  const during = started(t0 + 1.5 * hour);
  assert.ok(during.includes("Session 0") && during.includes("image-0"));
  // Started in the background, answered at once: a call of its own runs.
  const background = helped(
    3,
    true,
    t0 + 500,
    { actor: 0, tool: "Agent", from: t0, to: t0 + 500 },
    { actor: 1, tool: "Bash", from: t0 + 1000, to: undefined },
  );
  assert.ok(background(Infinity).includes("Helper"));
});

test("elsewhere, a call not answered was stopped: its subagent and its session leave", () => {
  const stopped = helped(
    5,
    false,
    null,
    { actor: 0, tool: "Agent", from: t0, to: undefined },
    { actor: 1, tool: "Bash", from: t0 + 1000, to: undefined },
  );
  assert.ok(stopped(t0 + 1500).includes("Helper"));
  const end = stopped(Infinity);
  assert.ok(!end.includes("Helper") && !end.includes("Session 0"));
});

test("a resource fades out as it leaves, and is not drawn once gone", () => {
  const film = filmOf({
    ...story(1),
    to: t0 + 3 * hour,
    calls: [{ actor: 0, tool: "evaluate", thing: 0, from: t0, to: t0 + 500 }],
    made: [],
  });
  const frame = frameOf();
  const leaves = positionOf(film, t0 + 500 + hour);
  const drawn = (position: number) => {
    const page = writing();
    drawPart(page.canvas, "stage", film, position, look, frame, frame.bottom);
    return page.texts.includes("image-0");
  };
  assert.ok(drawn(leaves - 100));
  for (const after of [100, 200, 300]) assert.ok(!drawn(leaves + after), `${after} ms after`);
});
