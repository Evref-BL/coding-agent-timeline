// A page of the timeline as the agent commands' source, in place of this
// machine's transcripts: its sessions, and the records a reader of their
// transcripts would hand on, made from the page's data. A report someone sent
// is read this way, so that the commands answer of it what they answer of a
// session here, as far as the page holds it.
import fs from "node:fs";
import path from "node:path";
import { BuildError } from "./errors.ts";
import { CALL, FLAG, LEFT_OUT } from "./data.ts";
import type { LeftOut, PageData } from "./data.ts";
import { WORK_BITS, workIn } from "./outcomes.ts";
import { readPageFile } from "./page-file.ts";
import type {
  HostName,
  MessageRecord,
  PromptKind,
  Session,
  SessionSource,
  SourceReader,
  SourceRecord,
} from "./sources.ts";

/** The format a page's sessions are read in. */
export const PAGE_FORMAT = "timeline page";

/** What a page does not hold, beside what an export or report left out:
 * `depth`, its calls' arguments and answers; `ids`, its calls' ids;
 * `files`, the files its calls touched. */
export type Lacks = LeftOut | "ids" | "files";

/** A page read: its file, its data, its sessions as sources, and each
 * session's records, made once. */
export interface PageRead {
  file: string;
  data: PageData;
  warnings?: string[];
  sources: SessionSource[];
  lacks: Lacks[];
  /** By the locator of a session or of its subagent, its session's index
   * in the data and its subagent's id, empty for the session's own agent. */
  parts: Map<string, Part>;
  records: Map<number, SourceRecord[]>;
  /** By session, the indexes of its prompts, its subagents' prompts and its
   * calls; and each failed call's message and class, by call. */
  bySession: { prompts: number[]; agentPrompts: number[]; calls: number[] }[];
  failures: Map<number, { message: string; cls: string }>;
  /** What the file was when read: its size and last change. */
  stamp: string;
}

/** A session's or a subagent's part of a page. */
interface Part {
  session: number;
  agent: string;
}

/** The pages read, the last read last: a long-lived server keeps the two it
 * read last, each until its file changes. */
const pages = new Map<string, PageRead>();
const KEPT_PAGES = 2;

const KINDS: PromptKind[] = ["human", "command", "shell", "peer", "notification"];

/** The page in `file`, read once: a BuildError where it is no page the
 * commands can read. */
export function readPage(file: string): PageRead {
  // One page under any of its paths: a link, or a relative path.
  let at = path.resolve(file),
    stamp = "";
  try {
    at = fs.realpathSync.native(at);
    const st = fs.statSync(at);
    stamp = `${st.size}:${st.mtimeMs}`;
  } catch {
    // readPageFile says why it cannot be read.
  }
  const had = pages.get(at);
  pages.delete(at);
  if (had && had.stamp === stamp) {
    pages.set(at, had);
    return had;
  }
  const { data, warnings } = readPageFile(at);
  const ids = data.sessions.map((_, i) => sessionIdOf(data, i));
  const twice = ids.find((id, i) => ids.indexOf(id) !== i);
  if (twice !== undefined) throw new BuildError(`${at} is not read: it holds two sessions with the id ${twice}`);
  const parts = new Map<string, Part>();
  const agentIds = agentIdsOf(data);
  const sources = data.sessions.map((s, i): SessionSource => {
    const id = sessionIdOf(data, i);
    const locator = `${at}#${s.host ?? "claude"}:${id}`;
    parts.set(locator, { session: i, agent: "" });
    const subagents = (data.agents ?? []).flatMap(([si], k) => {
      if (si !== i) return [];
      const sub = `${locator}/${agentIds[k]}`;
      parts.set(sub, { session: i, agent: agentIds[k] });
      return [{ id: agentIds[k], locator: sub, run: null }];
    });
    return {
      host: s.host ?? "claude",
      id,
      locator,
      folder: at,
      updated: data.t0 + s.b,
      created: data.t0 + s.a,
      format: { name: PAGE_FORMAT, version: `v${data.v}` },
      parent: s.f != null ? sessionIdOf(data, s.f) : null,
      subagents,
    };
  });
  const left = new Set<Lacks>(data.left ?? []);
  if (!data.depth) left.add("depth");
  if (!data.callIds) left.add("ids");
  if (!data.touches) left.add("files");
  const lacks = [...LEFT_OUT, "ids" as const, "files" as const].filter((k) => left.has(k));
  // Each session's prompts and calls, found once: a whole machine's page
  // holds thousands of sessions.
  const bySession = data.sessions.map(() => ({
    prompts: [] as number[],
    agentPrompts: [] as number[],
    calls: [] as number[],
  }));
  data.prompts.forEach((p, k) => bySession[p.s].prompts.push(k));
  (data.agentPrompts ?? []).forEach((p, k) => bySession[data.agents![p.g][0]].agentPrompts.push(k));
  for (let j = 0; j < data.calls.length / CALL.size; j++)
    bySession[data.calls[j * CALL.size + CALL.session]].calls.push(j);
  const failures = new Map<number, { message: string; cls: string }>();
  for (let j = 0; j < data.fails.length; j += 4)
    failures.set(data.fails[j], {
      message: data.failMsgs[data.fails[j + 3]],
      cls: data.failClasses[data.fails[j + 1]],
    });
  const read: PageRead = {
    file: at,
    data,
    ...(warnings && { warnings }),
    sources,
    lacks,
    parts,
    records: new Map(),
    bySession,
    failures,
    stamp,
  };
  pages.set(at, read);
  while (pages.size > KEPT_PAGES) pages.delete(pages.keys().next().value!);
  return read;
}

