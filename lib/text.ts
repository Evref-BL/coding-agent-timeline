// Text and values the way the build reads, cuts and compares them: by code
// point, with Unicode's whitespace, line breaks and word characters, numbers
// rounded half to even, and a value's truth as JSON data has it, where an
// empty string, list or object counts as nothing. The page's data depends on
// each of these rules: a different cut or a different space changes a label,
// a failure's pattern or a prompt.

// Whitespace: what `strip` takes off and `\s` matches.
const SPACE = "\\t\\n\\v\\f\\r\\x1c-\\x20\\x85\\xa0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000";
const isSpace = (c: number) =>
  (c >= 9 && c <= 13) ||
  (c >= 0x1c && c <= 0x20) ||
  c === 0x85 ||
  c === 0xa0 ||
  c === 0x1680 ||
  (c >= 0x2000 && c <= 0x200a) ||
  c === 0x2028 ||
  c === 0x2029 ||
  c === 0x202f ||
  c === 0x205f ||
  c === 0x3000;

export function strip(s: string): string {
  let a = 0,
    b = s.length;
  while (a < b && isSpace(s.charCodeAt(a))) a++;
  while (b > a && isSpace(s.charCodeAt(b - 1))) b--;
  return a === 0 && b === s.length ? s : s.slice(a, b);
}

export function lstrip(s: string): string {
  let a = 0;
  while (a < s.length && isSpace(s.charCodeAt(a))) a++;
  return a ? s.slice(a) : s;
}

/** The characters given taken off both ends. */
export function stripChars(s: string, chars: string): string {
  let a = 0,
    b = s.length;
  while (a < b && chars.includes(s[a])) a++;
  while (b > a && chars.includes(s[b - 1])) b--;
  return s.slice(a, b);
}

const isBreak = (c: number) =>
  c === 10 ||
  c === 13 ||
  c === 11 ||
  c === 12 ||
  c === 0x1c ||
  c === 0x1d ||
  c === 0x1e ||
  c === 0x85 ||
  c === 0x2028 ||
  c === 0x2029;

/** The lines of a text, on any line break, without a last empty one. */
export function splitLines(s: string): string[] {
  const out: string[] = [];
  let start = 0,
    i = 0;
  while (i < s.length) {
    const c = s.charCodeAt(i);
    if (isBreak(c)) {
      out.push(s.slice(start, i));
      i += c === 13 && s.charCodeAt(i + 1) === 10 ? 2 : 1;
      start = i;
    } else i++;
  }
  if (start < s.length) out.push(s.slice(start));
  return out;
}

const isHigh = (c: number) => c >= 0xd800 && c <= 0xdbff;
const isLow = (c: number) => c >= 0xdc00 && c <= 0xdfff;

/** The first n characters, an emoji counting as one. */
export function cut(s: string, n: number): string {
  if (s.length <= n) return s;
  let i = 0;
  for (let k = 0; k < n && i < s.length; k++) {
    i += isHigh(s.charCodeAt(i)) && isLow(s.charCodeAt(i + 1)) ? 2 : 1;
  }
  return s.slice(0, i);
}

/** The last n characters. */
export function cutEnd(s: string, n: number): string {
  const all = Array.from(s);
  return all.length <= n ? s : all.slice(all.length - n).join("");
}

const SPACES = new RegExp(`[${SPACE}\\ufeff]+`, "g");
/** A text on one line. */
export const oneLine = (s: string): string => strip(s.replace(SPACES, " "));

/** A text on one line, cut to n characters, with an ellipsis where it was. */
export function brief(v: unknown, n = 90): string {
  const line = oneLine(truthy(v) ? show(v) : ""),
    head = cut(line, n);
  return head.length < line.length ? strip(head) + "…" : line;
}

/** Where in a sorted list a value goes: before its equals (left), or after. */
export function bisect(xs: number[], x: number, right: boolean): number {
  let lo = 0,
    hi = xs.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (right ? x < xs[mid] : !(xs[mid] < x)) hi = mid;
    else lo = mid + 1;
  }
  return lo;
}

