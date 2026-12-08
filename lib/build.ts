// Builds timeline.html in a folder: every Claude Code session on this machine
// (prompts, tool calls, tokens), the git commits, pull requests and releases
// of the repositories they worked in, and what the plugins named in the
// folder's config.json add, on one timeline.
//
// Reads ~/.claude/projects, the git repositories under the sessions'
// folders, GitHub through gh and GitLab through glab. Writes timeline.html
// and .data.json, which hold the prompts: keep them on this machine.
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import zlib from "node:zlib";
import { KINDS, callReader, clipEnds, kindOf } from "./calls.ts";
import { PRICES_REF, costOf, costParts, priced, pricesOf } from "./cost.ts";
import { PAGE_KEYS, RECORD_ID, RESOURCE_KEY, SESSION_ID, VERSION } from "./data-rules.ts";
import { readData } from "./data.ts";
import type {
  AgentPrompt as OutAgentPrompt,
  Commit as OutCommit,
  Depth as InDepth,
  LeftOut,
  PageData,
  PluginData as OutPlugin,
  Prompt as OutPrompt,
  PullRequest as OutPr,
  Section,
  Session as OutSession,
} from "./data.ts";
import { BuildError } from "./errors.ts";
import { FAIL_CLASSES, failures } from "./failures.ts";
import { PR_URL, readGithub, readGitlab } from "./forges.ts";
import type { GithubPr, MergeRequest, Release } from "./forges.ts";
import { GIT_COMMIT, GIT_OPTS, authorPattern, commitUrl, readGit, sameRepo } from "./git.ts";
import type { Commit, Repo } from "./git.ts";
import { log, quietly } from "./log.ts";
import { READERS } from "./hosts/index.ts";
import { identity, redactor } from "./redact.ts";
import type { Redactor, Who } from "./redact.ts";
import { shortId, type SessionSource } from "./sources.ts";
import { writeSpans } from "./spans.ts";
import { linkTo } from "./terminal.ts";
import { Pattern, compare, firstText, isDict, roundEven, roundTo, sorted } from "./text.ts";
import type { Dict } from "./text.ts";
import { dayNumber, localDay, when } from "./time.ts";
import { coverageLine, projectLabel, readTranscripts, sameFolder } from "./transcripts.ts";
import type { SubPrompt } from "./transcripts.ts";
import type { Plugin, PluginCall, PromptKind, StartedSession } from "./types.ts";

const ISSUES = "https://github.com/Evref-BL/coding-agent-timeline/issues";
const count = (n: number) => n.toLocaleString("en-US");

/** config.json: whose commits, which forges, which plugins. */
export interface Config {
  author?: string;
  since?: string;
  github?: { user?: string };
  gitlab?: { host?: string };
  plugins?: unknown[];
}

/** config.json in the folder (config.example.json shows one): whose commits,
 * which forges, which plugins. */
export function loadConfig(dir: string): Config {
  const file = path.join(dir, "config.json");
  let cfg: unknown = {};
  if (fs.existsSync(file)) {
    try {
      cfg = JSON.parse(fs.readFileSync(file, "utf8"));
    } catch (e) {
      throw new BuildError(`config.json: ${(e as Error).message}`);
    }
    if (!isDict(cfg)) throw new BuildError("config.json is to hold an object");
  }
  const raw = cfg as Dict;
  const shapes: Record<string, string> = {
    author: "string",
    since: "string",
    github: "object",
    gitlab: "object",
    plugins: "array",
  };
  const is: Record<string, (v: unknown) => boolean> = {
    string: (v) => typeof v === "string",
    object: isDict,
    array: Array.isArray,
  };
  for (const [key, shape] of Object.entries(shapes)) {
    if (key in raw && !is[shape](raw[key]))
      throw new BuildError(`config.json: \`${key}\` is to be a${shape === "string" ? "" : "n"} ${shape}`);
  }
  for (const [key, sub] of [
    ["github", "user"],
    ["gitlab", "host"],
  ]) {
    const v = ((raw[key] ?? {}) as Dict)[sub];
    if (v !== undefined && typeof v !== "string")
      throw new BuildError(`config.json: \`${key}.${sub}\` is to be a string`);
  }
  const config = raw as Config;
  const named: [string, unknown][] = [
    ["author", config.author],
    ["github.user", config.github?.user],
    ["gitlab.host", config.gitlab?.host],
  ];
  for (const [name, v] of named) {
    if (typeof v === "string" && v.startsWith("<")) {
      throw new BuildError(`config.json: \`${name}\` still holds the example's ${v}: put yours, or remove it`);
    }
  }
  if ("since" in config && dayNumber(config.since!) === null) {
    throw new BuildError(
      `config.json: \`since\` is to be a day such as 2026-10-01, not ${JSON.stringify(config.since)}`,
    );
  }
  return config;
}

// A plugin's file: its source next to this module's, or the JS built from it.
const MODULE_EXT = import.meta.url.endsWith(".ts") ? ".ts" : ".js";

/** The plugins named, from this package's plugins/ folder, by config.json
 * unless `where` says what else named them. */
export async function loadPlugins(names: unknown[], where = "config.json"): Promise<Plugin[]> {
  const plugins: Plugin[] = [];
  for (const name of names) {
    if (typeof name !== "string" || !/^[a-z][a-z0-9_]*$/.test(name)) {
      throw new BuildError(
        `${where}: the plugin ${JSON.stringify(name)} is to be a plugin's file name in plugins/, such as "pharo"`,
      );
    }
    const file = new URL(`../plugins/${name}${MODULE_EXT}`, import.meta.url);
    if (!fs.existsSync(file))
      throw new BuildError(`${where} names the plugin "${name}", and plugins/${name}${MODULE_EXT} does not exist`);
    const mod = (await import(file.href)) as Plugin;
    if (mod.NAME !== name || !mod.LABEL)
      throw new BuildError(`plugins/${name}${MODULE_EXT} is to export NAME = "${name}" and a LABEL`);
    if (plugins.some((p) => p.NAME === name)) throw new BuildError(`${where} names the plugin "${name}" twice`);
    plugins.push(mod);
  }
  return plugins;
}

/** A resource type's key keys its group, lanes, sort and search scope in the
 * page: one of its own, unique, and no `/`; its items unique by project and
 * name, which key their lanes. */
function checkResources(plugins: Record<string, OutPlugin>): void {
  const seen = new Map<string, string>();
  for (const [name, p] of Object.entries(plugins)) {
    for (const t of p.resources) {
      const key = t.key;
      if (typeof key !== "string" || !RESOURCE_KEY.test(key) || PAGE_KEYS.includes(key)) {
        throw new BuildError(
          `plugin ${name}: the resource key ${JSON.stringify(key)} is to be a word of its own, none of ${JSON.stringify([...PAGE_KEYS].sort())}`,
        );
      }
      if (seen.has(key))
        throw new BuildError(`plugins ${seen.get(key)} and ${name} both have the resource key ${JSON.stringify(key)}`);
      seen.set(key, name);
      const items = t.items.map((it) => JSON.stringify([it.p, it.n]));
      if (new Set(items).size < items.length)
        throw new BuildError(`plugin ${name}: two ${t.many} share a project and a name`);
    }
  }
}

/** Where in a sorted list a value goes: before its equals (left), or after. */
function bisect(xs: number[], x: number, right: boolean): number {
  let lo = 0,
    hi = xs.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (right ? x < xs[mid] : !(xs[mid] < x)) hi = mid;
    else lo = mid + 1;
  }
  return lo;
}

const groupOf = <K, V>(map: Map<K, V[]>, key: K): V[] => {
  if (!map.has(key)) map.set(key, []);
  return map.get(key)!;
};

/** The model a turn used most, the first of them on a tie. */
function mostUsed(models: Map<string, number>): string {
  let best = "",
    n = 0;
  for (const [m, k] of models) if (k > n) [best, n] = [m, k];
  return best;
}

const MERGING = new Pattern(String.raw`gh pr merge|` + GIT_OPTS + String.raw`(?:merge|rebase|cherry-pick)\b`);

