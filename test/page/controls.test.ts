// The page's controls: Clear, history, folds, the keys buttons name, the
// search's lanes, the cursor, zoom history, the toolbar's popovers, the key
// sheet, Align, and Space.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "@playwright/test";
import { writePage } from "../../lib/build.ts";
import {
  setUp,
  page,
  errors,
  ROOT,
  exported,
  open,
  saveExport,
  markup,
  tmp,
  usePage,
  view,
  tooltips,
  tooltip,
  starts,
  press,
} from "./helpers.ts";

setUp();

test("the keys sheet keeps each section visible in its own grid area", async () => {
  await page.locator("#keysBtn").click();
  const sections = page.locator("dialog.keys section");
  const result = await sections.evaluateAll((els) => {
    const boxes = els.map((el) => {
      const box = el.getBoundingClientRect(),
        heading = el.querySelector("h3")!,
        head = heading.getBoundingClientRect();
      return {
        name: heading.textContent,
        box: [box.left, box.top, box.right, box.bottom],
        hit: document.elementFromPoint(head.left + head.width / 2, head.top + head.height / 2),
        section: el,
      };
    });
    return boxes.map((a, i) => ({
      name: a.name,
      visible: a.hit === a.section || a.section.contains(a.hit),
      overlaps: boxes.some(
        (b, j) => i !== j && a.box[0] < b.box[2] && a.box[2] > b.box[0] && a.box[1] < b.box[3] && a.box[3] > b.box[1],
      ),
    }));
  });
  assert.ok(
    result.every((s) => s.visible && !s.overlaps),
    JSON.stringify(result),
  );
  assert.deepEqual(errors, []);
});

test("a repository's related session row spans its linked turn, not the session's other work", async () => {
  const data = JSON.parse(
    fs.readFileSync(path.join(ROOT, "test", "fixture", "expected", "forges", "data.json"), "utf8"),
  ) as any;
  data.built = "2026-11-05T12:00:00+00:00";
  data.repos = [data.repos[1]];
  data.repoProjects = [data.repoProjects[1]];
  data.commitUrls = { "example/shop": data.commitUrls["example/shop"] };
  data.commits = [data.commits[0]];
  data.commits[0][1] = 0;
  data.prs = [];
  data.releases = [];
  data.sessions[0].b = 86400;
  usePage(await open(writePage(tmp, JSON.stringify(data), path.join(tmp, "related-span.html"))));
  await page.locator("[data-span=all]").click();
  await page.locator("#alignBtn").click();
  await page.selectOption("#alignBy", "repos");
  await page.locator("#alignRelated").click();
  const box = (await page.locator("#align").boundingBox())!;
  let rowY = -1;
  for (let y = box.y + 34; y < box.y + box.height - 4; y += 3) {
    await page.mouse.move(box.x + 60, y);
    if ((await page.locator("#tip").innerText()).includes("Session · Price list")) {
      rowY = y;
      break;
    }
  }
  assert.notEqual(rowY, -1, "the commit's related session row was not shown");
  const linked = await page.evaluate((box) => {
    const canvas = document.querySelector<HTMLCanvasElement>("#align")!,
      tip = document.querySelector<HTMLElement>("#tip")!,
      y = box.y + 28 + 34 + 3,
      found: string[] = [];
    for (let x = box.x + 45; x < box.x + box.width - 4; x += 2) {
      canvas.dispatchEvent(new PointerEvent("pointermove", { clientX: x, clientY: y, bubbles: true }));
      if (tip.innerText.includes("Linked ")) found.push(tip.innerText);
    }
    return found;
  }, box);
  assert.ok(linked.length > 0, "the linked turn was not drawn in the related row");
  assert.ok(!linked.some((tip) => /Linked .* \+\d+ min/.test(tip)), "an unrelated later turn appeared in the row");
  assert.deepEqual(errors, []);
});

test("the header's Clear takes off what a click or a search left highlighted, wherever the panel is", async () => {
  await page.keyboard.press("Escape");
  await page.fill("#from", "2026-11-02T09:59");
  await page.fill("#to", "2026-11-02T10:02");
  await page.locator("#to").press("Enter");
  // The week the page opened on has failed calls of its own.
  await page.locator("#panel", { hasText: "Mon 2 Nov, 09:59" }).waitFor();
  const clear = page.locator("#clearBtn");
  assert.ok(await clear.isDisabled(), "Clear is on with nothing highlighted");
  await page.locator("#panel [data-fs]").first().click();
  assert.equal(await clear.getAttribute("title"), "Clear the failed calls outlined (Esc)");
  // A failed call's panel has no clear of its own; the outline stays.
  await page.locator("#panel [data-fc]").first().click();
  assert.equal(await page.locator("#fclear").count(), 0);
  await page.fill("#q", "price");
  await page.waitForFunction(() =>
    document.querySelector<HTMLElement>("#clearBtn")!.title.startsWith("Clear the search"),
  );
  assert.equal(
    await clear.getAttribute("title"),
    "Clear the search “price”, the failed calls outlined and what is picked (Esc)",
  );
  await clear.click();
  assert.ok(await clear.isDisabled(), "Clear stayed on after clearing");
  assert.equal(await page.inputValue("#q"), "");
  assert.equal(await page.locator("#fpicked").count(), 0, "the failed calls are still picked");
  // Escape does the same.
  await page.locator("#panel [data-fs]").first().click();
  await page.locator("#tl").focus();
  await page.keyboard.press("Escape");
  assert.ok(await clear.isDisabled(), "Escape left the failed calls outlined");
  assert.deepEqual(errors, []);
});

test("back and forward go through what was selected, ‹ › as the browser's own", async () => {
  await page.keyboard.press("Escape");
  await page.fill("#from", "2026-11-02T09:59");
  await page.fill("#to", "2026-11-02T10:02");
  await page.locator("#to").press("Enter");
  const title = () => page.locator("#panel h2").first().innerText();
  const tips = await tooltips();
  const bash = tips.find((h) => h.t.startsWith("Bash · Shell"))!,
    read = tips.find((h) => h.t.startsWith("Read"))!;
  await page.mouse.click(bash.x, bash.y);
  await page.mouse.click(read.x, read.y);
  assert.equal(await title(), "Read");
  assert.match((await page.locator("#back").getAttribute("title"))!, /^Back to “Bash”/);
  assert.ok(await page.locator("#fwd").isDisabled());
  await page.locator("#back").click();
  await page.waitForFunction(() => document.querySelector("#panel h2")?.textContent === "Bash");
  assert.match((await page.locator("#fwd").getAttribute("title"))!, /^Forward to “Read”/);
  await page.locator("#fwd").click();
  await page.waitForFunction(() => document.querySelector("#panel h2")?.textContent === "Read");
  // Clearing is an entry too: the browser's back brings the selection back.
  await page.keyboard.press("Escape");
  assert.equal(await title(), "In view");
  await page.goBack();
  await page.waitForFunction(() => document.querySelector("#panel h2")?.textContent === "Read");
  await page.keyboard.press("Escape");
  assert.deepEqual(errors, []);
});

test("Alt-scroll over the panel steps selection history once per burst", async () => {
  await page.fill("#from", "2026-11-02T09:59");
  await page.fill("#to", "2026-11-02T10:02");
  await page.locator("#to").press("Enter");
  const title = () => page.locator("#panel h2").first().innerText(),
    tips = await tooltips(),
    bash = tips.find((h) => h.t.startsWith("Bash · Shell"))!,
    read = tips.find((h) => h.t.startsWith("Read"))!;
  await page.mouse.click(bash.x, bash.y);
  await page.mouse.click(read.x, read.y);
  assert.equal(await title(), "Read");

  const burst = await page.locator("#panel").evaluate((panel) =>
    Array.from({ length: 5 }, () => {
      const event = new WheelEvent("wheel", { deltaY: -100, altKey: true, bubbles: true, cancelable: true });
      panel.dispatchEvent(event);
      return event.defaultPrevented;
    }),
  );
  assert.deepEqual(burst, [true, true, true, true, true]);
  await page.waitForFunction(() => document.querySelector("#panel h2")?.textContent === "Bash");
  assert.ok(await page.locator("#back").isEnabled());

  await page.waitForTimeout(300);
  const boundary = await page.locator("#panel").evaluate((panel) => {
    const event = new WheelEvent("wheel", { deltaY: -100, altKey: true, bubbles: true, cancelable: true });
    panel.dispatchEvent(event);
    return event.defaultPrevented;
  });
  assert.ok(boundary);
  await page.waitForFunction(() => document.querySelector("#panel h2")?.textContent === "In view");

  await page.waitForTimeout(300);
  const atBoundary = await page.locator("#panel").evaluate((panel) => {
    const event = new WheelEvent("wheel", { deltaY: -100, altKey: true, bubbles: true, cancelable: true });
    panel.dispatchEvent(event);
    return event.defaultPrevented;
  });
  assert.ok(atBoundary, "Alt-scroll at the history boundary was not handled");
  assert.ok(await page.locator("#back").isDisabled());
  assert.equal(await title(), "In view");

  await page.waitForTimeout(300);
  const forward = await page.locator("#panel").evaluate((panel) => {
    const event = new WheelEvent("wheel", { deltaY: 100, altKey: true, bubbles: true, cancelable: true });
    panel.dispatchEvent(event);
    return event.defaultPrevented;
  });
  assert.ok(forward);
  await page.waitForFunction(() => document.querySelector("#panel h2")?.textContent === "Bash");
  await page.waitForTimeout(300);
  await page
    .locator("#panel")
    .evaluate((panel) =>
      panel.dispatchEvent(new WheelEvent("wheel", { deltaY: 100, altKey: true, bubbles: true, cancelable: true })),
    );
  await page.waitForFunction(() => document.querySelector("#panel h2")?.textContent === "Read");

  const editable = await page.locator("#panel").evaluate((panel) => {
    const field = document.createElement("textarea");
    panel.append(field);
    const event = new WheelEvent("wheel", { deltaY: -100, altKey: true, bubbles: true, cancelable: true });
    field.dispatchEvent(event);
    field.remove();
    return event.defaultPrevented;
  });
  assert.equal(editable, false, "the history gesture took a wheel event from an editable field");
  const ordinary = await page.locator("#panel").evaluate((panel) => {
    const event = new WheelEvent("wheel", { deltaY: 100, bubbles: true, cancelable: true });
    panel.dispatchEvent(event);
    return event.defaultPrevented;
  });
  assert.equal(ordinary, false, "ordinary panel scrolling was intercepted");

  await page.waitForTimeout(300);
  await page
    .locator("#panel")
    .evaluate((panel) =>
      panel.dispatchEvent(new WheelEvent("wheel", { deltaY: -100, altKey: true, bubbles: true, cancelable: true })),
    );
  await page.waitForFunction(() => document.querySelector("#panel h2")?.textContent === "Bash");
  await page.mouse.click(read.x, read.y);
  await page.waitForFunction(() => document.querySelector("#panel h2")?.textContent === "Read");
  assert.ok(await page.locator("#fwd").isDisabled(), "a new selection kept stale forward history");
  assert.deepEqual(errors, []);
});

