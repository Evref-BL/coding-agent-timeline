/** The service as Cloudflare runs it, on this machine, and its page in a browser. */
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { chromium, type Browser, type Page } from "@playwright/test";
import { createTestHarness } from "wrangler";
import { share } from "../../browser/share.ts";
import { writePage } from "../../lib/build.ts";
import type { PageData } from "../../lib/data.ts";
import { daysKept, mostBytes } from "../../lib/share-rules.ts";
import old from "./shared-1.json" with { type: "json" };

const root = fileURLToPath(new URL("..", import.meta.url));
// Who runs the service chooses it: of another length than what stops one link.
const operator = "secret-of.their/own+";
const config = configWith(`"vars": { "OPERATOR": "${operator}" }, "main"`);
const service = createTestHarness({ root, workers: [{ configPath: config }] });
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "timeline-share-"));
let site: string;
let browser: Browser;
before(async () => {
  site = (await service.listen()).url.origin;
  browser = await chromium.launch();
});
after(async () => {
  await browser?.close();
  await service.close();
  fs.rmSync(config);
  fs.rmSync(tmp, { recursive: true, force: true });
});

/** The service's configuration with something else in place of `"main"`, beside its own as it names files from there. */
function configWith(main: string): string {
  const file = path.join(root, `test-${process.pid}-${main.length}.jsonc`);
  fs.writeFileSync(file, fs.readFileSync(path.join(root, "wrangler.jsonc"), "utf8").replace('"main"', main));
  return file;
}

const stop = "s".repeat(32);
const something = Buffer.from("something");
let names = 0;
const newName = () => (++names).toString(16).padStart(32, "0");

/** Asks the service. Each test shares from an address of its own, as each may share so much. */
function ask(name: string, method = "GET", { by = stop, body = something, from = name.slice(-4), origin = "" } = {}) {
  return fetch(`${site}/kept/${name}`, {
    method,
    headers: { "cf-connecting-ip": from, ...(by && { authorization: `Bearer ${by}` }), ...(origin && { origin }) },
    ...(method === "PUT" ? { body: new Uint8Array(body) } : {}),
  });
}

test("what is shared is kept as it was sent, and nothing else takes its place", async () => {
  const name = newName();
  assert.equal((await ask(name)).status, 404);
  const answer = await ask(name, "PUT");
  assert.equal(answer.status, 201);
  const { until } = (await answer.json()) as { until: number };
  assert.ok(Math.abs(until - Date.now() - daysKept * 24 * 3600 * 1000) < 60_000, String(new Date(until)));
  assert.equal((await ask(name, "PUT", { body: Buffer.from("another"), by: "o".repeat(32) })).status, 409);
  const kept = await ask(name, "GET", { by: "" });
  assert.deepEqual([kept.status, Buffer.from(await kept.arrayBuffer())], [200, something]);
  // Never a page, whatever was sent.
  assert.equal(kept.headers.get("content-type"), "application/octet-stream");
  assert.equal(kept.headers.get("x-content-type-options"), "nosniff");
});

test("what is kept in parts is given whole", async () => {
  for (const size of [1024 * 1024, 1024 * 1024 + 1, mostBytes]) {
    const name = newName();
    const body = Buffer.alloc(size);
    for (let at = 0; at < size; at += 1000) body.writeUInt8((at / 1000) % 251, at);
    assert.equal((await ask(name, "PUT", { body })).status, 201);
    assert.ok(Buffer.from(await (await ask(name)).arrayBuffer()).equals(body), `${size} bytes`);
    assert.equal((await ask(name, "DELETE")).status, 204);
    assert.equal((await ask(name)).status, 404);
  }
});

test("only who shared something can stop it, and then it is gone", async () => {
  const name = newName();
  await ask(name, "PUT");
  assert.equal((await ask(name, "DELETE", { by: "" })).status, 403);
  assert.equal((await ask(name, "DELETE", { by: "o".repeat(32) })).status, 403);
  assert.equal((await ask(name)).status, 200);
  assert.equal((await ask(name, "DELETE")).status, 204);
  assert.equal((await ask(name)).status, 404);
  // Who had the link puts nothing of theirs under it.
  assert.equal((await ask(name, "PUT", { by: "o".repeat(32) })).status, 409);
  assert.equal((await ask(name, "DELETE")).status, 204);
  assert.equal((await ask(newName(), "DELETE")).status, 404);
});

test("who runs the service can stop a link that is reported", async (t) => {
  const { link } = await share(site, shop());
  const run = (by: string) =>
    promisify(execFile)(process.execPath, ["--experimental-strip-types", path.join(root, "remove.ts"), link], {
      env: { ...process.env, OPERATOR: by },
    });
  await assert.rejects(run("o".repeat(32)), /Only who shared it can stop it/);
  await run(operator);
  const tab = await tabOf(t);
  await tab.goto(link);
  await tab.getByRole("alert").getByText("This link opens nothing").waitFor();
});

