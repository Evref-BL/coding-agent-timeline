// The machine the build's tests run on: a home with git repositories and the
// transcripts of the sessions of each host that worked in them, holding every
// kind of record the build reads. Paths stay out of the calls' arguments and
// results, so that the build's output is the same wherever the fixture is.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { makeAntigravity } from "./antigravity.ts";
import { makeCodex } from "./codex.ts";
import { makeCopilot } from "./copilot.ts";

/** A transcript's record, or a line of it that is not JSON. */
type Rec = Record<string, unknown>;
export type Line = Rec | string;

const AUTHOR: [name: string, email: string] = ["Test Author", "author@example.com"];

/** Makes the machine under `root`, which exists and is empty, and answers
 * the environment a build reads it with. */
export function makeFixture(root: string): Record<string, string> {
  root = fs.realpathSync.native(root);
  const home = path.join(root, "home"),
    work = path.join(home, "work"),
    config = path.join(root, "claude");
  fs.mkdirSync(work, { recursive: true });
  const gitconfig = path.join(root, "gitconfig");
  fs.writeFileSync(gitconfig, "");
  const env = {
    HOME: home,
    USERPROFILE: home,
    CLAUDE_CONFIG_DIR: config,
    CODEX_HOME: path.join(root, "codex"),
    COPILOT_HOME: path.join(root, "copilot"),
    XDG_CACHE_HOME: path.join(root, "cache"),
    TZ: "Europe/Paris",
    GIT_CONFIG_GLOBAL: gitconfig,
    GIT_CONFIG_NOSYSTEM: "1",
  };
  const sha = repositories(work, env);
  // A project's own settings name its default image.
  fs.mkdirSync(path.join(work, "lab", ".pharo-agent"));
  fs.writeFileSync(path.join(work, "lab", ".pharo-agent", "config.json"), JSON.stringify({ defaultImage: "lab-dev" }));
  transcripts(config, work, home, sha);
  makeCodex(env.CODEX_HOME, work, sha.quince);
  makeCopilot(env.COPILOT_HOME, work);
  makeAntigravity(path.join(home, ".gemini", "antigravity-cli"), work);
  toolEvidence(root, home);
  return env;
}

/** What a tool says of the machine, as `report --evidence` reads it: its
 * version, a path in the home folder, and a log. */
function toolEvidence(root: string, home: string): void {
  fs.writeFileSync(
    path.join(root, "evidence.json"),
    JSON.stringify({
      source: "lab-tools",
      sections: [
        {
          title: "Versions",
          facts: [
            ["lab-tools", "2.0.1"],
            ["Image", `${home.replaceAll("\\", "/")}/.lab/images/dev/dev.image`],
          ],
        },
        {
          title: "Debug log",
          text:
            "MessageNotUnderstood: Parser>>tokens\n3 November 2026 3:02:01.25 pm\n\n" +
            "Parser(Object)>>doesNotUnderstand: #tokens\n\tReceiver: a Parser",
        },
      ],
    }),
  );
}

