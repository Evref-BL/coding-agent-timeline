// A made-up page of the timeline, as large as asked: projects and their
// repositories, sessions with their turns and prompts, tool calls of each
// kind and their failures, subagents and their prompts, forks, compactions,
// API errors, commits, pull requests, releases, markers and a plugin's
// resource, over the days before the end. The same seed and size make the
// same data, which keeps to the contract of lib/data.ts. Nobody's sessions
// are in it.
//   npm run generate:page -- <out.html | out.json> [--sessions 500] [--seed 1] [--days 7] [--template file]
// A .json path gets the data, any other the page, written with the template
// built from page/ unless --template names one.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { KINDS } from "../../lib/calls.ts";
import { PRICES_REF, pricesOf } from "../../lib/cost.ts";
import type { Commit, PageData, Prompt, PullRequest, Release, ResourceItem, Session } from "../../lib/data.ts";
import { FAIL_CLASSES } from "../../lib/failures.ts";

/** When the made-up data ends and its page was built: the fixture's build
 * time, which the probes fix the browser's clock at. */
export const END = "2026-11-05T12:00:00+00:00";

export interface Options {
  /** How many sessions. */
  sessions?: number;
  /** The seed: another gives other data of the same size. */
  seed?: number;
  /** Over how many days before `end` the sessions start. */
  days?: number;
  /** When the data ends, ISO 8601: the page's build time. */
  end?: string;
}

