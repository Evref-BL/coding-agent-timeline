// What a person changes before sharing: one item left out, or one text
// replaced, each named by a reference as the tools and the panel give it. The
// page's export applies them, and so does `page` as it builds. The page
// bundles this file: it imports nothing that the page does not hold.
import type { PageData } from "./data.ts";

/** Of a turn, which text a change is of: its prompt, its answer, or a
 * message its agent wrote before the answer, whose whole text is `find`. A
 * message is named by its text: its place moves as a window cuts a turn. */
export type Part = "prompt" | "answer" | "message";

/** A change. Where `find` is given, each place that holds it is replaced by
 * `text`, or taken out where there is none. Else, with no `text`, its item is
 * left out: a commit, a pull request or a release whole, a turn's text or a
 * session's title emptied; with one, its text is replaced whole. Of a turn,
 * `part` names its texts; with none, a replacement is of its prompt, and what
 * is left out or found is in all its texts. */
export interface Change {
  ref: string;
  part?: Part;
  find?: string;
  text?: string;
}

type Prompt = PageData["prompts"][number];

/** A place in a text, from its start to its end, and what takes its place. */
type Span = [start: number, end: number, to: string];

/** A text a change took out and what took its place: a passage found, or a
 * whole text, with the turn it was of, if any. */
interface Taken {
  from: string;
  to: string;
  found: boolean;
  turn?: number;
}

/** What changes make of a data's items, by their place in it: the turns and
 * the session titles changed, the commits' and pull requests' new subjects
 * (null for one left out), the releases left out, and the changes that name
 * nothing in it or find nothing there. `said` gives any other text of the
 * data with what the changes took out taken out of it too, and `saidIn` a
 * text of a turn, by its place; so are the texts of a changed item that no
 * change made. */
export interface Edits {
  prompts: Map<number, Prompt>;
  titles: Map<number, string>;
  commits: Map<number, string | null>;
  prs: Map<number, string | null>;
  releases: Set<number>;
  unknown: Change[];
  said: (text: string) => string;
  saidIn: (text: string, turn: number) => string;
}