function repositories(work: string, env: Record<string, string>): { prices: string; parser: string; quince: string } {
  const gitEnv = { ...process.env, ...env };
  const git = (cwd: string, ...args: string[]) =>
    execFileSync("git", ["-c", "core.autocrlf=false", "-c", "commit.gpgsign=false", ...args], {
      cwd,
      env: gitEnv,
      encoding: "utf8",
    }).trim();
  const commit = (
    repo: string,
    file: string,
    text: string,
    message: string,
    { by = AUTHOR, at, committed = at }: { by?: [string, string]; at: string; committed?: string },
  ) => {
    fs.writeFileSync(path.join(repo, file), text);
    git(repo, "add", file);
    execFileSync("git", ["-c", "core.autocrlf=false", "-c", "commit.gpgsign=false", "commit", "-q", "-m", message], {
      cwd: repo,
      encoding: "utf8",
      env: {
        ...gitEnv,
        GIT_AUTHOR_NAME: by[0],
        GIT_AUTHOR_EMAIL: by[1],
        GIT_AUTHOR_DATE: at,
        GIT_COMMITTER_NAME: by[0],
        GIT_COMMITTER_EMAIL: by[1],
        GIT_COMMITTER_DATE: committed,
      },
    });
    return git(repo, "rev-parse", "HEAD");
  };
  const repo = (name: string, origin: string | null) => {
    const dir = path.join(work, name);
    fs.mkdirSync(dir);
    git(dir, "init", "-q", "-b", "main");
    if (origin) git(dir, "remote", "add", "origin", origin);
    return dir;
  };

  const shop = repo("shop", "git@github.com:example/shop.git");
  commit(shop, "README.md", "# Shop\n", "Start the shop", { at: "2026-11-01T18:00:00+01:00" }); // before the first session
  const prices = commit(shop, "prices.md", "- tea: 3\n", "Add the price list", { at: "2026-11-02T10:00:21+01:00" });
  commit(shop, "prices.md", "- tea: 3\n- total: 3\n", "Fix the totals", { at: "2026-11-02T11:30:05+01:00" });
  // Amended 40 minutes after it was written.
  commit(shop, "list.md", "- tea\n", "Rename the list", {
    at: "2026-11-02T12:00:00+01:00",
    committed: "2026-11-02T12:40:00+01:00",
  });
  commit(shop, "other.md", "x\n", "Someone else's change", {
    by: ["Someone Else", "else@example.com"],
    at: "2026-11-02T13:00:00+01:00",
  });
  git(shop, "checkout", "-q", "-b", "layout");
  commit(shop, "layout.md", "grid\n", "Try a layout", { at: "2026-11-02T12:05:00+01:00" });
  git(shop, "checkout", "-q", "main");

  // A clone of the clone, with a commit of its own: the same repository,
  // named after the first's remote.
  git(work, "clone", "-q", shop, "shop-copy");
  commit(path.join(work, "shop-copy"), "copy.md", "copy\n", "Note the copy", { at: "2026-11-02T14:00:00+01:00" });
  // Codex's commit, from its shell.
  const quince = commit(shop, "season.md", "quince: autumn\n", "Note the quince season", {
    at: "2026-11-03T10:01:10+01:00",
  });

  const lab = repo("lab", "https://gitlab.example.com/group/sub/lab.git");
  const parser = commit(lab, "parser.st", "Object subclass: #Parser\n", "Load the parser", {
    at: "2026-11-03T15:20:00+01:00",
  });

  const tools = repo("tools", null); // no remote: named after its folder
  commit(tools, "run.sh", "echo run\n", "Add the runner", { at: "2026-11-04T10:00:01+01:00" });
  // The branches shop was on while the sessions worked in it, which place
  // their work on its pull requests: prices for #7, layout for #8, table
  // for #10.
  const z = "0".repeat(40);
  const move = (at: string, from: string, to: string) =>
    `${z} ${z} T <t@example.com> ${Date.parse(at) / 1000} +0000\tcheckout: moving from ${from} to ${to}\n`;
  fs.writeFileSync(
    path.join(shop, ".git", "logs", "HEAD"),
    move("2026-11-02T08:59:00Z", "main", "prices") +
      move("2026-11-02T09:00:35Z", "prices", "main") +
      move("2026-11-02T10:29:00Z", "main", "layout") +
      move("2026-11-02T11:41:00Z", "layout", "main") +
      move("2026-11-02T11:59:00Z", "main", "table") +
      move("2026-11-02T12:01:00Z", "table", "main"),
  );
  return { prices, parser, quince };
}

// --- Transcripts -----------------------------------------------------------

const SID = {
  a: "aaaa1111-0000-4000-8000-000000000001",
  b: "bbbb2222-0000-4000-8000-000000000002",
  c: "cccc3333-0000-4000-8000-000000000003",
  d: "dddd4444-0000-4000-8000-000000000004",
  e: "eeee5555-0000-4000-8000-000000000005",
  f: "ffff6666-0000-4000-8000-000000000006",
  g: "abcd7777-0000-4000-8000-000000000007",
};

let order = 0;

/** Writes a transcript, its creation after those written before it, its
 * lines ended with `eol`. Its last change is `changed` where given, or its
 * last record's for "last", as a host's transcript is. */