/** Seeded random numbers in [0, 1): mulberry32. */
function randomOf(seed: number) {
  let s = seed | 0;
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// The made-up machine: its projects, each with the repositories it works in,
// and the plugin's images some work in.
const PROJECTS: { name: string; repos: string[]; weight: number; images?: string[] }[] = [
  { name: "shop", repos: ["example/shop", "example/shop-web"], weight: 5 },
  { name: "api", repos: ["example/api"], weight: 3 },
  { name: "lab", repos: ["group/lab"], weight: 3, images: ["lab-dev", "lab-ci", "parser-probe"] },
  { name: "docs", repos: ["example/docs", "example/shop"], weight: 2 },
  { name: "tools", repos: ["tools"], weight: 1 },
  { name: "Chat scratch", repos: [], weight: 1 },
];
/** A repository on GitLab, on GitHub, or with no remote. */
const forgeOf = (repo: string) => (repo.startsWith("group/") ? "gitlab" : repo.includes("/") ? "github" : null);
const TITLES = [
  "Cart total",
  "Checkout endpoint",
  "Price rules",
  "Mobile layout",
  "Parser speed",
  "Release notes",
  "Flaky test",
  "Search index",
  "Login form",
  "Tax tables",
];
const ASKS = [
  "Show the cart's total under the list",
  "Round the total to cents",
  "Add a test for an empty cart",
  "Why does the build fail on Windows?",
  "Parse '3 for 2' in the rules",
  "Cache the compiled rules",
  "Write the release notes",
  "Keep the header in view when the list scrolls",
  "Return 422 on a bad card",
  "Profile the parser on the big rule set",
];
const ANSWERS = [
  "Done: the tests pass.",
  "Fixed, and a test covers it.",
  "It was a race in the setup; it waits for the server now.",
  "The rules compile once now, about four times faster.",
  "Written, in docs/release.md.",
];
const SUBJECTS = [
  "Show the cart's total",
  "Fix the totals",
  "Parse bundle rules",
  "Cache compiled rules",
  "Test an empty cart",
];
const FILES = ["src/cart.ts", "src/checkout.ts", "src/prices.ts", "test/cart.test.ts", "README.md", "docs/rules.md"];
const MODELS: [string, number][] = [
  ["claude-opus-4-5-20251101", 5],
  ["claude-sonnet-4-5-20250929", 3],
  ["claude-haiku-4-5-20251001", 1],
];
const PLUGIN = "pharo";
const P = (name: string) => `${PLUGIN} · ${name}`;

/** A failure: its class, its message, and the pattern messages like it share. */
type Failure = [cls: string, message: string, pattern: string];
const FAILS: Record<string, Failure[]> = {
  shell: [
    ["exit code", 'Exit code 1 · npm error Missing script: "tests"', "Exit code N · npm error Missing script: …"],
    [
      "exit code",
      "Exit code 2 · ls: build: No such file or directory",
      "Exit code N · ls: …: No such file or directory",
    ],
    ["timeout", "Command timed out after 2m 0s", "Command timed out after …"],
    ["declined", "The user doesn't want to proceed with this tool use.", "The user doesn't want to proceed with …"],
  ],
  files: [
    ["refused by the host", "<tool_use_error>File does not exist.", "File does not exist."],
    ["input schema", "InputValidationError: file_path is required", "InputValidationError: … is required"],
  ],
  web: [["other", "Request failed with status code 503", "Request failed with status code N"]],
  image: [
    ["exception", "Error: MessageNotUnderstood: Parser>>tokens", "Error: MessageNotUnderstood: <Class>>>tokens"],
    ["compilation", "OCCompilationError: undeclared variable total", "OCCompilationError: undeclared variable …"],
    ["unreachable", "no image is running", "no image is running"],
    ["domain", "no image named lab-old", "no image named …"],
  ],
};
/** A tool: its name, its base kind (an index into KINDS), how often it is
 * called, what it acts on, how long it takes in seconds, and how it fails. */
interface Tool {
  name: string;
  kind: number;
  weight: number;
  details: string[];
  took: [number, number];
  fails?: Failure[];
}
const tool = (
  name: string,
  kind: number,
  weight: number,
  details: string[],
  took: [number, number],
  fails?: Failure[],
): Tool => ({ name, kind, weight, details, took, fails });
const MAIN: Tool[] = [
  tool("Read", 1, 8, FILES, [0.1, 1], FAILS.files),
  tool("Edit", 1, 6, FILES, [0.1, 1], FAILS.files),
  tool("Write", 1, 1, FILES, [0.1, 1]),
  tool("Grep", 1, 3, ["total", "price", "cart", "TODO"], [0.2, 2]),
  tool("Glob", 1, 1, ["src/**/*.ts"], [0.1, 1]),
  tool("Bash", 0, 6, ["npm test", "npm run lint", "git status", "git diff", "ls build"], [1, 40], FAILS.shell),
  tool("Monitor", 0, 1, ["npm run dev"], [20, 300]),
  tool("WebFetch", 3, 1, ["https://example.com/docs"], [1, 8], FAILS.web),
  tool("WebSearch", 3, 1, ["tax rates by country"], [2, 10], FAILS.web),
  tool("Agent", 2, 1, ["Look around", "Find where prices are computed", "Review the change"], [40, 240]),
  tool("AskUserQuestion", 4, 0.3, [""], [20, 400]),
  tool("TodoWrite", 4, 1, [""], [0, 0.2]),
];
const SUBAGENT = MAIN.filter((t) => ["Read", "Grep", "Glob", "Bash", "WebFetch"].includes(t.name));
const BASH = (detail: string, took: [number, number]) => tool("Bash", 0, 0, [detail], took);
// The plugin's tools, which act on an image; the base gives them Other.
const IMAGE: Tool[] = [
  tool(
    P("evaluate"),
    4,
    6,
    ["a := 3 + 4.", "Smalltalk version", "PriceRule new parse: '3 for 2'"],
    [0.1, 3],
    FAILS.image,
  ),
  tool(P("method_compile"), 4, 5, ["Parser>>parse, Parser>>next:", "PriceRule>>parse:"], [0.2, 2], FAILS.image),
  tool(P("class_get"), 4, 3, ["PriceRule", "Parser"], [0.1, 1]),
  tool(P("test_run"), 4, 3, ["ParserTest", "PriceRuleTest"], [2, 40], FAILS.image),
];
const IMAGE_START = tool(P("image_start"), 4, 0, [""], [3, 20]),
  IMAGE_STOP = tool(P("image_stop"), 4, 0, [""], [1, 5]);

// What is made up, before it is put in the contract's order and named by
// index: each holds its index once the order is known.
interface SessionRec {
  data: Omit<Session, "p" | "f">;
  project: number;
  from?: SessionRec;
  i: number;
}
interface TurnRec {
  session: SessionRec;
  prompt: Omit<Prompt, "s">;
  i: number;
}
interface AgentRec {
  session: SessionRec;
  start: CallRec;
  i: number;
}
interface CallRec {
  t: number;
  tenths: number;
  kind: number;
  session: SessionRec;
  flags: number;
  tool: string;
  detail: string;
  turn: TurnRec;
  /** The subagent that made it, or none for the main agent. */
  agent: AgentRec | null;
  failure?: Failure;
  /** The image it acts on, and how it is tied to it. */
  image?: [name: string, how: number];
  i: number;
}
const endOf = (c: CallRec) => c.t + Math.ceil(c.tenths / 10);

/** The made-up data: `sessions` sessions over the `days` before `end`. */
export function generate({ sessions = 500, seed = 1, days = 7, end = END }: Options = {}): PageData {
  const random = randomOf(seed);
  const int = (a: number, b: number) => Math.floor(a + random() * (b - a + 1));
  const chance = (p: number) => random() < p;
  const pick = <T>(list: readonly T[]): T => list[Math.floor(random() * list.length)];
  const weighted = <T>(list: readonly T[], weight: (x: T) => number): T => {
    let r = random() * list.reduce((n, x) => n + weight(x), 0);
    for (const x of list) if ((r -= weight(x)) < 0) return x;
    return list.at(-1)!;
  };
  const hex = (n: number) => Array.from({ length: n }, () => Math.floor(random() * 16).toString(16)).join("");
  // The ids the transcripts would give, made of the seed and `parts`, not
  // drawn: the rest of the data stays as it was without them.
  const digits = (n: number, ...parts: number[]) => {
    let h = Math.imul(seed, 0x85ebca6b) ^ 0x811c9dc5,
      out = "";
    while (out.length < n) {
      for (const x of [...parts, out.length]) h = Math.imul(h ^ x, 0x01000193);
      h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d);
      out += (h >>> 0).toString(16).padStart(8, "0");
    }
    return out.slice(0, n);
  };
  const uuid = (start: string, ...parts: number[]) => {
    const x = start + digits(32 - start.length, ...parts);
    return `${x.slice(0, 8)}-${x.slice(8, 12)}-4${x.slice(13, 16)}-8${x.slice(17, 20)}-${x.slice(20)}`;
  };

  const span = days * 86400,
    t0 = Math.floor(Date.parse(end) / 1000) - span;
  const repos = [...new Set(PROJECTS.flatMap((p) => p.repos))],
    forges = repos.filter(forgeOf);
  const S: SessionRec[] = [],
    T: TurnRec[] = [],
    C: CallRec[] = [],
    A: AgentRec[] = [],
    agentPrompts: { agent: AgentRec; t: number; x: string; a?: string; aa?: number[] }[] = [],
    commits: { t: number; repo: number; hash: string; x: string; turn: TurnRec | null; late?: number }[] = [],
    prs: { pr: Omit<PullRequest, "s" | "k">; turn: TurnRec | null }[] = [],
    compactions: { t: number; session: SessionRec; asked: 0 | 1; before: number }[] = [],
    apiErrors: { t: number; session: SessionRec; attempt: number; why: string }[] = [];
  const prNumbers = new Map<string, number>();
  let last = 0;

  /** A call made at `t` in `turn`, which may fail. */
  const call = (turn: TurnRec, t: number, by: Tool, agent: AgentRec | null = null, flags = 0): CallRec => {
    const failed = !(flags & 4) && !!by.fails && chance(0.06);
    const c: CallRec = {
      t,
      tenths: int(by.took[0] * 10, by.took[1] * 10),
      kind: by.kind,
      session: turn.session,
      flags: flags | (agent ? 1 : 0) | (failed ? 2 : 0) | (by.name === "AskUserQuestion" ? 8 : 0),
      tool: by.name,
      detail: pick(by.details),
      turn,
      agent,
      i: C.length,
    };
    if (failed) c.failure = pick(by.fails!);
    C.push(c);
    last = Math.max(last, endOf(c));
    return c;
  };

  /** A pull request opened at `t`: merged, closed or open by the data's end. */
  const pullRequest = (repo: string, title: string, t: number): Omit<PullRequest, "s" | "k"> => {
    const n = (prNumbers.get(repo) ?? int(1, 40)) + 1,
      done = t + int(1800, 2 * 86400),
      gitlab = forgeOf(repo) === "gitlab";
    prNumbers.set(repo, n);
    const st =
      done >= span
        ? "OPEN"
        : weighted(["MERGED", "CLOSED", "OPEN"] as const, (s) => (s === "MERGED" ? 6 : s === "OPEN" ? 3 : 1));
    return {
      r: repo,
      n,
      x: title,
      u: gitlab ? `https://gitlab.example.com/${repo}/-/merge_requests/${n}` : `https://github.com/${repo}/pull/${n}`,
      a: t,
      m: st === "MERGED" ? done : null,
      c: st === "OPEN" ? null : done,
      st,
      dr: st === "OPEN" && chance(0.2),
      ad: int(1, 400),
      de: int(0, 120),
      ...(gitlab ? { gl: 1 as const } : {}),
    };
  };

  for (let n = 0; n < sessions; n++) {
    const project = weighted(PROJECTS, (p) => p.weight),
      p = PROJECTS.indexOf(project),
      a = int(0, span - 5 * 3600);
    const session: SessionRec = {
      // An id of 8 hex digits, each session's own.
      data: {
        id: ((Math.imul(n + 1, 0x9e3779b1) ^ Math.imul(seed, 0x85ebca6b)) >>> 0).toString(16).padStart(8, "0"),
        title: chance(0.12) ? "" : pick(TITLES),
        entry: weighted(["cli", "claude-desktop", "claude-vscode"], (e) => (e === "cli" ? 5 : 2)),
        a,
        b: a,
        cost: 0,
      },
      project: p,
      i: n,
    };
    // Now and then a fork of a session of its project that started before.
    const from = chance(0.04) ? S.findLast((x) => x.project === p && x.data.a < a) : undefined;
    if (from) {
      session.from = from;
      session.data.ft = int(from.data.a, Math.min(from.data.b, a));
      session.data.d = (from.data.d ?? 0) + 1;
    }
    S.push(session);
    const image = project.images && chance(0.8) ? pick(project.images) : undefined;
    let t = a,
      cost = 0;
    last = a;
    const turns = int(2, 9);
    for (let k = 0; k < turns && t < span - 1800; k++) {
      const kind = weighted([0, 1, 2, 3, 4], (x) => [80, 8, 5, 3, 4][x]),
        model = weighted(MODELS, ([, w]) => w)[0],
        ask = pick(ASKS);
      const x = [
        `Prompt ${n}.${k}: ${ask}`,
        `/review ${ask.toLowerCase()} (${n}.${k})`,
        `! npm test (${n}.${k})`,
        `From another session: ${ask.toLowerCase()} (${n}.${k})`,
        `Background task ${n}.${k} finished`,
      ][kind];
      const turn: TurnRec = {
        session,
        prompt: { t, e: t, k: kind, x, br: chance(0.7) ? "main" : `work-${n}`, tk: [0, 0, 0, 0, 0], m: model, c: 0 },
        i: T.length,
      };
      T.push(turn);
      const start = t;
      t += int(2, 8);
      const said: [number, string][] = chance(0.5) ? [[t - start, "Looking at it first."]] : [];
      // The image starts with the session's first turn.
      if (image && k === 0) {
        const c = call(turn, t, IMAGE_START);
        c.image = [image, 0];
        t = endOf(c) + 1;
      }
      const calls = kind === 4 ? int(0, 3) : int(4, 36);
      for (let j = 0; j < calls; j++) {
        t += int(1, 30);
        const by = image && chance(0.55) ? weighted(IMAGE, (x) => x.weight) : weighted(MAIN, (x) => x.weight);
        const c = call(turn, t, by);
        if (image && IMAGE.includes(by)) c.image = [image, chance(0.7) ? 0 : 2];
        if (by.name === "Agent") {
          // A subagent: its prompt, its calls while the Agent call runs, and
          // its answer as it ends.
          const agent: AgentRec = { session, start: c, i: A.length },
            took = endOf(c) - t;
          A.push(agent);
          agentPrompts.push({ agent, t, x: `${c.detail}: ${ask.toLowerCase()}`, a: pick(ANSWERS), aa: [took - 1] });
          for (let u = t + 1, m = int(3, 15); m > 0 && u < t + took - 2; m--)
            u =
              endOf(
                call(
                  turn,
                  u,
                  weighted(SUBAGENT, (x) => x.weight),
                  agent,
                ),
              ) + int(1, 6);
          if (chance(0.1)) agentPrompts.push({ agent, t: t + Math.floor(took / 2), x: "Look at the tests too." });
        }
        t = endOf(c);
      }
      if (chance(0.05))
        compactions.push({ t: int(start, t), session, asked: chance(0.3) ? 1 : 0, before: int(120, 190) * 1000 });
      if (chance(0.03))
        apiErrors.push({ t: int(start, t), session, attempt: int(1, 3), why: pick(["529", "ECONNRESET", "500"]) });
      if (project.repos.length && kind < 2 && chance(0.25)) {
        // A commit, and now and then a pull request with it.
        const repo = pick(project.repos),
          subject = pick(SUBJECTS);
        t = endOf(call(turn, t + int(3, 20), BASH(`git commit -am '${subject}'`, [0.5, 2])));
        commits.push({
          t,
          repo: repos.indexOf(repo),
          hash: hex(10),
          x: subject,
          turn,
          ...(chance(0.1) ? { late: t + int(120, 7200) } : {}),
        });
        if (forgeOf(repo) && chance(0.35)) {
          const create = forgeOf(repo) === "gitlab" ? "glab mr create --fill" : "gh pr create --fill";
          t = endOf(call(turn, t + int(5, 30), BASH(create, [1, 4])));
          prs.push({ pr: pullRequest(repo, subject, t), turn });
        }
      }
      if (k === turns - 1) {
        // The image stops with the session, but now and then it runs on.
        if (image && chance(0.8)) {
          const c = call(turn, t + int(2, 10), IMAGE_STOP);
          c.image = [image, 0];
          t = endOf(c);
        }
        // A call that never answered, as the session ended.
        if (chance(0.05)) call(turn, t + 1, MAIN[5], null, 4).tenths = 0;
      }
      t = Math.max(t, last) + int(4, 20);
      // The turn's end, its answer, and its tokens and cost.
      const prompt = turn.prompt,
        requests = Math.max(1, Math.round(calls / 2));
      prompt.e = t;
      if (chance(0.85)) {
        prompt.a = pick(ANSWERS);
        prompt.aa = [t - start];
      }
      if (said.length) {
        prompt.am = said.map(([s]) => s);
        prompt.mx = said;
      }
      prompt.tk = [int(200, 6000), int(40, 2000), int(4000, 80000) * requests, int(200, 6000), requests];
      prompt.mr = { [model]: requests, ...(chance(0.2) ? { "claude-haiku-4-5-20251001": int(1, 3) } : {}) };
      prompt.cx = int(5000, 180000);
      prompt.c = Math.round((prompt.tk[0] * 3 + prompt.tk[1] * 15 + prompt.tk[2] * 0.3) / 1000) / 1000;
      cost += prompt.c;
      session.data.b = t;
      t += int(60, 1500);
    }
    session.data.cost = Math.round(cost * 100) / 100;
  }
  // Commits and pull requests no session made, and releases every few days.
  for (let k = Math.ceil(sessions / 25); k > 0; k--) {
    const repo = pick(repos);
    commits.push({ t: int(0, span - 600), repo: repos.indexOf(repo), hash: hex(10), x: pick(SUBJECTS), turn: null });
  }
  for (let k = Math.ceil(sessions / 50); k > 0; k--)
    prs.push({ pr: pullRequest(pick(forges), pick(SUBJECTS), int(0, span - 3600)), turn: null });
  const releases: Release[] = [];
  for (const repo of forges)
    for (let t = int(0, 2 * 86400), v = 1; t < span; t += int(86400, 4 * 86400), v++) {
      const tag = `v0.${v}.0`;
      releases.push({
        r: repo,
        g: tag,
        t,
        u:
          forgeOf(repo) === "gitlab"
            ? `https://gitlab.example.com/${repo}/-/releases/${tag}`
            : `https://github.com/${repo}/releases/tag/${tag}`,
        by: chance(0.9) ? "ada" : "",
      });
    }

  // In the contract's order: sessions by start, prompts by session and time,
  // calls and the rest by time. Then each is named by its index.
  S.sort((x, y) => x.data.a - y.data.a || x.i - y.i).forEach((s, i) => (s.i = i));
  T.sort((x, y) => x.session.i - y.session.i || x.prompt.t - y.prompt.t || x.i - y.i).forEach((u, i) => (u.i = i));
  C.sort((x, y) => x.t - y.t || x.i - y.i).forEach((c, i) => (c.i = i));
  A.sort((x, y) => x.start.i - y.start.i).forEach((g, i) => (g.i = i));
  agentPrompts.sort((x, y) => x.t - y.t || x.agent.i - y.agent.i);
  commits.sort((x, y) => x.t - y.t);
  compactions.sort((x, y) => x.t - y.t);
  apiErrors.sort((x, y) => x.t - y.t);

  /** Strings each kept once, named by their index. */
  const strings = (first: string[] = []) => {
    const list = [...first],
      at = new Map(list.map((s, i) => [s, i]));
    return {
      list,
      of: (s: string) => {
        if (!at.has(s)) at.set(s, list.push(s) - 1);
        return at.get(s)!;
      },
    };
  };
  const tools = strings(),
    details = strings([""]),
    pats = strings(),
    msgs = strings();
  const calls: number[] = [],
    fails: number[] = [],
    pluginCalls: number[] = [],
    ties: number[] = [];
  // Each image, keyed by its project and name: its runs, each still on until
  // a stop.
  const images = new Map<string, { item: ResourceItem; runs: [start: number, end: number, on: boolean][] }>();
  for (const c of C) {
    calls.push(c.t, c.tenths, c.kind, c.session.i, c.flags, tools.of(c.tool), details.of(c.detail), c.turn.i);
    if (c.failure) {
      const [cls, message, pattern] = c.failure;
      fails.push(c.i, FAIL_CLASSES.indexOf(cls), pats.of(pattern), msgs.of(message));
    }
    if (c.tool.startsWith(P(""))) pluginCalls.push(c.i);
    if (!c.image) continue;
    const [name, how] = c.image,
      key = `${c.session.project} ${name}`;
    if (!images.has(key))
      images.set(key, { item: { n: name, p: c.session.project, c: c.t, d: null, l: null, r: [] }, runs: [] });
    const image = images.get(key)!,
      run = image.runs.at(-1);
    image.item.l = endOf(c);
    if (run?.[2]) run[1] = Math.max(run[1], endOf(c));
    else image.runs.push([c.t, endOf(c), true]);
    if (c.tool === IMAGE_STOP.name) image.runs.at(-1)![2] = false;
    ties.push(c.i, [...images.keys()].indexOf(key), how);
  }
  // An image's last run, if no stop ended it, still runs as the data ends.
  const items = [...images.values()].map(({ item, runs }) => ({
    ...item,
    r: runs.map(([a, b, on], j): [number, number] | [number, number, 1] =>
      on && j === runs.length - 1 ? [a, b, 1] : [a, b],
    ),
  }));

  return {
    v: 2,
    t0,
    built: end,
    kinds: KINDS,
    projects: PROJECTS.map((p) => p.name),
    sessions: S.map(({ data: { id, ...data }, project, from, i }) => ({
      id,
      uid: uuid(id, 1, i),
      ...data,
      p: project,
      ...(from ? { f: from.i } : {}),
    })),
    prompts: T.map((u) => ({ id: uuid("", 2, u.i), s: u.session.i, ...u.prompt })),
    tools: tools.list,
    details: details.list,
    calls,
    agents: A.map((g): [number, number, string] => [g.session.i, g.start.i, "agent-a" + digits(16, 3, g.i)]),
    callAgents: C.map((c) => (c.agent ? c.agent.i + 1 : 0)),
    agentPrompts: agentPrompts.map(({ agent, ...p }, j) => ({ id: uuid("", 4, j), g: agent.i, ...p })),
    failClasses: FAIL_CLASSES,
    fails,
    failPats: pats.list,
    failMsgs: msgs.list,
    compactions: compactions.map((e): [number, number, 0 | 1, number] => [e.t, e.session.i, e.asked, e.before]),
    apiErrors: apiErrors.map((e): [number, number, number, number, string] => [e.t, e.session.i, e.attempt, 10, e.why]),
    repos,
    repoProjects: repos.map((r) => PROJECTS.flatMap((p, i) => (p.repos.includes(r) ? [i] : []))),
    commitUrls: Object.fromEntries(
      repos.flatMap((r) =>
        forgeOf(r) === "gitlab"
          ? [[r, `https://gitlab.example.com/${r}/-/commit/`]]
          : forgeOf(r)
            ? [[r, `https://github.com/${r}/commit/`]]
            : [],
      ),
    ),
    commits: commits.map((k): Commit => {
      const made: Commit = [k.t, k.repo, k.hash, k.x, k.turn?.session.i ?? -1, k.turn?.i ?? -1];
      if (k.late != null) made[6] = k.late;
      return made;
    }),
    prs: prs.map(({ pr, turn }) => ({ ...pr, s: turn?.session.i ?? -1, k: turn?.i ?? -1 })),
    releases,
    plugins: {
      [PLUGIN]: {
        label: "Pharo",
        kinds: [{ n: "Pharo", c: "k0", calls: pluginCalls }],
        resources: [
          {
            key: "images",
            name: "Pharo images",
            one: "image",
            many: "images",
            how: ["", "the project's default", "the one running"],
            items,
            calls: ties,
          },
        ],
      },
    },
    prices: { ref: PRICES_REF, rows: pricesOf(new Set(T.flatMap((u) => Object.keys(u.prompt.mr!)))) },
    // The markers, which a page shows from its storage, or else from here.
    init: {
      markers: Array.from({ length: 12 }, (_, i) => ({
        t: t0 + Math.round(((i + 0.5) / 12) * span),
        n: `${pick(["Standup", "Deploy", "Review", "Demo"])} ${i + 1}`,
      })),
    },
  };
}

