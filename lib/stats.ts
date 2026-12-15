// Statistics for skewed figures, such as a few tens of pull requests or
// thousands of turns: medians with their intervals, and Kaplan–Meier for a
// time some units have not reached yet. An answer is the same each time: a
// median's interval comes from the ranked values, and the bootstrap's
// resamples from a fixed seed.

/** How many units an interval needs: under six, no pair of ranked values
 * holds the median 95% of the time. And how many resamples the bootstrap
 * takes. */
export const MIN_UNITS = 6;
export const RESAMPLES = 2000;

/** Numbers in [0, 1) from a seed, the same for the same seed: mulberry32. */
function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** The q-quantile of values sorted in ascending order, between the two
 * nearest where it falls between them; Infinity stays Infinity. */
function quantile(sorted: readonly number[], q: number): number {
  const at = (sorted.length - 1) * q,
    lo = Math.floor(at),
    hi = Math.ceil(at);
  if (lo === hi || sorted[lo] === sorted[hi]) return sorted[lo];
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (at - lo);
}

/** The median of numbers: the mean of the middle two for an even count. */
export function median(xs: readonly number[]): number {
  const s = [...xs].sort((a, b) => a - b),
    m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

/**
 * The 95% interval of the median of `xs`, from the values ranked: the k-th
 * smallest and the k-th largest, k the most for which fewer than k of n
 * coin tosses come up heads 2.5% of the time or less. The median lies
 * between them at least 95% of the time, whatever the values' spread, and
 * it takes a sort, not thousands of resamples. Null under MIN_UNITS.
 */
export function medianInterval(xs: readonly number[]): [low: number, high: number] | null {
  const n = xs.length,
    all = n * Math.LN2;
  // The chance of fewer than k heads, and the log of n choose k.
  let below = 0,
    logChoose = 0,
    k = 0;
  while (k < n / 2) {
    const exactly = Math.exp(logChoose - all);
    if (below + exactly > 0.025) break;
    below += exactly;
    logChoose += Math.log(n - k) - Math.log(k + 1);
    k++;
  }
  if (k === 0) return null;
  const sorted = [...xs].sort((a, b) => a - b);
  return [sorted[k - 1], sorted[n - k]];
}

/**
 * The 95% interval of a share, `k` of `n` units: Wilson's, which stays in
 * 0 to 1 and holds for shares near either end. Null under MIN_UNITS.
 */
export function shareInterval(k: number, n: number): [low: number, high: number] | null {
  if (n < MIN_UNITS) return null;
  const z = 1.959964,
    p = k / n,
    zz = (z * z) / n,
    mid = (p + zz / 2) / (1 + zz),
    half = (z * Math.sqrt((p * (1 - p)) / n + zz / (4 * n))) / (1 + zz);
  return [Math.max(0, mid - half), Math.min(1, mid + half)];
}

/**
 * A 95% percentile-bootstrap interval of a statistic over units: the
 * statistic of each resample, the units drawn with replacement, and the
 * 2.5% and 97.5% quantiles of those. A resample whose statistic is null, as
 * a time not reached yet, counts above every other: an end that falls among
 * them is null, open.
 */
export function interval<T>(
  units: readonly T[],
  stat: (sample: T[]) => number | null,
  seed = 1,
): [low: number | null, high: number | null] {
  const next = seeded(seed);
  const values: number[] = [];
  for (let b = 0; b < RESAMPLES; b++) {
    const sample = units.map(() => units[Math.floor(next() * units.length)]);
    values.push(stat(sample) ?? Infinity);
  }
  values.sort((a, b) => a - b);
  const end = (q: number) => {
    const v = quantile(values, q);
    return Number.isFinite(v) ? v : null;
  };
  return [end(0.025), end(0.975)];
}

/** A unit's time, and whether its event came then, else it was censored:
 * still waiting when it was last seen. */
export type Observed = [t: number, event: boolean];

/**
 * The Kaplan–Meier estimate's q-quantile of the time to an event: the
 * first time at which the share of units not reached yet falls to 1 - q
 * or below; null where it never does among the times seen. An event comes
 * before a censoring at the same time.
 */
export function timeTo(observed: readonly Observed[], q: number): number | null {
  const sorted = [...observed].sort((a, b) => a[0] - b[0] || Number(b[1]) - Number(a[1]));
  let share = 1,
    atRisk = sorted.length;
  for (let i = 0; i < sorted.length;) {
    const t = sorted[i][0];
    let events = 0,
      gone = 0;
    for (; i < sorted.length && sorted[i][0] === t; i++) {
      gone++;
      if (sorted[i][1]) events++;
    }
    if (events) {
      share *= 1 - events / atRisk;
      if (share <= 1 - q + 1e-9) return t;
    }
    atRisk -= gone;
  }
  return null;
}