test("the panel folds away, its button on the timeline naming what is open, and the header folds into its title", async () => {
  const size = () =>
    page.evaluate(
      () =>
        new Promise<[number, number]>((done) =>
          requestAnimationFrame(() =>
            requestAnimationFrame(() =>
              done([
                document.querySelector<HTMLCanvasElement>("#tl")!.clientWidth,
                document.querySelector<HTMLCanvasElement>("#tl")!.clientHeight,
              ]),
            ),
          ),
        ),
    );
  await page.fill("#from", "2026-11-02T09:59");
  await page.fill("#to", "2026-11-02T10:02");
  await page.locator("#to").press("Enter");
  const [w, h] = await size();
  const home = () => page.evaluate(() => document.querySelector<HTMLElement>("#foldPanel")!.parentElement!.className);
  assert.equal(await home(), "panel-box", "the fold is not in the panel's corner");
  await page.locator("#foldPanel").click();
  assert.equal(await home(), "tl-box", "the fold is not on the timeline");
  // The timeline takes the panel's room a frame later, and the call moves with it.
  await size();
  const bash = (await tooltip(starts("Bash · Shell")))!;
  await page.mouse.click(bash.x, bash.y);
  assert.ok(await page.locator("#panel").isHidden());
  assert.equal(await page.locator("#foldPanel").getAttribute("title"), "Unfold the panel, open on “Bash”");
  assert.ok((await size())[0] > w + 380, "the timeline did not take all the panel's room");
  await page.locator("#foldTop").click();
  assert.ok((await page.locator("#from").isHidden()) && (await page.locator("#legend").isHidden()));
  const h1 = (await size())[1];
  assert.ok(h1 > h + 80, `the timeline did not take the header's room: ${h} to ${h1}`);
  await page.locator("#foldPanel").click();
  await page.locator("#foldTop").click();
  assert.ok((await page.locator("#panel").isVisible()) && (await page.locator("#from").isVisible()));
  assert.deepEqual(await size(), [w, h]);
  await page.keyboard.press("Escape");
  assert.deepEqual(errors, []);
});

