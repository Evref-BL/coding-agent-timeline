// The panel beside the timeline: what an export keeps of it, where the focus
// goes when a press in it takes its control away, and the message it scrolls
// to.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "@playwright/test";
import { errors, markup, page, press, saveExport, setUp, tmp, tooltips } from "./helpers.ts";

setUp();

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
  await page.fill("#q", "price");
  await page.waitForFunction(() => document.querySelector("#panel [data-go='p']"));
  await exportNow("what a search found");
  await page.locator("#panel [data-go='p']", { hasText: "Add the price list" }).click();
  await page.locator("#panel [data-msg]").first().click();
  await exportNow("a turn and its message");
  await page.locator("#panel [data-pk^='commit:']").first().click();
  await exportNow("a commit");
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

test("a message clicked on the timeline scrolls into view in the panel, once", async () => {
  await page.setViewportSize({ width: 1400, height: 560 });
  await page.fill("#from", "2026-11-02T09:59");
  await page.fill("#to", "2026-11-02T10:02");
  await page.locator("#to").press("Enter");
  const said = (await tooltips()).find((h) => h.t.startsWith("Agent message"))!;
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
