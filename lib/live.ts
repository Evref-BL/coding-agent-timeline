// The live page, `coding-agent-timeline live`: what the agents of this
// machine do now, served to a browser on it. It looks at the transcripts, and
// asks the plugins, while a page looks at it, once a second; while none does
// it holds nothing and does nothing. Its page (live/) is sent the state as it
// opens, then its changes. It also serves the timeline of a session, under a
// path of its own, to who follows a link to it.

import fs from "node:fs";
import path from "node:path";
import type http from "node:http";
import { setTimeout as wait } from "node:timers/promises";
import { loadConfig, loadPlugins, ensureTemplate } from "./build.ts";
import { parseRef } from "./access.ts";
import { growingHosts } from "./discovery.ts";
import { cacheDir } from "./forge-cache.ts";
import type { Word } from "./now.ts";
import { timelineApp, timelineFile } from "./page-server.ts";
import type { TimelineApp } from "./page-server.ts";
import { Asking, Recorder, Transcripts } from "./present.ts";
import { Looking, isKey, keyGiven, listen, newKey, send } from "./serve.ts";
import type { Served } from "./serve.ts";
import type { Plugin } from "./types.ts";

export interface LiveOptions {
  /** The plugins built in; config.json's, where none is given. */
  plugins?: readonly string[];
  /** Plugins that are no module of this package's, asked as well: a test's. */
  beside?: readonly Plugin[];
  cwd?: string;
  /** 0 for any free port. */
  port?: number;
  /** The key its address holds; one kept between two runs unless given. */
  key?: string;
  /** How often it looks, in milliseconds. */
  every?: number;
  /** How long it goes on once no page looks, in milliseconds. */
  linger?: number;
  /** The time, in seconds since 1970: a picture's, which is always the same. */
  now?: () => number;
}

/** The port it is served on, unless another is asked for: the same each time,
 * so that a page left open finds the server started again. */
export const PORT = 4342;
/** The most a page waits, as it opens, for what the plugins tell, in
 * milliseconds: what comes later is an event, as all that follows. */
const FIRST = 300;
/** How often a page hears of the server at least, in seconds. */
const WORD = 10;
/** How long a session's timeline is kept for once no page looks at it, in
 * milliseconds. */
const TIMELINE_KEPT = 2 * 60_000;