test("the buttons that have a gesture or a key say it", async () => {
  const mod = await page.evaluate(() => (/Mac|iP/.test(navigator.platform) ? "⌘" : "Ctrl"));
  assert.match((await page.locator("#zin").getAttribute("title"))!, new RegExp(`^Zoom in \\(${mod}-scroll or pinch`));
  assert.match((await page.locator("#zout").getAttribute("title"))!, new RegExp(`^Zoom out \\(${mod}-scroll or pinch`));
  await page.fill("#from", "2026-11-02T09:59");
  await page.fill("#to", "2026-11-02T10:02");
  await page.locator("#to").press("Enter");
  const tips = await tooltips();
  const read = tips.find((t) => t.t.startsWith("Read"))!;
  await page.mouse.click(read.x, read.y);
  assert.match((await page.locator("#nx").getAttribute("title"))!, /\(→\)$/);
  assert.match((await page.locator("#cl").getAttribute("title"))!, /^Close it \(Esc/);
  await page.keyboard.press("Escape");
  assert.deepEqual(errors, []);
});

test("the search finds sessions and repositories, and shows only or hides the lanes of what it found", async () => {
  await page.keyboard.press("Escape");
  await page.locator("[data-span=all]").click();
  await page.fill("#q", "shop");
  const sessions = page.locator('#panel [data-sec="q-sessions"]');
  await sessions.waitFor();
  assert.match(await sessions.innerText(), /^SESSIONS · 6\n/);
  assert.match(await page.locator('#panel [data-sec="q-repos"]').innerText(), /example\/shop · 6 commits/);
  const prompts = (n: number) =>
    page.waitForFunction(
      (n) => new RegExp(`^${n}\\s*PROMPTS`).test(document.querySelector<HTMLElement>("#stats")!.innerText),
      n,
    );
  await sessions.locator("[data-act=only]").click();
  await prompts(17);
  // A found session's panel offers its lane too; Hide hides it.
  await sessions.locator("[data-go=s]").last().click();
  await page.locator("#panel [data-act=hide]").click();
  assert.match(await page.locator("#hidBtn").innerText(), /^Hidden · 1/);
  assert.equal(
    await page.locator("#hidBtn").evaluate((b) => getComputedStyle(b).fontWeight),
    "600",
    "Hidden is not bold while a lane is hidden",
  );
  await page.locator("#hidBtn").click();
  await page.locator("#showAll").click();
  await page.keyboard.press("Escape");
  const groupSolo = (await tooltip(starts("Show all the sessions again")))!;
  await page.mouse.click(groupSolo.x, groupSolo.y);
  await page.locator("[data-span=all]").click();
  await prompts(25);
  // All found, each group's lanes: the sessions found or holding a prompt or
  // call found, the repository found or holding a pull request or release.
  await page.fill("#q", "shop");
  const all = page.locator("#panel .lanes").first();
  assert.equal(await all.innerText(), "Show only all found\nHide all found");
  assert.match((await all.locator("[data-act=only]").getAttribute("title"))!, /: 7 sessions, 1 repository;/);
  await all.locator("[data-act=only]").click();
  await prompts(18);
  // Each group header's S shows its lanes again, the layout moving after each.
  for (const many of ["repositories", "sessions"]) {
    const t = (await tooltip(starts(`Show all the ${many} again`)))!;
    await page.mouse.click(t.x, t.y);
  }
  await page.fill("#q", "");
  await prompts(25);
  assert.deepEqual(errors, []);
});

test("a cursor line follows the pointer down the lanes, its time on the axis", async () => {
  await page.keyboard.press("Escape");
  await page.fill("#from", "2026-11-02T09:59");
  await page.fill("#to", "2026-11-02T10:02");
  await page.locator("#to").press("Enter");
  const box = (await page.locator("#tl").boundingBox())!;
  await page.mouse.move(box.x + box.width * 0.6, box.y + 200);
  assert.ok(await page.locator("#cursor").isVisible());
  assert.match(await page.locator("#cursorAt").innerText(), /^10:0\d:\d\d$/);
  await page.mouse.move(box.x + 40, box.y + 200);
  assert.ok(await page.locator("#cursor").isHidden(), "the cursor stays over the lane headers");
  assert.deepEqual(errors, []);
});

test("Z and ⇧Z go back and forth through the ranges looked at", async () => {
  const range = () =>
    page.evaluate(() => [
      document.querySelector<HTMLInputElement>("#from")!.value,
      document.querySelector<HTMLInputElement>("#to")!.value,
    ]);
  const settle = () => page.waitForTimeout(650);
  await page.fill("#from", "2026-11-02T09:00");
  await page.fill("#to", "2026-11-02T12:00");
  await page.locator("#to").press("Enter");
  await settle();
  await page.fill("#from", "2026-11-02T09:59");
  await page.fill("#to", "2026-11-02T10:02");
  await page.locator("#to").press("Enter");
  await settle();
  assert.match((await page.locator("#zback").getAttribute("title"))!, /^Back to .* \(Z\)$/);
  await page.locator("#tl").focus();
  await page.keyboard.press("z");
  assert.deepEqual(await range(), ["2026-11-02T09:00", "2026-11-02T12:00"]);
  await page.keyboard.press("Shift+Z");
  assert.deepEqual(await range(), ["2026-11-02T09:59", "2026-11-02T10:02"]);
  assert.ok(await page.locator("#zfwd").isDisabled());
  await page.locator("#zback").click();
  assert.deepEqual(await range(), ["2026-11-02T09:00", "2026-11-02T12:00"]);
  await page.locator("#zfwd").click();
  assert.deepEqual(errors, []);
});

test("M drops a marker where the pointer is; Locations names it, and saves views that 1 to 9 bring back", async () => {
  const range = () =>
    page.evaluate(() => [
      document.querySelector<HTMLInputElement>("#from")!.value,
      document.querySelector<HTMLInputElement>("#to")!.value,
    ]);
  const box = (await page.locator("#tl").boundingBox())!;
  await page.mouse.move(box.x + box.width * 0.6, box.y + 200);
  await page.keyboard.press("m");
  assert.equal(await page.locator("#locBtn").innerText(), "Locations · 1");
  const flag = await tooltip(starts("Marker 1 · marker 1\n"));
  assert.ok(flag, "no marker's flag on the axis");
  await page.locator("#locBtn").click();
  await page.locator("#locPop [data-mk] input").fill("Lunch");
  await page.locator("#locPop [data-mk] input").press("Enter");
  // A view keeps the range and the lanes hidden.
  await page.locator("#vsave").click();
  assert.match(await page.locator("#locPop [data-vw] input").inputValue(), /^View 1$/);
  await page.locator("#locBtn").click();
  const kept = await range();
  await page.locator("[data-span=all]").click();
  const hide = (await tooltip(starts("Hide this lane")))!;
  await page.mouse.click(hide.x, hide.y);
  await page.locator("#tl").focus();
  await page.keyboard.press("1");
  assert.deepEqual(await range(), kept);
  assert.ok(await page.locator("#hid").isHidden(), "the view did not bring the hidden lane back");
  assert.ok(!!(await tooltip(starts("Lunch · marker 1\n"))), "the marker kept its old name");
  // Deleted, they leave the page.
  await page.locator("#locBtn").click();
  await page.locator("#locPop [data-mk] [data-del]").click();
  await page.locator("#locPop [data-vw] [data-del]").click();
  await page.locator("#locBtn").click();
  assert.equal(await page.locator("#locBtn").innerText(), "Locations");
  assert.deepEqual(errors, []);
});

test("a click on a marker's flag centres the view on it, keeping its width, and ↶ goes back", async () => {
  const range = async () => [await page.inputValue("#from"), await page.inputValue("#to")];
  await page.fill("#from", "2026-11-02T09:00");
  await page.fill("#to", "2026-11-02T11:00");
  await page.locator("#to").press("Enter");
  const box = (await page.locator("#tl").boundingBox())!;
  await page.mouse.move(box.x + box.width * 0.8, box.y + 200);
  await page.keyboard.press("m");
  // The range is kept in the zoom history once it rests.
  await page.waitForTimeout(600);
  const flag = (await tooltip(starts("Marker 1 · marker 1\n")))!;
  await page.mouse.click(flag.x, flag.y);
  const [from, to] = await range();
  assert.equal(Date.parse(to) - Date.parse(from), 2 * 3600e3, "the view's width changed");
  assert.ok(from > "2026-11-02T09:00", "the view did not move to the marker");
  // The flag is in the middle of the view now.
  const middle = await page.evaluate(() => {
      const tl = document.querySelector("#tl")!,
        r = tl.getBoundingClientRect();
      return r.x + 210 + (tl.clientWidth - 210 - 10) / 2;
    }),
    moved = (await tooltip(starts("Marker 1 · marker 1\n")))!;
  assert.ok(Math.abs(moved.x - middle) < 8, `the flag is at ${moved.x}, the middle at ${middle}`);
  await page.waitForTimeout(600);
  await page.locator("#zback").click();
  assert.deepEqual(await range(), ["2026-11-02T09:00", "2026-11-02T11:00"]);
  assert.deepEqual(errors, []);
});

test("a click outside closes Locations, keeping the name typed in it; an export holds none of it", async () => {
  await page.locator("#locBtn").click();
  await page.locator("#vsave").click();
  // A name typed and not yet entered goes with the click that closes it,
  // committed while its field is in the page and the box open: not every
  // browser commits a field it takes away, and Chromium, which does, says it
  // is still in the page as it does.
  await page.evaluate(() =>
    document.addEventListener(
      "change",
      (e) =>
        ((window as { committed?: boolean[] }).committed = [
          (e.target as Element).isConnected,
          !document.querySelector<HTMLElement>("#locPop")!.hidden,
        ]),
      true,
    ),
  );
  await page.locator("#locPop [data-vw] input").fill("Morning");
  await page.mouse.click(5, 5);
  assert.deepEqual(await page.evaluate(() => (window as { committed?: boolean[] }).committed), [true, true]);
  assert.ok(await page.locator("#locPop").isHidden());
  assert.equal(await page.locator("#locBtn").getAttribute("aria-expanded"), "false");
  await page.locator("#locBtn").click();
  assert.equal(await page.locator("#locPop [data-vw] input").inputValue(), "Morning");
  // An export clones the page as it was served: Locations' place is empty in
  // it. Opening Export closes Locations: one popover is open at a time.
  await page.locator("#expBtn").click();
  assert.ok(await page.locator("#locPop").isHidden());
  const [, file] = await saveExport("locations.html");
  const html = fs.readFileSync(file, "utf8");
  assert.ok(html.includes('<div class="hid" id="loc"></div>'), "the export does not hold Locations' place, empty");
  assert.deepEqual(errors, []);
});

test("Esc closes Locations and gives the focus back to its button; the next Esc clears the highlights", async () => {
  const focused = () => page.evaluate(() => document.activeElement!.id);
  await page.fill("#q", "shop");
  await page.waitForFunction(() => !document.querySelector<HTMLButtonElement>("#clearBtn")!.disabled);
  await page.locator("#locBtn").click();
  await page.locator("#vsave").click();
  await page.keyboard.press("Escape");
  assert.ok(await page.locator("#locPop").isHidden());
  assert.equal(await page.locator("#locBtn").getAttribute("aria-expanded"), "false");
  assert.equal(await focused(), "locBtn");
  assert.equal(await page.inputValue("#q"), "shop", "the Esc that closed Locations cleared the search");
  await page.keyboard.press("Escape");
  assert.equal(await page.inputValue("#q"), "");
  // From a name being typed, Esc closes it too, keeping the name.
  await page.keyboard.press("Enter");
  await page.locator("#locPop [data-vw] input").fill("Morning");
  await page.keyboard.press("Escape");
  assert.ok(await page.locator("#locPop").isHidden());
  assert.equal(await focused(), "locBtn");
  await page.keyboard.press("Enter");
  assert.equal(await page.locator("#locPop [data-vw] input").inputValue(), "Morning");
  assert.deepEqual(errors, []);
});

test("Locations' buttons act on their row as it is when pressed, renamed a moment before", async () => {
  const stored = (key: string) =>
    page.evaluate((k) => JSON.parse(localStorage.getItem(k) ?? "[]") as { n: string; a: number }[], key);
  const box = (await page.locator("#tl").boundingBox())!;
  await page.mouse.move(box.x + box.width * 0.6, box.y + 200);
  await page.keyboard.press("m");
  await page.locator("#locBtn").click();
  await page.locator("#vsave").click();
  const [saved] = await stored("usage-timeline.views");
  await page.fill("#from", "2026-11-02T09:00");
  await page.fill("#to", "2026-11-02T12:00");
  await page.locator("#to").press("Enter");
  // The name entered and Update pressed in one go, before Locations renders
  // again: Update keeps the view as it is now, under the new name.
  await page.locator("#locPop [data-vw] input").fill("Morning");
  await page.evaluate(() => {
    document.querySelector<HTMLElement>("#locPop [data-vw] input")!.blur();
    document.querySelector<HTMLElement>("#locPop [data-vw] [data-set]")!.click();
  });
  const [updated] = await stored("usage-timeline.views");
  assert.equal(updated.n, "Morning");
  assert.notEqual(updated.a, saved.a, "Update kept the range the view was saved with");
  // A marker renamed and deleted in one go is deleted.
  await page.locator("#locPop [data-mk] input").fill("Lunch");
  await page.evaluate(() => {
    document.querySelector<HTMLElement>("#locPop [data-mk] input")!.blur();
    document.querySelector<HTMLElement>("#locPop [data-mk] [data-del]")!.click();
  });
  assert.deepEqual(await stored("usage-timeline.markers"), []);
  assert.deepEqual(errors, []);
});

test("a saved view keeps the filter, and brings it back", async () => {
  await page.fill("#filter", "host:codex");
  await page.locator("#filter").press("Enter");
  const filtered = await view();
  await page.locator("#locBtn").click();
  await page.locator("#vsave").click();
  await page.locator("#locBtn").click();
  const [saved] = await page.evaluate(() => JSON.parse(localStorage.getItem("usage-timeline.views") ?? "[]"));
  assert.equal(saved.filter, "host:codex");
  await page.fill("#filter", "");
  await page.locator("#filter").press("Enter");
  await page.locator("#filter").blur();
  await page.keyboard.press("1");
  assert.equal(await page.locator("#filter").inputValue(), "host:codex");
  assert.deepEqual(await view(), filtered);
  assert.deepEqual(errors, []);
});

test("× in Locations gives the focus to the next row's ×, else the row before's, else Locations' button", async () => {
  const focused = () =>
    page.evaluate(() => document.activeElement!.getAttribute("aria-label") || document.activeElement!.id);
  await page.locator("#locBtn").click();
  for (let i = 0; i < 3; i++) await page.locator("#vsave").click();
  await page.locator('#locPop [aria-label="Delete view View 2"]').click();
  assert.equal(await focused(), "Delete view View 3");
  await page.keyboard.press("Enter");
  assert.equal(await focused(), "Delete view View 1");
  await page.keyboard.press("Enter");
  assert.equal(await focused(), "locBtn");
  assert.ok(await page.locator("#locPop").isVisible());
  assert.deepEqual(errors, []);
});

test("Order shows when the lanes keep an order of their own, and puts them back; an export holds none of it", async () => {
  const button = page.locator("#ordBtn"),
    repos = page.locator('#ordPop select[data-sort="repos"]'),
    focused = () => page.evaluate(() => document.activeElement!.id);
  assert.equal(await button.getAttribute("aria-pressed"), "false");
  await button.click();
  // A sort picked shows on the button and in its menu, and is kept.
  await repos.selectOption("name");
  assert.equal(await button.getAttribute("aria-pressed"), "true");
  assert.equal(await repos.inputValue(), "name");
  assert.deepEqual(
    await page.evaluate(() => (JSON.parse(localStorage.getItem("usage-timeline.order")!) as { sort: unknown }).sort),
    { repos: "name" },
  );
  // An export clones the page as it was served: Order's place is empty in
  // it. Opening Export closes Order: one popover is open at a time.
  await page.locator("#expBtn").click();
  assert.ok(await page.locator("#ordPop").isHidden());
  const [, file] = await saveExport("order.html");
  const html = fs.readFileSync(file, "utf8");
  assert.ok(html.includes('<div class="hid" id="ord"></div>'), "the export does not hold Order's place, empty");
  await button.click();
  await page.locator("#ordReset").click();
  assert.equal(await button.getAttribute("aria-pressed"), "false");
  assert.equal(await repos.inputValue(), "first");
  // Esc closes it and gives the focus back to its button.
  await page.keyboard.press("Escape");
  assert.ok(await page.locator("#ordPop").isHidden());
  assert.equal(await focused(), "ordBtn");
  // Lanes moved by hand: each group's Put back puts its own back.
  await page.evaluate(() =>
    localStorage.setItem("usage-timeline.order", JSON.stringify({ groups: ["g:sessions"], sessions: ["s:bbbb2222"] })),
  );
  await page.reload();
  await page.waitForFunction(() => document.querySelector("#stats")!.textContent.length > 0);
  assert.equal(await button.getAttribute("aria-pressed"), "true");
  await button.click();
  const back = page.locator("#ordPop [data-clear]");
  assert.deepEqual(await back.evaluateAll((bs) => bs.map((b) => b.dataset.clear)), ["groups", "sessions"]);
  // Put back goes, its row staying: the focus goes to the row's menu, else,
  // in the groups' row, to Order's button.
  const at = () =>
    page.evaluate(() => (document.activeElement as HTMLElement).dataset.sort ?? document.activeElement!.id);
  await back.first().click();
  assert.deepEqual(await back.evaluateAll((bs) => bs.map((b) => b.dataset.clear)), ["sessions"]);
  assert.equal(await button.getAttribute("aria-pressed"), "true");
  assert.equal(await at(), "ordBtn");
  await back.first().click();
  assert.equal(await back.count(), 0);
  assert.equal(await button.getAttribute("aria-pressed"), "false");
  assert.equal(await at(), "sessions");
  assert.deepEqual(errors, []);
});

test("a lane dragged by its name presses Order, which shows it moved", async () => {
  const box = (await page.locator("#tl").boundingBox())!;
  assert.equal(await page.locator("#ordBtn").getAttribute("aria-pressed"), "false");
  // The sessions' group, by its header, above the repositories'.
  await page.mouse.move(box.x + 60, box.y + 100);
  await page.mouse.down();
  await page.mouse.move(box.x + 60, box.y + 60, { steps: 4 });
  await page.mouse.move(box.x + 60, box.y + 20, { steps: 4 });
  await page.mouse.up();
  assert.deepEqual(
    await page.evaluate(
      () => (JSON.parse(localStorage.getItem("usage-timeline.order")!) as { groups: unknown }).groups,
    ),
    ["g:sessions", "g:repos"],
  );
  assert.equal(await page.locator("#ordBtn").getAttribute("aria-pressed"), "true");
  await page.locator("#ordBtn").click();
  assert.deepEqual(await page.locator("#ordPop [data-clear]").evaluateAll((bs) => bs.map((b) => b.dataset.clear)), [
    "groups",
  ]);
  assert.deepEqual(errors, []);
});

test("an export opens in the order it was made with, Order pressed", async () => {
  await page.locator("#ordBtn").click();
  await page.locator('#ordPop select[data-sort="repos"]').selectOption("name");
  await page.locator("#expBtn").click();
  const [data, file] = await saveExport("ordered.html");
  assert.deepEqual(data.init.order?.sort, { repos: "name" });
  usePage(await open(file));
  assert.equal(await page.locator("#ordBtn").getAttribute("aria-pressed"), "true");
  await page.locator("#ordBtn").click();
  assert.equal(await page.locator('#ordPop select[data-sort="repos"]').inputValue(), "name");
  assert.deepEqual(errors, []);
});

test("an order stored or sent that is not one loads as no order", async () => {
  // What a page with no order of its own shows, and exports.
  const unordered = async (what: string) => {
    assert.deepEqual(errors, [], what);
    assert.equal(await page.locator("#ordBtn").getAttribute("aria-pressed"), "false", what);
    await page.locator("#ordBtn").click();
    // Each menu on its group's default, its first sort.
    const menus = await page
      .locator("#ordPop select")
      .evaluateAll((ss) => (ss as HTMLSelectElement[]).map((s) => [s.value, s.options[0].value]));
    assert.equal(menus.length, 3, what);
    for (const [value, first] of menus) assert.equal(value, first, what);
    assert.equal(await page.locator("#ordPop [data-clear]").count(), 0, what);
    await page.locator("#expBtn").click();
    assert.ok(await page.locator("#expSave").isVisible(), what);
  };
  const junk = [
    { sort: { repos: "toString", sessions: "__proto__" } },
    { sort: null },
    { sort: ["name"], sessions: "s:bbbb2222", groups: { a: 1 } },
    { sessions: [1, null, "bbbb2222"] },
    "nonsense",
    7,
  ];
  for (const order of junk) {
    await page.evaluate((o) => localStorage.setItem("usage-timeline.order", JSON.stringify(o)), order);
    await page.reload();
    await page.waitForFunction(() => document.querySelector("#stats")!.textContent.length > 0);
    await unordered(JSON.stringify(order));
  }
  // The same, sent in a page's data.
  const data = JSON.parse(
    fs.readFileSync(path.join(ROOT, "test", "fixture", "expected", "forges", "data.json"), "utf8"),
  ) as { built: string; init?: unknown };
  data.built = "2026-11-05T12:00:00+00:00";
  data.init = { order: { sort: null, sessions: "s:bbbb2222" } };
  usePage(await open(writePage(tmp, JSON.stringify(data), path.join(tmp, "sent.html"))));
  await unordered("sent");
});

test("Esc closes a popover from the search field and leaves the field as it was, the focus in it", async () => {
  const focused = () => page.evaluate(() => document.activeElement!.id);
  await page.fill("#q", "shop");
  await page.waitForFunction(() => !document.querySelector<HTMLButtonElement>("#clearBtn")!.disabled);
  await page.locator("#ordBtn").click();
  await page.locator("#q").focus();
  await page.keyboard.press("Escape");
  assert.ok(await page.locator("#ordPop").isHidden());
  assert.equal(await focused(), "q");
  assert.equal(await page.inputValue("#q"), "shop");
  // An Esc that ends a composition, typed with an input method, is the
  // field's: Order stays open.
  await page.locator("#ordBtn").click();
  await page.locator("#q").focus();
  await page.evaluate(() => {
    const q = document.querySelector("#q")!,
      esc = (init: KeyboardEventInit) =>
        q.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true, ...init }));
    q.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
    esc({ isComposing: true });
    esc({ keyCode: 229 });
    q.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true }));
  });
  assert.ok(await page.locator("#ordPop").isVisible());
  await page.keyboard.press("Escape");
  assert.ok(await page.locator("#ordPop").isHidden());
  assert.equal(await page.inputValue("#q"), "shop");
  assert.deepEqual(errors, []);
});

