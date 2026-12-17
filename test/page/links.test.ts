// Copy a link, in Export: what the page sends, what it says, and the links it
// lists. share/test/ runs it with the service itself.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test, type Route } from "@playwright/test";
import { writePage } from "../../lib/build.ts";
import type { PageData } from "../../lib/data.ts";
import { SHARE } from "../../lib/share-rules.ts";
import { errors, open, page, press, setUp, tmp, usePage } from "./helpers.ts";

setUp();
test.use({ permissions: ["clipboard-read", "clipboard-write"] });

const pop = () => page.locator("#expPop");
const said = () => page.locator("#expLinkSaid");
const day = 86_400_000;

/** The page's errors, without the browser's own line on an answer refused. */
const ownErrors = () => errors.filter((error) => !error.startsWith("Failed to load resource"));

/** Answers what the page asks the service, and keeps it. */
async function service(answer?: (route: Route) => Promise<void> | undefined) {
  const asked: { method: string; url: string; size: number }[] = [];
  await page.route(`${SHARE}/**`, async (route) => {
    const request = route.request(),
      method = request.method();
    const headers = { "access-control-allow-origin": "null", "access-control-allow-headers": "authorization" };
    asked.push({ method, url: request.url(), size: request.postDataBuffer()?.length ?? 0 });
    const own = answer?.(route);
    if (own) return own;
    if (method === "DELETE") return route.fulfill({ status: 204, headers });
    return route.fulfill({ status: 201, headers, json: { until: Date.now() + 90 * day } });
  });
  return asked;
}

const text = (route: Route, status: number, body: string) =>
  route.fulfill({
    status,
    contentType: "text/plain; charset=utf-8",
    headers: { "access-control-allow-origin": "null" },
    body,
  });

test("Copy a link shares what Export holds, copies the link and lists it, until it is stopped", async () => {
  const asked = await service();
  await press("All");
  await page.locator("#expBtn").click();
  assert.match(await pop().innerText(), /for 90 days\. timeline\.evref-bl\.workers\.dev keeps it encrypted/);
  assert.equal(await pop().locator(".links").count(), 0);
  assert.equal(asked.length, 0, "nothing is sent before it is asked");
  for (const n of [1, 2]) {
    await page.locator("#expLink").click();
    await said().getByText("Copied the link.").waitFor();
    await page.waitForFunction((n) => document.querySelectorAll("#expPop .links li").length === n, n);
  }
  assert.ok(asked.every(({ method, size }) => method === "PUT" && size > 1000));
  const links = pop().locator(".links a");
  const copied = await page.evaluate(() => navigator.clipboard.readText());
  assert.equal(await links.first().getAttribute("href"), copied, "the last one first");
  assert.match(copied, /^https:\/\/timeline\.evref-bl\.workers\.dev\/#[A-Za-z0-9]{16}$/);
  assert.match(await links.first().innerText(), /^Timeline, .+ – .+$/);
  assert.ok(asked.every(({ url }) => !url.includes(copied.split("#")[1])));

  // Another page of this browser lists them too.
  const first = page;
  usePage(await open(path.join(tmp, "timeline.html")));
  try {
    const again = await service();
    await page.locator("#expBtn").click();
    const stop = pop().locator("[data-stop]");
    assert.equal(await stop.count(), 2);
    // The focus goes to the next row's button, then to Export.
    await stop.first().click();
    await page.waitForFunction(() => document.querySelectorAll("#expPop .links li").length === 1);
    assert.ok(await stop.first().evaluate((el) => el === document.activeElement));
    await page.keyboard.press("Enter");
    await page.waitForFunction(() => !document.querySelector("#expPop .links"));
    assert.equal(await page.evaluate(() => document.activeElement!.id), "expBtn");
    assert.match(await said().innerText(), /^Nobody can open the link to Timeline, .+ any more\.$/);
    assert.deepEqual(
      again.map(({ method }) => method),
      ["DELETE", "DELETE"],
    );
    assert.deepEqual(errors, []);
  } finally {
    await page.close();
    usePage(first);
  }
});

test("a link that is not made says why, and leaves Export as it was", async () => {
  let release = () => {};
  const waiting = new Promise<void>((resolve) => (release = resolve));
  const asked = await service((route) => waiting.then(() => text(route, 429, "Wait a minute.\n")));
  await page.locator("#expBtn").click();
  const button = page.locator("#expLink");
  await button.click();
  await page.waitForFunction(() => document.querySelector("#expLink")!.textContent === "Making the link…");
  // Pressed again meanwhile, it makes no other.
  await page.keyboard.press("Enter");
  release();
  await said().getByText("Wait a minute.").waitFor();
  assert.equal(await button.innerText(), "Copy a link");
  assert.equal(asked.length, 1);
  assert.equal(await pop().locator(".links").count(), 0);
  assert.ok(await page.locator("#expSave").isEnabled());
  // Opened again, it says nothing of it.
  await page.locator("#expBtn").click();
  await page.locator("#expBtn").click();
  assert.equal(await said().innerText(), "");
  assert.deepEqual(ownErrors(), []);
});

test("a link that is not stopped stays in the list", async () => {
  let down = false;
  await service((route) => (down ? text(route, 503, "The service is resting.\n") : undefined));
  await page.locator("#expBtn").click();
  await page.locator("#expLink").click();
  await said().getByText("Copied the link.").waitFor();
  down = true;
  const stop = pop().locator("[data-stop]");
  await stop.click();
  await said().getByText("The service is resting.").waitFor();
  assert.equal(await stop.innerText(), "Stop");
  assert.ok(await stop.evaluate((el) => el === document.activeElement));
  assert.deepEqual(ownErrors(), []);
});

test("a browser that lets nothing be copied has the link in the list", async () => {
  await service();
  await page.evaluate(() => {
    navigator.clipboard.write = () => Promise.reject(new Error("NotAllowedError"));
  });
  await page.locator("#expBtn").click();
  await page.locator("#expLink").click();
  await said().getByText("The link is ready: copy it from the list.").waitFor();
  assert.equal(await pop().locator(".links [data-link]").count(), 1);
  assert.deepEqual(errors, []);
});

test("a page without a service has no link to give", async () => {
  const data = JSON.parse(
    fs.readFileSync(new URL("../fixture/expected/forges/data.json", import.meta.url), "utf8"),
  ) as PageData;
  data.built = "2026-11-05T12:00:00+00:00";
  const file = writePage(tmp, JSON.stringify(data), path.join(tmp, "alone.html"), undefined, false);
  assert.doesNotMatch(fs.readFileSync(file, "utf8"), /<meta http-equiv[^>]*connect-src/);
  const first = page;
  usePage(await open(file));
  try {
    await page.locator("#expBtn").click();
    await page.locator("#expSave").waitFor();
    assert.equal(await page.locator("#expLink, #expLinkSaid").count(), 0);
    assert.deepEqual(errors, []);
  } finally {
    await page.close();
    usePage(first);
  }
});
