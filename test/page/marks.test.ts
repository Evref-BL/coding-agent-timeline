// The marks on the timeline and what they open: the legend, turns, messages,
// releases, costs and a call's panel.
import assert from "node:assert/strict";
import { test } from "@playwright/test";
import { setUp, page, errors, context, view, accentNear, tooltips, tooltip, starts } from "./helpers.ts";

setUp();

// Whether a tooltip on the timeline matches `re`; a mark in the legend.
const has = async (re: RegExp) => !!(await tooltip(re));
const mark = (name: string) => page.locator(`#legend [data-mark]`, { hasText: new RegExp(`^${name}$`) });
// The marks off: Notification and the measures alone, until clicked.
const off = () => page.locator("#legend .off").evaluateAll((ms) => ms.map((m) => m.dataset.mark));
const OFF = ["+notification", "+context", "+cost", "+input", "+output"];
// Three minutes of session A, a Shell call and a prompt in them.
const minutes = async () => {
  await page.fill("#from", "2026-11-02T09:59");
  await page.fill("#to", "2026-11-02T10:02");
  await page.locator("#to").press("Enter");
};

test("the legend hides a mark on the timeline, or a group's, and shows it again", async () => {
  await minutes();
  const { stats } = await view();
  assert.ok(
    (await has(/^Bash · Shell/)) && (await has(/^Prompt \d+ ·/)),
    "the view has no Shell call or prompt to hide",
  );
  // A Files call's row, in points that answer for it: taller once Shell's
  // row is given to the others.
  // Every pixel down: a row grows by a pixel or two.
  const filesRow = async () => (await tooltips({ dy: 1 })).filter((h) => h.t.startsWith("Read · Files")).length;
  const before = await filesRow();
  await mark("Shell").click();
  assert.equal(await mark("Shell").getAttribute("class"), "off");
  assert.ok(!(await has(/^Bash · Shell/)), "a Shell call still answers the pointer");
  assert.ok((await filesRow()) > before, "the Files row did not take the room Shell's left");
  assert.equal((await view()).stats, stats, "hiding a mark changed the counts");
  // A group's name hides all of its marks, then shows them all.
  const calls = page.locator("#legend [data-grp]", { hasText: "Calls" });
  // The lowest point that answers the pointer: higher once the lanes give
  // the calls' room back.
  const bottom = async () => Math.max(...(await tooltips()).map((h) => h.y));
  const tall = await bottom();
  await calls.click();
  assert.ok(!(await has(/ · (Shell|Files|Agents)/)), "a call still answers the pointer");
  assert.ok((await bottom()) < tall, "the lanes kept the calls' room");
  assert.ok(await has(/^Prompt \d+ ·/), "the prompts went with the calls");
  await calls.click();
  assert.ok((await has(/^Bash · Shell/)) && (await has(/^Read · Files/)), "the calls did not come back");
  assert.deepEqual(await off(), OFF);
  assert.deepEqual(errors, []);
});

test("the joined repositories' lane counts only the pull requests the legend shows", async () => {
  await page.fill("#from", "2026-11-02T09:58");
  await page.fill("#to", "2026-11-02T18:30");
  await page.locator("#to").press("Enter");
  // To the joined lane, from whichever level the tests before left.
  for (let n = 0; n < 3 && !(await has(/pull requests? open/)); n++) {
    const step = await tooltip(/^(Expand this group|(Collapse|Expand) · one lane for all the repositories)/);
    if (!step) break;
    await page.mouse.click(step.x, step.y);
  }
  assert.ok(await has(/^2 pull requests open/), "the joined lane does not count two open");
  await mark("Open").click();
  assert.ok(
    !(await has(/^2 pull requests open/)) && (await has(/^1 pull request open/)),
    "the hidden open PR is still counted",
  );
  await mark("PR").click();
  await mark("Closed").click();
  assert.ok(!(await has(/pull requests? open/)), "the lane still counts hidden PRs");
  for (const name of ["PR", "Open", "Closed"]) await mark(name).click();
  assert.ok(await has(/^2 pull requests open/), "the lane does not count the pull requests shown again");
  assert.deepEqual(await off(), OFF);
  assert.deepEqual(errors, []);
});

