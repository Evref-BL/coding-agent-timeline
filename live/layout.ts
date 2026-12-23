// Where the picture's parts go: the sessions' cards in columns, by project,
// and the hub between them, the person and the resources in use, which the
// lines lead to. Everything at work is to fit the height given: the cards say
// less, and stand in more columns, the more there are. It is worked out from
// sizes alone, which the style sheet keeps, so that the lines need no
// measuring and a test can count what fits.

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** A session to place: how many lines its card has under its name is the
 * detail's; `subagents` are the ids of those to show in it. */
export interface Card {
  id: string;
  project: string;
  subagents: string[];
  /** Whether it stepped back: it takes one line, whatever the detail. */
  quiet: boolean;
}

/** How much a card says: its name, what it runs and what was said last; its
 * name and what it runs; or its name with what it runs beside it. */
export type Detail = "full" | "short" | "line";

/** The heights of a card's parts, in pixels, for each detail, and the most
 * subagents it shows, the rest counted. */
export const DETAILS: Record<Detail, { card: number; subagent: number; most: number }> = {
  full: { card: 76, subagent: 22, most: 8 },
  short: { card: 52, subagent: 20, most: 4 },
  line: { card: 30, subagent: 18, most: 2 },
};
/** Under a card's subagents, and between two cards, one over the other or
 * side by side: the lines pass there. */
const FOOT = 6;
const GAP = 10;
const ASIDE = 18;
/** A project's name over its cards. */
export const LABEL = 22;
/** The hub's width, what stands between it and the cards for the lines, and
 * its parts' heights: the person's, and a resource's, in two lines or one. */
const HUB = 210;
const LINES = 84;
const PERSON = 34;
const RESOURCE = { tall: 50, low: 30 };
/** The least and the most a column of cards takes. */
const COLUMN = { least: 230, most: 520 };
/** Under this width the hub is a row over the cards. */
export const NARROW = 720;

/** How cards were arranged: what each says, how many columns there may be,
 * and the card each starts with. */
export interface Arrangement {
  detail: Detail;
  columns: number;
  starts: string[];
}

export interface Layout {
  detail: Detail;
  arrangement: Arrangement;
  /** Whether the cards could say more, or be wider, than in the arrangement
   * kept. */
  roomier: boolean;
  /** How tall the picture is: no more than the height given, where all fits. */
  height: number;
  narrow: boolean;
  cards: Map<string, Box>;
  /** The subagents shown, each a line in its session's card, and how many of
   * a session's are not. */
  subagents: Map<string, Box>;
  more: Map<string, number>;
  /** The projects' names: over each run of its cards in a column. */
  labels: { project: string; box: Box }[];
  person: Box;
  resources: Map<string, Box>;
  /** Where the resources there is no room for are counted, and how many. */
  others: { box: Box; count: number } | null;
  /** Whether the resources have one line. */
  low: boolean;
  /** The columns, from the left: where each stands, and how high up a line
   * can pass between its cards, or under them. */
  columns: { x: number; w: number; passes: number[] }[];
}

/** How tall a session's card is. */
export function heightOf(card: Card, detail: Detail): number {
  const d = DETAILS[card.quiet ? "line" : detail];
  if (card.quiet || !card.subagents.length) return d.card;
  const shown = Math.min(card.subagents.length, d.most);
  return d.card + shown * d.subagent + (card.subagents.length > shown ? d.subagent : 0) + FOOT;
}

interface Column {
  cards: { card: Card; y: number; h: number }[];
  labels: { project: string; y: number }[];
  h: number;
}

/** The cards in columns, by project: a column holds the cards that follow in
 * order, each project's under its name, and ends before one that `starts`
 * says begins the next. */
function stacked(cards: readonly Card[], detail: Detail, starts: (card: Card, h: number) => boolean): Column[] {
  const out: Column[] = [];
  let project: string | null = null;
  for (const card of cards) {
    const h = heightOf(card, detail);
    let column = out.at(-1);
    if (!column || starts(card, column.h + GAP + (card.project === project ? 0 : LABEL) + h)) {
      out.push((column = { cards: [], labels: [], h: 0 }));
      project = null;
    }
    let y = column.h && column.h + GAP;
    if (card.project !== project) {
      column.labels.push({ project: card.project, y });
      y += LABEL;
    }
    column.cards.push({ card, y, h });
    column.h = y + h;
    project = card.project;
  }
  return out;
}

const tallest = (columns: readonly Column[]) => Math.max(0, ...columns.map((c) => c.h));

/** The cards in `columns` of them at most, none taller than `most` and all as
 * low as they can be; null where they do not fit. */
function even(cards: readonly Card[], detail: Detail, most: number, columns: number): Column[] | null {
  const packed = (most: number) => {
    const got = stacked(cards, detail, (_, h) => h > most);
    return got.length <= columns && tallest(got) <= most ? got : null;
  };
  let best = packed(most);
  if (!best) return null;
  let [low, high] = [0, tallest(best)];
  while (high - low > 4) {
    const mid = (low + high) / 2,
      got = packed(mid);
    if (got) [best, high] = [got, mid];
    else low = mid;
  }
  return best;
}

