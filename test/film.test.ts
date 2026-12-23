// The film of an export: its story, made of the export's data alone, the
// time it is told in, and its video's file. test/page/film.test.ts plays it.
import assert from "node:assert/strict";
import test from "node:test";
import type { PageData } from "../lib/data.ts";
import { cut, filmOf, positionOf, storyOf, tidied, timeOf, type Said, type Story } from "../page/film.ts";
import { mp4, type Colour } from "../page/mp4.ts";

/** When the data's times start, in seconds since 1970. */
const t0 = Date.UTC(2026, 11, 16, 10) / 1000;
const at = (second: number) => (t0 + second) * 1000;
const second = (time: number) => time / 1000 - t0;

/** Data an export could hold: two sessions at work on a shop, a subagent of the
 * first, two Pharo images, a commit and a pull request. A call is its start,
 * tenths, kind, session, flags, tool, detail and turn. */
function shop() {
  const prompt = { k: 0, br: "", tk: [0, 0, 0, 0, 0], m: "", c: 0 };
  return {
    v: 2,
    t0,
    kinds: [{ n: "Other", c: "k1" }],
    projects: ["shop"],
    sessions: [
      { id: "aaaa1111", title: "Fix the basket", p: 0, a: 0, b: 100, cost: 0 },
      { id: "bbbb2222", host: "codex", title: "", p: 0, a: 25, b: 200, cost: 0 },
    ],
    prompts: [
      {
        ...prompt,
        s: 0,
        t: 0,
        e: 80,
        x: "Fix the basket,\n then stop ",
        mx: [
          [12, "Making an **image**."],
          [35, "The total is wrong in `Basket.st`."],
        ],
        a: "Fixed, and the tests run.",
        aa: [79],
      },
      { ...prompt, s: 1, t: 25, e: 55, x: "Export the orders", a: "Nothing to export." },
      { ...prompt, s: 0, k: 4, t: 82, e: 90, x: "The tests in the background ended.", a: "All pass." },
    ],
    tools: ["pharo · image_create", "Agent", "pharo · test_run", "Bash", "pharo · image_stop", "pharo · image_delete"],
    details: ["", "Review the basket", "BasketTest", "ls"],
    calls: [
      [10, 20, 0, 0, 0, 0, 0, 0],
      [15, 10, 0, 0, 0, 1, 1, 0],
      [20, 300, 0, 0, 3, 2, 2, 0],
      [30, 0, 0, 1, 0, 3, 3, 1],
      [40, 0, 0, 1, 4, 3, 3, 1],
      [60, 5, 0, 0, 0, 4, 0, 0],
      [70, 5, 0, 0, 0, 5, 0, -1],
    ].flat(),
    agents: [[0, 1, "agent-a1"]],
    callAgents: [0, 0, 1, 0, 0, 0, 0],
    agentPrompts: [{ g: 0, t: 16, x: "Review it", mx: [[6, "Reading the basket."]], a: "One problem.", aa: [38] }],
    failClasses: ["other"],
    fails: [2, 0, 0, 0],
    failPats: ["a test failed"],
    failMsgs: ["a test failed"],
    compactions: [],
    repos: ["ada/shop"],
    repoProjects: [[0]],
    commitUrls: {},
    commits: [
      [60, 0, "068786108f", "Sum the lines", 0, 0],
      [61, 0, "a0592eb2ed", "Someone else's", -1, -1],
    ],
    prs: [
      {
        r: "ada/shop",
        n: 7,
        x: "Fix the basket's total",
        u: "https://example.org",
        c: null,
        st: "MERGED",
        dr: false,
        k: 0,
        ad: 3,
        de: 1,
        a: 64,
        m: 98,
        s: 0,
      },
    ],
    releases: [],
    plugins: {
      pharo: {
        label: "Pharo",
        kinds: [{ n: "Pharo", c: "k0", calls: [0, 2, 5, 6] }],
        resources: [
          {
            key: "images",
            name: "Pharo images",
            one: "image",
            many: "images",
            how: [""],
            items: [
              { n: "fix", p: 0, c: 10, d: 70, l: 70, r: [[10, 60]] },
              { n: "probe", p: 0, c: 40, d: null, l: 40, r: [[40, 40, 1]] },
            ],
            calls: [0, 0, 0, 2, 0, 0, 5, 0, 0, 6, 0, 0],
          },
        ],
      },
    },
  };
}
const data = shop() as unknown as PageData;

