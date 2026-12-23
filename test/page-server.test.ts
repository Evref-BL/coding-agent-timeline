// The server of the timeline that follows: what it answers, to whom, and the data it builds
// again as the sessions' files grow, with what plugins tell now.
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import type { PageData } from "../lib/data.ts";
import { dataNow } from "../lib/page-build.ts";
import { listen as serve } from "../lib/serve.ts";
import { followPage, timelineApp, watchTree, withNow, type FollowAnswer } from "../lib/page-server.ts";

const now = Math.floor(Date.now() / 1000);
const line = (o: object) => JSON.stringify(o) + "\n";
const session = (id: string, at: number) => [
  line({
    type: "session",
    contract: "1.0",
    producer: { name: "test" },
    host: "claude",
    id,
    project: "shop",
    covers: ["message", "call", "result"],
  }),
  line({ type: "message", t: at, role: "user", text: "Fix the price list" }),
  line({ type: "call", t: at + 4, id: `${id}-c1`, name: "shell", input: { command: "npm test" } }),
  line({ type: "result", t: at + 9, call: `${id}-c1`, outcome: "ok" }),
];

/** The versions the server tells of, as they come. */
function listen(url: string): { next: (past: number) => Promise<number>; close: () => void } {
  let latest = -1;
  const waiting: (() => void)[] = [];
  const request = http.get(url, (response) => {
    response.setEncoding("utf8");
    response.on("data", (chunk: string) => {
      for (const [, v] of chunk.matchAll(/^data: (\d+)$/gm)) latest = Number(v);
      waiting.splice(0).forEach((wake) => wake());
    });
  });
  request.on("error", () => {});
  return {
    next: (past) =>
      new Promise((done, fail) => {
        const timer = setTimeout(() => fail(new Error(`no version after ${past}`)), 30_000);
        const check = () => {
          if (latest > past) {
            clearTimeout(timer);
            done(latest);
          } else waiting.push(check);
        };
        check();
      }),
    close: () => request.destroy(),
  };
}

