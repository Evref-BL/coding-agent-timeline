// What the page shows in each view, in an export and in a session's report:
// it is to stay what test/fixture/expected/page.json holds, and nothing it
// runs to throw. UPDATE_EXPECTED=1 rewrites page.json when a change is meant
// to change it.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { test } from "@playwright/test";
import { writePage } from "../../lib/build.ts";
import type { PageData } from "../../lib/data.ts";
import {
  setUp,
  page,
  errors,
  tmp,
  usePage,
  open,
  view,
  expectView,
  tooltips,
  press,
  saveExport,
  exported,
  context,
  ROOT,
} from "./helpers.ts";

/** A report's data: a page's, with its evidence and what it holds in depth. */
type Report = PageData & Required<Pick<PageData, "evidence" | "depth" | "compactions" | "apiErrors">>;

setUp();

test("the counts are one live region, read whole where one changes", async () => {
  const stats = page.locator("#stats");
  assert.equal(await stats.getAttribute("aria-live"), "polite");
  assert.equal(await stats.getAttribute("aria-atomic"), "true");
});

test("it opens on the last week, and each range shows its own counts", async () => {
  await expectView("open");
  for (const name of ["All", "Day", "Hour", "Week"]) {
    await press(name);
    await expectView(name);
  }
});

test("a project, the subagents and the notifications filter what it counts", async () => {
  await press("All");
  await page.selectOption("#project", { label: "lab" });
  await expectView("project lab");
  await page.selectOption("#project", { index: 0 });
  await page.locator('[data-mark="subagent"]').click();
  await expectView("no subagents");
  await page.locator('[data-mark="subagent"]').click();
  await page.locator('[data-mark="+notification"]').click();
  await expectView("notifications");
  await page.locator('[data-mark="+notification"]').click();
});

test("a filter keeps the sessions that pass it, counted alone, and one it cannot read keeps them all", async () => {
  const filter = async (text: string) => {
    await page.fill("#filter", text);
    await page.locator("#filter").press("Enter");
  };
  await press("All");
  const all = await view();
  await filter("host:codex");
  await expectView("filter host:codex");
  assert.match((await view()).panel, /Sessions · 2 /);
  await filter("duration:>1h");
  assert.match((await view()).panel, /Sessions · 2 /);
  assert.equal(await page.locator("#filter").getAttribute("aria-invalid"), null);
  await filter("model:opus-5.5 OR failed:>2");
  await expectView("filter model or failed");
  assert.equal(await page.locator("#filter").getAttribute("aria-invalid"), null);
  await filter("hots:codex");
  assert.equal(await page.locator("#filter").getAttribute("aria-invalid"), "true");
  assert.match(await page.locator("#filterNote").innerText(), /^The filter has no field "hots": the fields are host, /);
  assert.deepEqual(await view(), all);
  await filter("");
  assert.equal(await page.locator("#filterNote").innerText(), "");
  assert.deepEqual(await view(), all);
});

test("a valid filter counts its kept sessions, without changing the field size", async () => {
  await press("All");
  const width = await page.locator("#filter").evaluate((el) => el.getBoundingClientRect().width);
  await page.fill("#filter", "host:codex");
  await page.locator("#filter").press("Enter");
  const count = page.locator(".filter-count");
  assert.equal(await count.innerText(), "2 of 9");
  assert.equal(await page.locator("#filter").getAttribute("title"), "2 of 9 sessions kept");
  assert.equal(await page.locator("#filter").evaluate((el) => el.getBoundingClientRect().width), width);
  // The query's text stops before the count.
  const room = await page.locator("#filter").evaluate((el) => {
    const field = el.getBoundingClientRect(),
      shown = document.querySelector(".filter-count")!.getBoundingClientRect();
    return { textEnd: field.right - parseFloat(getComputedStyle(el).paddingRight), countStart: shown.left };
  });
  assert.ok(room.textEnd <= room.countStart, "the query's text runs under the count");

  await page.fill("#filter", "hots:codex");
  await page.locator("#filter").press("Enter");
  assert.equal(await count.count(), 0);
  await page.fill("#filter", "");
  await page.locator("#filter").press("Enter");
  assert.equal(await count.count(), 0);
});

