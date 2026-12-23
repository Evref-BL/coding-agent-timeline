// The builds of the timeline that follows, in a thread of their own: the server answers, and
// stops, while one runs. The thread keeps in memory what it read of the
// sessions that ended, so that a build reads again only the sessions at work.

import fs from "node:fs";
import { parentPort } from "node:worker_threads";
import { scoped } from "./access.ts";
import { build, loadPlugins } from "./build.ts";
import type { PageData } from "./data.ts";
import { chooseClaudeHomes, discover, readAll, readerOf } from "./discovery.ts";
import { NoSessionError } from "./errors.ts";
import { githubUser } from "./forges.ts";
import { keepReads } from "./store.ts";

/** What a build is asked. */
export interface BuildAsk {
  /** The page's window, in seconds since 1970; `since` null from the first
   * record of its sessions. */
  since: number | null;
  until: number;
  /** Only the sessions changed since then, where given: those at work. */
  changed?: number;
  /** Whether it asks GitHub about the pull requests. */
  github: boolean;
  plugins: string[];
  depth?: boolean;
  records?: string;
  /** The homes of Claude Code chosen, which this thread is to read too. */
  claudeHomes?: readonly string[];
  cwd: string;
  /** The scope, as an agent's command takes it. */
  all?: boolean;
  project?: string;
  session?: string;
  filter?: string;
}

/** The page's data, in JSON, or null where there is no session; or why the build failed. */
export type BuildAnswer = { data: string | null } | { problem: string };

/** The data of the sessions active in the window, up to its end; null where there is none. */
export async function dataNow(ask: BuildAsk, github: () => string | null): Promise<string | null> {
  const { until } = ask;
  const found = await changedSince(ask);
  if (!found.size) return null;
  let blob: string;
  try {
    blob = await build({
      dir: ask.cwd,
      memory: true,
      ...(ask.records && { records: ask.records }),
      plugins: ask.plugins,
      page: {
        sessions: found,
        window: [ask.since, until],
        id: "follow",
        github: ask.github ? github() : null,
        depth: ask.depth,
      },
    });
  } catch (e) {
    // Sessions that wrote and hold nothing yet, as one that just started.
    if (e instanceof NoSessionError) return null;
    throw e;
  }
  // Not a view kept of a time gone: the page reaches the present.
  const { span: _, ...data } = JSON.parse(blob) as PageData;
  return JSON.stringify(data);
}

/** The sessions of the scope that changed since: one that wrote nothing since
 * did nothing since. Their dates tell it without reading them. A session's
 * date may be its main file's alone, while a subagent of it writes in
 * another file. */
async function changedSince(ask: BuildAsk): Promise<Set<string>> {
  const place = ask.records ? { records: ask.records } : {};
  const from = Math.max(ask.since ?? 0, ask.changed ?? 0);
  const wrote = (file: string) => (fs.statSync(file, { throwIfNoEntry: false })?.mtimeMs ?? 0) / 1000;
  const found = discover(place);
  const changed = found.filter(
    (s) =>
      s.updated >= from ||
      readerOf(s)
        .files(s)
        .slice(1)
        .some((file) => wrote(file) >= from),
  );
  const { all, project, session, filter, cwd } = ask;
  const narrowed = project !== undefined || session !== undefined || filter !== undefined;
  if (!changed.length || (all && !narrowed) || (ask.records !== undefined && !narrowed))
    return new Set(changed.map((s) => s.id));
  const { sessions } = scoped(
    { ...place, all, project, session, filter, cwd, ...(ask.since !== null && { since: ask.since }) },
    (sources) => readAll(sources, null, () => false, { lean: true }),
    found,
    filter === undefined ? [] : await loadPlugins(ask.plugins),
  );
  const ids = new Set(changed.map((s) => s.id));
  return new Set(sessions.map((s) => s.id).filter((id) => ids.has(id)));
}

if (parentPort) {
  const port = parentPort;
  keepReads(true);
  // Asked once, when a build first asks GitHub: each build would ask again.
  let user: string | null | undefined;
  const github = () => (user === undefined ? (user = githubUser()) : user);
  port.on("message", (ask: BuildAsk) => {
    chooseClaudeHomes(ask.claudeHomes ?? null);
    dataNow(ask, github).then(
      (data) => port.postMessage({ data } satisfies BuildAnswer),
      (e: unknown) => port.postMessage({ problem: e instanceof Error ? e.message : String(e) } satisfies BuildAnswer),
    );
  });
}
