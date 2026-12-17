// Sharing by a link: what a page or a tool sends, what the link opens, and the
// links a page remembers. The service has its own tests, in share/test/.
import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { isDeepStrictEqual } from "node:util";
import { linksIn, mostBytes, opened, serviceAt, share, stopSharing, type NamedLink } from "../browser/share.ts";
import { blanked } from "../lib/blanked.ts";
import { readData } from "../lib/data.ts";
import { blankedWhole, redactor } from "../lib/redact.ts";
import { keptName } from "../lib/share-rules.ts";
import { generate } from "../scripts/probe/generate.ts";

const SERVICE = "https://shares.example.org";

/** A service in place of the real one, and the page it serves. */
function service(t: TestContext, refuses?: () => Response) {
  const kept = new Map<string, { body: ArrayBuffer; stop: string }>();
  const asked: { method: string; url: string }[] = [];
  t.mock.method(globalThis, "fetch", async (url: string, { method = "GET", headers, body }: RequestInit = {}) => {
    asked.push({ method, url });
    const name = url.split("/").at(-1)!,
      stop = new Headers(headers).get("authorization") ?? "";
    if (refuses) return refuses();
    const text = { "content-type": "text/plain; charset=utf-8" };
    if (method === "PUT") {
      kept.set(name, { body: await new Response(body).arrayBuffer(), stop });
      return Response.json({ until: Date.now() + 1000 }, { status: 201 });
    }
    const found = kept.get(name);
    if (!found) return new Response("It is not shared.\n", { status: 404, headers: text });
    if (method === "GET") return new Response(found.body);
    if (found.stop !== stop) return new Response("Only who shared it can stop it.\n", { status: 403, headers: text });
    kept.delete(name);
    return new Response(null, { status: 204 });
  });
  const before = Object.getOwnPropertyDescriptor(globalThis, "location");
  Object.defineProperty(globalThis, "location", { value: new URL(SERVICE), configurable: true });
  t.after(() => {
    if (before) Object.defineProperty(globalThis, "location", before);
    else Reflect.deleteProperty(globalThis, "location");
  });
  return { kept, asked };
}

const secretOf = (link: string) => link.split("#")[1];

