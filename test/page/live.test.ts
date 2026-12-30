// The live page in a browser: what agents do shows on it as they do it, a
// click keeps what touches one, it leads to the session's timeline, and it
// connects again by itself.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";
import { serveLive } from "../../lib/live.ts";
import type { Served } from "../../lib/serve.ts";
import * as pharo from "../../plugins/pharo.ts";
import { setEnv } from "../fixture/env.ts";
import { LiveMachine, QUERY } from "../fixture/live.ts";
import { scene } from "../fixture/live-work.ts";

let dir: string, machine: LiveMachine, undo: () => void, served: Served | null, errors: string[];

const serve = async (port = 0, plugin = machine.plugin) =>
  (served = await serveLive({ port, every: 50, cwd: dir, beside: [plugin] })).url;

test.beforeEach(({ page }) => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "cat-live-page-"));
  machine = new LiveMachine(dir);
  undo = setEnv(machine.env);
  served = null;
  errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
});
test.afterEach(async () => {
  await served?.close();
  undo();
  fs.rmSync(dir, { recursive: true, force: true });
  expect(errors).toEqual([]);
});

const card = (page: Page, name: string) => page.locator(".card").filter({ has: page.getByText(name, { exact: true }) });
const resource = (page: Page, name: string) => page.locator(".resource").filter({ hasText: name });
const status = (page: Page) => page.getByRole("status");

/** Two sessions in two projects, the first with a subagent and a call to a
 * database that runs. */
function atWork() {
  machine.database("prices");
  const shop = machine.claude("shop", "Round the totals");
  shop.prompt("Round the totals to the cent");
  const sub = shop.subagent("s1", "Find the totals", "Find where totals are made");
  sub.call("g1", "Grep", { pattern: "total" });
  shop.call("q1", QUERY, { sql: "select sum(price) from orders" });
  machine.asked("prices", shop, "q1", "query");
  const lab = machine.codex("lab");
  lab.prompt("Explain the failing build");
  lab.call("b1", "exec_command", { cmd: "make test" });
  return { shop, sub, lab };
}

test("what agents do shows as they do it", async ({ page }) => {
  await page.goto(await serve());
  await expect(status(page)).toHaveText("Live");
  await expect(page.locator(".empty")).toContainText("next prompt");

  const { shop, sub, lab } = atWork();
  const totals = card(page, "Round the totals");
  await expect(totals).toHaveAttribute("data-id", shop.id);
  await expect(totals.locator(".doing").first()).toContainText("stores · query");
  await expect(totals.locator(`.subagent[data-id="${sub.id}"]`)).toContainText("Find the totals");
  await expect(page.locator(".counts")).toHaveText("2 sessions · 1 subagent · 3 at work · 4 calls run");
  const database = resource(page, "prices");
  await expect(database).toContainText("in use");
  // Its line leads there while the call runs, and its time goes on.
  await expect(page.locator(".wires path")).not.toHaveCount(0);
  const query = page.locator(`tr[data-id="${shop.id}/q1"]`);
  await expect(query).toHaveClass("runs");
  await expect(query.locator(".took")).toHaveText(/^[2-9] s$/);

  shop.answer("q1", "42");
  machine.answered("prices", "q1");
  lab.answer("b1", "2 tests failed", true);
  await expect(query).not.toHaveClass("runs");
  const failed = page.locator(`tr[data-id="${lab.id}/b1"]`);
  await expect(failed).toHaveClass("failed");
  await expect(failed.locator(".took")).toContainText("failed after");
  await expect(database).toContainText("used just now");
  lab.done("The build misses a header.");
  await expect(card(page, "Explain the failing build")).toContainText("The build misses a header.");
  await expect(page.locator(".counts")).toContainText("2 at work");
});

