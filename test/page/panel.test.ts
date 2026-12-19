// The panel beside the timeline: what an export keeps of it, where the focus
// goes when a press or a key in it takes its control away, the boxes that
// scroll, what its Copy buttons copy, and the message it scrolls to.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test, type Locator } from "@playwright/test";
import { writePage } from "../../lib/build.ts";
import type { PageData } from "../../lib/data.ts";
import {
  ROOT,
  context,
  errors,
  markup,
  open,
  page,
  press,
  saveExport,
  setUp,
  tmp,
  usePage,
  tooltip,
  starts,
} from "./helpers.ts";

setUp();

/** Searches for `q`, and waits for what it found. */
const search = async (q: string) => {
  await page.fill("#q", q);
  await page.waitForFunction(() => document.querySelector("#panel [data-go]"));
};

/** What has the focus: the panel, a control in it, or else. */
const focused = () =>
  page.evaluate(() => {
    const el = document.activeElement!,
      panel = document.querySelector("#panel")!;
    if (el === panel) return "panel";
    if (!panel.contains(el)) return el === document.body ? "page" : "elsewhere: " + el.id;
    return `${el.tagName.toLowerCase()}${el.id ? "#" + el.id : ""} ${el.textContent!.trim()}`;
  });

test("an export holds none of what the panel shows, whatever it shows", async () => {
  const served = await markup(fs.readFileSync(path.join(tmp, "timeline.html"), "utf8"));
  const exportNow = async (what: string) => {
    await page.locator("#expBtn").click();
    await page.waitForFunction(() => document.querySelector("#expSize")!.textContent !== "…");
    const [, file] = await saveExport(what.replace(/\W+/g, "-") + ".html");
    await page.keyboard.press("Escape");
    assert.equal(await markup(fs.readFileSync(file, "utf8")), served, `an export made with ${what} holds it`);
  };
  await press("All");
  await page.locator("[data-sec=mixer] [data-mg=sessions]").first().click();
  await exportNow("the lanes in view, one soloed");
  await page.locator("[data-sec=mixer] [data-mg=sessions]").first().click();
  await page.locator("#panel [data-fs]").first().click();
  await exportNow("failed calls picked");
  await search("price");
  await exportNow("what a search found");
  await page.locator("#panel [data-go='p']", { hasText: "Add the price list" }).click();
  await page.locator("#panel [data-msg]").first().click();
  await exportNow("a turn and its message");
  await page.locator("#panel [data-pk^='commit:']").first().click();
  await exportNow("a commit");
  for (const [q, go, kind] of [
    ["price list", "r", "a pull request"],
    ["v1.0", "l", "a release"],
    ["image_start", "x", "a call"],
    ["aaaa1111", "s", "a session"],
    ["lab-dev", "m0", "an item"],
  ]) {
    await page.click("#cl");
    await search(q);
    await page.locator(`#panel [data-go='${go}']`).first().click();
    await exportNow(kind);
  }
  await page.click("#cl");
  await search("review the prices");
  await page.locator("#panel [data-go='p']").first().click();
  await page.locator("#panel [data-pk^='aprompt:']").first().click();
  await exportNow("a subagent's prompt");
  assert.deepEqual(errors, []);
});

test("a press in the panel that takes its control away leaves the focus in the panel", async () => {
  await press("All");
  // clear takes the failed calls picked away, and itself.
  await page.locator("#panel [data-fs]").first().click();
  await page.locator("#fclear").focus();
  await page.keyboard.press("Enter");
  assert.equal(await page.locator("#fpicked").count(), 0);
  assert.match(await focused(), /^button /);
  const mixer = page.locator("[data-sec=mixer]");
  // S keeps its button: the same lane's, soloed.
  const s = mixer.locator("[data-mg=sessions]").first(),
    key = await s.getAttribute("data-mk");
  await s.focus();
  await page.keyboard.press("Enter");
  assert.equal(await page.evaluate(() => document.activeElement!.getAttribute("data-mk")), key);
  await page.keyboard.press("Enter");
  // × takes its lane's row away: the focus goes to the × of the next.
  const x = mixer.locator("[data-mh]").first(),
    hidden = await x.getAttribute("data-mh");
  await x.focus();
  await page.keyboard.press("Enter");
  assert.equal(await page.locator(`[data-sec=mixer] [data-mh="${hidden}"]`).count(), 0);
  assert.equal(await focused(), "button ×");
  assert.notEqual(await page.evaluate(() => document.activeElement!.getAttribute("data-mh")), hidden);
  // A search's Hide takes its buttons away once the lanes are hidden.
  await page.fill("#q", "price");
  await page.waitForFunction(() => document.querySelector("#panel [data-go='p']"));
  const hide = page.locator("#panel [data-act=hide]").nth(1);
  await hide.focus();
  await page.keyboard.press("Enter");
  assert.match(await focused(), /^button /);
  // Close takes the turn away, and the panel keeps the focus for Tab to go
  // on to its controls.
  await page.locator("#panel [data-go='p']").first().click();
  await page.locator("#cl").focus();
  await page.keyboard.press("Enter");
  assert.equal(await focused(), "panel");
  await page.keyboard.press("Tab");
  assert.match(await focused(), /^button /);
  assert.deepEqual(errors, []);
});