test("Hidden lists the lanes hidden and shows them again, and goes once none is; an export holds none of it", async () => {
  const place = page.locator("#hid"),
    button = page.locator("#hidBtn"),
    focused = () => page.evaluate(() => document.activeElement!.getAttribute("data-k") || document.activeElement!.id);
  assert.ok(await place.isHidden());
  assert.equal(await place.innerHTML(), "");
  await page.evaluate(() =>
    localStorage.setItem("usage-timeline.hidden", JSON.stringify(["s:bbbb2222", "r:example/shop", "g:images"])),
  );
  await page.reload();
  await page.waitForFunction(() => document.querySelector("#stats")!.textContent.length > 0);
  assert.equal(await button.innerText(), "Hidden · 3");
  await button.click();
  assert.deepEqual(await page.locator("#hidPop .kind").allInnerTexts(), ["Group", "Repository", "Session"]);
  assert.deepEqual(await page.locator("#hidPop .what").allInnerTexts(), [
    "Pharo images",
    "example/shop",
    "Untitled session · bbbb2222",
  ]);
  // Show takes its row away, and gives the focus to the next row's.
  await page.locator('#hidPop [data-k="r:example/shop"]').click();
  assert.equal(await button.innerText(), "Hidden · 2");
  assert.equal(await page.locator("#hidPop li").count(), 2);
  assert.equal(await focused(), "s:bbbb2222");
  // An export clones the page as it was served: Hidden's place is empty in
  // it. Opening Export closes Hidden: one popover is open at a time.
  await page.locator("#expBtn").click();
  assert.ok(await page.locator("#hidPop").isHidden());
  const [, file] = await saveExport("hidden.html");
  const html = fs.readFileSync(file, "utf8");
  assert.ok(html.includes('<div class="hid" id="hid"></div>'), "the export does not hold Hidden's place, empty");
  // Esc closes it and gives the focus back to its button.
  await button.click();
  await page.keyboard.press("Escape");
  assert.ok(await page.locator("#hidPop").isHidden());
  assert.equal(await focused(), "hidBtn");
  // Show all: Hidden goes, and its place with it, and the focus goes to the
  // toolbar's next control. A lane hidden again brings it back, closed.
  await button.click();
  await page.locator("#showAll").click();
  assert.ok(await place.isHidden());
  assert.equal(await place.innerHTML(), "");
  assert.equal(await focused(), "locBtn");
  const hide = (await tooltip(starts("Hide this lane"), { width: 220 }))!;
  await page.mouse.click(hide.x, hide.y);
  assert.equal(await button.innerText(), "Hidden · 1");
  assert.equal(await button.getAttribute("aria-expanded"), "false");
  assert.ok(await page.locator("#hidPop").isHidden());
  // The last Show takes Hidden away too.
  await button.click();
  await page.locator("#hidPop [data-k]").click();
  assert.ok(await place.isHidden());
  assert.equal(await focused(), "locBtn");
  assert.deepEqual(errors, []);
});

test("a lane hidden or shown by a key while Hidden is open shows in its list", async () => {
  await page.evaluate(() =>
    localStorage.setItem("usage-timeline.hidden", JSON.stringify(["s:bbbb2222", "r:example/shop"])),
  );
  await page.reload();
  await page.waitForFunction(() => document.querySelector("#stats")!.textContent.length > 0);
  // View 1 hides both.
  await page.locator("#locBtn").click();
  await page.locator("#vsave").click();
  await page.locator("#hidBtn").click();
  await page.locator('#hidPop [data-k="r:example/shop"]').click();
  assert.deepEqual(await page.locator("#hidPop [data-k]").evaluateAll((bs) => bs.map((b) => b.dataset.k)), [
    "s:bbbb2222",
  ]);
  // The focus is on Show, and 1 brings view 1 back.
  await page.keyboard.press("1");
  assert.ok(await page.locator("#hidPop").isVisible());
  assert.equal(await page.locator("#hidBtn").innerText(), "Hidden · 2");
  assert.deepEqual(await page.locator("#hidPop [data-k]").evaluateAll((bs) => bs.map((b) => b.dataset.k)), [
    "r:example/shop",
    "s:bbbb2222",
  ]);
  assert.deepEqual(errors, []);
});

test("an export made with Export open is the page as it was served, whatever its surfaces show", async () => {
  // Lanes hidden and in an order of their own, a marker and a view, and a
  // search: each surface shows something of its own.
  await page.evaluate(() => {
    localStorage.setItem("usage-timeline.hidden", JSON.stringify(["s:bbbb2222"]));
    localStorage.setItem("usage-timeline.order", JSON.stringify({ sort: { repos: "name" } }));
  });
  await page.reload();
  await page.waitForFunction(() => document.querySelector("#stats")!.textContent.length > 0);
  const box = (await page.locator("#tl").boundingBox())!;
  await page.mouse.move(box.x + box.width * 0.6, box.y + 200);
  await page.keyboard.press("m");
  await page.locator("#locBtn").click();
  await page.locator("#vsave").click();
  await page.fill("#q", "price");
  await page.waitForFunction(() => !document.querySelector<HTMLButtonElement>("#clearBtn")!.disabled);
  await page.locator("#expBtn").click();
  await page.waitForFunction(() => document.querySelector("#expSize")!.textContent !== "…");
  const [data, file, name] = await saveExport("surfaces.html");
  assert.ok(await page.locator("#expPop").isVisible(), "saving closed Export");
  assert.match(name, /^timeline-\d{8}-\d{4}-\d{8}-\d{4}\.html$/);
  assert.deepEqual([data.init.q, data.init.markers!.length], ["price", 1]);
  assert.equal(
    await markup(fs.readFileSync(file, "utf8")),
    await markup(fs.readFileSync(path.join(tmp, "timeline.html"), "utf8")),
    "the export's page is not the page as it was served",
  );
  assert.deepEqual(errors, []);
});

