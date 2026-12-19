// The lanes, their lane headers and group headers: groups stepped, solo,
// solo safe, heights, colours, meters, the context row and the panel's Lanes.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "@playwright/test";
import { writePage } from "../../lib/build.ts";
import {
  setUp,
  page,
  errors,
  view,
  press,
  saveExport,
  open,
  usePage,
  tmp,
  ROOT,
  type Tip,
  tooltips,
  tooltip,
  starts,
  holds,
} from "./helpers.ts";

setUp();

// The tooltips on the lane and group headers, where the buttons are: all of
// them, whether one says `said`, and a click on the first that does.
const HEAD = { width: 420, dx: 4, changes: true };
const headers = () => tooltips(HEAD);
const says = async (said: string) => !!(await tooltip(holds(said), HEAD));
const tap = async (said: string) => {
  const at = await tooltip(holds(said), HEAD);
  assert.ok(at, `no header's tooltip says ${said}`);
  await page.mouse.click(at.x, at.y);
};
// Session A's first hour, its subagent's call among its own.
const firstHour = async () => {
  await page.fill("#from", "2026-11-02T09:58");
  await page.fill("#to", "2026-11-02T10:30");
  await page.locator("#to").press("Enter");
};

test("a lane header's button opens a session's subagents in rows of their own, which the exports keep", async () => {
  await firstHour();
  await tap("Open its subagents' rows");
  assert.ok(await says("Look around · subagent of Price list"), "no row for the subagent");
  // Its calls meter against the busiest subagent's, and Context gives it a
  // row of its own context, on the page's scale.
  const row = (await tooltip(holds("Look around · subagent of Price list"), HEAD))!;
  assert.match(row.t, /1 call in view, the busiest of its group/);
  await page.locator('[data-mark="+context"]').click();
  const context = await tooltip(starts("151,900 tokens of context · "));
  assert.ok(context, "no context row for the subagent");
  assert.match(context.t, /This subagent's largest request until its next prompt/);
  // Input adds a row under Context's, each request in it, the subagent's in
  // its own lane; both stay.
  await page.locator('[data-mark="+input"]').click();
  assert.deepEqual(
    await page
      .locator('#legend [data-mark^="+"][aria-pressed="true"]')
      .evaluateAll((ms) => ms.map((m) => m.dataset.mark)),
    ["+context", "+input"],
  );
  assert.ok(await tooltip(starts("151,900 tokens of context · ")), "Input took the subagent's context row away");
  const tips = await tooltips();
  const sub = tips.find((h) =>
    h.t.startsWith("2,100 tokens of input: 0 read from the cache, 0 written to it, 2,100 new"),
  );
  assert.ok(sub, "no input row for the subagent");
  assert.match(sub.t, /\$0\.0022 at API list prices[^]*50 tokens of output|30 tokens of output/);
  assert.match(sub.t, /Look around/);
  const owns = tips.filter((h) =>
      h.t.startsWith("5,800 tokens of input: 4,000 read from the cache, 600 written to it"),
    ),
    own = owns[owns.length >> 1];
  assert.ok(own, "no input row for the session");
  // On a page of 100 requests or fewer, the row's top is the largest: here
  // a compaction's, estimated.
  assert.match(own.t, /The row's top is 169,900 tokens, the page's largest request\./);
  // A request opens its turn.
  await page.mouse.click(own.x, own.y);
  assert.match(await page.locator("#panel").innerText(), /^(?!In view)[^]*Add the price list/);
  await page.locator('[data-mark="+input"]').click();
  assert.ok(!!(await tooltip(starts("Grep · Files · subagent"))), "the subagent's call is not in view");
  // What it was told, marked in its row, opens its turn.
  const told = await tooltip(starts("Subagent prompt"));
  assert.ok(told, "no subagent prompt in its row");
  assert.match(told.t, /Look around[^]*Find the totals[^]*The totals are in prices\.md\./);
  await page.mouse.click(told.x, told.y);
  assert.match(
    await page.locator("#panel").innerText(),
    /^↳ Look around\n+Subagent prompt[^]*Find the totals[^]*The totals are in prices\.md\.[^]*Grep/,
  );
  await page.keyboard.press("Escape");
  // Its row's name opens the call that started it.
  await tap("Look around · subagent of Price list");
  assert.match(await page.locator("#panel").innerText(), /Agent[^]*Look around/);
  // Its arguments and answer are in its session's report.
  assert.match(
    await page.locator("#panel").innerText(),
    /Its session's report holds them\.\n+coding-agent-timeline report --session aaaa1111 --open/,
  );
  await page.keyboard.press("Escape");
  // The exports keep its rows open.
  await page.click("#expBtn");
  const [data] = await saveExport("subagents.html");
  assert.deepEqual([data.init.subs, data.agents.length, data.callAgents.filter(Boolean).length], [["aaaa1111"], 1, 1]);
  // And its context, and the requests in range, each on its lane and in its
  // turn, with the turn of its session whose figures hold it.
  assert.equal(data.agentPrompts[0].cx, 151_900);
  assert.deepEqual(
    data.agentRequests!.map(([, ...rest]) => rest),
    [
      [0, 0, 2000, 50, 0, 0, 0.0022, 1],
      // Its compaction's request, estimated: it read no summary.
      [0, 0, 1900, 0, 2000, 148000, 0.1871, 1, 1],
      [0, 0, 2100, 30, 0, 0, 0.0022, 1],
    ],
  );
  assert.equal(data.prompts[1].s, data.agents[0][0]);
  assert.ok(data.requests!.length > 0);
  for (const [t, s, k] of data.requests!) {
    assert.equal(data.prompts[k].s, s);
    assert.ok(t >= 0 && t <= data.span![1]);
  }
  assert.deepEqual(errors, []);
});

test("the sessions' group header's buttons step it from their subagents' rows to only the header, and back", async () => {
  await firstHour();
  await tap("Open its subagents' rows");
  // Sessions: their subagents' rows, a lane each, one lane for all, the
  // group header only, and back.
  await tap("Collapse · the sessions without their subagents' rows");
  assert.equal(await says("subagent of"), false);
  await tap("Collapse · one lane for all the sessions");
  assert.equal(await says("Open its subagents' rows"), false);
  assert.ok(await says("All sessions · 1 session in view"));
  // It has no context row: one session's context over another's says nothing.
  const tall = async () =>
    (await tooltips({ width: 200, dx: 40, dy: 1 })).filter((h) => h.t.startsWith("All sessions")).length;
  const h = await tall();
  await page.locator('[data-mark="+context"]').click();
  assert.equal(await tall(), h);
  await page.locator('[data-mark="+context"]').click();
  assert.ok(!!(await tooltip(starts("Grep · Files · subagent"))), "the joined lane holds no call");
  await tap("Collapse · no lane for the sessions, only this group header");
  assert.equal(await says("All sessions"), false);
  assert.ok(await says("Fully collapsed"));
  // The group header brings back what the group held.
  await tap("Expand this group");
  assert.ok(await says("All sessions · 1 session in view"));
  await tap("Expand · a lane for each session");
  await tap("Expand · each session's subagents in rows of their own");
  assert.ok(await says("Look around · subagent of Price list"));
  assert.ok(await says("Fully expanded"));
  await tap("Collapse · the sessions without their subagents' rows");
  assert.deepEqual(errors, []);
});

test("the repositories' and the images' group headers' buttons step each group, and a double click zooms nothing", async () => {
  // The repositories and the images: one lane for all, a lane each. A
  // double click on a button is two clicks, and zooms nothing.
  await press("All");
  const range = (await view()).range,
    plus = (await tooltip(holds("Expand · a lane for each repository"), HEAD))!;
  await page.mouse.dblclick(plus.x, plus.y);
  assert.deepEqual((await view()).range, range);
  await tap("Collapse · one lane for all the repositories");
  for (const [one, many] of [
    ["repository", "repositories"],
    ["image", "images"],
  ]) {
    await tap(`Expand · a lane for each ${one}`);
    await tap(`Collapse · one lane for all the ${many}`);
    assert.ok(await says(`Expand · a lane for each ${one}`));
    // Only its group header, as the sessions'.
    const lanes = (await headers()).length;
    await tap(`Collapse · no lane for the ${many}, only this group header`);
    assert.ok(await says(`Expand · one lane for all the ${many}`));
    assert.ok((await headers()).length < lanes, `the ${many} still show a lane`);
    await tap(`Expand · one lane for all the ${many}`);
    assert.ok(await says(`Expand · a lane for each ${one}`));
  }
  assert.deepEqual(errors, []);
});

test("the legend keeps each mark with what it belongs to", async () => {
  const groups = await page
    .locator("#legend .grp")
    .evaluateAll((gs) =>
      gs.map((g): [string, string[]] => [
        g.querySelector<HTMLElement>("[data-grp]")!.innerText,
        [...g.querySelectorAll<HTMLElement>("[data-mark]")].map((s) => s.innerText.trim()),
      ]),
    );
  assert.deepEqual(
    groups.slice(0, 4).map(([g]) => g.toLowerCase()),
    ["sessions", "calls", "measure", "repositories"],
  );
  assert.deepEqual(groups[0][1], [
    "Prompt",
    "Notification",
    "Subagent",
    "Message",
    "Answer",
    "Compaction",
    "Branch",
    "API error",
  ]);
  assert.deepEqual(groups[1][1].slice(-2), ["Subagent", "Error"]);
  assert.deepEqual(groups[2][1], ["Context", "Cost", "Input", "Output"]);
  assert.deepEqual(groups[3][1], ["Commit", "PR", "Open", "Closed", "Release"]);
  assert.deepEqual([groups[4][0].toLowerCase(), groups[4][1]], ["images", ["Image", "Running"]]);
});

test("a group header's tooltip follows the click that changes it", async () => {
  await page.fill("#from", "2026-11-02T09:58");
  await page.fill("#to", "2026-11-02T10:30");
  await page.locator("#to").press("Enter");
  const at = await page.evaluate(() => {
    const tl = document.querySelector<HTMLCanvasElement>("#tl")!,
      tip = document.querySelector<HTMLElement>("#tip")!,
      box = tl.getBoundingClientRect();
    for (let y = box.top + 2; y < box.bottom; y += 3)
      for (let x = box.left + 2; x < box.left + 420; x += 4) {
        tl.dispatchEvent(new PointerEvent("pointermove", { clientX: x, clientY: y, bubbles: true }));
        if (!tip.hidden && tip.innerText.startsWith("Collapse")) return { x, y, t: tip.innerText };
      }
  });
  assert.ok(at, "no group header says Collapse");
  await page.mouse.move(at.x, at.y);
  await page.mouse.down();
  await page.mouse.up();
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
  const now = await page.locator("#tip").innerText();
  assert.notEqual(now, at.t, "the tooltip still says what the click changed");
  assert.match(now, /^(Collapse|Expand)/);
  assert.deepEqual(errors, []);
});

test("a tooltip stays hidden when the pointer leaves after a lane button click", async () => {
  await page.fill("#from", "2026-11-02T09:58");
  await page.fill("#to", "2026-11-02T10:30");
  await page.locator("#to").press("Enter");
  const at = await tooltip(holds("Open its subagents' rows"), { width: 200 });
  assert.ok(at, "no session has a subagents button in view");
  await page.evaluate(({ x, y }) => {
    const tl = document.querySelector<HTMLCanvasElement>("#tl")!,
      init = { clientX: x, clientY: y, bubbles: true };
    tl.dispatchEvent(new PointerEvent("pointermove", init));
    tl.dispatchEvent(new PointerEvent("pointerup", { ...init, button: 0 }));
    tl.dispatchEvent(new PointerEvent("pointerleave"));
  }, at);
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
  assert.equal(await page.locator("#tip").evaluate((tip: HTMLElement) => tip.hidden), true);
  assert.deepEqual(errors, []);
});

test("a lane header's solo button shows its lane alone in its group, ⌘ or ctrl adds one, and the group header shows them all again", async () => {
  await page.keyboard.press("Escape");
  await page.fill("#from", "2026-11-02T09:58");
  await page.fill("#to", "2026-11-02T18:30");
  await page.locator("#to").press("Enter");
  const mod = await page.evaluate(() => (/Mac|iP/.test(navigator.platform) ? "Meta" : "Control"));
  const headers = () =>
    page.evaluate(() => {
      const tl = document.querySelector<HTMLCanvasElement>("#tl")!,
        tip = document.querySelector<HTMLElement>("#tip")!,
        box = tl.getBoundingClientRect(),
        found: Tip[] = [];
      for (let y = box.top + 2; y < box.bottom; y += 3)
        for (let x = box.left + 2; x < box.left + 230; x += 3) {
          tl.dispatchEvent(new PointerEvent("pointermove", { clientX: x, clientY: y, bubbles: true }));
          if (!tip.hidden && tip.innerText && found.at(-1)?.t !== tip.innerText) found.push({ x, y, t: tip.innerText });
        }
      tl.dispatchEvent(new PointerEvent("pointerleave"));
      return found;
    });
  const names = async () => (await headers()).map((h) => h.t.split("\n")[0]);
  const { stats } = await view();
  let c = await headers();
  assert.ok(
    c.some((h) => h.t.startsWith("Price list")),
    "the first session is not in view",
  );
  const last = c.filter((h) => h.t.startsWith("Solo · only this session among the sessions")).at(-1)!;
  await page.mouse.click(last.x, last.y);
  assert.ok(!(await names()).includes("Price list"), "the other sessions still show");
  assert.notEqual((await view()).stats, stats, "the counts did not follow the solo");
  // While the key is held the others come back, to add one.
  await page.keyboard.down(mod);
  c = await headers();
  const add = c.find((h) => h.t.startsWith("Solo · only this session among the sessions"));
  assert.ok(add, "holding the key does not show the others");
  await page.mouse.click(add.x, add.y);
  await page.keyboard.up(mod);
  const now = await names();
  assert.ok(
    now.includes("Price list") && now.filter((t) => t === "Solo · only this session").length >= 1,
    "the session ⌘-clicked was not added",
  );
  // Over the lane headers, the key's scroll moves no time.
  const range = (await view()).range;
  await page.evaluate(() => {
    const tl = document.querySelector<HTMLCanvasElement>("#tl")!,
      box = tl.getBoundingClientRect();
    tl.dispatchEvent(
      new WheelEvent("wheel", {
        clientX: box.left + 40,
        clientY: box.top + 120,
        deltaY: 120,
        metaKey: true,
        ctrlKey: !/Mac|iP/.test(navigator.platform),
        bubbles: true,
        cancelable: true,
      }),
    );
  });
  assert.deepEqual((await view()).range, range, "scrolling over the lane headers with the key zoomed");
  // The group's own solo button shows them all again.
  const all = (await headers()).find((h) => h.t.startsWith("Show all the sessions again"))!;
  await page.mouse.click(all.x, all.y);
  assert.equal((await view()).stats, stats);
  assert.ok(!(await names()).some((t) => t.startsWith("Show all the sessions")), "a solo is left");
  assert.deepEqual(errors, []);
});

test("a lane's row with nothing shown leaves: how many images ran, once the legend hides their runs", async () => {
  await page.fill("#from", "2026-11-03T14:55");
  await page.fill("#to", "2026-11-03T16:45");
  await page.locator("#to").press("Enter");
  const join = await tooltip(/^(Collapse|Expand) · one lane for all the images/);
  if (join) await page.mouse.click(join.x, join.y);
  const running = async () => !!(await tooltip(/^\d+ (image|images) running/));
  assert.ok(await running(), "no lane says how many images ran");
  const mark = page.locator("#legend [data-mark]", { hasText: /^Running$/ });
  await mark.click();
  assert.ok(!(await running()), "the lane stayed with its runs hidden");
  await mark.click();
  assert.deepEqual(errors, []);
});

test("Context adds a row of each session's context; a lane header meters its calls, takes a colour, a height and solo safe", async () => {
  await page.locator("[data-span=all]").click();
  await page.locator('[data-mark="+context"]').click();
  await page.fill("#from", "2026-11-02T09:58");
  await page.fill("#to", "2026-11-02T10:25");
  await page.locator("#to").press("Enter");
  const tips = await tooltips();
  assert.ok(
    tips.some((h) => h.t.startsWith("5,800 tokens of context · ")),
    "no context row",
  );
  const header = tips.find((h) => h.t.startsWith("Price list\n"))!;
  assert.match(header.t, /10 calls in view, the busiest of its group/);
  // A colour, from a right-click on the lane header.
  await page.mouse.click(header.x, header.y, { button: "right" });
  await page.locator('#colorPop [data-c="green"]').click();
  assert.ok(await page.locator("#colorPop").isHidden());
  assert.equal(await page.evaluate(() => localStorage.getItem("usage-timeline.colors")), '{"s:aaaa1111":"green"}');
  // Taller rows, from the lane header's lower edge; a double click puts it back.
  const edge = tips.find((h) => h.t.startsWith("Drag for taller"))!;
  const h0 = await page.evaluate(() => document.querySelector<HTMLElement>("#spacer")!.offsetHeight);
  await page.mouse.move(edge.x, edge.y);
  await page.mouse.down();
  await page.mouse.move(edge.x, edge.y + 60, { steps: 4 });
  await page.mouse.up();
  assert.match((await page.evaluate(() => localStorage.getItem("usage-timeline.heights")))!, /"s:aaaa1111":/);
  await page.mouse.dblclick(edge.x, edge.y + 60);
  assert.equal(await page.evaluate(() => localStorage.getItem("usage-timeline.heights")), "{}");
  assert.equal(await page.evaluate(() => document.querySelector<HTMLElement>("#spacer")!.offsetHeight), h0);
  // Solo safe: ⌥-click on S, and the tooltip says it.
  await page.locator("[data-span=all]").click();
  const solo = (await tooltip(starts("Solo · only this session")))!;
  await page.keyboard.down("Alt");
  await page.mouse.click(solo.x, solo.y);
  await page.keyboard.up("Alt");
  assert.equal(await page.evaluate(() => localStorage.getItem("usage-timeline.soloSafe")), '["s:aaaa1111"]');
  // Put back.
  await page.keyboard.down("Alt");
  await page.mouse.click(solo.x, solo.y);
  await page.keyboard.up("Alt");
  assert.equal(await page.evaluate(() => localStorage.getItem("usage-timeline.soloSafe")), "[]");
  const header2 = (await tooltip(starts("Price list\n")))!;
  await page.mouse.click(header2.x, header2.y, { button: "right" });
  await page.locator('#colorPop [data-c=""]').click();
  assert.equal(await page.evaluate(() => localStorage.getItem("usage-timeline.colors")), "{}");
  await page.locator('[data-mark="+context"]').click();
  assert.deepEqual(errors, []);
});

test("a lane header's colours are a dialog: the focus moves into it and back, Esc closes it, and it is the one popover open", async () => {
  await page.locator("[data-span=all]").click();
  const header = (await tooltip(starts("Price list\n"), { width: 220, dx: 20 }))!;
  const pop = page.locator("#colorPop"),
    focus = () =>
      page.evaluate(() => {
        const a = document.activeElement!;
        return a.matches("#colorPop button") ? `swatch ${(a as HTMLElement).dataset.c}` : a.id || a.tagName;
      });
  // What had the focus gets it back: here, All, just pressed.
  await page.mouse.click(header.x, header.y, { button: "right" });
  assert.equal(await pop.getAttribute("role"), "dialog");
  assert.equal(await focus(), "swatch ", "the focus is not on None, the lane having no colour");
  assert.deepEqual(await pop.locator("[aria-pressed=true]").evaluateAll((bs) => bs.map((b) => b.textContent)), [
    "None",
  ]);
  await page.keyboard.press("Shift+Tab");
  assert.equal(await focus(), "swatch pink");
  await page.keyboard.press("Enter");
  assert.ok(await pop.isHidden());
  assert.equal(await page.evaluate(() => localStorage.getItem("usage-timeline.colors")), '{"s:aaaa1111":"pink"}');
  assert.equal(
    await page.evaluate(() => (document.activeElement as HTMLElement).dataset.span),
    "all",
    "the focus did not go back to what had it",
  );
  // Again, on the lane's colour; Esc closes it and gives the focus back.
  await page.mouse.click(header.x, header.y, { button: "right" });
  assert.equal(await focus(), "swatch pink");
  assert.equal(await pop.locator('[data-c="pink"]').getAttribute("aria-pressed"), "true");
  await page.keyboard.press("Escape");
  assert.ok(await pop.isHidden());
  assert.equal(await page.evaluate(() => (document.activeElement as HTMLElement).dataset.span), "all");
  // A toolbar popover opened closes the colours, and a right-click closes it.
  await page.mouse.click(header.x, header.y, { button: "right" });
  await page.locator("#ordBtn").focus();
  await page.keyboard.press("Enter");
  assert.ok((await page.locator("#ordPop").isVisible()) && (await pop.isHidden()));
  await page.mouse.click(header.x, header.y, { button: "right" });
  assert.ok((await page.locator("#ordPop").isHidden()) && (await pop.isVisible()));
  // A press outside closes it.
  await page.mouse.click(header.x + 400, header.y);
  assert.ok(await pop.isHidden());
  await page.mouse.click(header.x, header.y, { button: "right" });
  await page.locator('#colorPop [data-c=""]').click();
  assert.equal(await page.evaluate(() => localStorage.getItem("usage-timeline.colors")), "{}");
  assert.deepEqual(errors, []);
});

test("the colours keep to the palette's: a lane's other colour is none, from the storage or a page's data", async () => {
  const pressed = () => page.locator("#colorPop [aria-pressed=true]").evaluateAll((bs) => bs.map((b) => b.textContent)),
    onNone = () => page.evaluate(() => document.activeElement === document.querySelector('#colorPop [data-c=""]'));
  const header = async () => {
    await press("All");
    return (await tooltip(starts("Price list\n"), { width: 220, dx: 20 }))!;
  };
  await page.evaluate(() =>
    localStorage.setItem(
      "usage-timeline.colors",
      JSON.stringify({ "s:aaaa1111": "brown", "r:example/shop": "blue", "s:bbbb2222": "brown" }),
    ),
  );
  await page.reload();
  await page.waitForFunction(() => document.querySelector("#stats")!.textContent.length > 0);
  const at = await header();
  await page.mouse.click(at.x, at.y, { button: "right" });
  assert.deepEqual(await pressed(), ["None"]);
  assert.ok(await onNone(), "the focus is not on None");
  await page.keyboard.press("Shift+Tab");
  await page.keyboard.press("Enter");
  assert.equal(
    await page.evaluate(() => localStorage.getItem("usage-timeline.colors")),
    '{"r:example/shop":"blue","s:aaaa1111":"pink"}',
  );
  assert.deepEqual(errors, []);
  // The same, sent in a page's data, which the storage would win over.
  await page.evaluate(() => localStorage.clear());
  const data = JSON.parse(
    fs.readFileSync(path.join(ROOT, "test", "fixture", "expected", "forges", "data.json"), "utf8"),
  ) as { built: string; init?: unknown };
  data.built = "2026-11-05T12:00:00+00:00";
  data.init = { colors: { "s:aaaa1111": "brown", "s:bbbb2222": "toString" } };
  usePage(await open(writePage(tmp, JSON.stringify(data), path.join(tmp, "colours.html"))));
  const sent = await header();
  await page.mouse.click(sent.x, sent.y, { button: "right" });
  assert.deepEqual(await pressed(), ["None"]);
  assert.ok(await onNone(), "the focus is not on None");
  assert.deepEqual(errors, []);
});

test("the colours close as the focus leaves them, and give it back to a toolbar popover's button they closed", async () => {
  await press("All");
  const header = (await tooltip(starts("Price list\n"), { width: 220, dx: 20 }))!;
  const pop = page.locator("#colorPop"),
    focus = () =>
      page.evaluate(() => {
        const a = document.activeElement!;
        return a.matches("#colorPop button") ? `swatch ${(a as HTMLElement).dataset.c}` : a.id || a.tagName;
      });
  // Tab past None, the last of them, and Shift+Tab before the first.
  await page.mouse.click(header.x, header.y, { button: "right" });
  assert.equal(await focus(), "swatch ");
  await page.keyboard.press("Tab");
  assert.ok(await pop.isHidden(), "Tab left the colours open");
  await page.mouse.click(header.x, header.y, { button: "right" });
  for (let i = 0; i < 9; i++) await page.keyboard.press("Shift+Tab");
  assert.ok(await pop.isHidden(), "Shift+Tab left the colours open");
  // The focus the window loses leaves them open.
  await page.mouse.click(header.x, header.y, { button: "right" });
  await page.evaluate(() => (document.activeElement as HTMLElement).blur());
  assert.ok(await pop.isVisible(), "a blur closed the colours");
  await page.keyboard.press("Escape");
  // A toolbar popover is left open as the focus leaves it.
  await page.locator("#ordBtn").click();
  await page.locator("#ordReset").focus();
  await page.keyboard.press("Tab");
  assert.ok(await page.locator("#ordPop").isVisible());
  // From a control in Order, which the right-click closes, the focus goes
  // back to Order's button.
  await page.locator("#ordPop select").first().focus();
  await page.mouse.click(header.x, header.y, { button: "right" });
  assert.ok((await page.locator("#ordPop").isHidden()) && (await pop.isVisible()));
  await page.keyboard.press("Escape");
  assert.equal(await focus(), "ordBtn");
  assert.deepEqual(errors, []);
});

test("a lane's name in Lanes opens its colours under it, by a right-click, Shift+F10 or the menu key", async () => {
  await press("All");
  // Once the panel shows all of it, settled.
  await page.waitForFunction(() => document.querySelector("[data-sec=mixer] .nm")?.textContent === "Parser loader");
  const name = page.locator("[data-sec=mixer] [data-mgo=s]").first(),
    pop = page.locator("#colorPop");
  // Under the name, inside the window.
  const under = () =>
    page.evaluate(() => {
      const n = document.querySelector("[data-sec=mixer] [data-mgo=s]")!.getBoundingClientRect(),
        b = document.querySelector<HTMLElement>("#colorPop")!;
      return (
        b.offsetLeft === Math.round(Math.min(innerWidth - b.offsetWidth - 8, n.left)) &&
        b.offsetTop === Math.round(Math.min(innerHeight - b.offsetHeight - 8, n.bottom))
      );
    });
  const onName = () =>
    page.evaluate(() => document.activeElement === document.querySelector("[data-sec=mixer] [data-mgo=s]"));
  for (const keys of ["Shift+F10", "ContextMenu"]) {
    await name.focus();
    await page.keyboard.press(keys);
    assert.ok(await pop.isVisible(), `${keys} did not open the colours`);
    assert.ok(await under(), `${keys} opened the colours elsewhere than under the name`);
    assert.ok(await page.evaluate(() => document.activeElement!.matches('#colorPop [data-c=""]')));
    await page.keyboard.press("Escape");
    assert.ok(await pop.isHidden());
    assert.ok(await onName(), `the focus did not go back to the name from ${keys}`);
  }
  await name.scrollIntoViewIfNeeded();
  const at = (await name.boundingBox())!;
  await page.mouse.click(at.x + at.width / 2, at.y + at.height / 2, { button: "right" });
  assert.ok(await pop.isVisible(), "a right-click did not open the colours");
  assert.ok(await under(), "a right-click opened the colours elsewhere than under the name");
  const key = await page.locator("[data-sec=mixer] .mix").first().locator("[data-mk]").getAttribute("data-mk");
  await pop.locator('[data-c="green"]').click();
  assert.equal(
    await page.evaluate(() => localStorage.getItem("usage-timeline.colors")),
    JSON.stringify({ [key!]: "green" }),
  );
  assert.ok(await onName(), "the focus did not go back to the name from a colour");
  // The keys sheet says so.
  await page.locator("#panel").focus();
  await page.keyboard.press("?");
  assert.match(
    await page.locator("#keys").innerText(),
    /Right-click(, ⇧F10 or Menu| or ⇧F10) on a lane's name in Lanes\s+Give the lane a colour/,
  );
  assert.deepEqual(errors, []);
});

test("the menu key opens a lane's colours once, whichever event comes, and never the browser's menu over them", async () => {
  await press("All");
  await page.waitForFunction(() => document.querySelector("[data-sec=mixer] .nm")?.textContent === "Parser loader");
  const pop = page.locator("#colorPop");
  /** Sends the menu's event to `sel`, or to what has the focus, and says
   * whether the page took it from the browser. */
  const menu = (sel?: string) =>
    page.evaluate((sel) => {
      const e = new MouseEvent("contextmenu", { bubbles: true, cancelable: true });
      (sel ? document.querySelector(sel)! : document.activeElement!).dispatchEvent(e);
      return e.defaultPrevented;
    }, sel);
  await page.locator("[data-sec=mixer] [data-mgo=s]").first().focus();
  await page.keyboard.press("ContextMenu");
  assert.ok(await pop.isVisible());
  // On Windows, the key's release sends the menu's event to the swatch the
  // focus went to.
  assert.equal(await menu(), true, "the browser's menu opens over the colours");
  assert.ok(await pop.isVisible());
  // A browser that sends it to the name as well opens them no second time:
  // the focus stays where it went in them.
  await pop.locator('[data-c="green"]').focus();
  assert.equal(await menu("[data-sec=mixer] [data-mgo=s]"), true);
  assert.ok(await pop.isVisible());
  assert.ok(await page.evaluate(() => document.activeElement!.matches('#colorPop [data-c="green"]')));
  assert.deepEqual(errors, []);
});

test("the panel's Lanes lists the lanes in view, busiest first, with their S and ×", async () => {
  await page.locator("[data-span=all]").click();
  await page.waitForFunction(() => document.querySelector("[data-sec=mixer] .nm")?.textContent === "Parser loader");
  const mixer = page.locator("[data-sec=mixer]");
  const names = await mixer.locator(".nm").allInnerTexts();
  assert.deepEqual(names.slice(0, 2), ["Parser loader", "Price list"]);
  assert.match(await mixer.innerText(), /28 min · 13 calls · 3 failed · \$0\.88/);
  await mixer.locator("[data-mg=sessions]").nth(1).click();
  await page.waitForFunction(() => document.querySelector<HTMLElement>("#stats")!.innerText.includes("10TOOL CALLS"));
  assert.equal(await page.locator("[data-sec=mixer] .mix.off").count(), 9, "the others are not dimmed");
  await page.locator("[data-sec=mixer] [data-mg=sessions]").nth(1).click();
  await page.waitForFunction(() => document.querySelector<HTMLElement>("#stats")!.innerText.includes("62TOOL CALLS"));
  assert.deepEqual(errors, []);
});
