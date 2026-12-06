// The page's address: #view=FROM..TO&mark=REF&mark=REF&ref=REF, each part
// URL-encoded. An earlier page's #ref=REF reads the same.

/** What an address asks: the range to show, in seconds since the epoch, the
 * references to mark, and the one to open; null for an address that asks
 * none of them. */
export interface Asked {
  view: [number, number] | null;
  marks: string[];
  ref: string | null;
}

/** A time of the address, in seconds since the epoch: a day at its local
 * midnight, or at the next as an end; a time with no zone, local. */
function timeOf(text: string, end: boolean): number | null {
  const v = text.trim();
  const day = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v);
  const t = day ? new Date(+day[1], +day[2] - 1, +day[3] + (end ? 1 : 0)).getTime() : Date.parse(v);
  return Number.isFinite(t) ? t / 1000 : null;
}

/** The range FROM..TO, or FROM/TO, of the address; null where it is none. */
function rangeOf(text: string): [number, number] | null {
  const m = /^(.+?)(?:\.\.|\/)(.+)$/.exec(text.trim());
  if (!m) return null;
  const a = timeOf(m[1], false),
    b = timeOf(m[2], true);
  return a !== null && b !== null && b > a ? [a, b] : null;
}

export function readAddress(hash: string): Asked | null {
  const asked: Asked = { view: null, marks: [], ref: null };
  // A part starts where a name the address takes follows a &: a reference
  // left unencoded keeps the & it holds.
  for (const part of hash.replace(/^#/, "").split(/&(?=(?:view|mark|ref)=)/)) {
    const m = /^(view|mark|ref)=(.+)$/s.exec(part);
    if (!m) continue;
    let value: string;
    try {
      value = decodeURIComponent(m[2]);
    } catch {
      continue;
    }
    if (m[1] === "view") asked.view = rangeOf(value) ?? asked.view;
    else if (m[1] === "mark") asked.marks.push(value);
    else asked.ref = value;
  }
  return asked.view || asked.marks.length || asked.ref ? asked : null;
}
