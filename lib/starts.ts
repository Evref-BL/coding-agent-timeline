// How long each call waited before its host started it, and how long it took
// from then on: from the call's request, the host's note of its start, and
// its result. What the call waited for, and what ran once it started, no
// record says: neither time is a tool's or a server's own. Where no start is
// noted, lib/overlaps.ts tells how much of the call others overlap.
import type { SourceRecord } from "./sources.ts";

/** A call's seconds in two: from its request to the start its host noted,
 * and from that start to its result, where it has one. */
export interface Split {
  beforeStart: number;
  afterStart?: number;
}

/** Of the calls with a result: how many have a start their records prove,
 * with their seconds before and after it; and how many have none, with the
 * seconds of those that other calls of their sessions overlap, and how many
 * of them no other overlaps, with their seconds. */
export interface Starts {
  known: number;
  unknown: number;
  beforeStart?: number;
  afterStart?: number;
  overlapped?: number;
  alone?: number;
  aloneSecs?: number;
}

/** A call, as a start is matched with it. */
interface Started {
  session: string;
  agent: string;
  id: string | null;
  tool: string | null;
  t: number | null;
  end: number | null;
}

/** Seconds as an answer gives them. */
export const tenth = (n: number) => Math.round(n * 10) / 10;

/** The starts read, each by its call's session, agent and id. */
export class StartsRead {
  /** Each call's start; null where its records contradict each other. */
  private readonly starts = new Map<string, { t: number; tool: string | null } | null>();
  /** When each call seen was made. */
  private readonly made = new Map<string, number | null>();

  /** Takes a start, or a call; any other record says nothing of a start. */
  see(r: SourceRecord): void {
    if (r.type === "start") {
      if (r.call !== null && r.t !== null) this.start(`${r.session}\0${r.agent}\0${r.call}`, { t: r.t, tool: r.tool });
    } else if (r.type === "call" && r.id !== null) {
      // Two calls of one id: a start names neither.
      const key = `${r.session}\0${r.agent}\0${r.id}`,
        had = this.made.get(key);
      if (had === undefined) this.made.set(key, r.t);
      else if (had !== r.t) this.starts.set(key, null);
    }
  }

  private start(key: string, s: { t: number; tool: string | null } | null): void {
    const had = this.starts.get(key);
    if (had === undefined || s === null) this.starts.set(key, s);
    else if (had && (had.t !== s.t || had.tool !== s.tool)) this.starts.set(key, null);
  }

  /** Whether what was read of a call contradicts itself on its start: two
   * starts that differ, or two calls of its id. */
  contradicted(session: string, agent: string, call: string): boolean {
    return this.starts.get(`${session}\0${agent}\0${call}`) === null;
  }

  /** Takes the starts read of another copy of the same sessions. */
  join(other: StartsRead): void {
    for (const [key, s] of other.starts) this.start(key, s);
  }

  /** A call's seconds either side of its start; null where no start is
   * read, or where the records contradict it: two starts at two times, a
   * start before the request or after the result, or of another tool. */
  of(c: Started): Split | null {
    if (c.id === null || c.t === null) return null;
    const s = this.starts.get(`${c.session}\0${c.agent}\0${c.id}`);
    if (!s || s.t < c.t || (c.end !== null && s.t > c.end)) return null;
    if (s.tool !== null && c.tool !== null && s.tool !== c.tool) return null;
    return { beforeStart: s.t - c.t, ...(c.end !== null && { afterStart: c.end - s.t }) };
  }

  clear(): void {
    this.starts.clear();
    this.made.clear();
  }
}

/** A split as an answer gives it, to a tenth of a second. */
export const shownSplit = (s: Split | null | undefined): Partial<Split> =>
  s
    ? {
        beforeStart: tenth(s.beforeStart),
        ...(s.afterStart !== undefined && { afterStart: tenth(s.afterStart) }),
      }
    : {};

/** The splits of some calls, summed; undefined where none has a result.
 * Where no start is known, no seconds before and after are given: they are
 * not 0. `overlapped` is, of a call whose start is not known, the seconds
 * that others overlap. */
export function startsOf(
  calls: readonly { t: number; end: number | null; split?: Split | null; overlapped?: number }[],
): Starts | undefined {
  let known = 0,
    unknown = 0,
    before = 0,
    after = 0,
    shared = 0,
    alone = 0,
    aloneSecs = 0;
  for (const { t, end, split, overlapped = 0 } of calls) {
    if (end === null) continue;
    if (split?.afterStart === undefined) {
      unknown += 1;
      shared += overlapped;
      if (overlapped === 0) {
        alone += 1;
        aloneSecs += end - t;
      }
      continue;
    }
    known += 1;
    before += split.beforeStart;
    after += split.afterStart;
  }
  if (!known && !unknown) return undefined;
  return {
    known,
    unknown,
    ...(known && { beforeStart: tenth(before), afterStart: tenth(after) }),
    ...(unknown && { overlapped: tenth(shared), alone, aloneSecs: tenth(aloneSecs) }),
  };
}