/** Writes the data, or its page with `template`, to `out`. Answers `out`. */
export async function writeGenerated(out: string, data: PageData, template?: string): Promise<string> {
  out = path.resolve(out);
  if (out.endsWith(".json")) {
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, JSON.stringify(data));
    return out;
  }
  const { ensureTemplate, writePage } = await import("../../lib/build.ts");
  if (template == null) await ensureTemplate();
  return writePage(path.dirname(out), JSON.stringify(data), out, template);
}

// Run as a script, not imported.
if (process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url))) {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      sessions: { type: "string", default: "500" },
      seed: { type: "string", default: "1" },
      days: { type: "string", default: "7" },
      template: { type: "string" },
    },
  });
  if (positionals.length !== 1) {
    console.error("usage: npm run generate:page -- <out.html | out.json> [--sessions 500] [--seed 1] [--days 7]");
    process.exit(2);
  }
  const data = generate({ sessions: +values.sessions, seed: +values.seed, days: +values.days });
  const template = values.template == null ? undefined : fs.readFileSync(values.template, "utf8");
  const out = await writeGenerated(positionals[0], data, template);
  console.log(
    `${out}: ${data.sessions.length} sessions, ${data.prompts.length} prompts, ${data.calls.length / 8} calls, ` +
      `${data.agents!.length} subagents, ${data.commits.length} commits, ${data.prs.length} pull requests`,
  );
}