/** A pull request as the build reads them, GitHub's or GitLab's. */
type PullRequest = Omit<MergeRequest, "gitlab"> & { additions?: number; deletions?: number; gitlab?: true };

/** Evidence: the tool that gives it, and its sections. */
export interface Evidence {
  source: string;
  sections: Section[];
}

/** What an evidence function is called with: the session's folder and range,
 * in seconds since the epoch, and the resources its calls used,
 * {plugin: {kind: [name]}}. */
export interface EvidenceRange {
  cwd: string;
  start: number;
  end: number;
  resources: Record<string, Record<string, string[]>>;
}

/** Evidence as given: what checkEvidence takes, or a function answering it,
 * or a list of them. */
export type EvidenceGiven = object | ((range: EvidenceRange) => unknown) | null | undefined | EvidenceGiven[];

/** A page of some sessions, which `page` writes: the sessions, by their
 * whole ids; the window it holds, in seconds, cut at its edges, which it
 * opens on, an end not given its sessions' with a minute's margin; the one repository whose commits, pull requests and releases it
 * holds, owner/name, else those of the repositories the sessions worked in;
 * what its markers and views are kept under; the references it marks; the
 * GitHub user it reads GitHub as, else none; and what is told what it holds. */
export interface PageScope {
  sessions: ReadonlySet<string>;
  window: readonly [number | null, number | null];
  repo?: string | null;
  id: string;
  marks?: readonly string[];
  github?: string | null;
  held?: (holds: PageHolds, window: [number, number]) => void;
}

/** What a page holds: its sessions, turns, calls, commits, pull requests
 * and releases. */
export interface PageHolds {
  sessions: number;
  turns: number;
  calls: number;
  commits: number;
  prs: number;
  releases: number;
}

/** What build takes: see build. */
export interface BuildOptions {
  dir?: string;
  since?: string;
  github?: boolean;
  reuse?: boolean;
  spans?: boolean;
  session?: SessionSource | null;
  out?: string | null;
  folder?: string | null;
  plugins?: string[] | null;
  from?: string | null;
  to?: string | null;
  keep?: Iterable<string> | null;
  who?: Who | null;
  evidence?: EvidenceGiven;
  page?: PageScope | null;
}

/** The ids of the sessions not of Claude Code among `found` that a page of
 * `ids` reads: each named, and those it was forked from, up its forks. */
function threadsOf(found: SessionSource[], ids: ReadonlySet<string>): Set<string> {
  const byId = new Map(found.filter((s) => s.host !== "claude").map((s) => [s.id, s]));
  const out = new Set<string>();
  for (const id of ids)
    for (let s = byId.get(id); s && !out.has(s.id); s = s.parent ? byId.get(s.parent) : undefined) out.add(s.id);
  return out;
}

/**
 * Builds the page in `dir`, from its config.json. With `session`, a session
 * that findSession answered, the page is that session's report: it holds that
 * session alone, with each call's arguments and answer, and no git or forge,
 * what identifies the machine and its user blanked. It is written to `out`,
 * else as report-<id>.html in `folder`, `dir` by default, and no data is kept
 * for --reuse. `from` and `to` narrow the report to what ran between them;
 * `keep`, the parts of REPORT_PARTS it keeps, leaves the others out; `who` is
 * the identity to blank, this machine's by default.
 * `evidence` is what the tools that ran in the session say of this machine,
 * which the report holds beside its own facts: a list of what checkEvidence
 * takes, or of functions answering it, called with the session's folder and
 * range, {cwd, start, end} in seconds since the epoch, and the resources its
 * calls used, {plugin: {kind: [name]}}. A function that throws leaves its
 * message in the report.
 * With `page`, the page holds those sessions alone, in its window, and is
 * written to `out`; it reads no config.json, builds in the plugins named
 * alone, keeps no data for --reuse, and says nothing on stderr. Answers the
 * page's path.
 */
export function build(o: BuildOptions = {}): Promise<string> {
  return o.page ? quietly(() => written(o)) : written(o);
}

