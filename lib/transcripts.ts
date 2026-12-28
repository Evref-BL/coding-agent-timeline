// What the page, the spans and the report command take from the sessions'
// records, which the hosts' readers read (lib/sources.ts): the prompts as
// the page shows them, the agent's messages, tool calls and their results,
// and the model requests' usage, keyed by the records' own ids.
import { baseName, clip, shallow, shellOf, waitsForUser } from "./calls.ts";
import type { CallReader } from "./calls.ts";
import { argsKey, resultOf, type WorkRules } from "./checks.ts";
import { failMessage, textOf } from "./failures.ts";
import { touchesOf } from "./files.ts";
import { COMMIT_OUT, GIT_COMMIT } from "./git.ts";
import { BuildError } from "./errors.ts";
import { ALREADY_OPEN, MR_URL, OPENING, PR_URL, shortRepo } from "./forges.ts";
import { opener } from "./shell.ts";
import { discoverAll, filesOf, matching, readBy, readerOf, refOf } from "./discovery.ts";
import { READERS } from "./hosts/index.ts";
import { isRecordsSource, recordsReader } from "./records.ts";
import { secretsRedactor } from "./redact.ts";
import type { Redactor } from "./redact.ts";
import { copiesOf } from "./sources.ts";
import type { Coverage, HostName, MessageRecord, Session, SessionSource, SourceRecord } from "./sources.ts";
import { Pattern, cut, cutEnd, firstText, floatText, isDict, or, strip } from "./text.ts";
import type { Call, Prompt, PromptKind, Result, Usage } from "./types.ts";

/** A recent session, as recentSessions lists it: `error` says why its
 * transcript could not be read, where it could not. */
export interface RecentSession {
  id: string;
  source: SessionSource;
  project: string;
  end: number;
  title: string;
  error: string | null;
}

const SCRATCH_DAY = new Pattern(String.raw`scratch-(\d{4}-\d{2}-\d{2})`);

/** A session's project as the page names it: a chat in a scratch workspace
 * by its day, a probe in a temporary folder by the folder it ran in, any
 * other by its project. */
export function projectLabel({
  host,
  source,
  folder,
  cwd,
  project,
}: Pick<Session, "host" | "source" | "folder" | "cwd" | "project">): string {
  // A records file is in no folder of its host's: the session's own says it.
  const records = source !== null && isRecordsSource(source),
    dirname = records ? "" : (folder ?? ""),
    dir = cwd ?? "";
  if (dirname.includes("scratch-workspaces") || /[\\/]scratch-workspaces[\\/]/.test(dir)) {
    const m = SCRATCH_DAY.search(dirname + dir);
    return "Chat scratch " + (m ? m[1] : "");
  }
  if (records ? host === "claude" && dir.startsWith("/private/tmp/") : dirname.startsWith("-private-tmp"))
    return "Probe · " + (dir ? baseName(dir) : cutEnd(dirname, 20));
  return project;
}

/** The session `spec` names among every host's:
 * `latest`, the last active, or what a reference's session part names: its
 * id, the start of it, or a Codex thread's short id, the end of it, after
 * its host's name and a colon where given, such as codex:THREAD. */
export function findSession(spec: string): SessionSource {
  if (spec === "latest") {
    const [last] = recentSessions(1);
    if (!last) throw new BuildError(`no sessions in ${placesOf()}`);
    return last.source;
  }
  const [, host, id] = new RegExp(`^(?:(${Object.keys(READERS).join("|")}):)?(.*)$`, "i").exec(strip(spec))!;
  const found = matching(discoverAll(), { ...(host && { host: host.toLowerCase() as HostName }), session: id });
  if (found.length === 1) return found[0];
  if (!found.length)
    throw new BuildError(
      `no session's id starts with ${JSON.stringify(spec)}: run report without --session to list the recent ones`,
    );
  throw new BuildError(
    `several sessions' ids start with ${JSON.stringify(spec)}: ${found
      .slice(0, 5)
      .map((s) => refOf(s.host, s.id))
      .join(", ")}${found.length > 5 ? ", …" : ""}`,
  );
}

/** Where the hosts keep their sessions, said in a few words. */
export const placesOf = () => {
  const homes = Object.values(READERS).flatMap((r) => r.homes());
  return homes.length > 1 ? `${homes.slice(0, -1).join(", ")} or ${homes.at(-1)}` : homes.join("");
};

/** The last `n` sessions active of every host, the last first: their id,
 * transcript, project, last activity and title, or first prompt when they
 * have none. A transcript also changes when the session is renamed, so the
 * last changed are read until none left changed after the nth session's last
 * activity. A transcript that could not be read is listed by its last
 * change, with why. */