test("the legend hides the prompts, and only Notification and the measures are off until clicked", async () => {
  await minutes();
  await mark("Prompt").click();
  assert.ok(!(await has(/^Prompt \d+ ·/)), "a prompt still answers the pointer");
  await mark("Prompt").click();
  // Notification and the measures alone are off until clicked.
  assert.deepEqual(await off(), OFF);
  assert.deepEqual(errors, []);
});

test("the keyboard presses the legend's marks and groups, and the focus stays on them", async () => {
  const shell = page.locator("#legend [data-mark]", { hasText: /^Shell$/ }),
    calls = page.locator("#legend [data-grp]", { hasText: "Calls" });
  const focused = (l: typeof shell) => l.evaluate((b) => b === document.activeElement);
  const pressed = (l: typeof shell) => l.getAttribute("aria-pressed");
  assert.equal(await pressed(shell), "true");
  assert.equal(await pressed(calls), "true");
  await shell.focus();
  await page.keyboard.press("Enter");
  assert.equal(await pressed(shell), "false");
  assert.equal(await shell.getAttribute("class"), "off");
  assert.ok(await focused(shell), "the focus left the mark");
  assert.deepEqual(JSON.parse((await page.evaluate(() => localStorage.getItem("usage-timeline.marks")))!), [
    "kind:Shell",
  ]);
  // A group with a mark hidden is pressed in part; Enter hides all of it, then
  // shows all of it.
  assert.equal(await pressed(calls), "mixed");
  await calls.focus();
  await page.keyboard.press("Enter");
  assert.equal(await pressed(calls), "false");
  assert.equal(await page.locator(".grp:has([data-grp]:text-is('Calls')) [aria-pressed=true]").count(), 0);
  assert.ok(await focused(calls), "the focus left the group's name");
  await page.keyboard.press("Enter");
  assert.equal(await pressed(calls), "true");
  assert.equal(await pressed(shell), "true");
  // Tab goes on from a group's name to its first mark.
  await page.keyboard.press("Tab");
  assert.equal(
    await page.evaluate(() => document.activeElement!.closest(".grp")!.querySelector("[data-grp]")!.textContent),
    "Calls",
  );
  assert.ok(await page.evaluate(() => document.activeElement!.matches("[data-mark]")));
  assert.deepEqual(errors, []);
});

test("a release lights the commits and merges it holds, and they name their release", async () => {
  await page.keyboard.press("Escape");
  await page.fill("#from", "2026-11-02T09:58");
  await page.fill("#to", "2026-11-02T18:30");
  await page.locator("#to").press("Enter");
  // A lane for each repository, where its PRs are bars.
  const each = await tooltip(starts("Expand · a lane for each repository"));
  assert.ok(each, "no group header expands the repositories");
  await page.mouse.click(each.x, each.y);
  const tips = await tooltips(),
    at = (start: string) => tips.find((h) => h.t.startsWith(start));
  const commits = ["Add the price list", "Fix the totals", "Rename the list"].map((s) => at(s));
  const release = at("example/shop v1.0"),
    pr = at("example/shop#7");
  assert.ok(commits.every((c) => c !== undefined) && release && pr, "a commit, the release or the PR has no tooltip");
  assert.ok(
    (await accentNear(commits, 5)).every((n) => n === 0),
    "a commit is lit before anything is open",
  );
  await page.mouse.click(release.x, release.y);
  assert.match(
    await page.locator("#panel").innerText(),
    /COMMITS BEFORE IT · 5[^]*MERGED BEFORE IT · 1\n[^]*Add the price list/,
  );
  assert.ok(
    (await accentNear(commits, 5)).every((n) => n > 0),
    "the release's commits are not lit",
  );
  assert.ok((await accentNear([pr], 8))[0] > 0, "the release's PR is not lit");
  // A commit names its release, lit on the timeline, and opens it.
  await page.mouse.click(commits[1].x, commits[1].y);
  assert.match(await page.locator("#panel").innerText(), /Next release\nv1\.0 · /);
  assert.ok((await accentNear([release], 8))[0] > 0, "the commit's release is not lit");
  // It says how its session was found.
  assert.match(await page.locator("#panel").innerText(), /Found by\n(its hash|time only)/);
  await page.locator('#panel [data-pk^="release:"]').click();
  assert.match(await page.locator("#panel").innerText(), /Release · example\/shop/);
  assert.match(await page.locator("#panel").innerText(), /By time alone/);
  // A merge does too.
  await page.mouse.click(pr.x, pr.y);
  assert.match(await page.locator("#panel").innerText(), /Next release\nv1\.0 · /);
  assert.match(await page.locator("#panel").innerText(), /Found by\nits address, in the answer of the call/);
  await page.keyboard.press("Escape");
  assert.deepEqual(errors, []);
});

