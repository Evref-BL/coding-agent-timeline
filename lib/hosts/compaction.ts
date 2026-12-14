// A Claude Code compaction's request, which its transcript does not count:
// estimated from the records around it, where telemetry does not say it.
// Measured on one compaction with telemetry: the request sends the
// conversation as the previous request left it, preTokens, from the cache
// while it is warm, then the instruction to summarize, uncached; it writes
// the summary.

/** Tokens of the instruction to summarize, about; measured once, 1,892 on
 * Haiku 5.5. */
export const INSTRUCTION = 1_900;
/** Characters of a summary a token writes, about; measured once, 3.99. */
export const CHARS_PER_TOKEN = 4;
/** How long a cache entry lives, in seconds: an hour where it was written
 * so, else five minutes. */
export const HOUR = 3600,
  FIVE_MINUTES = 300;

/** The agent's previous request: when it was written, its model, the input
 * it sent, of all kinds, its output, and how long the cache it wrote lives. */
export interface Prior {
  t: number;
  model: string | null;
  sent: number;
  output: number;
  ttl: number;
}

/** A compaction, as its record says: when it was written, the tokens before
 * it, how long it took in seconds, and whether its summary was prepared
 * before. */
export interface Boundary {
  t: number;
  before: number;
  took: number;
  prepared: boolean;
}

export interface Estimate {
  model: string | null;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
}

/** What a compaction's request used, about: its input is the context
 * before it, read from the cache while warm and written to it else, and
 * the instruction; its output the summary of `summary` characters, none
 * where its record is not read. The cache is warm where the summary was
 * prepared before, which Claude Code does before the cache expires, or the
 * request came within the previous one's cache lifetime. */
export function estimate(prior: Prior | null, b: Boundary, summary: number | null): Estimate {
  const context = b.before || (prior ? prior.sent + prior.output : 0);
  const warm = b.prepared || (prior !== null && b.t - b.took - prior.t <= prior.ttl);
  const cached = warm ? Math.min(context, prior ? prior.sent : context) : 0;
  return {
    model: prior?.model ?? null,
    input: INSTRUCTION,
    output: summary === null ? 0 : Math.ceil(summary / CHARS_PER_TOKEN),
    cacheRead: cached,
    cacheWrite: context - cached,
  };
}
