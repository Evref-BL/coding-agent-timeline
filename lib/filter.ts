// The filter: which sessions to keep, written as a query such as
// host:codex AND model:opus-5.5. Its syntax is Lucene's, which liqe parses
// and tests. Its fields are the sessions', each read here from a page's
// data: the page reads them from its own, and the commands from the data
// the build makes of the sessions in scope, so both say the same.
//
// The page runs this too: nothing here may need Node.
import { parse, test, type ExpressionToken, type LiqeQuery, type TagToken } from "liqe";
import type { PageData } from "./data.ts";
import { sessionWork } from "./session-work.ts";
import { CALL, FLAG, TOUCHES, USAGE_COST, shortId } from "./data-rules.ts";
import { HOST_LABELS, hostLabel } from "./host-labels.ts";
import { toolName } from "./tool-names.ts";
import { OUTCOMES, OUTCOME_HELP, declinedOf, outcomeOf } from "./outcomes.ts";

/** What the fields are read from: a page's sessions, turns and calls. */
export type FilterData = Pick<PageData, "t0" | "sessions" | "projects" | "prompts" | "tools" | "calls"> &
  Partial<
    Pick<
      PageData,
      | "agents"
      | "callAgents"
      | "compactions"
      | "apiErrors"
      | "commits"
      | "prs"
      | "releases"
      | "repos"
      | "fails"
      | "failClasses"
      | "kinds"
      | "checkKinds"
      | "details"
      | "touches"
    >
  > & {
    /** What of git and GitHub a read on this machine did not read whole,
     * where it read them; a page says nothing of it. */
    unread?: readonly Unread[];
  };

/** What a read of git and GitHub may miss. */
export type Unread = "git" | "github";

/** A session's fields, by name, as a filter tests them. */
export type Facets = Record<string, string | string[] | number | boolean>;

/** What a session is read from: its turns and calls, by index. */
interface Of {
  d: FilterData;
  turns: number[][];
  calls: number[][];
  agents: number[];
  compactions: number[];
  work: ReturnType<typeof sessionWork>[];
  /** By session, the files its calls touched, each as touch:path; null
   * where the data holds no touches. */
  files: string[][] | null;
  /** The calls the person declined, by index. */
  declined: Set<number>;
}

/** A field of a session: its name, what it holds, for the help, and its
 * value. Text is compared in lower case, and a name that is written several
 * ways, such as a model's, is made one by `norm`, in the filter as in the
 * data. A field `known` from where a session is found needs none of its
 * transcript read. One counted from what `from` names, types of record and
 * their fields, is unknown where the session's source does not tell of one:
 * no number, which passes no comparison. */
export interface Field {
  name: string;
  type: "text" | "texts" | "paths" | "number" | "time" | "duration" | "tokens" | "flag";
  help: string;
  norm?: (s: string) => string;
  known?: true;
  from?: readonly string[];
  of: (x: Of, s: number) => string | string[] | number | boolean;
}

/** A name in lower case, its spaces, dots, underscores and slashes as
 * dashes: Opus 5.5, opus-5.5 and claude-opus-5-5 meet as opus-5-5. */
const dashed = (s: string) => s.toLowerCase().replace(/[\s._/]+/g, "-");
const distinct = (list: Iterable<string>) => [...new Set([...list].filter(Boolean))].sort();

