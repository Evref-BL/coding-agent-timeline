// The sessions' part of a page's data: their projects, turns, calls,
// subagents and compactions, placed as the build places them, without git or
// the forges. A filter's fields are read from it, on the page as in the
// commands.
import { callReader } from "../calls.ts";
import { failures } from "../failures.ts";
import type { FilterData } from "../filter.ts";
import { localDay } from "../time.ts";
import { addEffort, ofPage } from "./effort.ts";
import { forgeWindow, joinForges } from "./forges.ts";
import type { ForgesTaken } from "./forges.ts";
import { readTranscripts } from "../transcripts.ts";
import type { Plugin } from "../types.ts";
import { sourcesFor } from "./scope.ts";
import type { PageScope } from "./scope.ts";
import { placeSessions } from "./sessions.ts";
import { agentsOf, compactionsOf, eventsOf, placeCalls, placeTurns } from "./turns.ts";

/** The sessions' part of the data of a page of these sessions, by id, in
 * this window, its tools named by these plugins: what a filter reads of
 * them. With `forges`, their repositories, commits and pull requests; with
 * `effort` too, what each pull request took, as prs says. */
export function sessionsData(
  ids: ReadonlySet<string>,
  window: PageScope["window"] = [null, null],
  plugins: Plugin[] = [],
  forges?: ForgesTaken,
  effort = false,
): FilterData {
  const page: PageScope = { sessions: ids, window, id: "" };
  const reader = callReader(plugins);
  const { failClass, failPattern } = failures(plugins);
  const read = readTranscripts(sourcesFor(null, page), reader);
  // A session that holds no prompt or call is in no page.
  if (![...read.sessions.values()].some((s) => ids.has(s.id) && s.start !== null))
    return { t0: 0, projects: [], sessions: [], prompts: [], tools: [], calls: [] };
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
    calls: calls.flat,
    agents: agentsOf(read, calls),
    callAgents: calls.callAgents,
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
    if (effort) addEffort(data.prs, placed, ofPage(placed, false));
  }
  return data;
}
