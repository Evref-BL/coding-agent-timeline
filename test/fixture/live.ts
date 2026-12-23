// A machine at work, made up: sessions of both hosts, whose transcripts are
// written a line at a time as their hosts write them, and a plugin whose
// databases their calls use. For the live page's tests, its checks
// (scripts/probe/live.ts) and its picture.
import fs from "node:fs";
import path from "node:path";
import type { Plugin, ResourceCall } from "../../lib/types.ts";
import { homeIn } from "./env.ts";
import type { Env } from "./env.ts";
import { Rollout, meta } from "./codex.ts";
import { folderOf, session, text } from "./make.ts";
import type { SessionWriter } from "./make.ts";

/** When the transcripts of the machines were made, in milliseconds since
 * 1970, by file. A session's records are told from those copied from another
 * by it, and only macOS moves it back with a file's times. */
const made = new Map<string, number>();
const { statSync } = fs;
const stat = (file: fs.PathLike, ...options: []) => {
  const st = statSync(file, ...options) as fs.Stats | undefined,
    t = made.get(String(file));
  if (st && t !== undefined) st.birthtimeMs = t;
  return st;
};
Object.assign(fs, { statSync: Object.assign(stat, statSync) });

/** An agent of the machine: what it does is written in its transcript as it
 * is asked for, at the machine's time. */
export interface LiveAgent {
  /** Its reference, as the live page names it. */
  id: string;
  /** Its session's id, as its host names it. */
  session: string;
  file: string;
  prompt(words: string): void;
  /** Its words, its turn going on. */
  say(words: string): void;
  call(id: string, name: string, input: unknown): void;
  answer(id: string, words: string, failed?: boolean): void;
  /** Its last words, which end its turn. */
  done(words: string): void;
  /** A subagent, started by a call of its own. */
  subagent(call: string, name: string, task: string): LiveAgent;
  /** The end of a subagent's work, as the call that started it hears it. */
  ended(call: string, sub: LiveAgent, words: string): void;
}

/** An id told from the others by its start and by its end, which the hosts'
 * short ids take. */
const uuidOf = (n: number, host: string) =>
  `${host}${String(n).padStart(4, "0")}-0000-4000-8000-${String(n).padStart(12, "0")}`;

export class LiveMachine {
  readonly root: string;
  readonly env: Env;
  /** Its time, in milliseconds since 1970. */
  clock: () => number;
  private count = 0;
  /** The databases, by name, and the calls that used each. */
  private readonly databases = new Map<string, { running: boolean; calls: (ResourceCall & { id: string })[] }>();

  constructor(root: string, clock: () => number = Date.now) {
    this.root = fs.realpathSync.native(root);
    this.env = { ...homeIn(this.root), XDG_CACHE_HOME: path.join(this.root, "cache"), CLAUDE_CODE_SESSION_ID: "" };
    this.clock = clock;
    for (const dir of [".claude/projects", ".codex/sessions"])
      fs.mkdirSync(path.join(this.root, dir), { recursive: true });
  }

  private at = () => new Date(this.clock()).toISOString();

  /** Adds lines to a transcript, last changed at the machine's time. */
  private add(file: string, lines: readonly unknown[]): void {
    fs.appendFileSync(file, lines.map((l) => JSON.stringify(l) + "\n").join(""));
    const t = this.clock();
    if (!made.has(file)) made.set(file, t);
    fs.utimesSync(file, t / 1000, t / 1000);
  }

  /** A session of Claude Code's in the folder of `project`. */
  claude(project: string, title?: string): LiveAgent {
    const id = uuidOf(++this.count, "c1a0");
    const cwd = path.join(this.root, "work", project);
    fs.mkdirSync(cwd, { recursive: true });
    const folder = path.join(this.root, ".claude", "projects", folderOf(cwd));
    fs.mkdirSync(folder, { recursive: true });
    const file = path.join(folder, `${id}.jsonl`);
    const agent = this.claudeAgent(session(id, cwd), id, file, "");
    if (title) this.add(file, [{ type: "custom-title", sessionId: id, customTitle: title }]);
    return agent;
  }

  private claudeAgent(s: SessionWriter, sid: string, file: string, part: string): LiveAgent {
    const side = part ? { isSidechain: true, agentId: part } : {};
    let given = 0;
    const flush = (more: object = {}) => {
      this.add(
        file,
        s.lines.slice(given).map((l) => ({ ...(l as object), ...side, ...more })),
      );
      given = s.lines.length;
    };
    const stopped = (reason: string) => {
      const l = s.lines.at(-1) as { message: Record<string, unknown> };
      l.message.stop_reason = reason;
    };
    const agent: LiveAgent = {
      id: `claude:${sid}${part && `/agent-${part}`}`,
      session: sid,
      file,
      prompt: (words) => {
        s.prompt(this.at(), words);
        flush();
      },
      say: (words) => {
        s.say(this.at(), [text(words)]);
        flush();
      },
      call: (id, name, input) => {
        s.call(this.at(), id, name, input);
        stopped("tool_use");
        flush();
      },
      answer: (id, words, failed = false) => {
        s.result(this.at(), id, words, failed);
        flush();
      },
      done: (words) => {
        s.say(this.at(), [text(words)]);
        stopped("end_turn");
        flush();
      },
      subagent: (call, name, task) => {
        agent.call(call, "Agent", { description: name, prompt: task, subagent_type: "general-purpose" });
        const id = `a${String(++this.count).padStart(6, "0")}`;
        const dir = path.join(file.replace(/\.jsonl$/, ""), "subagents");
        fs.mkdirSync(dir, { recursive: true });
        const cwd = (s.lines[0] as { cwd: string }).cwd;
        const sub = this.claudeAgent(session(sid, cwd, { tag: id }), sid, path.join(dir, `agent-${id}.jsonl`), id);
        sub.prompt(task);
        return sub;
      },
      ended: (call, sub, words) => {
        s.result(this.at(), call, [text(words)], false, {
          toolUseResult: { status: "completed", agentId: sub.id.split("/agent-")[1] },
        });
        flush();
      },
    };
    return agent;
  }