export function recentSessions(n = 10): RecentSession[] {
  const sources = discoverAll();
  const calls = { detailOf: () => "", pluginFields: () => ({}) };
  const found: RecentSession[] = [];
  for (let i = 0; i < sources.length; i += n) {
    const batch = sources.slice(i, i + n);
    // Times, titles and projects: no record need be exact.
    const { sessions, prompts, coverage } = readTranscripts(batch, calls, { exact: false });
    for (const src of batch) {
      const own = new Set(copiesOf(src).map((c) => c.locator));
      // One of several homes that hold it is enough.
      const read = coverage.filter((c) => own.has(c.locator));
      const error = read.every((c) => c.error !== null) ? (read[0]?.error ?? null) : null;
      if (error !== null) {
        // Its project unread, the end of the host's folder's name.
        found.push({ id: src.id, source: src, project: cutEnd(src.folder, 24), end: src.updated, title: "", error });
        continue;
      }
      const v = sessions.get(src.id);
      if (!v || v.end === null) continue;
      const first = [...prompts.values()]
        .filter((p) => p.sid === src.id && p.kind === "human")
        .sort((a, b) => a.t - b.t)[0];
      found.push({
        id: src.id,
        source: src,
        project: projectLabel(v),
        end: v.end,
        title: firstText(v.title, v.name, first?.text),
        error: null,
      });
    }
    found.sort((a, b) => b.end - a.end);
    const next = sources[i + n];
    if (!next || (found.length >= n && found[n - 1].end >= next.updated)) break;
  }
  return found.slice(0, n);
}

/** A prompt's text as the page shows it: a notification's cut to 400
 * characters, any other's to 4,000, a shell line after `! `. */
export function shownPrompt(kind: PromptKind, text: string): string {
  if (kind === "notification") return cut(text, 400);
  return kind === "shell" ? "! " + cut(text, 4000) : cut(text, 4000);
}

const PROMPTS: ReadonlySet<string> = new Set<PromptKind>(["human", "command", "shell", "peer", "notification"]);

/** What readTranscripts reads besides the sessions: `keepArgs` keeps each
 * call's arguments, `deep` takes the sessions to keep in depth, `redact`
 * blanks those as they are read, and `redactDepth` only what is kept of them
 * in depth; `exact` false reads the sessions
 * given alone, as the reader's ReadOptions say; `also` takes each record,
 * and those of `beside`, sessions read in the same pass for it alone; and
 * `window`, a page's, in seconds, the calls whose files are read: those that
 * ran in it. */
export interface ReadOptions {
  keepArgs?: boolean;
  deep?: (sid: string) => boolean;
  redact?: Redactor | null;
  redactDepth?: Redactor | null;
  exact?: boolean;
  also?: (r: SourceRecord) => void;
  beside?: SessionSource[];
  window?: readonly [number, number];
  /** What tells a call's checks and edits; none read without it. */
  work?: WorkRules;
  /** Why a call of a plugin's tool failed, under its answer's first line. */
  failReason?: (name: string | null, text: string) => string | null;
}

/** What subagents were told: their session, agent, time and text. */
export interface SubPrompt {
  sid: string;
  id: string | null;
  agent: string;
  t: number;
  text: string;
}

const NONE = () => false;

/** The longest text of a call's arguments kept in depth: a script or a file
 * written is whole, but for the rare one that would weigh on the page. */
const MOST_IN_DEPTH = 20_000;

/** Everything the page and the spans take from the sessions given, read
 * with their host's reader. `keepArgs` keeps each call's arguments, long
 * strings cut; `deep` keeps them, and each call's answer, for the sessions it
 * takes. The ids keying the maps are the records' own. */