test("a filter that keeps no sessions labels the timeline and panel until cleared", async () => {
  await press("All");
  await view();
  const before = await page.locator("#panel").innerText();
  await page.evaluate(() => {
    const proto = CanvasRenderingContext2D.prototype,
      fillText = Object.getOwnPropertyDescriptor(proto, "fillText")!.value as (
        this: CanvasRenderingContext2D,
        text: string,
        x: number,
        y: number,
        maxWidth?: number,
      ) => void;
    proto.fillText = function (text, x, y, maxWidth) {
      if (text === "No session matches the filter") this.canvas.dataset.emptyMessage = "true";
      Reflect.apply(fillText, this, maxWidth === undefined ? [text, x, y] : [text, x, y, maxWidth]);
    };
  });
  await page.fill("#filter", "cost:>1000000");
  await page.locator("#filter").press("Enter");
  assert.equal(await page.locator("#tl").getAttribute("data-empty-message"), "true");
  assert.deepEqual(await page.locator("#panel .meta").allTextContents(), ["No session matches the filter."]);
  await page.fill("#filter", "");
  await page.locator("#filter").press("Enter");
  await view();
  assert.equal(await page.locator("#panel").innerText(), before);
});

test("a resource keeps the calls of the sessions the filter keeps", async () => {
  // The search lists the image with its calls.
  const image = async () => {
    await page.fill("#q", "lab-dev");
    await page.locator("#q").press("Enter");
    return (await view()).panel.match(/lab-dev · (.+ calls?)/)?.[1];
  };
  await press("All");
  const filter = async (text: string) => {
    await page.fill("#filter", text);
    await page.locator("#filter").press("Enter");
    return image();
  };
  assert.equal(await image(), "8 calls");
  assert.equal(await filter("host:codex"), "0 calls");
  assert.equal(await filter("host:claude"), "8 calls");
  assert.equal(await filter(""), "8 calls");
  assert.deepEqual(errors, []);
});

test("a search keeps what it finds, in what its scope names", async () => {
  await press("All");
  await page.fill("#q", "image_start");
  await page.locator("#q").press("Enter");
  await expectView("search");
  await page.click("#scopeBtn");
  assert.equal(await page.locator("#scopePop").isVisible(), true);
  await expectView("search scope", { pop: await page.locator("#scopePop").innerText() });
  await page.keyboard.press("Escape");
  await page.fill("#q", "");
  await page.locator("#q").press("Enter");
});

test("the lanes' order has its choices", async () => {
  await page.click("#ordBtn");
  assert.equal(await page.locator("#ordPop").isVisible(), true);
  await expectView("order", { pop: await page.locator("#ordPop").innerText() });
  await page.keyboard.press("Escape");
});

test("a prompt opens its turn, with the agent's answer", async () => {
  await press("All");
  const at = (await tooltips()).find((h) => h.t.startsWith("Prompt") && h.t.includes("Add the price list 💶"));
  assert.ok(at, "no prompt's tooltip names Add the price list");
  await page.mouse.click(at.x, at.y);
  const panel = await page.locator("#panel").innerText();
  assert.match(panel, /Add the price list 💶/);
  assert.match(panel, /Done: the price list is in, and pull request 7 holds it\./);
  assert.deepEqual(errors, []);
});

test("the calls' tooltips name their tool, what it acted on and why it failed", async () => {
  // The Pharo session's half hour, where each call has room of its own.
  await page.fill("#from", "2026-11-03T15:00");
  await page.fill("#to", "2026-11-03T15:35");
  await page.locator("#to").press("Enter");
  const tips = (await tooltips()).map((h) => h.t).join("\n");
  for (const said of [
    "pharo · evaluate · Pharo",
    "a := 3 + 4.",
    "pharo · method_compile",
    "Parser>>parse, Parser>>next:",
    "MessageNotUnderstood: Parser>>tokens",
    "ParserTest",
    "image lab-dev",
    "glab mr create --fill",
    "declined",
    "Context compacted · asked for",
    "120k tokens before it",
    "API error · ECONNRESET",
    "attempt 1 of 10 retries",
  ]) {
    assert.ok(tips.includes(said), `no tooltip says ${said}`);
  }
  assert.deepEqual(errors, []);
});

/** Moves the pointer to each point over the canvas `sel`, in turn: what the
 * tooltip says there, where it is, and how many times it read its size so
 * far. */
