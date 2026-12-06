// Claude Code's reader: its sessions are transcripts, one JSON record a line,
// <projects>/<folder>/<session>.jsonl, and their subagents' beside them in
// <projects>/<folder>/<session>/. The records are read into the shapes of
// lib/sources.ts.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { baseName } from "../calls.ts";
import { textOf } from "../failures.ts";
import type {
  Coverage,
  MessageKind,
  MessageRecord,
  ReadResult,
  Session,
  SessionSource,
  SourceFormat,
  SourceReader,
  SourceRecord,
  SubagentSource,
} from "../sources.ts";
import { Pattern, compareStrings, cutEnd, isDict, lstrip, or, strip, truthy } from "../text.ts";
import type { Dict } from "../text.ts";
import { timeOf } from "../time.ts";

const FORMAT: SourceFormat = { name: "claude-code-jsonl", version: null };

// What the host puts before a prompt for the agent to read, not typed.
const CONTEXT_BLOCK = new Pattern(
  String.raw`\s*<(system-reminder|artifact-view-context|ide_opened_file|ide_selection)\b[^>]*>.*?</\1>\s*`,
  "s",
);
const SUMMARY = new Pattern(String.raw`<summary>(.*?)</summary>`, "s");
const COMMAND_NAME = new Pattern(String.raw`<command-name>(.*?)</command-name>`, "s");
const COMMAND_ARGS = new Pattern(String.raw`<command-args>(.*?)</command-args>`, "s");
const BASH_INPUT = new Pattern(String.raw`<bash-input>(.*?)</bash-input>`, "s");
const ANY_TAG = new Pattern(String.raw`<[^>]+>`);
const PASTED = new Pattern(String.raw`</?pasted_content\b[^>]*>`);
const TAG_START = new Pattern(String.raw`<[A-Za-z]`);

/** A user's message in the session's own transcript: its kind, and its text
 * as that kind reads it. */
export function classify(o: Dict, text: string): [MessageKind, string] {
  const origin = o.origin;
  const okind = isDict(origin) ? origin.kind : null;
  const turn = typeof o.turnOrigin === "string" ? o.turnOrigin : null;
  let s = lstrip(text);
  for (let m; (m = CONTEXT_BLOCK.match(s));) s = s.slice(m[0].length);
  if (!s) return ["context", text];
  if (truthy(o.isCompactSummary) || s.startsWith("This session is being continued")) return ["summary", s];
  if (s.startsWith("[Request interrupted by user")) return ["interruption", s];
  if (s.startsWith("<task-notification") || okind === "task-notification" || turn === "task_notification") {
    const m = SUMMARY.search(s);
    return ["notification", m ? m[1] : s];
  }
  if (okind === "peer" || turn === "peer") return ["peer", s];
  if (s.startsWith("<command-name>")) {
    const name = COMMAND_NAME.search(s),
      args = COMMAND_ARGS.search(s);
    return ["command", strip((name ? name[1] : "/?") + " " + (args ? args[1] : ""))];
  }
  if (s.startsWith("<bash-input>")) {
    const m = BASH_INPUT.search(s);
    return ["shell", m ? m[1] : ""];
  }
  if (s.startsWith("<side-sessions-event")) return ["notification", strip(ANY_TAG.sub(" ", s))];
  if (s.startsWith("<pasted_content")) return ["human", strip(PASTED.sub("", s))];
  if (TAG_START.match(s)) return ["output", s]; // what a command printed, and the host's other tags
  return ["human", s];
}

/** A user's message in a subagent's transcript: what the agent told it, or
 * the host's. Its text stays as recorded. */
function classifySide(o: Dict, text: string): MessageKind {
  if (truthy(o.isMeta)) return "context";
  const s = lstrip(text);
  if (truthy(o.isCompactSummary) || s.startsWith("This session is being continued")) return "summary";
  if (s.startsWith("[Request interrupted by user")) return "interruption";
  return "task";
}

const SCRATCH_DAY = new Pattern(String.raw`scratch-(\d{4}-\d{2}-\d{2})`);

/** A session's project: its folder's name. */
function projectName(dirname: string, cwd: string): string {
  if (dirname.includes("scratch-workspaces") || cwd.includes("/scratch-workspaces/")) {
    const m = SCRATCH_DAY.search(dirname + cwd);
    return "Chat scratch " + (m ? m[1] : "");
  }
  if (dirname.startsWith("-private-tmp")) return "Probe · " + (cwd ? baseName(cwd) : cutEnd(dirname, 20));
  return cwd ? baseName(cwd.replace(/\/+$/, "")) : dirname.split("-").at(-1)!;
}