/** The fields, in the order the help lists them. */
export const FIELDS: readonly Field[] = [
  {
    name: "host",
    type: "text",
    help: `the agent it ran in: ${Object.entries(HOST_LABELS)
      .map(([k, v]) => `${k} (${v})`)
      .join(", ")
      .replace(/, ([^,]*)$/, " or $1")}`,
    norm: dashed,
    known: true,
    of: (x, s) => hostLabel(x.d.sessions[s].host ?? "claude"),
  },
  {
    name: "app",
    type: "text",
    help: "what it was started from: Claude Code's entrypoint, such as cli or claude-vscode, or the client of Codex or Copilot",
    of: (x, s) => x.d.sessions[s].entry,
  },
  { name: "project", type: "text", help: "its project", of: (x, s) => x.d.projects[x.d.sessions[s].p] ?? "" },
  { name: "title", type: "text", help: "its title", of: (x, s) => x.d.sessions[s].title },
  {
    name: "model",
    type: "texts",
    help: "the models that answered in it, its subagents included, such as opus-5.5 or gpt-5.5",
    norm: dashed,
    of: (x, s) =>
      distinct(
        x.turns[s].flatMap((k) => {
          const p = x.d.prompts[k];
          return p.mr ? Object.keys(p.mr) : [p.m];
        }),
      ),
  },
  {
    name: "tool",
    type: "texts",
    help: "the tools it called, its subagents included, as the page names them: Bash, or an MCP server's tool as server · tool, such as github · create_issue, which mcp__github__create_issue names too",
    norm: (s) => toolName(s.toLowerCase()),
    of: (x, s) => distinct(x.calls[s].map((i) => x.d.tools[x.d.calls[i * CALL.size + CALL.tool]])),
  },
  {
    name: "file",
    type: "paths",
    from: ["call"],
    help: "the files its calls touched, by their path from its folder or its end, as file:lib/store.ts; file:edit:lib/store.ts those it edited, read: and search: the same",
    norm: (s) => s,
    of: (x, s) => x.files?.[s] ?? NaN,
  },
  {
    name: "branch",
    type: "texts",
    help: "the git branches its prompts were sent on",
    of: (x, s) => distinct(x.turns[s].map((k) => x.d.prompts[k].br)),
  },
  {
    name: "prompts",
    type: "number",
    from: ["message"],
    help: "how many prompts a person sent in it",
    of: (x, s) => x.d.sessions[s].np ?? x.turns[s].filter((k) => x.d.prompts[k].k <= 2).length,
  },
  {
    name: "calls",
    type: "number",
    from: ["call"],
    help: "how many tool calls it made, its subagents included",
    of: (x, s) => x.calls[s].length,
  },
  {
    name: "failed",
    type: "number",
    from: ["call", "result", "result.outcome"],
    help: "how many of its tool calls failed",
    of: (x, s) => x.calls[s].filter((i) => x.d.calls[i * CALL.size + CALL.flags] & FLAG.failed).length,
  },
  {
    name: "outcome",
    type: "text",
    from: ["call", "result", "result.outcome"],
    help: `what came of its work, by its calls, its subagents' included: ${OUTCOMES.map((o) => `${o} (${OUTCOME_HELP[o]})`).join(", ")}`,
    norm: dashed,
    // A page built before the work's flags holds none: unknown there.
    of: (x, s) =>
      x.d.checkKinds === undefined
        ? NaN
        : outcomeOf(
            x.calls[s].map((i) => ({ flags: x.d.calls[i * CALL.size + CALL.flags], declined: x.declined.has(i) })),
          ),
  },
  {
    name: "subagents",
    type: "number",
    from: ["call"],
    help: "how many of its subagents made a tool call",
    of: (x, s) => x.agents[s],
  },
  {
    name: "compactions",
    type: "number",
    from: ["compaction"],
    help: "how many times its context was compacted",
    of: (x, s) => x.compactions[s],
  },
  {
    name: "cost",
    type: "number",
    from: USAGE_COST,
    help: "what its model requests would cost at API list prices, in US dollars",
    of: (x, s) => x.d.sessions[s].cost,
  },
  {
    name: "start",
    type: "time",
    help: "when it started, as start:>=2026-12-01",
    of: (x, s) => x.d.t0 + x.d.sessions[s].a,
  },
  {
    name: "end",
    type: "time",
    help: "when its last record was written, as end:<=2026-12",
    of: (x, s) => x.d.t0 + x.d.sessions[s].b,
  },
  {
    name: "duration",
    type: "duration",
    help: "how long it lasted, as duration:>2h",
    of: (x, s) => x.d.sessions[s].b - x.d.sessions[s].a,
  },
  {
    name: "worktime",
    type: "duration",
    help: "the agent's worktime, as worktime:>30min",
    of: (x, s) => x.work[s].work,
  },
  {
    name: "waiting",
    type: "duration",
    from: ["call", "result"],
    help: "time it waited for your answers, as waiting:>1h",
    of: (x, s) => x.work[s].waiting,
  },
  {
    name: "repo",
    type: "texts",
    help: "repositories of its commits and pull requests",
    of: (x, s) =>
      distinct([
        ...(x.d.commits ?? []).filter((c) => c[4] === s).map((c) => x.d.repos?.[c[1]] ?? ""),
        ...(x.d.prs ?? []).filter((p) => p.s === s).map((p) => p.r),
      ]),
  },
  {
    name: "commits",
    type: "number",
    help: "how many commits it made",
    of: (x, s) => (x.d.commits ?? []).filter((c) => c[4] === s).length,
  },
  {
    name: "prs",
    type: "number",
    help: "how many pull requests it opened",
    of: (x, s) => (x.d.prs ?? []).filter((p) => p.s === s).length,
  },
  {
    name: "output",
    type: "tokens",
    from: ["usage", "usage.output"],
    help: "output tokens of its turns, as output:>500k",
    of: (x, s) => x.turns[s].reduce((n, k) => n + (x.d.prompts[k].tk?.[1] ?? 0), 0),
  },
  {
    name: "context",
    type: "tokens",
    from: ["usage", "usage.input"],
    help: "the largest context its turns sent, as context:>500k",
    of: (x, s) => Math.max(0, ...x.turns[s].map((k) => x.d.prompts[k].cx ?? 0)),
  },
  {
    name: "errors",
    type: "number",
    from: ["api-error"],
    help: "how many API errors it had",
    of: (x, s) => (x.d.apiErrors ?? []).filter((e) => e[1] === s).length,
  },
  {
    name: "fork",
    type: "flag",
    help: "true if it was forked from another session",
    of: (x, s) => x.d.sessions[s].f !== undefined,
  },
  {
    name: "id",
    type: "texts",
    help: "its short or whole id",
    known: true,
    of: (x, s) => (x.d.sessions[s].uid ? [x.d.sessions[s].id, x.d.sessions[s].uid!] : x.d.sessions[s].id),
  },
];

