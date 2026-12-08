// The build's sessions: which of those read the page holds, in its order,
// each fork right after its parent; the hour its times count from; the
// window a report or a page keeps; and their projects.
import { SESSION_ID } from "../data-rules.ts";
import type { Session as OutSession } from "../data.ts";
import { BuildError } from "../errors.ts";
import { READERS } from "../hosts/index.ts";
import { shortId } from "../sources.ts";
import type { Session, SessionSource } from "../sources.ts";
import { firstText } from "../text.ts";
import { localDay, when } from "../time.ts";
import { projectLabel } from "../transcripts.ts";
import type { StartedSession } from "../types.ts";
import type { PageScope } from "./scope.ts";

/** The sessions a page holds, placed. */
export interface Placed {
  /** A session read to its end, as every session placed is. */
  info: (s: string) => StartedSession;
  /** Their ids, in the page's order, and each one's index in it. */
  sids: string[];
  sidx: Map<string, number>;
  /** The hour the page's times count from, in seconds since the epoch. */
  t0: number;
  /** What a report narrowed to a time, or a page, keeps, cut at its edges:
   * null where it keeps all. */
  win: [number, number] | null;
  /** A page's window, [0, 0] for any other build. */
  pageWin: [number, number];
  /** A time cut to the window. */
  clamp: (t: number) => number;
  /** Whether a span of time is in the window. */
  inWin: (a: number, b: number) => boolean;
  /** The projects, and the sessions as the page holds them; placeTurns
   * sets their prompts' count and cost. */
  projects: string[];
  out: OutSession[];
}

/** What the sessions are placed for: a report's session and its times, a
 * page's scope, or neither, for every session read. */
export interface PlaceScope {
  session: SessionSource | null;
  page: PageScope | null;
  from: string | null;
  to: string | null;
}

/** The sessions read placed for a report, a page, or the whole timeline;
 * a BuildError for a `--from` or `--to` that is no time, or where no
 * session holds a prompt or a call. */
export function placeSessions(sessions: Map<string, Session>, { session, page, from, to }: PlaceScope): Placed {
  const info = (s: string) => sessions.get(s) as StartedSession;
  // A page's window: what it was given, else from its sessions' first
  // record to their last, a minute wider each side, so that what starts or
  // ends there is not cut. Its sessions are those it names that ran in it.
  let pageWin: [number, number] = [0, 0];
  if (page) {
    const own = [...sessions.keys()].filter((s) => page.sessions.has(s) && sessions.get(s)!.start !== null).map(info);
    const a = page.window[0] ?? Math.min(...own.map((v) => v.start)) - 60,
      b = page.window[1] ?? Math.max(...own.map((v) => v.end)) + 60;
    pageWin = [a, Math.max(b, a + 60)];
  }
  const onPage = (s: string) =>
    !page || (page.sessions.has(s) && info(s).start <= pageWin[1] && info(s).end >= pageWin[0]);
  // Sessions in order of their start, each fork right after its parent.
  const started = [...sessions.keys()]
    .filter((s) => sessions.get(s)!.start !== null && (!session || s === session.id) && onPage(s))
    .sort((a, b) => info(a).start - info(b).start);
  const startedSet = new Set(started);
  const parent = new Map<string, string>();
  for (const s of started) {
    const fork = info(s).fork;
    if (fork && !session && startedSet.has(fork.session)) parent.set(s, fork.session);
  }
  const children = new Map<string, string[]>();
  for (const s of started)
    if (parent.has(s)) {
      const p = parent.get(s)!;
      if (!children.has(p)) children.set(p, []);
      children.get(p)!.push(s);
    }
  const sids: string[] = [],
    depth = new Map<string, number>();
  const visit = (s: string, d: number) => {
    sids.push(s);
    depth.set(s, d);
    for (const c of children.get(s) ?? []) visit(c, d + 1);
  };
  for (const s of started) if (!parent.has(s)) visit(s, 0);
  if (!sids.length)
    throw new BuildError(
      session
        ? `session ${session.id} holds no prompt or call yet`
        : page
          ? "none of the sessions in scope holds a prompt or a call"
          : `no sessions in ${Object.values(READERS)
              .map((r) => r.home())
              .join(" or ")}`,
    );
  const t0 = Math.floor(Math.trunc(sids.reduce((m, s) => Math.min(m, info(s).start), Infinity)) / 3600) * 3600;
  // A report narrowed to a window, and a page, keep what ran in it, cut at
  // its edges.
  const win = page ? pageWin : session && (from || to) ? reportWindow(info(sids[0]), from, to) : null;
  const clamp = (t: number) => Math.min(Math.max(t, win![0]), win![1]);
  const inWin = (a: number, b: number) => !win || (a <= win[1] && b >= win[0]);
  const sidx = new Map(sids.map((s, i) => [s, i]));
  const projects: string[] = [],
    pidx = new Map<string, number>(),
    out: OutSession[] = [];
  for (const s of sids) {
    const v = info(s);
    const pname = projectLabel(v);
    if (!pidx.has(pname)) {
      pidx.set(pname, projects.length);
      projects.push(pname);
    }
    const o: OutSession = {
      // A Codex id starts with its time, which threads started together
      // share: its end tells them apart.
      id: shortId(v.host, s),
      ...(SESSION_ID.test(s) && { uid: s }),
      ...(v.host !== "claude" && { host: v.host }),
      title: firstText(v.title, v.name, v.copiedTitle, v.copiedName),
      p: pidx.get(pname)!,
      entry: v.client ?? "",
      a: Math.trunc((win ? clamp(v.start) : v.start) - t0),
      b: Math.trunc((win ? clamp(v.end) : v.end) - t0),
      cost: 0,
    };
    if (parent.has(s))
      Object.assign(o, { f: sidx.get(parent.get(s)!), ft: Math.trunc(v.fork!.t - t0), d: depth.get(s) });
    out.push(o);
  }
  return { info, sids, sidx, t0, win, pageWin, clamp, inWin, projects, out };
}

/** A report's window: from `from` to `to`, each a time on the session's
 * first day, such as 14:05, or a day and time; a BuildError for any other,
 * or for an end not after the start. */
function reportWindow(v: StartedSession, from: string | null, to: string | null): [number, number] {
  const day = localDay(v.start);
  const at = (flag: string, text: string) => {
    const m = /^([01]?\d|2[0-3]):([0-5]\d)(?::([0-5]\d))?$/.exec(text.trim());
    try {
      return when(m ? `${day}T${m[1].padStart(2, "0")}:${m[2]}:${m[3] ?? "00"}` : text.trim());
    } catch {
      throw new BuildError(`${flag} is to be a time such as 14:05 or ${day}T14:05, not ${JSON.stringify(text)}`);
    }
  };
  const a = from ? at("--from", from) : -Infinity,
    b = to ? at("--to", to) : Infinity;
  if (b <= a) throw new BuildError(`--to is to come after --from: ${to} is not after ${from}`);
  return [a, b];
}