test("the focus a press leaves goes to a control shown, never one in a section shut", async () => {
  const shown = () => page.evaluate(() => document.activeElement!.getClientRects().length > 0);
  await press("All");
  await page.locator("[data-sec=mixer] > h3.tog").click();
  await page.locator("#panel [data-fs]").first().click();
  await page.locator("#fclear").focus();
  await page.keyboard.press("Enter");
  assert.match(await focused(), /^(button|panel$)/);
  assert.equal(await shown(), true);
  await search("price");
  await page.locator("[data-sec=q-prompts] > h3.tog").click();
  await page.locator("[data-sec=q-sessions] [data-act=hide]").focus();
  await page.keyboard.press("Enter");
  assert.match(await focused(), /^(button|panel$)/);
  assert.equal(await shown(), true);
  assert.deepEqual(errors, []);
});

test("Esc and the arrows leave the focus in the panel", async () => {
  await press("All");
  await search("price");
  await page.locator("#panel [data-go='p']", { hasText: "Add the price list" }).click();
  // → that disables Next leaves the focus on the control at its place.
  assert.ok(await page.locator("#nx").isEnabled(), "the turn is its session's last");
  await page.locator("#nx").focus();
  for (let n = 0; n < 100 && (await page.locator("#nx").isEnabled()); n++) await page.keyboard.press("ArrowRight");
  assert.equal(await page.locator("#nx").isEnabled(), false);
  assert.match(await focused(), /^button/);
  // Esc clears the turn: the panel keeps the focus.
  await page.locator("#zt").focus();
  await page.keyboard.press("Escape");
  assert.equal(await page.locator("#zt").count(), 0);
  assert.equal(await focused(), "panel");
  assert.deepEqual(errors, []);
});

test("the panel shows a ring where a key moved the focus to it, not a click", async () => {
  const ring = () =>
    page.evaluate(() => {
      const panel = document.querySelector("#panel")!;
      return [document.activeElement === panel, panel.matches(":focus-visible"), getComputedStyle(panel).outlineStyle];
    });
  await press("All");
  await search("price");
  await page.locator("#panel [data-go='p']").first().click();
  await page.click("#cl");
  assert.deepEqual(await ring(), [true, false, "none"]);
  await page.locator("#panel [data-go='p']").first().click();
  await page.locator("#cl").focus();
  await page.keyboard.press("Enter");
  assert.deepEqual(await ring(), [true, true, "solid"]);
  await page.locator("#panel h2").click();
  assert.deepEqual(await ring(), [true, false, "none"]);
  assert.deepEqual(errors, []);
});

test("a turn's boxes that scroll start at their top on another turn", async () => {
  const data = JSON.parse(
    fs.readFileSync(path.join(ROOT, "test", "fixture", "expected", "forges", "data.json"), "utf8"),
  ) as PageData;
  data.built = "2026-11-05T12:00:00+00:00";
  const long = (what: string) => Array.from({ length: 80 }, (_, n) => `${what}, line ${n + 1}`).join("\n");
  // Two turns that follow each other.
  data.prompts.slice(3, 5).forEach((p, n) => Object.assign(p, { x: long(`Prompt ${n + 1}`), a: long("Its answer") }));
  const file = path.join(tmp, "long.html");
  writePage(tmp, JSON.stringify(data), file);
  const main = page;
  usePage(await open(file));
  try {
    await press("All");
    await search("Prompt 1, line 1");
    await page.locator("#panel [data-go='p']").first().click();
    const scrolled = await page.evaluate(() =>
      [...document.querySelectorAll<HTMLElement>("#panel .text")].map((b) => ((b.scrollTop = 1000), b.scrollTop)),
    );
    assert.ok(scrolled.length === 2 && scrolled.every((t) => t > 0), "the turn's prompt and answer do not scroll");
    await page.click("#nx");
    assert.deepEqual(
      await page.evaluate(() => [...document.querySelectorAll<HTMLElement>("#panel .text")].map((b) => b.scrollTop)),
      [0, 0],
    );
    assert.deepEqual(errors, []);
  } finally {
    await page.close();
    usePage(main);
  }
});