const BY_NAME = new Map(FIELDS.map((f) => [f.name, f]));
const lower = (s: string) => s.toLowerCase();
const normOf = (f: Field | undefined) => f?.norm ?? lower;

/** Local calendar bounds, in seconds since the epoch. */
function timeSpan(raw: string): [number, number] | null {
  const m = /^(\d{4})-(\d{2})(?:-(\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2}))?)?)?$/.exec(raw);
  if (!m) return null;
  const [, ys, mos, ds, hs, mis, ss] = m,
    y = +ys,
    mo = +mos,
    d = ds ? +ds : 1,
    h = +(hs ?? 0),
    mi = +(mis ?? 0),
    sec = +(ss ?? 0),
    local = (month: number, day: number, hour = 0, minute = 0, second = 0) => {
      const date = new Date(0);
      date.setFullYear(y, month, day);
      date.setHours(hour, minute, second, 0);
      return date;
    },
    start = local(mo - 1, d, h, mi, sec),
    month = !ds,
    day = !!ds && !hs,
    minute = !!hs && !ss,
    second = !!ss,
    end = month
      ? local(mo, 1)
      : day
        ? local(mo - 1, d + 1)
        : minute
          ? local(mo - 1, d, h, mi + 1)
          : second
            ? local(mo - 1, d, h, mi, sec + 1)
            : start;
  if (
    mo < 1 ||
    mo > 12 ||
    d !== start.getDate() ||
    mo - 1 !== start.getMonth() ||
    y !== start.getFullYear() ||
    h !== start.getHours() ||
    mi !== start.getMinutes() ||
    sec !== start.getSeconds() ||
    h > 23 ||
    mi > 59 ||
    sec > 59
  )
    return null;
  return [start.getTime() / 1000, (end.getTime() - (month || day || minute || second ? 1 : 0)) / 1000];
}

