// What happens now, read from the transcripts as they grow and from what the
// plugins tell: Recorder makes the events of now.ts from records, and
// Transcripts follows the sessions at work, reading only what was added to
// each. It is for a page someone looks at: it starts from the end of what is
// written, and keeps no more than such a page shows.

import fs from "node:fs";
import { callReader, waitsForUser } from "./calls.ts";
import type { CallReader } from "./calls.ts";
import { growing, labelOf, readerOf, refOf, tailOf } from "./discovery.ts";
import { failMessage } from "./failures.ts";
import type { Rest, Tail } from "./follow.ts";
import { Diverged } from "./follow.ts";
import { QUIET, SILENT, apply, nothing, quiet, running, runs, standing } from "./now.ts";
import type { Actor, Event, Now, Resource, Said } from "./now.ts";
import type {
  CallRecord,
  MessageRecord,
  ResultRecord,
  SessionSource,
  SourceRecord,
  SubagentSource,
} from "./sources.ts";
import { projectLabel } from "./transcripts.ts";
import { brief, cut, isDict, oneLine } from "./text.ts";
import type { Plugin, ResourcesNow } from "./types.ts";

/** How many calls are kept: the latest, and all that run. */
export const CALLS_KEPT = 200;
/** The most characters kept of what was said, of a title and of why a call
 * failed: a page shows a line of each. */
const SAID = 300;
const NAME = 80;
/** For how long what an agent sent another is kept, to know it by when it
 * arrives, in seconds. */
const SENT = 600;
/** How long what was sent is to be, in characters, for a longer text that
 * holds it to be known by it. */
const TELLS = 20;
/** After how long an agent that works is said to work still, in seconds. */
const STILL = 30;
/** How many seconds apart a plugin's call and a transcript's of the same may
 * be: the host writes a call as the model makes it, and its server hears of
 * it just after. */
const APART = 1;

/** The start of a text, on one line. */
const line = (text: string, n = SAID): string => brief(oneLine(cut(text, n * 2)), n);

/** A session's project, as the page names it. */
function projectOf(source: SessionSource): string {
  const project = readerOf(source).projectOf(source) ?? "";
  return projectLabel({ host: source.host, source, folder: source.folder, cwd: null, project });
}

/** The arguments that hold what an agent tells another, and that name it. */
const TOLD = ["prompt", "message", "content"];
const TOWARDS = ["to", "id", "target", "agent_id", "agentId", "recipient"];

const words = (input: unknown, keys: readonly string[]): string | null => {
  if (!isDict(input)) return null;
  for (const k of keys) if (typeof input[k] === "string" && input[k]) return input[k];
  return null;
};

/** An agent whose records are read: its session's source, and its part. */
export interface Agent {
  source: SessionSource;
  part: SubagentSource;
}

/** Makes the events of records and of what plugins tell, and keeps the state
 * they make. The events wait in `take`. */
export class Recorder {
  readonly now: Now = nothing();
  private events: Event[] = [];
  private readonly reads: CallReader;
  /** What agents told others lately: to know the sender of what arrives,
   * and the call that started a subagent, by its words. */
  private sent: { from: string; call: string; text: string; t: number }[] = [];
  /** The names agents gave the subagents they started, by its session. */
  private readonly named = new Map<string, string>();
  /** The plugins' calls known, by what tells each: its call here, whether a
   * transcript told it yet, and its tool and session, to know it by. */
  private readonly told = new Map<
    string,
    { call: string; own: boolean; uses: string; session: string; tool: string; t: number }
  >();
  /** The name of each call's tool as its server names it, for those that may
   * be a plugin's. */
  private readonly tools = new Map<string, string>();

  constructor(plugins: readonly Plugin[] = []) {
    this.reads = callReader([...plugins]);
  }

  /** The events since the last time it was asked. */
  take(): Event[] {
    const out = this.events;
    this.events = [];
    return out;
  }

  private tell(e: Event): void {
    apply(this.now, e);
    this.events.push(e);
  }

  // --- Agents ---------------------------------------------------------------

  static refOf = ({ source, part }: Agent): string => refOf(source.host, source.id, part.id);