/** Whether a source is a page's session. */
export const isPageSource = (s: SessionSource) => s.format.name === PAGE_FORMAT;

/** The page a source, or a locator of its, is from. */
const pageOf = (locator: string): PageRead | undefined => {
  for (const p of pages.values()) if (p.parts.has(locator)) return p;
  return undefined;
};

/** What the source of a page's session did not tell, as the page says. */
export const lacksOnPage = (s: SessionSource): readonly string[] => {
  const page = pageOf(s.locator);
  return page?.data.sessions[page.parts.get(s.locator)!.session].lacks ?? [];
};

/** Whether a locator is a page's session's or subagent's. */
export const isPageLocator = (locator: string) => pageOf(locator) !== undefined;

/** A session's whole id: its UUID where the page holds it, else its short id. */
const sessionIdOf = (data: PageData, i: number) => data.sessions[i].uid ?? data.sessions[i].id;

/** The turn a page's prompt opens, by its index: its record's id, else
 * prompt-N, its place among the page's prompts. */
export const promptTurn = (data: PageData, k: number) => data.prompts[k].id ?? `prompt-${k + 1}`;

/** Each subagent's id, by its index in the data: the one its transcript gave
 * it, else one by its place. */
export const agentIdsOf = (data: PageData) => (data.agents ?? []).map(([, , id], k) => id ?? `agent-${k + 1}`);

/** The page's locators among `locators` whose records hold one of `ids`, as
 * a record's own or its call's. */
export function pageHolding(locators: string[], ids: string[]): string[] {
  return locators.filter((loc) => {
    const page = pageOf(loc);
    const part = page?.parts.get(loc);
    if (!page || !part) return false;
    return recordsOf(page, part.session).some(
      (r) =>
        r.locator === loc &&
        ((r.type === "result" && r.call !== null && ids.includes(r.call)) ||
          ((r.type === "call" || r.type === "message") && r.id !== null && ids.includes(r.id))),
    );
  });
}

/** The records of a page's session, its subagents' among them, in the order
 * they were written, as a reader of its transcripts hands them on. */
