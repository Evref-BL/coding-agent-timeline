// The timeline that follows, `page --follow`: the page of the sessions in a
// scope, served on this machine and built again as their transcripts grow.
// The page follows the present until the person moves back in time. A plugin
// may tell its resources' state now, which the transcripts tell later or not
// at all: the page holds that too.
//
// It is served on its own, or by the live page under a path of its own, as
// the timeline of one session.

import fs from "node:fs";
import type http from "node:http";
import path from "node:path";
import { Worker } from "node:worker_threads";
import type { Scope } from "./access.ts";
import { ensureTemplate, loadConfig, loadPlugins } from "./build.ts";
import type { PageData } from "./data.ts";
import { claudeHomesGiven } from "./discovery.ts";
import { READERS } from "./hosts/index.ts";
import type { BuildAnswer, BuildAsk } from "./page-build.ts";
import { Looking, isKey, keyGiven, listen, newKey, send } from "./serve.ts";
import type { Served } from "./serve.ts";
import type { Plugin, ResourcesNow } from "./types.ts";

/** The sessions the page holds, as the scope of an agent's command names
 * them; those of the folder it runs in, where nothing does. */
export type FollowScope = Pick<Scope, "all" | "project" | "session" | "filter">;

export interface FollowOptions extends FollowScope {
  /** From when, in seconds since 1970; unless given, the last 24 hours, as
   * they pass, or of one session all of it. */
  since?: number;
  /** The plugins built in; config.json's, where none is given. */
  plugins?: readonly string[];
  /** Whether it keeps each call's arguments and answer. */
  depth?: boolean;
  /** Whether it asks GitHub about the pull requests. */
  github?: boolean;
  /** The records files read in place of this machine's sessions. */
  records?: string;
  cwd?: string;
  /** 0 for any free port. */
  port?: number;
  key?: string;
  /** How often the plugins are asked their resources now, in milliseconds. */
  every?: number;
  /** How long it waits after a change for others, in milliseconds. */
  settle?: number;
  /** How long it waits at least from one build to the next, in milliseconds. */
  gap?: number;
}

/** What the page is answered: the data's version, the data once there is
 * some, whether it holds every session of the window yet or only those at
 * work, and why the last build failed, if it did. */
export interface FollowAnswer {
  version: number;
  /** From when, in seconds since 1970; null for all of one session. */
  since: number | null;
  /** The session it is the timeline of, by its reference, where it is of one. */
  session: string | null;
  data: PageData | null;
  whole: boolean;
  problem: string | null;
}

/** The port it is served on, unless another is asked for. */
export const PORT = 4343;
const DAY = 86400;
/** The sessions changed this many seconds before the server starts are at
 * work: the page shows them first. */
const AT_WORK = 600;
/** How often a folder that cannot be watched is looked at again, in milliseconds. */
const UNWATCHED = 10_000;
const DIST = new URL(import.meta.url.endsWith(".ts") ? "../dist/" : "../", import.meta.url);
const FILES: Record<string, [file: string, type: string]> = {
  "follow.js": ["follow.js", "text/javascript"],
  "viewer.js": ["viewer.js", "text/javascript"],
  "browser/data.js": ["browser/data.js", "text/javascript"],
};
const SHELL = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Coding agent timeline</title>
<link rel="stylesheet" href="follow.css">
</head>
<body>
<p class="status" id="status" role="status"></p>
<div class="timeline" id="timeline"></div>
<script type="module" src="follow.js"></script>
</body>
</html>
`;
const STYLE = `html, body { height: 100%; margin: 0; }
body { display: flex; flex-direction: column; font: 13px system-ui, sans-serif; background: Canvas; color: CanvasText; color-scheme: light dark; }
/* As tall with its button as without: the timeline under it stays where it is. */
.status { margin: 0; padding: 4px 12px; display: flex; gap: 12px; align-items: center; box-sizing: border-box; min-height: 30px; }
.status:empty { display: none; }
.status button { font: inherit; padding-block: 0; }
.timeline { flex: 1; min-height: 0; }
`;
/** What a timeline served is but for its data, by its path under the
 * timeline's own: its shell, its style and its scripts, which hold nothing of
 * the sessions. Null for any other path. */
export function timelineFile(at: string): readonly [type: string, body: string | Buffer] | null {
  if (at === "") return ["text/html", SHELL];
  if (at === "follow.css") return ["text/css", STYLE];
  if (!Object.hasOwn(FILES, at)) return null;
  const [file, type] = FILES[at];
  return [type, fs.readFileSync(new URL(file, DIST))];
}

/** Serves the timeline of a scope, and answers its address once it listens. */
export async function followPage(o: FollowOptions): Promise<Served> {
  const key = o.key ?? newKey();
  const app = await timelineApp(o, key);
  let server;
  try {
    server = await listen(
      (request, response, url) => app.handle(request, response, url, url.pathname.slice(1)),
      o.port ?? PORT,
    );
  } catch (e) {
    await app.close();
    throw e;
  }
  return {
    url: `${server.origin}/#key=${key}`,
    close: async () => {
      await app.close();
      await server.close();
    },
  };
}

