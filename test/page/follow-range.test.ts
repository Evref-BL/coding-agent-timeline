// The range a person types on the timeline that follows, by its two fields:
// what it shows is what they say, whatever the second it was typed at, and
// new data and time leave it there. The browser's clock is the test's, so
// that each case runs either side of the moment it is about; the calls are
// at times of their own, counted here without the page.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { followPage } from "../../lib/page-server.ts";
import type { Served } from "../../lib/serve.ts";

const line = (o: object) => JSON.stringify(o) + "\n";
/** Seconds since 1970 of a time written with its offset. */
const at = (time: string) => Date.parse(time) / 1000;
const HOUR = 3600;
const REFRESHES = 50;

let dir: string, file: string, served: Served, calls: number[], errors: string[];

/** Writes a call that ran for a second at `t`. */
function call(t: number) {
  const id = `c${calls.push(t)}`;
  fs.appendFileSync(
    file,
    line({ type: "call", t, id, name: "shell", input: { command: "ls" } }) +
      line({ type: "result", t: t + 1, call: id, outcome: "ok" }),
  );
}

/** Serves the sessions since `since`, with a call at each of `times`, and
 * opens their timeline in a browser whose clock stands at `now`. */
async function open(page: Page, since: number, now: number, times: number[]) {
  calls = [];
  fs.writeFileSync(
    file,
    line({
      type: "session",
      contract: "1.0",
      producer: { name: "test" },
      host: "claude",
      id: "s1",
      project: "shop",
      covers: ["message", "call", "result"],
    }) + line({ type: "message", t: since + 1, role: "user", text: "Fix the price list" }),
  );
  times.forEach(call);
  served = await followPage({ records: dir, since, port: 0, github: false, settle: 20, gap: 0 });
  errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.clock.install({ time: now * 1000 });
  await page.clock.pauseAt(now * 1000);
  await page.goto(served.url);
  await expect(page.locator("#status")).toContainText("Updated at");
  await shows(page, calls.length);
}

/** Waits until the page holds `n` calls, and has drawn them. */
async function shows(page: Page, n: number) {
  await expect(page.locator("#sub")).toContainText(`${n} tool call`);
  await page.clock.runFor(200);
}

const fields = async (page: Page) => [await page.locator("#from").inputValue(), await page.locator("#to").inputValue()];
/** The calls the page counts in view. */
const inView = async (page: Page) =>
  Number(
    await page
      .locator("#stats .stat", { hasText: /tool calls?$/ })
      .locator("b")
      .innerText(),
  );
const between = (from: number, to: number) => calls.filter((t) => t >= from && t <= to).length;
const follow = (page: Page) => page.getByRole("button", { name: "Follow the present" });
/** The browser's time, in seconds since 1970. */
const clock = (page: Page) => page.evaluate(() => Date.now() / 1000);

async function type(page: Page, id: "#from" | "#to", value: string, leave: "Enter" | "Tab" = "Enter") {
  await page.locator(id).fill(value);
  if (leave === "Enter") await page.locator(id).press("Enter");
  else await page.locator(id).blur();
  await page.clock.runFor(200);
}

test.beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "cat-follow-range-"));
  file = path.join(dir, "s1.jsonl");
});
test.afterEach(async () => {
  await served.close();
  fs.rmSync(dir, { recursive: true, force: true });
  expect(errors).toEqual([]);
});

// The server is given its start a few seconds before the browser reads the
// time, with a minute that ends between the two.
const CASES = [
  { name: "a minute", now: "2026-11-05T21:15:03+01:00", from: "2026-11-05T20:15", to: "2026-11-05T21:15" },
  { name: "midnight", now: "2026-11-06T00:00:03+01:00", from: "2026-11-05T23:00", to: "2026-11-06T00:00" },
  // The clock goes from 03:00 back to 02:00: an hour before 02:30 is 02:30.
  {
    name: "the hour the clock shows twice",
    now: "2026-10-25T02:30:03+01:00",
    from: "2026-10-25T02:30",
    to: "2026-10-25T02:30",
  },
  // From 02:00 on to 03:00.
  {
    name: "the hour the clock skips",
    now: "2026-03-29T03:15:03+02:00",
    from: "2026-03-29T01:15",
    to: "2026-03-29T03:15",
  },
];
for (const { name, now, from, to } of CASES)
  test(`a range typed as ${name} passes shows what its fields say, until Follow`, async ({ page }) => {
    test.slow();
    const time = at(now),
      end = time - 3,
      start = end - HOUR;
    await open(page, time - 6 - HOUR, time, [start - 1, start, start + 1, end - 1, end, end + 1]);

    await type(page, "#from", from);
    await type(page, "#to", to);
    expect(await fields(page)).toEqual([from, to]);
    expect(await inView(page)).toBe(4);
    await expect(follow(page)).toBeVisible();

    for (let i = 0; i < REFRESHES; i++) {
      await page.clock.runFor(5000);
      call(Math.floor(await clock(page)) - 1);
      await shows(page, calls.length);
      expect(await fields(page)).toEqual([from, to]);
    }
    expect(await inView(page)).toBe(4);

    await follow(page).click();
    await page.clock.runFor(200);
    await expect(follow(page)).toHaveCount(0);
    const present = await clock(page);
    expect(await inView(page)).toBe(between(present - HOUR, present));
    // It moves on with the clock, by itself.
    await page.clock.runFor(60_000);
    expect(await inView(page)).toBe(between(present + 60 - HOUR, present + 60));
  });