test("a story tells what each session and subagent said, called and made", () => {
  const story = storyOf(data);
  assert.deepEqual(story.actors, [
    { name: "Fix the basket", host: "claude", project: "shop" },
    // Done when the call that started it was answered.
    { name: "Review the basket", of: 0, done: (t0 + 16) * 1000, host: "claude", project: "shop" },
    { name: "Session", host: "codex", project: "shop" },
  ]);
  assert.deepEqual(
    story.said.map(({ at, actor, by, text }) => [second(at), actor, by, text]),
    [
      [0, 0, "person", "Fix the basket, then stop"],
      [12, 0, "agent", "Making an image."],
      [22, 1, "agent", "Reading the basket."],
      [25, 2, "person", "Export the orders"],
      [35, 0, "agent", "The total is wrong in Basket.st."],
      [54, 1, "agent", "One problem."],
      [55, 2, "agent", "Nothing to export."],
      [79, 0, "agent", "Fixed, and the tests run."],
      [90, 0, "agent", "All pass."],
    ],
  );
  assert.deepEqual(
    story.calls.map(({ from, to, actor, tool, detail, thing, failed }) => [
      second(from),
      to === undefined ? undefined : second(to),
      actor,
      tool,
      detail,
      thing,
      failed,
    ]),
    [
      [10, 12, 0, "image_create", undefined, 0, undefined],
      [15, 16, 0, "Agent", "Review the basket", undefined, undefined],
      [20, 50, 1, "test_run", "BasketTest", 0, true],
      [30, 30, 2, "Bash", "ls", undefined, undefined],
      // It was never answered.
      [40, undefined, 2, "Bash", "ls", undefined, undefined],
      [60, 60.5, 0, "image_stop", undefined, 0, undefined],
      [70, 70.5, 0, "image_delete", undefined, 0, undefined],
    ],
  );
  // Someone else's commit is no one's work in the story.
  assert.deepEqual(
    story.made.map(({ at, what, where, text }) => [second(at), what, where, text]),
    [
      [60, "commit", "0687861", "Sum the lines"],
      [64, "opened", "ada/shop#7", "Fix the basket's total"],
      [98, "merged", "ada/shop#7", "Fix the basket's total"],
    ],
  );
  assert.deepEqual([second(story.from), second(story.to)], [0, 98]);
});

test("a resource's life is told by its runs, and only the resources called are in the story", () => {
  const { things, kinds } = storyOf(data);
  assert.deepEqual(kinds, ["Pharo images"]);
  assert.deepEqual(things, [
    {
      name: "fix",
      one: "image",
      life: [
        [at(10), "running"],
        [at(60), "stopped"],
        [at(70), "deleted"],
      ],
    },
  ]);
});

test("the story holds what the export holds, and nothing it left out", () => {
  // As Export leaves the texts out: the prompts, the answers, the titles, the details and the subjects.
  const d = shop();
  const left = {
    ...d,
    sessions: d.sessions.map((s) => ({ ...s, title: "Session " + s.id })),
    prompts: d.prompts.map((p) => ({ ...p, x: "", a: undefined, mx: undefined })),
    agentPrompts: d.agentPrompts.map((p) => ({ ...p, x: "", a: undefined, mx: undefined })),
    details: [""],
    calls: d.calls.map((n, i) => (i % 8 === 6 ? 0 : n)),
    commits: d.commits.map(([w, r, h, , s, p]) => [w, r, h, "", s, p]),
    prs: d.prs.map((p) => ({ ...p, x: "" })),
  } as unknown as PageData;
  const story = storyOf(left);
  assert.deepEqual(story.said, []);
  assert.deepEqual(
    story.actors.map(({ name }) => name),
    ["Session aaaa1111", "Subagent", "Session bbbb2222"],
  );
  assert.doesNotMatch(JSON.stringify(story), /basket|Basket|Making|"ls"|Sum|orders|export/);
});

