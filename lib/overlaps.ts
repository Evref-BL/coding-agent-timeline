// How much of a call's seconds other calls of its session overlap. Where no
// start is noted, that says how much of them the call may not have used
// itself: it does not say that the call waited, nor for what.
import { onlyWaits } from "./calls.ts";
import type { SourceRecord } from "./sources.ts";

/** A call with a result, by its agent and id. */
interface Span {
  key: string;
  t: number;
  end: number;
}

/** A session's calls by when they were made, and at each the latest end of
 * those up to it. */
interface Spans {
  list: Span[];
  reach: number[];
}

/** The calls read of each session, whatever a filter keeps of them. A call
 * that only waits, as for a subagent or for the calls a script makes,
 * overlaps all that they do, and one without a result has no known end:
 * neither counts as another call. */
export class Overlaps {
  private readonly open = new Map<string, Map<string, { t: number; end: number | null }>>();
  private readonly sorted = new Map<string, Spans>();

  /** Takes a call, or a result; any other record says nothing here. */
  see(r: SourceRecord): void {
    if (r.type === "call") {
      if (r.id === null || r.name === null || r.t === null || onlyWaits(r.name, r.input)) return;
      let calls = this.open.get(r.session);
      if (!calls) this.open.set(r.session, (calls = new Map()));
      const key = `${r.agent}\0${r.id}`;
      if (!calls.has(key)) calls.set(key, { t: r.t, end: null });
    } else if (r.type === "result" && r.call !== null && r.t !== null) {
      const c = this.open.get(r.session)?.get(`${r.agent}\0${r.call}`);
      if (c) c.end ??= r.t;
    }
  }

  /** The seconds of a call, from `t` to `end`, that at least one other call
   * of its session overlaps. */
  of({ session, agent, id, t, end }: { session: string; agent: string; id: string | null; t: number; end: number }) {
    const { list, reach } = this.spansOf(session);
    const own = `${agent}\0${id}`;
    // The first call that may end after this one is made.
    let from = 0;
    for (let to = list.length; from < to;) {
      const mid = (from + to) >> 1;
      if (reach[mid] > t) to = mid;
      else from = mid + 1;
    }
    let shared = 0,
      until = t;
    for (let i = from; i < list.length && list[i].t < end; i++) {
      const o = list[i];
      if (o.key === own || o.end <= until) continue;
      const stop = Math.min(o.end, end);
      shared += stop - Math.max(o.t, until);
      until = stop;
      if (until >= end) break;
    }
    return shared;
  }

  private spansOf(session: string): Spans {
    const had = this.sorted.get(session);
    if (had) return had;
    const list = [...(this.open.get(session) ?? [])]
      .flatMap(([key, { t, end }]) => (end !== null && end > t ? [{ key, t, end }] : []))
      .sort((a, b) => a.t - b.t);
    let latest = -Infinity;
    const spans = { list, reach: list.map((s) => (latest = Math.max(latest, s.end))) };
    this.sorted.set(session, spans);
    return spans;
  }
}