const tipsAt = (sel: string, points: [number, number][]) =>
  page.evaluate(
    ({ sel, points }) => {
      const canvas = document.querySelector<HTMLCanvasElement>(sel)!,
        tip = document.querySelector<HTMLElement>("#tip")!;
      let sized = 0;
      // Its size, counted each time it is read.
      tip.getBoundingClientRect = () => {
        sized++;
        return Element.prototype.getBoundingClientRect.call(tip);
      };
      try {
        return points.map(([x, y]) => {
          canvas.dispatchEvent(new PointerEvent("pointermove", { clientX: x, clientY: y, bubbles: true }));
          return { t: tip.hidden ? "" : tip.innerText, left: parseFloat(tip.style.left), sized };
        });
      } finally {
        Reflect.deleteProperty(tip, "getBoundingClientRect");
      }
    },
    { sel, points },
  );

test("the tooltip says what the pointer is on, reads its size once for each, and only moves while the pointer stays on it", async () => {
  await press("All");
  const tips = await tooltips(),
    on = (re: RegExp) => {
      const h = tips.find((t) => re.test(t.t));
      assert.ok(h, `no tooltip says ${re}`);
      return h!;
    };
  const targets = [
    on(/^Price list\nshop · cli · aaaa1111\n/),
    on(/^Prompt 1 · Mon 2 Nov, 10:00\nAdd the price list 💶\nAnswer\n/),
    on(/^Bash · Shell\ngit commit -am 'Add the price list'\n/),
    on(/^Add the price list\nexample\/shop 0882f275\n/),
    on(/^example\/shop v1\.0\n/),
    on(/^Collapse this group to its header$/),
  ];
  // Each, and back: each move to another reads the size once more.
  const there = [...targets, ...targets.slice(0, -1).reverse()],
    seen = await tipsAt(
      "#tl",
      there.map((h) => [h.x, h.y]),
    );
  seen.forEach((s, i) => {
    assert.equal(s.t, there[i].t, `the tooltip at ${there[i].x},${there[i].y} says what another target said`);
    assert.equal(s.sized, i + 1, "the tooltip read its size other than once for its content");
  });
  // Back on the session's lane header, and along it: the tooltip moves with the
  // pointer, its size read no more.
  const header = targets[0],
    along = await tipsAt(
      "#tl",
      [0, 1, 2, 3].map((d) => [header.x + d, header.y]),
    );
  for (const [d, s] of along.entries()) {
    assert.equal(s.t, header.t);
    assert.equal(s.sized, 0, "the tooltip read its size again on the same lane header");
    assert.equal(s.left, along[0].left + d, "the tooltip did not follow the pointer");
  }
  // Align's view: a row's name, then along its bar, where the tooltip says
  // how far into it the pointer is. Its day alone, which a thread of a day
  // and the next would draw short.
  await page.fill("#from", "2026-11-02T00:00");
  await page.fill("#to", "2026-11-03T00:00");
  await page.locator("#to").press("Enter");
  await page.locator("#panel", { hasText: "Mon 2 Nov, 00:00 – Tue 3 Nov, 00:00" }).first().waitFor();
  await page.locator("#alignBtn").click();
  const box = (await page.locator("#align").boundingBox())!,
    name = await tipsAt(
      "#align",
      [0, 1, 2].map((d) => [box.x + 60 + d, box.y + 45]),
    );
  assert.match(name[0].t, /^Price list\n21 min 5 s long, .+ of worktime · started Mon 2 Nov, 10:00$/);
  for (const [d, s] of name.entries()) {
    assert.equal(s.t, name[0].t);
    assert.equal(s.sized, 1, "Align's tooltip read its size again on the same row's name");
    assert.equal(s.left, name[0].left + d, "Align's tooltip did not follow the pointer");
  }
  const bar = await tipsAt(
    "#align",
    [0, 40, 80].map((d) => [box.x + 300 + d, box.y + 41]),
  );
  bar.forEach((s, i) => {
    assert.match(s.t, /^Price list\n21 min 5 s long, .+\n\+\d+ min \d+ s from its start$/);
    assert.notEqual(s.t, bar[i - 1]?.t, "Align's tooltip says the same further along the row");
    assert.equal(s.sized, i + 1, "Align's tooltip read its size other than once for its content");
  });
  await page.keyboard.press("Escape");
  assert.deepEqual(errors, []);
});

