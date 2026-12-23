// The timeline that follows: the timeline the server builds again, shown anew as it
// does, which follows the present until the person moves back in time.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, test } from "@playwright/test";
import { followPage } from "../../lib/page-server.ts";
import type { Served } from "../../lib/serve.ts";

const now = Math.floor(Date.now() / 1000);
const line = (o: object) => JSON.stringify(o) + "\n";
let dir: string, file: string, served: Served;

test.beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "cat-follow-page-"));
  file = path.join(dir, "s1.jsonl");
  fs.writeFileSync(
    file,
    [
      {
        type: "session",
        contract: "1.0",
        producer: { name: "test" },
        host: "claude",
        id: "s1",
        project: "shop",
        covers: ["message", "call", "result"],
      },
      { type: "message", t: now - 600, role: "user", text: "Fix the price list" },
      { type: "call", t: now - 596, id: "c1", name: "shell", input: { command: "npm test" } },
      { type: "result", t: now - 590, call: "c1", outcome: "ok" },
    ]
      .map(line)
      .join(""),
  );
  served = await followPage({ records: dir, since: now - 3600, port: 0, github: false, settle: 20, gap: 0 });
});

test.afterEach(async () => {
  await served.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test("the timeline follows the present, stays where it is moved back, and shows what is new", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(served.url);
  const status = page.locator("#status");
  await expect(status).toContainText("Updated at");
  // Once every session of the range is read, it says so no longer.
  await expect(status).not.toContainText("Reading the other sessions");
  await expect(page.locator("#sub")).toContainText("1 tool call");
  const follow = page.getByRole("button", { name: "Follow the present" });
  await expect(follow).toHaveCount(0);

  // Moved back in time, it stays there, and says how to follow again.
  await page.locator("#tl").click();
  for (let i = 0; i < 5; i++) await page.keyboard.press("ArrowLeft");
  await expect(follow).toBeVisible();
  fs.appendFileSync(file, line({ type: "call", t: now - 60, id: "c2", name: "shell", input: { command: "ls" } }));
  await expect(page.locator("#sub")).toContainText("2 tool calls");
  await expect(follow).toBeVisible();
  await follow.click();
  await expect(follow).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("a range dragged back while a new version comes stays where it was let go", async ({ page }) => {
  await page.goto(served.url);
  await expect(page.locator("#status")).toContainText("Updated at");
  const box = (await page.locator("#tl").boundingBox())!;
  const [x, y] = [box.x + box.width * 0.5, box.y + box.height * 0.5];
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 300, y, { steps: 5 });
  // A version comes while the range is held.
  const loaded = page.waitForResponse((response) => response.url().endsWith("/data"));
  fs.appendFileSync(file, line({ type: "call", t: now - 60, id: "c2", name: "shell", input: { command: "ls" } }));
  await loaded;
  await page.mouse.move(x + 600, y, { steps: 5 });
  await page.mouse.up();
  await expect(page.locator("#sub")).toContainText("2 tool calls");
  await expect(page.getByRole("button", { name: "Follow the present" })).toBeVisible();
});

test("the timeline keeps saying why the last build failed until one does not", async ({ page }) => {
  await page.goto(served.url);
  const status = page.locator("#status");
  await expect(status).toContainText("Updated at");
  const good = fs.readFileSync(file, "utf8");
  // A folder of no session the timeline can read.
  fs.writeFileSync(file, "not a record\n");
  await expect(status).toContainText("The last build failed");
  // Moving the range keeps it said.
  await page.locator("#tl").click();
  for (let i = 0; i < 5; i++) await page.keyboard.press("ArrowLeft");
  await expect(page.getByRole("button", { name: "Follow the present" })).toBeVisible();
  await expect(status).toContainText("The last build failed");
  fs.writeFileSync(file, good);
  await expect(status).not.toContainText("The last build failed");
});

test("the timeline needs the key its address holds, and takes the one put in its place", async ({ page }) => {
  await page.goto(served.url.replace(/#key=.*/, "#key=wrong"));
  const status = page.locator("#status");
  await expect(status).toContainText("Open the address that the command printed");
  // The address of another run, where the page of an earlier one shows: only
  // what follows the # changes, and the browser loads nothing by itself.
  await page.evaluate((hash) => (location.hash = hash), new URL(served.url).hash);
  await expect(status).toContainText("Updated at");
});

test("a range that reaches past the present stays where it is put, through new data", async ({ page }) => {
  await page.goto(served.url);
  await expect(page.locator("#status")).toContainText("Updated at");
  // To the minute, in the page's time zone, an hour from now.
  const [from, to] = await page.evaluate(() =>
    [-3600e3, 3600e3].map((by) => {
      const d = new Date(Date.now() + by),
        p = (n: number) => String(n).padStart(2, "0");
      return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
    }),
  );
  await page.locator("#from").fill(from);
  await page.locator("#from").press("Enter");
  await page.locator("#to").fill(to);
  await page.locator("#to").press("Enter");
  await expect(page.locator("#to")).toHaveValue(to);
  fs.appendFileSync(file, line({ type: "call", t: now - 60, id: "c2", name: "shell", input: { command: "ls" } }));
  await expect(page.locator("#sub")).toContainText("2 tool calls");
  await expect(page.locator("#to")).toHaveValue(to);
  await expect(page.locator("#from")).toHaveValue(from);
  await expect(page.getByRole("button", { name: "Follow the present" })).toHaveCount(0);
});

test("a new version waits while something is open, and shows once it closes", async ({ page }) => {
  await page.goto(served.url);
  const status = page.locator("#status");
  await expect(status).toContainText("Updated at");
  await page.locator("#expBtn").click();
  const box = page.locator("#expPop");
  await expect(box).toBeVisible();
  const loaded = page.waitForResponse((response) => response.url().endsWith("/data"));
  fs.appendFileSync(file, line({ type: "call", t: now - 60, id: "c2", name: "shell", input: { command: "ls" } }));
  await loaded;
  await expect(status).toContainText("Newer data shows once you close what is open.");
  await expect(box).toBeVisible();
  await expect(page.locator("#sub")).toContainText("1 tool call");
  await page.keyboard.press("Escape");
  await expect(page.locator("#sub")).toContainText("2 tool calls");
  await expect(status).not.toContainText("Newer data");
});
