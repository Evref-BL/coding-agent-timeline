// How long something lasts, in words, as the page and its picture write it.

/** A length of time in seconds, in words: to the tenth under a second, to
 * the second under an hour, else to the minute. A part rounded up to a whole
 * unit carries it: 59.6 s is 1 min, and 59.6 min is 1 h. */
export function durationInWords(s: number): string {
  if (s === 0) return "0 s";
  if (s < 0.95) return `${s.toFixed(1)} s`;
  const seconds = Math.round(s);
  if (seconds < 60) return `${seconds} s`;
  if (seconds < 3600) {
    const m = Math.floor(seconds / 60),
      r = seconds % 60;
    return r ? `${m} min ${r} s` : `${m} min`;
  }
  const minutes = Math.round(s / 60),
    h = Math.floor(minutes / 60),
    m = minutes % 60;
  return m ? `${h} h ${m} min` : `${h} h`;
}