test("the Cost panel counts requests on a model with no price, and their tokens", async () => {
  const data = JSON.parse(
    fs.readFileSync(path.join(ROOT, "test", "fixture", "expected", "forges", "data.json"), "utf8"),
  ) as PageData;
  data.built = "2026-11-05T12:00:00+00:00";
  // Every request on a model the page has no price of.
  for (const p of data.prompts) {
    if (p.tk[4]) p.mr = { "mystery-1": p.tk[4] };
    Object.assign(p, { m: p.tk[4] ? "mystery-1" : "", c: 0 });
    delete p.ck;
    delete p.sc;
  }
  const file = path.join(tmp, "unpriced.html");
  writePage(tmp, JSON.stringify(data), file);
  const main = page;
  usePage(await open(file));
  try {
    await press("All");
    const cost = page.locator("#panel [data-sec='cost'] .body");
    const text = (await cost.textContent())!.replace(/\s+/g, " ");
    assert.doesNotMatch(text, /None in view|At API prices/);
    assert.match(text, /No price known ?([\d,]+) of \1 requests/);
    assert.match(text, /Output ?[\d,]+ tokens/);
    assert.deepEqual(errors, []);
  } finally {
    await page.close();
    usePage(main);
  }
});

test("the panel says what came of the person's turns in view, their checks and their waits", async () => {
  await press("All");
  const text = async (sec: string) =>
    ((await page.locator(`#panel [data-sec='${sec}'] .body`).textContent()) ?? "").replace(/\s+/g, " ");
  // Every turn of the fixture is in view once All has drawn.
  await page.waitForFunction(() => document.querySelectorAll("#panel [data-sec='outcomes'] .lbl").length === 4);
  // A turn's last call declined or without a result; no edit; an edit with
  // no check after it, Claude Code's, Copilot's and agy's; a test that
  // failed after the last edit.
  assert.equal(await text("outcomes"), "unfinished4unedited6unchecked3failing1");
  // npm test failed; Pharo's test_run said its tests passed.
  assert.equal(await text("checks"), "test1 passed · 1 failed");
  // The image made in 35 s; the 30 s before the person declined rm -rf are theirs.
  const waits = await text("waits");
  assert.match(waits, /^Slow calls1 · 35 s/);
  assert.match(waits, /pharo · image_create35 s$/);
  assert.match(await text("next"), /0 after an edit, 1 with nothing edited between\.$/);
  assert.deepEqual(errors, []);
});