const visible = (dir: string): fs.Dirent[] => {
  try {
    return fs.readdirSync(dir, { withFileTypes: true }).filter((e) => !e.name.startsWith("."));
  } catch {
    return [];
  }
};

const isDir = (p: string) => {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
};

/** Where Claude Code keeps its sessions' folders. */
export function projectsDir(): string {
  return path.join(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), ".claude"), "projects");
}

/** A session's subagents' transcripts, at any depth under its folder. */
function subagents(dir: string): SubagentSource[] {
  const out: string[] = [];
  const walk = (d: string) => {
    for (const e of visible(d)) {
      const p = path.join(d, e.name);
      if (e.name.endsWith(".jsonl")) out.push(p);
      if (e.isDirectory() || (e.isSymbolicLink() && isDir(p))) walk(p);
    }
  };
  if (isDir(dir)) walk(dir);
  return out.sort(compareStrings).map((locator) => ({ id: path.basename(locator, ".jsonl"), locator }));
}

/** The sessions' own transcripts, <projects>/<folder>/<session>.jsonl, the
 * last changed first, with their subagents'. */
function discover(projects = projectsDir()): SessionSource[] {
  const out: SessionSource[] = [];
  for (const d of visible(projects)) {
    const dir = path.join(projects, d.name);
    if (!isDir(dir)) continue;
    for (const f of visible(dir)) {
      if (!f.name.endsWith(".jsonl")) continue;
      const locator = path.join(dir, f.name);
      let st: fs.Stats;
      try {
        st = fs.statSync(locator);
      } catch {
        continue; // gone since the folder was listed
      }
      if (!st.isFile()) continue;
      const id = f.name.slice(0, -".jsonl".length);
      out.push({
        host: "claude",
        id,
        locator,
        folder: d.name,
        updated: st.mtimeMs / 1000,
        created: st.birthtimeMs > 0 ? st.birthtimeMs / 1000 : null,
        format: FORMAT,
        parent: null,
        subagents: subagents(path.join(dir, id)),
      });
    }
  }
  return out.sort((a, b) => b.updated - a.updated);
}

// Records skipped unread, by how their line starts, which counts all the
// same: the requests sent to the API and the files' history.
const SKIPPED = [Buffer.from('{"type":"api-request'), Buffer.from('{"type":"file-history')];
const SKIPPED_NAMES = ["api-request", "file-history"];

/** Each line of a file, as read: on \n, \r\n or \r, invalid UTF-8 replaced;
 * null for a line skipped unread, with the index of the start it has in
 * SKIPPED. */
function eachLine(file: string, fn: (line: string | null, skipped: number) => void): void {
  const fd = fs.openSync(file, "r");
  let buf = Buffer.allocUnsafe(8 << 20),
    start = 0,
    end = 0;
  const emit = (a: number, b: number, last: boolean) => {
    if (!last && b > a && buf[b - 1] === 13) b--;
    const seg = buf.subarray(a, b);
    let cr = seg.indexOf(13);
    if (cr < 0) return line(a, b);
    let from = 0;
    while (cr >= 0) {
      line(a + from, a + cr);
      from = cr + 1;
      cr = seg.indexOf(13, from);
    }
    if (!last || a + from < b) line(a + from, b);
  };
  const line = (a: number, b: number) => {
    for (let i = 0; i < SKIPPED.length; i++) {
      const s = SKIPPED[i];
      if (b - a >= s.length && buf.compare(s, 0, s.length, a, a + s.length) === 0) return fn(null, i);
    }
    fn(buf.toString("utf8", a, b), -1);
  };
  try {
    for (;;) {
      const data = buf.subarray(0, end);
      for (let nl = data.indexOf(10, start); nl >= 0; nl = data.indexOf(10, start)) {
        emit(start, nl, false);
        start = nl + 1;
      }
      if (start > 0) {
        buf.copy(buf, 0, start, end);
        end -= start;
        start = 0;
      }
      if (end === buf.length) {
        const bigger = Buffer.allocUnsafe(buf.length * 2);
        buf.copy(bigger, 0, 0, end);
        buf = bigger;
      }
      const n = fs.readSync(fd, buf, end, buf.length - end, null);
      if (n === 0) {
        if (end > 0) emit(0, end, true);
        return;
      }
      end += n;
    }
  } finally {
    fs.closeSync(fd);
  }
}