test("a call is told whole where the export holds its arguments and answer", () => {
  const d = shop();
  const args: unknown[] = d.callAgents.map(() => null);
  const answers: (string | null)[] = args.map(() => null);
  args[1] = { description: "Review the basket", prompt: "Review it.\nLook at the total." };
  answers[1] = "One problem.";
  args[2] = { classes: ["BasketTest"], image: "fix" };
  answers[2] = "1 failure:\n  BasketTest>>testTotal";
  args[3] = { command: "ls" };
  answers[4] = "never told";
  const { calls } = storyOf({ ...d, depth: { args, answers } } as unknown as PageData);
  assert.deepEqual(
    calls.map(({ given, answer }) => [given, answer]),
    [
      [undefined, undefined],
      ["description: Review the basket\nprompt:\nReview it.\nLook at the total.", "One problem."],
      ['classes:\n[\n  "BasketTest"\n]\nimage: fix', "1 failure:\n  BasketTest>>testTotal"],
      // An argument that says no more than the detail is not told again.
      [undefined, undefined],
      // A call never answered has no answer.
      [undefined, undefined],
      [undefined, undefined],
      [undefined, undefined],
    ],
  );
});

test("data without plugins, subagents or anything said is told too", () => {
  const { plugins: _p, agents: _a, callAgents: _c, agentPrompts: _g, ...d } = shop();
  const story = storyOf({ ...d, prompts: [], commits: [], prs: [] } as unknown as PageData);
  assert.equal(story.calls.length, 7);
  assert.deepEqual([story.things, story.kinds, story.said, story.made], [[], [], [], []]);
  // Without its list, a subagent's call still says that a subagent made it.
  assert.deepEqual(
    story.actors.map(({ name, of }) => [name, of]),
    [
      ["Fix the basket", undefined],
      ["Subagent", 0],
      ["Session", undefined],
    ],
  );
  const empty = storyOf({ ...d, calls: [], prompts: [], commits: [], prs: [] } as unknown as PageData);
  assert.deepEqual([empty.actors, empty.from, empty.to], [[], at(0), at(0)]);
});

test("a text is told on one line, without its marks", () => {
  for (const [text, expected] of [
    ["# Title\n\n- **one**\n- `two`", "Title one two"],
    ["See [the docs](https://example.org/a) first.", "See the docs first."],
    ["See [PR 7](https://example.org/[redacted user]/shop/pull/7).", "See PR 7."],
    ['<pasted_content id="1">log</pasted_content> why?', "log why?"],
    ["2 * 3 - 1", "2 * 3 - 1"],
  ])
    assert.equal(tidied(text), expected);
});

// ---- Its time ---------------------------------------------------------------

const story = storyOf(data);
const readMs = (text: string) => Math.min(Math.max(1400 + 38 * text.length, 2200), 7000);

/** A story of nothing but what is said, at those seconds. */
function saying(...seconds: number[]): Story {
  const said = seconds.map((at, i): Said => ({ at: at * 1000, actor: 0, by: "agent", text: `Step ${i} is done.` }));
  return { ...story, from: 0, to: 4000_000, calls: [], made: [], said };
}

test("each caption stays as long as it takes to read", () => {
  const { captions, length } = filmOf(story);
  assert.deepEqual(
    captions.map(({ text }) => text),
    story.said.map(({ text }) => text),
  );
  for (const [i, { from, to, text }] of captions.entries()) {
    assert.ok(to - from >= readMs(text) - 1, `${text} stays ${to - from} ms`);
    assert.equal(to, captions[i + 1]?.from ?? length);
  }
});

test("a film goes forward, from the first thing done to the last", () => {
  const film = filmOf(story);
  const times = Array.from({ length: 200 }, (_, i) => timeOf(film, (film.length * i) / 199));
  assert.equal(times[0], story.from);
  assert.equal(times.at(-1), story.to);
  assert.ok(times.every((time, i) => i === 0 || times[i - 1] <= time));
  assert.ok(film.calls.every(({ shown: [from, to] }) => 0 <= from && from < to));
});

