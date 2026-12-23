// Draws docs/timeline.png, the README's picture of the page, and
// docs/replay.png, its Replay: a made-up day of work on a made-up machine,
// built by the build itself. Nobody's sessions
// are in it, and the same seed draws the same day.
//   npm run screenshot
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { writePage } from "../lib/build.ts";
import { Rollout, meta, write as writeRollout } from "../test/fixture/codex.ts";
import { session, text, write } from "../test/fixture/make.ts";
import type { SessionWriter } from "../test/fixture/make.ts";
import { launchBrowser } from "./probe/browser.ts";

const ROOT = path.resolve(import.meta.dirname, "..");
const DAY = "2026-11-02";
const AUTHOR = ["Ada Example", "ada@example.com"];

// A seeded random: the same picture each time.
let seed = 7;
const random = () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const between = (a: number, b: number) => a + random() * (b - a);
const pick = <T>(weighted: [T, number][]): T => {
  let r = random() * weighted.reduce((n, [, w]) => n + w, 0);
  for (const [x, w] of weighted) if ((r -= w) < 0) return x;
  return weighted.at(-1)![0];
};
const at = (seconds: number) => new Date(Date.parse(`${DAY}T00:00:00Z`) + seconds * 1000).toISOString();
const clock = (hhmm: string) => {
  const [h, m] = hhmm.split(":").map(Number);
  return (h - 1) * 3600 + m * 60;
}; // Paris, UTC+1

const FILES = ["src/cart.ts", "src/checkout.ts", "src/prices.ts", "test/cart.test.ts", "README.md", "src/api.ts"];
const TOOLS: Record<string, [string, number][]> = {
  web: [
    ["Read", 8],
    ["Edit", 6],
    ["Grep", 3],
    ["Glob", 1],
    ["Bash", 6],
    ["WebFetch", 1],
    ["Write", 1],
  ],
  library: [
    ["Read", 5],
    ["Edit", 5],
    ["Bash", 7],
    ["Grep", 2],
    ["Write", 2],
    ["WebSearch", 1],
  ],
  explore: [
    ["Read", 6],
    ["Grep", 4],
    ["Glob", 2],
    ["Bash", 1],
  ],
};
const inputOf = (name: string) => {
  const file = FILES[Math.floor(random() * FILES.length)];
  switch (name) {
    case "Read":
    case "Write":
      return { file_path: file };
    case "Edit":
      return { file_path: file, old_string: "a", new_string: "b" };
    case "Grep":
      return {
        pattern: pick([
          ["total", 1],
          ["price", 1],
          ["cart", 1],
        ]),
      };
    case "Glob":
      return { pattern: "src/**/*.ts" };
    case "Bash":
      return {
        command: pick([
          ["npm test", 4],
          ["npm run lint", 1],
          ["git status", 1],
          ["git diff", 1],
        ]),
      };
    case "WebFetch":
      return { url: "https://example.com/docs" };
    case "WebSearch":
      return { query: "parsing price rules" };
    default:
      return {};
  }
};
const usage = (model = "claude-opus-5-5") => ({
  model,
  usage: {
    input_tokens: Math.round(between(200, 3000)),
    output_tokens: Math.round(between(40, 400)),
    cache_read_input_tokens: Math.round(between(8000, 60000)),
    cache_creation_input_tokens: Math.round(between(200, 3000)),
  },
});

/** A made-up session: its title and prompts, the tools it calls, by prompt
 * what it commits and opens, the subagents one prompt starts together, and
 * the prompt during which its context is compacted. */
interface Plan {
  title: string;
  turns: string[];
  tools: [string, number][];
  commits?: (string | null)[];
  prs?: (string | null)[];
  subagents?: { turn: number; tasks: string[] };
  compactAt?: number;
}

let ids = 0;
const nextId = () => `toolu_${String(++ids).padStart(4, "0")}`;