export function readTranscripts(
  sources: SessionSource[],
  {
    toolOf = (name) => name,
    detailOf,
    pluginFields,
  }: Pick<CallReader, "detailOf" | "pluginFields"> & Partial<Pick<CallReader, "toolOf">>,
  {
    keepArgs = false,
    deep = NONE,
    redact = null,
    redactDepth = null,
    exact = true,
    also,
    beside = [],
    window,
    work,
    failReason = () => null,
  }: ReadOptions = {},
) {
  // A deep session's calls and answers are redacted as they are read, before
  // anything clips them: a path cut in two would no longer read as one.
  const blank = (sid: string) => (redact && deep(sid) ? redact : null);
  // A failed call's message, of any session, is cut out of its answer: a part
  // of a secret would no longer read as one.
  const secrets = secretsRedactor();
  const blankContent = (r: Redactor, v: unknown): unknown =>
    typeof v === "string"
      ? r(v)
      : Array.isArray(v)
        ? v.map((b) => (isDict(b) && typeof b.text === "string" ? { ...b, text: r(b.text) } : b))
        : v;
  const sessions = new Map<string, Session>(),
    prompts = new Map<string, Prompt>(),
    calls = new Map<string, Call>();
  const results = new Map<string, Result>(),
    usage = new Map<string, Usage>();
  const answers = new Map<string, string>();
  const usageAgent = new Map<string, string>(),
    // The turn each request is in, by its id; and when each turn started, by
    // its session and id, the session's own record of it first.
    usageTurn = new Map<string, string | null>(),
    turnStarts = new Map<string, { t: number; own: boolean }>(),
    commitLinks = new Map<string, string>(),
    prFromCalls = new Map<string, string[]>();
  // The calls that open a pull request or a merge request: the folder each
  // ran in, the branch the host recorded there, and whether its answer
  // named one.
  const opening = new Map<string, { cwd: string | null; branch: string | null; named: boolean }>();
  // When each session's own agent wrote: the times of its messages.
  const said = new Map<string, number[]>();
  // the main agent's messages: uuid -> [session, time, order read, text]
  const texts = new Map<string, [sid: string, t: number, seq: number, text: string]>();
  // The main agent's context compactions, uuid -> [session, time, asked for,
  // tokens before, the response id of its request], and the API's errors,
  // uuid -> [session, time, attempt, retries allowed, reason].
  const compactions = new Map<
    string,
    [sid: string, t: number, manual: 0 | 1 | null, preTokens: number, request: string | null]
  >();
  const apiErrors = new Map<string, [sid: string, t: number, attempt: number, retries: number, reason: string]>();
  // The call that started each subagent: its id -> call id, from the host's
  // answer to the call, which names the subagent.
  const spawns = new Map<string, string>();
  // What subagents were told and wrote: uid -> {sid, agent, t, text}, and
  // key -> [session, agent, time, order read, text].
  const subPrompts = new Map<string, SubPrompt>();
  const subTexts = new Map<string, [sid: string, agent: string, t: number, seq: number, text: string]>();
  const prlinks: [sid: string, url: unknown, t: number | null][] = [];
  let seq = 0;
  /** What keys a record: its session and its id, else its time. A host
   * names some records by their place in their session, which another's may
   * share; a copy keeps the session of its original, and so its key. */
  const keyOf = (id: string | null, sid: string, t: number) => `${sid}\0${id || floatText(t)}`;
  // The arguments of the calls that started before the window, as written,
  // until their answers say whether they ran into it.
  const before = new Map<string, [input: unknown, cwd: string | null]>();
  /** Reads the files of call `cid`, which started before the window, if it
   * ended at `end` in it. */
  const ranInto = (cid: string, end: number) => {
    const c = calls.get(cid),
      was = before.get(cid);
    if (!c || !was) return;
    before.delete(cid);
    if (end < window![0]) return;
    c.files = touchesOf(c.name, was[0], was[1]);
    if (work) c.args = argsKey(was[0]);
  };

  const message = (m: MessageRecord) => {
    const t = m.t!,
      sid = m.session;
    if (m.role === "agent") {
      if (!m.agent) {
        let ts = said.get(sid);
        if (ts === undefined) said.set(sid, (ts = []));
        ts.push(t);
      }
      if (m.kind !== "text" || !m.text) return;
      // A subagent's own: Codex names a message by its line in its thread,
      // and each subagent's thread is a file of its own. A copy of another
      // agent's message is that agent's.
      const key = m.agent ? `${keyOf(m.id, sid, t)}\0${m.agent}` : keyOf(m.id, sid, t);
      if (!m.agent && !texts.has(key)) texts.set(key, [sid, t, seq, m.text]);
      if (m.agent && !m.copied && !subTexts.has(key)) subTexts.set(key, [sid, m.agent, t, seq, m.text]);
      return;
    }
    if (m.agent) {
      // A prompt to a subagent: the one that starts it, each sent to it
      // after, queued while it works or not, and a notification of its
      // background work; not a summary or a mark the host gave it.
      const uid = `${keyOf(m.id, sid, t)}\0${m.agent}`;
      if ((m.kind === "task" || m.kind === "notification") && !m.copied && !subPrompts.has(uid))
        subPrompts.set(uid, { sid, id: m.id, agent: m.agent, t, text: strip(m.text) });
      return;
    }
    if (!PROMPTS.has(m.kind)) return;
    const kind = m.kind as PromptKind;
    // A prompt sent while the agent works; a notification that arrives so
    // starts no turn of its own.
    if (m.queued && kind === "notification") return;
    const uid = keyOf(m.id, sid, t);
    if (prompts.has(uid)) return;
    prompts.set(uid, {
      sid,
      id: m.id,
      t,
      kind,
      text: shownPrompt(kind, m.text),
      branch: m.branch ?? "",
      cwd: m.cwd ?? "",
      ...(m.n !== undefined && { n: m.n }),
    });
  };

  const asked = new Set(sources.map((s) => s.locator));
  const others = beside.filter((s) => !asked.has(s.locator));
  const apart = filesOf(others);
  const onRecord = (r: SourceRecord) => {
    also?.(r);
    if (apart.has(r.locator)) return;
    seq += 1;
    switch (r.type) {
      case "turn": {
        const k = `${r.session}\0${r.id}`,
          old = turnStarts.get(k),
          own = r.agent === "";
        if (r.t !== null && (!old || (own && !old.own) || (own === old.own && r.t < old.t)))
          turnStarts.set(k, { t: r.t, own });
        return;
      }
      case "message":
        return message(r);
      case "link":
        prlinks.push([r.session, r.url, r.t]);
        return;
      case "compaction": {
        const key = keyOf(r.id, r.session, r.t!);
        if (!r.agent && !compactions.has(key))
          compactions.set(key, [
            r.session,
            r.t!,
            r.manual === null ? null : r.manual ? 1 : 0,
            r.tokensBefore,
            r.request ?? null,
          ]);
        return;
      }
      case "api-error": {
        const key = keyOf(r.id, r.session, r.t!);
        if (!apiErrors.has(key)) apiErrors.set(key, [r.session, r.t!, r.attempt, r.retries, r.reason]);
        return;
      }
      case "usage": {
        // A response's parts share its id; one without is its own.
        const mid = r.response ?? keyOf(null, r.session, r.t!);
        const got = [r.input, r.output, r.cacheRead, r.cacheWrite, r.cacheWrite1h, r.webSearches];
        const old = usage.get(mid);
        // A response written in parts: the largest of each count.
        if (old) {
          usage.set(mid, [
            old[0],
            old[1],
            ...(old.slice(2, 8) as number[]).map((x, i) => (got[i] > x ? got[i] : x)),
            old[8],
            old[9] || r.fast,
            Math.max(old[10], r.reasoning),
          ] as Usage);
        } else {
          usage.set(mid, [r.session, r.t!, ...got, r.model ?? "", r.fast, r.reasoning] as Usage);
          usageAgent.set(mid, r.agent);
          usageTurn.set(mid, r.turn);
        }
        return;
      }
      case "call": {
        if (r.id === null) return;
        const cid = keyOf(r.id, r.session, 0);
        if (calls.has(cid)) return;
        const name = r.name ?? "?",
          sid = r.session;
        const b = blank(sid),
          given = shallow(or(r.input, {})),
          inp = b ? b.args(given) : given;
        const early = window !== undefined && r.t! < window[0],
          inWindow = !early && (window === undefined || r.t! <= window[1]);
        if (early) before.set(cid, [given, r.cwd]);
        calls.set(cid, {
          sid,
          id: r.id,
          t: r.t!,
          seq,
          name,
          tool: toolOf(name, given),
          // From what it was given, before anything is blanked or cut.
          check: r.work === undefined ? (work?.checkOf(name, given, r.cwd) ?? null) : null,
          checked: null,
          edits: r.work === undefined && (work?.editsCode(name, given) ?? false),
          args: work && r.work === undefined && !early ? argsKey(given) : "",
          work: r.work ?? null,
          side: r.agent !== "",
          turn: r.turn ?? null,
          detail: detailOf(name, inp),
          plugins: pluginFields(name, inp),
          asks: waitsForUser(name, inp),
          cmd: shellOf(name, inp) ?? "",
          agent: r.agent,
          inp: deep(sid) ? clip(redactDepth ? redactDepth.args(inp) : inp, MOST_IN_DEPTH) : keepArgs ? clip(inp) : null,
          // From the arguments as written: a report blanks the paths with
          // the other details.
          files: inWindow ? touchesOf(name, given, r.cwd) : [],
        });
        const res = early && results.get(cid);
        if (res) ranInto(cid, res[0]);
        if (OPENING.test(calls.get(cid)!.cmd) && opener(calls.get(cid)!.cmd, "/") !== null)
          opening.set(cid, { cwd: r.cwd, branch: r.branch, named: false });
        return;
      }
      case "result": {
        if (r.call === null) return;
        const cid = keyOf(r.call, r.session, 0);
        if (results.has(cid)) return;
        const err = r.outcome === "error";
        const c = calls.get(cid),
          b = c && blank(c.sid),
          content = b ? blankContent(b, r.content) : r.content;
        results.set(cid, [
          r.t!,
          err,
          err ? failMessage(content, secrets, (told) => failReason(r.tool ?? c?.name ?? null, told)) : null,
        ]);
        if (c?.check) c.checked = resultOf(c.check, err, () => textOf(r.content), r.untold);
        ranInto(cid, r.t!);
        // The first call to name it, as the first record of a key wins: the
        // thread that spawned it is read before any copy of it.
        if (c && r.subagent && !spawns.has(r.subagent)) spawns.set(r.subagent, cid);
        if (c && deep(c.sid)) {
          const images = Array.isArray(content) && content.some((x) => isDict(x) && x.type === "image");
          const told = textOf(content);
          answers.set(cid, (redactDepth ? redactDepth(told) : told) || (images ? "[image]" : ""));
        }
        if (c?.cmd && (GIT_COMMIT.search(c.cmd) || c.cmd.includes("gh pr") || c.cmd.includes("glab mr create"))) {
          const out = textOf(r.content);
          if (GIT_COMMIT.search(c.cmd)) {
            for (const mm of COMMIT_OUT.all(out))
              if (!commitLinks.has(mm[2].slice(0, 7))) commitLinks.set(mm[2].slice(0, 7), cid);
          }
          // A pull request's address in the answer of the call that opened
          // it; a call that found it open already opened none. One that
          // failed may have, a later step of its command failing: when the
          // forge says it opened tells.
          const o = opening.get(cid);
          const gh = o !== undefined && opener(c.cmd, "/")!.words[0] === "gh";
          const made = !ALREADY_OPEN.test(out);
          let named = false;
          for (const mm of o === undefined ? [] : gh ? PR_URL.all(out) : MR_URL.all(out)) {
            const key = gh ? `${mm[1]}#${mm[2]}` : `${shortRepo(mm[1])}!${mm[2]}`;
            if (made) prFromCalls.set(key, [...(prFromCalls.get(key) ?? []), cid]);
            named = true;
          }
          if (o && named) o.named = true;
        }
        return;
      }
    }
  };

  // Each reader's sessions, the hosts in one order whatever the sources', so
  // that what is built does not depend on it.
  const coverage: Coverage[] = [];
  const known = new Map<string, Session>();
  for (const reader of [...Object.values(READERS), recordsReader]) {
    const list = [...sources, ...others].filter((s) => readerOf(s) === reader);
    if (!list.length) continue;
    // A deep session's answers are read whole; the store keeps them lean.
    const read = readBy(reader, list, onRecord, { lean: exact && deep === NONE, exact });
    for (const [sid, s] of read.sessions) {
      known.set(sid, s);
      if (!s.source || !apart.has(s.source.locator)) sessions.set(sid, s);
    }
    coverage.push(...read.coverage.filter((c) => !apart.has(c.locator)));
  }
  return {
    coverage,
    sessions,
    /** Every session the read told of, those read beside included. */
    known,
    said,
    prompts,
    calls,
    results,
    usage,
    usageAgent,
    usageTurn,
    turnStarts,
    prlinks,
    commitLinks,
    prFromCalls,
    opening,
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

/** What reading left that its reader did not expect, in a line: the lines
 * that are no JSON record, the records of a type it does not know and those
 * with no time to place them at, and the transcripts that could not be read,
 * with why; null when it left nothing unexpected. What a reader leaves
 * knowingly, and lines a selection did not want, are not in it. */
export function coverageLine(coverage: Coverage[]): string | null {
  let malformed = 0,
    untimed = 0;
  const unknown = new Map<string, number>(),
    errors = new Map<string, number>();
  for (const c of coverage) {
    malformed += c.malformed.count;
    untimed += c.untimed;
    for (const [type, n] of Object.entries(c.unknown)) unknown.set(type, (unknown.get(type) ?? 0) + n);
    if (c.error !== null) errors.set(c.error, (errors.get(c.error) ?? 0) + 1);
  }
  const sum = (m: Map<string, number>) => [...m.values()].reduce((a, b) => a + b, 0);
  const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
  const parts: string[] = [];
  if (malformed) parts.push(plural(malformed, "malformed line"));
  if (unknown.size) parts.push(`${plural(sum(unknown), "record")} of ${plural(unknown.size, "unknown type")}`);
  if (untimed) parts.push(`${plural(untimed, "record")} with no time`);
  if (errors.size) parts.push(`${plural(sum(errors), "transcript")} (${[...errors.keys()].sort().join(", ")})`);
  return parts.length ? `not read: ${parts.join(", ")}` : null;
}