/** What build writes, and where. */
async function written({
  dir = process.cwd(),
  since,
  github = true,
  reuse = false,
  spans = false,
  session = null,
  out = null,
  folder = null,
  plugins: pluginNames = null,
  from = null,
  to = null,
  keep = null,
  who = null,
  evidence: given = null,
  page = null,
}: BuildOptions = {}): Promise<string> {
  // A report whose plugins are named, or a page, needs nothing of
  // config.json, which may be another tool's in a folder it runs in.
  const config: Config = (session && pluginNames != null) || page ? {} : loadConfig(dir);
  const plugins = await loadPlugins(
    pluginNames ?? config.plugins ?? [],
    pluginNames != null ? "--plugin" : "config.json",
  );
  for (const item of evidenceItems(given)) if (typeof item !== "function") checkEvidence(item);
  since = page ? "" : since || config.since;
  const cache = path.join(dir, ".data.json");
  if (since && dayNumber(since) === null)
    throw new BuildError(`--since is to be a day such as 2026-10-01, not ${JSON.stringify(since)}`);
  if (reuse) {
    if (!fs.existsSync(cache)) throw new BuildError("no data to reuse yet: run it without --reuse first");
    const blob = fs.readFileSync(cache, "utf8");
    // writePage refuses an older build's.
    if (!blob.startsWith(DATA_START)) return writePage(dir, blob);
    let data: unknown;
    try {
      data = JSON.parse(blob);
    } catch {
      throw new BuildError(".data.json is not JSON: run it without --reuse");
    }
    return writePage(dir, toWrite(data, blob, ".data.json", "run it without --reuse to build it again"));
  }
  // Before the long read, so that a missing author stops it; a page takes
  // git's author, else anyone's commits.
  const me = session ? null : authorPattern(config, dir, !!page);
  const reader = callReader(plugins);
  const { failClass, failPattern } = failures(plugins);
  // A report blanks what identifies the machine and its user.
  const redact = session ? redactor(who ?? identity()) : null;

  // Every host's sessions. A Claude Code session is read with the others of
  // its folder, which its forks share: a record copied from another session
  // is that session's. A Codex thread, kept in its day's folder, is read with
  // the threads it was forked from, whose records it copied.
  const found = Object.values(READERS).flatMap((r) => r.discover());
  const pageFolders =
    page &&
    new Set(found.filter((s) => s.host === "claude" && page.sessions.has(s.id)).map((s) => path.dirname(s.locator)));
  const pageThreads = page && threadsOf(found, page.sessions);
  const sources = found.filter(
    (s) =>
      (!session || sameFolder(s, session)) &&
      (!page || (s.host === "claude" ? pageFolders!.has(path.dirname(s.locator)) : pageThreads!.has(s.id))),
  );
  const {
    coverage,
    sessions,
    said: saidAt,
    prompts,
    calls,
    results,
    usage,
    usageAgent,
    prlinks,
    commitLinks,
    prFromCalls,
    texts,
    answers,
    compactions,
    apiErrors,
    spawns,
    subPrompts,
    subTexts,
  } = readTranscripts(sources, reader, {
    keepArgs: spans,
    ...(session && {
      deep: (s: string) => s === session.id,
      redact,
    }),
  });
  const late = coverage.filter((c) => c.agent === "" && c.byLastChange).length;
  if (late)
    log(
      `no creation time for ${late} transcripts: ordered by their last change, ` +
        "a fork resumed after its parent may take some of its parent's records",
    );
  if (!session) log(`transcripts: ${sessions.size} sessions, ${prompts.size} prompts, ${calls.size} tool calls`);
  // What could not be read: the session's own transcripts' for a report.
  const covered = session ? coverage.filter((c) => c.session === session.id) : coverage;
  const unreadable = session && covered.find((c) => c.agent === "" && c.error !== null);
  if (unreadable) throw new BuildError(`session ${session.id} could not be read: ${unreadable.error}`);
  const left = coverageLine(covered);
  if (left) log(left);

  /** A session read to its end, as every session started holds. */
  const info = (s: string) => sessions.get(s) as StartedSession;
  // A page's window: what it was given, else from its sessions' first
  // record to their last, a minute wider each side, so that what starts or
  // ends there is not cut. Its sessions are those it names that ran in it.
  let pageWin: [number, number] = [0, 0];
  if (page) {
    const own = [...sessions.keys()].filter((s) => page.sessions.has(s) && sessions.get(s)!.start !== null).map(info);
    const a = page.window[0] ?? Math.min(...own.map((v) => v.start)) - 60,
      b = page.window[1] ?? Math.max(...own.map((v) => v.end)) + 60;
    pageWin = [a, Math.max(b, a + 60)];
  }
  const onPage = (s: string) =>
    !page || (page.sessions.has(s) && info(s).start <= pageWin[1] && info(s).end >= pageWin[0]);
  // Sessions in order of their start, each fork right after its parent.
  const started = [...sessions.keys()]
    .filter((s) => sessions.get(s)!.start !== null && (!session || s === session.id) && onPage(s))
    .sort((a, b) => info(a).start - info(b).start);
  const startedSet = new Set(started);
  const parent = new Map<string, string>();
  for (const s of started) {
    const fork = info(s).fork;
    if (fork && !session && startedSet.has(fork.session)) parent.set(s, fork.session);
  }
  const children = new Map<string, string[]>();
  for (const s of started) if (parent.has(s)) groupOf(children, parent.get(s)).push(s);
  const sids: string[] = [],
    depth = new Map<string, number>();
  const visit = (s: string, d: number) => {
    sids.push(s);
    depth.set(s, d);
    for (const c of children.get(s) ?? []) visit(c, d + 1);
  };
  for (const s of started) if (!parent.has(s)) visit(s, 0);
  if (!sids.length)
    throw new BuildError(
      session
        ? `session ${session.id} holds no prompt or call yet`
        : page
          ? "none of the sessions in scope holds a prompt or a call"
          : `no sessions in ${Object.values(READERS)
              .map((r) => r.home())
              .join(" or ")}`,
    );
  const t0 = Math.floor(Math.trunc(sids.reduce((m, s) => Math.min(m, info(s).start), Infinity)) / 3600) * 3600;
  since = page ? localDay(pageWin[0]) : since || localDay(t0);
  // A report narrowed to a window, and a page, keep what ran in it, cut at
  // its edges.
  const win = page ? pageWin : session && (from || to) ? reportWindow(info(sids[0]), from, to) : null;
  const clamp = (t: number) => Math.min(Math.max(t, win![0]), win![1]);
  const inWin = (a: number, b: number) => !win || (a <= win[1] && b >= win[0]);
  const sidx = new Map(sids.map((s, i) => [s, i]));
  const projectNames: string[] = [],
    pidx = new Map<string, number>(),
    outSessions: OutSession[] = [];
  for (const s of sids) {
    const v = info(s);
    const pname = projectLabel(v);
    if (!pidx.has(pname)) {
      pidx.set(pname, projectNames.length);
      projectNames.push(pname);
    }
    const out: OutSession = {
      // A Codex id starts with its time, which threads started together
      // share: its end tells them apart.
      id: shortId(v.host, s),
      ...(SESSION_ID.test(s) && { uid: s }),
      ...(v.host !== "claude" && { host: v.host }),
      title: firstText(v.title, v.name, v.copiedTitle, v.copiedName),
      p: pidx.get(pname)!,
      entry: v.client ?? "",
      a: Math.trunc((win ? clamp(v.start) : v.start) - t0),
      b: Math.trunc((win ? clamp(v.end) : v.end) - t0),
      cost: 0,
    };
    if (parent.has(s))
      Object.assign(out, { f: sidx.get(parent.get(s)!), ft: Math.trunc(v.fork!.t - t0), d: depth.get(s) });
    outSessions.push(out);
  }

  // A prompt's and a subagent's prompt's record id: none for a record the
  // transcript gave no id.
  const withId = <T extends object>(p: { id: string | null }, out: T): T =>
    p.id !== null && RECORD_ID.test(p.id) ? { id: p.id, ...out } : out;

  // Prompts, by session and time; every call and token count belongs to the
  // last prompt of its session before it.
  const plist = [...prompts.values()]
    .filter((p) => sidx.has(p.sid))
    .sort((a, b) => sidx.get(a.sid)! - sidx.get(b.sid)! || a.t - b.t);
  const bySession = new Map<string, { ts: number[]; idx: number[] }>(),
    position: number[] = [];
  plist.forEach((p, i) => {
    if (!bySession.has(p.sid)) bySession.set(p.sid, { ts: [], idx: [] });
    const g = bySession.get(p.sid)!;
    position.push(g.ts.length);
    g.ts.push(p.t);
    g.idx.push(i);
  });
  // Each prompt a person sent, numbered in its session's whole transcript,
  // whatever window the page shows of it; and how many each session holds.
  const PERSON: ReadonlySet<PromptKind> = new Set(["human", "command", "shell"]);
  const numbers = new Map<number, number>(),
    sent = new Map<string, number>();
  plist.forEach((p, i) => {
    if (!PERSON.has(p.kind)) return;
    const n = (sent.get(p.sid) ?? 0) + 1;
    sent.set(p.sid, n);
    numbers.set(i, n);
  });
  for (const [sid, n] of sent) outSessions[sidx.get(sid)!].np = n;
  const promptAt = (sid: string, t: number) => {
    const g = bySession.get(sid);
    if (!g) return -1;
    const k = bisect(g.ts, t, true) - 1;
    return k >= 0 ? g.idx[k] : -1;
  };

  const tokens = plist.map((): OutPrompt["tk"] => [0, 0, 0, 0, 0]),
    costs = plist.map(() => 0),
    // What each kind of token cost, input, cache writes, reads and output;
    // and what the subagents' requests cost of it.
    kindCosts = plist.map((): [number, number, number, number] => [0, 0, 0, 0]),
    subCosts = plist.map(() => 0),
    models = plist.map(() => new Map<string, number>());
  // The largest context the main agent sent in each turn: its input, read
  // from the cache or written to it.
  const context = plist.map(() => 0);
  const unpriced = new Map<string, number>();
  for (const [mid, [sid, t, i, o, cr, cw, cw1h, web, model, fast]] of usage) {
    if (model && !model.startsWith("<") && !priced(model)) unpriced.set(model, (unpriced.get(model) ?? 0) + 1);
    if (sidx.has(sid)) outSessions[sidx.get(sid)!].cost += costOf(model, i, o, cr, cw, cw1h, web, fast);
    const k = promptAt(sid, t);
    if (k >= 0) {
      const tk = tokens[k];
      tk[0] += i;
      tk[1] += o;
      tk[2] += cr;
      tk[3] += cw;
      tk[4] += 1;
      const c = costOf(model, i, o, cr, cw, cw1h, web, fast),
        parts = costParts(model, i, o, cr, cw, cw1h, web, fast);
      costs[k] += c;
      if (parts) {
        const ck = kindCosts[k];
        ck[0] += parts.input;
        ck[1] += parts.cacheWrite + parts.cacheWrite1h;
        ck[2] += parts.cacheRead;
        ck[3] += parts.output;
      }
      if (usageAgent.get(mid)) subCosts[k] += c;
      if (model && !model.startsWith("<")) models[k].set(model, (models[k].get(model) ?? 0) + 1);
      if (!usageAgent.get(mid)) context[k] = Math.max(context[k], i + cr + cw);
    }
  }

  if (spans) {
    const n = writeSpans(path.join(dir, "spans", "host.jsonl"), {
      sids,
      sessions,
      plist,
      promptAt,
      calls,
      results,
      usage,
      usageAgent,
      failClass,
    });
    log(`spans: ${count(n)} written to spans/host.jsonl`);
  }

  // A turn ends with the main agent's last message before the next prompt,
  // which comes after its last call when it closes with some text.
  const said = new Map([...bySession.keys()].map((sid) => [sid, [...(saidAt.get(sid) ?? [])].sort((a, b) => a - b)]));
  const pEnd = plist.map((p, i) => {
    const g = bySession.get(p.sid)!,
      k = position[i];
    const next = k + 1 < g.ts.length ? g.ts[k + 1] : Infinity;
    const ts = said.get(p.sid)!;
    const j = bisect(ts, next, false) - 1;
    return j >= 0 && ts[j] > p.t ? ts[j] : p.t;
  });

  // The main agent's messages in each turn, and its answer: what it wrote
  // after its last call, none when the turn ended on a call.
  const lastCall = plist.map(() => 0);
  for (const c of calls.values()) {
    const k = !c.side && sidx.has(c.sid) ? promptAt(c.sid, c.t) : -1;
    if (k >= 0) lastCall[k] = Math.max(lastCall[k], c.seq);
  }
  const messages = plist.map((): [order: number, t: number, text: string][] => []);
  for (const [sid, t, order, text] of texts.values()) {
    const k = promptAt(sid, t);
    if (k >= 0) messages[k].push([order, t, text]);
  }
  // A turn's answer, the times of its messages and of its answer's, and its
  // messages before the answer with their text.
  const answer = (k: number): [reply: string, before: number[], after: number[], said: [number, string][]] => {
    const msgs = sorted(messages[k]);
    const ans = msgs.filter((m) => m[0] > lastCall[k]),
      before = msgs.filter((m) => m[0] <= lastCall[k]);
    const at = (ms: typeof msgs) =>
      [...new Set(ms.map((m) => Math.trunc(m[1] - plist[k].t) || 0))].sort((a, b) => a - b);
    return [ans.map((m) => m[2]).join("\n\n"), at(before), at(ans), before.map((m): [number, string] => [m[1], m[2]])];
  };
  // Messages as [seconds after t, text], those in the window.
  const textsAt = (list: [number, string][], t: number) =>
    list
      .filter(([x]) => !win || (x >= win[0] && x <= win[1]))
      .map(([x, text]): [number, string] => [Math.trunc(x - t) || 0, text]);

  const KIND: Record<PromptKind, number> = { human: 0, command: 1, shell: 2, peer: 3, notification: 4 };
  // The prompts whose turn is in the window, by their index in plist.
  const pmap = plist.map(() => -1),
    outPrompts: OutPrompt[] = [];
  /** The page's prompt a session was in at a time: -1 for none, or one the
   * window leaves out. */
  const shownAt = (sid: string, t: number) => {
    const at = promptAt(sid, t);
    return at >= 0 ? pmap[at] : -1;
  };
  plist.forEach((p, i) => {
    if (!inWin(p.t, pEnd[i])) return;
    pmap[i] = outPrompts.length;
    const t = win ? clamp(p.t) : p.t;
    const out: OutPrompt = withId(p, {
      s: sidx.get(p.sid)!,
      t: Math.trunc(t - t0),
      e: Math.trunc((win ? clamp(pEnd[i]) : pEnd[i]) - t0),
      k: KIND[p.kind],
      x: p.text,
      ...(numbers.has(i) && { n: numbers.get(i) }),
      br: p.branch,
      tk: tokens[i],
      m: mostUsed(models[i]),
      c: roundTo(costs[i], 3),
      ...(costs[i] && { ck: kindCosts[i].map((x) => roundTo(x, 3)) as OutPrompt["ck"] }),
      ...(subCosts[i] && { sc: roundTo(subCosts[i], 3) }),
    });
    if (models[i].size) out.mr = Object.fromEntries(models[i]);
    if (context[i]) out.cx = context[i];
    let [reply, am, aa, said] = answer(i);
    // The agent's messages in the window, in seconds after the prompt as it is cut.
    if (win)
      [am, aa] = [am, aa].map((list) =>
        list
          .map((d) => p.t + d)
          .filter((x) => x >= win[0] && x <= win[1])
          .map((x) => Math.trunc(x - t)),
      );
    if (reply) out.a = reply;
    if (am.length) out.am = am;
    if (aa.length) out.aa = aa;
    const mx = textsAt(said, t);
    if (mx.length) out.mx = mx;
    outPrompts.push(out);
  });
  // Cut to a window, a session costs what its turns in it cost.
  if (win) {
    for (const o of outSessions) o.cost = 0;
    plist.forEach((p, i) => {
      if (pmap[i] >= 0) outSessions[sidx.get(p.sid)!].cost += costs[i];
    });
  }
  for (const o of outSessions) o.cost = roundTo(o.cost, 2);
  if (unpriced.size)
    log(
      "no price for: " +
        [...unpriced]
          .sort((a, b) => b[1] - a[1])
          .map(([m, n]) => `${m} (${n})`)
          .join(", "),
    );
  log(`cost at API prices: $${count(Math.round(costs.reduce((a, b) => a + b, 0)))}`);

  // Calls, flattened: start, duration in tenths of a second, the base's
  // kind, session, flags (1 subagent, 2 error, 4 no result, 8 waits for the
  // user's answer), tool, detail, prompt.
  const tools: string[] = [],
    tidx = new Map<string, number>(),
    details = [""],
    didx = new Map([["", 0]]);
  const flat: number[] = [];
  // Which subagent made each call, 0 for the main agent, k + 1 for the k-th
  // of agents: [session, the call that started it, or -1].
  const callAgents: number[] = [],
    agents: [s: number, agent: string][] = [],
    aidx = new Map<string, number>();
  const cidx = new Map<string, number>(),
    agentSeqs: [t: number, seq: number][][] = [];
  // With a session: each call's id, which its reference spells.
  const callIds: string[] | null = session || page ? [] : null;
  // With a session: each call's arguments and answer, by call.
  const inDepth: InDepth | null = session ? { args: [], answers: [] } : null;
  // Failed calls: call, class, pattern and message, the last two by index.
  const fails: number[] = [],
    failPats: string[] = [],
    fpidx = new Map<string, number>(),
    failMsgs: string[] = [];
  const fmidx = new Map<string, number>();
  const ordered = [...calls].filter(([, c]) => sidx.has(c.sid)).sort((a, b) => a[1].t - b[1].t);
  // By plugin: the calls each of its kinds takes, and the calls it kept
  // fields of, which its resources are made from.
  const pkinds = new Map<string, number[][]>(plugins.map((p) => [p.NAME, (p.KINDS ?? []).map(() => [])]));
  const pcalls = new Map<string, PluginCall[]>(plugins.map((p) => [p.NAME, []]));
  for (const [cid, c] of ordered) {
    const res = results.get(cid);
    const dur = res ? Math.max(0, res[0] - c.t) : 0;
    if (!inWin(c.t, c.t + dur)) continue;
    const [start, end] = win ? [clamp(c.t), clamp(c.t + dur)] : [c.t, c.t + dur];
    const flags = (c.side ? 1 : 0) | (res && res[1] ? 2 : 0) | (res ? 0 : 4) | (c.asks ? 8 : 0);
    const label = reader.toolLabel(c.name);
    if (!tidx.has(label)) {
      tidx.set(label, tools.length);
      tools.push(label);
    }
    const d = c.detail;
    if (!didx.has(d)) {
      didx.set(d, details.length);
      details.push(d);
    }
    const i = flat.length / 8;
    for (const p of plugins) {
      const k = p.kindOf?.(c.name);
      if (k != null) {
        const ks = pkinds.get(p.NAME)!;
        if (!(Number.isInteger(k) && k >= 0 && k < ks.length))
          throw new BuildError(`plugin ${p.NAME}: kindOf gave ${JSON.stringify(k)}, and it has ${ks.length} kinds`);
        ks[k].push(i);
      }
      const f = (c.plugins ?? {})[p.NAME];
      if (f != null) {
        pcalls.get(p.NAME)!.push({
          i,
          t: start,
          end,
          name: c.name,
          ok: Boolean(res && !res[1]),
          project: outSessions[sidx.get(c.sid)!].p,
          cwd: info(c.sid).cwd ?? "",
          fields: f,
        });
      }
    }
    const k = shownAt(c.sid, c.t);
    if (res && res[1]) {
      const msg = res[2]!,
        pat = failPattern(msg);
      if (!fpidx.has(pat)) {
        fpidx.set(pat, failPats.length);
        failPats.push(pat);
      }
      if (!fmidx.has(msg)) {
        fmidx.set(msg, failMsgs.length);
        failMsgs.push(msg);
      }
      fails.push(i, FAIL_CLASSES.indexOf(failClass(msg)), fpidx.get(pat)!, fmidx.get(msg)!);
    }
    flat.push(
      Math.trunc(start - t0),
      roundEven((win ? end - start : dur) * 10),
      kindOf(c.name),
      sidx.get(c.sid)!,
      flags,
      tidx.get(label)!,
      didx.get(d)!,
      k,
    );
    cidx.set(cid, i);
    if (c.side && c.agent) {
      const key = `${c.sid}\0${c.agent}`;
      if (!aidx.has(key)) {
        aidx.set(key, agents.length);
        agents.push([sidx.get(c.sid)!, c.agent]);
        agentSeqs.push([]);
      }
      agentSeqs[aidx.get(key)!].push([c.t, c.seq]);
      callAgents.push(aidx.get(key)! + 1);
    } else callAgents.push(0);
    callIds?.push(RECORD_ID.test(c.id) ? c.id : "");
    if (inDepth) {
      inDepth.args.push(c.inp);
      inDepth.answers.push(answers.has(cid) ? clipEnds(answers.get(cid)!) : null);
    }
  }

  // The main agent's compactions, [time, session, asked for, tokens before],
  // and the API's errors, [time, session, attempt, retries allowed, reason],
  // in time order.
  const events = <R extends unknown[]>(m: Map<string, [sid: string, t: number, ...rest: R]>) =>
    [...m.values()]
      .filter(([sid, t]) => sidx.has(sid) && inWin(t, t))
      .sort((a, b) => a[1] - b[1])
      .map(([sid, t, ...rest]): [number, number, ...R] => [Math.trunc(t - t0), sidx.get(sid)!, ...rest]);
  const outCompactions = events(compactions),
    outApiErrors = events(apiErrors);

  const many = (n: number, one: string) => `${count(n)} ${one}${n === 1 ? "" : "s"}`;
  if (session) {
    if (!flat.length && !outPrompts.length)
      throw new BuildError(
        `session ${shortId(session.host, session.id)} holds no prompt or call between ${from ?? "its start"} and ${to ?? "its end"}`,
      );
    log(
      `session ${shortId(session.host, session.id)}: ${many(outPrompts.length, "prompt")}, ${many(flat.length / 8, "tool call")}` +
        (win ? `, from ${from ?? "its start"} to ${to ?? "its end"}` : ""),
    );
  }

  // What the plugins add: their kinds, with the calls each takes, and their
  // resources.
  const outPlugins: Record<string, OutPlugin> = {};
  for (const p of plugins) {
    outPlugins[p.NAME] = {
      label: p.LABEL,
      kinds: (p.KINDS ?? []).map((kd, j) => ({ ...kd, calls: pkinds.get(p.NAME)![j] })),
      resources: p.resources ? p.resources(pcalls.get(p.NAME)!, t0) : [],
    };
  }
  checkResources(outPlugins);
  // A report's evidence: the machine's, and what the tools that ran in the
  // session say of it, each section under its tool's name.
  let evidence: Section[] = [];
  if (session) {
    const v = info(sids[0]);
    evidence = [
      {
        title: "This machine",
        facts: [
          ["System", `${os.platform()} ${os.release()}`],
          ["Processor", os.arch()],
          ["Agent", `${READERS[v.host].label}${v.version ? " " + v.version : ""}${v.client ? ` (${v.client})` : ""}`],
        ],
      },
    ];
    // The resources the session's calls used, by plugin and kind, by name.
    const resources = Object.fromEntries(
      plugins.map((p) => [
        p.NAME,
        Object.fromEntries(outPlugins[p.NAME].resources.map((t) => [t.key, t.items.map((it) => it.n)])),
      ]),
    );
    const range: EvidenceRange = {
      cwd: v.cwd ?? "",
      start: win ? Math.max(win[0], v.start) : v.start,
      end: win ? Math.min(win[1], v.end) : v.end,
      resources,
    };
    for (const { source, sections } of await gather(given, range)) {
      evidence.push(...sections.map((x) => (source && !x.source ? { source, ...x } : x)));
      log(`evidence${source ? " from " + source : ""}: ${sections.map((x) => x.title).join(", ") || "none"}`);
    }
  }

  // Git and GitHub: a page's, of its sessions' folders, of its one
  // repository where it names one, in its window.
  const cwds = new Set<string>();
  for (const v of page ? sids.map(info) : sessions.values()) for (const c of v.cwds) cwds.add(c);
  const skipDirs = new Set(["node_modules", "Library", ...plugins.flatMap((p) => [...(p.SKIP_DIRS ?? [])])]);
  const isRepo = (name: string) => !page?.repo || sameRepo(name, page.repo);
  const inWindow = (t: number) => !page || (t >= pageWin[0] && t <= pageWin[1]);
  let [repos, commits]: [Repo[], Commit[]] = session ? [[], []] : readGit(cwds, since, me!, skipDirs);
  if (page) {
    const kept = repos.map((r, i) => (isRepo(r.name) ? i : -1)).filter((i) => i >= 0);
    const at = new Map(kept.map((i, j) => [i, j]));
    commits = commits
      .filter((c) => at.has(c[2]) && inWindow(c[0]))
      .map(([t, ct, r, ...rest]): Commit => [t, ct, at.get(r)!, ...rest]);
    repos = kept.map((i) => repos[i]);
  }
  // A repository's projects: those of the sessions that worked in it, or in
  // a folder it was found under.
  const sep = path.sep;
  const holds = (cwd: string, top: string) => {
    while (cwd.endsWith(sep)) cwd = cwd.slice(0, -1);
    return (
      cwd === top ||
      cwd.startsWith(top + sep) ||
      (top.startsWith(cwd + sep) && top.slice(cwd.length).split(sep).length - 1 <= 3)
    );
  };
  const repoProjects = repos.map((r) =>
    [
      ...new Set(
        sids
          .filter((s) => [...info(s).cwds].some((c) => [...r.tops].some((top) => holds(c, top))))
          .map((s) => outSessions[sidx.get(s)!].p),
      ),
    ].sort((a, b) => a - b),
  );
  // A commit belongs to the session whose git command ran when it was
  // committed: its hash when the command printed one, else its time (a quiet
  // commit prints nothing), preferring a command that names the repository's
  // folder.
  const committing = [...calls]
    .filter(([, c]) => c.cmd && (GIT_COMMIT.search(c.cmd) || MERGING.search(c.cmd)) && sidx.has(c.sid))
    .map(([cid, c]): [start: number, end: number, cid: string] => [
      c.t,
      results.has(cid) ? c.t + Math.max(0, results.get(cid)![0] - c.t) : c.t,
      cid,
    ])
    .sort(compare);
  const starts = committing.map((x) => x[0]);
  const committedAt = (t: number, dirs: Set<string>) => {
    const near: string[] = [];
    for (let k = bisect(starts, t + 2, true); k > 0 && starts[k - 1] >= t - 3600;) {
      k--;
      const [a, b, cand] = committing[k];
      if (a - 2 <= t && t <= b + 2) near.push(cand);
    }
    const named = near.filter((x) => [...dirs].some((d) => calls.get(x)!.cmd.includes(d)));
    return (named.length ? named : near.length ? near : [null])[0];
  };

  const commitOut: OutCommit[] = [];
  for (const [t, ct, r, sha, subj] of sorted(commits)) {
    // A rebase, an amend or a cherry-pick keeps when the commit was written
    // and gives it a new hash and commit time. It is drawn where it was
    // written, so it belongs to the command that wrote it there, else to the
    // one that rewrote it.
    const dirs = repos[r].dirs;
    const linked = commitLinks.get(sha.slice(0, 7));
    const cid = ct === t ? linked || committedAt(ct, dirs) : committedAt(t, dirs) || linked || committedAt(ct, dirs);
    const c = cid ? calls.get(cid) : null;
    commitOut.push([
      Math.trunc(t - t0),
      r,
      sha.slice(0, 10),
      subj,
      c ? (sidx.get(c.sid) ?? -1) : -1,
      c ? shownAt(c.sid, c.t) : -1,
      ...(Math.abs(ct - t) > 60 ? [Math.trunc(ct - t0)] : []),
    ] as OutCommit);
  }
  if (!session)
    log(
      `git: ${repos.length} repositories, ${commits.length} commits, ${commitOut.filter((c) => c[4] >= 0).length} tied to a session`,
    );

  // Each forge is read when config.json names it; a page reads GitHub as
  // the user it is given: the pull requests open in its window and the
  // releases in it, of its repositories.
  const ghUser = page ? page.github : config.github?.user,
    gitlabHost = config.gitlab?.host;
  let [ghPrs, ghReleases]: [GithubPr[], Release[]] =
    ghUser && github && !session ? readGithub(since, repos, ghUser, !!page) : [[], []];
  if (page) {
    const held = new Set(repos.map((r) => r.name.toLowerCase()));
    const ours = (name: string) => (page.repo ? sameRepo(name, page.repo) : held.has(name.toLowerCase()));
    const shut = (p: GithubPr) => ((p.mergedAt ?? p.closedAt) ? when(p.mergedAt ?? p.closedAt!) : Infinity);
    ghPrs = ghPrs.filter(
      (p) => ours(p.repository.nameWithOwner) && when(p.createdAt) <= pageWin[1] && shut(p) >= pageWin[0],
    );
    ghReleases = ghReleases.filter((x) => ours(x.repo) && inWindow(typeof x.t === "string" ? when(x.t) : x.t));
  }
  const prs: PullRequest[] = ghPrs.map((p) => ({
    repo: p.repository.nameWithOwner,
    number: p.number,
    title: p.title,
    url: p.url,
    createdAt: p.createdAt,
    mergedAt: p.mergedAt ?? null,
    closedAt: p.closedAt ?? null,
    state: p.state,
    isDraft: p.isDraft,
    additions: p.additions ?? 0,
    deletions: p.deletions ?? 0,
  }));
  const releases = ghReleases.map((x) => ({ ...x, t: typeof x.t === "string" ? when(x.t) : x.t }));
  const [mrs, glReleases]: [MergeRequest[], Release[]] =
    gitlabHost && github && !session ? readGitlab(since, repos, gitlabHost, dir) : [[], []];
  prs.push(...mrs);
  releases.push(...glReleases.map((x) => ({ ...x, t: when(x.t) })));
  const linkByUrl = new Map<string, [sid: string, t: number | null]>();
  for (const [sid, url, t] of prlinks) {
    const m = PR_URL.search(typeof url === "string" ? url : "");
    const key = m && `${m[1]}#${m[2]}`;
    if (m && sidx.has(sid) && !linkByUrl.has(key!)) linkByUrl.set(key!, [sid, t]);
  }
  const outPrs = prs.map((p) => {
    const key = `${p.repo}${p.gitlab ? "!" : "#"}${p.number}`;
    const cid = prFromCalls.get(key);
    let s = -1,
      k = -1;
    if (cid && calls.has(cid)) {
      const c = calls.get(cid)!;
      s = sidx.get(c.sid) ?? -1;
      k = shownAt(c.sid, c.t);
    } else if (linkByUrl.has(key)) s = sidx.get(linkByUrl.get(key)![0])!;
    const out: OutPr = {
      r: p.repo,
      n: p.number,
      x: p.title,
      u: p.url,
      a: Math.trunc(when(p.createdAt) - t0),
      m: p.mergedAt ? Math.trunc(when(p.mergedAt) - t0) : null,
      c: p.closedAt ? Math.trunc(when(p.closedAt) - t0) : null,
      st: p.state,
      dr: p.isDraft,
      s,
      k,
      ad: p.additions ?? 0,
      de: p.deletions ?? 0,
    };
    if (p.gitlab) out.gl = 1;
    return out;
  });
  const outRel = releases.map((x) => ({ r: x.repo, g: x.tag, t: Math.trunc(x.t - t0), u: x.url, by: x.by }));
  if (!session)
    log(
      `github and gitlab: ${outPrs.length - mrs.length} pull requests, ${mrs.length} merge requests, ${outRel.length} releases`,
    );

  // Each subagent's prompts, the one that started it and those sent to it
  // after, with the messages it wrote in each turn and its answer: what it
  // wrote after its last call in the turn.
  const subBy = agents.map((): { ps: SubPrompt[]; ms: [order: number, t: number, text: string][] } => ({
    ps: [],
    ms: [],
  }));
  for (const p of subPrompts.values()) subBy[aidx.get(`${p.sid}\0${p.agent}`) ?? -1]?.ps.push(p);
  for (const [sid, agent, t, order, text] of subTexts.values())
    subBy[aidx.get(`${sid}\0${agent}`) ?? -1]?.ms.push([order, t, text]);
  const agentPrompts: OutAgentPrompt[] = [];
  subBy.forEach(({ ps, ms }, g) => {
    ps.sort((x, y) => x.t - y.t);
    ps.forEach((p, j) => {
      const next = j + 1 < ps.length ? ps[j + 1].t : Infinity,
        within = (t: number) => t >= p.t && t < next;
      const msgs = sorted(ms.filter((m) => within(m[1]))),
        seqs = agentSeqs[g].filter(([t]) => within(t));
      const end = Math.max(p.t, ...msgs.map((m) => m[1]), ...seqs.map(([t]) => t));
      if (!inWin(p.t, end)) return;
      const last = Math.max(0, ...seqs.map(([, seq]) => seq)),
        t = win ? clamp(p.t) : p.t;
      const offsets = (list: typeof msgs) =>
        [
          ...new Set(
            list
              .map((m) => m[1])
              .filter((x) => !win || (x >= win[0] && x <= win[1]))
              .map((x) => Math.trunc(x - t) || 0),
          ),
        ].sort((a, b) => a - b);
      const ans = msgs.filter((m) => m[0] > last),
        out: OutAgentPrompt = withId(p, { g, t: Math.trunc(t - t0), x: p.text, n: j + 1 });
      const reply = ans.map((m) => m[2]).join("\n\n"),
        am = offsets(msgs.filter((m) => m[0] <= last)),
        aa = offsets(ans);
      const mx = textsAt(
        msgs.filter((m) => m[0] <= last).map((m): [number, string] => [m[1], m[2]]),
        t,
      );
      if (reply) out.a = reply;
      if (am.length) out.am = am;
      if (aa.length) out.aa = aa;
      if (mx.length) out.mx = mx;
      agentPrompts.push(out);
    });
  });
  agentPrompts.sort((x, y) => x.t - y.t);

  const commitUrls: Record<string, string> = {};
  for (const r of repos) {
    const u = commitUrl(r.url, gitlabHost);
    if (u) commitUrls[r.name] = u;
  }
  const data: PageData = {
    v: 2,
    t0,
    built: new Date().toISOString().slice(0, 19) + "+00:00",
    kinds: KINDS,
    projects: projectNames,
    sessions: outSessions,
    prompts: outPrompts,
    tools,
    details,
    calls: flat,
    agents: agents.map(([s, agent]) => [
      s,
      cidx.get(spawns.get(agent)!) ?? -1,
      // Subagents inline in the session's transcript, as older versions
      // wrote them, share one name, which names none of them.
      ...(agent !== "sidechain" && RECORD_ID.test(agent) ? [agent] : []),
    ]) as PageData["agents"],
    callAgents,
    agentPrompts,
    failClasses: FAIL_CLASSES,
    fails,
    failPats,
    failMsgs,
    compactions: outCompactions,
    apiErrors: outApiErrors,
    repos: repos.map((r) => r.name),
    repoProjects,
    commitUrls,
    commits: commitOut,
    prs: outPrs,
    releases: outRel,
    plugins: outPlugins,
    // The models of the sessions it holds: a report's or a page's folder
    // holds others.
    prices: {
      ref: PRICES_REF,
      rows: pricesOf(new Set([...usage.values()].filter((u) => sidx.has(u[0])).map((u) => u[8]))),
    },
  };
  page?.held?.(
    {
      sessions: outSessions.length,
      turns: outPrompts.length,
      calls: flat.length / 8,
      commits: commitOut.length,
      prs: outPrs.length,
      releases: outRel.length,
    },
    pageWin,
  );
  if (page)
    // A page: its window, what its markers and views are kept under, its
    // calls' ids, which the agent's references name, and the references it
    // marks as it opens.
    Object.assign(data, {
      id: page.id,
      span: [Math.trunc(pageWin[0] - t0), Math.ceil(pageWin[1] - t0)],
      callIds,
      ...(page.marks?.length && { init: { markRefs: [...page.marks] } }),
    });
  if (session) {
    // A report: the session's own view, its own lanes, and what the export
    // starts from in its page. Its range is what --from and --to give, else
    // the session's own, with a margin.
    const given = (t: number | undefined, round: (x: number) => number) =>
      t !== undefined && Number.isFinite(t) ? round(t - t0) : null;
    Object.assign(data, {
      report: 1,
      evidence,
      id: `report-${session.id}`,
      span: reportSpan(outSessions[0], given(win?.[0], Math.trunc), given(win?.[1], Math.ceil)),
      callIds,
    });
    report(data, inDepth!, redact!, keep);
  }
  // What the page reads, else a bug of the build's: said, and the page
  // written all the same, as what it reads comes from records the user
  // cannot fix.
  const blob = toWrite(data, JSON.stringify(data), "the data built", `report this bug at ${ISSUES} with these lines`);
  if (session) {
    return writePage(
      dir,
      blob,
      path.resolve(dir, out ?? path.join(folder ?? ".", `report-${shortId(session.host, session.id)}.html`)),
    );
  }
  if (page) return writePage(dir, blob, path.resolve(dir, out ?? "timeline.html"));
  fs.writeFileSync(cache, blob);
  return writePage(dir, blob);
}