test("the worktime ends a turn at the main agent's work, never past the next prompt", async () => {
  // The report's session in two turns, its second at 600 s. The first ends
  // at 590 s, but a call of its own runs to 780 s; a subagent's call of the
  // second runs to 3000 s, past the session's last message, at 1920 s.
  const data = JSON.parse(
    fs.readFileSync(path.join(ROOT, "test", "fixture", "expected", "report", "data.json"), "utf8"),
  ) as Report;
  data.built = "2026-11-05T12:00:00+00:00";
  data.prompts[0].e = 590;
  data.prompts.push({
    ...data.prompts[0],
    t: 600,
    e: 1920,
    x: "Start the image again",
    tk: [0, 0, 0, 0, 0],
    c: 0,
    mr: undefined,
    cx: undefined,
  });
  for (let j = 0; j < data.calls.length; j += 8) if (data.calls[j] >= 600) data.calls[j + 7] = 1;
  const testRun = data.calls.findIndex((v, j) => j % 8 === 0 && v === 180);
  data.calls[testRun + 1] = 6000;
  data.calls.push(1890, 11100, 4, 0, 1, 0, 0, 1);
  data.depth.args.push(null);
  data.depth.answers.push(null);
  const file = path.join(tmp, "report-turns.html");
  writePage(tmp, JSON.stringify(data), file);
  const main = page;
  usePage(await open(file));
  try {
    // 600 s, then 1320 s less the 240 s it waited for an answer.
    assert.match((await view()).panel, /Session length\n32 min\nAgent worktime\n28 min\n/);
    // A compaction opens the turn it came in: the second.
    await page.fill("#from", "2026-11-03T15:10");
    await page.fill("#to", "2026-11-03T15:14");
    await page.locator("#to").press("Enter");
    const at = (await tooltips()).find((h) => h.t.startsWith("Context compacted"));
    assert.ok(at, "no tooltip says Context compacted");
    await page.mouse.click(at.x, at.y);
    const panel = await page.locator("#panel").innerText();
    assert.match(panel, /^Parser loader\n[^]*Start the image again/);
    assert.match(
      panel,
      /Agent worktime\n18 min\n[^]*Waiting for your answers\n4 min\n[^]*Compactions\n1 · asked for\n/,
    );
    assert.deepEqual(errors, []);
  } finally {
    await page.close();
    usePage(main);
  }
});

test("an export is a page of its own, holding only what its view shows", async () => {
  await press("All");
  await page.selectOption("#project", { label: "shop" });
  // A turn open in the panel, for the export to open on.
  const turn = (await tooltips()).find((h) => h.t.startsWith("Prompt") && h.t.includes("Add the price list 💶"))!;
  await page.mouse.click(turn.x, turn.y);
  // Where the browser has no save dialog, the export downloads.
  await page.evaluate(() => {
    (window as { showSaveFilePicker?: unknown }).showSaveFilePicker = undefined;
  });
  await page.click("#expBtn");
  assert.equal(await page.locator("#expPop").isVisible(), true);
  const [download] = await Promise.all([page.waitForEvent("download"), page.click("#expSave")]);
  const file = path.join(tmp, download.suggestedFilename());
  await download.saveAs(file);
  exported(file);
  // Its preview runs in a frame over the page.
  if (!(await page.locator("#expPop").isVisible())) await page.click("#expBtn");
  await page.click("#expPreview");
  await page.frameLocator(".expView iframe").locator("#stats").filter({ hasText: /\S/ }).waitFor();
  await page.locator('.expView [data-a="close"]').click();
  assert.deepEqual(errors, []);
  const main = page;
  usePage(await open(file));
  try {
    await expectView("export");
    assert.match((await view()).sub, /^4 sessions · /);
  } finally {
    await page.close();
    usePage(main);
  }
  await page.selectOption("#project", { index: 0 });
});