test("Esc closes Export; Preview closes it, and Close takes the preview away with what its page kept", async () => {
  const focused = () =>
    page.evaluate(() => document.activeElement!.getAttribute("data-a") || document.activeElement!.id);
  await page.locator("#expBtn").click();
  await page.keyboard.press("Escape");
  assert.ok(await page.locator("#expPop").isHidden());
  assert.equal(await focused(), "expBtn");
  // From the search field, Esc closes it and leaves the focus there.
  await page.fill("#q", "shop");
  await page.locator("#expBtn").click();
  await page.locator("#q").focus();
  await page.keyboard.press("Escape");
  assert.ok(await page.locator("#expPop").isHidden());
  assert.equal(await focused(), "q");
  assert.equal(await page.inputValue("#q"), "shop");
  await page.fill("#q", "");
  // The preview is a modal dialog: Close has the focus, and Esc closes it,
  // giving the focus back to Export's button.
  await page.locator("#expBtn").click();
  await page.locator("#expPreview").click();
  await page.frameLocator(".expView iframe").locator("#stats").filter({ hasText: /\S/ }).waitFor();
  assert.ok(await page.locator("#expPop").isHidden());
  assert.equal(await page.locator("#expBtn").getAttribute("aria-expanded"), "false");
  assert.ok(await page.evaluate(() => document.querySelector(".expView")!.matches("dialog:modal")));
  assert.equal(await focused(), "close");
  assert.match(await page.locator(".expView .note").innerText(), /^timeline-[\d-]+\.html · \d+ KB$/);
  await page.keyboard.press("Escape");
  assert.equal(await page.locator(".expView").count(), 0);
  assert.equal(await focused(), "expBtn");
  // The page's keys wait while it shows: M drops no marker.
  await page.keyboard.press("Enter");
  await page.locator("#expPreview").click();
  await page.frameLocator(".expView iframe").locator("#stats").filter({ hasText: /\S/ }).waitFor();
  await page.keyboard.press("m");
  assert.equal(await page.locator("#locBtn").innerText(), "Locations");
  // The frame shares the page's storage: Close takes all it kept away, and
  // only that.
  const kept = () =>
    page.evaluate(() =>
      Object.keys(localStorage)
        .filter((k) => k.startsWith("usage-timeline.export."))
        .sort(),
    );
  const [first] = await kept();
  assert.ok(first, "the preview's page kept nothing");
  const id = first.split(".").pop()!;
  await page.evaluate((id) => {
    localStorage.setItem(`usage-timeline.export.heights.${id}`, "{}");
    localStorage.setItem(`usage-timeline.export.marks.${id}`, "[]");
    localStorage.setItem("usage-timeline.export.marks.another", "[]");
  }, id);
  await page.locator('.expView [data-a="close"]').click();
  assert.equal(await page.locator(".expView").count(), 0);
  assert.deepEqual(await kept(), ["usage-timeline.export.marks.another"]);
  assert.equal(await focused(), "expBtn");
  assert.deepEqual(errors, []);
});

test("Export, Save and Preview take one export; once the view changes, Save and Preview wait for Update", async () => {
  const save = page.locator("#expSave"),
    previewBtn = page.locator("#expPreview"),
    note = page.locator("#expPop > p.note").first();
  await page.locator("#expBtn").click();
  await page.waitForFunction(() => document.querySelector("#expSize")?.textContent !== "…");
  const before = await note.innerText(),
    [, , name] = await saveExport("before.html");
  // The pointer over the timeline, clear of the box, changes nothing the
  // export holds: left of the box, or below it where it is too far left.
  const box = (await page.locator("#tl").boundingBox())!,
    pop = (await page.locator("#expPop").boundingBox())!,
    left = pop.x - 40 > box.x + 300,
    x = left ? pop.x - 40 : box.x + box.width - 60,
    y = left ? box.y + 100 : pop.y + pop.height + 20;
  assert.ok(y + 40 < box.y + box.height, "the box covers the timeline");
  await page.mouse.move(x, y);
  await page.mouse.move(x + 20, y + 40);
  assert.ok((await save.isEnabled()) && (await previewBtn.isEnabled()));
  assert.equal(await page.locator("#expUpdate").count(), 0);
  // A zoom, which no press outside closes it for, changes the view.
  await page.keyboard.down("Control");
  await page.mouse.wheel(0, -300);
  await page.keyboard.up("Control");
  await page.locator("#expUpdate").waitFor();
  assert.ok((await save.isDisabled()) && (await previewBtn.isDisabled()));
  assert.ok(await page.locator("#expLink").isDisabled());
  assert.match(await page.locator("#expPop").innerText(), /The view changed/);
  assert.equal(await note.innerText(), before, "the box changed with the view");
  // Update makes it again from the view as it is now, the focus on Save.
  await page.locator("#expUpdate").click();
  await page.waitForFunction(() => document.querySelector("#expSize")?.textContent !== "…");
  assert.equal(await page.evaluate(() => document.activeElement!.id), "expSave");
  assert.equal(await page.locator("#expUpdate").count(), 0);
  assert.notEqual(await note.innerText(), before);
  const [data, , updated] = await saveExport("after.html");
  assert.notEqual(updated, name);
  assert.ok(data.span![1] < exported(path.join(tmp, "before.html")).span![1], "the export is not zoomed in");
  await previewBtn.click();
  assert.ok((await page.locator(".expView .note").innerText()).startsWith(updated + " · "));
  assert.deepEqual(errors, []);
});

test("the scope names what the search looks in; a press in the search field leaves it open, and Esc there closes it first", async () => {
  const button = page.locator("#scopeBtn"),
    field = page.locator("#q"),
    pop = page.locator("#scopePop"),
    focused = () => page.evaluate(() => document.activeElement!.id),
    searching = () => page.evaluate(() => !document.querySelector<HTMLButtonElement>("#clearBtn")!.disabled);
  const shows = async () => [
    await button.innerText(),
    await button.getAttribute("title"),
    await field.getAttribute("placeholder"),
  ];
  assert.deepEqual(await shows(), ["Everything", "Search in: everything", "Search everything"]);
  await button.click();
  await page.locator('#scopePop [data-only="commits"]').click();
  await page.locator('#scopePop [data-scope="prs"]').check();
  // The button keeps its width: it counts the scopes, its tooltip names them.
  assert.deepEqual(await shows(), ["2 scopes", "Search in: commits + pull requests", "Search commits, pull requests"]);
  assert.equal(
    await page.evaluate(() =>
      (JSON.parse(localStorage.getItem("usage-timeline.scopeOff")!) as string[]).includes("prs"),
    ),
    false,
  );
  // Everything, ticked, searches in all; unticked, in nothing.
  await page.locator('#scopePop [data-scope="*"]').check();
  assert.equal(await button.innerText(), "Everything");
  await page.locator('#scopePop [data-scope="*"]').uncheck();
  assert.deepEqual(await shows(), ["Nothing", "Search in: nothing", "Search nothing"]);
  await page.locator('#scopePop [data-scope="*"]').check();
  // The search field is the scope's own: a press in it leaves the scope open.
  await field.click();
  await page.keyboard.type("Price ");
  assert.ok(await pop.isVisible());
  await page.waitForFunction(() => !document.querySelector<HTMLButtonElement>("#clearBtn")!.disabled);
  // Esc there closes the scope, leaving the field and its search; the next
  // Esc is the field's, which empties it.
  await page.keyboard.press("Escape");
  assert.ok(await pop.isHidden());
  assert.equal(await focused(), "q");
  assert.equal(await field.inputValue(), "Price ");
  assert.ok(await searching());
  await page.keyboard.press("Escape");
  assert.equal(await field.inputValue(), "");
  await page.waitForFunction(() => document.querySelector<HTMLButtonElement>("#clearBtn")!.disabled);
  // An export holds the field and the scope's place empty, and opens on the
  // search it was made with, in its field.
  await field.fill("Price ");
  await page.waitForFunction(() => !document.querySelector<HTMLButtonElement>("#clearBtn")!.disabled);
  await button.click();
  await page.locator("#expBtn").click();
  assert.ok(await pop.isHidden());
  const [, file] = await saveExport("search.html");
  assert.ok(
    fs.readFileSync(file, "utf8").includes('<div class="find hid" id="find"></div>'),
    "the export does not hold the search's place, empty",
  );
  assert.deepEqual(errors, []);
  const main = page;
  usePage(await open(file));
  try {
    assert.equal(await page.locator("#q").inputValue(), "price");
    assert.deepEqual(errors, []);
  } finally {
    await page.close();
    usePage(main);
  }
});

test("Export opened while a search waits for its moment runs it first, and holds it", async () => {
  // Typed and opened in one go, well within the search's delay.
  await page.evaluate(() => {
    const q = document.querySelector<HTMLInputElement>("#q")!;
    q.value = "price";
    q.dispatchEvent(new InputEvent("input", { bubbles: true }));
    document.querySelector<HTMLElement>("#expBtn")!.click();
  });
  await page.waitForFunction(() => document.querySelector("#expSize")?.textContent !== "…");
  assert.match(await page.locator('#expPop label:has([data-keep="search"])').innerText(), /^Search text\s+· “price”$/);
  // Past the delay, nothing has changed since.
  await page.evaluate(() => new Promise((done) => setTimeout(done, 400)));
  assert.equal(await page.locator("#expUpdate").count(), 0);
  assert.doesNotMatch(await page.locator("#expPop").innerText(), /The view changed/);
  assert.ok(await page.locator("#expSave").isEnabled());
  assert.ok(await page.locator("#clearBtn").isEnabled());
  assert.deepEqual(errors, []);
});

