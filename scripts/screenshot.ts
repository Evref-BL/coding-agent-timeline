// Draws docs/timeline.png, the README's picture of the page: a made-up day
// of work on a made-up machine, built by the build itself. Nobody's sessions
// are in it, and the same seed draws the same day.
//   npm run screenshot
import { chromium } from "@playwright/test";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { writePage } from "../lib/build.ts";
import { session, text, write } from "../test/fixture/make.ts";
import type { SessionWriter } from "../test/fixture/make.ts";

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

const P = (tool: string) => `mcp__plugin_pharo-agent_pharo__${tool}`;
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
  pharo: [
    [P("evaluate"), 6],
    [P("method_compile"), 5],
    [P("class_get"), 3],
    [P("test_run"), 3],
    [P("method_search"), 2],
    ["Read", 1],
    ["Bash", 1],
  ],
};
const inputOf = (name: string, image?: string) => {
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
    case P("evaluate"):
      return { image, code: "PriceRule new parse: '3 for 2'" };
    case P("method_compile"):
      return { image, class: "PriceRule", source: "parse: aString\n\t^ self" };
    case P("class_get"):
      return { image, name: "PriceRule" };
    case P("test_run"):
      return { image, classes: ["PriceRuleTest"] };
    case P("method_search"):
      return { image, query: "parse" };
    default:
      return {};
  }
};
const usage = () => ({
  usage: {
    input_tokens: Math.round(between(200, 3000)),
    output_tokens: Math.round(between(40, 400)),
    cache_read_input_tokens: Math.round(between(8000, 60000)),
    cache_creation_input_tokens: Math.round(between(200, 3000)),
  },
});

/** A made-up session: its title and prompts, the tools it calls, the image
 * it works in, and by prompt what it commits and opens. */
interface Plan {
  title: string;
  turns: string[];
  tools: [string, number][];
  image?: string;
  commits?: (string | null)[];
  prs?: (string | null)[];
  subagent?: boolean;
}

let ids = 0;
/** A session: its prompts, each with the calls it led to, and what it
 * committed and opened. Answers the session and when it ended. */
function work(
  s: SessionWriter,
  {
    start,
    turns,
    tools,
    image,
    repo,
    commits = [],
    prs = [],
    subagent = false,
  }: Plan & { start: number; repo: string },
) {
  let t = start;
  const commitAt: [t: number, message: string, id: string][] = [],
    prAt: [t: number, title: string, id: string][] = [];
  turns.forEach((words, k) => {
    s.prompt(at(t), words);
    t += between(3, 8);
    s.say(at(t), [text("Looking at it.")], usage());
    const n = Math.round(between(10, 28));
    for (let i = 0; i < n; i++) {
      t += between(4, 40);
      const name = pick(tools),
        id = `toolu_${String(++ids).padStart(4, "0")}`;
      s.call(at(t), id, name, inputOf(name, image), usage());
      const took = name === "Bash" || name.endsWith("test_run") ? between(4, 40) : between(0.2, 3);
      t += took;
      const failed = random() < 0.08;
      s.result(at(t), id, failed ? "Error: something went wrong" : "ok", failed);
    }
    if (subagent && k === 0) {
      const id = `toolu_${String(++ids).padStart(4, "0")}`;
      s.call(at(t + 5), id, "Agent", { description: "Look around", prompt: "Find where prices are computed" }, usage());
      t += between(60, 120);
      s.result(at(t), id, [text("In src/prices.ts.")]);
    }
    if (commits[k]) {
      const id = `toolu_${String(++ids).padStart(4, "0")}`;
      t += 10;
      s.call(at(t), id, "Bash", { command: `git commit -am '${commits[k]}'` }, usage());
      commitAt.push([t, commits[k], id]);
      t += 2;
    }
    if (prs[k]) {
      const id = `toolu_${String(++ids).padStart(4, "0")}`;
      t += 15;
      s.call(at(t), id, "Bash", { command: "gh pr create --fill" }, usage());
      prAt.push([t, prs[k], id]);
      t += 3;
    }
    t += between(8, 20);
    s.say(at(t), [text("Done.")], usage());
    t += between(240, 900);
  });
  return { end: t, commitAt, prAt, repo };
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
        subagent: true,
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
          "Load the price rules parser in an image",
          "Parse '3 for 2'",
          "Run the rule tests",
          "Fix the failing rule",
          "Parse 'second at half price'",
        ],
        tools: TOOLS.pharo,
        image: "price-rules-dev",
        commits: [null, "Parse 3 for 2", null, "Fix the bundle rule"],
        prs: [null, null, null, "Parse bundle rules"],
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
      },
    ],
    [
      5,
      "price-rules",
      "13:50",
      {
        title: "Parser speed",
        turns: ["Profile the parser on the big rule set", "Cache the compiled rules", "Profile it again"],
        tools: TOOLS.pharo,
        image: "price-rules-dev",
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
    if (spec.image)
      s.call(
        at(clock(start) - 30),
        `toolu_img${n}`,
        P(n === 3 ? "image_create" : "image_start"),
        { name: spec.image },
        usage(),
      ).result(at(clock(start) - 10), `toolu_img${n}`, "started");
    const done = work(s, { start: clock(start), ...spec, repo });
    if (spec.image)
      s.call(at(done.end), `toolu_stop${n}`, P("image_stop"), { name: spec.image }, usage()).result(
        at(done.end + 3),
        `toolu_stop${n}`,
        "stopped",
      );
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
  }
  releases["example/shop-api"].push({
    tag_name: "v1.2.0",
    published_at: at(clock("16:20")),
    html_url: "https://github.com/example/shop-api/releases/tag/v1.2.0",
    author: { login: "ada" },
  });
  const forges = path.join(root, "forges.json");
  fs.writeFileSync(forges, JSON.stringify({ github: { token: "demo", prs, releases } }));
  return { ...env, FIXTURE_FORGES: forges };
}

const tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "coding-agent-timeline-shot-")));
try {
  const env = machine(tmp);
  const out = path.join(tmp, "out");
  fs.mkdirSync(out);
  fs.writeFileSync(
    path.join(out, "config.json"),
    JSON.stringify({ author: AUTHOR[0], github: { user: "ada" }, plugins: ["pharo"] }),
  );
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
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({
      viewport: { width: 1400, height: 720 },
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
    await page.mouse.move(1, 1);
    await page.waitForTimeout(400);
    await page.screenshot({ path: path.join(ROOT, "docs", "timeline.png") });
  } finally {
    await browser.close();
  }
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