test("what is shared is opened by its link, and the service is told neither", async (t) => {
  const { kept, asked } = service(t);
  const content = { title: "Prix « été »", calls: [1, 2, 3] };
  const { link, stop } = await share(SERVICE, content);
  assert.match(link, /^https:\/\/shares\.example\.org\/#[A-Za-z0-9]{16}$/);
  assert.deepEqual(await opened(secretOf(link)), content);
  const [[name, { body, stop: given }]] = kept;
  assert.match(name, keptName);
  assert.equal(given, `Bearer ${stop}`);
  assert.ok(asked.every(({ url }) => !url.includes(secretOf(link))));
  assert.ok(!Buffer.from(body).includes("calls"));
  const again = await share(SERVICE, content);
  assert.notEqual(again.link, link);
  assert.match((await share(`${SERVICE}/`, content)).link, /^https:\/\/shares\.example\.org\/#/);
  await assert.rejects(share("http://shares.example.org", content), /is not a service's address/);
  assert.notDeepEqual(body, [...kept.values()][1].body);
});

test("a link is stopped by who shared it", async (t) => {
  const { kept } = service(t);
  const { link, stop } = await share(SERVICE, "something");
  await assert.rejects(stopSharing({ link, stop: "another" }), /Only who shared it can stop it/);
  await stopSharing({ link, stop });
  assert.equal(kept.size, 0);
  await assert.rejects(opened(secretOf(link)), /It is not shared/);
  // It may have ended, or been stopped from another page.
  await stopSharing({ link, stop });
});

test("a link that is not whole, or opens what was damaged, says so", async (t) => {
  const { kept } = service(t);
  const { link } = await share(SERVICE, "something");
  const secret = secretOf(link);
  for (const part of ["", secret.slice(1), `${secret}a`, `${secret.slice(1)}é`])
    await assert.rejects(opened(part), /not whole/);
  const [[name, { body, stop }]] = kept;
  const changed = (at: number) => {
    const bytes = new Uint8Array(body.slice(0));
    bytes[at] ^= 2;
    kept.set(name, { body: bytes.buffer, stop });
  };
  changed(20);
  await assert.rejects(opened(secret), /was damaged/);
  changed(0);
  await assert.rejects(opened(secret), /older than what the link opens/);
});

test("a link that unpacks to more than it may is not read", async (t) => {
  service(t);
  const { link } = await share(SERVICE, " ".repeat(1_000_000));
  await assert.rejects(opened(secretOf(link), 1_000_000), /cannot be read/);
  assert.equal(((await opened(secretOf(link), 1_000_002)) as string).length, 1_000_000);
});

test("what is too large is not sent, and what the service answers is said", async (t) => {
  const { asked } = service(t);
  // Letters that compress badly.
  const random = Array.from({ length: 300 }, () =>
    Buffer.from(crypto.getRandomValues(new Uint8Array(45_000))).toString("base64"),
  );
  assert.ok(random.join("").length * 0.75 > mostBytes);
  await assert.rejects(share(SERVICE, random), /too much for a link/);
  assert.equal(asked.length, 0);
});

test("a service that refuses, or is down, says so in words", async (t) => {
  let answer = () => new Response("Wait a minute.\n", { status: 429, headers: { "content-type": "text/plain" } });
  service(t, () => answer());
  await assert.rejects(share(SERVICE, "something"), { message: "Wait a minute." });
  answer = () => new Response("<h1>1027</h1>", { status: 530, headers: { "content-type": "text/html" } });
  await assert.rejects(share(SERVICE, "something"), {
    message: "shares.example.org cannot answer now (530). Try again later.",
  });
  answer = () => {
    throw new TypeError("Failed to fetch");
  };
  await assert.rejects(share(SERVICE, "something"), {
    message: "shares.example.org did not answer. Try again later.",
  });
});

test("what is given up while it is sent is stopped, as it may have been kept", async (t) => {
  const giving = new AbortController();
  const { asked } = service(t, () => {
    giving.abort();
    throw new DOMException("Given up", "AbortError");
  });
  await assert.rejects(share(SERVICE, "something", giving.signal), { name: "AbortError" });
  while (asked.length < 2) await new Promise((resolve) => setTimeout(resolve, 5));
  assert.deepEqual(
    asked.map(({ method }) => method),
    ["PUT", "DELETE"],
  );
  assert.equal(asked[0].url, asked[1].url);
});

test("a service has a safe address, and nothing after it", () => {
  for (const [given, address] of [
    ["https://shares.example.org", "https://shares.example.org"],
    ["https://shares.example.org/", "https://shares.example.org"],
    ["http://127.0.0.1:8787", "http://127.0.0.1:8787"],
    ["http://localhost:8787/", "http://localhost:8787"],
    ["http://shares.example.org", null],
    ["https://shares.example.org/kept", null],
    ["https://shares.example.org/?a", null],
    ["https://ada@shares.example.org", null],
    ["shares.example.org", null],
    ["javascript:alert(1)", null],
  ] as const)
    assert.equal(serviceAt(given), address, given);
});

test("the links are remembered until they are over, and known while the storage is full", () => {
  const link = (title: string, until = Date.now() + 1000): NamedLink => ({
    title,
    until,
    link: `${SERVICE}/#${title}`,
    stop: "stop",
  });
  const titles = (links: { known(): NamedLink[] }) => links.known().map(({ title }) => title);
  let text: string | null = "not a list";
  let full = false;
  const storage = {
    getItem: () => text,
    setItem(_: string, value: string) {
      if (full) throw new Error("QuotaExceededError");
      text = value;
    },
  };
  const links = linksIn(storage, "links"),
    other = linksIn(storage, "links");
  assert.deepEqual(titles(links), []);
  assert.equal(links.keep(link("one")), true);
  assert.equal(other.keep(link("two")), true);
  assert.equal(links.keep(link("over", Date.now() - 1)), true);
  assert.deepEqual(titles(links), ["two", "one"]);
  links.drop(link("one"));
  assert.deepEqual(titles(other), ["two"]);
  full = true;
  assert.equal(links.keep(link("three")), false);
  assert.deepEqual([titles(links), titles(other)], [["three", "two"], ["two"]]);
  links.drop(link("three"));
  assert.deepEqual(titles(links), ["two"]);
});

test("what another page wrote where the links are kept is not taken for one", () => {
  const link = { title: "one", link: `${SERVICE}/#one`, stop: "stop", until: Date.now() + 1000 };
  const wrong = [
    null,
    1,
    {},
    { ...link, link: "one" },
    { ...link, link: "javascript:alert(1)" },
    { ...link, title: {} },
  ];
  const links = linksIn({ getItem: () => JSON.stringify([...wrong, link]), setItem() {} }, "links");
  assert.deepEqual(links.known(), [link]);
});

test("the page blanks what it shares as a report is", () => {
  const token = "ghp_" + "aB3".repeat(12);
  const who = { home: "/Users/ada", users: ["ada"], host: "engine" };
  const given = generate({ sessions: 4, seed: 7 });
  given.prompts[0].x = `ada put ${token} in /Users/ada/shop, ask ada@example.org`;
  given.sessions[0].title = "The shop of ada";
  // Compared as data: the order of the fields says nothing.
  assert.ok(
    isDeepStrictEqual(blankedWhole(given, redactor(who)), blanked(given, redactor(who))),
    "the page and the report command blank the same",
  );
  const text = JSON.stringify(blankedWhole(given, redactor(who)));
  for (const hidden of [token, "/Users/ada", "ada@example.org", "shop of ada"]) assert.ok(!text.includes(hidden));
});

test("the page blanks a project named after a home folder in its lanes too", () => {
  const given = generate({ sessions: 4, seed: 7 });
  given.projects[0] = "bob";
  given.prompts[0].x = "Look in /Users/bob/lab";
  const lane = (project: string) => `x:images/${project}/lab-dev`;
  given.init = {
    order: { images: [lane("bob"), lane("shop")] },
    heights: { [lane("bob")]: 2 },
    colors: { [lane("bob")]: "red" },
    soloSafe: [lane("bob")],
    markers: [{ t: 1, n: "here", at: { i: "images/bob/lab-dev" } }],
  };
  const { projects, init } = blankedWhole(given, redactor({}));
  const hidden = lane("[redacted user]");
  assert.equal(projects[0], "[redacted user]");
  assert.deepEqual(init, {
    order: { images: [hidden, lane("shop")] },
    heights: { [hidden]: 2 },
    colors: { [hidden]: "red" },
    soloSafe: [hidden],
    markers: [{ t: 1, n: "here", at: { i: hidden.slice(2) } }],
  });
});

test("a name that is a word of the data leaves what the page shares readable", () => {
  const data = generate({ sessions: 60, seed: 1, days: 3 });
  const words = new Set([
    ...data.prs.flatMap((p) => [p.st, p.by ?? "time"]),
    ...data.commits.map((c) => c[7] ?? "hash"),
    ...data.sessions.map((s) => s.host ?? "codex"),
    ...Object.values(data.plugins).flatMap((p) => p.resources.map((r) => r.key)),
    "docs",
    "pricing",
    "api",
  ]);
  for (const word of words) {
    const out = blankedWhole(data, redactor({ users: [word.toLowerCase()] }));
    assert.deepEqual([readData(out).problems, readData(out).warnings], [undefined, undefined], word);
  }
});