const DIST = new URL(import.meta.url.endsWith(".ts") ? "../dist/" : "../", import.meta.url);
const SHELL = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Agents at work</title>
<link rel="stylesheet" href="live.css">
</head>
<body>
<main id="live"></main>
<script type="module" src="live.js"></script>
</body>
</html>
`;

/** The key of the live page's address, kept in the cache folder where only
 * its user reads it: a page left open is let in again after the server was
 * started again. */
function keptKey(): string {
  const file = path.join(cacheDir(), "live.key");
  try {
    const key = fs.readFileSync(file, "utf8").trim();
    if (/^[\w-]{20,}$/.test(key)) return key;
  } catch {
    // None yet.
  }
  const key = newKey();
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, key + "\n", { mode: 0o600 });
  } catch {
    // It cannot be kept: this run's alone.
  }
  return key;
}

/** Serves the live page, and answers its address once it listens. */
export async function serveLive(o: LiveOptions = {}): Promise<Served> {
  await ensureTemplate();
  const named = o.plugins?.length
    ? await loadPlugins([...o.plugins], "--plugin")
    : await loadPlugins(loadConfig(o.cwd ?? process.cwd()).plugins ?? []);
  const plugins = [...named, ...(o.beside ?? [])];
  const files: Record<string, readonly [type: string, body: string | Buffer]> = {
    "": ["text/html", SHELL],
    "live.js": ["text/javascript", fs.readFileSync(new URL("live.js", DIST))],
    "live.css": ["text/css", fs.readFileSync(new URL("live.css", DIST))],
  };
  const key = o.key ?? keptKey();
  const pages = new Looking();
  const every = o.every ?? 1000,
    now = o.now ?? (() => Date.now() / 1000);
  // What is followed, while a page looks and a while after.
  let following: { recorder: Recorder; transcripts: Transcripts; asking: Asking; ready: Promise<unknown> } | null =
      null,
    timer: NodeJS.Timeout | null = null,
    left = 0,
    spoke = 0,
    closed = false;

  const say = (word: Omit<Word, "at">, page?: http.ServerResponse) => {
    if (!page) spoke = Date.now();
    pages.tell(JSON.stringify({ at: now(), ...word } satisfies Word), page);
  };
  const failed = (e: unknown) => {
    process.stderr.write(`live: ${e instanceof Error ? (e.stack ?? e.message) : String(e)}\n`);
  };
  /** Tells the pages what a recorder heard, at once: what is not told yet is
   * never in the state that a page opens on. */
  const tell = (recorder: Recorder) => {
    const events = recorder.take();
    if (events.length && following?.recorder === recorder) say({ events });
  };
  /** Looks again and again, until no page has looked for a while; then what
   * was followed is let go. Answers once the plugins have too, which the next
   * look does not wait for. */
  const round = (): Promise<void> => {
    const from = Date.now(),
      { recorder, transcripts, asking } = following!;
    let asked = Promise.resolve();
    try {
      transcripts.look(now());
      asked = asking.ask(now, () => tell(recorder)).catch(failed);
    } catch (e) {
      failed(e);
    }
    tell(recorder);
    if (Date.now() - spoke > WORD * 1000) say({});
    if (pages.size) left = Date.now();
    if (closed || Date.now() - left > (o.linger ?? 30_000)) {
      following = null;
      timer = null;
      return asked;
    }
    // No more than half of the time is spent looking.
    const took = Date.now() - from;
    timer = setTimeout(() => void round(), Math.max(every - took, took));
    return asked;
  };
  const open = async (request: http.IncomingMessage, response: http.ServerResponse) => {
    left = Date.now();
    if (!following) {
      const recorder = new Recorder(plugins);
      following = {
        recorder,
        transcripts: new Transcripts(recorder),
        asking: new Asking(recorder, plugins),
        ready: Promise.resolve(),
      };
      following.ready = Promise.race([round(), wait(FIRST, undefined, { ref: false })]);
    }
    const { recorder, ready } = following;
    // What is written so far is the state the page opens on.
    await ready;
    if (closed || response.destroyed) return;
    pages.add(request, response, () => (left = Date.now()));
    say({ now: recorder.now, hosts: growingHosts() }, response);
  };

  // The timelines of the sessions asked for, by their references.
  const timelines = new Map<string, { app: Promise<TimelineApp>; asked: number }>();
  let sweep: NodeJS.Timeout | null = null;
  const timeline = (ref: string): Promise<TimelineApp> => {
    let t = timelines.get(ref);
    if (!t) {
      const app = timelineApp({ session: ref, plugins: o.plugins, cwd: o.cwd }, key);
      timelines.set(ref, (t = { app, asked: 0 }));
      app.catch(() => timelines.delete(ref));
    }
    t.asked = Date.now();
    sweep ??= setInterval(() => void sweepTimelines(), 30_000);
    return t.app;
  };
  const sweepTimelines = async () => {
    for (const [ref, t] of timelines) {
      const app = await t.app.catch(() => null);
      if (app?.looking()) t.asked = Date.now();
      if (Date.now() - t.asked < TIMELINE_KEPT) continue;
      timelines.delete(ref);
      await app?.close();
    }
    if (timelines.size || !sweep) return;
    clearInterval(sweep);
    sweep = null;
  };

  const server = await listen((request, response, url) => {
    const at = url.pathname.slice(1);
    if (Object.hasOwn(files, at)) return send(response, 200, ...files[at]);
    const of = /^timeline\/([^/]+)\/(.*)$/.exec(at),
      ref = of && sessionOf(of[1]),
      file = of && timelineFile(of[2]);
    if (ref !== null && file) return send(response, 200, ...file);
    if (at !== "events" && !(ref !== null && (of![2] === "events" || of![2] === "data")))
      return send(response, 404, "text/plain", "Not found");
    if (!isKey(keyGiven(request, url), key))
      return send(response, 403, "text/plain", "Open the address that the command printed.");
    if (ref === null) return void open(request, response);
    timeline(ref).then(
      (app) => app.handle(request, response, url, of![2]),
      (e: unknown) => send(response, 500, "text/plain", e instanceof Error ? e.message : String(e)),
    );
  }, o.port ?? PORT);
  return {
    url: `${server.origin}/#key=${key}`,
    close: async () => {
      closed = true;
      if (timer) clearTimeout(timer);
      if (sweep) clearInterval(sweep);
      following = null;
      pages.end();
      for (const t of timelines.values()) await (await t.app.catch(() => null))?.close();
      await server.close();
    },
  };
}

/** The session a path names, by its reference; null for none. */
function sessionOf(text: string): string | null {
  try {
    const ref = decodeURIComponent(text);
    return parseRef(ref).rest.length ? null : ref;
  } catch {
    return null;
  }
}