/** A timeline served: what answers a request for `at`, the path under the
 * timeline's own; how many pages look at it; and how to stop it. */
export interface TimelineApp {
  handle(request: http.IncomingMessage, response: http.ServerResponse, url: URL, at: string): void;
  looking(): number;
  close(): Promise<void>;
}

/** The timeline of a scope, for a server to serve to who has `key`. */
export async function timelineApp(o: FollowOptions, key: string): Promise<TimelineApp> {
  await ensureTemplate();
  // Those --plugin names, else those of the folder's config.json, as the page's.
  const plugins = o.plugins?.length
    ? await loadPlugins([...o.plugins], "--plugin")
    : await loadPlugins(loadConfig(o.cwd ?? process.cwd()).plugins ?? []);
  const since = () => o.since ?? (o.session === undefined ? Math.floor(Date.now() / 1000) - DAY : null);
  const builder = thread();
  const pages = new Looking();
  let built: PageData | null = null,
    told: Record<string, ResourcesNow> = {},
    asked = "",
    answer: FollowAnswer = {
      version: 0,
      since: since(),
      session: o.session ?? null,
      data: null,
      whole: false,
      problem: null,
    },
    // Whether what is built holds every session of the window, not only those at work.
    whole = false,
    // Which build comes next: the sessions at work, as it starts; then every
    // session of the window, until a build of it succeeds; then the changes.
    atWork = o.session === undefined,
    tried = false,
    // What /data answers, and what a version holds but its number.
    answered = JSON.stringify(answer),
    holds = "",
    // Whether what it read has changed since the last build.
    stale = true,
    building = false,
    started = 0,
    closed = false,
    timer: NodeJS.Timeout | null = null;

  /** Makes a version of what is built and told, where it holds something new, and tells the pages. */
  const publish = (problem: string | null) => {
    const next = { data: built && withNow(built, told, Date.now() / 1000), whole, problem };
    const text = JSON.stringify(next);
    if (text === holds) return;
    holds = text;
    answer = { version: answer.version + 1, since: since(), session: o.session ?? null, ...next };
    answered = JSON.stringify(answer);
    pages.tell(String(answer.version));
  };
  /**
   * Builds, once at a time: as it starts, the sessions at work, without
   * asking GitHub, then every session of the window; then, while a page
   * looks, what changed, or the window again where its build failed.
   */
  const rebuild = async () => {
    if (building || closed) return;
    if (!atWork && tried && !(pages.size && (stale || !whole))) return;
    building = true;
    stale = false;
    started = Date.now();
    const first = atWork,
      until = Math.ceil(Date.now() / 1000);
    atWork = false;
    tried ||= !first;
    const claudeHomes = claudeHomesGiven();
    const ask: BuildAsk = {
      since: since(),
      until,
      ...(first && { changed: until - AT_WORK }),
      ...(o.all && { all: true }),
      ...(o.project !== undefined && { project: o.project }),
      ...(o.session !== undefined && { session: o.session }),
      ...(o.filter !== undefined && { filter: o.filter }),
      github: !first && o.github !== false,
      plugins: plugins.map((plugin) => plugin.NAME),
      depth: o.depth,
      records: o.records,
      ...(claudeHomes && { claudeHomes }),
      cwd: o.cwd ?? process.cwd(),
    };
    try {
      const got = await builder.build(ask);
      if (closed) return;
      if ("problem" in got) publish(got.problem);
      else {
        built = got.data === null ? null : (JSON.parse(got.data) as PageData);
        whole ||= !first;
        publish(null);
      }
    } catch (e) {
      if (!closed) publish(e instanceof Error ? e.message : String(e));
    } finally {
      building = false;
      if (!tried) void rebuild();
      else if (stale) soon();
    }
  };
  // A session at work writes all the time: a change is built a moment after
  // it, and builds come no closer than the gap.
  const soon = () => {
    if (timer || closed) return;
    const wait = Math.max(o.settle ?? 1000, started + (o.gap ?? 5000) - Date.now());
    timer = setTimeout(() => {
      timer = null;
      void rebuild();
    }, wait);
  };
  const changed = () => {
    stale = true;
    soon();
  };

  // Where the hosts write their sessions, or the records files. A folder that
  // cannot be watched, as where the system allows too few watches, is looked
  // at again every so often instead.
  let every: NodeJS.Timeout | null = null;
  const unwatched = (place: string, e: unknown) => {
    const why = (e as NodeJS.ErrnoException).code ?? (e instanceof Error ? e.message : String(e));
    process.stderr.write(`cannot watch ${place} (${why}): the page is built again every ${UNWATCHED / 1000} s\n`);
    every ??= setInterval(changed, UNWATCHED);
  };
  const places = o.records
    ? [o.records]
    : Object.values(READERS).flatMap((reader) => reader.writes?.() ?? reader.homes());
  const watchers = places
    .filter((place) => fs.existsSync(place))
    .map((place) => watchTree(place, changed, (e) => unwatched(place, e)));

  // What the plugins tell now, which needs no build.
  const tellers = plugins.filter((plugin): plugin is Plugin & Required<Pick<Plugin, "now">> => !!plugin.now);
  // Of each item, when it was first seen running and last seen running.
  const seen = new Map<string, { running: boolean; since?: number; last?: number }>();
  let asking = false;
  const ask = async () => {
    if (asking || !tellers.length) return;
    asking = true;
    try {
      const now: Record<string, ResourcesNow> = {};
      for (const plugin of tellers)
        try {
          const got = await plugin.now();
          // Its calls are the live page's: the timeline's are the transcripts'.
          if (got)
            now[plugin.NAME] = Object.fromEntries(
              Object.entries(got).map(([type, items]) => [type, items.map((item) => ({ ...item, calls: undefined }))]),
            );
        } catch {
          // A plugin that cannot tell now leaves it to the transcripts.
        }
      // An item running has the time it was first seen running; one stopped,
      // the time it was last seen running, if it was.
      const at = Date.now() / 1000,
        listed = new Set<string>();
      for (const [plugin, types] of Object.entries(now))
        for (const [type, items] of Object.entries(types))
          for (const item of items) {
            const id = JSON.stringify([plugin, type, item.key ?? item.name]);
            listed.add(id);
            const was = seen.get(id);
            const is = item.running
              ? { running: true, since: was?.running ? was.since : at, last: at }
              : { running: false, since: was?.since, last: was?.last };
            seen.set(id, is);
            if (item.running) item.since ??= is.since;
            else item.until ??= is.last;
          }
      for (const id of seen.keys()) if (!listed.has(id)) seen.delete(id);
      const said = JSON.stringify(now);
      if (said === asked) return;
      asked = said;
      told = now;
      if (built) publish(answer.problem);
    } finally {
      asking = false;
    }
  };
  const poll = tellers.length ? setInterval(() => pages.size && void ask(), o.every ?? 2000) : null;

  // The first page is built before one opens.
  void rebuild();
  return {
    handle: (request, response, url, at) => {
      const file = timelineFile(at);
      if (file) return send(response, 200, ...file);
      if (at !== "events" && at !== "data") return send(response, 404, "text/plain", "Not found");
      if (!isKey(keyGiven(request, url), key))
        return send(response, 403, "text/plain", "Open the address that the command printed.");
      if (at === "data") return send(response, 200, "application/json", answered);
      pages.add(request, response);
      pages.tell(String(answer.version), response);
      void ask().then(rebuild);
    },
    looking: () => pages.size,
    close: async () => {
      closed = true;
      for (const watcher of watchers) watcher.close();
      for (const each of [poll, every]) if (each) clearInterval(each);
      if (timer) clearTimeout(timer);
      pages.end();
      await builder.close();
    },
  };
}