/** Why an API request failed, as a code: its HTTP status, or the
 * connection's error code, such as ECONNRESET; "error" when it has neither. */
export function errorReason(e: unknown): string {
  if (!isDict(e)) return "error";
  if (typeof e.status === "number" && Number.isInteger(e.status) && e.status >= 100 && e.status < 600)
    return String(e.status);
  const code = isDict(e.connection) ? e.connection.code : undefined;
  return typeof code === "string" && /^[A-Za-z][A-Za-z0-9_]{0,39}$/.test(code) ? code : "error";
}

/** A count as the transcripts hold it: a whole number, 0 for anything else. */
const count = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.trunc(v) : 0);
const of = (v: unknown, key: string) => (isDict(v) ? count(v[key]) : 0);
/** A string as the transcripts hold it, or null for anything else or none. */
const str = (v: unknown) => (typeof v === "string" && v ? v : null);
const SUBAGENT_ID = /^[\w-]{1,80}$/;
/** The kinds of message that open a turn. */
const TURN_KINDS: ReadonlySet<MessageKind> = new Set(["human", "command", "shell", "peer", "notification", "task"]);

/** Reads the sessions' transcripts, each session's own and then its
 * subagents', the sessions in the order they were created: a fork's
 * transcript starts with copies of its parent's records, which keep the
 * parent's uuids, so the parent is read first. */