/** A subagent's transcript: its task, the calls it reads and searches with,
 * and its answer. Answers its records and when it ended. */
function subagent(sid: string, cwd: string, tag: string, task: string, start: number) {
  const s = session(sid, cwd, { tag });
  let t = start;
  s.prompt(at(t), task, { isSidechain: true });
  const n = Math.round(between(14, 24));
  for (let i = 0; i < n; i++) {
    t += between(10, 45);
    const name = pick(TOOLS.explore),
      id = nextId();
    s.call(at(t), id, name, inputOf(name), { ...usage("claude-haiku-5-5"), sidechain: true });
    t += name === "Bash" ? between(2, 10) : between(0.2, 2);
    s.result(at(t), id, "ok", false, { isSidechain: true });
  }
  t += between(3, 8);
  s.say(at(t), [text("Found it.")], { ...usage("claude-haiku-5-5"), sidechain: true });
  return { lines: s.lines, end: t };
}

/** A session: its prompts, each with the calls it led to, and what it
 * committed and opened. Answers the session and when it ended. */
function work(
  s: SessionWriter,
  {
    start,
    turns,
    tools,
    repo,
    sid,
    cwd,
    commits = [],
    prs = [],
    subagents,
    compactAt,
  }: Plan & { start: number; repo: string; sid: string; cwd: string },
) {
  let t = start;
  const commitAt: [t: number, message: string, id: string][] = [],
    prAt: [t: number, title: string, id: string][] = [],
    subs: { agentId: string; lines: SessionWriter["lines"] }[] = [];
  turns.forEach((words, k) => {
    s.prompt(at(t), words);
    t += between(3, 8);
    s.say(at(t), [text("Looking at it.")], usage());
    const n = Math.round(between(10, 28));
    for (let i = 0; i < n; i++) {
      t += between(4, 40);
      const name = pick(tools),
        id = nextId();
      s.call(at(t), id, name, inputOf(name), usage());
      const took = name === "Bash" ? between(4, 40) : between(0.2, 3);
      t += took;
      const failed = random() < 0.08;
      s.result(at(t), id, failed ? "Error: something went wrong" : "ok", failed);
      // Claude Code compacts the context in the middle of a turn, and goes on
      // from a summary.
      if (k === compactAt && i === Math.floor(n / 2)) {
        s.raw({
          type: "system",
          subtype: "compact_boundary",
          uuid: `${sid.slice(0, 8)}-c${k}`,
          sessionId: sid,
          timestamp: at(t + 1),
          level: "info",
          content: "Conversation compacted",
          compactMetadata: { trigger: "auto", preTokens: 162000, postTokens: 9000, runningTurnPrompt: words },
        });
        s.prompt(at(t + 2), "This session is being continued from a previous conversation.", {
          isCompactSummary: true,
        });
        t += 20;
      }
    }
    // The subagents start together, and the turn goes on once all answered,
    // each answer naming its subagent's transcript.
    if (subagents?.turn === k) {
      const runs = subagents.tasks.map((task, i) => {
        const id = nextId(),
          agentId = `${sid.slice(0, 4)}${k}${i}`;
        t += 1;
        s.call(at(t), id, "Agent", { description: task, prompt: task, subagent_type: "Explore" }, usage());
        const run = subagent(sid, cwd, `s${k}${i}`, task, t + 1);
        subs.push({ agentId, lines: run.lines });
        return { id, agentId, task, end: run.end + 1 };
      });
      for (const r of runs.sort((a, b) => a.end - b.end))
        s.result(at(r.end), r.id, [text("Found it.")], false, {
          toolUseResult: { status: "completed", agentId: r.agentId, description: r.task, prompt: r.task },
        });
      t = runs.at(-1)!.end;
    }
    if (commits[k]) {
      const id = nextId();
      t += 10;
      s.call(at(t), id, "Bash", { command: `git commit -am '${commits[k]}'` }, usage());
      commitAt.push([t, commits[k], id]);
      t += 2;
    }
    if (prs[k]) {
      const id = nextId();
      t += 15;
      s.call(at(t), id, "Bash", { command: "gh pr create --fill" }, usage());
      prAt.push([t, prs[k], id]);
      t += 3;
    }
    t += between(8, 20);
    s.say(at(t), [text("Done.")], usage());
    t += between(240, 900);
  });
  return { end: t, commitAt, prAt, repo, subs };
}

