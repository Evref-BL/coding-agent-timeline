// The sessions' part of a page's data: their projects, turns, calls,
// subagents and compactions, placed as the build places them, without git or
// the forges. A filter's fields are read from it, on the page as in the
// commands.
import { KINDS, callReader } from "../calls.ts";
import { workRules, type ChecksConfig } from "../checks.ts";
import { CHECK_KINDS } from "../outcomes.ts";
import { FAIL_CLASSES, failures } from "../failures.ts";
import type { FilterData } from "../filter.ts";
import { localDay } from "../time.ts";
import { addEffort, fed, pagePrs } from "./effort.ts";
import { forgeWindow, joinForges } from "./forges.ts";
import type { ForgesTaken } from "./forges.ts";
import { readTranscripts } from "../transcripts.ts";
import type { Plugin } from "../types.ts";
import { discover } from "../discovery.ts";
import { prsFeed } from "../work.ts";
import { sourcesFor, windowed } from "./scope.ts";
import type { PageScope } from "./scope.ts";
import { placeSessions } from "./sessions.ts";
import { agentsOf, compactionsOf, eventsOf, placeCalls, placeTurns } from "./turns.ts";

/** The sessions' part of the data of a page of these sessions, by id, in
 * this window, its tools named by these plugins: what a filter reads of
 * them. With `forges`, their repositories, commits and pull requests; with
 * `effort` too, what each pull request took, as prs says. `records` names
 * the records files to read, in place of this machine's sessions. */
export function sessionsData(
  ids: ReadonlySet<string>,
  window: PageScope["window"] = [null, null],
  plugins: Plugin[] = [],
  forges?: ForgesTaken,
  effort = false,
  records?: string,
  checks?: ChecksConfig,
): FilterData {
  const asked: PageScope = { sessions: ids, window, id: "" };
  const sources = sourcesFor(null, asked, records);
  const page = windowed(asked, sources);
  const reader = callReader(plugins);
  const { failClass, failPattern } = failures(plugins);
  // A pull request may have been worked on from other sessions: those of
  // the window are read in the same pass, for what it took alone.
  const feed = effort && forges ? prsFeed(pagePrs(page, false), discover({ records })) : null;
  const work = workRules(plugins, checks);
  const read = readTranscripts(sources, reader, {
    window: page.window,
    work,
    ...(feed && { also: feed.onRecord, beside: feed.sources }),
  });
  // A session that holds no prompt or call is in no page.
  // Then nothing places git's commits or the forges': none is read.
  if (![...read.sessions.values()].some((s) => ids.has(s.id) && s.start !== null))
    return {
      t0: 0,
      projects: [],
      sessions: [],
      prompts: [],
      tools: [],
      calls: [],
      ...(forges && { unread: ["git", "github"] }),
    };
  const placed = placeSessions(read.sessions, { session: null, page, from: null, to: null });
  const turns = placeTurns(read, placed);
  const calls = placeCalls(read, placed, turns, {
    plugins,
    reader,
    failClass,
    failPattern,
    ids: false,
    depth: false,
  });
  const data: FilterData = {
    t0: placed.t0,
    projects: placed.projects,
    sessions: placed.out,
    prompts: turns.prompts,
    tools: calls.tools,
    details: calls.details,
    calls: calls.flat,
    touches: calls.touches,
    agents: agentsOf(read, calls),
    callAgents: calls.callAgents,
    failClasses: FAIL_CLASSES,
    checkKinds: [...CHECK_KINDS],
    kinds: KINDS,
    fails: calls.fails,
    compactions: compactionsOf(placed, read),
    apiErrors: eventsOf(placed, read.apiErrors),
  };
  if (forges) {
    const joined = joinForges(read, placed, turns, {
      ...forges,
      page,
      since: localDay(forgeWindow(placed, forges)[0]),
    });
    data.repos = joined.repos;
    data.commits = joined.commits;
    data.prs = joined.prs;
    data.releases = joined.releases;
    data.unread = joined.unread;
    if (feed) addEffort(data.prs, placed, fed(feed, read.known));
  }
  return data;
}