test("a short call is seen in its own time, not in the wait after it", () => {
  const t = Date.UTC(2026, 10, 2, 9);
  const film = filmOf({
    from: t,
    to: t + 3_602_000,
    actors: [{ name: "Fix the price list", host: "claude" }],
    things: [],
    kinds: [],
    calls: [{ actor: 0, tool: "Bash", from: t, to: t + 2000 }],
    said: [],
    made: [],
  } as unknown as Story);
  const [call] = film.calls;
  assert.ok(call.shown[1] - call.shown[0] >= 900, "long enough to be seen");
  // Twenty minutes later, it no longer runs.
  assert.ok(positionOf(film, t + 1_200_000) >= call.shown[1]);
});

test("a film takes the time asked, and leaves out what could not be read in it", () => {
  for (const length of [10_000, 30_000, 120_000]) assert.ok(Math.abs(filmOf(story, length).length - length) < 1);
  // Also where the last words would take longer to read than the film is asked to last.
  const late = saying(0, 1);
  late.said.push(...Array.from({ length: 5 }, () => ({ ...late.said[1], text: "Many words. ".repeat(18) })));
  assert.equal(filmOf(late, 30_000).length, 30_000);
  const film = filmOf(saying(...Array.from({ length: 200 }, (_, i) => i * 20)), 30_000);
  // As many as can be read: one each 1.2 seconds or more.
  assert.ok(15 < film.captions.length && film.captions.length < 26, `${film.captions.length} captions`);
  assert.equal(film.captions.at(-1)?.text, "Step 199 is done.");
  assert.ok(film.captions.every(({ from, to, text }) => to - from > readMs(text) / 2));
});

test("captions keep up with the film, however much was said", () => {
  const many = saying(...Array.from({ length: 400 }, (_, i) => i * 60));
  const said = many.said.map((each) => ({ ...each, by: "person" as const }));
  const film = filmOf({ ...many, said, to: 400 * 60_000 });
  assert.equal(film.captions.at(-1)?.text, "Step 399 is done.");
  for (const { at, from } of film.captions) assert.ok(timeOf(film, from - 4100) <= at, "a caption comes soon after");
});

test("a subagent whose starting call is not answered has no time it was done", () => {
  const d = shop();
  d.calls[1 * 8 + 4] = 4;
  assert.equal(storyOf(d as unknown as PageData).actors[1].done, undefined);
});

test("a subagent's answer comes after its work, where the data do not say when", () => {
  const d = shop();
  const { aa: _aa, ...prompt } = d.agentPrompts[0];
  const story = storyOf({ ...d, agentPrompts: [prompt] } as unknown as PageData);
  // Its call ran from 20 to 50.
  assert.deepEqual(
    story.said.filter(({ text }) => text === "One problem.").map(({ at }) => second(at)),
    [50],
  );
});

test("a pull request opened before the range is not opened in its film", () => {
  const d = shop();
  const story = storyOf({ ...d, prs: [{ ...d.prs[0], a: 0 }] } as unknown as PageData);
  assert.deepEqual(
    story.made.map(({ what }) => what),
    ["commit", "merged"],
  );
});

test("a film of one moment lasts as long as asked", () => {
  const only = saying(0);
  assert.equal(filmOf({ ...only, to: only.from }, 30_000).length, 30_000);
});

test("a film that nobody asked a length for stays short", () => {
  assert.equal(Math.round(filmOf(saying(...Array.from({ length: 900 }, (_, i) => i))).length), 180_000);
});

test("a story of one thing has a film", () => {
  for (const only of [saying(0), { ...saying(), to: 0 }]) {
    const { length, captions } = filmOf({ ...only, to: only.from });
    assert.ok(length >= 2000);
    assert.equal(captions.length, only.said.length);
  }
});

test("a long text is cut where a sentence ends, else a word", () => {
  assert.equal(cut("Short."), "Short.");
  assert.equal(cut(`${"a".repeat(100)}. ${"b".repeat(200)}`), `${"a".repeat(100)}.`);
  const words = cut("word ".repeat(100));
  assert.ok(words.length <= 230 && words.endsWith("word…"));
  assert.equal(cut("x".repeat(300)).length, 231);
});