test("the panel's messages, answer and subagents select what they name", async () => {
  await page.fill("#from", "2026-11-02T09:59");
  await page.fill("#to", "2026-11-02T10:02");
  await page.locator("#to").press("Enter");
  const tips = await tooltips(),
    said = tips.find((h) => h.t.startsWith("Agent message"))!,
    answer = tips.find((h) => h.t.startsWith("Answer"))!;
  await page.mouse.click(said.x, said.y);
  assert.ok((await accentNear([said], 6))[0] > 0, "the message clicked is not ringed");
  await page.locator('#panel [data-ans="1"]').click();
  assert.equal(await page.locator("#panel [data-msg].on").count(), 1);
  assert.ok(
    await page.locator('#panel [data-ans="1"]').evaluate((el) => el.classList.contains("on")),
    "the answer is not marked",
  );
  assert.ok((await accentNear([answer], 6))[0] > 0, "the answer clicked is not ringed");
  assert.ok((await accentNear([said], 3))[0] === 0, "the message is still ringed");
  // The turn that told a subagent lists it; it opens the subagent's prompt,
  // then what it answered.
  await page.fill("#from", "2026-11-02T10:04");
  await page.fill("#to", "2026-11-02T10:07");
  await page.locator("#to").press("Enter");
  const command = (await tooltip(starts("Prompt 2 · Command")))!;
  await page.mouse.click(command.x, command.y);
  const subs = page.locator('#panel [data-pk^="aprompt:"]');
  assert.match(await subs.first().innerText(), /↳ Look around/);
  await subs.first().click();
  assert.match(await page.locator("#panel").innerText(), /Subagent prompt 1 · [^]*Find the totals/);
  await page.locator('#panel [data-ans="1"]').click();
  assert.ok(
    await page.locator('#panel [data-ans="1"]').evaluate((el) => el.classList.contains("on")),
    "the subagent's answer is not marked",
  );
  // The call that started it names it, and its session lists it.
  await page.locator('#panel [data-pk^="call:"]').first().click();
  assert.match(await page.locator("#panel").innerText(), /Subagent\nLook around/);
  await page.locator('#panel [data-pk^="session:"]').first().click();
  assert.match(await page.locator("#panel").innerText(), /SUBAGENTS · 1\n[^]*↳ Look around/);
  await page.keyboard.press("Escape");
  assert.deepEqual(errors, []);
});

test("a cost at API prices says the list prices it rests on, and where they come from", async () => {
  const tip = await page.locator("#sub span", { hasText: "at API prices" }).getAttribute("title");
  assert.match(
    tip!,
    /claude-haiku-4-5: \$1 \/ \$5 \/ \$0\.10\n[^]*\nClaude's: writing to the cache [^]*\nFrom https:\/\/platform\.claude\.com\/docs\/en\/about-claude\/pricing and https:\/\/developers\.openai\.com\/api\/docs\/pricing$/,
  );
  assert.match(
    (await page.locator(".stat", { hasText: "at API prices" }).getAttribute("title"))!,
    /^What the turns started in view [^]*From https:/,
  );
});