test("a range typed to end after now stays until now reaches its end, then moves on with it", async ({ page }) => {
  const time = at("2026-11-05T21:15:03+01:00"),
    end = at("2026-11-05T21:20:00+01:00"),
    start = end - HOUR - 300;
  await open(page, time - 6 - HOUR, time, [start - 1, start, start + 1, time - 1]);
  await type(page, "#from", "2026-11-05T20:15");
  await type(page, "#to", "2026-11-05T21:20");
  for (const minutes of [1, 2, 1]) {
    await page.clock.runFor(minutes * 60_000);
    call(Math.floor(await clock(page)) - 1);
    await shows(page, calls.length);
    expect(await fields(page)).toEqual(["2026-11-05T20:15", "2026-11-05T21:20"]);
    expect(await inView(page)).toBe(calls.length - 1);
    await expect(follow(page)).toHaveCount(0);
  }
  await page.clock.runFor(180_000);
  expect(await fields(page)).toEqual(["2026-11-05T20:17", "2026-11-05T21:22"]);
  await expect(follow(page)).toHaveCount(0);
});

// The range ends when the page last moved it, which it does not as long as a
// field is filled.
for (const { name, from, enter } of [
  { name: "as the minute it says passes", from: "21:14:58", enter: 10 },
  { name: "half a second after the minute it says", from: "21:15:00.500", enter: 0 },
])
  test(`an end typed ${name} is before now, and stays`, async ({ page }) => {
    const time = at(`2026-11-05T${from}+01:00`),
      start = at("2026-11-05T20:15:10+01:00");
    await open(page, time - HOUR, time, [start, time - 60, time - 30]);
    // Filled while a key is down, as a person's keys do: it waits for Enter.
    await page.locator("#to").focus();
    await page.keyboard.down("Shift");
    await page.locator("#to").fill("2026-11-05T21:15");
    await page.keyboard.up("Shift");
    await page.clock.runFor(enter * 1000);
    await page.locator("#to").press("Enter");
    await page.clock.runFor(200);
    await expect(follow(page)).toBeVisible();
    const seen = await fields(page);
    for (let i = 0; i < 3; i++) {
      await page.clock.runFor(65_000);
      call(Math.floor(await clock(page)) - 1);
      await shows(page, calls.length);
      expect(await fields(page)).toEqual(seen);
      expect(seen[1]).toBe("2026-11-05T21:15");
      expect(await inView(page)).toBe(3);
    }
  });

test("a small zoom out near the present goes on following", async ({ page }) => {
  const time = at("2026-11-05T21:15:03+01:00");
  await open(page, time - HOUR, time, [time - 60]);
  const box = (await page.locator("#tl").boundingBox())!;
  await page.mouse.move(box.x + box.width - 25, box.y + 60);
  // At each second after the page last moved the range, as it does every five.
  for (let i = 0; i < 6; i++) {
    await page.clock.runFor(5100);
    await page.keyboard.down("Control");
    await page.mouse.wheel(0, 4);
    await page.keyboard.up("Control");
    await page.clock.runFor(900);
    await expect(follow(page)).toHaveCount(0);
  }
  await page.clock.runFor(120_000);
  expect((await fields(page))[1]).toBe("2026-11-05T21:17");
  // Further back in time, it stays.
  await page.mouse.move(box.x + box.width / 2, box.y + 60);
  await page.keyboard.down("Control");
  await page.mouse.wheel(0, -40);
  await page.keyboard.up("Control");
  await page.clock.runFor(900);
  await expect(follow(page)).toBeVisible();
});