/** What a report can keep, beside the calls, which it always holds. */
export const REPORT_PARTS: LeftOut[] = [
  "prompts",
  "answers",
  "titles",
  "branches",
  "details",
  "fails",
  "depth",
  "logs",
];

/**
 * Evidence, as {source, sections}: the name of the tool that gives it, and
 * sections, each a title with facts, [label, value] strings, or a log's text.
 * A list of them is taken, sections with or without a source, and numbers
 * and booleans as facts, which become strings.
 */
export function checkEvidence(given: unknown): Evidence[] {
  const str = (x: unknown): x is string => typeof x === "string";
  const scalar = (x: unknown) => str(x) || typeof x === "number" || typeof x === "boolean";
  const section = (x: unknown): x is Dict =>
    isDict(x) &&
    str(x.title) &&
    ("facts" in x
      ? Array.isArray(x.facts) &&
        x.facts.every((f) => Array.isArray(f) && f.length === 2 && f.every(scalar)) &&
        !("text" in x)
      : str(x.text));
  const plain = (x: Dict): Section => ({
    ...(str(x.source) && { source: x.source }),
    title: x.title as string,
    ...(x.facts
      ? { facts: (x.facts as unknown[][]).map((f) => f.map(String) as [string, string]) }
      : { text: x.text as string }),
  });
  const out: Evidence[] = [];
  const take = (x: unknown): unknown => {
    if (Array.isArray(x)) return x.forEach(take);
    if (
      isDict(x) &&
      (x.source === undefined || str(x.source)) &&
      Array.isArray(x.sections) &&
      x.sections.every(section)
    ) {
      return out.push({
        source: (x.source ?? "") as string,
        sections: [...(section(x) ? [x] : []), ...x.sections].map(plain),
      });
    }
    if (section(x)) return out.push({ source: str(x.source) ? x.source : "", sections: [plain(x)] });
    throw new BuildError(
      "evidence is to be {source, sections}, each section {title, facts: [[label, value]]} or {title, text}",
    );
  };
  take(given);
  return out;
}