/** A thread that builds, one build at a time; another where it fails or ends. */
function thread(): { build(ask: BuildAsk): Promise<BuildAnswer>; close(): Promise<void> } {
  const entry = new URL(import.meta.url.endsWith(".ts") ? "./page-build.ts" : "./page-build.js", import.meta.url);
  let worker: Worker | null = null,
    pending: { done: (got: BuildAnswer) => void; fail: (e: Error) => void } | null = null;
  const settle = () => {
    const was = pending;
    pending = null;
    return was;
  };
  const stop = (w: Worker, e: Error) => {
    if (worker === w) worker = null;
    void w.terminate();
    settle()?.fail(e);
  };
  const start = () => {
    const w = new Worker(entry);
    w.on("message", (got: BuildAnswer) => settle()?.done(got));
    w.on("error", (e) => stop(w, e));
    w.on("exit", (code) => stop(w, new Error(`the build stopped (${code})`)));
    return w;
  };
  return {
    build: (ask) =>
      new Promise((done, fail) => {
        if (pending) return fail(new Error("a build is under way"));
        pending = { done, fail };
        (worker ??= start()).postMessage(ask);
      }),
    close: async () => {
      const w = worker;
      worker = null;
      settle()?.fail(new Error("the server stopped"));
      await w?.terminate();
    },
  };
}