/** The cards arranged as they were, where they still fit so: those that came
 * stand in the column their place falls in. */
function asKept(cards: readonly Card[], kept: Arrangement, most: number): Column[] | null {
  const starts = new Set(kept.starts.slice(1)),
    here = new Set(cards.map((c) => c.id));
  if (![...starts].every((id) => here.has(id))) return null;
  const got = stacked(cards, kept.detail, (card) => starts.has(card.id));
  return tallest(got) <= most ? got : null;
}

/** Places `cards`, in their order, those of a project together, and
 * `resources`, in a picture `width` wide and, where all fit, no taller than
 * `height`; as in `kept`, where they fit so. The first `used` resources are
 * always there, the others while there is room. */
export function layout(
  cards: readonly Card[],
  resources: readonly string[],
  width: number,
  height: number,
  kept: Arrangement | null = null,
  used = resources.length,
): Layout {
  const narrow = width < NARROW;
  const hub = narrow ? hubRow(resources, used, width) : hubColumn(resources, used, height);
  const room = narrow ? Math.max(0, height - hub.h - LINES / 2) : height;
  const across = narrow ? width : width - HUB;
  // A column of cards takes the lines beside the hub with it, on each side
  // of the hub that has any.
  const widths = (columns: number) => {
    const lines = narrow ? 0 : columns > 1 ? 2 * LINES : LINES;
    return Math.min(COLUMN.most, (across - lines - ASIDE * Math.max(0, columns - (narrow ? 1 : 2))) / columns);
  };
  let columns = 1,
    detail: Detail = "full",
    placed: Column[] | null = null;
  search: for (detail of ["full", "short", "line"] as const)
    for (columns = 1; columns === 1 || widths(columns) >= COLUMN.least; columns++)
      if ((placed = even(cards, detail, room, columns))) break search;
  if (!placed) {
    // More than fit: as many columns as there may be, and the page scrolls.
    detail = "line";
    for (columns = 1; widths(columns + 1) >= COLUMN.least;) columns++;
    placed = even(cards, detail, Infinity, columns)!;
  }
  // Cards that jump from a column to the next each time one grows are hard to
  // follow: they stay as they are while they fit.
  const same = kept && asKept(cards, kept, room);
  const roomier = same !== null && (detail !== kept!.detail || columns < kept!.columns);
  if (same) [placed, detail, columns] = [same, kept!.detail, kept!.columns];
  const w = widths(columns);
  const top = narrow && cards.length ? hub.h + LINES / 2 : 0;
  // The hub stands between the columns' two halves, or beside the only one.
  const before = narrow ? columns : Math.ceil(placed.length / 2);
  const right = narrow ? 0 : placed.length - before;
  const side = (n: number) => (n ? n * w + (n - 1) * ASIDE + LINES : 0);
  const whole = narrow ? width : side(before) + HUB + side(right);
  const from = Math.max(0, (width - whole) / 2);
  const hubAt = narrow ? 0 : from + side(before);
  const out: Layout = {
    detail,
    arrangement: { detail, columns, starts: placed.map((c) => c.cards[0].card.id) },
    roomier,
    height: Math.max(hub.h, top + Math.max(0, ...placed.map((c) => c.h))),
    narrow,
    cards: new Map(),
    subagents: new Map(),
    more: new Map(),
    labels: [],
    person: { ...hub.person, x: hub.person.x + hubAt },
    resources: new Map([...hub.resources].map(([id, b]) => [id, { ...b, x: b.x + hubAt }])),
    others: hub.others && { ...hub.others, box: { ...hub.others.box, x: hub.others.box.x + hubAt } },
    low: hub.low,
    columns: [],
  };
  placed.forEach((column, i) => {
    const x = i < before ? from + i * (w + ASIDE) : hubAt + HUB + LINES + (i - before) * (w + ASIDE);
    out.columns.push({
      x,
      w,
      passes: [...column.cards.slice(0, -1).map((c) => c.y + c.h), column.h].map((y) => top + y + GAP / 2),
    });
    for (const { project, y } of column.labels) out.labels.push({ project, box: { x, y: top + y, w, h: LABEL } });
    for (const { card, y, h } of column.cards) {
      out.cards.set(card.id, { x, y: top + y, w, h });
      const d = DETAILS[detail];
      const shown = card.quiet ? [] : card.subagents.slice(0, d.most);
      shown.forEach((id, k) => out.subagents.set(id, { x, y: top + y + d.card + k * d.subagent, w, h: d.subagent }));
      if (card.subagents.length > shown.length) out.more.set(card.id, card.subagents.length - shown.length);
    }
  });
  return out;
}

interface Hub {
  person: Box;
  resources: Map<string, Box>;
  others: Layout["others"];
  h: number;
  low: boolean;
}

/** How many of `all` resources show in `room` places: the first `used`,
 * whatever the room, and as many of the others as there are places for, the
 * last one counting the rest. */