test("the search waits for what an input method composes", async () => {
  const searching = () => page.locator("#clearBtn").isEnabled(),
    settled = () => page.evaluate(() => new Promise((done) => setTimeout(done, 400)));
  await page.locator("#q").focus();
  await page.evaluate(() => {
    const q = document.querySelector<HTMLInputElement>("#q")!;
    q.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
    q.value = "pri";
    q.dispatchEvent(new InputEvent("input", { bubbles: true, isComposing: true }));
  });
  await settled();
  assert.equal(await page.inputValue("#q"), "pri");
  assert.equal(await searching(), false, "the search ran on unfinished text");
  await page.evaluate(() => {
    const q = document.querySelector<HTMLInputElement>("#q")!;
    q.value = "price";
    q.dispatchEvent(new InputEvent("input", { bubbles: true, isComposing: true }));
    q.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true, data: "price" }));
  });
  await page.waitForFunction(() => !document.querySelector<HTMLButtonElement>("#clearBtn")!.disabled);
  assert.equal(await page.inputValue("#q"), "price");
  assert.deepEqual(errors, []);
});

test("opening a popover closes the one open, from the keyboard too", async () => {
  // Hidden shows while a lane is hidden.
  await page.evaluate(() => localStorage.setItem("usage-timeline.hidden", JSON.stringify(["s:bbbb2222"])));
  await page.reload();
  await page.waitForFunction(() => document.querySelector("#stats")!.textContent.length > 0);
  const names = ["loc", "ord", "hid", "exp", "scope"];
  for (const name of [...names, names[0]]) {
    await page.locator(`#${name}Btn`).focus();
    await page.keyboard.press("Enter");
    for (const other of names) {
      assert.equal(await page.locator(`#${other}Pop`).isVisible(), other === name, `${other} after ${name}`);
      assert.equal(await page.locator(`#${other}Btn`).getAttribute("aria-expanded"), String(other === name));
    }
  }
  assert.deepEqual(errors, []);
});

test("? lists the keys and gestures, and Esc closes it; an export holds none of it", async () => {
  await page.locator("#tl").focus();
  await page.keyboard.press("?");
  const sheet = page.locator("#keys");
  assert.ok(await sheet.isVisible());
  const text = await sheet.innerText();
  for (const part of [
    "TIMELINE",
    "SELECTION AND PANEL HISTORY",
    "LANES AND LAYOUT",
    "ALIGN",
    "MARKERS AND VIEWS",
    "PAGE",
  ])
    assert.ok(text.includes(part), part);
  for (const part of [
    "With nothing selected, move a tenth of the view, or a whole view",
    "The one before and after",
    "Your prompt before and after",
  ])
    assert.ok(text.includes(part), part);
  // An export clones the page as it was served: the sheet's place is empty
  // in it, even while the sheet shows. The sheet keeps the rest of the page
  // from the pointer: the clicks are the page's own.
  await page.evaluate(() => {
    (window as { showSaveFilePicker?: unknown }).showSaveFilePicker = undefined;
    document.querySelector<HTMLElement>("#expBtn")!.click();
  });
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    page.evaluate(() => document.querySelector<HTMLElement>("#expSave")!.click()),
  ]);
  const html = fs.readFileSync((await download.path())!, "utf8");
  assert.ok(html.includes('<div id="keysSheet"></div>'), "the export does not hold the sheet's place, empty");
  await page.keyboard.press("Escape");
  assert.ok(await sheet.isHidden());
  // The ? button opens it again, and a click beside it closes it.
  await page.locator("#keysBtn").click();
  assert.ok(await sheet.isVisible());
  await page.mouse.click(10, 10);
  assert.ok(await sheet.isHidden());
  assert.deepEqual(errors, []);
});

test("the help sheet uses its space without clipping at wide, medium and narrow widths", async () => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.locator("#keysBtn").click();
  const layout = () =>
    page.locator("#keys").evaluate((dialog) => {
      const cols = dialog.querySelector<HTMLElement>(".cols")!,
        sections = Array.from(cols.children) as HTMLElement[];
      return {
        columns: getComputedStyle(cols).gridTemplateColumns.split(" ").length,
        widthFits: dialog.scrollWidth === dialog.clientWidth,
        lanes: getComputedStyle(sections.find((section) => section.classList.contains("keys-lanes-and-layout"))!)
          .gridArea,
      };
    });
  for (const [width, columns] of [
    [1440, 2],
    [1024, 2],
    [390, 1],
  ] as const) {
    await page.setViewportSize({ width, height: 900 });
    const result = await layout();
    assert.equal(result.columns, columns, `${width}px viewport column count`);
    assert.ok(result.widthFits, `${width}px viewport clips the help sheet horizontally`);
    assert.equal(result.lanes, "keys-lanes-and-layout", "Lanes does not have its own grid area");
  }
  assert.deepEqual(errors, []);
});

test("the page's keys wait while the sheet shows, and work again as soon as Esc closes it", async () => {
  const range = () =>
    page.evaluate(() => [
      document.querySelector<HTMLInputElement>("#from")!.value,
      document.querySelector<HTMLInputElement>("#to")!.value,
    ]);
  const sheet = page.locator("#keys");
  // Two ranges looked at, for Z to step back from the second to the first.
  await page.fill("#from", "2026-11-02T09:00");
  await page.fill("#to", "2026-11-02T12:00");
  await page.locator("#to").press("Enter");
  await page.waitForTimeout(650);
  await page.fill("#from", "2026-11-02T09:59");
  await page.fill("#to", "2026-11-02T10:02");
  await page.locator("#to").press("Enter");
  await page.waitForTimeout(650);
  await page.locator("#tl").focus();
  // While it shows, M drops no marker and Z steps back through no range.
  await page.keyboard.press("?");
  await page.keyboard.press("m");
  await page.keyboard.press("z");
  assert.equal(await page.locator("#locBtn").innerText(), "Locations");
  assert.deepEqual(await range(), ["2026-11-02T09:59", "2026-11-02T10:02"]);
  // Pressed with no wait after Esc, ? opens it again, and it stays open once
  // the first close's late event has come; then Z steps back.
  await Promise.all([page.keyboard.press("Escape"), page.keyboard.press("?")]);
  await page.evaluate(() => new Promise((done) => setTimeout(done, 100)));
  assert.ok(await sheet.isVisible(), "? right after Esc did not open the sheet");
  await Promise.all([page.keyboard.press("Escape"), page.keyboard.press("z")]);
  assert.ok(await sheet.isHidden());
  assert.deepEqual(await range(), ["2026-11-02T09:00", "2026-11-02T12:00"]);
  assert.deepEqual(errors, []);
});

test("Align's view stops at its rows' start and end, however far it is dragged or scrolled", async () => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.fill("#from", "2026-11-02T09:59");
  await page.fill("#to", "2026-11-02T10:02");
  await page.locator("#to").press("Enter");
  await page.locator("#alignBtn").click();
  const box = (await page.locator("#align").boundingBox())!,
    at = async (x: number) => {
      await page.mouse.move(x, box.y + 100);
      return page.locator("#cursorAt").innerText();
    },
    left = box.x + 214,
    right = box.x + box.width - 20,
    start = await at(left),
    end = await at(right);
  const pan = (deltaY: number) =>
    page.locator("#align").evaluate((canvas, deltaY) => {
      const r = canvas.getBoundingClientRect();
      canvas.dispatchEvent(
        new WheelEvent("wheel", { deltaY, shiftKey: true, clientX: r.left + 300, clientY: r.top + 100, bubbles: true }),
      );
    }, deltaY);
  for (let i = 0; i < 20; i++) await pan(-2000);
  assert.equal(await at(left), start, "scrolling left went before the rows' start");
  for (let i = 0; i < 20; i++) await pan(2000);
  assert.equal(await at(right), end, "scrolling right went past the rows' end");
  // A drag stops there too.
  await page.mouse.move(box.x + 400, box.y + 100);
  await page.mouse.down();
  await page.mouse.move(box.x + 1200, box.y + 100, { steps: 4 });
  await page.mouse.up();
  assert.equal(await at(left), start, "a drag went before the rows' start");
  assert.deepEqual(errors, []);
});

