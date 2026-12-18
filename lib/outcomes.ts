// What came of the work: each turn's and session's outcome from the calls
// that edited it and checked it, the calls that repeat a failed one, and
// the time spent waiting on slow calls and slow answers. The page and the
// agent commands read them the same way; nothing here needs Node.

export const CHECK_KINDS = ["test", "build", "lint", "types"] as const;
export type CheckKind = (typeof CHECK_KINDS)[number];

/** How a check ended: unclear where nothing tells, as when its command's
 * output went through a pipe, whose status is the pipe's. */
export const CHECK_RESULTS = ["passed", "failed", "unclear"] as const;
export type CheckResult = (typeof CHECK_RESULTS)[number];

/** A call's flags for its work, as the page holds them: 16 it edits the
 * work, 32 a check, its kind's place in CHECK_KINDS in 64 and 128, 256 the
 * check failed, 512 how it ended is unclear; 1024 it makes a failed call
 * again with the same arguments. */
export const workFlags = (edits: boolean, check: CheckKind | null, result: CheckResult | null = null) =>
  (edits ? 16 : 0) |
  (check === null
    ? 0
    : 32 | (CHECK_KINDS.indexOf(check) << 6) | (result === "failed" ? 256 : result === "unclear" ? 512 : 0));

/** The flag of a call made again: see workFlags. */
export const AGAIN = 1024;
/** The flags workFlags and AGAIN give. */
export const WORK_BITS = 2032;

/** The kind of check a call's flags hold, or null. */
export const checkOfFlags = (flags: number): CheckKind | null => (flags & 32 ? CHECK_KINDS[(flags >> 6) & 3] : null);

/** How the check a call's flags hold ended; null where it is none, or has
 * no result. */
export const resultOfFlags = (flags: number): CheckResult | null =>
  !(flags & 32) || flags & 4 ? null : flags & 256 ? "failed" : flags & 512 ? "unclear" : "passed";

/** A page's work flags with its check's kind as this version names it, by
 * the index of the page's name for it in CHECK_KINDS: a kind this version
 * does not know is no check. */
export function workIn(flags: number, kinds: readonly string[]): number {
  if (!(flags & 32)) return flags;
  const at = (CHECK_KINDS as readonly string[]).indexOf(kinds[(flags >> 6) & 3]);
  return at < 0 ? flags & ~(32 | 64 | 128 | 256 | 512) : (flags & ~(64 | 128)) | (at << 6);
}

/** Whether a call's flags say it edited the work: it edits and did not fail. */
export const editedBy = (flags: number) => (flags & 18) === 16;

/** The outcomes, by the order of the rules that give them. */
export const OUTCOMES = ["unfinished", "unedited", "unchecked", "failing", "unclear", "verified"] as const;
export type Outcome = (typeof OUTCOMES)[number];

/** The calls of a page the person declined, by index, from its failures. */
export function declinedOf(d: { fails?: readonly number[]; failClasses?: readonly string[] }): Set<number> {
  const out = new Set<number>();
  const k = d.failClasses?.indexOf("declined") ?? -1;
  if (k < 0 || !d.fails) return out;
  for (let i = 0; i + 3 < d.fails.length; i += 4) if (d.fails[i + 1] === k) out.add(d.fails[i]);
  return out;
}

/** What each outcome means, as the help and the page say it. */
export const OUTCOME_HELP: Record<Outcome, string> = {
  unfinished: "its last call has no result, as when it was stopped or still runs, or the person declined it",
  unedited: "no call edited the work",
  unchecked: "no check ran after the last edit",
  failing: "after the last edit, the last check of some kind failed",
  unclear: "after the last edit, checks ran, and how one ended is not told, as when its output went through a pipe",
  verified: "after the last edit, the last check of each kind passed",
};

/** A call as an outcome reads it: its flags, and whether the person
 * declined it. */
export interface WorkCall {
  flags: number;
  declined?: boolean;
}

/** The outcome of calls in time order: a turn's, its subagents' included,
 * or a session's. The first rule that holds names it. */
export function outcomeOf(calls: readonly WorkCall[]): Outcome {
  const last = calls.at(-1);
  if (last && (last.flags & 4 || last.declined)) return "unfinished";
  let edit = -1;
  calls.forEach((c, i) => {
    if (editedBy(c.flags)) edit = i;
  });
  if (edit < 0) return "unedited";
  // The last check of each kind after the last edit, as it ended; a check
  // the person declined did not run.
  const lastOf = new Map<CheckKind, CheckResult>();
  for (let i = edit + 1; i < calls.length; i++) {
    const kind = checkOfFlags(calls[i].flags),
      result = resultOfFlags(calls[i].flags);
    if (kind !== null && result !== null && !calls[i].declined) lastOf.set(kind, result);
  }
  if (!lastOf.size) return "unchecked";
  const results = [...lastOf.values()];
  return results.includes("failed") ? "failing" : results.includes("unclear") ? "unclear" : "verified";
}