export function write(
  file: string,
  lines: (Line | Buffer)[],
  { eol = "\n", changed }: { eol?: string; changed?: Date | "last" } = {},
): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const parts = lines.map((l) => (Buffer.isBuffer(l) ? l : Buffer.from(typeof l === "string" ? l : JSON.stringify(l))));
  fs.writeFileSync(file, Buffer.concat(parts.flatMap((p) => [p, Buffer.from(eol)])));
  // Where the file system keeps no creation time, its last change orders it.
  // After the fixture's records, as a transcript is: macOS moves a file's
  // creation back with its last change.
  const t = new Date(Date.UTC(2026, 10, 5) + 1000 * ++order);
  fs.utimesSync(file, t, t);
  const until = Date.now() + 5;
  while (Date.now() < until); // a creation time of its own
  if (changed === "last") {
    const times = lines.map((l) => (l as { timestamp?: string }).timestamp).filter((x) => x !== undefined);
    changed = new Date(times.sort().at(-1)!);
  }
  if (changed) fs.utimesSync(file, changed, changed);
}

/** Writes a transcript last changed when its last record was. */
export const put = (file: string, lines: (Line | Buffer)[]) => write(file, lines, { changed: "last" });

/** The folder Claude Code keeps the transcripts of the sessions started in
 * `cwd` in, under its projects folder. */
export const folderOf = (cwd: string) => cwd.replace(/[^a-zA-Z0-9]/g, "-");

/** A session's records, in the order its agent wrote them. */
export function session(
  sid: string,
  cwd: string,
  { entry = "cli", version = "2.1.0", branch = "main", tag = "u" } = {},
): SessionWriter {
  const lines: Line[] = [];
  let n = 0;
  const base = (t: string) => ({ sessionId: sid, timestamp: t, cwd, gitBranch: branch, entrypoint: entry, version });
  const uuid = () => `${sid.slice(0, 8)}-${tag}${String(++n).padStart(3, "0")}`;
  const s: SessionWriter = {
    lines,
    prompt(t, content, extra = {}) {
      lines.push({ type: "user", uuid: uuid(), ...base(t), message: { role: "user", content }, ...extra });
      return s;
    },
    /** The agent's message, written once per block, each with its usage so far. */
    say(
      t,
      blocks,
      { model = "claude-opus-4-5-20251101", usage = {}, id = uuid(), sidechain = false, effort }: SayOptions = {},
    ) {
      blocks.forEach((b, k) => {
        const last = k === blocks.length - 1;
        const u = {
          input_tokens: 0,
          output_tokens: 0,
          cache_read_input_tokens: 0,
          cache_creation_input_tokens: 0,
          ...usage,
        };
        if (!last) u.output_tokens = Math.floor(u.output_tokens / 2);
        lines.push({
          type: "assistant",
          uuid: uuid(),
          ...base(t),
          isSidechain: sidechain,
          requestId: `req_${id}`,
          ...(effort && { effort }),
          message: { id: `msg_${id}`, model, role: "assistant", content: [b], usage: u },
        });
      });
      return s;
    },
    call(t, id, name, input, opts) {
      return s.say(t, [{ type: "tool_use", id, name, input }], opts);
    },
    result(t, id, content, isError = false, extra = {}) {
      lines.push({
        type: "user",
        uuid: uuid(),
        ...base(t),
        message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content, is_error: isError }] },
        ...extra,
      });
      return s;
    },
    ran(t, id, name, input, answer, { secs = 1, failed = false, extra, ...say } = {}) {
      const done = new Date(Date.parse(t) + secs * 1000).toISOString();
      if (say.sidechain) extra = { isSidechain: true, ...extra };
      return s.call(t, id, name, input, say).result(done, id, answer, failed, extra);
    },
    started(t, id, name) {
      return s.raw({ type: "call-started", sessionId: sid, timestamp: t, toolUseId: id, name, input: {} });
    },
    attached(t, attachment, extra = {}) {
      lines.push({ type: "attachment", uuid: uuid(), ...base(t), attachment, ...extra });
      return s;
    },
    raw(...records) {
      lines.push(...records);
      return s;
    },
  };
  return s;
}

/** What an agent's message is written with: its model, usage, id, and
 * whether a subagent wrote it. */
interface SayOptions {
  model?: string;
  usage?: Rec;
  id?: string;
  sidechain?: boolean;
  /** How hard the model was asked to reason, as Claude Code writes it. */
  effort?: string;
}