/** What `f` answers, or `otherwise` if it throws. */
const attempt = <T>(f: () => T, otherwise: T): T => {
  try {
    return f();
  } catch {
    return otherwise;
  }
};

/** The evidence given, as a list, without the nothing a caller may pass. */
const evidenceItems = (given: EvidenceGiven) =>
  ([given] as unknown[]).flat(Infinity).filter((x): x is object | ((range: EvidenceRange) => unknown) => x != null);

/** The evidence given, the functions among it called with the session's
 * range. A function that throws or answers what is not evidence leaves why
 * in the report, under its source when it named one, and says so. */
async function gather(given: EvidenceGiven, range: EvidenceRange): Promise<Evidence[]> {
  const out: Evidence[] = [];
  for (const item of evidenceItems(given)) {
    if (typeof item !== "function") {
      out.push(...checkEvidence(item));
      continue;
    }
    let raw: unknown, answer: Evidence[];
    try {
      raw = await (item as (range: EvidenceRange) => unknown)(range);
      answer = checkEvidence(raw ?? []);
    } catch (e) {
      const source = attempt(() => (isDict(raw) && typeof raw.source === "string" ? raw.source : ""), "");
      const why = attempt(() => String((e as Error | null)?.message ?? e).split("\n")[0], "it threw what says nothing");
      log(`evidence not read${source ? " from " + source : ""}: ${why}`);
      answer = [{ source, sections: [{ title: "Evidence", facts: [["Not read", why]] }] }];
    }
    out.push(...answer);
  }
  return out;
}