function recordsOf(page: PageRead, i: number): SourceRecord[] {
  const had = page.records.get(i);
  if (had) return had;
  const d = page.data;
  const t0 = d.t0;
  const session = sessionIdOf(d, i);
  const own = page.sources[i].locator;
  const agentIds = agentIdsOf(d);
  const lines = new Map<string, number>();
  // Each record's place: its transcript, and its line there, in the order
  // made; a turn opens where its prompt is.
  const at = (locator: string, same = false) => {
    const n = (lines.get(locator) ?? 0) + (same ? 0 : 1);
    lines.set(locator, n);
    return { session, locator, line: n, copied: false };
  };
  const out: { r: SourceRecord; order: number }[] = [];
  const push = (r: SourceRecord) => out.push({ r, order: out.length });
  const turnOf = (p: number) => (p >= 0 ? promptTurn(d, p) : null);
  const message = (
    base: ReturnType<typeof at>,
    agent: string,
    t: number,
    role: MessageRecord["role"],
    kind: MessageRecord["kind"],
    text: string,
    turn: string | null,
    id: string | null = null,
    branch: string | null = null,
  ): MessageRecord => ({
    ...base,
    type: "message",
    agent,
    t,
    id,
    role,
    kind,
    text,
    turn,
    queued: false,
    response: null,
    cwd: null,
    branch,
  });
  // The agent's messages before its answer, then its answer.
  const said = (
    p: { t: number; e?: number; a?: string; aa?: number[]; mx?: [number, string][] },
    locator: string,
    agent: string,
    turn: string | null,
  ) => {
    for (const [dt, text] of p.mx ?? []) push(message(at(locator), agent, t0 + p.t + dt, "agent", "text", text, turn));
    if (p.a)
      push(message(at(locator), agent, t0 + p.t + (p.aa?.[0] ?? (p.e ?? p.t) - p.t), "agent", "text", p.a, turn));
  };

  const mine = page.bySession[i];
  for (const k of mine.prompts) {
    const p = d.prompts[k];
    const turn = turnOf(k)!;
    const t = t0 + p.t;
    const base = at(own);
    push({ ...base, type: "turn", agent: "", t, id: turn, inferred: false, prompt: p.id ?? null });
    // A prompt with no id is named by its turn, so that its number finds it.
    push({
      ...message(at(own, true), "", t, "user", KINDS[p.k], p.x, turn, p.id ?? turn, p.br || null),
      ...(p.n !== undefined && { n: p.n }),
    });
    said(p, own, "", turn);
  }

  // Each subagent's locator, and its prompts' times and ids: a subagent's
  // records are in the turn its last prompt before them opened, none where
  // the page holds no id for it.
  const subOf = (k: number) => `${own}/${agentIds[k]}`;
  const told = new Map<number, { t: number; id: string | null }[]>();
  for (const k of mine.agentPrompts) {
    const p = d.agentPrompts![k];
    const agent = agentIds[p.g],
      locator = subOf(p.g),
      turn = p.id ?? null;
    if (!told.has(p.g)) told.set(p.g, []);
    told.get(p.g)!.push({ t: p.t, id: turn });
    push({
      ...message(at(locator), agent, t0 + p.t, "user", "task", p.x, turn, turn),
      ...(p.n !== undefined && { n: p.n }),
    });
    said(p, locator, agent, turn);
  }
  const subTurn = (g: number, t: number) => {
    const list = told.get(g) ?? [];
    let id = list[0]?.id ?? null;
    for (const x of list) if (x.t <= t) id = x.id;
    return id;
  };

  // Who started which subagent, by call.
  const started = new Map<number, string>();
  (d.agents ?? []).forEach(([s, c], k) => {
    if (s === i && c >= 0) started.set(c, agentIds[k]);
  });
  for (const j of mine.calls) {
    const c = (k: keyof typeof CALL) => d.calls[j * CALL.size + CALL[k]];
    // A call of another session's subagent is none of this session's.
    const given = d.callAgents?.[j] ?? 0;
    const g = given > 0 && d.agents?.[given - 1]?.[0] === i ? given : 0;
    const agent = g > 0 ? agentIds[g - 1] : d.callAgents || !(c("flags") & FLAG.subagent) ? "" : "sidechain";
    const locator = g > 0 ? subOf(g - 1) : own;
    const id = d.callIds?.[j] || `call-${j + 1}`;
    const name = d.tools[c("tool")];
    const turn = g > 0 ? subTurn(g - 1, c("start")) : turnOf(c("prompt"));
    const t = t0 + c("start");
    const detail = d.details[c("detail")];
    push({
      ...at(locator),
      type: "call",
      agent,
      t,
      id,
      name,
      // Its arguments where the page holds them, else what it acted on.
      input: d.depth ? d.depth.args[j] : detail || null,
      message: null,
      turn,
      cwd: null,
      branch: null,
      ...(d.checkKinds && { work: workIn(c("flags") & WORK_BITS, d.checkKinds) }),
    });
    if (c("flags") & FLAG.noResult) continue;
    const failed = (c("flags") & FLAG.failed) !== 0;
    push({
      ...at(locator),
      type: "result",
      agent,
      t: t + c("tenths") / 10,
      call: id,
      tool: name,
      outcome: failed ? "error" : "ok",
      content: d.depth?.answers[j] ?? (failed ? (page.failures.get(j)?.message ?? null) : null),
      ...(failed && page.failures.has(j) && { failure: page.failures.get(j)!.cls }),
      turn,
      subagent: started.get(j) ?? null,
      run: null,
    });
  }
  for (const [t, s, manual, before] of d.compactions ?? [])
    if (s === i)
      push({
        ...at(own),
        type: "compaction",
        agent: "",
        t: t0 + t,
        id: null,
        manual: manual === null ? null : manual === 1,
        tokensBefore: before,
      });
  for (const [t, s, attempt, retries, reason] of d.apiErrors ?? [])
    if (s === i) push({ ...at(own), type: "api-error", agent: "", t: t0 + t, id: null, attempt, retries, reason });

  // In the order written: by time, each transcript's records in their order.
  const records = out.sort((a, b) => (a.r.t ?? 0) - (b.r.t ?? 0) || a.order - b.order).map((x) => x.r);
  page.records.set(i, records);
  return records;
}