function machine(root: string): Record<string, string> {
  const home = path.join(root, "home"),
    work_ = path.join(home, "work"),
    config = path.join(root, "claude");
  const gitconfig = path.join(root, "gitconfig");
  fs.mkdirSync(work_, { recursive: true });
  fs.writeFileSync(gitconfig, "");
  const env = {
    HOME: home,
    USERPROFILE: home,
    CLAUDE_CONFIG_DIR: config,
    TZ: "Europe/Paris",
    GIT_CONFIG_GLOBAL: gitconfig,
    GIT_CONFIG_NOSYSTEM: "1",
  };
  const git = (cwd: string, args: string[], extra: Record<string, string> = {}) =>
    execFileSync("git", ["-c", "commit.gpgsign=false", ...args], {
      cwd,
      encoding: "utf8",
      env: { ...process.env, ...env, ...extra },
    }).trim();
  const repos: Record<string, { dir: string; origin: string }> = {};
  for (const [name, origin] of [
    ["shop-web", "example/shop-web"],
    ["shop-api", "example/shop-api"],
    ["price-rules", "example/price-rules"],
  ]) {
    const dir = path.join(work_, name);
    fs.mkdirSync(dir);
    git(dir, ["init", "-q", "-b", "main"]);
    git(dir, ["remote", "add", "origin", `git@github.com:${origin}.git`]);
    repos[name] = { dir, origin };
  }
  const projects = path.join(config, "projects");
  const dirOf = (cwd: string) => "-home-ada-work-" + path.basename(cwd);
  const sid = (n: number) => `${String(n).repeat(8)}-0000-4000-8000-00000000000${n}`;
  const plan: [n: number, repo: string, start: string, spec: Plan][] = [
    [
      1,
      "shop-web",
      "09:05",
      {
        title: "Cart total",
        turns: [
          "Show the cart's total under the list",
          "Round the total to cents",
          "Add a test for an empty cart",
          "Keep the total in view when the list scrolls",
        ],
        tools: TOOLS.web,
        commits: ["Show the cart's total", null, "Test an empty cart"],
        prs: [null, null, "Show the cart's total"],
        subagents: { turn: 0, tasks: ["Find where prices are computed"] },
      },
    ],
    [
      2,
      "shop-api",
      "09:25",
      {
        title: "Checkout endpoint",
        turns: [
          "Add the checkout endpoint",
          "Validate the payment fields",
          "Return 422 on a bad card",
          "Log the failed payments",
        ],
        tools: TOOLS.web,
        commits: ["Add the checkout endpoint", "Validate the payment", null],
        prs: [null, "Add the checkout endpoint", null],
      },
    ],
    [
      3,
      "price-rules",
      "10:15",
      {
        title: "Bundle rules",
        turns: [
          "Add a parser for the price rules",
          "Parse '3 for 2'",
          "Run the rule tests",
          "Fix the failing rule",
          "Parse 'second at half price'",
        ],
        tools: TOOLS.library,
        commits: [null, "Parse 3 for 2", null, "Fix the bundle rule"],
        prs: [null, null, null, "Parse bundle rules"],
        subagents: { turn: 0, tasks: ["Find the format of the price rules", "Find how the other parsers are tested"] },
        compactAt: 3,
      },
    ],
    [
      4,
      "shop-web",
      "13:30",
      {
        title: "Mobile layout",
        turns: ["The layout tests fail on mobile", "Fix the cart's width", "Check the other pages"],
        tools: TOOLS.web,
        commits: [null, "Fix the cart's width on mobile"],
        prs: [null, "Fix the cart on mobile"],
        subagents: { turn: 2, tasks: ["Check the other pages on mobile"] },
      },
    ],
    [
      5,
      "price-rules",
      "13:50",
      {
        title: "Parser speed",
        turns: ["Profile the parser on the big rule set", "Cache the compiled rules", "Profile it again"],
        tools: TOOLS.library,
        commits: [null, "Cache compiled rules"],
        prs: [],
      },
    ],
    [
      6,
      "shop-api",
      "15:10",
      {
        title: "Release 1.2",
        turns: ["Release the checkout", "Write the release notes"],
        tools: TOOLS.web,
        commits: ["Prepare 1.2"],
        prs: [],
      },
    ],
  ];
  const prs: object[] = [],
    releases: Record<string, object[]> = { "example/shop-api": [], "example/shop-web": [], "example/price-rules": [] };
  let prNumber = 10;
  for (const [n, repo, start, spec] of plan) {
    const s = session(sid(n), repos[repo].dir, { entry: n % 2 ? "cli" : "claude-desktop" }).raw({
      type: "custom-title",
      customTitle: spec.title,
      sessionId: sid(n),
    });
    const done = work(s, { start: clock(start), ...spec, repo, sid: sid(n), cwd: repos[repo].dir });
    for (const [t, message] of done.commitAt) {
      fs.writeFileSync(path.join(repos[repo].dir, `${ids++}.md`), message);
      git(repos[repo].dir, ["add", "."]);
      git(repos[repo].dir, ["commit", "-q", "-m", message], {
        GIT_AUTHOR_NAME: AUTHOR[0],
        GIT_AUTHOR_EMAIL: AUTHOR[1],
        GIT_COMMITTER_NAME: AUTHOR[0],
        GIT_COMMITTER_EMAIL: AUTHOR[1],
        GIT_AUTHOR_DATE: at(t + 1),
        GIT_COMMITTER_DATE: at(t + 1),
      });
    }
    // The calls' results name what they made: the commit's hash, the pull request's address.
    const hashes = git(repos[repo].dir, ["log", "--format=%h %s", "--reverse"]).split("\n");
    for (const line of s.lines) {
      const message =
        typeof line === "string" ? undefined : (line.message as { content?: Record<string, unknown>[] } | undefined);
      const c = message?.content?.[0];
      if (c?.type !== "tool_result") continue;
      const commit = done.commitAt.find(([, , id]) => id === c.tool_use_id);
      if (commit) c.content = `[main ${hashes.find((h) => h.endsWith(" " + commit[1]))!.split(" ")[0]}] ${commit[1]}`;
      const pr = done.prAt.find(([, , id]) => id === c.tool_use_id);
      if (pr) c.content = `https://github.com/${repos[repo].origin}/pull/${prNumber + 1}\n`;
    }
    for (const [t, title] of done.prAt) {
      const number = ++prNumber,
        merged = t + between(1800, 9000);
      prs.push({
        number,
        title,
        url: `https://github.com/${repos[repo].origin}/pull/${number}`,
        createdAt: at(t + 2),
        mergedAt: merged < clock("17:30") ? at(merged) : null,
        closedAt: merged < clock("17:30") ? at(merged) : null,
        state: merged < clock("17:30") ? "MERGED" : "OPEN",
        isDraft: false,
        additions: Math.round(between(5, 200)),
        deletions: Math.round(between(0, 60)),
        headRefName: "work",
        repository: { nameWithOwner: repos[repo].origin },
      });
    }
    write(path.join(projects, dirOf(repos[repo].dir), `${sid(n)}.jsonl`), s.lines);
    for (const sub of done.subs)
      write(path.join(projects, dirOf(repos[repo].dir), sid(n), "subagents", `agent-${sub.agentId}.jsonl`), sub.lines);
  }
  codexThread(path.join(root, "codex"), repos["shop-web"].dir, clock("10:50"), git);
  releases["example/shop-api"].push({
    tag_name: "v1.2.0",
    published_at: at(clock("16:20")),
    html_url: "https://github.com/example/shop-api/releases/tag/v1.2.0",
    author: { login: "ada" },
  });
  const forges = path.join(root, "forges.json");
  fs.writeFileSync(forges, JSON.stringify({ github: { token: "demo", prs, releases } }));
  return { ...env, CODEX_HOME: path.join(root, "codex"), FIXTURE_FORGES: forges };
}