test("one end typed alone leaves the other at the minute its field says", async ({ page }) => {
  const time = at("2026-11-05T21:15:43+01:00"),
    end = at("2026-11-05T21:15:00+01:00"),
    start = at("2026-11-05T20:31:00+01:00");
  await open(page, time - HOUR, time, [start - 1, start + 1, end - 1, end + 1]);
  // Leaving a field where nothing was typed moves nothing.
  await page.locator("#from").focus();
  await page.locator("#from").blur();
  await page.clock.runFor(5000);
  await expect(follow(page)).toHaveCount(0);
  await type(page, "#from", "2026-11-05T20:31", "Tab");
  await expect(follow(page)).toBeVisible();
  await page.clock.runFor(120_000);
  expect(await fields(page)).toEqual(["2026-11-05T20:31", "2026-11-05T21:15"]);
  expect(await inView(page)).toBe(2);
});

test("a field left as it is keeps its time in the hour the clock shows twice", async ({ page }) => {
  // The second 02:10, an hour after the first. The range starts at the first
  // 02:50, twenty minutes before it.
  const time = at("2026-10-25T03:10:20+01:00"),
    start = at("2026-10-25T02:10:00+01:00");
  await open(page, start - 1200, time, [start - 1, start + 1, time - 21, time - 1]);
  // Typed, it is the nearest to where the range started.
  await type(page, "#from", "2026-10-25T02:10");
  expect(await inView(page)).toBe(2);
  await type(page, "#to", "2026-10-25T03:09");
  expect(await fields(page)).toEqual(["2026-10-25T02:10", "2026-10-25T03:09"]);
  expect(await inView(page)).toBe(1);
});

test("a range typed key by key applies as the field is left, and new data waits until then", async ({ page }) => {
  const time = at("2026-11-05T21:15:03+01:00"),
    start = time - 6 - HOUR;
  await open(page, start, time, [start + 1, time - 60]);
  const status = page.locator("#status");
  await type(page, "#to", "2026-11-05T21:10");
  await type(page, "#from", "2026-11-05T21:00");
  expect(await inView(page)).toBe(0);

  // The day or the month before, as the browser orders them.
  await page.locator("#from").focus();
  await page.keyboard.press("ArrowDown");
  await page.clock.runFor(200);
  const [typed, to] = await fields(page);
  expect(typed < "2026-11-05T21:00" && typed.endsWith("T21:00")).toBe(true);
  expect(to).toBe("2026-11-05T21:10");
  expect(await inView(page)).toBe(0);
  call(time - 400);
  await expect(status).toContainText("Newer data shows once you leave the range's field.");
  await expect(page.locator("#sub")).toContainText("2 tool calls");
  expect((await fields(page))[0]).toBe(typed);

  await page.keyboard.press("Enter");
  await page.clock.runFor(200);
  await shows(page, 3);
  await expect(status).not.toContainText("Newer data");
  expect((await fields(page))[1]).toBe("2026-11-05T21:10");
  expect(await inView(page)).toBe(2);
});

test("an end typed far from the data leaves the other end where it is", async ({ page }) => {
  const time = at("2026-11-05T21:15:03+01:00"),
    start = at("2026-11-05T20:15:00+01:00");
  await open(page, time - 6 - HOUR, time, [start - 2, start - 1, start + 1, time - 1]);
  await type(page, "#from", "2026-11-05T20:15");
  await type(page, "#to", "2027-11-05T21:15");
  expect(await fields(page)).toEqual(["2026-11-05T20:15", "2027-11-05T21:15"]);
  expect(await inView(page)).toBe(2);
  // New data, which another page's core shows, leaves it too.
  for (let i = 0; i < 2; i++) {
    await page.clock.runFor(5000);
    call(Math.floor(await clock(page)) - 1);
    await shows(page, calls.length);
    expect(await fields(page)).toEqual(["2026-11-05T20:15", "2027-11-05T21:15"]);
    expect(await inView(page)).toBe(calls.length - 2);
    await expect(follow(page)).toHaveCount(0);
  }
  await type(page, "#to", "2026-11-05T21:15");
  await type(page, "#from", "2025-11-05T20:15");
  expect(await fields(page)).toEqual(["2025-11-05T20:15", "2026-11-05T21:15"]);
  expect(await inView(page)).toBe(3);
  call(Math.floor(await clock(page)) - 1);
  await shows(page, calls.length);
  expect(await fields(page)).toEqual(["2025-11-05T20:15", "2026-11-05T21:15"]);
  expect(await inView(page)).toBe(3);
  // The other end then goes with it, however far.
  await type(page, "#to", "2025-11-05T21:15");
  expect(await fields(page)).toEqual(["2025-11-05T20:15", "2025-11-05T21:15"]);
  expect(await inView(page)).toBe(0);
});