test("a turn and a session list the files their calls touched, and a press on one finds the calls that did", async () => {
  const data = JSON.parse(
    fs.readFileSync(path.join(ROOT, "test", "fixture", "expected", "forges", "data.json"), "utf8"),
  ) as PageData;
  data.built = "2026-11-05T12:00:00+00:00";
  // The first turn's commit edits lib/price.ts, and its tests read it:
  // neither call's detail names the file.
  const [commit, tests] = [2, 4];
  assert.match(data.details[data.calls[commit * 8 + 6]], /^git commit/);
  assert.match(data.details[data.calls[tests * 8 + 6]], /^npm test/);
  data.details.push("lib/price.ts");
  data.touches!.push(commit, data.details.length - 1, 2, tests, data.details.length - 1, 0);
  const file = path.join(tmp, "touched.html");
  writePage(tmp, JSON.stringify(data), file);
  const main = page;
  usePage(await open(file));
  try {
    await press("All");
    await search("price");
    await page.locator("#panel [data-go='p']", { hasText: "Add the price list" }).click();
    const files = page.locator("#panel [data-sec='t-files']");
    assert.equal(await files.locator("h3").textContent(), "Files · 3");
    // The most touched first, each with how many calls read, searched or
    // edited it.
    const rows = async () =>
      (await page.locator("#panel [data-sec$='files'] li").allTextContents()).map((r) => r.replace(/\s+/g, " "));
    assert.deepEqual(await rows(), ["lib/price.ts1 read · 1 edit", "README.md1 read", "prices.md1 edit"]);
    // The session's, of all its turns.
    await page.locator("#panel h2 [data-pk='session:0']").click();
    assert.equal(await page.locator("#panel h2").textContent(), "Price list");
    assert.deepEqual(await rows(), ["lib/price.ts1 read · 1 edit", "README.md1 read", "prices.md1 edit"]);
    // A press searches for the file: the calls that touched it are found,
    // though their details do not name it, and the focus stays in the panel.
    await page.locator("#panel [data-sec='v-sfiles'] button", { hasText: "lib/price.ts" }).click();
    assert.equal(await page.inputValue("#q"), "lib/price.ts");
    const found = page.locator("#panel [data-go='x']");
    assert.deepEqual((await found.allTextContents()).map((r) => r.replace(/^.*?(Bash)/, "$1")).sort(), [
      "Bash git commit -am 'Add the price list'",
      "Bash npm test",
    ]);
    assert.equal(await focused(), "panel");
    // The filter keeps the sessions that edited it.
    await page.fill("#filter", "file:edit:lib/price.ts");
    await page.press("#filter", "Enter");
    assert.equal(await page.locator("button.filter-count").textContent(), `1 of ${data.sessions.length}`);
    // Claude Code's sessions and Copilot's touched the price list.
    await page.fill("#filter", "file:prices.md");
    await page.press("#filter", "Enter");
    assert.equal(await page.locator("button.filter-count").textContent(), `3 of ${data.sessions.length}`);
    // An export holds the files its calls touched, unless it leaves their
    // details out.
    await press("All");
    await page.locator("#expBtn").click();
    await page.waitForFunction(() => document.querySelector("#expSize")!.textContent !== "…");
    const [kept] = await saveExport("touched-export.html");
    const t = kept.touches!;
    assert.deepEqual(
      t
        .filter((_, j) => j % 3 === 0)
        .map(
          (c, j) =>
            `${kept.details[kept.calls[c * 8 + 6]]} ${["read", "search", "edit"][t[j * 3 + 2]]} ${kept.details[t[j * 3 + 1]]}`,
        )
        .sort(),
      [
        "README.md read README.md",
        "git commit -am 'Add the price list' edit lib/price.ts",
        "npm test read lib/price.ts",
        "prices.md edit prices.md",
        "prices.md edit prices.md",
        "prices.md edit prices.md",
        "prices.md read prices.md",
        "prices.md search prices.md",
      ],
    );
    if (!(await page.locator("#expPop").isVisible())) await page.click("#expBtn");
    await page.uncheck('#expPop [data-keep="details"]');
    const [bare] = await saveExport("touched-bare.html");
    assert.equal("touches" in bare, false);
    assert.deepEqual(errors, []);
  } finally {
    await page.close();
    usePage(main);
  }
});

test("a turn's pull request shares its line between its forge path and its title, each cut where it is long", async () => {
  const path86 = "example-organisation/a-very-long-group-name/another-subgroup/and-the-repository-name-x",
    title = "Add the price list, with the taxes of every country we sell in, and the currencies they pay with";
  const main = page;
  for (const [r, x] of [
    [path86, "Add the price list"],
    [path86, title],
    ["example/shop", title],
  ]) {
    const data = JSON.parse(
      fs.readFileSync(path.join(ROOT, "test", "fixture", "expected", "forges", "data.json"), "utf8"),
    ) as PageData;
    data.built = "2026-11-05T12:00:00+00:00";
    Object.assign(
      data.prs.find((p) => p.n === 7)!,
      { r, x },
    );
    const file = path.join(tmp, "long-pr.html");
    writePage(tmp, JSON.stringify(data), file);
    usePage(await open(file));
    try {
      await page.setViewportSize({ width: 1400, height: 900 });
      await press("All");
      await search("price list");
      await page.locator("#panel [data-go='p'] button", { hasText: "Add the price list" }).first().click();
      const got = await page.evaluate(() => {
        const panel = document.querySelector("#panel")!,
          li = panel.querySelector("[data-sec=t-prs] li")!,
          a = li.querySelector("a")!,
          what = li.querySelector(".what")!,
          w = (e: Element) => e.getBoundingClientRect().width;
        return {
          scrolls: panel.scrollWidth > panel.clientWidth,
          link: [a.scrollWidth > a.clientWidth, w(a) / w(li)] as const,
          title: [what.scrollWidth > what.clientWidth, w(what) / w(li)] as const,
        };
      });
      assert.equal(got.scrolls, false, `the panel scrolls sideways: ${r} ${x}`);
      const [linkCut, linkShare] = got.link,
        [titleCut, titleShare] = got.title;
      // Where both are long, each has half the line; else the shorter is
      // whole, and the longer has the rest.
      assert.equal(linkCut, r === path86, `the link is ${linkCut ? "" : "not "}cut: ${r} ${x}`);
      assert.equal(titleCut, x === title, `the title is ${titleCut ? "" : "not "}cut: ${r} ${x}`);
      if (linkCut && titleCut) assert.ok(Math.abs(linkShare - titleShare) < 0.05, `${linkShare} ${titleShare}`);
      assert.deepEqual(errors, []);
    } finally {
      await page.close();
      usePage(main);
    }
  }
});

