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
import path from "node:path";
import { fileURLToPath } from "node:url";
import { KINDS, callReader } from "./calls.ts";
import { pricesFor } from "./cost.ts";
import { PAGE_KEYS, RESOURCE_KEY, VERSION } from "./data-rules.ts";
import { readData } from "./data.ts";
import type { Depth as InDepth, LeftOut, PageData, PluginData as OutPlugin } from "./data.ts";
import { ArgumentError, BuildError } from "./errors.ts";
import { changed, placeOf } from "./changes.ts";
import { FAIL_CLASSES, failures } from "./failures.ts";
import { checksIn, checksOf, workRules, type ChecksConfig } from "./checks.ts";
import { CHECK_KINDS } from "./outcomes.ts";
import { authorPattern } from "./git.ts";
import { log, quietly } from "./log.ts";
import { packData, readPageFile, reportSpan, withProblems } from "./page-file.ts";
import { blanked, identity } from "./blanked.ts";
import { redactor } from "./redact.ts";
import type { Redactor, Who } from "./redact.ts";
import { SHARE, serviceAt } from "./share-rules.ts";
import { shortId, type SessionSource } from "./sources.ts";
import { writeSpans } from "./spans.ts";
import { linkTo } from "./terminal.ts";
import { compareStrings, isDict } from "./text.ts";
import type { Dict } from "./text.ts";
import { dayNumber, localDay } from "./time.ts";
import { coverageLine, readTranscripts } from "./transcripts.ts";
import type { Plugin } from "./types.ts";
import { checkEvidence, evidenceItems, reportEvidence } from "./build/evidence.ts";
import type { EvidenceGiven } from "./build/evidence.ts";
import { addEffort, fed, pagePrs, prsScope } from "./build/effort.ts";
import { prsFeed } from "./work.ts";
import { joinForges } from "./build/forges.ts";
import { sourcesFor, windowed } from "./build/scope.ts";
import { discover } from "./discovery.ts";
import { recordsWarnings } from "./records.ts";
import type { PageScope } from "./build/scope.ts";
import { placeSessions } from "./build/sessions.ts";
import {
  agentsOf,
  compactionsOf,
  eventsOf,
  placeCalls,
  placeTurns,
  pluginsOf,
  requestsOf,
  subagentTurns,
} from "./build/turns.ts";

export type { Evidence, EvidenceGiven } from "./build/evidence.ts";
export { checkEvidence } from "./build/evidence.ts";
export type { PageHolds } from "./build/scope.ts";

const ISSUES = "https://github.com/Evref-BL/coding-agent-timeline/issues";
const count = (n: number) => n.toLocaleString("en-US");

/** config.json: whose commits, which forges, which plugins. */
export interface Config {
  author?: string;
  since?: string;
  github?: { user?: string };
  gitlab?: { host?: string };
  plugins?: unknown[];
  /** The service that Copy a link has keep what it shares, or false for none. */
  share?: string | false;
  /** Each kind of check's patterns of the commands that run it. */
  checks?: ChecksConfig;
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
    checks: "object",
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
  if (config.share !== undefined && config.share !== false) {
    const address = typeof config.share === "string" ? serviceAt(config.share) : null;
    if (address === null)
      throw new BuildError(
        "config.json: `share` is to be a service's address, such as https://timeline.example.org, or false",
      );
    config.share = address;
  }
  for (const [name, v] of named) {
    if (typeof v === "string" && v.startsWith("<")) {
      throw new BuildError(`config.json: \`${name}\` still holds the example's ${v}: put yours, or remove it`);
    }
  }
  // Each pattern compiles, of a kind that exists.
  checksOf(config.checks);
  if ("since" in config && dayNumber(config.since!) === null) {
    throw new BuildError(
      `config.json: \`since\` is to be a day such as 2026-10-01, not ${JSON.stringify(config.since)}`,
    );
  }
  return config;
}

/** The service that config.json in `dir` names for Copy a link, for a page that
 * takes nothing else from it: it may be another tool's, whose words are not
 * this one's. What is no service shares with nothing. */