/**
 * `data` with what the plugins tell of their resources at `at`, in seconds
 * since 1970: an item that runs then runs to then; one that stopped, to when
 * it was last seen running; and one the data does not hold yet is added. Each
 * is in the project of a session of the data that used it: one that no session
 * of the data used is left out.
 */
export function withNow(data: PageData, told: Record<string, ResourcesNow>, at: number): PageData {
  if (!data.plugins || !Object.keys(told).length) return data;
  const t = Math.floor(at - data.t0),
    rel = (time: number | undefined) => (time === undefined ? undefined : Math.max(0, Math.floor(time - data.t0)));
  const projectOf = (ids: string[]) => {
    for (const id of ids) {
      const s = data.sessions.find((s) => s.uid === id || s.id === id.slice(0, 8));
      if (s) return s.p;
    }
    return -1;
  };
  const plugins = Object.fromEntries(
    Object.entries(data.plugins).map(([name, plugin]) => {
      const now = told[name];
      if (!now) return [name, plugin];
      const resources = plugin.resources.map((type) => {
        const items = now[type.key];
        if (!items) return type;
        const out = type.items.map((item) => ({ ...item, r: item.r.map((run) => [...run] as typeof run) }));
        for (const { name: n, running, sessions, since, until } of items) {
          const p = projectOf(sessions);
          if (p < 0) continue;
          let place = out.findIndex((item) => item.n === n && item.p === p);
          const from = Math.min(t, rel(since) ?? t);
          if (place < 0 && !running) continue;
          if (place < 0) place = out.push({ n, p, c: from, d: null, l: t, r: [] }) - 1;
          const item = out[place],
            last = item.r.at(-1);
          if (running) {
            if (last?.[2] === 1) last[1] = Math.max(last[1], t);
            else item.r.push([Math.max(from, last?.[1] ?? from), t, 1]);
            item.l = Math.max(item.l ?? t, t);
          } else if (last?.[2] === 1) {
            const end = Math.max(last[1], Math.min(t, rel(until) ?? last[1]));
            item.r[item.r.length - 1] = [last[0], end];
            item.l = Math.max(item.l ?? end, end);
          }
        }
        return { ...type, items: out };
      });
      return [name, { ...plugin, resources }];
    }),
  );
  return { ...data, plugins };
}

/**
 * Calls `changed` when a .jsonl file under `root` changes, or `root` itself
 * where it is a file, and `failed` once if it can no longer tell. Linux has
 * no recursive watch of its own, and Node's watches each file: it is watched
 * here folder by folder, as transcripts are many and folders few.
 */
export function watchTree(root: string, changed: () => void, failed: (e: unknown) => void): { close(): void } {
  const watchers = new Map<string, fs.FSWatcher>();
  let over = false;
  const close = () => {
    over = true;
    for (const watcher of watchers.values()) watcher.close();
    watchers.clear();
  };
  const fail = (e: unknown) => {
    if (over) return;
    close();
    failed(e);
  };
  const isDir = (place: string) => fs.statSync(place, { throwIfNoEntry: false })?.isDirectory() ?? false;
  const transcript = (name: string | Buffer | null) => !name || String(name).endsWith(".jsonl");
  const watch = (place: string, recursive: boolean, listener: (name: string | Buffer | null) => void) => {
    const watcher = fs.watch(place, { recursive }, (_, name) => !over && listener(name));
    watcher.on("error", fail);
    watchers.set(place, watcher);
  };
  const folder = (dir: string) => {
    if (over || watchers.has(dir)) return;
    watch(dir, false, (name) => {
      const at = name ? path.join(dir, String(name)) : dir;
      if (name && isDir(at)) {
        // A new folder: what was written in it before it was watched is a change too.
        folder(at);
        changed();
      } else if (transcript(name)) changed();
    });
    for (const entry of fs.readdirSync(dir, { withFileTypes: true }))
      if (entry.isDirectory()) folder(path.join(dir, entry.name));
  };
  try {
    if (!isDir(root)) watch(root, false, changed);
    else if (process.platform === "linux") folder(root);
    else watch(root, true, (name) => transcript(name) && changed());
  } catch (e) {
    fail(e);
  }
  return { close };
}