test("a pick's steps, Its turn and Close leave the focus in the panel", async () => {
  await press("All");
  await search("image_start");
  await page.locator("#panel [data-go='x']").first().click();
  // A step that disables its button leaves the focus on the control at its
  // place.
  assert.ok(await page.locator("#nx").isEnabled(), "the call picked is the last");
  await page.locator("#nx").focus();
  for (let n = 0; n < 50 && (await page.locator("#nx").isEnabled()); n++) await page.keyboard.press("Enter");
  assert.equal(await page.locator("#nx").isEnabled(), false);
  assert.match(await focused(), /^button/);
  // So does ← that disables Previous.
  await page.locator("#pv").focus();
  for (let n = 0; n < 50 && (await page.locator("#pv").isEnabled()); n++) await page.keyboard.press("ArrowLeft");
  assert.equal(await page.locator("#pv").isEnabled(), false);
  assert.match(await focused(), /^button/);
  // Its turn shows the turn in the pick's place.
  await page.locator("#panel .row button", { hasText: "Its turn" }).focus();
  await page.keyboard.press("Enter");
  assert.equal((await page.locator("#panel [data-msg]").count()) > 0, true);
  assert.equal(await focused(), "panel");
  await page.click("#cl");
  await page.locator("#panel [data-go='x']").first().click();
  await page.locator("#cl").focus();
  await page.keyboard.press("Enter");
  assert.equal(await page.locator("#nx").count(), 0);
  assert.equal(await focused(), "panel");
  await page.keyboard.press("Tab");
  assert.match(await focused(), /^button/);
  assert.deepEqual(errors, []);
});

test("a pick's Copy copies the command it shows, says so a moment, and keeps the focus", async () => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await press("All");
  await search("aaaa1111");
  await page.locator("#panel [data-go='s']").first().click();
  const shown = await page.locator("#panel .cmd .text").innerText(),
    copy = page.locator("#panel .cmd [data-copy]");
  await copy.focus();
  await page.keyboard.press("Enter");
  await page.waitForFunction(() => document.querySelector("#panel [data-copy]")!.textContent === "Copied");
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), shown);
  assert.equal(await focused(), "button Copied");
  await page.waitForFunction(() => document.querySelector("#panel [data-copy]")!.textContent === "Copy");
  assert.deepEqual(errors, []);
});

test("a pick's Copied is its own button's, and a copy the clipboard refuses keeps the focus", async () => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await press("All");
  await search("image_start");
  await page.locator("#panel [data-go='x']").first().click();
  const copy = page.locator("#panel .cmd [data-copy]");
  await copy.click();
  await page.waitForFunction(() => document.querySelector("#panel [data-copy]")!.textContent === "Copied");
  // The next call shows the same command, which it did not copy.
  const same = await copy.getAttribute("data-copy");
  await page.click("#nx");
  assert.equal(await copy.getAttribute("data-copy"), same);
  assert.equal(await copy.innerText(), "Copy");
  // Where the clipboard refuses, the page copies from a field of its own,
  // and the focus comes back to the button.
  await page.evaluate(() =>
    Object.defineProperty(navigator.clipboard, "writeText", { value: () => Promise.reject(new Error("refused")) }),
  );
  await copy.focus();
  await page.keyboard.press("Enter");
  await page.waitForFunction(() => document.querySelector("#panel [data-copy]")!.textContent !== "Copy");
  assert.match(await focused(), /^button (Copied|Select it to copy)$/);
  assert.deepEqual(errors, []);
});