/** What reading a page's session says of it. */
function sessionOf(page: PageRead, i: number): Session {
  const d = page.data,
    s = d.sessions[i];
  return {
    host: (s.host ?? "claude") as HostName,
    id: sessionIdOf(d, i),
    source: page.sources[i],
    folder: page.file,
    project: d.projects[s.p] ?? "",
    start: d.t0 + s.a,
    end: d.t0 + s.b,
    cwd: null,
    cwds: new Set(),
    client: s.entry || null,
    version: null,
    title: s.title || null,
    name: null,
    copiedTitle: null,
    copiedName: null,
    fork: s.f != null ? { session: sessionIdOf(d, s.f), t: d.t0 + (s.ft ?? s.a) } : null,
  };
}

/** The reader of pages' sessions, Claude Code's and Codex's alike: each
 * source keeps its own host, which its references spell. */
export const pageReader: SourceReader = {
  host: "claude",
  label: "Page",
  homes: () => [],
  discover: () => [],
  mayHaveStartedIn: () => false,
  mayBelongTo: (source, project) => (projectOfSource(source) ?? "").toLowerCase() === project,
  projectOf: (source) => projectOfSource(source),
  current: () => null,
  lineCalls: () => ({ calls: [], results: [] }),
  covers: () => ["turn", "message", "call", "result", "compaction", "api-error"],
  order: (sources) => sources,
  files: (source) => [source.locator, ...source.subagents.map((p) => p.locator)],
  read(sources, onRecord, select) {
    const sessions = new Map<string, Session>();
    for (const src of sources) {
      const page = pageOf(src.locator);
      const part = page?.parts.get(src.locator);
      if (!page || !part) continue;
      sessions.set(src.id, sessionOf(page, part.session));
      const wanted = new Set([src.locator, ...src.subagents.map((a) => a.locator)]);
      for (const r of recordsOf(page, part.session)) {
        if (!wanted.has(r.locator)) continue;
        // A read that wants only what places the rest gets the turns and
        // the prompts that open them; any other gets all, as the lines a
        // transcript's selection leaves are only a read's saving.
        if (select?.(r.locator) === false && r.type !== "turn" && !(r.type === "message" && r.role === "user"))
          continue;
        onRecord(r);
      }
    }
    return { sessions, coverage: [] };
  },
};

/** The project of a page's session, by its source. */
function projectOfSource(source: SessionSource): string | null {
  const page = pageOf(source.locator);
  const part = page?.parts.get(source.locator);
  return page && part ? (page.data.projects[page.data.sessions[part.session].p] ?? null) : null;
}
