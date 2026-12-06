// Claude Code's transcripts: its sessions, their prompts, the agent's
// messages, tool calls and their results, and the model requests' usage.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { baseName, clip, waitsForUser } from "./calls.ts";
import type { CallReader } from "./calls.ts";
import { failMessage, textOf } from "./failures.ts";
import { COMMIT_OUT, GIT_COMMIT } from "./git.ts";
import { BuildError } from "./errors.ts";
import { MR_URL, PR_URL, shortRepo } from "./forges.ts";
import type { Redactor } from "./redact.ts";
import {
  Pattern,
  compareStrings,
  cut,
  cutEnd,
  firstText,
  floatText,
  isDict,
  lstrip,
  or,
  show,
  strip,
  truthy,
} from "./text.ts";
import type { Dict } from "./text.ts";
import { timeOf } from "./time.ts";
import type { Call, Prompt, PromptKind, Result, SessionInfo, StartedSession, Usage } from "./types.ts";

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

/** The prompt's kind and the text to show, or null for what is no prompt. */
export function classify(o: Dict, text: string): [PromptKind, string] | null {
  const origin = o.origin;
  const okind = isDict(origin) ? origin.kind : null;
  const turn = typeof o.turnOrigin === "string" ? o.turnOrigin : null;
  let s = lstrip(text);
  for (let m; (m = CONTEXT_BLOCK.match(s));) s = s.slice(m[0].length);
  if (!s || truthy(o.isCompactSummary) || s.startsWith("This session is being continued")) return null;
  if (s.startsWith("[Request interrupted by user")) return null;
  if (s.startsWith("<task-notification") || okind === "task-notification" || turn === "task_notification") {
    const m = SUMMARY.search(s);
    return ["notification", cut(m ? m[1] : s, 400)];
  }
  if (okind === "peer" || turn === "peer") return ["peer", cut(s, 4000)];
  if (s.startsWith("<command-name>")) {
    const name = COMMAND_NAME.search(s),
      args = COMMAND_ARGS.search(s);
    return ["command", cut(strip((name ? name[1] : "/?") + " " + (args ? args[1] : "")), 4000)];
  }
  if (s.startsWith("<bash-input>")) {
    const m = BASH_INPUT.search(s);
    return ["shell", "! " + cut(m ? m[1] : "", 4000)];
  }
  if (s.startsWith("<side-sessions-event")) return ["notification", cut(strip(ANY_TAG.sub(" ", s)), 400)];
  if (s.startsWith("<pasted_content")) return ["human", cut(strip(PASTED.sub("", s)), 4000)];
  if (TAG_START.match(s)) return null; // what a command printed, and the host's other tags
  return ["human", cut(s, 4000)];
}

const SCRATCH_DAY = new Pattern(String.raw`scratch-(\d{4}-\d{2}-\d{2})`);

/** A session's project: its folder's name. */
export function projectName(dirname: string, cwd: string): string {
  if (dirname.includes("scratch-workspaces") || cwd.includes("/scratch-workspaces/")) {
    const m = SCRATCH_DAY.search(dirname + cwd);
    return "Chat scratch " + (m ? m[1] : "");
  }
  if (dirname.startsWith("-private-tmp")) return "Probe · " + (cwd ? baseName(cwd) : cutEnd(dirname, 20));
  return cwd ? baseName(cwd.replace(/\/+$/, "")) : dirname.split("-").at(-1)!;
}

/** When each transcript was created. A fork's file starts with copies of its
 * parent's records, so the parent is read first. */