test("a pick's boxes that scroll start at their top on another pick", async () => {
  const data = JSON.parse(
    fs.readFileSync(path.join(ROOT, "test", "fixture", "expected", "forges", "data.json"), "utf8"),
  ) as PageData;
  data.built = "2026-11-05T12:00:00+00:00";
  const long = (what: string) => Array.from({ length: 80 }, (_, n) => `${what}, line ${n + 1}`).join("\n");
  data.details = data.details.map((d, n) => long(`Detail ${n}`));
  const file = path.join(tmp, "long-details.html");
  writePage(tmp, JSON.stringify(data), file);
  const main = page;
  usePage(await open(file));
  try {
    await press("All");
    await search("image_start");
    await page.locator("#panel [data-go='x']").first().click();
    const scrolled = await page.evaluate(() =>
      [...document.querySelectorAll<HTMLElement>("#panel .text")].map((b) => ((b.scrollTop = 1000), b.scrollTop)),
    );
    assert.ok(
      scrolled.some((t) => t > 0),
      "the call's detail does not scroll",
    );
    await page.click("#nx");
    const tops = await page.evaluate(() =>
      [...document.querySelectorAll<HTMLElement>("#panel .text")].map((b) => b.scrollTop),
    );
    assert.ok(tops.length && tops.every((t) => t === 0), `a box kept the call before's scroll: ${tops.join(", ")}`);
    assert.deepEqual(errors, []);
  } finally {
    await page.close();
    usePage(main);
  }
});

test("a message clicked on the timeline scrolls into view in the panel, once", async () => {
  await page.setViewportSize({ width: 1400, height: 560 });
  await page.fill("#from", "2026-11-02T09:59");
  await page.fill("#to", "2026-11-02T10:02");
  await page.locator("#to").press("Enter");
  const said = (await tooltip(starts("Agent message")))!;
  await page.mouse.click(said.x, said.y);
  const shown = () =>
    page.evaluate(() => {
      const panel = document.querySelector("#panel")!.getBoundingClientRect(),
        on = document.querySelector("#panel [data-msg].on")!.getBoundingClientRect();
      return on.top >= panel.top && on.bottom <= panel.bottom;
    });
  const toEnd = () =>
    page.evaluate(() => {
      const panel = document.querySelector("#panel")!;
      panel.scrollTop = panel.scrollHeight;
      return panel.scrollTop > 0;
    });
  assert.ok(await toEnd(), "the panel does not scroll");
  assert.equal(await shown(), false);
  await page.mouse.click(said.x, said.y);
  assert.equal(await shown(), true, "the message clicked is out of the panel's view");
  // A render of the turn for something else leaves the panel where it is.
  await toEnd();
  await page.evaluate(() => document.querySelector<HTMLElement>("#zt")!.click());
  assert.equal(await shown(), false, "the panel scrolled to the message again");
  assert.deepEqual(errors, []);
});

test("failed calls picked scroll into view in the panel, listed", async () => {
  await page.setViewportSize({ width: 1400, height: 560 });
  await press("All");
  await page.locator("#panel [data-fs]").first().click();
  await page.waitForFunction(() => {
    const panel = document.querySelector("#panel")!.getBoundingClientRect(),
      head = document.querySelector("#fpicked")?.getBoundingClientRect();
    return head && head.top >= panel.top - 1 && head.top < panel.bottom;
  });
  assert.deepEqual(errors, []);
});

