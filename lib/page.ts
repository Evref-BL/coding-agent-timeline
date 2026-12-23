// The page of what an agent found: the Claude Code sessions in a scope, or
// those whose calls ran on a repository's pull requests, cut to a window,
// with the commits, pull requests and releases of that repository, else of
// those the sessions worked in; it opens on the window, with what it was
// asked to mark marked. It is written outside the project: it holds prompts.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import { pathToFileURL } from "node:url";
import { inWindow, isMissing, orMissing, scoped, stamp } from "./access.ts";
import type { Scope } from "./access.ts";
import { readAll } from "./discovery.ts";
import type { Missing } from "./discovery.ts";
import { build, loadPlugins } from "./build.ts";
import type { PageHolds } from "./build.ts";
import { ArgumentError, BuildError } from "./errors.ts";
import { githubUser } from "./forges.ts";
import { homesChosen } from "./discovery.ts";
import type { HomeRead, HostName } from "./sources.ts";
import type { Change } from "./changes.ts";
import type { Plugin } from "./types.ts";
import { cacheDir } from "./forge-cache.ts";
import { prSessions } from "./work.ts";

/** What page takes: the scope, and the repository whose pull requests' work
 * it shows; the references to mark; where to write it; whether to read
 * GitHub; the plugins to build in; whether to keep each call's arguments
 * and answer; and the JSON file of what to leave out or replace. */
export interface PageOptions extends Scope {
  repo?: string;
  marks?: readonly string[];
  out?: string;
  github?: boolean;
  plugins?: readonly string[];
  depth?: boolean;
  changes?: string;
}

/** What page answers: the page's path, the address that opens it, the
 * window it holds and what it holds. */
export interface PageAnswer extends PageHolds {
  page: string;
  open: string;
  from: string;
  to: string;
  /** With a repository, the folders that did not answer a look, whose
   * sessions' calls are on none of its pull requests. */
  unanswered?: string[];
  /** The homes of Claude Code chosen, as every answer's scope gives them. */
  homes?: HomeRead[];
}

/** What the page's file is named for: its repository or project, and its
 * scope's hash, which also keeps its markers and views; `cwd` the folder it
 * looks from. */
function nameOf(o: PageOptions, cwd: string, changes?: readonly Change[]): { id: string; file: string } {
  const scope = {
    repo: o.repo?.trim().toLowerCase(),
    records: o.records,
    homes: o.records ? undefined : (homesChosen()?.map((h) => h.home) ?? undefined),
    all: o.all || undefined,
    project: o.project,
    session: o.session,
    cwd: o.records || o.all || o.project || o.session ? undefined : cwd,
    since: o.since,
    until: o.until,
    // A page changed to share is not the page as it is: its file and its
    // markers are its own.
    changes,
  };
  const hash = crypto.createHash("sha256").update(JSON.stringify(scope)).digest("hex").slice(0, 10);
  const what = (o.repo?.split("/").pop() || o.project || (o.session ? "session" : o.all ? "all" : "here"))
    .replace(/[^\w.-]+/g, "-")
    .slice(0, 40);
  return { id: `page-${hash}`, file: `${what}-${hash}.html` };
}

/**
 * Writes the page of a scope and answers where it is. With `repo`, the
 * sessions are those whose calls ran on its pull requests, or created one,
 * as prs places them, and the window, unless given, runs from the first of
 * those calls to the end of the last, a minute wider each side; else the
 * sessions in scope, and the build makes the window theirs. A Missing where
 * the scope names what cannot be found; an ArgumentError for a mistake in
 * what it was given; a BuildError where it finds nothing to show.
 */