test("an export keeps the heights, colours and solo safe of its own lanes, and the marks of its own kinds", async () => {
  // Other projects' sessions and repositories would be named by their keys,
  // and a plugin left out by its kinds'.
  await page.evaluate(() => {
    localStorage.setItem("usage-timeline.marks", JSON.stringify(["kind:Pharo", "kind:Shell", "commit"]));
    localStorage.setItem(
      "usage-timeline.colors",
      JSON.stringify({ "s:aaaa1111": "green", "s:cccc3333": "red", "r:example/shop": "blue", "r:sub/lab": "pink" }),
    );
    localStorage.setItem("usage-timeline.heights", JSON.stringify({ "s:aaaa1111": 2, "s:dddd4444": 2 }));
    localStorage.setItem("usage-timeline.soloSafe", JSON.stringify(["s:aaaa1111", "s:dddd4444", "r:sub/lab"]));
  });
  await page.reload();
  await page.waitForFunction(() => document.querySelector("#stats")!.textContent.length > 0);
  await press("All");
  await page.selectOption("#project", { label: "shop" });
  await page.click("#expBtn");
  const [data] = await saveExport("shop.html");
  assert.deepEqual(data.init.colors, { "s:aaaa1111": "green", "r:example/shop": "blue" });
  assert.deepEqual(data.init.heights, { "s:aaaa1111": 2 });
  assert.deepEqual(data.init.soloSafe, ["s:aaaa1111"]);
  assert.deepEqual(data.init.marks, ["kind:Pharo", "kind:Shell", "commit"]);
  await page.locator("#expPop [data-plugin]").uncheck();
  const [without] = await saveExport("shop-without-plugins.html");
  assert.deepEqual(without.init.marks, ["kind:Shell", "commit"]);
  assert.deepEqual(errors, []);
});

test("the page runs its own script, and nothing its data brings", async () => {
  const ran = await page.evaluate(async () => {
    document.body.insertAdjacentHTML("beforeend", '<img src="data:," onerror="window.ran = 1" hidden>');
    await new Promise((done) => setTimeout(done, 200));
    return (window as { ran?: unknown }).ran;
  });
  assert.equal(ran, undefined);
  assert.ok(errors.length && errors.every((e) => /Content Security Policy/.test(e)), errors.join("\n"));
  errors.length = 0;
});

test("no module reads another's value before that module has run", async () => {
  // esbuild makes the modules' top-level lets vars: read before its module
  // has run, such a value is undefined, silently. As a let, the read throws.
  const built = fs.readFileSync(path.join(ROOT, "dist", "template.html"), "utf8");
  const strict = built.replace(/^var /gm, "let ");
  assert.notEqual(strict, built, "the template has no top-level var to make a let");
  const data = JSON.parse(
    fs.readFileSync(path.join(ROOT, "test", "fixture", "expected", "forges", "data.json"), "utf8"),
  ) as PageData;
  data.built = "2026-11-05T12:00:00+00:00";
  const file = path.join(tmp, "strict.html");
  writePage(tmp, JSON.stringify(data), file, strict);
  const main = page;
  usePage(await open(file));
  try {
    assert.deepEqual(errors, []);
  } finally {
    await page.close();
    usePage(main);
  }
});

test("a page whose data is of another version says so, instead of drawing it", async () => {
  const html = fs.readFileSync(path.join(tmp, "timeline.html"), "utf8"),
    file = path.join(tmp, "v3.html");
  fs.writeFileSync(
    file,
    html.replace(
      /(<script type="text\/plain" id="data">)[^<]*/,
      (_, el: string) => el + zlib.gzipSync('{"v":3}').toString("base64"),
    ),
  );
  const other = await context.newPage();
  try {
    await other.goto("file://" + file);
    await other.locator("body p").waitFor();
    assert.equal(
      await other.locator("body").innerText(),
      "This page holds the timeline's data v3, and it reads v2 only: open it with the coding-agent-timeline that made it.",
    );
  } finally {
    await other.close();
  }
});

test("a commit dated centuries ahead leaves the page as quick to draw", async () => {
  // A commit may carry any date: the range strip's hours and days, and
  // the time axis's ticks, stay as many as the page can draw.
  const data = JSON.parse(
    fs.readFileSync(path.join(ROOT, "test", "fixture", "expected", "forges", "data.json"), "utf8"),
  ) as PageData;
  data.built = "2026-11-05T12:00:00+00:00";
  data.commits[0][0] = 9e10;
  const file = path.join(tmp, "odd-date.html");
  writePage(tmp, JSON.stringify(data), file);
  const main = page;
  usePage(await open(file));
  try {
    const ms = await page.evaluate(async () => {
      const start = performance.now();
      for (const span of ["all", "86400", "all"]) {
        document.querySelector<HTMLElement>(`#presets button[data-span="${span}"]`)!.click();
        await new Promise((done) => requestAnimationFrame(done));
      }
      return performance.now() - start;
    });
    assert.ok(ms < 500, `${Math.round(ms)} ms to draw it three times`);
    assert.deepEqual(errors, []);
  } finally {
    await page.close();
    usePage(main);
  }
});