  /** The agent a record is of, met at its first. */
  private actor(agent: Agent, t: number): Actor {
    const id = Recorder.refOf(agent);
    const had = this.now.actors[id];
    if (had) return had;
    const { source, part } = agent;
    const session = refOf(source.host, source.id);
    this.tell({
      is: "actor",
      actor: {
        id,
        session,
        host: labelOf(source.host),
        // Its session's, where it is known: a host may read far to tell it.
        project: this.now.actors[session]?.project ?? projectOf(source),
        name: "",
        since: t,
        last: t,
        works: null,
        rested: null,
        said: null,
        left: false,
      },
    });
    // The call that started it may have been read before it.
    if (part.id) this.started(id, this.named.get(id) ?? "");
    return this.now.actors[id];
  }

  private rename(id: string, name: string): void {
    const a = this.now.actors[id];
    if (a && name && a.name !== name) this.tell({ is: "actor", actor: { ...a, name } });
  }

  /** An agent's title, as its host gives it. */
  titled(agent: Agent, title: string | null): void {
    if (title) this.rename(Recorder.refOf(agent), line(title, NAME));
  }

  /** Names a subagent by what the call that started it says it is for. */
  private started(id: string, name: string): void {
    if (name) this.named.set(id, name);
    this.rename(id, name);
  }

  private works(a: Actor, t: number): void {
    // A record of before its rest, written after it, is not work again.
    if (a.rested && t <= a.rested.t) return;
    // Said again now and then: a thought written says nothing else.
    if (a.works !== true || a.left || t - a.last > STILL) this.tell({ is: "works", id: a.id, t });
  }

  /** Its agent goes on, or stops, without the answers of its calls. */
  private lose(a: Actor): void {
    for (const c of Object.values(this.now.calls)) if (c.actor === a.id && runs(c)) this.tell({ is: "lost", id: c.id });
  }

  rest(agent: Agent, { t, how }: Rest): void {
    if (this.before(agent, t)) return;
    const a = this.actor(agent, t);
    this.lose(a);
    this.tell({ is: "rests", id: a.id, t, how });
  }

  /** An agent's transcript was written again: what its calls became is not
   * known. */
  restart(agent: Agent): void {
    const a = this.now.actors[Recorder.refOf(agent)];
    if (a) this.lose(a);
  }

  /** Whether a record is from before its transcript was: another's, copied. */
  private before = ({ source }: Agent, t: number) => source.created !== null && t < source.created - 1;

  // --- Records --------------------------------------------------------------

  record(agent: Agent, r: SourceRecord): void {
    if (r.copied || r.t === null || this.before(agent, r.t)) return;
    switch (r.type) {
      case "message":
        return this.message(agent, r, r.t);
      case "call":
        return this.call(agent, r, r.t);
      case "result":
        return this.result(agent, r, r.t);
      default:
    }
  }

  private message(agent: Agent, r: MessageRecord, t: number): void {
    // What the host gives its agent to read says nothing of what happens.
    if (r.kind === "context" || r.kind === "summary" || r.kind === "output") return;
    let a = this.actor(agent, t);
    if (r.kind === "interruption") {
      this.lose(a);
      return this.tell({ is: "rests", id: a.id, t, how: "stopped" });
    }
    let who: Said["who"] = "self",
      from: string | null = null;
    if (r.role === "user") {
      who = r.kind === "notification" ? "host" : r.kind === "peer" || r.kind === "task" ? "agent" : "person";
      if (who === "agent") {
        const sent = this.sender(a, r.text);
        from = sent?.from ?? (agent.part.id ? a.session : null);
        if (sent) this.tell({ is: "tied", id: sent.call, to: a.id });
        if (sent && !a.name) this.started(a.id, this.now.calls[sent.call]?.detail ?? "");
      }
      // A prompt that waited for its agent reached it within its turn; any
      // other opens one, and what ran before it ended.
      if (r.kind === "human" && !r.queued) this.lose(a);
      // Named by the call that started it, or by what it is asked first.
      a = this.actor(agent, t);
      if (!a.name) this.rename(a.id, line(r.text, NAME));
    }
    const text = line(r.text);
    if (text) this.tell({ is: "said", id: a.id, said: { t, who, from, text } });
    // A command, or a shell line, may be the host's alone: its agent works
    // once it writes.
    if (r.kind !== "command" && r.kind !== "shell") this.works(a, t);
  }

  /** The call that sent what an agent was told: the last whose words it holds. */
  private sender(to: Actor, text: string) {
    return this.sent.findLast(
      (s) => s.from !== to.id && (text === s.text || (s.text.length >= TELLS && text.includes(s.text))),
    );
  }