test("the timeline that follows answers its data only to who has its key, and builds again as a session grows", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cat-follow-"));
  const file = path.join(dir, "s1.jsonl");
  fs.writeFileSync(file, session("s1", now - 600).join(""));
  const served = await followPage({ records: dir, since: now - 3600, port: 0, github: false, settle: 20, gap: 0 });
  const base = new URL(served.url).origin;
  const key = new URL(served.url).hash.replace("#key=", "");
  const data = async (given = key) => {
    const response = await fetch(`${base}/data`, { headers: { authorization: `Bearer ${given}` } });
    return response.ok ? ((await response.json()) as FollowAnswer) : response.status;
  };
  try {
    // The page and its scripts are for anyone; what the sessions hold is not.
    for (const at of ["/", "/follow.js", "/viewer.js", "/browser/data.js"])
      assert.equal((await fetch(base + at)).status, 200, at);
    assert.equal(await data("wrong"), 403);
    assert.equal((await fetch(`${base}/data`)).status, 403);
    assert.equal((await fetch(`${base}/events?key=wrong`)).status, 403);
    assert.equal((await fetch(`${base}/`, { method: "POST" })).status, 405);
    assert.match((await fetch(`${base}/`)).headers.get("content-security-policy")!, /default-src 'none'/);

    const events = listen(`${base}/events?key=${key}`);
    try {
      // The server builds as it starts.
      let version = await events.next(0);
      let got = (await data()) as FollowAnswer;
      assert.equal(got.version, version);
      assert.deepEqual(got.data?.callIds, ["s1-c1"]);
      // Not a view of a time gone: the page reaches the present.
      assert.equal(got.data?.span, undefined);

      // A call the session makes, and a session that starts.
      fs.appendFileSync(
        file,
        line({ type: "call", t: now - 60, id: "s1-c2", name: "shell", input: { command: "ls" } }),
      );
      fs.writeFileSync(path.join(dir, "s2.jsonl"), session("s2", now - 30).join(""));
      for (;;) {
        version = await events.next(version);
        got = (await data()) as FollowAnswer;
        if (got.data?.sessions.length === 2 && got.data.callIds?.includes("s1-c2")) break;
      }
      assert.equal(got.problem, null);
    } finally {
      events.close();
    }
  } finally {
    await served.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("the timeline that follows shows first the sessions at work, built before a page opens, then the others", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cat-follow-"));
  // A session of 50 minutes ago, done since, and one at work.
  fs.writeFileSync(path.join(dir, "done.jsonl"), session("done", now - 3000).join(""));
  fs.writeFileSync(path.join(dir, "work.jsonl"), session("work", now - 60).join(""));
  const served = await followPage({ records: dir, since: now - 3600, port: 0, github: false, settle: 20, gap: 0 });
  const { origin, hash } = new URL(served.url);
  const key = hash.replace("#key=", "");
  const data = async () =>
    (await (await fetch(`${origin}/data`, { headers: { authorization: `Bearer ${key}` } })).json()) as FollowAnswer;
  try {
    // The first build asks for the sessions changed lately: the one at work.
    const ask = { since: now - 3600, until: now, github: false, plugins: [], records: dir, cwd: dir };
    const first = JSON.parse((await dataNow({ ...ask, changed: now - 600 }, () => null))!) as PageData;
    assert.deepEqual(
      first.sessions.map((s) => s.uid ?? s.id),
      ["work"],
    );
    // No page has opened yet. The whole window comes second; the first version
    // may come and go between two looks, and holds the session at work alone.
    let got = await data();
    for (let i = 0; i < 300 && !got.whole; i++) {
      if (got.data)
        assert.deepEqual(
          got.data.sessions.map((s) => s.uid ?? s.id),
          ["work"],
        );
      await new Promise((done) => setTimeout(done, 20));
      got = await data();
    }
    assert.equal(got.whole, true);
    assert.equal(got.version, 2);
    assert.deepEqual(got.data?.sessions.map((s) => s.uid ?? s.id).sort(), ["done", "work"]);
  } finally {
    await served.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("the timeline that follows builds the window again when a page opens, where its build failed", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cat-follow-"));
  // A folder of no session the timeline can read: each build fails.
  fs.writeFileSync(path.join(dir, "s1.jsonl"), "not a record\n");
  const served = await followPage({ records: dir, since: now - 3600, port: 0, github: false, settle: 20, gap: 0 });
  const { origin, hash } = new URL(served.url);
  const key = hash.replace("#key=", "");
  const data = async () =>
    (await (await fetch(`${origin}/data`, { headers: { authorization: `Bearer ${key}` } })).json()) as FollowAnswer;
  try {
    let got = await data();
    for (let i = 0; i < 300 && got.version < 2; i++) {
      await new Promise((done) => setTimeout(done, 20));
      got = await data();
    }
    assert.equal(got.whole, false);
    assert.match(got.problem!, /no session/);
    // Mended while no page looks: nothing is built until one does.
    fs.writeFileSync(path.join(dir, "s1.jsonl"), session("s1", now - 60).join(""));
    await new Promise((done) => setTimeout(done, 300));
    assert.equal((await data()).version, got.version);
    const events = listen(`${origin}/events?key=${key}`);
    try {
      for (let version = got.version; !got.whole;) {
        version = await events.next(version);
        got = await data();
      }
      assert.equal(got.problem, null);
      assert.deepEqual(got.data?.callIds, ["s1-c1"]);
    } finally {
      events.close();
    }
  } finally {
    await served.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("the timeline of one session holds all of it, and is served under a path of its own", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cat-follow-"));
  // One of a week ago, longer than a page of the last day goes back.
  fs.writeFileSync(path.join(dir, "old.jsonl"), session("old", now - 7 * 86400).join(""));
  fs.writeFileSync(path.join(dir, "s1.jsonl"), session("s1", now - 60).join(""));
  const app = await timelineApp({ records: dir, session: "claude:old", github: false, settle: 20, gap: 0 }, "k");
  const under = "/timeline/claude:old/";
  const server = await serve((request, response, url) => {
    app.handle(request, response, url, url.pathname.slice(under.length));
  }, 0);
  const at = (what: string, key = "k") =>
    fetch(server.origin + under + what, { headers: { authorization: `Bearer ${key}` } });
  try {
    for (const what of ["", "follow.css", "follow.js", "viewer.js", "browser/data.js"])
      assert.equal((await at(what, "")).status, 200, what);
    assert.equal((await at("data", "wrong")).status, 403);
    let got = (await (await at("data")).json()) as FollowAnswer;
    for (let i = 0; i < 300 && !got.whole; i++) {
      await new Promise((done) => setTimeout(done, 20));
      got = (await (await at("data")).json()) as FollowAnswer;
    }
    assert.equal(got.problem, null);
    assert.equal(got.since, null);
    assert.equal(got.session, "claude:old");
    assert.deepEqual(got.data?.callIds, ["old-c1"]);
  } finally {
    await app.close();
    await server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("a server answers only at its own address", async () => {
  const server = await serve((_, response) => void response.end("yes"), 0);
  const ask = (host: string) =>
    new Promise<number>((done, fail) => {
      const { port } = new URL(server.origin);
      http
        .get({ host: "127.0.0.1", port, headers: { host: host.replace("PORT", port) } }, (r) => {
          r.resume();
          done(r.statusCode!);
        })
        .on("error", fail);
    });
  try {
    assert.equal(await ask("127.0.0.1:PORT"), 200);
    assert.equal(await ask("localhost:PORT"), 200);
    assert.equal(await ask("example.org:PORT"), 403);
  } finally {
    await server.close();
  }
});

test("sessions that hold no prompt or call yet are no session to show", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cat-follow-"));
  fs.writeFileSync(path.join(dir, "new.jsonl"), session("new", now - 60)[0]);
  try {
    const ask = { since: now - 3600, until: now, github: false, plugins: [], records: dir, cwd: dir };
    assert.equal(await dataNow({ ...ask, changed: now - 600 }, () => null), null);
    assert.equal(await dataNow(ask, () => null), null);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("the timeline that follows says when there is no session yet", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cat-follow-"));
  // A session of yesterday.
  fs.writeFileSync(path.join(dir, "old.jsonl"), session("old", now - 86400).join(""));
  const served = await followPage({ records: dir, since: now - 3600, port: 0, github: false, settle: 20, gap: 0 });
  const { origin, hash } = new URL(served.url);
  const key = hash.replace("#key=", "");
  const events = listen(`${origin}/events?key=${key}`);
  try {
    let got: FollowAnswer;
    for (let version = 0; ;) {
      version = await events.next(version);
      got = (await (
        await fetch(`${origin}/data`, { headers: { authorization: `Bearer ${key}` } })
      ).json()) as FollowAnswer;
      if (got.whole) break;
    }
    assert.equal(got.data, null);
    assert.equal(got.problem, null);
  } finally {
    events.close();
    await served.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

/** Data of two sessions of two projects, and Pharo images as the build gives them. */
function imaged(): PageData {
  return {
    t0: 1000,
    projects: ["shop", "lab"],
    sessions: [
      { id: "aaaaaaaa", uid: "aaaaaaaa-1111", p: 0 },
      { id: "bbbbbbbb", p: 1 },
    ],
    plugins: {
      pharo: {
        resources: [
          {
            key: "images",
            items: [
              { n: "dev", p: 0, c: 0, d: null, l: 50, r: [[10, 50, 1]] },
              { n: "probe", p: 1, c: 0, d: null, l: 40, r: [[20, 40, 1]] },
            ],
          },
        ],
      },
    },
  } as unknown as PageData;
}

test("what a plugin tells now runs an image to now, stops it, or adds it where its session works", () => {
  const data = imaged();
  const items = (d: PageData) => d.plugins!.pharo.resources[0].items;
  const got = withNow(
    data,
    {
      pharo: {
        images: [
          { name: "dev", key: "shop-dev", running: true, sessions: ["aaaaaaaa-1111"] },
          { name: "probe", running: false, until: 1070, sessions: ["bbbbbbbb-2222"] },
          { name: "new", running: true, since: 1090, sessions: ["bbbbbbbb-2222"] },
          // Another project's image of the same name.
          { name: "dev", key: "lab-dev", running: true, since: 1095, sessions: ["bbbbbbbb-2222"] },
          // One of a project no session of the data worked in, of the same name too.
          { name: "dev", key: "far-dev", running: false, until: 1060, sessions: ["cccccccc-3333"] },
          { name: "stranger", running: true, sessions: ["cccccccc-3333"] },
          { name: "idle", running: false, sessions: ["aaaaaaaa-1111"] },
        ],
      },
    },
    1100,
  );
  assert.deepEqual(items(got), [
    // Still running: to now.
    { n: "dev", p: 0, c: 0, d: null, l: 100, r: [[10, 100, 1]] },
    // Stopped since: its run ends when it was last seen running.
    { n: "probe", p: 1, c: 0, d: null, l: 70, r: [[20, 70]] },
    // Not in the data yet: in its session's project, from when it was seen running.
    { n: "new", p: 1, c: 90, d: null, l: 100, r: [[90, 100, 1]] },
    { n: "dev", p: 1, c: 95, d: null, l: 100, r: [[95, 100, 1]] },
  ]);
  // The data built stays as it was, for the next.
  assert.deepEqual(items(data)[0].r, [[10, 50, 1]]);
  // Nothing told, nothing changed.
  assert.equal(withNow(data, {}, 1100), data);
});

test("a folder watched tells of the transcripts written in it, in folders made since too", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cat-watch-"));
  let changes = 0;
  const failures: unknown[] = [];
  const watched = watchTree(
    dir,
    () => changes++,
    (e) => failures.push(e),
  );
  const after = async (write: () => void) => {
    const was = changes;
    write();
    // The system tells of a change when it can: later on a busy machine.
    for (let i = 0; i < 500 && changes === was; i++) await new Promise((done) => setTimeout(done, 20));
    return changes > was;
  };
  try {
    assert.ok(await after(() => fs.writeFileSync(path.join(dir, "a.jsonl"), "{}\n")));
    const sub = path.join(dir, "project", "session", "subagents");
    fs.mkdirSync(sub, { recursive: true });
    // The folder is watched once its parent has told of it.
    await new Promise((done) => setTimeout(done, 200));
    assert.ok(await after(() => fs.writeFileSync(path.join(sub, "agent.jsonl"), "{}\n")));
    assert.deepEqual(failures, []);
  } finally {
    watched.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