/** A time of `--from` or `--to`: 14:05 on the session's first day, or a day and time. */
function reportWindow(v: StartedSession, from: string | null, to: string | null): [number, number] {
  const day = localDay(v.start);
  const at = (flag: string, text: string) => {
    const m = /^([01]?\d|2[0-3]):([0-5]\d)(?::([0-5]\d))?$/.exec(text.trim());
    try {
      return when(m ? `${day}T${m[1].padStart(2, "0")}:${m[2]}:${m[3] ?? "00"}` : text.trim());
    } catch {
      throw new BuildError(`${flag} is to be a time such as 14:05 or ${day}T14:05, not ${JSON.stringify(text)}`);
    }
  };
  const a = from ? at("--from", from) : -Infinity,
    b = to ? at("--to", to) : Infinity;
  if (b <= a) throw new BuildError(`--to is to come after --from: ${to} is not after ${from}`);
  return [a, b];
}

/** The report's data blanked, with each call's arguments and answer, and
 * without the parts `keep` does not name. Its calls and answers were blanked
 * as they were read; the rest is here. */
function report(data: PageData, inDepth: InDepth, redact: Redactor, keep: Iterable<string> | null): void {
  const blanked = [
    "projects",
    "sessions",
    "prompts",
    "agentPrompts",
    "tools",
    "details",
    "failPats",
    "failMsgs",
    "plugins",
  ] as const;
  for (const k of blanked) Object.assign(data, { [k]: redact.deep(data[k]) });
  // A fact's value is a secret when its label says so, as an argument's is.
  data.evidence = data.evidence!.map(({ facts, ...x }) => ({
    ...redact.deep(x),
    ...(facts && {
      facts: facts.map(([label, value]): [string, string] => [redact(label), redact.args(value, label) as string]),
    }),
  }));
  data.depth = { args: inDepth.args.map((a) => redact.args(a)), answers: inDepth.answers.map(redact) };
  log(
    `blanked: ${count(redact.count)} ${redact.count === 1 ? "string" : "strings"} shaped like a secret, an email or a name; the home folder reads ~`,
  );
  if (keep == null) return;
  const kept = new Set(keep);
  if (!kept.has("prompts")) for (const p of [...data.prompts, ...(data.agentPrompts ?? [])]) p.x = "";
  if (!kept.has("answers"))
    for (const p of [...data.prompts, ...(data.agentPrompts ?? [])]) {
      delete p.a;
      delete p.mx;
    }
  if (!kept.has("titles")) for (const s of data.sessions) s.title = "Session " + s.id;
  if (!kept.has("branches")) for (const p of data.prompts) p.br = "";
  if (!kept.has("details")) data.details = data.details.map(() => "");
  if (!kept.has("fails")) [data.failPats, data.failMsgs] = [data.failPats.map(() => ""), data.failMsgs.map(() => "")];
  if (!kept.has("depth")) delete data.depth;
  const logs = data.evidence.some((x) => !x.facts);
  if (!kept.has("logs")) data.evidence = data.evidence.filter((x) => x.facts);
  // A part the report never had is not said to be left out.
  const left = (data.left = REPORT_PARTS.filter((k) => !kept.has(k) && (k !== "logs" || logs)));
  log(
    `kept: the calls${REPORT_PARTS.filter((k) => kept.has(k))
      .map((k) => ", " + k)
      .join("")}; left out: ${left.join(", ") || "nothing"}`,
  );
}

