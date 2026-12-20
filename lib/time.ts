// Times: an ISO 8601 time as seconds since the epoch, and days.

const ISO =
  /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:[.,](\d+))?)?)?([+-]\d{2}:?\d{2}(?::?\d{2})?)?$/;

/** Seconds since the epoch, to the microsecond, of a time such as
 * 2026-11-29T13:34:12.345Z; a time with no offset is local. */
export function when(s: unknown): number {
  const m = ISO.exec(String(s).replaceAll("Z", "+00:00"));
  if (!m) throw new Error(`not an ISO 8601 time: ${JSON.stringify(s)}`);
  const [, y, mo, d, h = "0", mi = "0", sec = "0", frac = "", off] = m;
  const micro = Number((frac + "000000").slice(0, 6));
  let whole;
  if (off) {
    const [, sign, oh, om, os = "0"] = /([+-])(\d{2}):?(\d{2})(?::?(\d{2}))?/.exec(off)!;
    whole =
      Date.UTC(+y, +mo - 1, +d, +h, +mi, +sec) / 1000 -
      (sign === "-" ? -1 : 1) * (Number(oh) * 3600 + Number(om) * 60 + Number(os));
  } else {
    whole = new Date(+y, +mo - 1, +d, +h, +mi, +sec).getTime() / 1000;
  }
  return (whole * 1e6 + micro) / 1e6;
}

/** when(s), or null when s is no ISO 8601 time. */
export function timeOf(s: unknown): number | null {
  try {
    return when(s);
  } catch {
    return null;
  }
}

/** A number of two digits at least: 09. */
export const pad = (n: number) => String(n).padStart(2, "0");

/** The local time's offset from UTC at a time in seconds: +01:00. */
export function offsetOf(seconds: number): string {
  const off = -new Date(Math.floor(seconds) * 1000).getTimezoneOffset();
  return `${off < 0 ? "-" : "+"}${pad(Math.floor(Math.abs(off) / 60))}:${pad(Math.abs(off) % 60)}`;
}

/** The local hour of a time in seconds, with its offset, which tells apart
 * the hour a clock change repeats: 2026-12-03T09+01:00. */
export function localHour(seconds: number): string {
  return `${localDay(seconds)}T${pad(new Date(seconds * 1000).getHours())}${offsetOf(seconds)}`;
}

/** The local time zone, as IANA names it: Europe/Paris. */
export const localZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

/** The local day of a time in seconds: 2026-12-03. */
export function localDay(seconds: number): string {
  const d = new Date(seconds * 1000);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** A time's ISO week, local, such as 2026-W49. */
export function isoWeek(t: number): string {
  const d = new Date(t * 1000);
  const day = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  const dow = (day.getDay() + 6) % 7;
  day.setDate(day.getDate() - dow + 3); // the week's Thursday names its year
  const first = new Date(day.getFullYear(), 0, 4);
  const week = 1 + Math.round(((day.getTime() - first.getTime()) / 86400000 - 3 + ((first.getDay() + 6) % 7)) / 7);
  return `${day.getFullYear()}-W${pad(week)}`;
}

/** A day such as 2026-10-01 as a count of days, or null when it is none. */
export function dayNumber(s: string): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (!m) return null;
  const t = Date.UTC(+m[1], +m[2] - 1, +m[3]);
  const back = new Date(t);
  if (back.getUTCFullYear() !== +m[1] || back.getUTCMonth() !== +m[2] - 1 || back.getUTCDate() !== +m[3]) return null;
  return t / 86400000;
}

export const dayText = (n: number) => new Date(n * 86400000).toISOString().slice(0, 10);

/** The day in UTC that holds the start of the local day `day`, such as
 * 2026-11-02: the day before, east of UTC. */
export function utcDayOf(day: string): string {
  return dayText(Math.floor(new Date(`${day}T00:00:00`).getTime() / 86400000));
}
