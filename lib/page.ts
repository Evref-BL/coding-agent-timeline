// The page of what an agent found: the Claude Code sessions in a scope, or
// those whose calls ran on a repository's pull requests, cut to a window,
// with the commits, pull requests and releases of that repository, else of
// those the sessions worked in; it opens on the window, with what it was
// asked to mark marked. It is written outside the project: it holds prompts.
import crypto from "node:crypto";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { inWindow, scoped, stamp } from "./access.ts";
import type { Scope } from "./access.ts";
import { NotFound, readAll } from "./discovery.ts";
import type { Missing } from "./discovery.ts";
import { build, loadPlugins } from "./build.ts";
import type { PageHolds } from "./build.ts";
import { ArgumentError, BuildError } from "./errors.ts";
import { run } from "./git.ts";
import type { HostName } from "./sources.ts";
import type { Plugin } from "./types.ts";
import { cacheDir } from "./forge-cache.ts";
import { prSessions } from "./work.ts";

/** What page takes: the scope, and the repository whose pull requests' work
 * it shows; the references to mark; where to write it; whether to read
 * GitHub; and the plugins to build in. */
export interface PageOptions extends Scope {
  repo?: string;
  marks?: readonly string[];
  out?: string;
  github?: boolean;
  plugins?: readonly string[];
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
}

/** The GitHub user gh is logged in as; null where gh answers none. */
function githubUser(): string | null {
  const r = run("gh", ["api", "user", "--jq", ".login"], { timeout: 30 });
  const login = r.error || r.status !== 0 ? "" : r.stdout.trim();
  return /^[\w-]+$/.test(login) ? login : null;
}

/** What the page's file is named for: its repository or project, and its
 * scope's hash, which also keeps its markers and views; `cwd` the folder it
 * looks from. */
function nameOf(o: PageOptions, cwd: string): { id: string; file: string } {
  const scope = {
    repo: o.repo?.trim().toLowerCase(),
    all: o.all || undefined,
    project: o.project,
    session: o.session,
    cwd: o.all || o.project || o.session ? undefined : cwd,
    since: o.since,
    until: o.until,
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
    let found;
    try {
      found = scoped(
        o,
        (sources) =>
          readAll(
            sources,
            () => {},
            () => false,
          ),
        undefined,
        plugins,
      ).sessions.filter((s) => inWindow(s, o));
    } catch (e) {
      if (e instanceof NotFound) return e.missing;
      throw e;
    }
    sessions = found.map((s) => ({ host: s.host, id: s.id }));
  }
  if (!sessions.length)
    throw new BuildError(
      o.repo !== undefined ? `no session in scope worked on a pull request of ${o.repo}` : "no session in scope",
    );
  const dir = o.cwd ?? process.cwd();
  const { id, file } = nameOf(o, dir);
  const out = o.out ? path.resolve(dir, o.out) : path.join(cacheDir(), "pages", file);
  let holds: PageHolds = { sessions: 0, turns: 0, calls: 0, commits: 0, prs: 0, releases: 0 };
  let held: [number, number] = [0, 0];
  const written = await build({
    dir,
    out,
    ...(o.plugins?.length && { plugins: [...o.plugins] }),
    page: {
      sessions: new Set(sessions.map((s) => s.id)),
      window,
      repo: o.repo ?? null,
      id,
      marks: o.marks ?? [],
      github: o.github === false ? null : githubUser(),
      held: (h, w) => {
        holds = h;
        held = w;
      },
    },
  });
  // The address marks them too: a page written again, which its reader
  // opened already, marks what it was asked to mark anew.
  const marks = (o.marks ?? []).map((r) => `mark=${encodeURIComponent(r)}`).join("&");
  return {
    page: written,
    open: pathToFileURL(written).href + (marks && `#${marks}`),
    from: stamp(held[0]),
    to: stamp(held[1]),
    ...holds,
    ...(unanswered.length && { unanswered }),
  };
}