export async function page(o: PageOptions): Promise<PageAnswer | Missing> {
  if (o.repo !== undefined && !o.repo.trim()) throw new ArgumentError("takes a repository, owner/name or name", "repo");
  if (o.since !== undefined && o.until !== undefined && o.until <= o.since)
    throw new ArgumentError("are to make a window, the first before the second", "since", "until");
  let plugins: Plugin[];
  try {
    plugins = await loadPlugins([...(o.plugins ?? [])], "--plugin");
  } catch (e) {
    if (e instanceof BuildError) throw new ArgumentError(e.message);
    throw e;
  }
  let sessions: { host: HostName; id: string }[];
  let window: [number | null, number | null] = [o.since ?? null, o.until ?? null];
  let unanswered: string[] = [];
  if (o.repo !== undefined) {
    const got = prSessions(o);
    if ("error" in got) return got;
    sessions = got.sessions;
    unanswered = got.unanswered;
    if (got.first !== null && got.last !== null) window = [o.since ?? got.first - 60, o.until ?? got.last + 60];
  } else {
    const found = orMissing(() =>
      scoped(o, (sources) => readAll(sources, null, () => false, { lean: true }), undefined, plugins).sessions.filter(
        (s) => inWindow(s, o),
      ),
    );
    if (isMissing(found)) return found;
    sessions = found.map((s) => ({ host: s.host, id: s.id }));
  }
  if (!sessions.length)
    throw new BuildError(
      o.repo !== undefined ? `no session in scope worked on a pull request of ${o.repo}` : "no session in scope",
    );
  const dir = o.cwd ?? process.cwd();
  const changes = o.changes === undefined ? undefined : changesIn(path.resolve(dir, o.changes));
  const { id, file } = nameOf(o, dir, changes);
  const out = o.out ? path.resolve(dir, o.out) : path.join(cacheDir(), "pages", file);
  let holds: PageHolds = { sessions: 0, turns: 0, calls: 0, commits: 0, prs: 0, releases: 0 };
  let held: [number, number] = [0, 0];
  const written = await build({
    dir,
    out,
    ...(o.records && { records: o.records }),
    ...(o.plugins?.length && { plugins: [...o.plugins] }),
    page: {
      sessions: new Set(sessions.map((s) => s.id)),
      window,
      repo: o.repo ?? null,
      id,
      marks: o.marks ?? [],
      github: o.github === false ? null : githubUser(),
      depth: o.depth,
      ...(changes && { changes }),
      held: (h, w) => {
        holds = h;
        held = w;
      },
    },
  });
  const homes = o.records ? null : homesChosen();
  // The address marks them too: a page written again, which its reader
  // opened already, marks what it was asked to mark anew.
  const marks = (o.marks ?? []).map((r) => `mark=${encodeURIComponent(r)}`).join("&");
  return {
    page: written,
    open: pathToFileURL(written).href + (marks && `#${marks}`),
    from: stamp(held[0]),
    to: stamp(held[1]),
    ...holds,
    ...(homes && { homes }),
    ...(unanswered.length && { unanswered }),
  };
}

/** What a JSON file of changes holds: a list of changes, each an item's
 * reference, and of a turn which text, the passage to replace and what
 * replaces it. */
const changeList = z.array(
  z
    .strictObject({
      ref: z.string().trim().min(1),
      part: z.enum(["prompt", "answer", "message"]).optional(),
      find: z.string().min(1).optional(),
      text: z.string().optional(),
    })
    .refine((c) => c.find === undefined || c.text !== undefined, { error: "find takes a text to replace it" })
    .refine((c) => c.part !== "message" || c.find !== undefined, { error: "a message is named by find" }),
);

function changesIn(file: string): Change[] {
  let text;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch (e) {
    throw new ArgumentError(`cannot be read: ${(e as Error).message}`, "changes");
  }
  let got;
  try {
    got = changeList.safeParse(JSON.parse(text));
  } catch (e) {
    throw new ArgumentError(`is no JSON: ${(e as Error).message}`, "changes");
  }
  if (!got.success) throw new ArgumentError(`is not a list of changes: ${z.prettifyError(got.error)}`, "changes");
  return got.data;
}