test("what is not asked as it should, or too much, is refused", async () => {
  const statuses = async (...asked: Promise<Response>[]) => (await Promise.all(asked)).map(({ status }) => status);
  assert.deepEqual(
    await statuses(
      ask(newName(), "PUT", { by: "" }),
      ask(newName(), "PUT", { body: Buffer.alloc(0) }),
      ask(newName(), "PUT", { body: Buffer.alloc(mostBytes + 1) }),
      ask(newName(), "POST"),
      ask("page.html", "PUT"),
      ask(`${newName()}/more`, "PUT"),
    ),
    [401, 411, 413, 405, 404, 404],
  );
});

test("an address shares so much in a minute", async () => {
  // The minutes are the clock's, so a burst may fall across two: twice the
  // limit and one more fill one of them wherever the minute turns.
  const limit = Number(/"limit":\s*(\d+)/.exec(fs.readFileSync(path.join(root, "wrangler.jsonc"), "utf8"))![1]);
  const beyond = 2 * limit + 1;
  const statusesOf = async (count: number, sent: (n: number) => Parameters<typeof ask>[2]) => {
    const statuses = [];
    for (let n = 0; n < count; n++) statuses.push((await ask(newName(), "PUT", sent(n))).status);
    return statuses;
  };
  const many = await statusesOf(beyond, () => ({ from: "many" }));
  assert.ok(many.includes(429), String(many));
  assert.equal((await ask(newName(), "PUT", { from: "another" })).status, 201);
  // What is large counts for as many as its parts.
  const large = await statusesOf(5, () => ({ from: "large", body: Buffer.alloc(mostBytes) }));
  assert.ok(large.includes(429), String(large));
  // Who has an IPv6 address has all those that start as it does.
  const ours = await statusesOf(beyond, (n) => ({ from: n % 2 === 0 ? `2001:db8::${n}` : `2001:db8:0:0:${n}::1` }));
  assert.ok(ours.includes(429), String(ours));
  assert.equal((await ask(newName(), "PUT", { from: "2001:db8:0:1::1" })).status, 201);
});

test("no site but a page on one's own machine shares from a browser", async () => {
  const allowed = async (origin: string, method: string) =>
    (await ask(newName(), method, { origin })).headers.get("access-control-allow-origin");
  for (const method of ["OPTIONS", "PUT", "DELETE"]) {
    // A page opened from a file says "null".
    for (const own of ["http://127.0.0.1:4350", "http://localhost", "null"])
      assert.equal(await allowed(own, method), own);
    for (const other of ["https://example.org", "https://127.0.0.1.example.org", "file"])
      assert.equal(await allowed(other, method), null, other);
  }
});

test("a link opens nothing once its time is over, and what it opened is then deleted, even when that fails once", async (t) => {
  const config = configWith('"main": "test/brief.ts", "//"');
  const brief = createTestHarness({ root, workers: [{ configPath: config }] });
  t.after(async () => {
    await brief.close();
    fs.rmSync(config);
  });
  const address = `${(await brief.listen()).url.origin}/kept/${newName()}`;
  const kept = await fetch(address, { method: "PUT", headers: { authorization: `Bearer ${stop}` }, body: "something" });
  assert.equal(kept.status, 201);
  assert.equal((await fetch(address)).status, 200);
  // Who did not share it is refused until nothing is left to stop.
  const other = { authorization: `Bearer ${"o".repeat(32)}` };
  const stopped = async () => (await fetch(address, { method: "DELETE", headers: other })).status;
  const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
  while ((await fetch(address)).status === 200) await wait(50);
  assert.equal(await stopped(), 403, "not given before it is deleted");
  while ((await stopped()) !== 404) await wait(100);
  // Who had the link puts nothing of theirs under it.
  assert.equal((await fetch(address, { method: "PUT", headers: other, body: "another" })).status, 409);
});

const errors: string[] = [];

async function tabOf(
  t: { after(over: () => Promise<void>): void },
  permissions = ["clipboard-read", "clipboard-write"],
): Promise<Page> {
  const context = await browser.newContext({ timezoneId: "UTC", locale: "en-GB", permissions });
  t.after(() => context.close());
  const tab = await context.newPage();
  tab.on("pageerror", (error) => errors.push(String(error)));
  return tab;
}

/** The data of the tests' made-up machine. */
function shop(): PageData {
  const file = new URL("../../test/fixture/expected/forges/data.json", import.meta.url);
  const data = JSON.parse(fs.readFileSync(file, "utf8")) as PageData;
  data.built = "2026-11-05T12:00:00+00:00";
  return data;
}

/** Shows the whole timeline: it opens on this week, and what it holds here is older. */
const all = (tab: Page) => tab.locator("#presets button", { hasText: "All" }).click();

/** The counts of what is in view. */
const countsOf = (tab: Page) => tab.locator("#stats").first().innerText();

