// What happens now, read from the transcripts as they grow and from what the
// plugins tell: Recorder makes the events of now.ts from records, and
// Transcripts follows the sessions at work, reading only what was added to
// each. It is for a page someone looks at: it starts from the end of what is
// written, and keeps no more than such a page shows.

import fs from "node:fs";
import { callReader, waitsForUser } from "./calls.ts";
import type { CallReader } from "./calls.ts";
import { growing, labelOf, readerOf, refOf, tailOf } from "./discovery.ts";
import { failMessage, failures } from "./failures.ts";
import type { Rest, Tail } from "./follow.ts";
import { Diverged } from "./follow.ts";
import { QUIET, SILENT, apply, idle, nothing, running, runs, standing } from "./now.ts";
import type { Actor, Call, Event, Now, Resource, Said } from "./now.ts";
import type {
  CallRecord,
  MessageRecord,
  ResultRecord,
  SessionSource,
  SourceRecord,
  SubagentSource,
} from "./sources.ts";
import { secretsRedactor } from "./redact.ts";
import { copiesOf, locatorsOf } from "./sources.ts";
import { projectLabel } from "./transcripts.ts";
import { brief, cut, isDict, oneLine } from "./text.ts";
import type { Plugin, ResourceCall, ResourcesNow } from "./types.ts";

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

/** When a call a plugin tells last used its resource, at `at`: one that no
 * longer runs, and whose end is not known, as it was made. */
const usedAt = (c: ResourceCall, at: number): number => c.end ?? (c.running ? at : c.t);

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

/** A server may report the tool the host called or the one it passed the
 * call to. Each plugin also tells which resource the arguments name. */
interface Asks {
  hostTool: string;
  tool: string;
  names: Map<string, string | null>;
}