  /** A thread of Codex's in the folder of `project`; a subagent's, where its
   * parent is given. */
  codex(project: string, parent?: string): LiveAgent {
    const id = uuidOf(++this.count, "c0de");
    const cwd = path.join(this.root, "work", project);
    fs.mkdirSync(cwd, { recursive: true });
    const t = this.at();
    const folder = path.join(this.root, ".codex", "sessions", ...t.slice(0, 10).split("-"));
    fs.mkdirSync(folder, { recursive: true });
    const file = path.join(folder, `rollout-${t.slice(0, 19).replace(/:/g, "-")}-${id}.jsonl`);
    const r = new Rollout(id);
    let turn = 0;
    /** The calls to a server's tools. */
    const asked = new Map<string, { server: string; tool: string }>();
    const flush = () => this.add(file, r.lines.splice(0));
    r.add(
      t,
      "session_meta",
      meta(
        id,
        t,
        cwd,
        parent === undefined
          ? {}
          : {
              source: { subagent: { thread_spawn: { parent_thread_id: parent, depth: 1, agent_nickname: "Euclid" } } },
            },
      ),
    );
    flush();
    const agent: LiveAgent = {
      id: parent ? `codex:${parent}/${id}` : `codex:${id}`,
      session: parent ?? id,
      file,
      prompt: (words) => {
        r.event(this.at(), { type: "task_started", turn_id: `${id}-${++turn}` }).user(this.at(), words);
        flush();
      },
      say: (words) => {
        r.agent(this.at(), words);
        flush();
      },
      call: (call, name, input) => {
        // As the live page and the timeline read a server's tool.
        const [, server, tool] = /^(mcp__.+__)(.+)$/.exec(name) ?? [];
        r.call(this.at(), call, tool ?? name, input, server);
        if (server) asked.set(call, { server: server.slice("mcp__".length, -2), tool });
        flush();
      },
      answer: (call, words, failed = false) => {
        // How a server's tool ended is in an item of its own, before its answer.
        const to = asked.get(call);
        if (to) {
          const status = failed ? "failed" : "completed";
          r.done(this.at(), `${id}-${turn}`, { type: "McpToolCall", id: call, ...to, status });
          r.output(this.at(), call, [{ type: "text", text: words }]);
          return flush();
        }
        r.output(this.at(), call, `Process exited with code ${failed ? 1 : 0}\nOutput:\n${words}`);
        flush();
      },
      done: (words) => {
        r.agent(this.at(), words).event(this.at(), { type: "task_complete", turn_id: `${id}-${turn}` });
        flush();
      },
      subagent: (call, name, task) => {
        agent.call(call, "spawn_agent", { message: task, name });
        const sub = this.codex(project, id);
        r.output(this.at(), call, JSON.stringify({ agent_id: sub.id.split("/")[1] }));
        flush();
        sub.prompt(task);
        return sub;
      },
      ended: (_call, sub, words) => {
        r.user(
          this.at(),
          `<subagent_notification>\n${JSON.stringify({ agent_path: sub.id.split("/")[1], status: { completed: words } })}\n</subagent_notification>`,
        );
        flush();
      },
    };
    return agent;
  }

  /** A database that runs, or no longer. */
  database(name: string, running = true): void {
    this.databases.set(name, { calls: [], ...this.databases.get(name), running });
  }

  /** The database hears of a call, as its server does before a transcript. */
  asked(name: string, agent: LiveAgent, id: string, tool: string): void {
    this.databases.get(name)!.calls.push({ id, session: agent.session, tool, t: this.clock() / 1000, running: true });
  }
  answered(name: string, id: string, ok = true): void {
    const call = this.databases.get(name)!.calls.find((c) => c.id === id)!;
    Object.assign(call, { end: this.clock() / 1000, ok, running: false });
  }

  /** The plugin that tells of the databases. */
  readonly plugin: Plugin = {
    NAME: "stores",
    LABEL: "Stores",
    RESOURCES: { databases: "Database" },
    resourceOf: (name, input) => (name === QUERY ? ((input as { database?: string }).database ?? null) : undefined),
    now: () =>
      Promise.resolve({
        databases: [...this.databases].map(([name, { running, calls }]) => ({
          name,
          running,
          sessions: [...new Set(calls.map((c) => c.session))],
          calls: calls.slice(-20),
        })),
      }),
  };
}

/** The tool that asks a database, the one its `database` names, as each host
 * writes its name. */
export const QUERY = "mcp__stores__query";