function numericValue(raw: unknown, type: Field["type"], upper = false): number {
  if (typeof raw === "number") return raw;
  if (typeof raw !== "string") throw new Error("not text");
  if (type === "time") {
    const span = timeSpan(raw);
    if (!span) throw new Error("not a local time");
    return upper ? span[1] : span[0];
  }
  const m = /^(\d+(?:\.\d+)?)(s|min|m|h|d|k|K|M)?$/.exec(raw);
  if (!m) throw new Error("not a number");
  const n = Number(m[1]),
    unit = m[2];
  return (
    n *
    (type === "duration"
      ? ({ s: 1, min: 60, m: 60, h: 3600, d: 86400 }[unit ?? "s"] ?? NaN)
      : type === "tokens"
        ? ({ k: 1000, K: 1000, M: 1000000 }[unit ?? ""] ?? (unit ? NaN : 1))
        : 1)
  );
}

/** Each session's fields, in the order of the data's sessions. */
export function facetsOf(d: FilterData): Facets[] {
  const n = d.sessions.length,
    turns: number[][] = d.sessions.map(() => []),
    calls: number[][] = d.sessions.map(() => []),
    agents = Array.from({ length: n }, () => 0),
    compactions = Array.from({ length: n }, () => 0);
  d.prompts.forEach((p, k) => turns[p.s]?.push(k));
  const nc = (d.calls.length / CALL.size) | 0;
  for (let i = 0; i < nc; i++) calls[d.calls[i * CALL.size + CALL.session]]?.push(i);
  // A subagent counts where it made a call, as on the page.
  const busy = new Set<number>();
  if (d.callAgents?.length === nc) for (const a of d.callAgents) if (a > 0) busy.add(a - 1);
  d.agents?.forEach(([s], a) => {
    if (busy.has(a) && s < n) agents[s]++;
  });
  for (const [, s] of d.compactions ?? []) if (s < n) compactions[s]++;
  const promptIndexes = d.sessions.map(() => [] as number[]),
    callIndexes = d.sessions.map(() => [] as number[]);
  d.prompts.forEach((p, i) => promptIndexes[p.s]?.push(i));
  for (let i = 0; i < d.calls.length; i += CALL.size) callIndexes[d.calls[i + CALL.session]]?.push(i / CALL.size);
  const work = d.sessions.map((session, s) =>
    sessionWork(d as PageData, s, session.a, session.b, promptIndexes[s], callIndexes[s]),
  );
  const t = d.touches,
    files = t ? d.sessions.map((): string[] => []) : null;
  for (let j = 0; files && j < t!.length; j += 3) {
    const p = d.details?.[t![j + 1]];
    if (p) files[d.calls[t![j] * CALL.size + CALL.session]]?.push(`${TOUCHES[t![j + 2]]}:${p}`);
  }
  const declined = declinedOf(d);
  const x: Of = { d, turns, calls, agents, compactions, work, files, declined };
  const written = (f: Field, v: string | string[] | number | boolean) =>
    typeof v === "number" || typeof v === "boolean" ? v : Array.isArray(v) ? distinct(v.map(normOf(f))) : normOf(f)(v);
  return d.sessions.map((_, s) =>
    Object.fromEntries(
      FIELDS.map((f) => [f.name, f.from?.some((k) => d.sessions[s].lacks?.includes(k)) ? NaN : written(f, f.of(x, s))]),
    ),
  );
}

/** The data of these sessions that holds only what is known from where
 * each is found: enough for a filter that `needsNoTranscript`. */
export const knownData = (sessions: readonly { id: string; host: string }[]): FilterData =>
  ({
    t0: 0,
    projects: [""],
    sessions: sessions.map((s) => ({
      id: shortId(s.host, s.id),
      uid: s.id,
      host: s.host,
      title: "",
      p: 0,
      entry: "",
      a: 0,
      b: 0,
      cost: 0,
    })),
    prompts: [],
    tools: [],
    calls: [],
  }) as unknown as FilterData;

/** A filter that cannot be read: what is wrong, said after the filter's
 * name, such as "the filter" or "--filter". */
export class FilterError extends Error {}

/** A filter read: what was written, and the query that tests it. */
export interface Filter {
  text: string;
  query: LiqeQuery;
}

/** The fields, as an error or a help names them. */
export const fieldNames = () => FIELDS.map((f) => f.name).join(", ");