/** How many characters, an emoji counting as one. */
export function length(s: string): number {
  let n = s.length;
  for (let i = 0; i < s.length - 1; i++) {
    if (isHigh(s.charCodeAt(i)) && isLow(s.charCodeAt(i + 1))) {
      n--;
      i++;
    }
  }
  return n;
}

// Strings in order of their characters' code points, which differs from
// JavaScript's own order once an emoji meets a character from U+E000 on.
const unit = (u: number) => (u < 0xd800 ? u : u < 0xe000 ? u + 0x2000 : u - 0x800);

export function compareStrings(a: string, b: string): number {
  if (a === b) return 0;
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) {
    const x = a.charCodeAt(i),
      y = b.charCodeAt(i);
    if (x !== y) return unit(x) - unit(y);
  }
  return a.length - b.length;
}

/** Names in order, in any case first. */
export const byName = (x: string, y: string) => {
  const a = x.toLowerCase(),
    b = y.toLowerCase();
  return a < b ? -1 : a > b ? 1 : x < y ? -1 : x > y ? 1 : 0;
};

/** What `compare` orders: strings, numbers, and lists of them. */
export type Comparable = string | number | boolean | null | readonly Comparable[];

/** Strings, numbers and lists of them, compared item by item. */
export function compare(a: Comparable, b: Comparable): number {
  if (Array.isArray(a)) {
    const bs = b as readonly Comparable[];
    for (let i = 0; i < Math.min(a.length, bs.length); i++) {
      const c = compare(a[i], bs[i]);
      if (c) return c;
    }
    return a.length - bs.length;
  }
  if (typeof a === "string") return compareStrings(a, b as string);
  return (a as number) < (b as number) ? -1 : (a as number) > (b as number) ? 1 : 0;
}

export const sorted = <T>(xs: Iterable<T>, key: (x: T) => Comparable = (x) => x as Comparable): T[] =>
  [...xs].sort((a, b) => compare(key(a), key(b)));

/** Numbers to the nearest whole, half to even: 0.5 to 0, 1.5 to 2. */
export function roundEven(x: number): number {
  const f = Math.floor(x),
    d = x - f;
  return d > 0.5 ? f + 1 : d < 0.5 ? f : f % 2 === 0 ? f : f + 1;
}

/** A number to n decimals, an exact half to the even digit. */
export function roundTo(x: number, n: number): number {
  if (!Number.isFinite(x) || x === 0 || Math.abs(x) >= 1e21) return x;
  // oxlint-disable-next-line number-arg-out-of-range -- toFixed takes up to 100 digits since ES2018
  const exact = Math.abs(x).toFixed(100).split(".");
  const frac = exact[1];
  if (frac[n] !== "5" || !/^0*$/.test(frac.slice(n + 1))) return Number(x.toFixed(n));
  const last = Number(n ? frac[n - 1] : exact[0].at(-1));
  const r = last % 2 === 0 ? Number(exact[0] + "." + frac.slice(0, n)) : Number(Math.abs(x).toFixed(n));
  return x < 0 ? -r : r;
}

/** A JSON text's value, else the text. */
export function jsonOr(s: string): unknown {
  try {
    return JSON.parse(s);
  } catch {
    return s;
  }
}

/** A JSON object, as the build reads one: any of its keys may hold anything. */
export type Dict = Record<string, unknown>;

export const isDict = (v: unknown): v is Dict => v !== null && typeof v === "object" && !Array.isArray(v);

/** Whether a value says something: not null, false, 0, nor an empty string,
 * list or object. */
export function truthy(v: unknown): boolean {
  if (Array.isArray(v)) return v.length > 0;
  if (isDict(v)) {
    for (const _ in v) return true;
    return false;
  }
  return Boolean(v);
}

/** The first of the values that is a string and not empty, else empty: a
 * text as the transcripts hold it, where any value may be anything. */
export const firstText = (...values: unknown[]): string =>
  values.find((v): v is string => typeof v === "string" && v !== "") ?? "";

/** The first value that says something, else the last one. */
export function or<T>(...values: T[]): T {
  for (let i = 0; i < values.length - 1; i++) if (truthy(values[i])) return values[i];
  return values[values.length - 1];
}