/** How a call ran: the seconds from the call to its result, 1 unless said;
 * whether it failed; the result record's own fields; and how the agent's
 * message is written. A subagent's result is the subagent's too. */
interface RanOptions extends SayOptions {
  secs?: number;
  failed?: boolean;
  extra?: Rec;
}

/** A session's records, and how to add to them. */
export interface SessionWriter {
  lines: Line[];
  prompt(t: string, content: unknown, extra?: Rec): SessionWriter;
  say(t: string, blocks: Rec[], opts?: SayOptions): SessionWriter;
  call(t: string, id: string, name: string, input: unknown, opts?: SayOptions): SessionWriter;
  result(t: string, id: string, content: unknown, isError?: boolean, extra?: Rec): SessionWriter;
  /** A call and then its result. */
  ran(t: string, id: string, name: string, input: unknown, answer: unknown, opts?: RanOptions): SessionWriter;
  /** Claude Code's note that it started a call. */
  started(t: string, id: string, name: string): SessionWriter;
  /** What the host attaches for the agent, such as the tools it now has. */
  attached(t: string, attachment: Rec, extra?: Rec): SessionWriter;
  raw(...records: Line[]): SessionWriter;
}

export const text = (t: string) => ({ type: "text", text: t });
/** Claude Code's record of a context compaction, which holds the turn's prompt. */
const compacted = (sid: string, uuid: string, t: string, trigger: string, preTokens: number, extra: Rec = {}) => ({
  type: "system",
  subtype: "compact_boundary",
  uuid,
  sessionId: sid,
  timestamp: t,
  level: "info",
  content: "Conversation compacted",
  compactMetadata: { trigger, preTokens, postTokens: 9000, runningTurnPrompt: "The words of the compacted turn" },
  ...extra,
});
/** Claude Code's record of a failed API request it retries, with its message. */
const apiError = (sid: string, uuid: string, t: string, attempt: number, error: Rec, extra: Rec = {}) => ({
  type: "system",
  subtype: "api_error",
  uuid,
  sessionId: sid,
  timestamp: t,
  level: "error",
  error: { message: "Connection error to the private host", ...error },
  retryAttempt: attempt,
  maxRetries: 10,
  retryInMs: 500,
  ...extra,
});
const opus = (i: number, o: number, extra: Rec = {}) => ({
  usage: {
    input_tokens: i,
    output_tokens: o,
    cache_read_input_tokens: 4000,
    cache_creation_input_tokens: 600,
    ...extra,
  },
});

