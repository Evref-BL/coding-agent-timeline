// The filter: which sessions to keep, written as a query such as
// host:codex AND model:opus-5.5. Its syntax is Lucene's, which liqe parses
// and tests. Its fields are the sessions', each read here from a page's
// data: the page reads them from its own, and the commands from the data
// the build makes of the sessions in scope, so both say the same.
//
// The page runs this too: nothing here may need Node.
import { parse, test, type ExpressionToken, type LiqeQuery, type TagToken } from "liqe";
import type { PageData } from "./data.ts";
import { toolName } from "./tool-names.ts";

/** What the fields are read from: a page's sessions, turns and calls. */
export type FilterData = Pick<PageData, "sessions" | "projects" | "prompts" | "tools" | "calls"> &
  Partial<Pick<PageData, "agents" | "callAgents" | "compactions">>;

/** A session's fields, by name, as a filter tests them. */
export type Facets = Record<string, string | string[] | number>;

/** What a session is read from: its turns and calls, by index. */
interface Of {
  d: FilterData;
  turns: number[][];
  calls: number[][];
  agents: number[];
  compactions: number[];
}

/** A field of a session: its name, what it holds, for the help, and its
 * value. Text is compared in lower case, and a name that is written several
 * ways, such as a model's, is made one by `norm`, in the filter as in the
 * data. A field `known` from where a session is found needs none of its
 * transcript read. */
export interface Field {
  name: string;
  type: "text" | "texts" | "number";
  help: string;
  norm?: (s: string) => string;
  known?: true;
  of: (x: Of, s: number) => string | string[] | number;
}

/** A name in lower case, its spaces, dots, underscores and slashes as
 * dashes: Opus 5.5, opus-5.5 and claude-opus-5-5 meet as opus-5-5. */
const dashed = (s: string) => s.toLowerCase().replace(/[\s._/]+/g, "-");
const distinct = (list: Iterable<string>) => [...new Set([...list].filter(Boolean))].sort();
const HOSTS: Record<string, string> = { claude: "Claude Code", codex: "Codex" };

/** The fields, in the order the help lists them. */
export const FIELDS: readonly Field[] = [
  {
    name: "host",
    type: "text",
    help: "the agent it ran in: claude (Claude Code) or codex (Codex)",
    norm: dashed,
    known: true,
    of: (x, s) => HOSTS[x.d.sessions[s].host ?? "claude"] ?? x.d.sessions[s].host ?? "",
  },
  {
    name: "app",
    type: "text",
    help: "what it was started from: Claude Code's entrypoint, such as cli or claude-vscode, or Codex's client",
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
    of: (x, s) => distinct(x.calls[s].map((i) => x.d.tools[x.d.calls[i * 8 + 5]])),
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
    help: "how many prompts a person sent in it",
    of: (x, s) => x.d.sessions[s].np ?? x.turns[s].filter((k) => x.d.prompts[k].k <= 2).length,
  },
  {
    name: "calls",
    type: "number",
    help: "how many tool calls it made, its subagents included",
    of: (x, s) => x.calls[s].length,
  },
  {
    name: "failed",
    type: "number",
    help: "how many of its tool calls failed",
    of: (x, s) => x.calls[s].filter((i) => x.d.calls[i * 8 + 4] & 2).length,
  },
  {
    name: "subagents",
    type: "number",
    help: "how many of its subagents made a tool call",
    of: (x, s) => x.agents[s],
  },
  {
    name: "compactions",
    type: "number",
    help: "how many times its context was compacted",
    of: (x, s) => x.compactions[s],
  },
  {
    name: "cost",
    type: "number",
    help: "what its model requests would cost at API list prices, in US dollars",
    of: (x, s) => x.d.sessions[s].cost,
  },
];

const BY_NAME = new Map(FIELDS.map((f) => [f.name, f]));
const lower = (s: string) => s.toLowerCase();
const normOf = (f: Field | undefined) => f?.norm ?? lower;

/** Each session's fields, in the order of the data's sessions. */
export function facetsOf(d: FilterData): Facets[] {
  const n = d.sessions.length,
    turns: number[][] = d.sessions.map(() => []),
    calls: number[][] = d.sessions.map(() => []),
    agents = Array.from({ length: n }, () => 0),
    compactions = Array.from({ length: n }, () => 0);
  d.prompts.forEach((p, k) => turns[p.s]?.push(k));
  const nc = (d.calls.length / 8) | 0;
  for (let i = 0; i < nc; i++) calls[d.calls[i * 8 + 3]]?.push(i);
  // A subagent counts where it made a call, as on the page.
  const busy = new Set<number>();
  if (d.callAgents?.length === nc) for (const a of d.callAgents) if (a > 0) busy.add(a - 1);
  d.agents?.forEach(([s], a) => {
    if (busy.has(a) && s < n) agents[s]++;
  });
  for (const [, s] of d.compactions ?? []) if (s < n) compactions[s]++;
  const x: Of = { d, turns, calls, agents, compactions };
  const written = (f: Field, v: string | string[] | number) =>
    typeof v === "number" ? v : Array.isArray(v) ? distinct(v.map(normOf(f))) : normOf(f)(v);
  return d.sessions.map((_, s) => Object.fromEntries(FIELDS.map((f) => [f.name, written(f, f.of(x, s))])));
}

/** The data of these sessions that holds only what is known from where
 * each is found: enough for a filter that `needsNoTranscript`. */
export const knownData = (sessions: readonly { id: string; host: string }[]): FilterData =>
  ({
    projects: [""],
    sessions: sessions.map((s) => ({ id: s.id, host: s.host, title: "", p: 0, entry: "", a: 0, b: 0, cost: 0 })),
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
    query = parse(text);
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
  const terms = FIELDS.filter((f) => f.type !== "number").map((f) =>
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
  if (f.type === "number") {
    if (e.type !== "RangeExpression" && !(e.type === "LiteralExpression" && typeof e.value === "number"))
      throw new FilterError(`gives ${f.name} no number: write one such as ${EXAMPLES.number(f.name)}`);
    // field:N is the number N, not a number that holds its digits.
    const operator =
      op === ":" && e.type === "LiteralExpression" ? { ...q.operator, operator: ":=" as const } : q.operator;
    checkedTag = { ...q, field: { ...q.field, name, path: [name] }, operator };
  } else {
    if (op !== ":" || e.type === "RangeExpression")
      throw new FilterError(
        `compares ${f.name}, which is text: only numbers compare, such as cost:>2 or calls:[1 TO 5]`,
      );
    checkedTag = { ...q, field: { ...q.field, name, path: [name] }, expression: asWritten(e, f, text) };
  }
  // A term that reads may still fail where it is tested, as a pattern that
  // is not one does: each is tested once here, where it can be said.
  try {
    test(checkedTag, SAMPLE);
  } catch (err) {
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
const EXAMPLES = {
  text: (n: string) => `${n}:word or ${n}:"a few words"`,
  texts: (n: string) => `${n}:word or ${n}:"a few words"`,
  number: (n: string) => `${n}:>2 or ${n}:[1 TO 5]`,
};
/** A session's fields, each with a value of its kind, to test a term on. */
const SAMPLE: Facets = Object.fromEntries(
  FIELDS.map((f) => [f.name, f.type === "number" ? 0 : f.type === "texts" ? ["x"] : "x"]),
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