test("a forwarded call names its tool and image, and keeps the host’s name", async ({ page }) => {
  const agent = machine.codex("shop");
  agent.prompt("Weigh the pears");
  const host = "mcp__pharo__image_call";
  agent.call("c1", host, { image: "pears", tool: "evaluate", arguments: { code: "Pear new" } });
  const images = pharo.imagesNow([]);
  await page.goto(await serve(0, { ...pharo, now: () => Promise.resolve(images) }));
  const rows = page.locator(".calls tbody tr");
  await expect(rows.locator(".what b")).toHaveText("pharo · evaluate");
  await expect(rows.locator(".what b")).toHaveAttribute("title", host);
  await expect(rows.locator(".on")).toHaveText("pears");
  await expect(rows.locator(".on button")).toHaveCount(0);

  images.images.push({
    name: "pears",
    running: true,
    sessions: [agent.session],
    calls: [{ session: agent.session, tool: "evaluate", t: machine.clock() / 1000, running: true }],
  });
  await expect(rows.locator(".on button")).toHaveText("pears");
  await expect(rows).toHaveCount(1);
});

test("a message is seen to go, from who sent it to who it is for", async ({ page }) => {
  const { shop } = atWork();
  await page.goto(await serve());
  await expect(page.locator(".card")).toHaveCount(2);
  // Messages come and go: each one that was in the page is noted.
  await page.evaluate(() => {
    const seen: string[] = ((window as unknown as { seen: string[] }).seen = []);
    new MutationObserver((changes) => {
      for (const c of changes)
        for (const n of c.addedNodes)
          if (n instanceof HTMLElement && n.classList.contains("message")) seen.push(n.className);
    }).observe(document.body, { childList: true, subtree: true });
  });
  const seen = () => page.evaluate(() => (window as unknown as { seen: string[] }).seen.length);
  shop.answer("q1", "42");
  machine.answered("prices", "q1");
  await expect.poll(seen).toBe(1);
  shop.prompt("Now the taxes too");
  await expect.poll(seen).toBe(2);
  shop.call("q2", QUERY, { sql: "select tax from orders" });
  machine.asked("prices", shop, "q2", "query");
  await expect.poll(seen).toBe(3);
  shop.subagent("s2", "Find the taxes", "Find where taxes are made");
  await expect.poll(seen).toBe(4);
  // And then they are gone.
  await expect(page.locator(".message")).toHaveCount(0);
});

test("a call that a plugin told goes once, and so does its answer", async ({ page }) => {
  machine.database("prices");
  const lab = machine.codex("lab");
  lab.prompt("Explain the prices");
  await page.goto(await serve());
  await expect(page.locator(".card")).toHaveCount(1);
  await expect(page.locator(".message")).toHaveCount(0);
  await page.evaluate(() => {
    const seen: string[] = ((window as unknown as { seen: string[] }).seen = []);
    new MutationObserver((changes) => {
      for (const c of changes)
        for (const n of c.addedNodes)
          if (n instanceof HTMLElement && n.classList.contains("message")) seen.push(n.className);
    }).observe(document.body, { childList: true, subtree: true });
  });
  const seen = () => page.evaluate(() => (window as unknown as { seen: string[] }).seen);
  // Its server hears of it and answers before the transcript has it.
  machine.asked("prices", lab, "q1", "query");
  await expect.poll(seen).toEqual(["message call"]);
  machine.answered("prices", "q1");
  await expect.poll(seen).toEqual(["message call", "message answer"]);
  lab.call("q1", QUERY, { sql: "select 1", database: "prices" });
  const row = page.locator(`tr[data-id="${lab.id}/q1"]`);
  await expect(row).toHaveClass("runs");
  await expect(row.locator(".on")).toHaveText("prices");
  lab.answer("q1", "1");
  await expect(row).toHaveClass("");
  // One whose answer the transcript has first.
  machine.asked("prices", lab, "q2", "query");
  lab.call("q2", QUERY, { sql: "select 2", database: "prices" });
  lab.answer("q2", "2");
  machine.answered("prices", "q2");
  await expect.poll(async () => (await seen()).length).toBe(4);
  await expect(page.locator(".message")).toHaveCount(0);
  expect((await seen()).sort()).toEqual(["message answer", "message answer", "message call", "message call"]);
});