test("a press that opens another item scrolls the panel to its top and gives it the focus; a step keeps both", async () => {
  await page.setViewportSize({ width: 1400, height: 520 });
  const scroll = () => page.evaluate(() => document.querySelector("#panel")!.scrollTop);
  /** Presses `l` by a click, or Enter where `key`, from where the panel
   * shows it, and says what has the focus then, and how far the panel is
   * scrolled. */
  const opens = async (l: Locator, key = false) => {
    await l.scrollIntoViewIfNeeded();
    if (key) await l.focus();
    await (key ? page.keyboard.press("Enter") : l.click());
    return [await focused(), await scroll()];
  };
  const title = () => page.locator("#panel h2").textContent();
  const commit = async () => {
    await page.keyboard.press("Escape");
    await search("price");
    await page.locator("#panel [data-go='c'] button").first().click();
  };
  await press("All");
  await commit();
  // A commit's session opens in the commit's place, the same kind of view:
  // the focus does not go to the control at the place of the one pressed.
  const session = page.locator("#panel .facts [role=button]", { hasText: "Price list" });
  assert.deepEqual(await opens(session), ["panel", 0]);
  assert.equal(await title(), "Price list");
  // From low in its lists, by a click and by key: another session, the
  // session's subagent, a commit's release.
  const other = page.locator("#panel [data-pk='session:1'] button");
  await other.scrollIntoViewIfNeeded();
  assert.ok((await scroll()) > 0, "the session's lists are in view at its top");
  assert.deepEqual(await opens(other), ["panel", 0]);
  assert.equal(await title(), "Untitled session");
  await commit();
  await session.click();
  assert.deepEqual(await opens(other, true), ["panel", 0]);
  await commit();
  await session.click();
  assert.deepEqual(await opens(page.locator("#panel [data-pk^='aprompt:'] button").first(), true), ["panel", 0]);
  assert.match((await title())!, /Look around/);
  await commit();
  assert.deepEqual(await opens(page.locator("#panel .facts [role=button]", { hasText: "v1.0" }), true), ["panel", 0]);
  assert.equal(await title(), "shop v1.0");
  // A step to the next session keeps the scroll, and the control at its
  // place.
  await commit();
  await session.click();
  await other.scrollIntoViewIfNeeded();
  await page.evaluate(() => document.querySelector<HTMLElement>("#nx")!.focus({ preventScroll: true }));
  await page.keyboard.press("Enter");
  assert.equal(await title(), "Untitled session");
  assert.equal(await page.evaluate(() => document.activeElement!.id), "nx");
  assert.ok((await scroll()) > 0, "a step scrolled the panel to its top");
  assert.deepEqual(errors, []);
});

test("a repository's row in a search, or its name in Lanes, shows its lane, and the focus stays on it", async () => {
  await press("All");
  await search("shop");
  const row = page.locator("#panel [data-go='g'] button", { hasText: "example/shop" }),
    found = await page.locator("#panel h2").textContent();
  await row.focus();
  await page.keyboard.press("Enter");
  assert.equal(await page.locator("#panel h2").textContent(), found);
  assert.ok(await row.evaluate((b) => b === document.activeElement), `the focus went to ${await focused()}`);
  await page.keyboard.press("Escape");
  await page.waitForFunction(() => document.querySelector("[data-sec=mixer] [data-mgo=g]"));
  const name = page.locator("[data-sec=mixer] [data-mgo=g]").first();
  await name.focus();
  await page.keyboard.press("Enter");
  assert.equal(await page.locator("#panel h2").textContent(), "In view");
  assert.match(await focused(), /^button /);
  assert.notEqual(await focused(), "panel");
  assert.deepEqual(errors, []);
});