/** A whole number's digits, or a fraction's shortest form that reads back
 * the same: 1e-05, 0.25, 1e+16. */
export function floatText(x: number): string {
  if (Number.isNaN(x)) return "nan";
  if (!Number.isFinite(x)) return x > 0 ? "inf" : "-inf";
  if (x === 0) return Object.is(x, -0) ? "-0.0" : "0.0";
  const [mant, e] = x.toExponential().split("e");
  const exp = Number(e);
  if (exp < -4 || exp >= 16) return `${mant}e${exp < 0 ? "-" : "+"}${String(Math.abs(exp)).padStart(2, "0")}`;
  const s = String(x);
  return s.includes(".") ? s : s + ".0";
}

const numberText = (x: number) => (Number.isInteger(x) ? BigInt(x).toString() : floatText(x));

const UNPRINTABLE = /[\p{Cc}\p{Cf}\p{Cs}\p{Co}\p{Cn}\p{Zl}\p{Zp}\p{Zs}]/u;

/** A string as code writes it: 'text', escapes and all. */
function quoted(s: string): string {
  const q = s.includes("'") && !s.includes('"') ? '"' : "'";
  let out = q;
  for (const ch of s) {
    const c = ch.codePointAt(0)!;
    if (ch === q || ch === "\\") out += "\\" + ch;
    else if (ch === "\t") out += "\\t";
    else if (ch === "\n") out += "\\n";
    else if (ch === "\r") out += "\\r";
    else if (c < 0x20 || c === 0x7f) out += "\\x" + c.toString(16).padStart(2, "0");
    else if (c < 0x7f || !UNPRINTABLE.test(ch)) out += ch;
    else if (c <= 0xff) out += "\\x" + c.toString(16).padStart(2, "0");
    else if (c <= 0xffff) out += "\\u" + c.toString(16).padStart(4, "0");
    else out += "\\U" + c.toString(16).padStart(8, "0");
  }
  return out + q;
}

function written(v: unknown): string {
  if (typeof v === "string") return quoted(v);
  if (Array.isArray(v)) return "[" + v.map(written).join(", ") + "]";
  if (isDict(v))
    return (
      "{" +
      Object.entries(v)
        .map(([k, x]) => `${quoted(k)}: ${written(x)}`)
        .join(", ") +
      "}"
    );
  return show(v);
}

/** A value as text, as a label shows it: a string itself, None, True, 1.5,
 * a list or an object as code writes it. */
export function show(v: unknown): string {
  if (typeof v === "string") return v;
  if (v === null || v === undefined) return "None";
  if (v === true) return "True";
  if (v === false) return "False";
  if (typeof v === "number") return numberText(v);
  return written(v);
}

const ESCAPES: Record<string, string> = {
  '"': '\\"',
  "\\": "\\\\",
  "\n": "\\n",
  "\r": "\\r",
  "\t": "\\t",
  "\b": "\\b",
  "\f": "\\f",
};
const escape = (ch: string) => ESCAPES[ch] ?? "\\u" + ch.charCodeAt(0).toString(16).padStart(4, "0");

/** JSON with a space after each `,` and `:`, and, with `ascii`, every
 * character past ASCII escaped: the form a failure's message and a call's
 * arguments are kept in. */
export function dumps(v: unknown, { ascii = true }: { ascii?: boolean } = {}): string {
  if (v === null || v === undefined) return "null";
  if (v === true) return "true";
  if (v === false) return "false";
  if (typeof v === "number") {
    if (Number.isNaN(v)) return "NaN";
    if (!Number.isFinite(v)) return v > 0 ? "Infinity" : "-Infinity";
    return numberText(v);
  }
  // oxlint-disable-next-line no-control-regex -- JSON escapes the control characters
  if (typeof v === "string") return '"' + v.replace(ascii ? /[\\"]|[^\x20-\x7e]/g : /[\x00-\x1f\\"]/g, escape) + '"';
  if (Array.isArray(v)) return "[" + v.map((x) => dumps(x, { ascii })).join(", ") + "]";
  return (
    "{" +
    Object.entries(v as Dict)
      .map(([k, x]) => `${dumps(k, { ascii })}: ${dumps(x, { ascii })}`)
      .join(", ") +
    "}"
  );
}