test("markup in a page's data shows as text, wherever the page puts it", async () => {
  // A page someone sent can hold anything, even where the build writes
  // numbers, hashes, keys and ids.
  const MARK = '<b class="injected">x</b>';
  const data = JSON.parse(
    fs.readFileSync(path.join(ROOT, "test", "fixture", "expected", "forges", "data.json"), "utf8"),
  ) as PageData;
  data.built = "2026-11-05T12:00:00+00:00";
  Object.assign(
    data.prs.find((p) => p.n === 7)!,
    { n: MARK, ad: MARK, de: MARK, u: "" },
  );
  data.commits[0][2] = MARK;
  const images = Object.values(data.plugins)[0].resources[0];
  images.key = `"${MARK}<i x="`;
  images.name = "Tom's & Jerry's images";
  const asked: Record<string, unknown> = data.prompts.find((p) => p.mr)!.mr!;
  asked[Object.keys(asked)[0]] = MARK;
  data.sessions[0].id = "aaaa1111; touch pwned";
  data.sessions[0].title += MARK;
  Object.assign(data.prompts[0], { a: MARK, mx: [[3, MARK]] });
  const file = path.join(tmp, "sent.html");
  writePage(tmp, JSON.stringify(data), file);
  const main = page;
  usePage(await open(file));
  const none = async (where: string) =>
    assert.equal(await page.locator(".injected").count(), 0, `markup from the data in ${where}`);
  const asText = async (where: string) => {
    await none(where);
    assert.ok((await page.locator("#panel").innerText()).includes(MARK), `the data's text is missing from ${where}`);
  };
  try {
    await none("the page as it opens");
    await page.click("#scopeBtn");
    await none("the search's scopes");
    await page.keyboard.press("Escape");
    await page.locator('#presets button:text-is("All")').click();
    await view();
    await asText("the agent's work and the lanes in view");
    await page.fill("#q", "price");
    await page.waitForFunction(() => document.querySelector("#panel [data-go='r']"));
    await asText("the search's list");
    await page.locator("#panel [data-go='p']", { hasText: "Add the price list" }).click();
    await asText("a turn's messages, answer and pull requests");
    // Its pull request has no address: the panel links to none.
    assert.equal(await page.locator("#panel a").count(), 0);
    await page.click("#cl");
    await page.locator("#panel [data-go='r']").first().click();
    await asText("the pull request's panel and its turn");
    // The session's report command is left out: its id is no session id.
    await page.locator("#panel [data-pk='session:0']").first().click();
    assert.ok(
      !(await page.locator("#panel").innerText()).includes("report --session"),
      "the panel offers a command with the sent id",
    );
    assert.equal(await page.locator("#panel [data-copy]").count(), 0);
    const tip = (await tooltips()).find((t) => t.t.includes(`+${MARK}`));
    assert.ok(tip, "no pull request tooltip shows its additions as text");
    await page.click("#expBtn");
    assert.match(await page.locator("#expPop").innerText(), /Tom's & Jerry's images/);
    assert.deepEqual(errors, []);
  } finally {
    await page.close();
    usePage(main);
  }
});