/** Reads a filter: null for one that is empty. Field names are read in any
 * case, and the values of a field that has its own way of writing names are
 * written its way. A query that does not read, an unknown field, a field
 * given no value, text compared as a number, or a number not given one, is a
 * FilterError. */
export function parseFilter(text: string): Filter | null {
  if (!text.trim()) return null;
  let query: LiqeQuery;
  try {
    query = parse(masked(text));
  } catch (e) {
    // Where it says where, liqe's own error; else an end missing, or, on
    // the page, a field name the page's policy kept liqe from reading.
    const at = (e as { column?: unknown }).column;
    throw new FilterError(
      typeof at === "number"
        ? `does not read at character ${at}: write field:value, joined by AND, OR, NOT and parentheses, a value that holds a space or a / in quotes`
        : "does not read: write field:value, joined by AND, OR, NOT and parentheses, each followed by a term, and close each quote and parenthesis",
    );
  }
  return { text, query: checked(query, text) };
}

/** The text with each path a file: term gives as it is written, unquoted
 * and no pattern, masked as a word of the same length: liqe reads a /, ~
 * or : in a value as its own syntax. The places liqe gives stay the text's,
 * where `tag` reads the path. A path runs to the next space, or to a ) that
 * closes a group. A quoted value and a pattern are liqe's, file: in them
 * too. */