  private call(agent: Agent, r: CallRecord, t: number): void {
    const a = this.actor(agent, t);
    const id = `${a.id}/${r.id ?? `l${r.line}`}`;
    if (this.now.calls[id]) return;
    this.works(a, t);
    const name = r.name ?? "?";
    const text = words(r.input, TOLD);
    const detail = this.reads.detailOf(name, r.input);
    const to = this.addressee(a, r.input);
    this.tell({
      is: "call",
      call: {
        id,
        actor: a.id,
        tool: this.reads.toolLabel(name),
        detail: line(detail, NAME * 2),
        t,
        end: null,
        ok: null,
        asks: waitsForUser(name, r.input),
        lost: false,
        uses: null,
        to,
      },
    });
    if (text) {
      this.sent = this.sent.filter((s) => t - s.t < SENT).slice(-100);
      this.sent.push({ from: a.id, call: id, text, t });
    }
    const own = name.split("__").at(-1)!;
    this.tools.set(id, own);
    this.meet(id, own, a.session, t);
  }

  /** The agent a call speaks to, where its arguments name one here. */
  private addressee(from: Actor, input: unknown): string | null {
    const to = words(input, TOWARDS);
    if (to === null) return null;
    const all = Object.values(this.now.actors);
    const found =
      all.find((a) => a.id === `${from.session}/agent-${to}` || a.id === `${from.session}/${to}`) ??
      all.find((a) => a.id !== from.id && (a.id.endsWith(`:${to}`) || a.name === to));
    return found?.id ?? null;
  }

  private result(agent: Agent, r: ResultRecord, t: number): void {
    const a = this.actor(agent, t);
    this.works(a, t);
    const id = `${a.id}/${r.call}`;
    const c = this.now.calls[id];
    if (r.subagent) {
      const to = refOf(agent.source.host, agent.source.id, r.subagent);
      if (c && c.to !== to) this.tell({ is: "tied", id, to });
      if (c) this.started(to, c.detail);
    }
    // One whose call was made before what was read.
    if (!c || c.end !== null) return;
    const ok = r.untold ? null : r.outcome === "ok";
    const why = ok === false ? line(failMessage(r.content)) : "";
    this.tell({ is: "answer", id, t, ok, ...(why && { why }) });
  }

  // --- Resources ------------------------------------------------------------

  /** What a plugin tells of its resources at `at`, and of the calls that use
   * them, which may be before their transcripts do. */
  resources(plugin: Plugin, told: ResourcesNow, at: number): void {
    const sessions = new Map(
      Object.values(this.now.actors).map((a) => [a.session.slice(a.session.indexOf(":") + 1), a.session]),
    );
    const listed = new Set<string>();
    for (const [type, items] of Object.entries(told))
      for (const item of items) {
        const id = `${plugin.NAME}/${type}/${item.key ?? item.name}`;
        const calls = item.calls ?? [];
        const last = calls.reduce((m: number | null, c) => Math.max(m ?? 0, c.end ?? (c.running ? at : c.t)), null);
        const here = item.sessions.flatMap((s) => sessions.get(s) ?? []);
        // One neither running nor used lately by who is here is not shown.
        if (!item.running && !(here.length && last !== null && at - last < QUIET.session)) continue;
        listed.add(id);
        const resource: Resource = {
          id,
          type: plugin.RESOURCES?.[type] ?? type,
          name: item.name,
          running: item.running,
          sessions: here,
          last,
        };
        const had = this.now.resources[id];
        if (!had || JSON.stringify(had) !== JSON.stringify(resource)) this.tell({ is: "resource", resource });
        for (const c of [...calls].sort((a, b) => a.t - b.t)) {
          const session = sessions.get(c.session);
          if (session === undefined || at - (c.end ?? at) > QUIET.session) continue;
          this.toldCall(`${id} ${c.session} ${c.tool} ${c.t}`, { ...c, session, uses: id }, at);
        }
      }
    const gone = Object.keys(this.now.resources).filter((id) => id.startsWith(`${plugin.NAME}/`) && !listed.has(id));
    if (gone.length) this.tell({ is: "gone", actors: [], calls: [], resources: gone });
  }