function read(sources: SessionSource[], onRecord: (record: SourceRecord) => void): ReadResult {
  const missing = sources.filter((s) => s.created === null).length;
  if (missing) {
    process.stderr.write(
      `no creation time for ${missing} transcripts: ordered by their last change, ` +
        "a fork resumed after its parent may take some of its parent's records\n",
    );
  }
  const ordered = [...sources].sort(
    (a, b) => (a.created ?? a.updated) - (b.created ?? b.updated) || compareStrings(a.locator, b.locator),
  );
  const byId = new Map(sources.map((s) => [s.id, s]));
  const sessions = new Map<string, Session>();
  const coverage: Coverage[] = [];
  // The session that wrote each uuid first, which owns it.
  const uuidOwner = new Map<unknown, string>();
  const session = (sid: string) => {
    let s = sessions.get(sid);
    if (s === undefined) {
      sessions.set(
        sid,
        (s = {
          host: "claude",
          id: sid,
          source: byId.get(sid) ?? null,
          folder: null,
          project: "",
          start: null,
          end: null,
          cwd: null,
          cwds: new Set(),
          client: null,
          version: null,
          title: null,
          name: null,
          copiedTitle: null,
          copiedName: null,
          fork: null,
        }),
      );
    }
    return s;
  };

  for (const src of ordered) {
    const fileSid = src.id;
    // A fork starts its file with a copy of its parent's records, which keep
    // the parent's sessionId and uuids: each record belongs to the session
    // it names, and the last copied one before the fork's own is where it
    // forked.
    let lastForeign: { session: string; t: number } | null = null;
    for (const part of [{ id: "", locator: src.locator }, ...src.subagents]) {
      const sidechainFile = part.id !== "";
      const locator = part.locator;
      const cov: Coverage = {
        locator,
        session: fileSid,
        agent: part.id,
        lines: 0,
        malformed: { count: 0, lines: [] },
        unread: {},
        untimed: 0,
        error: null,
      };
      coverage.push(cov);
      const unread = (what: string) => (cov.unread[what] = (cov.unread[what] ?? 0) + 1);
      // The turn each session's agents are in, in this transcript: by
      // session, and by session and agent for a subagent's records in it.
      const turns = new Map<string, string>();
      const turnKey = (sid: string, agent: string) => (agent === part.id ? sid : `${sid}\0${agent}`);
      let line = 0;
      /** Hands on the message record `o` holds, after the turn it opens: a
       * prompt opens one, but a notification that arrives while the agent
       * works. */
      const message = (
        o: Dict,
        rsid: string,
        agent: string,
        at: number,
        role: "user" | "agent",
        kind: MessageKind,
        text: string,
        queued = false,
        response: string | null = null,
      ) => {
        const key = turnKey(rsid, agent);
        const copied = rsid !== fileSid;
        const id = str(o.uuid);
        if (TURN_KINDS.has(kind) && !(queued && kind === "notification")) {
          const turn = id ?? `${path.basename(locator)}#${line}`;
          turns.set(key, turn);
          onRecord({
            type: "turn",
            session: rsid,
            agent,
            t: at,
            locator,
            line,
            copied,
            id: turn,
            inferred: true,
            prompt: str(o.promptId),
          });
        }
        const m: MessageRecord = {
          type: "message",
          session: rsid,
          agent,
          t: at,
          locator,
          line,
          copied,
          id,
          role,
          kind,
          text,
          turn: turns.get(key) ?? null,
          queued,
          response,
          cwd: str(o.cwd),
          branch: str(o.gitBranch),
        };
        onRecord(m);
      };
      const readLine = (text: string | null, skipped: number) => {
        line += 1;
        cov.lines += 1;
        if (text === null) return void unread(SKIPPED_NAMES[skipped]);
        let o: unknown;
        try {
          o = JSON.parse(text);
        } catch {
          o = null;
        }
        if (!isDict(o)) {
          if (cov.malformed.count++ < 10) cov.malformed.lines.push(line);
          return;
        }
        const typ = o.type;
        // When it was written; a record whose time is no time is read as one
        // with none.
        const at = truthy(o.timestamp) ? timeOf(o.timestamp) : null;
        let rsid = typeof o.sessionId === "string" && o.sessionId ? o.sessionId : fileSid;
        // Some forks rewrite the copied records' sessionId but keep their
        // uuids: the session that wrote a uuid first owns it.
        const u = o.uuid ?? null;
        if (truthy(u) && (typ === "user" || typ === "assistant" || typ === "attachment" || typ === "system")) {
          const owner = uuidOwner.get(u);
          if (owner === undefined) uuidOwner.set(u, rsid);
          else rsid = owner;
        }
        const own = rsid === fileSid;
        const id = str(u);
        const sideRec = sidechainFile || truthy(o.isSidechain);
        const agent = part.id || (sideRec ? "sidechain" : "");
        const copied = !own;
        if (typ === "attachment") {
          // A prompt sent while the agent works reaches it as an attachment
          // within the turn, never as a user record.
          const a = o.attachment;
          if (!(isDict(a) && a.type === "queued_command" && a.commandMode === "prompt")) {
            unread(`attachment:${isDict(a) ? String(a.type) : "?"}`);
            return;
          }
          if (at === null) return void (cov.untimed += 1);
          const origin: Dict = isDict(a.origin) ? a.origin : {};
          let words = textOf(a.prompt);
          if (!words && Array.isArray(a.prompt)) words = "[image]";
          let kind: MessageKind, said: string;
          if (sideRec) [kind, said] = [classifySide(a, words), words];
          else if (truthy(a.isMeta) && origin.kind !== "peer") [kind, said] = ["context", words];
          else [kind, said] = classify(a, words);
          message(o, rsid, agent, at, "user", kind, said, true);
          return;
        }
        if (typ === "custom-title") {
          // A copied title is the parent's name when it was forked.
          session(rsid)[own ? "title" : "copiedTitle"] = str(o.customTitle);
          return;
        }
        if (typ === "agent-name") {
          if (sidechainFile) return void unread("agent-name");
          session(rsid)[own ? "name" : "copiedName"] = str(o.agentName);
          return;
        }
        if (typ === "pr-link") {
          onRecord({ type: "link", session: rsid, agent, t: at, locator, line, copied, url: str(o.prUrl) });
          return;
        }
        if (typ === "system") {
          // Numbers and codes only: a compaction's record also holds the
          // prompt and the messages it kept, an error's its message.
          if (at === null) return void (cov.untimed += 1);
          if (o.subtype === "compact_boundary") {
            const m: Dict = isDict(o.compactMetadata) ? o.compactMetadata : {};
            onRecord({
              type: "compaction",
              session: rsid,
              agent,
              t: at,
              locator,
              line,
              copied,
              id,
              manual: m.trigger === "manual",
              tokensBefore: count(m.preTokens),
            });
          } else if (o.subtype === "api_error") {
            onRecord({
              type: "api-error",
              session: rsid,
              agent,
              t: at,
              locator,
              line,
              copied,
              id,
              attempt: count(o.retryAttempt),
              retries: count(o.maxRetries),
              reason: errorReason(o.error),
            });
          } else unread(`system:${String(o.subtype)}`);
          return;
        }
        if (typ !== "user" && typ !== "assistant") return void unread(String(typ));
        if (at === null) return void (cov.untimed += 1);
        const t = at;
        if (!sidechainFile) {
          if (!own) lastForeign = { session: rsid, t };
          else if (lastForeign) {
            const s = session(fileSid);
            s.fork ??= lastForeign;
            lastForeign = null;
          }
        }
        const s = session(rsid);
        s.folder ??= src.folder;
        s.start = s.start === null ? t : Math.min(s.start, t);
        s.end = s.end === null ? t : Math.max(s.end, t);
        if (typeof o.cwd === "string" && o.cwd && !sidechainFile) {
          s.cwd ??= o.cwd;
          s.cwds.add(o.cwd);
        }
        if (typeof o.entrypoint === "string" && o.entrypoint && !sidechainFile) s.client ??= o.entrypoint;
        if (typeof o.version === "string" && o.version && !sidechainFile) s.version = o.version;
        const m = or(o.message, {}) as Dict;
        const content = m.content;
        const key = turnKey(rsid, agent);
        if (typ === "assistant") {
          const mid = (or(m.id, o.requestId, o.uuid) ?? null) as unknown;
          const response = typeof mid === "string" ? mid : null;
          const use = m.usage;
          if (truthy(use)) {
            // A response is written once per content block, each with the
            // usage so far.
            const tok = use as Dict;
            onRecord({
              type: "usage",
              session: rsid,
              agent,
              t,
              locator,
              line,
              copied,
              response,
              scope: "response-so-far",
              model: str(m.model),
              input: count(tok.input_tokens),
              output: count(tok.output_tokens),
              cacheRead: count(tok.cache_read_input_tokens),
              cacheWrite: count(tok.cache_creation_input_tokens),
              cacheWrite1h: of(tok.cache_creation, "ephemeral_1h_input_tokens"),
              webSearches: of(tok.server_tool_use, "web_search_requests"),
              fast: tok.speed === "fast",
              turn: turns.get(key) ?? null,
            });
          }
          // Its message, with or without text: its calls are its.
          const words = Array.isArray(content)
            ? content
                .filter((x) => isDict(x) && x.type === "text" && typeof x.text === "string" && strip(x.text))
                .map((x) => (x as Dict).text)
                .join("\n\n")
            : "";
          const kind = m.model === "<synthetic>" ? "host" : "text";
          message(o, rsid, agent, t, "agent", kind, strip(words), false, response);
          if (Array.isArray(content)) {
            for (const x of content) {
              if (!(isDict(x) && x.type === "tool_use")) continue;
              onRecord({
                type: "call",
                session: rsid,
                agent,
                t,
                locator,
                line,
                copied,
                id: typeof x.id === "string" ? x.id : null,
                name: typeof x.name === "string" ? x.name : null,
                input: x.input,
                message: id,
                turn: turns.get(key) ?? null,
              });
            }
          }
          return;
        }
        // user
        if (Array.isArray(content) && content.some((x) => isDict(x) && x.type === "tool_result")) {
          const agentId = isDict(o.toolUseResult) ? o.toolUseResult.agentId : null;
          const subagent = typeof agentId === "string" && SUBAGENT_ID.test(agentId) ? `agent-${agentId}` : null;
          for (const x of content) {
            if (!(isDict(x) && x.type === "tool_result")) continue;
            onRecord({
              type: "result",
              session: rsid,
              agent,
              t,
              locator,
              line,
              copied,
              call: typeof x.tool_use_id === "string" ? x.tool_use_id : null,
              outcome: truthy(x.is_error) ? "error" : "ok",
              content: x.content ?? null,
              turn: turns.get(key) ?? null,
              subagent,
            });
          }
          return;
        }
        let words = textOf(content);
        if (sideRec) {
          // A prompt to a subagent: the one that starts it, and each sent to
          // it after.
          if (!words) return void unread("user:no-text");
          message(o, rsid, agent, t, "user", classifySide(o, words), words);
          return;
        }
        if (!words && Array.isArray(content) && content.some((x) => isDict(x) && x.type === "image")) words = "[image]";
        if (!words) return void unread("user:no-text");
        const origin: Dict = isDict(o.origin) ? o.origin : {};
        const [kind, said] =
          truthy(o.isMeta) && origin.kind !== "peer" ? ["context" as const, words] : classify(o, words);
        message(o, rsid, agent, t, "user", kind, said);
      };
      try {
        eachLine(locator, readLine);
      } catch (e) {
        cov.error = (e as NodeJS.ErrnoException).code ?? (e as Error).message;
      }
    }
  }
  for (const s of sessions.values()) if (s.folder !== null) s.project = projectName(s.folder, s.cwd ?? "");
  return { sessions, coverage };
}

export const claude: SourceReader = {
  host: "claude",
  label: "Claude Code",
  home: projectsDir,
  discover,
  read,
};
