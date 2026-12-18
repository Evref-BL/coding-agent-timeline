// Copy a link, in Export: what the page sends, what it says, and the links it
// lists. share/test/ runs it with the service itself.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test, type Route } from "@playwright/test";
import { opened } from "../../browser/share.ts";
import { writePage } from "../../lib/build.ts";
import type { PageData } from "../../lib/data.ts";
import { SHARE } from "../../lib/share-rules.ts";
import { errors, open, page, press, ROOT, saveExport, setUp, tmp, usePage } from "./helpers.ts";

setUp();
test.use({ permissions: ["clipboard-read", "clipboard-write"] });

const pop = () => page.locator("#expPop");
const said = () => page.locator("#expLinkSaid");
const day = 86_400_000;

/** The page's errors, without the browser's own line on an answer refused. */
const ownErrors = () => errors.filter((error) => !error.startsWith("Failed to load resource"));

/** Answers what the page asks the service, and keeps it. */
async function service(answer?: (route: Route) => Promise<void> | undefined) {
  const asked: { method: string; url: string; size: number; body: Buffer | null }[] = [];
  await page.route(`${SHARE}/**`, async (route) => {
    const request = route.request(),
      method = request.method();
    const headers = { "access-control-allow-origin": "null", "access-control-allow-headers": "authorization" };
    const body = request.postDataBuffer();
    asked.push({ method, url: request.url(), size: body?.length ?? 0, body });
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

test("what came of a link is in sight, however low the window", async () => {
  await service();
  await page.setViewportSize({ width: 1300, height: 600 });
  await page.locator("#expBtn").click();
  await page.locator("#expLink").click();
  await said().getByText("Copied the link.").waitFor();
  const [box, line] = [(await pop().boundingBox())!, (await said().boundingBox())!];
  assert.ok(line.y >= box.y && line.y + line.height <= box.y + box.height, JSON.stringify([box, line]));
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

test("what came of a link is said when Export opens again, if it was closed meanwhile", async () => {
  let release = () => {};
  const waiting = new Promise<void>((resolve) => (release = resolve));
  await service((route) => waiting.then(() => text(route, 429, "Wait a minute.\n")));
  await page.locator("#expBtn").click();
  await page.locator("#expLink").click();
  await page.waitForFunction(() => document.querySelector("#expLink")!.textContent === "Making the link…");
  await page.keyboard.press("Escape");
  const answered = page.waitForResponse(`${SHARE}/**`);
  release();
  await answered;
  await page.locator("#expBtn").click();
  await said().getByText("Wait a minute.").waitFor();
  assert.deepEqual(ownErrors(), []);
});

test("the button keeps the focus as the view changes under it, and then makes no link", async () => {
  const asked = await service();
  await page.locator("#expBtn").click();
  const button = page.locator("#expLink");
  await button.press("Enter");
  await said().getByText("Copied the link.").waitFor();
  await page.keyboard.press("Home");
  await page.locator("#expUpdate").waitFor();
  assert.ok(await button.evaluate((el) => el === document.activeElement));
  assert.equal(await button.getAttribute("aria-disabled"), "true");
  await page.keyboard.press("Enter");
  await page.locator("#expUpdate").click();
  await page.waitForFunction(() => document.querySelector("#expLink")!.getAttribute("aria-disabled") === "false");
  assert.equal(asked.length, 1);
  assert.deepEqual(errors, []);
});

test("a report is blanked again, for what was typed in its page", async () => {
  const data = JSON.parse(
    fs.readFileSync(path.join(ROOT, "test", "fixture", "expected", "report", "data.json"), "utf8"),
  ) as PageData;
  data.built = "2026-11-05T12:00:00+00:00";
  const key = `ghp_${"aB3".repeat(12)}`;
  data.init = { markers: [{ t: data.t0 + data.span![0] + 60, n: `With ${key}`, c: "Ask ada@example.org" }] };
  const first = page;
  usePage(await open(writePage(tmp, JSON.stringify(data), path.join(tmp, "report.html"))));
  const { fetch } = globalThis;
  try {
    const asked = await service();
    await page.locator("#expBtn").click();
    await page.locator("#expLink").click();
    await said().getByText("Copied the link.").waitFor();
    // Opened as the service's page does.
    const { body } = asked.at(-1)!,
      link = new URL((await page.locator("#expPop .links a").getAttribute("href"))!);
    globalThis.fetch = async () => new Response(new Uint8Array(body!));
    Object.assign(globalThis, { location: link });
    const { init } = (await opened(link.hash.slice(1))) as PageData;
    assert.deepEqual(
      init!.markers!.map(({ n, c }) => [n, c]),
      [["With [redacted secret]", "Ask [redacted email]"]],
    );
    assert.deepEqual(errors, []);
  } finally {
    globalThis.fetch = fetch;
    Reflect.deleteProperty(globalThis, "location");
    await page.close();
    usePage(first);
  }
});

test("a link keeps your name where Export keeps it, and blanks the machine's", async () => {
  const data = JSON.parse(
    fs.readFileSync(path.join(ROOT, "test", "fixture", "expected", "forges", "data.json"), "utf8"),
  ) as PageData;
  data.built = "2026-11-05T12:00:00+00:00";
  data.prompts[0].x = "Push ada-lovelace/engines from engine-7 as Ada Lovelace, in /Users/ada.lovel…";
  Object.assign(data, { who: { users: ["Ada Lovelace"], host: "engine-7", home: "/Users/ada.lovelace" } });
  const first = page;
  usePage(await open(writePage(tmp, JSON.stringify(data), path.join(tmp, "named.html"))));
  const { fetch } = globalThis;
  try {
    const asked = await service();
    await press("All");
    await page.locator("#expBtn").click();
    const note = () =>
      pop()
        .getByText(/are blanked in it/)
        .innerText();
    assert.match(await note(), /^.*Secrets, emails and your name are blanked/);
    await pop().locator("[data-keep=name]").check();
    assert.match(await note(), /Secrets and emails are blanked/);
    await page.locator("#expLink").click();
    await said().getByText("Copied the link.").waitFor();
    const { body } = asked.at(-1)!,
      link = new URL((await page.locator("#expPop .links a").getAttribute("href"))!);
    globalThis.fetch = async () => new Response(new Uint8Array(body!));
    Object.assign(globalThis, { location: link });
    const shared = (await opened(link.hash.slice(1))) as PageData;
    assert.ok(!("who" in shared));
    assert.ok(
      shared.prompts.some((p) => p.x === "Push ada-lovelace/engines from [redacted host] as Ada Lovelace, in ~…"),
      JSON.stringify(shared.prompts.map((p) => p.x).filter((x) => x.startsWith("Push"))),
    );
    assert.deepEqual(errors, []);
  } finally {
    globalThis.fetch = fetch;
    Reflect.deleteProperty(globalThis, "location");
    await page.close();
    usePage(first);
  }
});

test("an export says nothing of who it is from", async () => {
  const data = JSON.parse(
    fs.readFileSync(path.join(ROOT, "test", "fixture", "expected", "forges", "data.json"), "utf8"),
  ) as PageData;
  Object.assign(data, { built: "2026-11-05T12:00:00+00:00", who: { users: ["Ada Lovelace"], host: "engine" } });
  const first = page;
  usePage(await open(writePage(tmp, JSON.stringify(data), path.join(tmp, "whose.html"))));
  try {
    await page.locator("#expBtn").click();
    const [saved] = await saveExport("saved.html");
    assert.ok(!("who" in saved));
    assert.ok(!JSON.stringify(saved).includes("Lovelace"));
  } finally {
    await page.close();
    usePage(first);
  }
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
  await service();
  await page.locator("#expBtn").click();
  await page.locator("#expLink").click();
  await page.locator("#expPop .links").waitFor();
  const first = page;
  usePage(await open(file));
  try {
    await page.locator("#expBtn").click();
    await page.locator("#expSave").waitFor();
    // Nor does it list those of another page.
    assert.equal(await page.locator("#expLink, #expLinkSaid, #expPop .links").count(), 0);
    assert.deepEqual(errors, []);
  } finally {
    await page.close();
    usePage(first);
  }
});