  /** A call a plugin tells: a transcript's, known by its session, its tool
   * and its time, else one of its own until the transcript tells it. */
  private toldCall(
    key: string,
    c: { session: string; tool: string; t: number; end?: number; running: boolean; ok?: boolean; uses: string },
    at: number,
  ): void {
    const had = this.told.get(key);
    if (!had) {
      const taken = new Set([...this.told.values()].map((x) => x.call));
      // Its transcript's, that ran then: the last made before it.
      const same = Object.values(this.now.calls)
        .filter(
          (x) =>
            !taken.has(x.id) &&
            this.tools.get(x.id) === c.tool &&
            this.now.actors[x.actor]?.session === c.session &&
            x.t <= c.t + APART &&
            c.t <= (x.end ?? at) + APART,
        )
        .sort((a, b) => b.t - a.t)[0];
      const id = same?.id ?? `${c.session}/told ${key}`;
      this.told.set(key, { call: id, own: !same, uses: c.uses, session: c.session, tool: c.tool, t: c.t });
      if (same) return this.tell({ is: "tied", id, uses: c.uses });
      this.tell({
        is: "call",
        call: {
          id,
          actor: c.session,
          tool: this.toolOf(c),
          detail: "",
          t: c.t,
          end: null,
          ok: null,
          asks: false,
          lost: false,
          uses: c.uses,
          to: null,
        },
      });
    }
    const x = this.told.get(key)!;
    const call = this.now.calls[x.call];
    if (!x.own || !call || !runs(call)) return;
    if (c.end !== undefined) this.tell({ is: "answer", id: x.call, t: c.end, ok: c.ok ?? null });
    else if (!c.running) this.tell({ is: "lost", id: x.call });
  }

  /** How a plugin's call names its tool: as the last call of that tool, of
   * whichever session, that a transcript told. */
  private toolOf(c: { tool: string }): string {
    const like = [...this.tools].findLast(([id, own]) => own === c.tool && this.now.calls[id])?.[0];
    return like === undefined ? c.tool : this.now.calls[like].tool;
  }

  /** A transcript's call, which a plugin may have told before it. */
  private meet(id: string, tool: string, session: string, t: number): void {
    let best: { call: string; own: boolean; t: number } | null = null;
    for (const x of this.told.values())
      if (x.own && x.tool === tool && x.session === session && x.t >= t - APART) if (!best || x.t < best.t) best = x;
    if (!best || !this.now.calls[best.call]) return;
    this.tell({ is: "same", id: best.call, call: id });
    best.call = id;
    best.own = false;
  }

  // --- Time -----------------------------------------------------------------

  /** What leaves as time passes, at `at`: agents quiet for long, and calls
   * past those kept, with the agents that only they kept. */
  pass(at: number): void {
    const calls = Object.values(this.now.calls);
    const open = running(this.now);
    const actors = Object.values(this.now.actors);
    // A session stays while a subagent of it does.
    const here = new Set<string>();
    for (const a of [...actors].sort((x, y) => y.id.length - x.id.length)) {
      if (a.left) continue;
      const wait = a.id === a.session ? QUIET.session : QUIET.subagent;
      const is = standing(a, open.get(a.id) ?? [], at);
      if (here.has(a.id) || !quiet(a, is, at) || at - a.last <= wait) here.add(a.id).add(a.session);
      else this.tell({ is: "left", id: a.id });
    }
    const drop = calls
      .filter((c) => !runs(c) || this.now.actors[c.actor]?.left)
      .sort((a, b) => a.t - b.t)
      .slice(0, Math.max(0, calls.length - CALLS_KEPT));
    const kept = new Set(calls.filter((c) => !drop.includes(c)).map((c) => c.actor));
    const gone = actors.filter((a) => a.left && !kept.has(a.id)).map((a) => a.id);
    if (drop.length || gone.length)
      this.tell({ is: "gone", actors: gone, calls: drop.map((c) => c.id), resources: [] });
    for (const c of drop) this.tools.delete(c.id);
    for (const id of gone) this.named.delete(id);
    for (const [key, x] of this.told) if (!this.now.calls[x.call]) if (at - x.t > QUIET.session) this.told.delete(key);
  }
}

/** How much of the end of a transcript is read as it is first followed, in
 * bytes: what its agent did last, and its title, which its host writes again
 * as it goes on. */
export const LAST = 2 << 20;