export function editsOf(data: PageData, changes: readonly Change[]): Edits {
  const e: Edits = {
    prompts: new Map(),
    titles: new Map(),
    commits: new Map(),
    prs: new Map(),
    releases: new Set(),
    unknown: [],
    said: (text) => text,
    saidIn: (text) => text,
  };
  const taken: Taken[] = [];
  // Each text the changes make, by its key: as written where a change writes
  // it whole, null where it is left out, else its places found replaced. Each
  // change reads the texts as they were.
  const made = new Map<string, { was: string; whole?: string | null; spans: Span[] }>();
  const turns = new Set<number>();
  const make = (key: string, was: string | undefined, c: Change, turn?: number): boolean => {
    const { find, text, part } = c;
    if (was === undefined || (find !== undefined && !find.trim()) || (part === "message" && was !== find)) return false;
    const m = made.get(key) ?? { was, spans: [] };
    if (find !== undefined && part !== "message") {
      // As words, never inside a word.
      const at = m.spans.length,
        edges = [wordy(first(find)), wordy(last(find))];
      for (let k = was.indexOf(find); k >= 0; k = was.indexOf(find, k + 1))
        if (edged(was, k, k + find.length, edges)) {
          m.spans.push([k, k + find.length, text ?? ""]);
          k += find.length - 1;
        }
      if (m.spans.length === at) return false;
    } else {
      // Left out, or written whole; of two texts, one rule picks, in any order.
      const w = text ?? null;
      m.whole = m.whole === undefined ? w : m.whole === null || w === null ? null : w < m.whole ? w : m.whole;
      // Quoted whole elsewhere, from two words on: one word, such as "Yes", is no quotation.
      if (words(was) > 1) taken.push({ from: was, to: text ?? "", found: false, turn });
    }
    made.set(key, m);
    return true;
  };
  for (const c of changes) {
    const at = placeOf(data, c.ref),
      { part, find, text } = c;
    let done = false;
    if (at?.k === "prompt") {
      const i = at.i[0],
        p = data.prompts[i];
      // Its texts the change is of: a replacement with no part is of its prompt.
      const texts: [string, string | undefined][] = [];
      if (part === "prompt" || (!part && find === undefined && text !== undefined)) texts.push([`x${i}`, p.x]);
      else {
        if (!part) texts.push([`x${i}`, p.x]);
        if (!part || part === "answer") texts.push([`a${i}`, p.a]);
        if (!part || part === "message") p.mx?.forEach(([, m], j) => texts.push([`m${i}.${j}`, m]));
      }
      for (const [key, was] of texts) if (make(key, was, c, i)) done = true;
      if (done) turns.add(i);
    } else if (at && !part) {
      if (at.k === "session") {
        const i = at.i[0];
        done = make(`s${i}`, data.sessions[i].title, c);
        if (done) e.titles.set(i, "");
      } else if (at.k === "commit" || at.k === "pr") {
        // A hash names the same commit in a fork and in its upstream.
        for (const i of at.i)
          if (make(at.k[0] + i, at.k === "commit" ? data.commits[i][3] : data.prs[i].x, c)) {
            (at.k === "commit" ? e.commits : e.prs).set(i, null);
            done = true;
          }
      } else if (at.k === "release" && text === undefined && find === undefined) {
        e.releases.add(at.i[0]);
        done = true;
      }
    }
    if (!done) e.unknown.push(c);
    // A passage found is taken out wherever it is found.
    else if (find !== undefined && part !== "message") taken.push({ from: find, to: text ?? "", found: true });
  }
  const places = sayer(taken);
  e.said = (text) => spliced(text, places(text));
  e.saidIn = (text, turn) => spliced(text, places(text, turn));
  // What the changes make of each text: what a change writes whole, as it
  // is written; else its places found and what the other changes take out.
  const now = (key: string, was: string, turn?: number) => {
    const m = made.get(key);
    return !m
      ? spliced(was, places(was, turn))
      : m.whole !== undefined
        ? m.whole
        : spliced(m.was, [...m.spans, ...places(m.was, turn)]);
  };
  for (const i of turns) {
    const p = data.prompts[i];
    e.prompts.set(i, {
      ...p,
      x: now(`x${i}`, p.x, i) ?? "",
      ...(p.a !== undefined && { a: now(`a${i}`, p.a, i) ?? undefined }),
      ...(p.mx && { mx: p.mx.map(([t, m], j) => [t, now(`m${i}.${j}`, m, i) ?? ""] as [number, string]) }),
    });
  }
  for (const i of e.titles.keys()) e.titles.set(i, now(`s${i}`, "") ?? "");
  for (const i of e.commits.keys()) e.commits.set(i, now(`c${i}`, ""));
  for (const i of e.prs.keys()) e.prs.set(i, now(`p${i}`, ""));
  return e;
}

/** Letters of scripts that write words with no space between them. */
const UNSPACED = "\\p{sc=Han}\\p{sc=Hiragana}\\p{sc=Katakana}\\p{sc=Thai}";
/** What a word is made of: a letter, a mark, a digit or _; in Chinese,
 * Japanese and Thai, each letter is a word's edge. */
const WORD = /[\p{L}\p{M}\p{N}_]/u,
  ALONE = new RegExp(`[${UNSPACED}]`, "u"),
  TWO_ALONE = new RegExp(`[${UNSPACED}].*[${UNSPACED}]`, "u");
const wordy = (ch: string | undefined) => !!ch && WORD.test(ch) && !ALONE.test(ch);
/** A text's first and last characters, whole where one takes two units. */
const first = (s: string) => /^[^]/u.exec(s)?.[0],
  last = (s: string) => /[^]$/u.exec(s)?.[0];
/** How many words a text has, a letter of Chinese, Japanese or Thai one. */
const ALONE_ALL = new RegExp(`[${UNSPACED}]`, "gu");
function words(s: string): number {
  let n = 0;
  for (const piece of s.split(/\s+/)) {
    const alone = piece.match(ALONE_ALL)?.length ?? 0;
    n += alone + +/[\p{L}\p{N}]/u.test(alone ? piece.replace(ALONE_ALL, "") : piece);
  }
  return n;
}
/** Whether a place from `a` to `b` is not inside a word, by its `edges`:
 * whether its first and last characters are a word's. */