test("a turn steps to every turn of its session, or to your prompts only", async () => {
  await page.keyboard.press("Escape");
  await page.fill("#from", "2026-11-02T10:14");
  await page.fill("#to", "2026-11-02T10:23");
  await page.locator("#to").press("Enter");
  const coffee = await tooltip(/^Prompt[^]*and the coffee/);
  assert.ok(coffee, "no prompt's tooltip names and the coffee");
  await page.mouse.click(coffee.x, coffee.y);
  const panel = () => page.locator("#panel").innerText();
  // Next: the notification's turn, hidden as notifications are, then back.
  await page.click("#nx");
  assert.match(await panel(), /Notification[^]*Background command "npm run build" completed/);
  await page.click("#pv");
  assert.match(await panel(), /and the coffee/);
  // Prompt →: past the notification, to your next prompt; ⇧← back.
  await page.click("#np");
  assert.match(await panel(), /line one/);
  await page.keyboard.press("Shift+ArrowLeft");
  assert.match(await panel(), /and the coffee/);
  await page.keyboard.press("ArrowRight");
  assert.match(await panel(), /Background command/);
  await page.keyboard.press("Escape");
});

test("an agent's message and its answer read on the timeline, and open their turn", async () => {
  await page.fill("#from", "2026-11-02T09:59");
  await page.fill("#to", "2026-11-02T10:02");
  await page.locator("#to").press("Enter");
  const tips = await tooltips(),
    said = tips.find((h) => h.t.startsWith("Agent message"));
  assert.ok(said, "no message's tooltip");
  assert.match(said.t, /Looking at the shop first\.[^]*click for its turn/);
  assert.ok(
    tips.some((h) => h.t.startsWith("Answer") && h.t.includes("Done: the price list is in")),
    "no answer's tooltip",
  );
  await page.mouse.click(said.x, said.y);
  assert.match(await page.locator("#panel").innerText(), /MESSAGES · 1\n10:00:03\nLooking at the shop first\./);
  assert.equal(await page.locator("#panel li.on .said").innerText(), "Looking at the shop first.");
  await page.keyboard.press("Escape");
  assert.deepEqual(errors, []);
});

test("a call's panel says the page keeps its summary only, and a session's lane header copies the command for its report", async () => {
  await page.keyboard.press("Escape");
  await page.fill("#from", "2026-11-02T09:59");
  await page.fill("#to", "2026-11-02T10:02");
  await page.locator("#to").press("Enter");
  const bash = (await tooltip(starts("Bash · Shell")))!;
  await page.mouse.click(bash.x, bash.y);
  const text = await page.locator("#panel").innerText();
  assert.match(
    text,
    /ITS ARGUMENTS AND ANSWER\n[^]*keeps a summary of each call[^]*coding-agent-timeline report --session aaaa1111 --open/,
  );
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.locator("#panel [data-copy]").click();
  assert.equal(
    await page.evaluate(() => navigator.clipboard.readText()),
    "coding-agent-timeline report --session aaaa1111 --open",
  );
  await page.evaluate(() => navigator.clipboard.writeText(""));
  // The button on the session's lane header, where the pointer is on it.
  const header = await page.evaluate(() => {
    const tl = document.querySelector<HTMLCanvasElement>("#tl")!,
      tip = document.querySelector<HTMLElement>("#tip")!,
      box = tl.getBoundingClientRect();
    for (let y = box.top + 2; y < box.bottom; y += 2)
      for (let x = box.left + 2; x < box.left + 230; x += 2) {
        tl.dispatchEvent(new PointerEvent("pointermove", { clientX: x, clientY: y, bubbles: true }));
        if (!tip.hidden && tip.innerText.startsWith("Copy the command for its report")) return { x, y };
      }
  });
  assert.ok(header, "no session's lane header copies its report's command");
  await page.mouse.move(header.x, header.y);
  await page.mouse.down();
  await page.mouse.up();
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
  assert.match(
    await page.locator("#tip").innerText(),
    /^Copied\ncoding-agent-timeline report --session aaaa1111 --open/,
  );
  assert.equal(
    await page.evaluate(() => navigator.clipboard.readText()),
    "coding-agent-timeline report --session aaaa1111 --open",
  );
  await page.keyboard.press("Escape");
  assert.deepEqual(errors, []);
});