function masked(text: string): string {
  const term =
    /(["'])(?:(?!\1)[^\\]|\\.)*\1?|(?<![^\s(:-])\/(?:[^/\\]|\\.)*\/?|(?<![^\s(-])(file:)(?!["'\s<>=]|$|\/(?:[^/\\]|\\.)+\/[dgimsuvy]*(?![^\s)]))/iy;
  let out = text;
  for (let i = 0; i < text.length;) {
    term.lastIndex = i;
    const m = term.exec(text);
    if (!m) i++;
    else if (!m[2]) i = term.lastIndex;
    else {
      const from = term.lastIndex;
      let depth = 0;
      for (i = from; i < text.length && !/\s/.test(text[i]); i++)
        if (text[i] === "(") depth++;
        else if (text[i] === ")" && !depth--) break;
      out = out.slice(0, from) + "x".repeat(i - from) + out.slice(i);
    }
  }
  return out;
}

/** The query with its fields known and its values written their field's way. */
function checked(q: LiqeQuery, text: string): LiqeQuery {
  switch (q.type) {
    case "LogicalExpression":
      return { ...q, left: checked(q.left!, text), right: checked(q.right!, text) };
    case "UnaryOperator":
      return { ...q, operand: checked(q.operand!, text) };
    case "ParenthesizedExpression":
      return { ...q, expression: checked(q.expression, text) };
    case "EmptyExpression":
      throw new FilterError("has empty parentheses: write a term in them, such as (host:codex OR cost:>2)");
    case "Tag":
      return q.field.type === "ImplicitField" ? anyField(q, text) : tag(q, text);
    default:
      return q;
  }
}

/** A word alone: looked for in every field of text, each its own way. */
function anyField(q: TagToken, text: string): LiqeQuery {
  const terms = FIELDS.filter((f) => f.type === "text" || f.type === "texts").map((f) =>
    tag(
      {
        ...q,
        field: { type: "Field", name: f.name, path: [f.name], quoted: false, location: q.location },
        operator: { type: "ComparisonOperator", operator: ":", location: q.location },
      },
      text,
    ),
  );
  return terms.reduce(
    (left, right) =>
      ({
        type: "LogicalExpression",
        operator: { ...OR, location: q.location },
        left,
        right,
        location: q.location,
      }) as LiqeQuery,
  );
}
const OR = { type: "BooleanOperator", operator: "OR" } as const;

/** A field's term, checked, its value written as the field writes it. */
function tag(q: TagToken, text: string): LiqeQuery {
  if (q.field.type !== "Field") return q;
  const name = q.field.name.toLowerCase(),
    f = BY_NAME.get(name);
  if (!f) throw new FilterError(`has no field ${JSON.stringify(q.field.name)}: the fields are ${fieldNames()}`);
  const e = q.expression,
    op = q.operator.operator;
  if (e.type === "EmptyExpression")
    throw new FilterError(`gives ${f.name} no value: write one after the colon, such as ${EXAMPLES[f.type](f.name)}`);
  let checkedTag: TagToken;
  if (["number", "time", "duration", "tokens"].includes(f.type)) {
    if (e.type !== "LiteralExpression" && e.type !== "RangeExpression")
      throw new FilterError(
        `gives ${f.name} no ${f.type === "time" ? "time" : "number"}: write one such as ${EXAMPLES[f.type](f.name)}`,
      );
    if (f.type === "number" && e.type === "LiteralExpression" && (typeof e.value !== "number" || e.quoted))
      throw new FilterError(`gives ${f.name} no number: write one such as ${EXAMPLES.number(f.name)}`);
    let expression: TagToken["expression"] = e;
    let operator = q.operator;
    try {
      if (e.type === "RangeExpression") {
        expression = {
          ...e,
          range: { ...e.range, min: numericValue(e.range.min, f.type), max: numericValue(e.range.max, f.type, true) },
        } as unknown as TagToken["expression"];
      } else {
        const raw = typeof e.value === "string" ? e.value : text.slice(e.location.start, e.location.end);
        const parsed = numericValue(raw, f.type);
        expression = { ...e, value: parsed } as unknown as TagToken["expression"];
        if (f.type === "time") {
          const span = timeSpan(raw);
          if (span && op === ":") {
            operator = { ...q.operator, operator: ":=" as const };
            // A calendar literal matches any instant in its local span.
            expression = {
              ...e,
              type: "RangeExpression",
              range: { min: span[0], max: span[1], minInclusive: true, maxInclusive: true },
            } as unknown as TagToken["expression"];
          } else if (span && op === ":>") {
            operator = { ...q.operator, operator: ":>=" as const };
            expression = { ...e, value: span[1] } as unknown as TagToken["expression"];
          } else if (span && op === ":<=") expression = { ...e, value: span[1] } as unknown as TagToken["expression"];
          else if (span && (op === ":<" || op === ":>="))
            expression = { ...e, value: span[0] } as unknown as TagToken["expression"];
        }
      }
    } catch {
      throw new FilterError(
        `gives ${f.name} an invalid ${f.type === "time" ? "time" : "number"}: write one such as ${EXAMPLES[f.type](f.name)}`,
      );
    }
    // field:N is the number N, not a number that holds its digits.
    if (op === ":" && e.type === "LiteralExpression" && f.type !== "time")
      operator = { ...q.operator, operator: ":=" as const };
    checkedTag = { ...q, field: { ...q.field, name, path: [name] }, operator, expression };
  } else if (f.type === "flag") {
    if (op !== ":" || e.type !== "LiteralExpression" || typeof e.value !== "boolean")
      throw new FilterError(`gives ${f.name} no flag: write ${f.name}:true or ${f.name}:false`);
    checkedTag = { ...q, field: { ...q.field, name, path: [name] } };
  } else {
    if (op !== ":" || e.type === "RangeExpression")
      throw new FilterError(
        `compares ${f.name}, which is text: only numbers compare, such as cost:>2 or calls:[1 TO 5]`,
      );
    checkedTag = {
      ...q,
      field: { ...q.field, name, path: [name] },
      ...(f.type !== "paths" && { expression: asWritten(e, f, text) }),
    };
  }
  // A term that reads may still fail where it is tested, as a pattern that
  // is not one does: each is tested once here, where it can be said.
  try {
    if (f.type === "paths") checkedTag.test = pathTest(e, f, text);
    test(checkedTag, SAMPLE);
  } catch (err) {
    if (err instanceof FilterError) throw err;
    throw new FilterError(`does not read at character ${e.location.start + 1}: ${(err as Error).message}`);
  }
  return checkedTag;
}

/** A value written its field's way: text in lower case, or as its field
 * writes names, read as written even where liqe took it for a number, such
 * as 5.5, or for true; a pattern matching in any case. */
function asWritten(e: ExpressionToken, f: Field, text: string): ExpressionToken {
  if (e.type === "LiteralExpression") {
    const raw = typeof e.value === "string" ? e.value : text.slice(e.location.start, e.location.end);
    return { ...e, value: normOf(f)(raw) };
  }
  if (e.type === "RegexExpression")
    return {
      ...e,
      value: e.value.replace(/\/([a-z]*)$/, (_, flags: string) => `/${flags.includes("i") ? flags : flags + "i"}`),
    };
  return e;
}
/** What a file's value tests on each touch:path of a session: a pattern, on
 * the path; else a path, its touch first where one is named, as the data
 * holds it: from the session's folder, else from ~, else whole. A whole
 * one, from / or ~, is that path alone; another, any path that ends with it
 * from a folder's start, the ./ and ../ it starts with left out. */
function pathTest(e: ExpressionToken, f: Field, text: string): (v: unknown) => boolean {
  // A path written with \, a drive in either case, or // and /./ in it.
  const plain = (p: string) =>
    p
      .replace(/\\/g, "/")
      .replace(/\/(?:\.?\/)+/g, "/")
      .replace(/^[a-z]:/, (d) => d.toUpperCase());
  const pathOf = (v: string) => plain(v.slice(v.indexOf(":") + 1));
  if (e.type === "RegexExpression") {
    // A pattern keeps no place between two paths: no g or y.
    const [, body, flags] = /^\/(.*)\/(\w*)$/s.exec(e.value)!,
      re = new RegExp(body, flags.replace(/[gy]/g, ""));
    return (v) => typeof v === "string" && re.test(pathOf(v));
  }
  const given =
      e.type !== "LiteralExpression" ? "" : e.quoted ? String(e.value) : text.slice(e.location.start, e.location.end),
    [, touch, rest] = /^(?:(read|search|edit)(?:s|es|ed)?:)?(.*)$/is.exec(given.trim())!,
    own = touch?.toLowerCase();
  let end = plain(rest);
  const whole = /^(?:\/|~(?:\/|$)|[a-z]:\/)/i.test(end);
  if (!whole) end = end.replace(/^(?:\.\.?(?:\/|$))+/, "");
  end = end.replace(/(.)\/+$/, "$1");
  if (!end) throw new FilterError(`gives ${f.name} no file: write one such as ${EXAMPLES.paths(f.name)}`);
  return (v) =>
    typeof v === "string" &&
    (!own || v.startsWith(own + ":")) &&
    (pathOf(v) === end || (!whole && pathOf(v).endsWith("/" + end)));
}
const EXAMPLES = {
  text: (n: string) => `${n}:word or ${n}:"a few words"`,
  texts: (n: string) => `${n}:word or ${n}:"a few words"`,
  paths: (n: string) => `${n}:lib/store.ts or ${n}:edit:store.ts`,
  number: (n: string) => `${n}:>2 or ${n}:[1 TO 5]`,
  time: (n: string) => `${n}:>=2026-12-01 or ${n}:"2026-12-01 12:00"`,
  duration: (n: string) => `${n}:>2h`,
  tokens: (n: string) => `${n}:>500k`,
  flag: (n: string) => `${n}:true`,
};
/** A session's fields, each with a value of its kind, to test a term on. */
const SAMPLE: Facets = Object.fromEntries(
  FIELDS.map((f) => [
    f.name,
    ["number", "time", "duration", "tokens"].includes(f.type)
      ? 0
      : f.type === "flag"
        ? false
        : f.type === "texts"
          ? ["x"]
          : "x",
  ]),
);

/** The fields a filter tests: all those of text for a word alone. */
export function fieldsOf(f: Filter): Set<string> {
  const names = new Set<string>();
  const walk = (q: LiqeQuery): void => {
    if (q.type === "LogicalExpression") {
      walk(q.left!);
      walk(q.right!);
    } else if (q.type === "UnaryOperator") walk(q.operand!);
    else if (q.type === "ParenthesizedExpression") walk(q.expression);
    else if (q.type === "Tag" && q.field.type === "Field") names.add(q.field.name);
  };
  walk(f.query);
  return names;
}

/** Whether a filter tests only fields known from where a session is found. */
export const needsNoTranscript = (f: Filter) => [...fieldsOf(f)].every((n) => BY_NAME.get(n)?.known);

/** Whether a session's fields pass the filter. */
export const passes = (f: Filter, facets: Facets) => test(f.query, facets);