/** A call a plugin tells. */
interface Told {
  plugin: string;
  /** Its session's reference, and the resource it uses, by name and by id. */
  session: string;
  name: string;
  key: string | undefined;
  uses: string;
  is: ResourceCall;
  /** The transcript's call it was found to be; null until then. */
  call: string | null;
  /** The call shown for it while no transcript's may be it; null for none. */
  row: string | null;
}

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
  /** The calls the plugins tell now, by what tells each apart. */
  private readonly told = new Map<string, Told>();
  /** What each call kept asks, for those that may be a plugin's. */
  private readonly asks = new Map<string, Asks>();
  /** The plugins that tell of their resources now. */
  private readonly plugins: readonly Plugin[];
  private readonly redact = secretsRedactor();
  private readonly failReason: (name: string | null, text: string) => string | null;

  constructor(plugins: readonly Plugin[] = []) {
    this.reads = callReader([...plugins]);
    this.plugins = plugins.filter((p) => "now" in p);
    this.failReason = failures([...plugins]).failReason;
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
    const tool = this.reads.toolOf(name, r.input);
    const names: Asks["names"] = new Map();
    for (const p of this.plugins) {
      const resource = p.resourceOf ? p.resourceOf(name, r.input) : null;
      if (resource !== undefined) names.set(p.NAME, resource);
    }
    const target = names.size === 1 ? names.values().next().value : null;
    const text = words(r.input, TOLD);
    const detail = this.reads.detailOf(name, r.input);
    const to = this.addressee(a, r.input);
    this.tell({
      is: "call",
      call: {
        id,
        actor: a.id,
        tool: this.reads.toolLabel(tool),
        ...(r.name && { name: r.name }),
        ...(target && { target: line(target, NAME) }),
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
    this.asks.set(id, { hostTool: name.split("__").at(-1)!, tool: tool.split("__").at(-1)!, names });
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
    const why =
      ok === false ? line(failMessage(r.content, this.redact, (text) => this.failReason(r.tool ?? null, text))) : "";
    this.tell({ is: "answer", id, t, ok, ...(why && { why }) });
  }

  // --- Resources ------------------------------------------------------------

  /** What a plugin tells of its resources at `at`, and of the calls that use
   * them, which may be before their transcripts do. */
  resources(plugin: Plugin, told: ResourcesNow, at: number): void {
    const sessions = new Map(
      Object.values(this.now.actors).map((a) => [a.session.slice(a.session.indexOf(":") + 1), a.session]),
    );
    const listed = new Set<string>(),
      calls = new Set<string>();
    for (const [type, items] of Object.entries(told))
      for (const item of items) {
        const id = `${plugin.NAME}/${type}/${item.key ?? item.name}`;
        const last = (item.calls ?? []).reduce((m: number | null, c) => Math.max(m ?? 0, usedAt(c, at)), null);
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
        for (const is of item.calls ?? []) {
          const session = sessions.get(is.session);
          if (session === undefined || at - usedAt(is, at) > QUIET.session) continue;
          let key = `${id} ${is.session} ${is.tool} ${is.t}`;
          // Two may be made at once.
          while (calls.has(key)) key += "+";
          calls.add(key);
          const x = this.told.get(key);
          if (x) x.is = is;
          else
            this.told.set(key, {
              plugin: plugin.NAME,
              session,
              name: item.name,
              key: item.key,
              uses: id,
              is,
              call: null,
              row: null,
            });
        }
      }
    for (const [key, x] of this.told)
      if (x.plugin === plugin.NAME && !calls.has(key)) {
        // How one no longer told ended is not known.
        this.end(x);
        this.told.delete(key);
      }
    this.settle(at);
    this.forget(plugin, listed);
  }

  /** A plugin has not told for a while: what its resources do is not known. */
  untold(plugin: Plugin): void {
    for (const x of this.told.values())
      if (x.plugin === plugin.NAME) {
        x.is = { ...x.is, running: false };
        this.end(x);
      }
    this.forget(plugin, new Set());
  }

  private forget(plugin: Plugin, listed: ReadonlySet<string>): void {
    const gone = Object.keys(this.now.resources).filter((id) => id.startsWith(`${plugin.NAME}/`) && !listed.has(id));
    if (gone.length) this.tell({ is: "gone", actors: [], calls: [], resources: gone });
  }

  /** The call shown for one a plugin told no longer runs, as far as is known. */
  private end({ row }: Told): void {
    const c = row === null ? undefined : this.now.calls[row];
    if (c && runs(c)) this.tell({ is: "lost", id: c.id });
  }

  /** Finds which of the transcripts' calls each call that the plugins told
   * is. Where two may be it and would use two resources, it is left not
   * known, until more is told. One that no transcript told yet is shown by
   * itself. */
  private settle(at: number): void {
    const open = [...this.told].filter(([, x]) => x.call === null).sort(([, x], [, y]) => x.is.t - y.is.t);
    if (!open.length) return;
    const taken = new Set([...this.told.values()].map((x) => x.call));
    const free = Object.values(this.now.calls)
      .filter((c) => !taken.has(c.id) && c.uses === null && this.asks.has(c.id))
      .sort((a, b) => a.t - b.t);
    // Those that name their resource, then those that do not.
    for (const named of [true, false])
      for (const [, x] of open) {
        if (x.call !== null) continue;
        const how = named ? "named" : "unnamed",
          may = free.filter((c) => c.uses === null && this.mayBe(x, c, at) === how);
        if (!may.length) continue;
        const like = open.filter(([, y]) => y.call === null && may.some((c) => this.mayBe(y, c, at) === how));
        // Another call may use another resource: one told, or one still to be.
        if (like.some(([, y]) => y.uses !== x.uses) || (!named && like.length < may.length)) continue;
        // Prefer a call by its host name. When several tools forwarded
        // the same call, leave each for a report by its own name if one
        // is waiting.
        const hostTool = (c: Call) => this.asks.get(c.id)!.hostTool;
        const direct = may.find((c) => hostTool(c) === x.is.tool);
        const match = direct ?? may.find((c) => !like.some(([, y]) => y.is.tool === hostTool(c)));
        this.found(x, match ?? may[0]);
      }
    for (const [key, x] of open) if (x.call === null) this.show(key, x, free, at);
  }

  /** Whether a transcript's call may be the one a plugin told: of its session
   * and its tool, it ran then. It names the resource, or none; one that
   * names another is not it. */
  private mayBe(x: Told, c: Call, at: number): "named" | "unnamed" | null {
    const { hostTool, tool, names } = this.asks.get(c.id)!;
    if ((tool !== x.is.tool && hostTool !== x.is.tool) || this.now.actors[c.actor]?.session !== x.session) return null;
    if (c.t > x.is.t + APART || x.is.t > (c.end ?? at) + APART) return null;
    const name = names.get(x.plugin);
    if (name === undefined) return null;
    return name === null ? "unnamed" : name === x.name || name === x.key ? "named" : null;
  }

  private found(x: Told, c: Call): void {
    // Its own row may have gone, past those kept.
    if (x.row !== null && this.now.calls[x.row]) this.tell({ is: "same", id: x.row, call: c.id });
    else this.tell({ is: "tied", id: c.id, uses: x.uses });
    x.call = c.id;
    x.row = null;
  }

  /** Shows a call a plugin told by itself, unless a transcript's in sight
   * may be it: it is listed once. */
  private show(key: string, x: Told, free: readonly Call[], at: number): void {
    const { is } = x,
      row = x.row === null ? undefined : this.now.calls[x.row];
    if (free.some((c) => c.uses === null && this.mayBe(x, c, at))) {
      if (row) this.tell({ is: "gone", actors: [], calls: [row.id], resources: [] });
      x.row = null;
      return;
    }
    // One that goes on after its plugin was silent runs again.
    if (x.row === null || (row?.lost && is.running)) {
      x.row = `${x.session}/told ${key}`;
      this.tell({
        is: "call",
        call: {
          id: x.row,
          actor: x.session,
          tool: this.toolOf(is),
          detail: "",
          t: is.t,
          end: null,
          ok: null,
          asks: false,
          lost: false,
          uses: x.uses,
          to: null,
        },
      });
    }
    const c = this.now.calls[x.row];
    if (!c || c.end !== null) return;
    if (is.end !== undefined) this.tell({ is: "answer", id: c.id, t: is.end, ok: is.ok ?? null });
    else if (!is.running) this.end(x);
  }

  /** How a plugin's call names its tool: as the last call of that tool, of
   * whichever session, that a transcript told. */
  private toolOf({ tool }: ResourceCall): string {
    const like = [...this.asks].findLast(([id, x]) => x.tool === tool && this.now.calls[id])?.[0];
    return like === undefined ? tool : this.now.calls[like].tool;
  }

  // --- Time -----------------------------------------------------------------

  /** What leaves as time passes, at `at`: agents quiet for long, and calls
   * past those kept, with the agents that only they kept. */
  pass(at: number): void {
    this.settle(at);
    const calls = Object.values(this.now.calls);
    const open = running(this.now);
    const actors = Object.values(this.now.actors);
    // A session stays while a subagent of it does.
    const here = new Set<string>();
    for (const a of [...actors].sort((x, y) => y.id.length - x.id.length)) {
      if (a.left) continue;
      const wait = a.id === a.session ? QUIET.session : QUIET.subagent;
      if (here.has(a.id) || idle(a, open.get(a.id) ?? [], at) <= wait) here.add(a.id).add(a.session);
      else {
        // What it still ran is no longer followed.
        this.lose(a);
        this.tell({ is: "left", id: a.id });
      }
    }
    const drop = calls
      .filter((c) => !runs(c) || this.now.actors[c.actor]?.left)
      .sort((a, b) => a.t - b.t)
      .slice(0, Math.max(0, calls.length - CALLS_KEPT));
    const kept = new Set(calls.filter((c) => !drop.includes(c)).map((c) => c.actor));
    const gone = actors.filter((a) => a.left && !kept.has(a.id)).map((a) => a.id);
    if (drop.length || gone.length)
      this.tell({ is: "gone", actors: gone, calls: drop.map((c) => c.id), resources: [] });
    for (const c of drop) this.asks.delete(c.id);
    for (const id of gone) this.named.delete(id);
  }
}

/** How much of the end of a transcript is read as it is first followed, in
 * bytes: what its agent did last, and its title, which its host writes again
 * as it goes on. */
export const LAST = 2 << 20;

/** How much of the end of one is read to know whether it asks the person, in
 * bytes: a question is the last its agent wrote. */
const ASKED = 256 << 10;
/** For how long after its last record an agent at work may be in the picture:
 * then its silence says that it is not known, and it leaves. */
const SEEN = SILENT.calling + QUIET.session;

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
    for (const [locator, t] of this.closed) if (at - t > SILENT.asking) this.closed.delete(locator);
  }

  /** Looks for the transcripts to follow. */
  private find(at: number): void {
    for (const found of growing()) {
      if (at - found.updated > SILENT.asking) continue;
      const source = this.latest(found);
      // A session's own transcript is still while a subagent works for it. It
      // is read before theirs: its calls say what each was started for.
      const parts = at - source.updated > SUBAGENT_LOOKED ? [] : source.subagents,
        written = parts.map((part) => changed(part.locator));
      const own = { id: "", locator: source.locator, run: null };
      this.follow({ source, part: own }, Math.max(source.updated, ...written), at);
      parts.forEach((part, i) => this.follow({ source, part }, written[i], at));
    }
  }

  /** The transcript a session goes on in, of its copies: the last written.
   * Those of the others are left. It began with the first of them: a copy
   * is made after records it holds. */
  private latest(source: SessionSource): SessionSource {
    const copies = copiesOf(source);
    if (copies.length === 1) return source;
    const last = copies.reduce((a, b) => (b.updated > a.updated ? b : a));
    for (const c of copies) if (c !== last) for (const locator of locatorsOf(c)) this.open.delete(locator);
    return { ...last, created: source.created };
  }

  private follow(agent: Agent, updated: number, at: number): void {
    const { source, part } = agent,
      { locator } = part;
    if (this.open.has(locator) || at - updated > SILENT.asking || updated <= (this.closed.get(locator) ?? 0)) return;
    let tail: Tail | null;
    try {
      tail = at - updated > SEEN && !asksNow(agent, at) ? null : tailOf(source, part, LAST);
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

/** Whether an agent that wrote nothing for long waits for the person's answer. */
function asksNow(agent: Agent, at: number): boolean {
  const alone = new Recorder(),
    tail = tailOf(agent.source, agent.part, ASKED);
  tail?.more(
    (r) => alone.record(agent, r),
    (r) => alone.rest(agent, r),
  );
  const id = Recorder.refOf(agent),
    a = alone.now.actors[id];
  return a !== undefined && standing(a, running(alone.now).get(id) ?? [], at) === "asks";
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

/** After how long without an answer, in seconds, what a plugin told is no
 * longer known. */
const UNTOLD = 10;

/** Asks the plugins what their resources do now, each by itself: one that is
 * slow, or never answers, holds up neither the transcripts nor the others. */
export class Asking {
  private readonly recorder: Recorder;
  private readonly each: { plugin: Plugin; asked: boolean; heard: number | null }[];

  constructor(recorder: Recorder, plugins: readonly Plugin[]) {
    this.recorder = recorder;
    this.each = plugins.filter((p) => "now" in p).map((plugin) => ({ plugin, asked: false, heard: null }));
  }

  /** Asks each that answered since it was last asked, `now` giving the time;
   * `told` hears of each answer once the recorder has it. The promise is kept
   * once those asked have answered, or could not. */
  async ask(now: () => number, told: () => void): Promise<void> {
    const asked = this.each.map(async (x) => {
      if (x.heard !== null && now() - x.heard > UNTOLD) {
        x.heard = null;
        this.recorder.untold(x.plugin);
      }
      if (x.asked) return;
      x.asked = true;
      const resources = await this.hear(x.plugin);
      x.asked = false;
      if (!resources) return;
      x.heard = now();
      this.recorder.resources(x.plugin, resources, x.heard);
      told();
    });
    await Promise.all(asked);
  }

  /** What a plugin tells; null where it cannot, which leaves its calls to the
   * transcripts. */
  private async hear(plugin: Plugin): Promise<ResourcesNow | null> {
    try {
      return (await plugin.now?.()) ?? null;
    } catch {
      return null;
    }
  }
}