test("Align along tokens or cost lays each session along its requests, its subagents' included, the most first", async () => {
  const d = JSON.parse(
      fs.readFileSync(path.join(ROOT, "test", "fixture", "expected", "forges", "data.json"), "utf8"),
    ) as Record<string, any>,
    tokens = (r: number[]) => r[3] + r[4] + r[5] + r[6],
    totals = d.sessions.map((_: unknown, s: number) => {
      const main = d.requests.filter((r: number[]) => r[1] === s),
        sub = d.agentRequests.filter((r: number[]) => d.agents[r[1]][0] === s);
      return {
        s,
        n: main.length + sub.length,
        sub: sub.length,
        tokens: [...main, ...sub].reduce((t, r) => t + tokens(r), 0),
      };
    }),
    top = totals.toSorted((x: any, y: any) => y.tokens - x.tokens)[0];
  await page.setViewportSize({ width: 1280, height: 800 });
  await press("All");
  await page.locator("#alignBtn").click();
  await page.locator("#alignSort").selectOption("length");
  assert.equal(await page.locator("#alignSort option:checked").innerText(), "Longest first");
  await page.locator("#alignAlong").selectOption("tokens");
  assert.equal(await page.locator("#alignSort option:checked").innerText(), "Most tokens first");
  const box = (await page.locator("#align").boundingBox())!,
    tip = page.locator("#tip");
  // The first row, by its name: the session with the most tokens.
  await page.mouse.move(box.x + 60, box.y + 28 + 12);
  const lines = (await tip.innerText()).split("\n");
  assert.equal(
    lines.at(-1),
    `${fmt(top.tokens)} tokens in ${top.n} requests${top.sub ? ` · ${fmt(totals[top.s].tokens - mainOf(top.s))} tokens of it by subagents, in ${top.sub} requests` : ""}`,
  );
  // The ruler and the cursor count tokens from 0, never below.
  await page.mouse.move(box.x + 214, box.y + 28 + 12);
  assert.equal(await page.locator("#cursorAt").innerText(), "0 tokens");
  await page.mouse.move(box.x + box.width * 0.6, box.y + 28 + 12);
  assert.match(await page.locator("#cursorAt").innerText(), /^[\d.]+k? tokens$/);
  // The sessions with no request, an older Copilot's among them, say so,
  // and go last.
  assert.equal(totals.filter((x: any) => !x.n).length, 2);
  await page.mouse.move(box.x + 60, box.y + 28 + 12);
  for (let i = 0; i < 10; i++) await page.mouse.wheel(0, 400);
  await page.mouse.move(box.x + 60, box.y + box.height - 20);
  assert.equal((await tip.innerText()).split("\n").at(-1), "No model requests recorded");
  // Its marks are not drawn, so nothing of it is there to point at: not its
  // first prompt, at 0.
  for (let x = box.x + 212; x < box.x + 260; x += 2) {
    await page.mouse.move(x, box.y + box.height - 48);
    assert.equal((await tip.innerText()).split("\n").at(-1), "No model requests recorded");
  }
  await page.mouse.move(box.x + 60, box.y + 28 + 12);
  for (let i = 0; i < 10; i++) await page.mouse.wheel(0, -400);

  await page.locator("#alignAlong").selectOption("cost");
  assert.equal(await page.locator("#alignSort option:checked").innerText(), "Costliest first");
  await page.mouse.move(box.x + 60, box.y + 28 + 12);
  assert.match((await tip.innerText()).split("\n").at(-1)!, /^\$[\d.]+ in \d+ requests/);
  // A turn holds the requests of the subagents it started.
  await page.locator("#alignAlong").selectOption("tokens");
  await page.locator("#alignBy").selectOption("turns");
  const turns = d.prompts
      .map((p: any, k: number) => {
        const main = d.requests.filter((r: number[]) => r[2] === k),
          sub = d.agentRequests.filter((r: number[]) => r[8] === k);
        return {
          k,
          kind: p.k,
          n: main.length + sub.length,
          sub,
          tokens: [...main, ...sub].reduce((t, r) => t + tokens(r), 0),
        };
      })
      .filter((x: any) => x.kind !== 4),
    topTurn = turns.toSorted((x: any, y: any) => y.tokens - x.tokens)[0];
  // The third, a turn that started a subagent: its requests are counted
  // in it, and given apart. A turn's row is 30 px and 4 a kind high.
  const third = turns.toSorted((x: any, y: any) => y.tokens - x.tokens)[2],
    subTokens = third.sub.reduce((t: number, r: number[]) => t + tokens(r), 0);
  assert.ok(third.sub.length, "the fixture's third turn started no subagent with requests");
  await page.mouse.move(box.x + 60, box.y + 28 + 2 * (30 + 6 * 4) + 12);
  assert.equal(
    (await tip.innerText()).split("\n").at(-1),
    `${fmt(third.tokens)} tokens in ${third.n} requests · ${fmt(subTokens)} tokens of it by subagents, in ${third.sub.length} requests`,
  );
  await page.mouse.move(box.x + 60, box.y + 28 + 12);
  assert.match(
    (await tip.innerText()).split("\n").at(-1)!,
    new RegExp(`^${fmt(topTurn.tokens)} tokens in ${topTurn.n} requests`),
  );
  await page.locator("#alignBy").selectOption("sessions");
  // Along time again, as it was.
  await page.locator("#alignAlong").selectOption("time");
  assert.equal(await page.locator("#alignSort option:checked").innerText(), "Longest first");
  // Repositories have no requests: time only.
  await page.locator("#alignBy").selectOption("repos");
  assert.equal(await page.locator("#alignAlong").isDisabled(), true);
  assert.equal(await page.locator("#alignAlong").inputValue(), "time");
  assert.deepEqual(errors, []);

  function mainOf(s: number) {
    return d.requests.filter((r: number[]) => r[1] === s).reduce((t: number, r: number[]) => t + tokens(r), 0);
  }
  function fmt(n: number) {
    return n >= 1e9
      ? (n / 1e9).toFixed(n >= 1e10 ? 0 : 1) + "B"
      : n >= 1e6
        ? (n / 1e6).toFixed(n >= 1e7 ? 0 : 1) + "M"
        : n >= 1e4
          ? Math.round(n / 1e3) + "k"
          : n.toLocaleString();
  }
});

test("Align's inspection cursor shows signed elapsed time and follows its changing view", async () => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.fill("#from", "2026-11-02T09:59");
  await page.fill("#to", "2026-11-02T10:02");
  await page.locator("#to").press("Enter");
  await page.locator("#alignBtn").click();
  const alignBox = (await page.locator("#align").boundingBox())!,
    cursor = page.locator("#cursor"),
    eventPosition = { x: alignBox.x + alignBox.width * 0.7, y: alignBox.y + 100 },
    history = await page.evaluate(() => [window.history.length, JSON.stringify(window.history.state)]),
    range = [await page.locator("#from").inputValue(), await page.locator("#to").inputValue()];
  await page.mouse.move(alignBox.x + 214, eventPosition.y);
  assert.ok(await cursor.isVisible(), "the cursor did not show in Align");
  assert.match(await page.locator("#cursorAt").innerText(), /^−/, "the cursor omitted negative elapsed time");
  await page.mouse.move(eventPosition.x, eventPosition.y);
  assert.match(await page.locator("#cursorAt").innerText(), /^\+/, "the cursor omitted positive elapsed time");
  await page.mouse.move(eventPosition.x, alignBox.y + alignBox.height - 2);
  assert.ok(await cursor.isVisible(), "the cursor disappeared over empty plot space");
  await page.mouse.move(eventPosition.x, eventPosition.y);
  const positive = await page.locator("#cursorAt").innerText();
  const wheel = (options: { deltaY: number; ctrlKey?: boolean; shiftKey?: boolean }) =>
    page.locator("#align").evaluate((canvas, eventOptions) => {
      const box = canvas.getBoundingClientRect(),
        event = new WheelEvent("wheel", {
          ...eventOptions,
          clientX: box.left + box.width * 0.7,
          clientY: box.top + 100,
          bubbles: true,
          cancelable: true,
        });
      canvas.dispatchEvent(event);
      return event.defaultPrevented;
    }, options);
  assert.ok(await wheel({ deltaY: 100, shiftKey: true }), "the time pan was not handled");
  const panned = await page.locator("#cursorAt").innerText();
  assert.notEqual(panned, positive, "the elapsed label did not follow a pan");
  assert.ok(await wheel({ deltaY: -30, ctrlKey: true }), "the zoom was not handled");
  assert.equal(await page.locator("#cursorAt").innerText(), panned, "zoom moved the cursor's elapsed time");
  assert.ok(await wheel({ deltaY: 100 }), "the vertical scroll was not handled");
  const line = (await cursor.boundingBox())!,
    finalAlign = (await page.locator("#align").boundingBox())!;
  assert.ok(Math.abs(line.x - eventPosition.x) < 1, "resize/pan moved the cursor away from the pointer");
  assert.ok(
    Math.abs(line.y + line.height - (finalAlign.y + finalAlign.height)) < 1,
    "the cursor does not span the aligned lanes",
  );
  await page.setViewportSize({ width: 1050, height: 700 });
  // Where the header wraps differently, Align may no longer be under the
  // pointer, and the cursor hides: point at the resized Align again.
  const moved = (await page.locator("#align").boundingBox())!,
    pointer = { x: Math.min(eventPosition.x, moved.x + moved.width - 20), y: moved.y + moved.height / 2 };
  await page.mouse.move(pointer.x, pointer.y);
  await page.waitForFunction(() => {
    const cursor = document.querySelector<HTMLElement>("#cursor")!,
      canvas = document.querySelector<HTMLCanvasElement>("#align")!;
    return (
      !cursor.hidden &&
      Math.abs(parseFloat(cursor.style.height) + parseFloat(cursor.style.top) - canvas.clientHeight) < 1
    );
  });
  const resized = (await cursor.boundingBox())!,
    resizedAlign = (await page.locator("#align").boundingBox())!;
  assert.ok(await cursor.isVisible(), "the cursor disappeared after resize");
  assert.ok(Math.abs(resized.x - pointer.x) < 1, "the cursor lost the pointer position after resize");
  assert.ok(
    Math.abs(resized.y + resized.height - (resizedAlign.y + resizedAlign.height)) < 1,
    `the cursor does not span Align after resize: ${JSON.stringify({ resized, resizedAlign })}`,
  );
  assert.deepEqual(await page.evaluate(() => [window.history.length, JSON.stringify(window.history.state)]), history);
  assert.deepEqual([await page.locator("#from").inputValue(), await page.locator("#to").inputValue()], range);
  await page.mouse.move(resizedAlign.x + 5, resizedAlign.y + 50);
  assert.ok(await cursor.isHidden(), "the cursor entered the gutter");
  await page.keyboard.press("Escape");
  assert.ok(await page.locator("#align").isHidden());
  assert.ok(await cursor.isHidden(), "the cursor stayed visible after leaving Align");
  assert.deepEqual(errors, []);
});

test("Align lays the sessions, turns, repositories or resources in view from their own start; a click opens one, Esc leaves", async () => {
  await page.locator("[data-span=all]").click();
  await page.locator("#alignBtn").click();
  assert.ok(await page.locator("#align").isVisible());
  const box = (await page.locator("#align").boundingBox())!;
  await page.mouse.move(box.x + 60, box.y + 45);
  assert.match(await page.locator("#tip").innerText(), /^Price list\n21 min 5 s long/);
  await page.mouse.click(box.x + 60, box.y + 45);
  assert.equal(await page.locator("#panel h2").innerText(), "Price list");
  // Turns, repositories and resources align too.
  assert.deepEqual(await page.locator("#alignBy option").allInnerTexts(), [
    "Sessions · 13",
    "Turns · 26",
    "Repositories · 4",
    "Images · 1",
  ]);
  await page.selectOption("#alignBy", "turns");
  await page.mouse.move(box.x + 60, box.y + 45);
  assert.match(await page.locator("#tip").innerText(), /^Add the price list/);
  await page.selectOption("#alignBy", "repos");
  await page.mouse.move(box.x + 60, box.y + 40);
  assert.match(await page.locator("#tip").innerText(), /^example\/shop\nFirst seen/);
  await page.selectOption("#alignBy", "sessions");
  await page.keyboard.press("Escape");
  assert.ok(await page.locator("#align").isHidden());
  await page.keyboard.press("Escape");
  assert.deepEqual(errors, []);
});

