// The build's scope: what it reads, from the one discovery path the agent
// commands take, for the whole timeline, a session's report or a page of
// some sessions.
import { discover, neededFor, readAll } from "../discovery.ts";
import type { SessionSource } from "../sources.ts";
import type { Change } from "../changes.ts";

/** A page of some sessions, which `page` writes: the sessions, by their
 * whole ids; the window it holds, in seconds, cut at its edges, which it
 * opens on, an end not given its sessions' with a minute's margin; the one
 * repository whose commits, pull requests and releases it holds,
 * owner/name, else those of the repositories the sessions worked in; what
 * its markers and views are kept under; the references it marks; the GitHub
 * user it reads GitHub as, else none; what it leaves out or replaces; and
 * what is told what it holds. */
export interface PageScope {
  sessions: ReadonlySet<string>;
  window: readonly [number | null, number | null];
  repo?: string | null;
  id: string;
  marks?: readonly string[];
  github?: string | null;
  /** Whether it keeps each call's arguments and answer. */
  depth?: boolean;
  changes?: readonly Change[];
  held?: (holds: PageHolds, window: [number, number]) => void;
}

/** A page whose window is known. */
export interface WindowedPage extends PageScope {
  window: readonly [number, number];
}

/** What a page holds: its sessions, turns, calls, commits, pull requests
 * and releases. */
export interface PageHolds {
  sessions: number;
  turns: number;
  calls: number;
  commits: number;
  prs: number;
  releases: number;
}

/** The sources a build reads, every host's sessions or those of the records
 * files given: all of them; or a report's session or a page's sessions with
 * what they need read, so that a record a fork copied is the session's it
 * copied it from. */
export function sourcesFor(session: SessionSource | null, page: PageScope | null, records?: string): SessionSource[] {
  const found = discover({ records });
  if (session) return neededFor(found, new Set([session.id]));
  return page ? neededFor(found, page.sessions) : found;
}

/** A page with the window it holds: an end not given is its sessions' first
 * record or their last, a minute wider, so that what starts or ends there is
 * not cut. */
export function windowed(page: PageScope, sources: SessionSource[]): WindowedPage {
  let [from, to] = page.window;
  if (from === null || to === null) {
    const own = [...readAll(sources, null, () => false, { lean: true }).sessions.values()].filter(
      (s) => page.sessions.has(s.id) && s.start !== null,
    );
    from ??= own.length ? Math.min(...own.map((s) => s.start!)) - 60 : 0;
    to ??= own.length ? Math.max(...own.map((s) => s.end!)) + 60 : 0;
  }
  return { ...page, window: [from, Math.max(to, from + 60)] };
}