/** A Codex thread in `cwd`, kept in `home`: shell commands and patches,
 * tokens by request, and a commit at its end. */
function codexThread(
  home: string,
  cwd: string,
  start: number,
  git: (cwd: string, args: string[], extra?: Record<string, string>) => string,
) {
  const id = "019a0000-0000-7000-8000-00000000c0de",
    title = "Keyboard access to the cart",
    turns = ["Let the keyboard reach every button of the cart", "Show where the focus is", "Run the tests"],
    message = "Reach the cart's buttons by keyboard";
  const r = new Rollout(id).add(at(start), "session_meta", meta(id, at(start), cwd));
  let t = start,
    requests = 0;
  const tokens = (turn: string) =>
    r.add(at(t), "token_usage_record", {
      response_id: `resp_${++requests}`,
      turn_id: turn,
      model: "gpt-5.5",
      usage: {
        input_tokens: Math.round(between(8000, 40000)),
        cached_input_tokens: Math.round(between(6000, 30000)),
        output_tokens: Math.round(between(100, 900)),
        reasoning_output_tokens: Math.round(between(50, 400)),
      },
    });
  let commitCall = "";
  turns.forEach((words, k) => {
    const turn = `turn-${k + 1}`;
    r.add(at(t), "turn_context", { turn_id: turn, cwd, model: "gpt-5.5" })
      .event(at(t), { type: "task_started", turn_id: turn })
      .user(at(t + 0.1), words, `msg_u${k}`);
    const n = Math.round(between(10, 22));
    for (let i = 0; i < n; i++) {
      t += between(4, 35);
      const call = `call_${++ids}`;
      if (random() < 0.55) {
        const cmd = pick([
          ["npm test", 3],
          ["rg -n tabindex src", 2],
          ["git diff", 1],
        ]);
        r.call(at(t), call, "exec_command", { cmd, workdir: "." });
        t += cmd === "npm test" ? between(5, 30) : between(0.2, 2);
        r.output(at(t), call, "Chunk ID: 1\nProcess exited with code 0\nOutput:\nok");
      } else {
        r.item(at(t), {
          type: "custom_tool_call",
          call_id: call,
          id: `ctc_${call}`,
          name: "apply_patch",
          input: "*** Begin Patch\n*** Update File: src/cart.ts\n*** End Patch",
        });
        t += between(0.2, 1);
        r.item(at(t), { type: "custom_tool_call_output", call_id: call, output: "Success." });
      }
      if (i % 4 === 3) tokens(turn);
    }
    if (k === turns.length - 1) {
      t += 8;
      commitCall = `call_${++ids}`;
      r.call(at(t), commitCall, "exec_command", { cmd: `git commit -am '${message}'`, workdir: "." });
    }
    t += between(5, 15);
    r.agent(at(t), "Done.", `msg_a${k}`);
    tokens(turn).event(at(t), { type: "task_complete", turn_id: turn });
    if (k < turns.length - 1) t += between(120, 600);
  });
  // The commit, and the answer that names its hash.
  fs.writeFileSync(path.join(cwd, "keyboard.md"), message);
  git(cwd, ["add", "."]);
  git(cwd, ["commit", "-q", "-m", message], {
    GIT_AUTHOR_NAME: AUTHOR[0],
    GIT_AUTHOR_EMAIL: AUTHOR[1],
    GIT_COMMITTER_NAME: AUTHOR[0],
    GIT_COMMITTER_EMAIL: AUTHOR[1],
    GIT_AUTHOR_DATE: at(t - 20),
    GIT_COMMITTER_DATE: at(t - 20),
  });
  const hash = git(cwd, ["log", "-1", "--format=%h"]);
  const at_ = r.lines.findIndex((l) => (l.payload as { call_id?: string }).call_id === commitCall);
  r.lines.splice(at_ + 1, 0, {
    timestamp: r.lines[at_].timestamp,
    ordinal: 0,
    type: "response_item",
    payload: {
      type: "function_call_output",
      call_id: commitCall,
      output: `Chunk ID: 2\nProcess exited with code 0\nOutput:\n[main ${hash}] ${message}`,
    },
  });
  r.lines.forEach((l, i) => (l.ordinal = i));
  writeRollout(home, id, at(start), r.lines, false);
  fs.writeFileSync(
    path.join(home, "session_index.jsonl"),
    JSON.stringify({ id, thread_name: title, updated_at: at(t) }) + "\n",
  );
}

const tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "coding-agent-timeline-shot-")));
try {
  const env = machine(tmp);
  const out = path.join(tmp, "out");
  fs.mkdirSync(out);
  fs.writeFileSync(path.join(out, "config.json"), JSON.stringify({ author: AUTHOR[0], github: { user: "ada" } }));
  execFileSync(process.execPath, [path.join(ROOT, "bin", "coding-agent-timeline.ts")], {
    cwd: out,
    stdio: ["ignore", "ignore", "inherit"],
    env: {
      ...process.env,
      ...env,
      PATH: path.join(ROOT, "test", "fixture", "bin") + path.delimiter + process.env.PATH,
    },
  });
  // Built that evening, not today.
  const data = JSON.parse(fs.readFileSync(path.join(out, ".data.json"), "utf8"));
  data.built = `${DAY}T16:45:00+00:00`;
  writePage(out, JSON.stringify(data));
  const browser = await launchBrowser();
  try {
    const page = await browser.newPage({
      viewport: { width: 1400, height: 820 },
      deviceScaleFactor: 2,
      locale: "en-GB",
      timezoneId: "Europe/Paris",
      colorScheme: "light",
    });
    await page.clock.setFixedTime(new Date(`${DAY}T16:45:00Z`));
    await page.goto("file://" + path.join(out, "timeline.html"));
    await page.waitForFunction(() => document.querySelector("#stats")!.textContent!.length > 0);
    await page.fill("#from", `${DAY}T08:55`);
    await page.fill("#to", `${DAY}T16:40`);
    await page.locator("#to").press("Enter");
    // Opens the rows of Bundle rules' two subagents, which ran side by side:
    // their button is drawn on the canvas, under the session's name.
    await page.waitForTimeout(200);
    await page.mouse.click(180, 480);
    // Away over an empty part of the timeline, which takes the button's
    // tooltip away, then off the page.
    await page.mouse.move(900, 790);
    await page.locator("#tip").waitFor({ state: "hidden" });
    await page.waitForTimeout(100);
    await page.mouse.move(1, 1);
    await page.locator("#tip").waitFor({ state: "hidden" });
    await page.waitForTimeout(400);
    await page.screenshot({ path: path.join(ROOT, "docs", "timeline.png") });
    // The replay, at a moment when the most is at work.
    await page.fill("#from", `${DAY}T09:00`);
    await page.fill("#to", `${DAY}T12:00`);
    await page.locator("#to").press("Enter");
    await page.getByRole("button", { name: "Replay", exact: true }).click();
    const place = page.locator('input[type="range"]');
    const most = Number(await place.getAttribute("max"));
    await place.fill(String(most * 0.56));
    await page.waitForTimeout(500);
    await page.screenshot({ path: path.join(ROOT, "docs", "replay.png") });
  } finally {
    await browser.close();
  }
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