// Patterns. A pattern is written in JavaScript's syntax, and reads as the
// build has always read it: \w is a letter, digit or underscore of any
// script, \d any decimal digit, \s any whitespace above, \b a boundary of
// such words; `.` is any character but a newline, every character with the
// `s` flag; `$` is the end, or just before a last newline; `^` and `$` also
// meet every line with the `m` flag. The flags are i, s and m.
const WORD = "\\p{L}\\p{N}_";
const DIGIT = "\\p{Nd}";
const IN_CLASS: Record<string, string> = { w: WORD, d: DIGIT, s: SPACE };
const OUTSIDE: Record<string, string> = {
  w: `[${WORD}]`,
  W: `[^${WORD}]`,
  d: `[${DIGIT}]`,
  D: `[^${DIGIT}]`,
  s: `[${SPACE}]`,
  S: `[^${SPACE}]`,
  b: `(?:(?<=[${WORD}])(?![${WORD}])|(?<![${WORD}])(?=[${WORD}]))`,
  B: `(?:(?<=[${WORD}])(?=[${WORD}])|(?<![${WORD}])(?![${WORD}]))`,
};
const SYNTAX = "^$\\.*+?()[]{}|/";

function translate(src: string, flags: string): string {
  const dotall = flags.includes("s"),
    lines = flags.includes("m");
  let out = "",
    inClass = false;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (ch === "\\") {
      const next = src[++i];
      if (inClass && next in IN_CLASS) out += IN_CLASS[next];
      else if (!inClass && next in OUTSIDE) out += OUTSIDE[next];
      else if (/[A-Za-z0-9]/.test(next) || SYNTAX.includes(next) || (inClass && next === "-")) out += "\\" + next;
      else out += next;
    } else if (inClass) {
      if (ch === "]") inClass = false;
      out += ch;
    } else if (ch === "[") {
      inClass = true;
      out += ch;
      if (src[i + 1] === "^") out += src[++i];
    } else if (ch === ".") out += dotall ? "[\\s\\S]" : "[^\\n]";
    else if (ch === "$") out += lines ? "(?=\\n|(?![\\s\\S]))" : "(?=\\n?(?![\\s\\S]))";
    else if (ch === "^") out += lines ? "(?<![^\\n])" : "^";
    else out += ch;
  }
  return out;
}

/** A pattern's characters escaped, to match them as they are. */
export const escapePattern = (s: string) => s.replace(/[\\^$.*+?()[\]{}|/]/g, "\\$&");

export class Pattern {
  readonly source: string;
  readonly flags: string;
  readonly re: RegExp;
  private sticky?: RegExp;
  private whole?: RegExp;
  private global?: RegExp;

  constructor(source: string, flags = "") {
    this.source = translate(source, flags);
    this.flags = flags.includes("i") ? "ui" : "u";
    this.re = new RegExp(this.source, this.flags);
  }

  /** The first match anywhere, or null. */
  search(s: string): RegExpExecArray | null {
    return this.re.exec(s);
  }

  /** A match at the start, or null. */
  match(s: string): RegExpExecArray | null {
    this.sticky ??= new RegExp(this.source, this.flags + "y");
    this.sticky.lastIndex = 0;
    return this.sticky.exec(s);
  }

  /** A match of the whole string, or null. */
  fullmatch(s: string): RegExpExecArray | null {
    this.whole ??= new RegExp(`^(?:${this.source})$`, this.flags);
    return this.whole.exec(s);
  }

  /** Every match, in order. */
  all(s: string): RegExpStringIterator<RegExpExecArray> {
    this.global ??= new RegExp(this.source, this.flags + "g");
    return s.matchAll(this.global);
  }

  /** Each match replaced: `\1` in the replacement is the first group. */
  sub(replacement: string, s: string): string {
    this.global ??= new RegExp(this.source, this.flags + "g");
    return s.replace(this.global, (...m) =>
      replacement.replace(
        /\\(?:(\d+)|g<(\d+)>)/g,
        (_, a?: string, b?: string) => (m[Number(a ?? b)] as string | undefined) ?? "",
      ),
    );
  }
}