function transcripts(config: string, work: string, home: string, sha: { prices: string; parser: string }): void {
  const projects = path.join(config, "projects");
  const shop = path.join(work, "shop"),
    lab = path.join(work, "lab");
  // Claude Code names a session's folder after its own: the fixture's names
  // stay the same wherever it is made.
  const dirOf = (cwd: string) => "-Users-x-work-" + path.basename(cwd);

  // A: a session in shop, with each kind of prompt, calls of each kind, a
  // commit, a pull request, a subagent and a failure.
  const longPrompt = "Write the catalogue: " + "🍵 tea, ".repeat(700);
  const a = session(SID.a, shop)
    .raw({ type: "file-history-snapshot", messageId: "x", snapshot: {} })
    .prompt("2026-11-02T09:00:00.120Z", "<system-reminder>context</system-reminder>\nAdd the price list 💶")
    .say(
      "2026-11-02T09:00:04.000Z",
      [
        text("Looking at the shop first."),
        { type: "tool_use", id: "toolu_a01", name: "Read", input: { file_path: "README.md" } },
      ],
      opus(1200, 300),
    )
    .result("2026-11-02T09:00:04.800Z", "toolu_a01", "# Shop")
    .call(
      "2026-11-02T09:00:10.000Z",
      "toolu_a02",
      "Edit",
      { file_path: "prices.md", old_string: "", new_string: "- tea: 3" },
      opus(900, 120),
    )
    .result("2026-11-02T09:00:11.500Z", "toolu_a02", "The file prices.md has been updated.")
    .call(
      "2026-11-02T09:00:20.000Z",
      "toolu_a03",
      "Bash",
      { command: "git commit -am 'Add the price list'" },
      opus(500, 80),
    )
    .result(
      "2026-11-02T09:00:22.000Z",
      "toolu_a03",
      `[main ${sha.prices.slice(0, 7)}] Add the price list\n 1 file changed`,
    )
    // Claude Code may note a call's start on a line before the call's own.
    .started("2026-11-02T09:00:31.200Z", "toolu_a04", "Bash")
    .call("2026-11-02T09:00:30.000Z", "toolu_a04", "Bash", { command: "gh pr create --fill" }, opus(400, 60))
    .result("2026-11-02T09:00:33.000Z", "toolu_a04", "https://github.com/example/shop/pull/7\n")
    .call("2026-11-02T09:00:40.000Z", "toolu_a05", "Bash", { command: "npm test" }, opus(300, 40))
    .started("2026-11-02T09:00:40.900Z", "toolu_a05", "Bash")
    .result("2026-11-02T09:00:41.200Z", "toolu_a05", 'Exit code 1\nnpm error Missing script: "test"', true)
    .call("2026-11-02T09:00:42.000Z", "toolu_a06", "Read", { file_path: "missing.md" }, opus(300, 40))
    .result("2026-11-02T09:00:42.100Z", "toolu_a06", "<tool_use_error>File does not exist.</tool_use_error>", true)
    .raw(
      apiError(SID.a, "aaaa1111-e1", "2026-11-02T09:00:43.000Z", 1, {
        connection: { code: "ENOTFOUND", message: "getaddrinfo ENOTFOUND" },
      }),
    )
    .say("2026-11-02T09:00:45.000Z", [text("Done: the price list is in, and pull request 7 holds it.")], {
      model: "claude-sonnet-4-5-20250929",
      usage: { input_tokens: 700, output_tokens: 90, speed: "fast" },
    })
    .raw({ type: "api-request", sessionId: SID.a, timestamp: "2026-11-02T09:00:46.000Z" }, "this line is not JSON")
    .prompt("2026-11-02T09:05:00.000Z", "<command-name>/review</command-name>\n<command-args>the prices</command-args>")
    .call(
      "2026-11-02T09:05:10.000Z",
      "toolu_a07",
      "Agent",
      { description: "Look around", prompt: "Find the totals" },
      opus(800, 100),
    )
    // Claude Code's answer names the subagent's transcript, agent-a1b2c3.
    .result("2026-11-02T09:06:00.000Z", "toolu_a07", [text("The totals are in prices.md.")], false, {
      toolUseResult: { status: "completed", agentId: "a1b2c3", description: "Look around", prompt: "Find the totals" },
    })
    .prompt("2026-11-02T09:10:00.000Z", "<bash-input>ls</bash-input>")
    .prompt("2026-11-02T09:10:01.000Z", "<bash-stdout>README.md</bash-stdout><bash-stderr></bash-stderr>")
    .prompt("2026-11-02T09:12:00.000Z", "[Request interrupted by user]")
    .prompt("2026-11-02T09:12:30.000Z", "Caveat: this is the host's.", { isMeta: true })
    .prompt("2026-11-02T09:15:00.000Z", longPrompt)
    .raw(compacted(SID.a, "aaaa1111-c1", "2026-11-02T09:15:01.000Z", "auto", 168000))
    .prompt("2026-11-02T09:15:01.500Z", "This session is being continued from a previous conversation.", {
      isCompactSummary: true,
    })
    .call(
      "2026-11-02T09:15:05.000Z",
      "toolu_a08",
      "WebSearch",
      { query: "tea prices" },
      {
        model: "claude-opus-5-5",
        usage: { input_tokens: 100, output_tokens: 20, server_tool_use: { web_search_requests: 2 } },
      },
    )
    // The tools the host tells the agent of, and those it takes away.
    .raw(
      ...[
        { type: "deferred_tools_delta", addedNames: ["WebFetch", "mcp__scales__weigh"], removedNames: [] },
        { type: "deferred_tools_delta", addedNames: [], removedNames: ["mcp__scales__weigh"] },
      ].map((attachment, i) => ({
        type: "attachment",
        uuid: `${SID.a.slice(0, 8)}-t${i + 1}`,
        sessionId: SID.a,
        timestamp: `2026-11-02T09:15:05.${i + 1}00Z`,
        attachment,
      })),
    )
    .raw({
      type: "attachment",
      uuid: `${SID.a.slice(0, 8)}-q1`,
      sessionId: SID.a,
      timestamp: "2026-11-02T09:15:06.000Z",
      attachment: { type: "queued_command", commandMode: "prompt", prompt: "and the coffee" },
    })
    .result("2026-11-02T09:15:09.000Z", "toolu_a08", "Results: tea")
    // At the very time of the prompt sent while the agent worked: it is that prompt's.
    .call(
      "2026-11-02T09:15:06.000Z",
      "toolu_a09",
      "WebFetch",
      { url: "https://example.com/tea" },
      { model: "claude-unknown-9" },
    )
    .prompt(
      "2026-11-02T09:20:00.000Z",
      '<task-notification>\n<summary>Background command "npm run build" completed</summary>\n</task-notification>',
      { origin: { kind: "task-notification" } },
    )
    .prompt(
      "2026-11-02T09:21:00.000Z",
      '<pasted_content id="p1">\nline one\nline two\n</pasted_content>\nWhat is this?',
    )
    .say("2026-11-02T09:21:05.000Z", [text("A list of two lines.")], opus(200, 30))
    .raw(
      { type: "custom-title", customTitle: "Price list", sessionId: SID.a },
      {
        type: "pr-link",
        sessionId: SID.a,
        prUrl: "https://github.com/example/shop/pull/8",
        timestamp: "2026-11-02T09:22:00.000Z",
      },
    );
  write(path.join(projects, dirOf(shop), `${SID.a}.jsonl`), a.lines);

  // A's subagent, in a folder of its own under the session's, its records
  // its own.
  const sub = session(SID.a, shop, { tag: "s" })
    .prompt("2026-11-02T09:05:12.000Z", "Find the totals", { isSidechain: true })
    .say(
      "2026-11-02T09:05:15.000Z",
      [{ type: "tool_use", id: "toolu_s01", name: "Grep", input: { pattern: "total" } }],
      { model: "claude-haiku-4-5-20251001", usage: { input_tokens: 2000, output_tokens: 50 }, sidechain: true },
    )
    .result("2026-11-02T09:05:16.000Z", "toolu_s01", "prices.md", false, { isSidechain: true })
    .raw(
      apiError(
        SID.a,
        "aaaa1111-e2",
        "2026-11-02T09:05:20.000Z",
        2,
        { status: 529, message: "Overloaded" },
        { isSidechain: true },
      ),
      compacted(SID.a, "aaaa1111-c2", "2026-11-02T09:05:30.000Z", "auto", 150000, { isSidechain: true }),
    )
    .say("2026-11-02T09:05:50.000Z", [text("The totals are in prices.md.")], {
      model: "claude-haiku-4-5-20251001",
      usage: { input_tokens: 2100, output_tokens: 30 },
      sidechain: true,
    });
  write(path.join(projects, dirOf(shop), SID.a, "subagents", "agent-a1b2c3.jsonl"), sub.lines);

  // B: a fork of A. Its file starts with copies of A's first records, then
  // its own, with Windows line ends and a byte that is no UTF-8.
  const copied = a.lines
    .filter((l): l is Rec => typeof l === "object" && l.type !== "file-history-snapshot")
    .slice(0, 4);
  const b = session(SID.b, shop, { branch: "layout" })
    .raw(...copied)
    .prompt("2026-11-02T10:30:00.000Z", "Fix the totals ")
    .call(
      "2026-11-02T10:30:04.000Z",
      "toolu_b01",
      "Bash",
      { command: "git -C shop commit -qam 'Fix the totals'" },
      opus(600, 70),
    )
    .result("2026-11-02T10:30:06.000Z", "toolu_b01", "")
    .prompt("2026-11-02T11:39:00.000Z", "Rename the list")
    .call("2026-11-02T11:39:50.000Z", "toolu_b02", "Bash", { command: "git rebase -i HEAD~1" }, opus(600, 70))
    .result("2026-11-02T11:40:10.000Z", "toolu_b02", "Successfully rebased and updated refs/heads/main.")
    .say("2026-11-02T11:40:20.000Z", [text("Renamed.")], opus(100, 10));
  const bLines = b.lines.map((l) => {
    const json = JSON.stringify(l),
      at = json.indexOf("Fix the totals ");
    if (at < 0 || typeof l === "string" || l.type !== "user") return json;
    return Buffer.concat([Buffer.from(json.slice(0, at + 15)), Buffer.from([0xff]), Buffer.from(json.slice(at + 15))]);
  });
  write(path.join(projects, dirOf(shop), `${SID.b}.jsonl`), bLines, { eol: "\r\n" });

  // F: a fork whose copies of A's records were given its own session id:
  // their uuids, which A wrote first, say they are A's.
  const f = session(SID.f, shop)
    .raw(...copied.map((l) => ({ ...l, sessionId: SID.f })))
    .prompt("2026-11-02T12:00:00.000Z", "Another way to list the prices")
    .call(
      "2026-11-02T12:00:02.000Z",
      "toolu_f01",
      "Edit",
      { file_path: "prices.md", old_string: "- tea: 3", new_string: "| tea | 3 |" },
      opus(300, 40),
    )
    .result("2026-11-02T12:00:03.000Z", "toolu_f01", "The file prices.md has been updated.")
    .say("2026-11-02T12:00:05.000Z", [text("A table, then.")], opus(200, 20));
  write(path.join(projects, dirOf(shop), `${SID.f}.jsonl`), f.lines);

  // C: Pharo in lab, from the desktop app: an image's life, calls naming it,
  // calls naming none, failures, a merge request.
  const P = (tool: string) => `mcp__plugin_pharo-agent_pharo__${tool}`;
  const c = session(SID.c, lab, { entry: "claude-desktop" })
    .prompt("2026-11-03T14:00:00.000Z", "Load the parser in an image")
    .call(
      "2026-11-03T14:00:05.000Z",
      "toolu_c01",
      P("image_create"),
      { name: "lab-dev" },
      {
        model: "claude-opus-5-5",
        usage: {
          input_tokens: 3000,
          output_tokens: 200,
          cache_creation_input_tokens: 1000,
          cache_creation: { ephemeral_1h_input_tokens: 400 },
        },
      },
    )
    .result("2026-11-03T14:00:40.000Z", "toolu_c01", '{"name": "lab-dev", "state": "running"}')
    .call(
      "2026-11-03T14:01:00.000Z",
      "toolu_c02",
      P("evaluate"),
      { image: "lab-dev", code: '| a | "sum" a := 3 + 4.\n a' },
      opus(500, 50),
    )
    .result("2026-11-03T14:01:01.000Z", "toolu_c02", "7")
    .call(
      "2026-11-03T14:02:00.000Z",
      "toolu_c03",
      P("method_compile"),
      { image: "lab-dev", class: "Parser", source: ["parse ^ self", "next: n ^ n"] },
      opus(500, 50),
    )
    .result("2026-11-03T14:02:01.000Z", "toolu_c03", "Error: MessageNotUnderstood: Parser>>tokens", true)
    .call("2026-11-03T14:03:00.000Z", "toolu_c04", P("test_run"), { classes: ["ParserTest"] }, opus(500, 50))
    .result("2026-11-03T14:03:09.000Z", "toolu_c04", "Ran 3 tests (3 passed).")
    .ran("2026-11-03T14:04:00.000Z", "toolu_c05", "mcp__pharo__evaluate", { code: "1 + 1" }, "2", opus(500, 50))
    .call("2026-11-03T14:10:00.000Z", "toolu_c06", P("image_stop"), { name: "lab-dev" }, opus(500, 50))
    .result("2026-11-03T14:10:03.000Z", "toolu_c06", "stopped")
    .call(
      "2026-11-03T14:11:00.000Z",
      "toolu_c07",
      P("evaluate"),
      { image: "lab-dev", code: "Smalltalk version" },
      opus(500, 50),
    )
    .result("2026-11-03T14:11:00.500Z", "toolu_c07", "no image is running", true)
    .raw(compacted(SID.c, "cccc3333-c1", "2026-11-03T14:11:30.000Z", "manual", 120000))
    .call(
      "2026-11-03T14:12:00.000Z",
      "toolu_c13",
      "AskUserQuestion",
      { questions: [{ question: "Start the image again?" }] },
      opus(500, 50),
    )
    .result("2026-11-03T14:16:00.000Z", "toolu_c13", "The user answered: yes")
    .call(
      "2026-11-03T14:20:00.000Z",
      "toolu_c08",
      "Bash",
      { command: "git commit -m 'Load the parser'" },
      opus(500, 50),
    )
    .result("2026-11-03T14:20:01.000Z", "toolu_c08", `[main ${sha.parser.slice(0, 9)}] Load the parser`)
    .raw(apiError(SID.c, "cccc3333-e1", "2026-11-03T14:20:30.000Z", 1, { connection: { code: "ECONNRESET" } }))
    .call("2026-11-03T14:25:00.000Z", "toolu_c09", "Bash", { command: "glab mr create --fill" }, opus(500, 50))
    .result("2026-11-03T14:25:04.000Z", "toolu_c09", "https://gitlab.example.com/group/sub/lab/-/merge_requests/3")
    .call("2026-11-03T14:30:00.000Z", "toolu_c10", P("image_stop"), { all: true }, opus(500, 50))
    .result("2026-11-03T14:30:02.000Z", "toolu_c10", "stopped 0 images")
    .call("2026-11-03T14:30:30.000Z", "toolu_c12", P("image_start"), { name: "lab-dev" }, opus(500, 50))
    .result("2026-11-03T14:30:50.000Z", "toolu_c12", "started")
    .call("2026-11-03T14:31:00.000Z", "toolu_c11", "Bash", { command: "rm -rf build" }, opus(500, 50))
    .result(
      "2026-11-03T14:31:30.000Z",
      "toolu_c11",
      "The user doesn't want to proceed with this tool use. the user said:\nnot that one",
      true,
    )
    .say("2026-11-03T14:32:00.000Z", [text("The parser loads; its merge request is 3.")], opus(300, 60))
    .raw({ type: "agent-name", agentName: "Parser loader", sessionId: SID.c });
  write(path.join(projects, dirOf(lab), `${SID.c}.jsonl`), c.lines);

  // D: a chat in a scratch workspace, with a peer's message, its lines ended
  // as old Macs ended them.
  const scratch = path.join(home, "scratch-workspaces", "scratch-2026-11-04-k2");
  fs.mkdirSync(scratch, { recursive: true });
  const d = session(SID.d, scratch, { entry: "claude-desktop" })
    .prompt("2026-11-04T08:00:00.000Z", "What does the shop sell?")
    .say("2026-11-04T08:00:03.000Z", [text("Tea.")], opus(100, 10))
    .prompt("2026-11-04T08:05:00.000Z", "The build is green on my side.", { origin: { kind: "peer" } });
  write(path.join(projects, "-Users-x-scratch-workspaces-scratch-2026-11-04-k2", `${SID.d}.jsonl`), d.lines, {
    eol: "\r",
  });

  // E: a probe in a temporary folder that held the work folder, which finds
  // every repository under it.
  const e = session(SID.e, work)
    .prompt("2026-11-04T09:00:00.000Z", "Run the tools")
    .call("2026-11-04T09:00:01.000Z", "toolu_e01", "Bash", { command: "git commit -m 'Add the runner'" }, opus(100, 10))
    .result("2026-11-04T09:00:02.000Z", "toolu_e01", "[main (root-commit) 1234567] Add the runner")
    .call("2026-11-04T09:00:05.000Z", "toolu_e02", "Monitor", { command: "sleep 1" }, opus(100, 10));
  write(path.join(projects, "-private-tmp-probe-work", `${SID.e}.jsonl`), e.lines);

  // G: lab again the next day: the image started the day before and not
  // called since is no longer taken to be up.
  const g = session(SID.g, lab)
    .prompt("2026-11-04T12:00:00.000Z", "Is the parser still there?")
    .call(
      "2026-11-04T12:00:05.000Z",
      "toolu_g01",
      "mcp__pharo__evaluate",
      { code: "Smalltalk includesKey: #Parser" },
      opus(300, 20),
    )
    .result("2026-11-04T12:00:06.000Z", "toolu_g01", "true");
  write(path.join(projects, dirOf(lab), `${SID.g}.jsonl`), g.lines);
}