/** What a page may run and load: its own script, named by its hash, and
 * nothing from elsewhere. Markup the data brings, from a commit message to a
 * page someone sent, runs nothing and sends nothing. */
export function pagePolicy(template: string): string {
  const script = /<script type="module">([^]*?)<\/script>/.exec(template)?.[1];
  if (script == null) throw new Error('the template is to hold its script in <script type="module">');
  const hash = crypto.createHash("sha256").update(script, "utf8").digest("base64");
  return `default-src 'none'; script-src 'sha256-${hash}'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'`;
}

/** The page's template, which `npm run build:page` builds from page/: beside
 * the built library in the package, in dist/ for the sources. */
const TEMPLATE = new URL(
  import.meta.url.endsWith(".ts") ? "../dist/template.html" : "../template.html",
  import.meta.url,
);

/** From the sources, builds the template when it is missing or older than
 * what it is built from, before any data is read: page/ and browser/ with their
 * tsconfig.json, the build script, the root tsconfig.json, package-lock.json,
 * which pins the packages bundled into it, and the lock npm rewrites in
 * node_modules on each install. A clone runs as it is after `npm ci`, and
 * after a pull. The package ships it built. */
export async function ensureTemplate(): Promise<void> {
  if (!import.meta.url.endsWith(".ts")) return;
  const root = new URL("../", import.meta.url);
  const folders = ["page/", "browser/"].map((folder) => fileURLToPath(new URL(folder, root)));
  const script = new URL("scripts/build-page.ts", root);
  const outputs = [TEMPLATE, new URL("dist/viewer.js", root), new URL("dist/browser/data.js", root)];
  const built = Math.min(...outputs.map((file) => (fs.existsSync(file) ? fs.statSync(file).mtimeMs : 0)));
  const sources = [
    ...folders.flatMap((folder) =>
      fs.readdirSync(folder, { recursive: true, encoding: "utf8" }).map((f) => path.join(folder, f)),
    ),
    fileURLToPath(script),
    ...["lib/data.ts", "lib/data-rules.ts"].map((file) => fileURLToPath(new URL(file, root))),
    ...["tsconfig.json", "package-lock.json", "node_modules/.package-lock.json"]
      .map((f) => fileURLToPath(new URL(f, root)))
      .filter((f) => fs.existsSync(f)),
  ];
  if (sources.every((f) => fs.statSync(f).mtimeMs <= built)) return;
  let buildPage: () => Promise<void>;
  try {
    ({ buildPage } = (await import(script.href)) as { buildPage: () => Promise<void> });
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ERR_MODULE_NOT_FOUND" && /esbuild/.test((e as Error).message))
      throw new BuildError("the page's template is to be built, by esbuild, which is not installed: run npm ci");
    throw e;
  }
  await buildPage();
}

