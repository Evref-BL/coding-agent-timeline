// The film's picture: a video's leaves out what its stage has no room for,
// the page's leaves nothing out. test/page/film.test.ts draws it in a browser.
import assert from "node:assert/strict";
import test from "node:test";
import { filmOf, type Story } from "../page/film.ts";
import { SIZE, coloursOf, draw, drawPart, heightOf, stageEnd, type Look } from "../page/picture.ts";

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

test("a video leaves out what its stage has no room for, the page nothing", () => {
  const film = filmOf(story(30));
  const video = writing();
  draw(video.canvas, film, film.length, look);
  assert.ok(video.texts.some((text) => /^and \d+ more$/.test(text)));
  assert.ok(video.texts.includes("Commits and pull requests, the last 5"));

  const end = stageEnd(film);
  assert.ok(end > SIZE.height, "the stage grows");
  const page = writing();
  drawPart(page.canvas, "stage", film, film.length, look, end);
  assert.ok(!page.texts.some((text) => text.endsWith("more")));
  for (let i = 0; i < 30; i++)
    for (const name of [`Session ${i}`, `image-${i}`, `Fix ${i}`]) assert.ok(page.texts.includes(name), name);
  assert.ok(page.texts.includes("Commits and pull requests"));
});

test("the page's picture of a film the video holds is the video's", () => {
  const film = filmOf(story(2));
  const end = stageEnd(film);
  assert.equal(
    (["top", "stage", "bottom"] as const).reduce((sum, part) => sum + heightOf(part, end), 0),
    SIZE.height,
  );
  const video = writing();
  draw(video.canvas, film, film.length / 2, look);
  // Each part on its canvas, put where it is in the picture.
  const parts = writing();
  let top = 0;
  for (const part of ["top", "stage", "bottom"] as const) {
    parts.canvas.save();
    parts.canvas.translate(0, top);
    drawPart(parts.canvas, part, film, film.length / 2, look, end);
    parts.canvas.restore();
    top += heightOf(part, end);
  }
  assert.deepEqual(parts.placed, video.placed);
  // Its stage, scrolled: the same, moved up.
  const scrolled = writing();
  scrolled.canvas.translate(0, heightOf("top", end) + 100);
  drawPart(scrolled.canvas, "stage", film, film.length / 2, look, end, 100, 200);
  const stage = writing();
  stage.canvas.translate(0, heightOf("top", end));
  drawPart(stage.canvas, "stage", film, film.length / 2, look, end);
  assert.deepEqual(scrolled.placed, stage.placed);
});