/** A transcript followed. */
interface Followed {
  agent: Agent;
  tail: Tail;
  /** Whether a record of its agent was read: one no longer known has left. */
  met: boolean;
  /** The file as it was last read. */
  as: string;
}

/** Follows the transcripts of the sessions at work: those that changed a
 * short while before, and each that changes since. */
export class Transcripts {
  private readonly open = new Map<string, Followed>();
  /** When each transcript was no longer followed, to follow it again once it
   * is written. */
  private readonly closed = new Map<string, number>();
  private found = 0;
  private readonly recorder: Recorder;

  constructor(recorder: Recorder) {
    this.recorder = recorder;
  }

  /** How many are followed. */
  get size(): number {
    return this.open.size;
  }

  /** Reads what was added since the last time, at `at`. */
  look(at: number): void {
    // Looking for sessions costs more than reading them: at most a twentieth
    // of the time goes to it.
    if (performance.now() >= this.found) {
      const from = performance.now();
      this.find(at);
      this.found = from + 20 * (performance.now() - from) - 1;
    }
    for (const [locator, x] of this.open) this.read(locator, x);
    this.recorder.pass(at);
    // One whose agent left is followed again once it is written.
    for (const [locator, { agent, met }] of this.open) {
      const a = this.recorder.now.actors[Recorder.refOf(agent)];
      if (a ? !a.left : !met && at - changed(locator) < QUIET.session) continue;
      this.open.delete(locator);
      this.closed.set(locator, at);
    }
    // One written no later than that is too old to be followed anyway.
    for (const [locator, t] of this.closed) if (at - t > SILENT.calling) this.closed.delete(locator);
  }

  /** Looks for the transcripts to follow. */
  private find(at: number): void {
    for (const source of growing()) {
      // A session's own transcript is still while a subagent works for it.
      if (at - source.updated > SUBAGENT_LOOKED) continue;
      this.follow({ source, part: { id: "", locator: source.locator, run: null } }, source.updated, at);
      for (const part of source.subagents) {
        if (this.open.has(part.locator)) continue;
        this.follow({ source, part }, changed(part.locator), at);
      }
    }
  }

  private follow(agent: Agent, updated: number, at: number): void {
    const { locator } = agent.part;
    if (this.open.has(locator) || at - updated > SILENT.calling || updated <= (this.closed.get(locator) ?? 0)) return;
    let tail: Tail | null;
    try {
      tail = tailOf(agent.source, agent.part, LAST);
    } catch {
      return; // Gone, or not readable: looked at again the next time.
    }
    if (!tail) return void this.closed.set(locator, at);
    this.closed.delete(locator);
    this.open.set(locator, { agent, tail, met: false, as: "" });
  }

  private read(locator: string, x: Followed): void {
    const { agent, tail } = x;
    try {
      const { ino, size, mtimeMs } = fs.statSync(locator),
        as = `${ino} ${size} ${mtimeMs}`;
      if (as === x.as) return;
      x.as = as;
      tail.more(
        (r) => this.recorder.record(agent, r),
        (r) => this.recorder.rest(agent, r),
      );
      this.recorder.titled(agent, tail.title());
      x.met ||= Recorder.refOf(agent) in this.recorder.now.actors;
    } catch (e) {
      // Written again, gone, or not readable: begun again where it can be.
      this.open.delete(locator);
      this.recorder.restart(agent);
      if (!(e instanceof Diverged) && (e as NodeJS.ErrnoException).code === undefined) throw e;
    }
  }
}

/** A session last written longer ago than this, in seconds, has no subagent
 * looked at: one at work for it would have ended by then. */
const SUBAGENT_LOOKED = 12 * 3600;

/** When a file last changed, in seconds since 1970; 0 for one that is gone. */
function changed(file: string): number {
  try {
    return fs.statSync(file).mtimeMs / 1000;
  } catch {
    return 0;
  }
}

/** What the plugins tell now, asked together: one that cannot tell is left
 * to the transcripts. */
export async function toldBy(plugins: readonly Plugin[]): Promise<[Plugin, ResourcesNow][]> {
  const got = await Promise.all(
    plugins.map(async (p): Promise<[Plugin, ResourcesNow][]> => {
      try {
        const now = (await p.now?.()) ?? null;
        return now ? [[p, now]] : [];
      } catch {
        return [];
      }
    }),
  );
  return got.flat();
}