test("the resources in use are in view, however many others run", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const agents = [machine.claude("shop", "Round the totals"), machine.codex("lab")];
  for (const a of agents) a.prompt("Explain the failing build");
  const databases = [
    ...Array.from({ length: 40 }, (_, i) => ({ name: `a${i}`, running: true, sessions: [] })),
    ...agents.map((a, i) => ({ name: `used ${i}`, running: true, sessions: [a.session] })),
  ];
  await page.goto(await serve(0, { ...machine.plugin, now: () => Promise.resolve({ databases }) }));
  await expect(page.locator(".card")).toHaveCount(2);
  const stage = await page.locator(".stage").evaluate((e) => [e.scrollHeight, e.clientHeight]);
  expect(stage[0]).toBeLessThanOrEqual(stage[1]);
  await expect(page.locator(".resource .name").first()).toHaveText("used 0");
  await expect(page.locator(".resource .name").nth(1)).toHaveText("used 1");
  const shown = await page.locator(".resource").count();
  await expect(page.locator(".others")).toHaveText(`+ ${42 - shown} more, not in use`);
});

test("a click keeps what touches a session or a resource, by the pointer and by the keys", async ({ page }) => {
  const { shop } = atWork();
  await page.goto(await serve());
  const cards = page.locator(".card"),
    rows = page.locator(".calls tbody tr");
  await expect(cards).toHaveCount(2);
  await expect(rows).toHaveCount(4);

  await card(page, "Round the totals").click();
  await expect(page.locator(".kept")).toContainText("Only what touches Round the totals");
  await expect(cards).toHaveCount(1);
  await expect(rows).toHaveCount(3);
  await expect(resource(page, "prices")).toBeVisible();
  // The address keeps it.
  await page.reload();
  await expect(cards).toHaveCount(1);
  await page.keyboard.press("Escape");
  await expect(cards).toHaveCount(2);

  const database = resource(page, "prices");
  await database.focus();
  await page.keyboard.press("Enter");
  await expect(database).toHaveAttribute("aria-pressed", "true");
  await expect(cards).toHaveCount(1);
  await expect(rows).toHaveCount(1);
  await expect(database).toBeFocused();
  await page.getByRole("button", { name: "Show all" }).click();
  await expect(cards).toHaveCount(2);

  // Its link opens the session, in the timeline.
  await card(page, "Round the totals").click();
  const [timeline] = await Promise.all([
    page.waitForEvent("popup"),
    page.getByRole("link", { name: "Open in the timeline" }).click(),
  ]);
  await expect(timeline.locator("#sub")).toContainText("3 tool calls");
  expect(timeline.url()).toContain(encodeURIComponent(shop.id));
  await timeline.close();
});

test("the page connects again by itself, and shows what happened meanwhile", async ({ page }) => {
  const { shop, lab } = atWork();
  const url = await serve();
  await page.goto(url);
  await expect(page.locator(".card")).toHaveCount(2);
  await served!.close();
  await expect(status(page)).toContainText("Not connected");
  // What was known stays in sight.
  await expect(page.locator(".card")).toHaveCount(2);
  shop.answer("q1", "42");
  lab.answer("b1", "ok");
  lab.done("It builds.");
  expect(await serve(Number(new URL(url).port))).toBe(url);
  await expect(status(page)).toHaveText("Live", { timeout: 15_000 });
  await expect(card(page, "Explain the failing build")).toContainText("It builds.");
  await expect(page.locator(`tr[data-id="${lab.id}/b1"]`)).not.toHaveClass("runs");
});

test("a page whose machine slept asks again as it wakes", async ({ page }) => {
  atWork();
  await page.clock.install();
  let streams = 0;
  page.on("request", (r) => (streams += Number(r.url().includes("/events"))));
  await page.goto(await serve());
  await expect(page.locator(".card")).toHaveCount(2);
  expect(streams).toBe(1);
  // Hours go by at once: the stream it held may be dead, and says nothing.
  await page.clock.fastForward("03:00:00");
  await expect.poll(() => streams).toBe(2);
  await expect(status(page)).toHaveText("Live");
  await expect(page.locator(".card")).toHaveCount(2);
});