/** A call as repeats read it: who made it, in which turn, what it was, and
 * how it ended. `args` keys its whole arguments where they are known; where
 * they are not, as in a page, `again` says whether its arguments are those
 * of the failed call its tool and detail match, as the build found. */
export interface Step {
  agent: string | number;
  turn: string | number | null;
  tool: string | number;
  detail: string | number;
  failed: boolean;
  edits: boolean;
  args?: string;
  again?: boolean;
}

/** A call that repeats a failed one: the one it repeats, whether anything
 * was edited between them, by any agent of the turn, and its attempt, 2 for
 * the first repeat. */
export interface Repeat {
  of: number;
  edited: boolean;
  attempt: number;
}

/** How many of an agent's next calls a repeat may come in. */
export const REPEAT_WITHIN = 5;

/** The repeats among calls in time order: a later call of the same agent,
 * in the same turn, among its next REPEAT_WITHIN calls, the first with the
 * same tool and detail as a failed call, where its arguments are the same
 * too. By call, null where it repeats none. */
export function repeatsOf(steps: readonly Step[]): (Repeat | null)[] {
  const out: (Repeat | null)[] = steps.map(() => null);
  const byAgent = new Map<string, number[]>();
  steps.forEach((s, i) => {
    const key = `${s.agent}\0${s.turn}`;
    const list = byAgent.get(key);
    if (list) list.push(i);
    else byAgent.set(key, [i]);
  });
  // Where an edit was made in each turn, to tell whether one came between.
  const edits = new Map<string | number | null, number[]>();
  steps.forEach((s, i) => {
    if (s.edits) {
      const list = edits.get(s.turn);
      if (list) list.push(i);
      else edits.set(s.turn, [i]);
    }
  });
  const editedBetween = (turn: string | number | null, a: number, b: number) =>
    (edits.get(turn) ?? []).some((i) => i > a && i < b);
  for (const list of byAgent.values())
    list.forEach((i, n) => {
      const s = steps[i];
      if (!s.failed) return;
      for (const j of list.slice(n + 1, n + 1 + REPEAT_WITHIN)) {
        const r = steps[j];
        if (r.tool !== s.tool || r.detail !== s.detail) continue;
        const same = s.args !== undefined && r.args !== undefined ? s.args === r.args : r.again === true;
        if (same && out[j] === null)
          out[j] = { of: i, edited: editedBetween(s.turn, i, j), attempt: (out[i]?.attempt ?? 1) + 1 };
        break;
      }
    });
  return out;
}

/** The thresholds of a slow call and of a slow answer, in seconds. */
export const SLOW_CALL = 30;
export const SLOW_ANSWER = 60;

/** A call as waits read it: who made it, in which turn, when it started and
 * ended, where it has a result, and whether it waits for the person, as a
 * question or a call they declined, or for subagents, which no wait of the
 * agent's is. */
export interface Timed {
  agent: string | number;
  turn: string | number | null;
  start: number;
  end: number | null;
  waits: boolean;
}

/** By call: its own seconds where it is a slow call, and the model's seconds
 * before it where that answer was slow, each 0 where not. `from` gives the
 * time an agent's turn opened, its prompt's or its task's, where known. */
export function waitsOf(
  calls: readonly Timed[],
  from: (agent: string | number, turn: string | number | null) => number | null,
): { call: number; answer: number }[] {
  const out = calls.map(() => ({ call: 0, answer: 0 }));
  const since = new Map<string, number | null>();
  calls.forEach((c, i) => {
    if (c.end !== null && !c.waits && c.end - c.start >= SLOW_CALL) out[i].call = c.end - c.start;
    const key = `${c.agent}\0${c.turn}`;
    const before = since.has(key) ? since.get(key)! : from(c.agent, c.turn);
    if (before !== null && c.start - before >= SLOW_ANSWER) out[i].answer = c.start - before;
    // Calls made at once: the model answers after the last of them ends.
    const ended = c.end ?? c.start;
    since.set(key, before === null ? ended : Math.max(before, ended));
  });
  return out;
}

/** The seconds of the spans [from, to], each moment counted once: calls
 * made at once and subagents overlap. */
export function wallOf(spans: [number, number][]): number {
  let total = 0,
    end = -Infinity;
  for (const [a, b] of spans.sort((x, y) => x[0] - y[0])) {
    if (b > end) total += b - Math.max(a, end);
    end = Math.max(end, b);
  }
  return total;
}