const fitting = (all: number, used: number, room: number): number =>
  all <= room ? all : Math.min(all, Math.max(used, room - 1));

/** The resources that show, each at `at`, and the count of the others. */
const placed = (
  resources: readonly string[],
  n: number,
  at: (i: number) => Box,
): Pick<Hub, "resources" | "others"> => ({
  resources: new Map(resources.slice(0, n).map((id, i) => [id, at(i)])),
  others: n < resources.length ? { box: at(n), count: resources.length - n } : null,
});

/** The hub as a column: the person, then the resources under them. */
function hubColumn(all: readonly string[], used: number, height: number): Hub {
  const from = PERSON + 2 * GAP;
  const low = from + all.length * (RESOURCE.tall + GAP) - GAP > height;
  const each = low ? RESOURCE.low : RESOURCE.tall,
    least = each + 2,
    n = fitting(all.length, used, Math.floor((height - from - each) / least) + 1),
    places = n + Number(n < all.length);
  // Closer together, where even one line each does not fit.
  const step = Math.max(least, Math.min(each + GAP, (height - from - each) / Math.max(1, places - 1)));
  const boxes = placed(all, n, (i) => ({ x: 0, y: from + i * step, w: HUB, h: each }));
  const h = all.length ? from + (places - 1) * step + each : PERSON;
  return { person: { x: 0, y: 0, w: HUB, h: PERSON }, ...boxes, h, low };
}

/** The rows of a narrow picture's hub that resources not in use may fill. */
const ROWS = 3;

/** The hub as rows over the cards, the person first. */
function hubRow(all: readonly string[], used: number, width: number): Hub {
  const across = Math.max(1, Math.floor((width + GAP) / (150 + GAP))),
    w = (width - (across - 1) * GAP) / across;
  const at = (i: number): Box => ({
    x: (i % across) * (w + GAP),
    y: Math.floor(i / across) * (PERSON + GAP / 2),
    w,
    h: PERSON,
  });
  const n = fitting(all.length, used, ROWS * across - 1),
    boxes = placed(all, n, (i) => at(i + 1));
  const last = at(n + Number(n < all.length));
  return { person: at(0), ...boxes, h: last.y + last.h, low: true };
}

/** The line from a card, or a subagent's line in it, to a part of the hub;
 * `back`, the same line from the hub. Past the columns between, it goes
 * between their cards, not behind them, where it would read as a line of
 * theirs. */
export function wire(all: Layout, from: Box, to: Box, back = false): string {
  const middle = (b: Box) => b.y + Math.min(b.h, 30) / 2;
  // Its corners, each a move along the last one's row, then its column.
  const path: { x: number; y: number }[] = [];
  let end: { x: number; y: number };
  if (all.narrow) {
    path.push({ x: from.x + 24, y: from.y });
    end = { x: to.x + to.w / 2, y: to.y + to.h };
  } else {
    const right = to.x > from.x,
      out = right ? 1 : -1;
    let [x, y] = [right ? from.x + from.w : from.x, middle(from)];
    path.push({ x, y });
    const past = all.columns.filter((c) => (right ? c.x > from.x && c.x < to.x : c.x < from.x && c.x > to.x));
    for (const c of right ? past : past.reverse()) {
      const pass = c.passes.reduce((best, p) => (Math.abs(p - y) < Math.abs(best - y) ? p : best));
      x = right ? c.x - ASIDE / 2 : c.x + c.w + ASIDE / 2;
      path.push({ x, y }, { x, y: pass });
      y = pass;
      x = right ? c.x + c.w : c.x;
    }
    if (past.length) path.push({ x, y });
    end = { x: out > 0 ? to.x : to.x + to.w, y: middle(to) };
  }
  const last = path.at(-1)!;
  const [a, b] = all.narrow
    ? [
        { x: last.x, y: (last.y + end.y) / 2 },
        { x: end.x, y: (last.y + end.y) / 2 },
      ]
    : [
        { x: (last.x + end.x) / 2, y: last.y },
        { x: (last.x + end.x) / 2, y: end.y },
      ];
  const at = (p: { x: number; y: number }) => `${Math.round(p.x * 10) / 10} ${Math.round(p.y * 10) / 10}`;
  const straight = back ? [...path].reverse() : path;
  return back
    ? `M${at(end)} C${at(b)} ${at(a)} ${straight.map(at).join(" L")}`
    : `M${straight.map(at).join(" L")} C${at(a)} ${at(b)} ${at(end)}`;
}

/** The way a message goes from one card to another, or to a subagent. */
export function between(from: Box, to: Box): string {
  const side = (b: Box) => ({ x: b.x + 14, y: b.y + Math.min(b.h, 30) / 2 });
  const [a, b] = [side(from), side(to)];
  const out = Math.abs(a.x - b.x) < 1 ? 26 : 0;
  return `M${a.x} ${a.y} C${a.x - out} ${a.y + (b.y - a.y) / 3} ${b.x - out} ${b.y - (b.y - a.y) / 3} ${b.x} ${b.y}`;
}