test("what a click acts on in the panel is a button, which Enter presses as a click does", async () => {
  // The parts a click acts on that are no button and hold none, and what a
  // button holds that is no phrasing content or is a control, by text.
  const loose = () =>
    page.evaluate(() => [
      ...[...document.querySelectorAll("#panel li.click, #panel .pick, #panel .nm, #panel h3.tog, #panel .go")]
        .filter((e) => !e.matches("button, [role=button][tabindex='0']") && !e.querySelector(":scope > button"))
        .map((e) => e.textContent!.slice(0, 40)),
      ...[
        ...document.querySelectorAll(
          "#panel button :is(div, p, ul, ol, li, h1, h2, h3, h4, table, a, button, input, select, textarea), #panel [role=button] :is(a, button, input, select, textarea)",
        ),
      ].map((e) => `${e.tagName.toLowerCase()} in a button: ${e.textContent!.slice(0, 40)}`),
    ]);
  const at = () =>
    page.evaluate(() => {
      const a = document.activeElement as HTMLElement;
      return a.id === "panel" ? "panel" : a.dataset.fs || a.dataset.mgo || a.textContent!.trim().slice(0, 30);
    });
  await press("All");
  await page.waitForFunction(() => document.querySelector("[data-sec=mixer] .nm")?.textContent === "Parser loader");
  assert.deepEqual(await loose(), []);
  // A failure's class picks its calls, and picks them out again: the focus
  // stays on it.
  const cls = page.locator("#panel .bars [data-fs]").first(),
    which = await cls.getAttribute("data-fs");
  await cls.focus();
  await page.keyboard.press("Enter");
  assert.equal(await cls.getAttribute("aria-pressed"), "true");
  assert.equal(await page.locator("#fpicked").count(), 1);
  assert.deepEqual(await loose(), []);
  await page.keyboard.press("Enter");
  assert.equal(await cls.getAttribute("aria-pressed"), "false");
  assert.equal(await page.locator("#fpicked").count(), 0);
  assert.equal(await at(), which);
  // A tool failing most is a row that picks its calls too.
  const tool = page.locator("[data-sec=failtools] li button").first();
  await tool.focus();
  await page.keyboard.press("Enter");
  assert.equal(await tool.getAttribute("aria-pressed"), "true");
  await page.keyboard.press("Enter");
  // A section's title folds it and opens it, and says which.
  const title = page.locator("[data-sec=kinds] > h3 > button");
  await title.focus();
  await page.keyboard.press("Enter");
  assert.equal(await title.getAttribute("aria-expanded"), "false");
  assert.match((await page.locator("[data-sec=kinds]").getAttribute("class"))!, /\bshut\b/);
  await page.keyboard.press("Enter");
  assert.equal(await title.getAttribute("aria-expanded"), "true");
  // S says whether its lane is soloed.
  const s = page.locator("[data-sec=mixer] [data-mk]").first();
  await s.focus();
  await page.keyboard.press("Enter");
  assert.equal(await s.getAttribute("aria-pressed"), "true");
  await page.keyboard.press("Enter");
  assert.equal(await s.getAttribute("aria-pressed"), "false");
  // A lane's name opens it; the panel keeps the focus.
  const name = page.locator("[data-sec=mixer] [data-mgo=s]").first(),
    named = await name.textContent();
  await name.focus();
  await page.keyboard.press("Enter");
  assert.equal(await page.locator("#panel h2").textContent(), named);
  assert.equal(await at(), "panel");
  assert.deepEqual(await loose(), []);
  // A row found opens its turn.
  await page.keyboard.press("Escape");
  await search("price");
  assert.deepEqual(await loose(), []);
  await page.locator("#panel [data-go='p'] button", { hasText: "Add the price list" }).focus();
  await page.keyboard.press("Enter");
  assert.equal(await page.locator("#panel h2").textContent(), "Price list");
  assert.equal(await at(), "panel");
  assert.deepEqual(await loose(), []);
  // A message and the answer are selected; the focus stays on them.
  await page.locator("#panel [data-msg] button").first().focus();
  await page.keyboard.press("Enter");
  assert.equal(await page.locator("#panel li[data-msg].on button").getAttribute("aria-current"), "true");
  await page.locator("#panel .answer").focus();
  await page.keyboard.press("Enter");
  assert.equal(await page.locator("#panel .answer").getAttribute("aria-current"), "true");
  assert.match(await at(), /^Done: the price list is in/);
  // The session's name over the turn opens the session.
  await page.locator("#panel h2 [role=button]").focus();
  await page.keyboard.press("Enter");
  assert.match((await page.locator("#panel .meta").first().textContent())!, /^Session · shop/);
  assert.equal(await at(), "panel");
  assert.deepEqual(await loose(), []);
  // A commit's view: its turn, and its session, open by key.
  await page.keyboard.press("Escape");
  await search("price");
  await page.locator("#panel [data-go='c'] button").first().focus();
  await page.keyboard.press("Enter");
  assert.deepEqual(await loose(), []);
  await page.locator("#panel .text.go").focus();
  await page.keyboard.press("Enter");
  assert.ok((await page.locator("#panel [data-msg]").count()) > 0, "the commit's turn did not open");
  await page.keyboard.press("Escape");
  await search("price");
  await page.locator("#panel [data-go='c'] button").first().click();
  await page.locator("#panel .facts [role=button]").first().focus();
  await page.keyboard.press("Enter");
  assert.match((await page.locator("#panel .meta").first().textContent())!, /^Session · shop/);
  assert.deepEqual(errors, []);
});