/** timeline.html in `dir`, or `out`: the page, with the data packed into it,
 * written with `template`, the built one unless given. Answers the path
 * written. */
export function writePage(dir: string, blob: string, out = path.join(dir, "timeline.html"), template?: string): string {
  if (!blob.startsWith(DATA_START)) throw new BuildError(".data.json is from an older build: run it without --reuse");
  try {
    template ??= fs.readFileSync(TEMPLATE, "utf8");
  } catch {
    throw new BuildError("the page's template is not built: run npm run build:page");
  }
  const held = template.split("/*POLICY*/");
  if (held.length !== 2) throw new Error("the template is to hold /*POLICY*/ once");
  const parts = held.join(pagePolicy(template)).split("/*DATA*/");
  if (parts.length !== 2) throw new Error("the template is to hold /*DATA*/ once");
  // The data packed: gzip, in base64, which the page unpacks as it opens. It
  // is about a third of its JSON, and no text in it can close its element.
  const packed = zlib.gzipSync(Buffer.from(blob, "utf8"), { level: 9 }).toString("base64");
  try {
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, parts[0] + packed + parts[1]);
  } catch (e) {
    throw new BuildError(`cannot write the page: ${(e as Error).message}`);
  }
  log(`wrote ${linkTo(out)} (${(fs.statSync(out).size / 1e6).toFixed(1)} MB)`);
  return out;
}

// The largest data a received page may unpack to: a whole machine's timeline
// is tens of MB.
const MAX_DATA = 512 * 2 ** 20;

/** A page of the timeline that someone sent, such as a session's report,
 * written to `out` with this template: only the data it holds is read, so
 * nothing else of the file runs. */
export function openPage(file: string, out: string): string {
  let html: string;
  try {
    html = fs.readFileSync(file, "utf8");
  } catch (e) {
    const err = e as NodeJS.ErrnoException;
    throw new BuildError(`${file}: ${err.code === "ENOENT" ? "no such file" : err.message}`);
  }
  const held = [...html.matchAll(/<script type="text\/plain" id="data">([A-Za-z0-9+/=\s]+)<\/script>/g)];
  let data: unknown;
  try {
    if (held.length !== 1) throw new Error("not one data element");
    data = JSON.parse(
      zlib.gunzipSync(Buffer.from(held[0][1], "base64"), { maxOutputLength: MAX_DATA }).toString("utf8"),
    );
  } catch {
    throw new BuildError(`${file} is not a page of the timeline`);
  }
  if (!isDict(data) || !Number.isInteger(data.v)) throw new BuildError(`${file} is not a page of the timeline`);
  if (data.v !== VERSION)
    throw new BuildError(
      `${file} is from another version of the timeline, whose data is v${String(data.v)}, not v${VERSION}`,
    );
  // Reports from 0.2.0 and 0.3.0 made with --from or --to alone hold no time
  // for the other end: it is the session's, as the build now gives it.
  const span = data.span,
    s = Array.isArray(data.sessions) ? data.sessions[0] : null;
  if (Array.isArray(span) && span.includes(null) && isDict(s) && typeof s.a === "number" && typeof s.b === "number")
    data.span = reportSpan({ a: s.a, b: s.b }, span[0] as number | null, span[1] as number | null);
  // Its data as the page reads it, or not at all: a page someone sent may
  // hold anything. What is written is what was read, and only that.
  const r = readData(data);
  if (r.problems)
    throw new BuildError(withProblems(`${file} is not opened: its data is not what the page reads`, r.problems));
  if (r.warnings) log(withProblems(`${file} holds text that is not a string, which the page shows empty`, r.warnings));
  return writePage(path.dirname(out), JSON.stringify(r.data), out);
}

/** What a page's data starts with, of this version. */
const DATA_START = `{"v":${VERSION},`;

/** A report's range: from `from` to `to`, each the session's start or end,
 * with a margin, where it is null. */
function reportSpan(s: { a: number; b: number }, from: number | null, to: number | null): [number, number] {
  const margin = Math.max(60, Math.round((s.b - s.a) / 50));
  return [from ?? s.a - margin, to ?? s.b + margin];
}

/** The blob of `data` to write: `blob` itself, or the data with the text
 * that is not a string read as empty. What the page would read wrong is said
 * with `then`, and the page written all the same. */
function toWrite(data: unknown, blob: string, what: string, then: string): string {
  const r = readData(data);
  if (r.problems) {
    log(withProblems(`${what} is not what the page reads, which may show it wrong: ${then}`, r.problems));
    return blob;
  }
  if (!r.warnings) return blob;
  log(withProblems(`${what} holds text that is not a string, which the page shows empty: ${then}`, r.warnings));
  return JSON.stringify(r.data);
}

/** A message, then each problem on a line of its own. */
function withProblems(message: string, problems: string[]): string {
  return [message + ":", ...problems.map((p) => "  " + p)].join("\n");
}