function shareIn(dir: string): string | false | undefined {
  let share: unknown;
  try {
    ({ share } = JSON.parse(fs.readFileSync(path.join(dir, "config.json"), "utf8")) as Dict);
  } catch {}
  if (share === undefined) return undefined;
  return (typeof share === "string" && serviceAt(share)) || false;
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

let shipped: Promise<Plugin[]> | null = null;

/** Every plugin in this package's plugins/ folder, loaded once. */
export function shippedPlugins(): Promise<Plugin[]> {
  shipped ??= loadPlugins(
    fs
      .readdirSync(new URL("../plugins/", import.meta.url))
      .filter((f) => f.endsWith(MODULE_EXT) && !f.endsWith(".d.ts"))
      .map((f) => f.slice(0, -MODULE_EXT.length))
      .sort(),
    "plugins/",
  );
  return shipped;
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

/** What build takes: see build. */
export interface BuildOptions {
  dir?: string;
  since?: string;
  github?: boolean;
  /** Ask the forges again, not what they answered before. */
  refresh?: boolean;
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
  records?: string;
  /** A page's data is answered, as JSON, and no file written. */
  memory?: boolean;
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
 * alone, keeps no data for --reuse, and says nothing on stderr. `records`
 * names the records files to read, in place of this machine's sessions.
 * Answers the page's path.
 */
export function build(o: BuildOptions = {}): Promise<string> {
  return o.page ? quietly(() => written(o)) : written(o);
}

/** What build writes, and where. */
async function written({
  dir = process.cwd(),
  since,
  github = true,
  refresh = false,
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
  page: asked = null,
  records,
  memory = false,
}: BuildOptions = {}): Promise<string> {
  // A report whose plugins are named, or a page, needs no more of config.json
  // than where it shares and its checks: it may be another tool's in a folder
  // it runs in.
  const config: Config =
    (session && pluginNames != null) || asked ? { share: shareIn(dir), checks: checksIn(dir) } : loadConfig(dir);
  const plugins = await loadPlugins(
    pluginNames ?? config.plugins ?? [],
    pluginNames != null ? "--plugin" : "config.json",
  );
  for (const item of evidenceItems(given)) if (typeof item !== "function") checkEvidence(item);
  since = asked ? "" : since || config.since;
  const cache = path.join(dir, ".data.json");
  if (since && dayNumber(since) === null)
    throw new BuildError(`--since is to be a day such as 2026-10-01, not ${JSON.stringify(since)}`);
  if (reuse && records !== undefined)
    throw new BuildError("--reuse rebuilds the page from the last run's data, and reads no records files: give one");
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
    const given = toWrite(data, blob, ".data.json", "run it without --reuse to build it again");
    return writePage(dir, given, undefined, undefined, config.share);
  }
  // Before the long read, so that a missing author stops it; a page takes
  // git's author, else anyone's commits.
  const me = session ? null : authorPattern(config, dir, !!asked);
  const reader = callReader(plugins);
  // Every plugin's failure rules, whichever add their lanes: a message gets
  // the same class on a page, in a report and in the agent commands.
  const { failClass, failPattern, failReason } = failures(await shippedPlugins());
  // And their checks and edits, with the config's checks.
  const work = workRules(await shippedPlugins(), config.checks);
  // A report blanks what identifies the machine and its user.
  const redact = session ? redactor(who ?? identity()) : null;

  // What each pull request took is read from the same records as they are
  // read: prs reads no transcript again, and keeps none. One of a page may
  // have been worked on from other sessions: those of the page's window are
  // read in the same pass, for that alone.
  const sources = sourcesFor(session, asked, records);
  const page = asked && windowed(asked, sources);
  const effort = !session && github && !!(page ? page.github : config.github?.user);
  const feed = !effort
    ? null
    : page
      ? prsFeed(pagePrs(page, refresh), discover({ records }))
      : prsFeed({ all: true, ...prsScope(since), refresh }, sources);
  const read = readTranscripts(sources, reader, {
    keepArgs: spans,
    ...(page && { window: page.window }),
    work,
    failReason,
    ...(feed && { also: feed.onRecord }),
    ...(feed && page && { beside: feed.sources }),
    ...(session && {
      deep: (s: string) => s === session.id,
      redact,
    }),
    // Blanked before they are cut, as a report's: a key cut in two would no
    // longer read as one to what blanks the page later.
    ...(page?.depth && {
      deep: (s: string) => page.sessions.has(s),
      redactDepth: redactor(who ?? identity()),
    }),
  });
  const { coverage } = read;
  const late = coverage.filter((c) => c.agent === "" && c.byLastChange).length;
  if (late)
    log(
      `no creation time for ${late} transcripts: ordered by their last change, ` +
        "a fork resumed after its parent may take some of its parent's records",
    );
  if (records !== undefined) for (const w of recordsWarnings(records, sources)) log(w);
  if (!session)
    log(`transcripts: ${read.sessions.size} sessions, ${read.prompts.size} prompts, ${read.calls.size} tool calls`);
  // What could not be read: the session's own transcripts' for a report.
  const covered = session ? coverage.filter((c) => c.session === session.id) : coverage;
  // One of several homes that hold it is enough.
  const own = session ? covered.filter((c) => c.agent === "") : [];
  if (session && own.length && own.every((c) => c.error !== null))
    throw new BuildError(`session ${session.id} could not be read: ${own[0].error}`);
  const left = coverageLine(covered);
  if (left) log(left);

  const placed = placeSessions(read.sessions, { session, page, from, to });
  const { sids, sidx, t0, win, pageWin } = placed;
  since = page ? localDay(pageWin[0]) : since || localDay(t0);
  const turns = placeTurns(read, placed);
  if (spans) {
    const n = writeSpans(path.join(dir, "spans", "host.jsonl"), {
      sids,
      sessions: read.sessions,
      plist: turns.plist,
      promptAt: turns.promptAt,
      calls: read.calls,
      results: read.results,
      usage: read.usage,
      usageAgent: read.usageAgent,
      failClass,
    });
    log(`spans: ${count(n)} written to spans/host.jsonl`);
  }
  if (turns.unpriced.size)
    log(
      "no price for: " +
        [...turns.unpriced]
          .sort((a, b) => b[1] - a[1] || compareStrings(a[0], b[0]))
          .map(([m, n]) => `${m} (${n})`)
          .join(", "),
    );
  log(`cost at API prices: $${count(Math.round(turns.costs.reduce((a, b) => a + b, 0)))}`);

  const calls = placeCalls(read, placed, turns, {
    plugins,
    reader,
    failClass,
    failPattern,
    ids: !!(session || page),
    depth: !!session || !!page?.depth,
  });
  const many = (n: number, one: string) => `${count(n)} ${one}${n === 1 ? "" : "s"}`;
  if (session) {
    if (!calls.flat.length && !turns.prompts.length)
      throw new BuildError(
        `session ${shortId(session.host, session.id)} holds no prompt or call between ${from ?? "its start"} and ${to ?? "its end"}`,
      );
    log(
      `session ${shortId(session.host, session.id)}: ${many(turns.prompts.length, "prompt")}, ${many(calls.flat.length / 8, "tool call")}` +
        (win ? `, from ${from ?? "its start"} to ${to ?? "its end"}` : ""),
    );
  }
  const outPlugins = pluginsOf(plugins, calls, t0);
  checkResources(outPlugins);
  const evidence = session ? await reportEvidence(placed, plugins, outPlugins, given) : [];
  const forges = joinForges(read, placed, turns, {
    session: !!session,
    page,
    since,
    me,
    plugins,
    ghUser: page ? page.github : config.github?.user,
    gitlabHost: config.gitlab?.host,
    github,
    refresh,
    dir,
  });

  // What each pull request took, from GitHub as prs reads it.
  const prSpend = feed ? addEffort(forges.prs, placed, fed(feed, read.known)) : null;
  const agentPrompts = subagentTurns(read, placed, calls);
  const { requests, agentRequests } = requestsOf(read, placed, turns, calls, agentPrompts);
  let data: PageData = {
    v: 2,
    t0,
    built: new Date().toISOString().slice(0, 19) + "+00:00",
    ...(records !== undefined && { records: true as const }),
    // A report has nothing left to blank.
    ...(!session && { who: who ?? identity() }),
    kinds: KINDS,
    projects: placed.projects,
    sessions: placed.out,
    prompts: turns.prompts,
    tools: calls.tools,
    details: calls.details,
    calls: calls.flat,
    agents: agentsOf(read, calls),
    callAgents: calls.callAgents,
    touches: calls.touches,
    agentPrompts,
    requests,
    agentRequests,
    failClasses: FAIL_CLASSES,
    checkKinds: [...CHECK_KINDS],
    fails: calls.fails,
    failPats: calls.failPats,
    failMsgs: calls.failMsgs,
    compactions: compactionsOf(placed, read),
    apiErrors: eventsOf(placed, read.apiErrors),
    repos: forges.repos,
    repoProjects: forges.repoProjects,
    commitUrls: forges.commitUrls,
    commits: forges.commits,
    prs: forges.prs,
    ...(prSpend && { prSpend }),
    releases: forges.releases,
    plugins: outPlugins,
    // The models of the sessions it holds: a report's or a page's folder
    // holds others.
    prices: pricesFor([...read.usage.values()].filter((u) => sidx.has(u[0])).map((u) => u[8])),
  };
  if (page)
    // A page: its window, what its markers and views are kept under, its
    // calls' ids, which the agent's references name, and the references it
    // marks as it opens.
    Object.assign(data, {
      id: page.id,
      span: [Math.trunc(pageWin[0] - t0), Math.ceil(pageWin[1] - t0)],
      callIds: calls.callIds,
      ...(calls.inDepth && { depth: calls.inDepth }),
      ...(page.marks?.length && { init: { markRefs: [...page.marks] } }),
    });
  if (page?.changes?.length) {
    // Made before anything else reads it, once: the page never holds what
    // was left out or replaced.
    const made = changed(data, page.changes);
    if (made.unknown.length)
      throw new ArgumentError(
        `name nothing the page holds, or find nothing there: ${made.unknown.map((c) => JSON.stringify(c)).join(", ")}`,
        "changes",
      );
    // A reference marked names nothing left out.
    const marks = data.init?.markRefs?.filter((r) => !placeOf(data, r) || placeOf(made.data, r));
    data = made.data;
    if (marks?.length) data.init = { ...data.init, markRefs: marks };
    else if (marks) delete data.init;
  }
  page?.held?.(
    {
      sessions: placed.out.length,
      turns: turns.prompts.length,
      calls: calls.flat.length / 8,
      commits: data.commits.length,
      prs: data.prs.length,
      releases: data.releases.length,
    },
    pageWin,
  );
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
      span: reportSpan(placed.out[0], given(win?.[0], Math.trunc), given(win?.[1], Math.ceil)),
      callIds: calls.callIds,
    });
    report(data, calls.inDepth!, redact!, keep);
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
      undefined,
      config.share,
    );
  }
  if (page && memory) return blob;
  if (page) return writePage(dir, blob, path.resolve(dir, out ?? "timeline.html"), undefined, config.share);
  fs.writeFileSync(cache, blob);
  return writePage(dir, blob, undefined, undefined, config.share);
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