test("a timeline opened from a file is shared, and opened by its link until it is stopped", async (t) => {
  const key = `ghp_${"aB3".repeat(12)}`;
  const data = shop();
  data.who = { home: "/home/ada", users: ["ada", "Ada Lovelace"], host: "engine" };
  data.prompts[0].x = `Ada Lovelace put ${key} in /home/ada/shop`;
  const file = writePage(tmp, JSON.stringify(data), undefined, undefined, site);
  const tab = await tabOf(t);
  const sent: { address: string; body: Buffer | null }[] = [];
  tab.on("request", (request) => {
    // The browser asks first whether it may, which tells nothing.
    if (request.url().startsWith(site) && request.method() !== "OPTIONS")
      sent.push({ address: request.url(), body: request.postDataBuffer() });
  });
  await tab.goto(pathToFileURL(file).href);
  await all(tab);
  // The page is drawn once its first count, the prompts, counts every
  // prompt of the person's.
  const prompts = data.prompts.filter((p) => p.k < 3).length;
  await tab
    .locator("#stats b")
    .first()
    .filter({ hasText: new RegExp(`^${prompts}$`) })
    .waitFor();
  const counts = await countsOf(tab);
  await tab.locator("#expBtn").click();
  assert.equal(sent.length, 0, "nothing is sent before it is asked");
  await tab.locator("#expLink").click();
  await tab.getByText("Copied the link.").waitFor();
  const link = await tab.evaluate(() => navigator.clipboard.readText());
  assert.match(link, /^http:\/\/[^/]+\/#[A-Za-z0-9]{16}$/);
  assert.equal(await tab.locator("#expPop .links a").getAttribute("href"), link);

  // The service is told neither what is shared nor what opens it.
  const secret = link.split("#")[1];
  const [{ address, body }] = sent;
  assert.equal(sent.length, 1);
  assert.ok(body !== null && body.length > 1000);
  assert.ok(!address.includes(secret) && !body.includes(secret) && !body.includes("sessions"));

  const reader = await tabOf(t);
  const requests: string[] = [];
  reader.on("request", (request) => requests.push(new URL(request.url()).origin));
  await reader.goto(link);
  await reader.locator("#tl").waitFor();
  assert.equal(await countsOf(reader), counts);
  assert.equal(await reader.locator("#said").innerText(), "");
  // Its own Export saves a page: neither has a link to give.
  await reader.locator("#expBtn").click();
  await reader.locator("#expSave").waitFor();
  assert.equal(await reader.locator("#expLink").count(), 0);
  assert.deepEqual([...new Set(requests.filter((origin) => origin !== "null"))], [site]);

  // Who it is from is blanked, with what is secret.
  await reader.locator("#q").fill("put");
  await reader.getByText("[redacted user] put [redacted secret] in ~/shop").first().waitFor();

  // Another link in the same tab changes only what is after "#".
  const says = async (link: string, text: string) => {
    await reader.goto(link);
    await reader.getByRole("alert").getByText(text).waitFor();
  };
  await says(link.slice(0, -1), "This link is not whole.");
  await says(`${link.slice(0, -1)}${link.endsWith("A") ? "B" : "A"}`, "This link opens nothing");

  await tab.reload();
  await tab.locator("#expBtn").click();
  await tab.locator("#expPop [data-stop]").click();
  await tab.getByText("Nobody can open the link to").waitFor();
  assert.equal(await tab.locator("#expPop .links").count(), 0);
  await says(link, "This link opens nothing");
  assert.deepEqual(errors, []);
});

test("what was shared with the first version still opens", async (t) => {
  // Made once, and kept as it was: what changes here makes the links already shared useless.
  const tab = await tabOf(t);
  let asked = "";
  await tab.route("**/kept/*", (route) => {
    asked = route.request().url();
    return route.fulfill({ contentType: "application/octet-stream", body: Buffer.from(old.content, "base64") });
  });
  await tab.goto(`${site}/#${old.secret}`);
  await tab.locator("#tl").waitFor();
  assert.equal(asked, `${site}/kept/${old.name}`);
  await all(tab);
  await tab.locator("#q").fill("basket");
  await tab.getByText("Fix the basket, then stop").first().waitFor();
});

test("what nobody could have shared from the timeline is said not to open", async (t) => {
  const tab = await tabOf(t);
  for (const content of [{}, "a timeline", { ...shop(), v: 1 }, { ...shop(), sessions: [] }]) {
    const { link } = await share(site, content);
    await tab.goto(link);
    await tab.getByRole("alert").getByText("This page cannot show what the link opens.").waitFor();
  }
});

test("a service that is out of order says so in words", async (t) => {
  const tab = await tabOf(t);
  await tab.route("**/kept/*", (route) => route.fulfill({ status: 530, contentType: "text/html", body: "<h1>1027" }));
  await tab.goto(`${site}/#${old.secret}`);
  await tab.getByRole("alert").getByText("cannot answer now (530). Try again later.").waitFor();
});

test("the service's page says what it is, and runs nothing but its own", async (t) => {
  const tab = await tabOf(t);
  const page = await tab.goto(site);
  await tab.getByText("This page opens the timelines that coding-agent-timeline shares").waitFor();
  assert.match(page?.headers()["content-security-policy"] ?? "", /^default-src 'none'; script-src 'self';/);
  assert.equal(page?.headers()["referrer-policy"], "no-referrer");
  assert.equal((await fetch(`${site}/nothing`)).status, 404);
});