test("a page kept hidden lets the server rest, and is back as it is looked at", async ({ page }) => {
  atWork();
  await page.clock.install();
  let open = 0;
  page.on("request", (r) => (open += Number(r.url().includes("/events"))));
  page.on("requestfailed", (r) => (open -= Number(r.url().includes("/events"))));
  await page.goto(await serve());
  await expect(page.locator(".card")).toHaveCount(2);
  const hide = (hidden: boolean) =>
    page.evaluate((hidden) => {
      Object.defineProperty(document, "hidden", { configurable: true, value: hidden });
      document.dispatchEvent(new Event("visibilitychange"));
    }, hidden);
  await hide(true);
  expect(open).toBe(1);
  await page.clock.runFor(61_000);
  await expect.poll(() => open).toBe(0);
  machine.claude("shop", "Make the import faster").prompt("Make the import faster");
  await hide(false);
  await expect(page.locator(".card")).toHaveCount(3);
});

test("what is quiet steps back, behind who works, and resources of one name are told apart", async ({ page }) => {
  machine.clock = () => Date.now() - 5 * 60_000;
  const old = machine.claude("reports", "Draw the sales of each week");
  old.prompt("Draw the sales of each week");
  old.done("Drawn.");
  machine.clock = Date.now;
  const [shop, lab] = [machine.claude("shop", "Round the totals"), machine.codex("lab")];
  shop.prompt("Round the totals to the cent");
  lab.prompt("Explain the failing build");
  const databases = [shop, lab].map((a) => ({ name: "main", key: a.session, running: true, sessions: [a.session] }));
  await page.goto(await serve(0, { ...machine.plugin, now: () => Promise.resolve({ databases }) }));
  await expect(page.locator(".resource .name")).toHaveText(["main (lab)", "main (shop)"]);
  await expect(page.locator(".picture h2")).toHaveText(["shop", "lab", "reports"]);
  await expect(card(page, "Draw the sales of each week")).toHaveClass(/quiet/);
  old.prompt("And of each month");
  await expect(page.locator(".picture h2")).toHaveText(["reports", "shop", "lab"]);
});

test("an address with a wrong key, or none, says so and shows nothing", async ({ page }) => {
  atWork();
  const url = await serve();
  for (const at of [url.replace(/#.*/, ""), url.replace(/#key=.*/, "#key=wrong")]) {
    await page.goto("about:blank");
    await page.goto(at);
    await expect(status(page)).toContainText("no longer good");
    await expect(page.locator(".card")).toHaveCount(0);
  }
});

for (const colorScheme of ["light", "dark"] as const)
  test(`twenty sessions fit a laptop's window without scrolling, ${colorScheme}`, async ({ page }) => {
    await page.emulateMedia({ colorScheme });
    await page.setViewportSize({ width: 1440, height: 900 });
    scene(machine, 20, Date.now());
    await page.goto(await serve());
    await expect(page.locator(".card")).toHaveCount(20);
    const stage = await page.locator(".stage").evaluate((e) => [e.scrollHeight, e.clientHeight]);
    expect(stage[0]).toBeLessThanOrEqual(stage[1]);
    // The room test/live-layout.test.ts counts with, without its margins.
    expect(stage[1]).toBe(563 + 16);
    const page_ = await page.evaluate(() => {
      const e = document.documentElement;
      return [e.scrollWidth - e.clientWidth, e.scrollHeight - e.clientHeight];
    });
    expect(page_).toEqual([0, 0]);
    // The calls have their part of the window, under them.
    const [calls, picture] = [await page.locator(".calls").boundingBox(), await page.locator(".picture").boundingBox()];
    expect(calls!.y).toBeGreaterThanOrEqual(picture!.y + picture!.height);
    expect(calls!.y + calls!.height).toBeLessThanOrEqual(900);
  });

test("a narrow window shows the same, one card under the other", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 800 });
  atWork();
  await page.goto(await serve());
  await expect(page.locator(".card")).toHaveCount(2);
  const boxes = await page.locator(".card, .resource, .person").evaluateAll((all) =>
    all.map((e) => {
      const b = e.getBoundingClientRect();
      return [b.left, b.right];
    }),
  );
  for (const [left, right] of boxes) {
    expect(left).toBeGreaterThanOrEqual(0);
    expect(right).toBeLessThanOrEqual(390);
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
  await card(page, "Round the totals").click();
  await expect(page.getByRole("link", { name: "Open in the timeline" })).toBeVisible();
});