function created(paths: string[]): Map<string, number> {
  const st = new Map(paths.map((p) => [p, fs.statSync(p)]));
  const missing = paths.filter((p) => !(st.get(p)!.birthtimeMs > 0));
  if (missing.length) {
    process.stderr.write(
      `no creation time for ${missing.length} transcripts: ordered by their last change, ` +
        "a fork resumed after its parent may take some of its parent's records\n",
    );
  }
  return new Map(paths.map((p) => [p, st.get(p)!.birthtimeMs > 0 ? st.get(p)!.birthtimeMs : st.get(p)!.mtimeMs]));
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

/** The sessions' transcripts and when each last changed, in seconds since
 * the epoch, the last changed first. */
function byLastChange(projects: string): { file: string; at: number }[] {
  return mainTranscripts(projects)
    .map((file) => ({ file, at: fs.statSync(file).mtimeMs / 1000 }))
    .sort((a, b) => b.at - a.at);
}

/** A session's id and transcript. */
export interface SessionFile {
  id: string;
  file: string;
}

/** A recent session, as recentSessions lists it. */
export interface RecentSession extends SessionFile {
  project: string;
  end: number;
  title: string;
}

const sessionOf = (file: string): SessionFile => ({ id: path.basename(file).slice(0, -".jsonl".length), file });

/** The session `spec` names: `latest`, the last active, or its id or the
 * start of it. */
export function findSession(spec: string, projects = projectsDir()): SessionFile {
  if (spec === "latest") {
    const [last] = recentSessions(1, projects);
    if (!last) throw new BuildError(`no Claude Code sessions in ${projects}`);
    return sessionOf(last.file);
  }
  const files = byLastChange(projects).map((c) => c.file);
  const id = strip(spec).toLowerCase();
  const found = id ? files.map(sessionOf).filter((s) => s.id.toLowerCase().startsWith(id)) : [];
  if (found.length === 1) return found[0];
  if (!found.length)
    throw new BuildError(
      `no session's id starts with ${JSON.stringify(spec)}: run report without --session to list the recent ones`,
    );
  throw new BuildError(
    `several sessions' ids start with ${JSON.stringify(spec)}: ${found
      .slice(0, 5)
      .map((s) => s.id)
      .join(", ")}${found.length > 5 ? ", …" : ""}`,
  );
}

/** The last `n` sessions active, the last first: their id, transcript,
 * folder, last activity and title, or first prompt when they have none. A
 * transcript also changes when the session is renamed, so the last changed
 * are read until none left changed after the nth session's last activity. */
export function recentSessions(n = 10, projects = projectsDir()): RecentSession[] {
  const files = byLastChange(projects);
  const reader = { detailOf: () => "", pluginFields: () => ({}) };
  const found: RecentSession[] = [];
  for (let i = 0; i < files.length; i += n) {
    const batch = files.slice(i, i + n).map((c) => sessionOf(c.file));
    const wanted = new Set(batch.map((s) => s.file));
    const { sessions, prompts } = readTranscripts(projects, reader, { only: (f) => wanted.has(f) });
    for (const s of batch.filter((s) => "start" in (sessions.get(s.id) ?? {}))) {
      const v = sessions.get(s.id) as StartedSession;
      const first = [...prompts.values()]
        .filter((p) => p.sid === s.id && p.kind === "human")
        .sort((a, b) => a.t - b.t)[0];
      found.push({
        id: s.id,
        file: s.file,
        project: projectName(baseName(path.dirname(s.file)), v.cwd ?? ""),
        end: v.end,
        title: firstText(v.title, v.agentName, first?.text),
      });
    }
    found.sort((a, b) => b.end - a.end);
    const next = files[i + n];
    if (!next || (found.length >= n && found[n - 1].end >= next.at)) break;
  }
  return found.slice(0, n);
}

/** The sessions' own transcripts: <projects>/<folder>/<session>.jsonl. */
export function mainTranscripts(projects: string): string[] {
  const out: string[] = [];
  for (const d of visible(projects)) {
    const dir = path.join(projects, d.name);
    if (!isDir(dir)) continue;
    for (const f of visible(dir)) if (f.name.endsWith(".jsonl")) out.push(path.join(dir, f.name));
  }
  return out;
}

/** A session's subagents' transcripts, at any depth under its folder. */
function sideTranscripts(dir: string): string[] {
  const out: string[] = [];
  const walk = (d: string) => {
    for (const e of visible(d)) {
      const p = path.join(d, e.name);
      if (e.name.endsWith(".jsonl")) out.push(p);
      if (e.isDirectory() || (e.isSymbolicLink() && isDir(p))) walk(p);
    }
  };
  if (isDir(dir)) walk(dir);
  return out.sort(compareStrings);
}

const SKIPPED = [Buffer.from('{"type":"api-request'), Buffer.from('{"type":"file-history')];

/** Each line of a file, as read: on \n, \r\n or \r, invalid UTF-8 replaced;
 * null for a line skipped unread, which counts all the same. */
function eachLine(file: string, fn: (line: string | null) => void): void {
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
    for (const s of SKIPPED)
      if (b - a >= s.length && buf.compare(s, 0, s.length, a, a + s.length) === 0) return fn(null);
    fn(buf.toString("utf8", a, b));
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

const getOr = <K, V>(map: Map<K, V>, key: K, make: () => V): V => {
  let v = map.get(key);
  if (v === undefined) map.set(key, (v = make()));
  return v;
};

/** Everything the page and the spans take from the transcripts under
 * `projects`, or from those `only` takes. `keepArgs` keeps each call's
 * arguments, long strings cut; `deep` keeps them, and each call's answer, for
 * the sessions it takes. */
/** What readTranscripts reads besides where: `keepArgs` keeps each call's
 * arguments, `only` takes the transcripts to read, `deep` the sessions to
 * keep in depth, and `redact` blanks those as they are read. */
export interface ReadOptions {
  keepArgs?: boolean;
  only?: (file: string) => boolean;
  deep?: (sid: string) => boolean;
  redact?: Redactor | null;
}

/** What subagents were told: their session, agent, time and text. */
export interface SubPrompt {
  sid: string;
  agent: string;
  t: number;
  text: string;
}

/** Everything the page and the spans take from the transcripts under
 * `projects`, or from those `only` takes. `keepArgs` keeps each call's
 * arguments, long strings cut; `deep` keeps them, and each call's answer, for
 * the sessions it takes. The ids keying the maps are the transcripts'. */
export function readTranscripts(
  projects: string,
  { detailOf, pluginFields }: Pick<CallReader, "detailOf" | "pluginFields">,
  { keepArgs = false, only = () => true, deep = () => false, redact = null }: ReadOptions = {},
) {
  // A deep session's calls and answers are redacted as they are read, before
  // anything clips them: a path cut in two would no longer read as one.
  const blank = (sid: string) => (redact && deep(sid) ? redact : null);
  const blankContent = (r: Redactor, v: unknown): unknown =>
    typeof v === "string"
      ? r(v)
      : Array.isArray(v)
        ? v.map((b) => (isDict(b) && typeof b.text === "string" ? { ...b, text: r(b.text) } : b))
        : v;
  const sessions = new Map<string, SessionInfo>(),
    prompts = new Map<string, Prompt>(),
    calls = new Map<string, Call>();
  const results = new Map<string, Result>(),
    usage = new Map<string, Usage>();
  const answers = new Map<string, string>();
  const usageAgent = new Map<string, string>(),
    commitLinks = new Map<string, string>(),
    prFromCalls = new Map<string, string>();
  const uuidOwner = new Map<string, string>();
  // the main agent's messages: uuid -> [session, time, order read, text]
  const texts = new Map<string, [sid: string, t: number, seq: number, text: string]>();
  // The main agent's context compactions, uuid -> [session, time, asked for,
  // tokens before], and the API's errors, uuid -> [session, time, attempt,
  // retries allowed, reason].
  const compactions = new Map<string, [sid: string, t: number, manual: 0 | 1, preTokens: number]>();
  const apiErrors = new Map<string, [sid: string, t: number, attempt: number, retries: number, reason: string]>();
  // The call that started each subagent: its transcript's name -> call id,
  // from Claude Code's answer to the call, which names the subagent.
  const spawns = new Map<string, string>();
  // What subagents were told and wrote: uid -> {sid, agent, t, text}, and
  // key -> [session, agent, time, order read, text].
  const subPrompts = new Map<string, SubPrompt>();
  const subTexts = new Map<string, [sid: string, agent: string, t: number, seq: number, text: string]>();
  const prlinks: [sid: string, url: unknown, t: number | null][] = [];
  let seq = 0;
  const session = (sid: string) => getOr(sessions, sid, (): SessionInfo => ({}));
  const mains = mainTranscripts(projects).filter(only);
  const born = created(mains);
  mains.sort((a, b) => born.get(a)! - born.get(b)!);
  for (const main of mains) {
    const pdir = baseName(path.dirname(main));
    const fileSid = path.basename(main).slice(0, -".jsonl".length);
    const side = sideTranscripts(path.join(path.dirname(main), fileSid));
    // A fork starts its file with a copy of its parent's records, which keep
    // the parent's sessionId and uuids: each record belongs to the session
    // it names, and the last copied one before the fork's own is where it
    // forked.
    let lastForeign: [sid: string, t: number] | null = null;
    for (const file of [main, ...side]) {
      const sidechainFile = file !== main;
      const agentId = sidechainFile ? path.basename(file).slice(0, -".jsonl".length) : "";
      eachLine(file, (text) => {
        let sid = fileSid;
        seq += 1;
        if (text === null) return;
        let o: unknown;
        try {
          o = JSON.parse(text);
        } catch {
          return;
        }
        if (!isDict(o)) return;
        const typ = o.type;
        // When it was written; a record whose time is no time is read as one
        // with none.
        const at = truthy(o.timestamp) ? timeOf(o.timestamp) : null;
        let rsid = typeof o.sessionId === "string" && o.sessionId ? o.sessionId : sid;
        // Some forks rewrite the copied records' sessionId but keep their
        // uuids: the session that wrote a uuid first owns it.
        const u = (o.uuid ?? null) as string | null;
        if (truthy(u) && (typ === "user" || typ === "assistant" || typ === "attachment" || typ === "system"))
          rsid = getOr(uuidOwner, u!, () => rsid);
        const own = rsid === sid;
        if (typ === "attachment") {
          // A prompt sent while the agent works reaches it as an attachment
          // within the turn, never as a user record. A notification that
          // arrives so starts no turn of its own.
          const a = o.attachment;
          if (
            isDict(a) &&
            a.type === "queued_command" &&
            a.commandMode === "prompt" &&
            at !== null &&
            !sidechainFile &&
            !truthy(o.isSidechain) &&
            (u === null || !prompts.has(u))
          ) {
            const origin: Dict = isDict(a.origin) ? a.origin : {};
            let words = textOf(a.prompt);
            if (!words && Array.isArray(a.prompt)) words = "[image]";
            const got = truthy(a.isMeta) && origin.kind !== "peer" ? null : classify(a, words);
            if (got && got[0] !== "notification") {
              prompts.set(or(u, `${show(rsid)}:${show(o.timestamp)}`) as string, {
                sid: rsid,
                t: at,
                kind: got[0],
                text: got[1],
                branch: or(o.gitBranch, ""),
                cwd: or(o.cwd, ""),
              });
            }
          }
          return;
        }
        if (typ === "custom-title") {
          // A copied title is the parent's name when it was forked.
          session(rsid)[own ? "title" : "copiedTitle"] = o.customTitle ?? null;
          return;
        }
        if (typ === "agent-name" && !sidechainFile) {
          session(rsid)[own ? "agentName" : "copiedAgentName"] = o.agentName ?? null;
          return;
        }
        if (typ === "pr-link") {
          prlinks.push([rsid, o.prUrl ?? null, at]);
          return;
        }
        if (typ === "system" && at !== null) {
          // Numbers and codes only: a compaction's record also holds the
          // prompt and the messages it kept, an error's its message.
          const key = or(u, `${show(rsid)}:${show(o.timestamp)}`) as string;
          if (o.subtype === "compact_boundary" && !sidechainFile && !truthy(o.isSidechain) && !compactions.has(key)) {
            const m: Dict = isDict(o.compactMetadata) ? o.compactMetadata : {};
            compactions.set(key, [rsid, at, m.trigger === "manual" ? 1 : 0, count(m.preTokens)]);
          } else if (o.subtype === "api_error" && !apiErrors.has(key)) {
            apiErrors.set(key, [rsid, at, count(o.retryAttempt), count(o.maxRetries), errorReason(o.error)]);
          }
          return;
        }
        if (at === null || (typ !== "user" && typ !== "assistant")) return;
        const t = at;
        if (!sidechainFile) {
          if (!own) lastForeign = [rsid, t];
          else if (lastForeign) {
            const s = session(sid);
            if (!("fork" in s)) s.fork = lastForeign;
            lastForeign = null;
          }
        }
        sid = rsid;
        const s = session(sid);
        if (!("dir" in s)) s.dir = pdir;
        s.start = s.start === undefined ? t : Math.min(s.start, t);
        s.end = s.end === undefined ? t : Math.max(s.end, t);
        if (typeof o.cwd === "string" && o.cwd && !sidechainFile) {
          if (!("cwd" in s)) s.cwd = o.cwd;
          (s.cwds ??= new Set()).add(o.cwd);
        }
        if (typeof o.entrypoint === "string" && o.entrypoint && !sidechainFile && !("entry" in s))
          s.entry = o.entrypoint;
        if (typeof o.version === "string" && o.version && !sidechainFile) s.version = o.version;
        const sideRec = sidechainFile || truthy(o.isSidechain);
        const m = or(o.message, {}) as Dict;
        const content = m.content;
        if (typ === "assistant") {
          if (!sideRec) (s.said ??= []).push(t);
          const mid = (or(m.id, o.requestId, o.uuid) ?? null) as string;
          const use = m.usage;
          if (truthy(use)) {
            // A message is written once per content block, each with the
            // usage so far: keep the largest.
            const tok = use as Dict,
              of = (v: unknown, key: string) => (isDict(v) ? count(v[key]) : 0);
            const got = [
              count(tok.input_tokens),
              count(tok.output_tokens),
              count(tok.cache_read_input_tokens),
              count(tok.cache_creation_input_tokens),
              of(tok.cache_creation, "ephemeral_1h_input_tokens"),
              of(tok.server_tool_use, "web_search_requests"),
            ];
            const fast = tok.speed === "fast";
            const old = usage.get(mid);
            if (old) {
              usage.set(mid, [
                old[0],
                old[1],
                ...(old.slice(2, 8) as number[]).map((x, i) => (got[i] > x ? got[i] : x)),
                old[8],
                old[9] || fast,
              ] as Usage);
            } else {
              usage.set(mid, [sid, t, ...got, typeof m.model === "string" ? m.model : "", fast] as Usage);
              usageAgent.set(mid, agentId || (sideRec ? "sidechain" : ""));
            }
          }
          if (Array.isArray(content)) {
            if (m.model !== "<synthetic>") {
              const words = content
                .filter((x) => isDict(x) && x.type === "text" && typeof x.text === "string" && strip(x.text))
                .map((x) => x.text)
                .join("\n\n");
              if (words) {
                const key = or(o.uuid, `${sid}:${floatText(t)}`) as string;
                if (!sideRec && !texts.has(key)) texts.set(key, [sid, t, seq, strip(words)]);
                if (sideRec && !subTexts.has(key))
                  subTexts.set(key, [sid, agentId || "sidechain", t, seq, strip(words)]);
              }
            }
            for (const x of content) {
              if (isDict(x) && x.type === "tool_use" && !calls.has((x.id ?? null) as string)) {
                const name = typeof x.name === "string" ? x.name : "?";
                const r = blank(sid),
                  inp = r ? r.args(or(x.input, {})) : or(x.input, {});
                calls.set(x.id as string, {
                  sid,
                  t,
                  seq,
                  name,
                  side: sideRec,
                  detail: detailOf(name, inp),
                  plugins: pluginFields(name, inp),
                  asks: waitsForUser(name, inp),
                  cmd: name === "Bash" && isDict(inp) && typeof inp.command === "string" ? inp.command : "",
                  agent: agentId || (sideRec ? "sidechain" : ""),
                  inp: keepArgs || deep(sid) ? clip(inp) : null,
                });
              }
            }
          }
          return;
        }
        // user
        if (Array.isArray(content) && content.some((x) => isDict(x) && x.type === "tool_result")) {
          for (const x of content) {
            if (!(isDict(x) && x.type === "tool_result")) continue;
            const cid = (x.tool_use_id ?? null) as string;
            if (results.has(cid)) continue;
            const err = truthy(x.is_error);
            const c = calls.get(cid),
              r = c && blank(c.sid),
              content = r ? blankContent(r, x.content ?? null) : (x.content ?? null);
            results.set(cid, [t, err, err ? failMessage(content) : null]);
            const agentId = isDict(o.toolUseResult) ? o.toolUseResult.agentId : null;
            if (
              c &&
              (c.name === "Agent" || c.name === "Task") &&
              typeof agentId === "string" &&
              /^[\w-]{1,80}$/.test(agentId)
            ) {
              spawns.set(`agent-${agentId}`, cid);
            }
            if (c && deep(c.sid)) {
              const images = Array.isArray(content) && content.some((b) => isDict(b) && b.type === "image");
              answers.set(cid, textOf(content) || (images ? "[image]" : ""));
            }
            if (
              c &&
              c.name === "Bash" &&
              (GIT_COMMIT.search(c.cmd) || c.cmd.includes("gh pr") || c.cmd.includes("glab mr create"))
            ) {
              const out = textOf(x.content);
              if (GIT_COMMIT.search(c.cmd)) {
                for (const mm of COMMIT_OUT.all(out))
                  if (!commitLinks.has(mm[2].slice(0, 7))) commitLinks.set(mm[2].slice(0, 7), cid);
              }
              if (c.cmd.includes("gh pr create")) {
                for (const mm of PR_URL.all(out))
                  if (!prFromCalls.has(`${mm[1]}#${mm[2]}`)) prFromCalls.set(`${mm[1]}#${mm[2]}`, cid);
              }
              if (c.cmd.includes("glab mr create")) {
                for (const mm of MR_URL.all(out)) {
                  const key = `${shortRepo(mm[1])}!${mm[2]}`;
                  if (!prFromCalls.has(key)) prFromCalls.set(key, cid);
                }
              }
            }
          }
          return;
        }
        const origin: Dict = isDict(o.origin) ? o.origin : {};
        if (sideRec && !truthy(o.isMeta)) {
          // A prompt to a subagent: the one that starts it, and each sent to
          // it after.
          const words = textOf(content),
            uid = or(o.uuid, `${sid}:${floatText(t)}`) as string;
          if (words && !subPrompts.has(uid))
            subPrompts.set(uid, { sid, agent: agentId || "sidechain", t, text: strip(words) });
          return;
        }
        if (sideRec || (truthy(o.isMeta) && origin.kind !== "peer")) return;
        let words = textOf(content);
        if (!words && Array.isArray(content) && content.some((x) => isDict(x) && x.type === "image")) words = "[image]";
        const got = classify(o, words);
        if (!got) return;
        const uid = or(o.uuid, `${sid}:${floatText(t)}`) as string;
        if (prompts.has(uid)) return;
        prompts.set(uid, { sid, t, kind: got[0], text: got[1], branch: or(o.gitBranch, ""), cwd: or(o.cwd, "") });
      });
    }
  }
  return {
    sessions,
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
  };
}

/** What readTranscripts answers. */
export type Transcripts = ReturnType<typeof readTranscripts>;