/** The report's data blanked, with each call's arguments and answer, and
 * without the parts `keep` does not name. Its calls and answers were blanked
 * as they were read; the rest is here. */
function report(data: PageData, inDepth: InDepth, redact: Redactor, keep: Iterable<string> | null): void {
  data.depth = inDepth;
  Object.assign(data, blanked(data, redact));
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
  if (!kept.has("details")) {
    data.details = data.details.map(() => "");
    // The files the calls touched are details too.
    delete data.touches;
  }
  if (!kept.has("fails")) [data.failPats, data.failMsgs] = [data.failPats.map(() => ""), data.failMsgs.map(() => "")];
  if (!kept.has("depth")) delete data.depth;
  const logs = data.evidence!.some((x) => !x.facts);
  if (!kept.has("logs")) data.evidence = data.evidence!.filter((x) => x.facts);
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
 * page someone sent, runs nothing and sends nothing. The page's script may
 * reach `share`, the service that keeps what Copy a link shares, which the
 * page reads here: with false, it reaches nothing. */
export function pagePolicy(template: string, share: string | false = SHARE): string {
  const script = /<script type="module">([^]*?)<\/script>/.exec(template)?.[1];
  if (script == null) throw new Error('the template is to hold its script in <script type="module">');
  const hash = crypto.createHash("sha256").update(script, "utf8").digest("base64");
  return `default-src 'none'; script-src 'sha256-${hash}'; style-src 'unsafe-inline'; img-src data:;${share === false ? "" : ` connect-src ${share};`} base-uri 'none'; form-action 'none'`;
}

/** The page's template, which `npm run build:page` builds from page/: beside
 * the built library in the package, in dist/ for the sources. */
const TEMPLATE = new URL(
  import.meta.url.endsWith(".ts") ? "../dist/template.html" : "../template.html",
  import.meta.url,
);

/** From the sources, builds the template when it is missing or older than
 * what it is built from, before any data is read: page/, browser/ and live/
 * with their tsconfig.json, the build script, the root tsconfig.json, package-lock.json,
 * which pins the packages bundled into it, and the lock npm rewrites in
 * node_modules on each install. A clone runs as it is after `npm ci`, and
 * after a pull. The package ships it built. */
export async function ensureTemplate(): Promise<void> {
  if (!import.meta.url.endsWith(".ts")) return;
  const root = new URL("../", import.meta.url);
  const folders = ["page/", "browser/", "live/"].map((folder) => fileURLToPath(new URL(folder, root)));
  const script = new URL("scripts/build-page.ts", root);
  const outputs = [
    TEMPLATE,
    ...["dist/viewer.js", "dist/browser/data.js", "dist/live.js", "dist/live.css"].map((file) => new URL(file, root)),
  ];
  const built = Math.min(...outputs.map((file) => (fs.existsSync(file) ? fs.statSync(file).mtimeMs : 0)));
  const sources = [
    ...folders.flatMap((folder) =>
      fs.readdirSync(folder, { recursive: true, encoding: "utf8" }).map((f) => path.join(folder, f)),
    ),
    fileURLToPath(script),
    ...["lib/data.ts", "lib/data-rules.ts", "lib/duration.ts", "lib/now.ts"].map((file) =>
      fileURLToPath(new URL(file, root)),
    ),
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
 * written with `template`, the built one unless given. It shares with `share`,
 * or with nothing when false. Answers the path written. */
export function writePage(
  dir: string,
  blob: string,
  out = path.join(dir, "timeline.html"),
  template?: string,
  share?: string | false,
): string {
  if (!blob.startsWith(DATA_START)) throw new BuildError(".data.json is from an older build: run it without --reuse");
  try {
    template ??= fs.readFileSync(TEMPLATE, "utf8");
  } catch {
    throw new BuildError("the page's template is not built: run npm run build:page");
  }
  const held = template.split("/*POLICY*/");
  if (held.length !== 2) throw new Error("the template is to hold /*POLICY*/ once");
  const parts = held.join(pagePolicy(template, share)).split("/*DATA*/");
  if (parts.length !== 2) throw new Error("the template is to hold /*DATA*/ once");
  // The data packed, which the page unpacks as it opens: under a third of its
  // JSON, and no text in it can close its element.
  const packed = packData(blob);
  try {
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, parts[0] + packed + parts[1]);
  } catch (e) {
    throw new BuildError(`cannot write the page: ${(e as Error).message}`);
  }
  log(`wrote ${linkTo(out)} (${(fs.statSync(out).size / 1e6).toFixed(1)} MB)`);
  return out;
}

/** A page of the timeline that someone sent, such as a session's report,
 * written to `out` with this template: only the data it holds is read, so
 * nothing else of the file runs. What is written is what was read, and only
 * that. It shares with no service, as it is not the reader's own. */
export function openPage(file: string, out: string): string {
  const r = readPageFile(file, "is not opened");
  if (r.warnings) log(withProblems(`${file} holds text that is not a string, which the page shows empty`, r.warnings));
  return writePage(path.dirname(out), JSON.stringify(r.data), out, undefined, false);
}

/** What a page's data starts with, of this version. */
const DATA_START = `{"v":${VERSION},`;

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