test("a report opens on its session, and its call shows its arguments and answer", async () => {
  const data = JSON.parse(
    fs.readFileSync(path.join(ROOT, "test", "fixture", "expected", "report", "data.json"), "utf8"),
  ) as Report;
  data.built = "2026-11-05T12:00:00+00:00";
  data.details[7] = "git commit -m '[redacted secret]'";
  const report = path.join(tmp, "report-cccc3333.html");
  writePage(tmp, JSON.stringify(data), report);
  const main = page;
  usePage(await open(report));
  try {
    const opened = await view();
    assert.deepEqual(opened.range, ["2026-11-03T14:59", "2026-11-03T15:33"]);
    assert.match(opened.sub, / · a session's report$/);
    assert.match(opened.panel, /This machine\n[^]*Agent\nClaude Code 2\.1\.0 \(claude-desktop\)/i);
    assert.match(opened.panel, /lab-tools · Versions\n[^]*Image\n~\/\.lab\/images\/dev\/dev\.image/i);
    assert.match(opened.panel, /lab-tools · Debug log\nMessageNotUnderstood: Parser>>tokens/i);
    // How long the agent worked, and what got in its way.
    assert.match(
      opened.panel,
      /Agent work\nSession length\n32 min\nAgent worktime\n28 min\nIn tool calls\n1 min 48 s · 6% of it\nWaiting for your answers\n4 min\n/i,
    );
    assert.match(opened.panel, /Compactions\n1 · asked for\nAPI errors\n1 · ECONNRESET\n/i);
    assert.match(opened.stats, /\n28 min\s*agent worktime\n/i);
    const at = (await tooltips()).find((h) => h.t.includes("method_compile"));
    assert.ok(at, "no call's tooltip names method_compile");
    await page.mouse.click(at.x, at.y);
    const panel = await page.locator("#panel").innerText();
    assert.match(panel, /Arguments\s+image: lab-dev\nclass: Parser\nsource: \["parse \^ self","next: n \^ n"\]/i);
    assert.match(panel, /Answer\s+Error: MessageNotUnderstood: Parser>>tokens/i);

    // Its export keeps only what holds nothing private, unless ticked.
    await page.click("#expBtn");
    const keep = await page
      .locator("#expPop [data-keep]")
      .evaluateAll((boxes: HTMLInputElement[]) => boxes.map((b) => [b.dataset.keep, b.checked]));
    assert.deepEqual(keep, [
      ["prompts", false],
      ["answers", false],
      ["titles", false],
      ["branches", false],
      ["details", true],
      ["fails", true],
      ["depth", false],
      ["logs", false],
    ]);
    assert.match(
      await page.locator("#expPop .warn").innerText(),
      /^A report is for the maintainers you send it to, never for a public issue, .* 1 string shaped like a secret, an email or a name is blanked: a best effort/,
    );
    const [plain, file, name] = await saveExport("report-export.html");
    assert.match(name, /^report-cccc3333-20261103-1459-20261103-1533\.html$/);
    assert.equal(plain.report, 1);
    assert.equal(plain.calls.length, data.calls.length);
    assert.equal("depth" in plain, false);
    assert.deepEqual(
      plain.prompts.map((p) => [p.x, p.a, p.br]),
      [["", undefined, ""]],
    );
    assert.deepEqual(
      plain.sessions.map((s) => s.title),
      ["Session cccc3333"],
    );
    assert.deepEqual(plain.left, ["prompts", "answers", "titles", "branches", "depth", "logs"]);
    assert.deepEqual(
      plain.evidence,
      data.evidence.filter((x) => x.facts),
    );
    // The compactions and the API's errors, from the export's start.
    const shift = ([t, ...rest]: [number, ...unknown[]]) => [t - (plain.t0 - data.t0), ...rest];
    assert.deepEqual([plain.compactions, plain.apiErrors], [data.compactions.map(shift), data.apiErrors.map(shift)]);
    assert.deepEqual(
      plain.prompts.map((p) => [p.mr, p.cx]),
      data.prompts.map((p) => [p.mr, p.cx]),
    );
    assert.ok(plain.details.includes("rm -rf build"));

    // Ticked, a call's arguments and answer go with the calls in range.
    await page.fill("#from", "2026-11-03T15:01");
    await page.fill("#to", "2026-11-03T15:10");
    await page.locator("#to").press("Enter");
    await page.click("#expBtn");
    if (!(await page.locator("#expPop").isVisible())) await page.click("#expBtn");
    await page.check('#expPop [data-keep="depth"]');
    const [deep] = await saveExport("report-export-deep.html");
    assert.deepEqual(deep.depth!.args, data.depth.args.slice(1, 6));
    assert.deepEqual(deep.depth!.answers, data.depth.answers.slice(1, 6));
    assert.deepEqual(deep.left, ["prompts", "answers", "titles", "branches", "logs"]);
    assert.deepEqual([deep.compactions, deep.apiErrors], [[], []]);
    assert.deepEqual(errors, []);

    const shared = await open(file);
    try {
      assert.match(
        (await view(shared)).sub,
        / · a session's report, without prompt text, agent answers, session titles, branch names, each call's arguments and answer, logs from this machine$/,
      );
      // It opens on the call picked when it was saved.
      await shared.locator("#panel").getByText("Close", { exact: true }).click();
      assert.match((await view(shared)).panel, /Logs\n+The logs from the machine are left out of this report\./i);
    } finally {
      await shared.close();
    }
  } finally {
    await page.close();
    usePage(main);
  }
});