const edged = (text: string, a: number, b: number, edges: boolean[]) =>
  !(edges[0] && wordy(last(text.slice(Math.max(0, a - 2), a)))) && !(edges[1] && wordy(first(text.slice(b, b + 2))));

/**
 * Whether a passage of `was`, from `a` to `b`, looks like a name, an address
 * or a number, which a person changes wherever it is written: three words or
 * more, a digit in three characters or more, a sign inside a word such as @
 * or a dot, a capital letter inside a word or one that does not start a
 * sentence, or two letters of Chinese, Japanese or Thai.
 */
export function named(was: string, a: number, b: number): boolean {
  const s = was.slice(a, b);
  if (!/[\p{L}\p{N}]/u.test(s)) return false;
  if (
    words(s) > 2 ||
    (/\p{N}/u.test(s) && s.trim().length > 2) ||
    /[\p{L}\p{M}\p{N}][@_#\\]+[\p{L}\p{N}]|[\p{L}\p{M}\p{N}]{2}[./:]+[\p{L}\p{N}]|[\p{L}\p{M}\p{N}][./:]+[\p{L}\p{N}]{2}|\p{Ll}\p{Lu}/u.test(
      s,
    ) ||
    TWO_ALONE.test(s)
  )
    return true;
  // A word with a capital first, but "I", "I'm" and one of one or two
  // capitals such as "OK", where it does not start a line, a list's item or
  // a sentence: "Mr.", "e.g." and an initial, as in "J. Smith", end none.
  for (const w of s.matchAll(/\p{Lu}[\p{L}\p{M}'’]*/gu)) {
    const k = a + w.index,
      before = (k > 40 ? "" : "\n") + was.slice(Math.max(0, k - 40), k);
    if (/^I(?:['’]\p{L}+)?$|^\p{Lu}{1,2}$/u.test(w[0]) || WORD.test(before.at(-1) ?? "")) continue;
    if (/\n[ \t]*(?:[-*+>#]+|\d+[.)])?[ \t]*$/.test(before)) continue;
    if (
      /[.!?…]["'’”)\]]*\s+$/u.test(before) &&
      !/(?:^|[^\p{L}])(?:mr|mrs|ms|dr|st|prof|sr|jr|vs|cf|e\.g|i\.e)\.\s+$|(?:^|[\s(])\p{Lu}\.\s+$/iu.test(before)
    )
      continue;
    return true;
  }
  return false;
}

/** What changed from `was` to `now`, word by word: each passage of `was` that
 * changed, by its place, what took its place, and whether it looks like a
 * name. */
export function changedWords(was: string, now: string): { at: number; find: string; text: string; name: boolean }[] {
  return diffSpans(was, now).map(([a, b, text]) => {
    // Spaces both sides start or end with stay out of it.
    for (; a < b && /\s/.test(was[a]) && was[a] === text[0]; a++) text = text.slice(1);
    for (; a < b && /\s/.test(was[b - 1]) && was[b - 1] === text.at(-1); b--) text = text.slice(0, -1);
    return { at: a, find: was.slice(a, b), text, name: named(was, a, b) };
  });
}

/**
 * What takes the texts `taken` out of a text, as places in it: each where it
 * is written as words, never inside a word, whatever spaces or line breaks
 * are between its words, as it was composed or decomposed; of a turn's text,
 * by its place, no other turn's whole text. Where two changes take
 * the same text out, a passage found wins over a text replaced, and that over
 * one left out; of two alike, one rule picks, in any order.
 */
function sayer(taken: readonly Taken[]): (text: string, turn?: number) => Span[] {
  // By its words, however spaced, and composed: what takes its place in
  // any text, in the texts of no turn, and in each turn's.
  type To = { to: string; rank: number };
  const better = (x: To | undefined, y: To | undefined) =>
    !x ? y : !y || x.rank > y.rank || (x.rank === y.rank && x.to < y.to) ? x : y;
  type Rule = { all?: To; shared?: To; turns: Map<number, To>; forms: Set<string> };
  const rules = new Map<string, Rule>();
  for (const t of taken) {
    const written = t.from.trim().replace(/\s+/g, " "),
      from = written.normalize("NFC"),
      to = t.to.trim(),
      it = { to, rank: t.found ? 2 : to ? 1 : 0 };
    if (!from) continue;
    const r: Rule = rules.get(from) ?? { turns: new Map(), forms: new Set([from, from.normalize("NFD")]) };
    r.forms.add(written);
    r.all = better(it, r.all);
    if (t.found || t.turn === undefined) r.shared = better(it, r.shared);
    else r.turns.set(t.turn, better(it, r.turns.get(t.turn))!);
    rules.set(from, r);
  }
  const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  // A text is found by its start, of a size a pattern takes, and the rest
  // checked as it goes: its words, and spaces of any kind between them.
  const list = [...rules.values()].flatMap(({ forms, ...r }) =>
    [...forms].map((f) => {
      let cut = Math.min(f.length, 200);
      while (/\s|[\uD800-\uDBFF]/.test(f[cut - 1])) cut--;
      return {
        ...r,
        head: new RegExp(f.slice(0, cut).split(/\s+/).map(esc).join("\\s+"), "gu"),
        rest: f.slice(cut).split(/(\s+)/),
        edges: [wordy(first(f)), wordy(last(f))],
      };
    }),
  );
  // Rules in groups of a pattern's size, each group looked for at once.
  const groups: { any: RegExp; of: typeof list }[] = [];
  for (let i = 0, size = 0; i < list.length; i++) {
    const g = groups.at(-1);
    if (g && size + list[i].head.source.length < 8000) {
      g.of.push(list[i]);
      size += list[i].head.source.length;
    } else {
      groups.push({ any: /$^/, of: [list[i]] });
      size = list[i].head.source.length;
    }
  }
  for (const g of groups) g.any = new RegExp(g.of.map((r) => r.head.source).join("|"), "u");
  const SPACE = /\s+/y;
  // A turn's whole text is no quotation of another turn's: a prompt, an
  // answer or a message of the same words was written apart.
  return (text, turn) => {
    const spans: Span[] = [];
    for (const g of groups) {
      if (!g.any.test(text)) continue;
      for (const { head, rest, edges, all, shared, turns } of g.of) {
        const to = turn === undefined ? all!.to : better(shared, turns.get(turn))?.to;
        if (to === undefined) continue;
        head.lastIndex = 0;
        for (let m; (m = head.exec(text));) {
          const a = m.index;
          let b = a + m[0].length;
          for (let k = 0; b >= 0 && k < rest.length; k++)
            if (k % 2) {
              SPACE.lastIndex = b;
              b = SPACE.test(text) ? SPACE.lastIndex : -1;
            } else b = text.startsWith(rest[k], b) ? b + rest[k].length : -1;
          // Not inside a word: else it is looked for again from the next letter.
          if (b >= 0 && edged(text, a, b, edges)) {
            spans.push([a, b, to]);
            head.lastIndex = b;
          } else head.lastIndex = a + (text.codePointAt(a)! > 0xffff ? 2 : 1);
        }
      }
    }
    return spans;
  };
}

/** A text with each place in `spans` replaced, places that overlap as one:
 * one within another goes with it; one that goes on past it adds what takes
 * its place. A place that starts where another ends is apart from it, and so
 * is one that takes nothing out, which comes first. */
function spliced(text: string, spans: Span[]): string {
  spans.sort(
    (x, y) => x[0] - y[0] || +(y[1] === y[0]) - +(x[1] === x[0]) || y[1] - x[1] || (x[2] < y[2] ? -1 : +(x[2] > y[2])),
  );
  let out = "",
    at = 0;
  for (let i = 0; i < spans.length;) {
    const [a] = spans[i],
      tos = [spans[i][2]];
    let b = spans[i++][1];
    for (; i < spans.length && spans[i][0] < b; i++)
      if (spans[i][1] > b) {
        b = spans[i][1];
        tos.push(spans[i][2]);
      }
    out += text.slice(at, a) + tos.filter(Boolean).join(" ");
    at = b;
  }
  return out + text.slice(at);
}

/** A text's words, with what is inside them, such as an address's @ and
 * dots, spaces and other signs; a letter of Chinese, Japanese or Thai alone,
 * as they write words with no space between them. */
const TOKEN = new RegExp(
  `[${UNSPACED}]|[\\p{L}\\p{M}\\p{N}_](?:[^\\s${UNSPACED}]*(?![${UNSPACED}])[\\p{L}\\p{M}\\p{N}_])?|\\s+|[^]`,
  "gu",
);

/** Where `now` differs from `was`, as places of `was` and what takes each
 * one's place: the runs of words that changed, a run apart from the next by
 * spaces alone one with it. */
function diffSpans(was: string, now: string): Span[] {
  const x = was.match(TOKEN) ?? [],
    y = now.match(TOKEN) ?? [],
    spans: Span[] = [];
  let i = 0,
    j = 0,
    at = 0;
  for (const [pi, pj] of [...shared(x, y), [x.length, y.length]]) {
    if (i < pi || j < pj) {
      const cut = x.slice(i, pi).join(""),
        put = y.slice(j, pj).join(""),
        prev = spans.at(-1);
      if (prev && !/\S/.test(was.slice(prev[1], at))) {
        prev[2] += was.slice(prev[1], at) + put;
        prev[1] = at + cut.length;
      } else spans.push([at, at + cut.length, put]);
      at += cut.length;
    }
    at += x[pi]?.length ?? 0;
    i = pi + 1;
    j = pj + 1;
  }
  return spans;
}

/** The words `a` and `b` share, in order, as pairs of their places: as few
 * changes between them as there can be (Myers's diff), else, where the
 * changes are too many to find so, where they meet again nearest. */
function shared(a: readonly string[], b: readonly string[]): [number, number][] {
  let p = 0,
    q = 0;
  while (p < a.length && p < b.length && a[p] === b[p]) p++;
  while (q < a.length - p && q < b.length - p && a[a.length - 1 - q] === b[b.length - 1 - q]) q++;
  const n = a.length - p - q,
    m = b.length - p - q,
    o = n + m + 1,
    v = new Int32Array(2 * o + 1),
    trace: Int32Array[] = [],
    mid: [number, number][] = [];
  // The furthest a reaches on each diagonal, for each number of changes.
  const from = (w: Int32Array, d: number, k: number) =>
    k === -d || (k !== d && w[o + k - 1] < w[o + k + 1]) ? k + 1 : k - 1;
  let end = -1;
  for (let d = 0; d < o && end < 0 && (d + 1) * v.length <= 4e6; d++) {
    trace.push(v.slice());
    for (let k = -d; k <= d; k += 2) {
      const f = from(v, d, k);
      let x = f === k + 1 ? v[o + f] : v[o + f] + 1,
        y = x - k;
      while (x < n && y < m && a[p + x] === b[p + y]) {
        x++;
        y++;
      }
      v[o + k] = x;
      if (x >= n && y >= m) {
        end = d;
        break;
      }
    }
  }
  for (let d = end, x = n, y = m; d >= 0; d--) {
    const k = x - y,
      f = from(trace[d], d, k),
      px = trace[d][o + f],
      py = px - f;
    while (x > px && y > py) mid.push([p + --x, p + --y]);
    x = px;
    y = py;
  }
  mid.reverse();
  if (end < 0) {
    // Too many changes to find the fewest: each where the two meet again
    // nearest, on two words running; else the next word of a that b holds
    // further on.
    const meet = (i: number, j: number) => a[i] === b[j] && (i + 1 >= n + p || j + 1 >= m + p || a[i + 1] === b[j + 1]);
    const where = new Map<string, number[]>();
    for (let j = p; j < m + p; j++) {
      const list = where.get(b[j]);
      if (list) list.push(j);
      else where.set(b[j], [j]);
    }
    for (let i = p, j = p; i < n + p && j < m + p;) {
      let s = 0;
      for (let t = 0; !s && t <= 64; t++)
        for (let di = 0; di <= t; di++)
          if (i + di < n + p && j + t - di < m + p && meet(i + di, j + t - di)) {
            i += di;
            j += t - di;
            s = 1;
            break;
          }
      for (; !s && i < n + p; i++) {
        const list = where.get(a[i]) ?? [];
        let lo = 0;
        for (let hi = list.length; lo < hi;) {
          const c = (lo + hi) >> 1;
          if (list[c] < j) lo = c + 1;
          else hi = c;
        }
        for (let k = lo; k < list.length && k < lo + 8; k++)
          if (meet(i, list[k])) {
            j = list[k];
            s = 1;
            break;
          }
        if (s) break;
      }
      if (!s) break;
      mid.push([i++, j++]);
    }
  }
  return [
    ...Array.from({ length: p }, (_, k): [number, number] => [k, k]),
    ...mid,
    ...Array.from({ length: q }, (_, k): [number, number] => [a.length - q + k, b.length - q + k]),
  ];
}

/** A turn's texts, or a subagent's prompt's, as `said` gives them. */
export const turnSaid = <P extends Pick<Prompt, "x" | "a" | "mx">>(p: P, said: (s: string) => string): P => ({
  ...p,
  x: said(p.x),
  ...(p.a !== undefined && { a: said(p.a) }),
  ...(p.mx && { mx: p.mx.map(([at, m]) => [at, said(m!)] as [number, string]) }),
});

/** The data's texts that no change makes, as `said` gives them: what calls
 * acted on and said, and how they failed, the subagents' prompts, what calls
 * ran with, the evidence, and the view's search and markers. */
export function saidElsewhere(d: PageData, said: (s: string) => string): PageData {
  const deep = (v: unknown): unknown =>
    typeof v === "string"
      ? said(v)
      : Array.isArray(v)
        ? v.map(deep)
        : v && typeof v === "object"
          ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, deep(x)]))
          : v;
  const { init } = d;
  return {
    ...d,
    ...(d.agentPrompts && { agentPrompts: d.agentPrompts.map((p) => turnSaid(p, said)) }),
    details: d.details.map(said),
    failMsgs: d.failMsgs.map(said),
    failPats: d.failPats.map(said),
    ...(d.depth && {
      depth: { args: d.depth.args.map(deep), answers: d.depth.answers.map((a) => (a === null ? null : said(a))) },
    }),
    ...(d.evidence && {
      evidence: d.evidence.map((x) => ({
        ...x,
        title: said(x.title),
        ...(x.text !== undefined && { text: said(x.text) }),
        ...(x.facts && { facts: x.facts.map(([l, v]): [string, string] => [l, said(v)]) }),
      })),
    }),
    ...(init && {
      init: {
        ...init,
        ...(init.q !== undefined && { q: said(init.q) }),
        ...(init.markers && {
          markers: init.markers.map((m) => ({ ...m, n: said(m.n), ...(m.c !== undefined && { c: said(m.c) }) })),
        }),
      },
    }),
  };
}

/** The data with `changes` made, what they take out taken out of its other
 * texts too, and the changes that name nothing in it or find nothing there. */
export function changed(data: PageData, changes: readonly Change[]): { data: PageData; unknown: Change[] } {
  const e = editsOf(data, changes);
  // Those left out dropped, the others with their new text, if any.
  const subjects = <T>(map: Map<number, string | null>, list: readonly T[], set: (x: T, s?: string) => T) =>
    list.flatMap((x, i) => {
      const s = map.get(i);
      return s === null ? [] : [set(x, s)];
    });
  return {
    data: saidElsewhere(
      {
        ...data,
        sessions: data.sessions.map((s, i) => ({ ...s, title: e.titles.get(i) ?? e.said(s.title) })),
        prompts: data.prompts.map((p, i) => e.prompts.get(i) ?? turnSaid(p, (x) => e.saidIn(x, i))),
        commits: subjects(e.commits, data.commits, (c, s) => {
          const copy = [...c] as typeof c;
          copy[3] = s ?? e.said(c[3]);
          return copy;
        }),
        prs: subjects(e.prs, data.prs, (p, s) => ({ ...p, x: s ?? e.said(p.x) })),
        releases: data.releases.filter((_, i) => !e.releases.has(i)),
      },
      e.said,
    ),
    unknown: e.unknown,
  };
}

/** What a reference names: its kind, and its place in its list; a commit's
 * hash may name it in more than one repository. */
type Place = { k: "session" | "prompt" | "commit" | "pr" | "release"; i: number[] };

/** What a reference names in the data: a session, a turn by its prompt, a
 * commit, a pull request or a release; null for none, or more than one of
 * another kind. */
export function placeOf(data: PageData, ref: string): Place | null {
  const r = ref.trim();
  const host = /^([a-z][a-z0-9-]*):([^/\s]+)(?:\/(\S+))?$/i.exec(r);
  if (host && !/^https?$/i.test(host[1])) {
    const s = sessionOf(data, host[1].toLowerCase(), host[2]);
    if (s < 0) return null;
    const rest = host[3];
    if (rest === undefined) return { k: "session", i: [s] };
    const n = /^#(\d+)$/.exec(rest);
    const i = data.prompts.findIndex((p) => p.s === s && (n ? p.n === Number(n[1]) : p.id === rest));
    return i < 0 ? null : { k: "prompt", i: [i] };
  }
  const one = (k: Place["k"], found: number[]) => (found.length === 1 ? { k, i: found } : null);
  const where = <T>(list: readonly T[], test: (x: T) => boolean) => list.flatMap((x, i) => (test(x) ? [i] : []));
  // owner/name#N, or a pull request's address.
  const pr = /^([^\s/]+\/[^\s#]+)#(\d+)$/.exec(r);
  const prs = where(data.prs, (p) =>
    pr ? p.r.toLowerCase() === pr[1].toLowerCase() && p.n === Number(pr[2]) : p.u === r,
  );
  if (prs.length) return one("pr", prs);
  const releases = where(data.releases, (x) => x.u === r);
  if (releases.length) return one("release", releases);
  // A commit's address, or its hash: whole, or its start of 7 or more. The
  // page may hold only the start of its hash.
  const hex = (h: string) => (/^[0-9a-f]{7,40}$/i.test(h) ? h.toLowerCase() : null);
  const commits = where(data.commits, (c) => {
    const repo = data.repos[c[1]];
    const base = data.commitUrls && Object.hasOwn(data.commitUrls, repo) ? data.commitUrls[repo] : "";
    const h = hex(r) ?? (base && r.startsWith(base) ? hex(r.slice(base.length)) : null);
    return h !== null && (c[2].startsWith(h) || h.startsWith(c[2]));
  });
  // The same hash in several repositories is the same commit, in a fork and
  // its upstream: an address names it in each.
  const hashes = new Set(commits.map((i) => data.commits[i][2]));
  if (!commits.length || hashes.size !== 1) return null;
  const [h] = hashes;
  return { k: "commit", i: where(data.commits, (c) => c[2] === h) };
}

/** The session of a host that an id names: its whole id, or its start where
 * no other session starts so, or a Codex thread's end. -1 for none. */
function sessionOf(data: PageData, host: string, id: string): number {
  const of = data.sessions.flatMap((s, i) => ((s.host ?? "claude") === host ? [i] : []));
  const exact = of.filter((i) => (data.sessions[i].uid ?? data.sessions[i].id) === id);
  if (exact.length) return exact.length === 1 ? exact[0] : -1;
  const near = of.filter((i) => {
    const s = data.sessions[i];
    const whole = s.uid ?? "";
    return (
      (whole || s.id).startsWith(id) || (host === "codex" && whole.endsWith(id)) || (!whole && id.startsWith(s.id))
    );
  });
  return near.length === 1 ? near[0] : -1;
}