// ---- Its video's file ---------------------------------------------------------

/** The boxes of an MP4 file, by path, each with its body. */
function boxes(file: Uint8Array, from = 0, to = file.length, path = ""): Map<string, Uint8Array> {
  const found = new Map<string, Uint8Array>();
  const view = new DataView(file.buffer, file.byteOffset, file.byteLength);
  const parents = new Set(["moov", "trak", "mdia", "minf", "dinf", "stbl"]);
  for (let at = from; at < to;) {
    const size = view.getUint32(at),
      type = String.fromCharCode(...file.subarray(at + 4, at + 8)),
      here = path + "/" + type;
    assert.ok(size >= 8 && at + size <= to, `${here} fits in its parent`);
    found.set(here, file.subarray(at + 8, at + size));
    if (parents.has(type)) for (const [p, b] of boxes(file, at + 8, at + size, here)) found.set(p, b);
    at += size;
  }
  return found;
}

test("a video's file holds its samples where its header says, one frame each", () => {
  const samples = [5, 3, 4, 7].map((n, i) => ({ data: new Uint8Array(n).fill(i + 1), key: i % 2 === 0 }));
  const avcC = new Uint8Array([1, 100, 0, 40, 255]);
  const file = mp4(samples, { width: 1920, height: 1080, perSecond: 30, entry: "avc1", description: avcC });
  const found = boxes(file);
  assert.deepEqual(
    [...found.keys()].filter((p) => p.split("/").length === 2),
    ["/ftyp", "/moov", "/mdat"],
  );
  const word = (path: string, at: number) =>
    new DataView(found.get(path)!.buffer).getUint32(found.get(path)!.byteOffset + at);
  const stbl = "/moov/trak/mdia/minf/stbl";
  // The chunk starts where the samples do, in the order they came.
  const offset = word(stbl + "/stco", 8);
  assert.deepEqual(
    [...file.subarray(offset, offset + 19)],
    samples.flatMap((s) => [...s.data]),
  );
  assert.deepEqual(
    [1, 2, 3, 4].map((i) => word(stbl + "/stsz", 8 + 4 * i)),
    [4, 5, 3, 4, 7].slice(1),
  );
  assert.deepEqual([word(stbl + "/stss", 4), word(stbl + "/stss", 8), word(stbl + "/stss", 12)], [2, 1, 3]);
  // 4 frames at 30 a second, in the movie's milliseconds and the track's 90 kHz.
  assert.equal(word("/moov/mvhd", 16), 133);
  assert.equal(word("/moov/trak/mdia/mdhd", 16), 12_000);
  const entry = found.get(stbl + "/stsd")!;
  assert.equal(String.fromCharCode(...entry.subarray(12, 16)), "avc1");
  assert.deepEqual([...entry.subarray(entry.length - 5)], [...avcC]);
  const vp9 = boxes(mp4(samples, { width: 1920, height: 1080, perSecond: 30, entry: "vp09" })).get(stbl + "/stsd")!;
  assert.equal(String.fromCharCode(...vp9.subarray(12, 16)), "vp09");
});

test("a VP9 video's colours are those its encoder says", () => {
  const samples = [{ data: new Uint8Array(3), key: true }];
  /** The bit depth, chroma and range, then the primaries, transfer and matrix. */
  const colours = (colour?: Colour) => {
    const file = mp4(samples, { width: 1920, height: 1080, perSecond: 30, entry: "vp09", colour });
    const at = Buffer.from(file).indexOf("vpcC") + 4 + 4 + 2;
    return [...file.subarray(at, at + 4)];
  };
  // As an encoder says, here in full range with sRGB's transfer.
  assert.deepEqual(
    colours({ fullRange: true, primaries: "bt709", transfer: "iec61966-2-1", matrix: "bt709" }),
    [0x83, 1, 13, 1],
  );
  assert.deepEqual(colours(), [0x82, 1, 1, 1]);
});