test("Align follows a project or a range changed while it is open", async () => {
  await page.locator("[data-span=all]").click();
  await page.locator("#alignBtn").click();
  const box = (await page.locator("#align").boundingBox())!,
    units = () => page.locator("#alignBy option").allInnerTexts(),
    first = async () => {
      await page.mouse.move(box.x + 60, box.y + 45);
      return (await page.locator("#tip").innerText()).split("\n")[0];
    };
  assert.equal((await units())[0], "Sessions · 13");
  assert.equal(await first(), "Price list");
  await page.selectOption("#project", { label: "lab" });
  await page.waitForFunction(() => document.querySelector("#alignBy option")!.textContent !== "Sessions · 13");
  assert.equal((await units())[0], "Sessions · 5");
  assert.equal(await first(), "Parser loader");
  await page.selectOption("#project", { index: 0 });
  await page.fill("#from", "2026-11-02T11:00");
  await page.fill("#to", "2026-11-02T13:00");
  await page.locator("#to").press("Enter");
  await page.waitForFunction(() => document.querySelector("#alignBy option")!.textContent !== "Sessions · 13");
  assert.equal(await first(), "Untitled session");
  await page.locator("#alignBtn").click();
  assert.deepEqual(errors, []);
});

test("Align shows linked lanes under each subject at that subject's start", async () => {
  await page.locator("[data-span=all]").click();
  await page.locator("#alignBtn").click();
  await page.selectOption("#alignBy", "repos");
  const related = page.locator("#alignRelated");
  assert.equal(await related.getAttribute("aria-pressed"), "false");
  // The colours down the right edge of Align's rows: every other subject
  // and the rows under it share a shaded band.
  const shades = () =>
    page.locator("#align").evaluate((c: HTMLCanvasElement) => {
      const g = c.getContext("2d")!,
        k = c.width / c.clientWidth,
        hex = ([r, gg, b]: Uint8ClampedArray) => "#" + [r, gg, b].map((v) => v.toString(16).padStart(2, "0")).join(""),
        out = new Set<string>();
      for (let y = 40; y < c.clientHeight - 2; y += 3)
        out.add(hex(g.getImageData((c.clientWidth - 3) * k, y * k, 1, 1).data));
      return [...out];
    });
  const group = await page.evaluate(() =>
    getComputedStyle(document.documentElement).getPropertyValue("--group").trim(),
  );
  assert.ok(!(await shades()).includes(group), "Align shades rows without related lanes");
  await related.click();
  assert.equal(await related.getAttribute("aria-pressed"), "true");
  assert.ok((await shades()).includes(group), "no group of related rows is shaded");
  const box = (await page.locator("#align").boundingBox())!;
  let linkedRow = -1;
  for (let y = box.y + 34; y < box.y + box.height - 4; y += 7) {
    await page.mouse.move(box.x + 60, y);
    if ((await page.locator("#tip").innerText()).includes("Session · Price list")) {
      linkedRow = y;
      break;
    }
  }
  assert.notEqual(linkedRow, -1, "the repository's linked session row was not shown");
  const tip = await page.locator("#tip").innerText();
  assert.match(tip, /Commits or pull requests tied to this session/);
  assert.match(tip, /Aligned to example\/shop's start/);
  await page.mouse.click(box.x + 60, linkedRow);
  assert.equal(await page.locator("#panel h2").innerText(), "Price list");
  await page.selectOption("#alignBy", "rt:images");
  let resourceSession = -1;
  const resourceBox = (await page.locator("#align").boundingBox())!;
  for (let y = resourceBox.y + 34; y < resourceBox.y + resourceBox.height - 4; y += 7) {
    await page.mouse.move(resourceBox.x + 60, y);
    if ((await page.locator("#tip").innerText()).includes("Session · Parser loader")) {
      resourceSession = y;
      break;
    }
  }
  assert.notEqual(resourceSession, -1, "the resource's linked session row was not shown");
  assert.match(await page.locator("#tip").innerText(), /Calls tied to this resource/);
  await page.selectOption("#alignBy", "turns");
  const turnBox = (await page.locator("#align").boundingBox())!;
  let turnRepo = -1;
  for (let y = turnBox.y + 34; y < turnBox.y + turnBox.height - 4; y += 7) {
    await page.mouse.move(turnBox.x + 60, y);
    if ((await page.locator("#tip").innerText()).includes("Repository · example/shop")) {
      turnRepo = y;
      break;
    }
  }
  assert.notEqual(turnRepo, -1, "the turn's linked repository row was not shown");
  assert.match(await page.locator("#tip").innerText(), /tied to this turn/);
  await page.evaluate(() => localStorage.setItem("usage-timeline.hidden", JSON.stringify(["g:sessions"])));
  await page.reload();
  await page.waitForFunction(() => document.querySelector("#stats")!.textContent.length > 0);
  await page.locator("#alignBtn").click();
  await page.selectOption("#alignBy", "repos");
  assert.equal(await page.locator("#alignRelated").getAttribute("aria-pressed"), "true");
  const hiddenGroupBox = (await page.locator("#align").boundingBox())!;
  for (let y = hiddenGroupBox.y + 34; y < hiddenGroupBox.y + hiddenGroupBox.height - 4; y += 7) {
    await page.mouse.move(hiddenGroupBox.x + 60, y);
    assert.ok(
      !(await page.locator("#tip").innerText()).includes("Session · Price list"),
      "a hidden session appeared as related context",
    );
  }
  await page.keyboard.press("Escape");
  assert.ok(await page.locator("#align").isHidden());
  assert.deepEqual(errors, []);
});

test("Space presses the control that has the focus, as Enter does, and the page takes it for nothing else", async () => {
  assert.equal(await page.locator("#play, #playhead").count(), 0);
  const span = async () => Date.parse(await page.inputValue("#to")) - Date.parse(await page.inputValue("#from"));
  await page.fill("#from", "2026-11-02T09:00");
  await page.fill("#to", "2026-11-02T11:00");
  await page.locator("#to").press("Enter");
  // Zoom +, a click pressed: Space presses it again.
  await page.click("#zin");
  const once = await span();
  await page.keyboard.press(" ");
  assert.ok((await span()) < once * 0.75, "Space did not press Zoom + again");
  assert.equal(await page.evaluate(() => document.activeElement!.id), "zin");
  // A legend's mark.
  const shell = page.locator("#legend [data-mark]", { hasText: /^Shell$/ });
  await shell.focus();
  await page.keyboard.press(" ");
  assert.equal(await shell.getAttribute("aria-pressed"), "false");
  await page.keyboard.press(" ");
  assert.equal(await shell.getAttribute("aria-pressed"), "true");
  // A box of text that stands for a button: a turn's answer.
  await page.locator("[data-span=all]").click();
  await page.fill("#q", "price");
  await page.waitForFunction(() => document.querySelector("#panel [data-go='p']"));
  await page.locator("#panel [data-go='p'] button", { hasText: "Add the price list" }).click();
  await page.locator("#panel .answer").focus();
  await page.keyboard.press(" ");
  assert.equal(await page.locator("#panel .answer").getAttribute("aria-current"), "true");
  // The time axis is no control: a click there does nothing, and says
  // nothing.
  const box = (await page.locator("#tl").boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + 10);
  await page.waitForTimeout(150);
  assert.ok(await page.locator("#tip").isHidden(), "the time axis has a tooltip");
  assert.deepEqual(errors, []);
});

test("the header's theme button steps through the system's, light and dark, and the page keeps the choice", async () => {
  await page.emulateMedia({ colorScheme: "light" });
  const button = page.locator("#themeBtn");
  const root = () => page.evaluate(() => document.documentElement.dataset.theme ?? null);
  const surface = () =>
    page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--surface").trim());
  // What the canvas holds: the sum of its sampled colours.
  const canvas = () =>
    page.locator("#tl").evaluate((c: HTMLCanvasElement) => {
      const pixels = c.getContext("2d")!.getImageData(0, 0, c.width, c.height).data;
      let sum = 0;
      for (let i = 0; i < pixels.length; i += 4 * 53) sum += pixels[i] + pixels[i + 1] + pixels[i + 2];
      return sum;
    });
  assert.equal(await root(), null);
  assert.equal(await button.getAttribute("title"), "Theme: the system's, light. Click for light");
  const light = [await surface(), await canvas()];
  await button.click();
  assert.equal(await root(), "light");
  assert.equal(await button.getAttribute("title"), "Theme: light. Click for dark");
  await button.click();
  assert.equal(await root(), "dark");
  assert.equal(await button.getAttribute("aria-label"), "Theme: dark");
  const dark = [await surface(), await canvas()];
  assert.notEqual(dark[0], light[0]);
  assert.notEqual(dark[1], light[1]);
  // A reload keeps it.
  await page.reload();
  await page.waitForFunction(() => document.querySelector("#stats")!.textContent.length > 0);
  assert.equal(await root(), "dark");
  assert.deepEqual([await surface(), await canvas()], dark);
  // The system's again: it follows the system as it changes.
  await page.locator("#themeBtn").click();
  assert.equal(await root(), null);
  assert.deepEqual([await surface(), await canvas()], light);
  await page.emulateMedia({ colorScheme: "dark" });
  await page.waitForFunction(() =>
    document.querySelector("#themeBtn")!.getAttribute("title")!.includes("system's, dark"),
  );
  assert.deepEqual([await surface(), await canvas()], dark);
  assert.deepEqual(errors, []);
});

test("the controls keep their place whatever they say: what happens floats under them", async () => {
  const places = () =>
    page.evaluate(() =>
      [...document.querySelectorAll<HTMLElement>(".controls > *, #filt > input")]
        .filter((e) => e.getClientRects().length)
        .map((e) => {
          const r = e.getBoundingClientRect();
          return [e.id || e.className, Math.round(r.x), Math.round(r.y), Math.round(r.width)];
        }),
    );
  const before = await places();
  await page.locator("#fitBtn").click();
  assert.equal(await page.locator("#fitBtn").textContent(), "Restore");
  await page.locator("#scopeBtn").click();
  await page.locator('#scopePop [data-only="commits"]').click();
  await page.locator('#scopePop [data-scope="prs"]').check();
  await page.locator("#scopeBtn").click();
  await page.fill("#filter", "hots:codex");
  await page.locator("#filter").press("Enter");
  assert.ok(await page.locator("#filterNote").isVisible());
  assert.deepEqual(await places(), before);
  // Out of the field, its red border and its tooltip say it.
  await page.locator("#q").focus();
  assert.ok(await page.locator("#filterNote").isHidden());
  assert.equal(await page.locator("#filter").getAttribute("aria-invalid"), "true");
  await page.fill("#filter", "");
  await page.locator("#filter").press("Enter");
  await page.locator("#scopeBtn").click();
  await page.locator('#scopePop [data-scope="*"]').check();
  await page.locator("#scopeBtn").click();
  await page.locator("#fitBtn").click();
  assert.deepEqual(errors, []);
});
