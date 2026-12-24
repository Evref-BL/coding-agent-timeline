// What changed in the tools an agent can call: a host tells it of its tools
// again and again, whole or in part, and only some of what it tells is news.
import type { ToolsRecord, ToolsTold } from "./sources.ts";
import { oneLine } from "./text.ts";

/** What a change of an agent's tools is: tools taken away; tools given back
 * after that; tools it had not been told of, after its first ones; a server
 * the host did not reach; and a server's instructions taken away, or given
 * after the first ones. */
export const TOOL_KINDS = ["tools-lost", "tools-back", "tools-new", "server-failed", "instructions"] as const;
export type ToolKind = (typeof TOOL_KINDS)[number];

/** A change that a record tells: what it is, and the tools it is of, or the
 * servers. */
export interface ToolChange {
  kind: ToolKind;
  /** The tools by their names; of `server-failed` and `instructions`, each
   * server with what is said of it. */
  names: string[];
}

/** What an agent was told of its tools so far, record after record. What a
 * list told again leaves out is not taken away: the host says what it takes
 * away. */
class ToolState {
  private present = new Set<string>();
  private gone = new Set<string>();
  private instructed = new Set<string>();
  private uninstructed = new Set<string>();
  private failing = new Map<string, string>();

  /** Whether it was told of any tool, there or gone. */
  private get told(): boolean {
    return this.present.size + this.gone.size > 0;
  }

  private get instructedOnce(): boolean {
    return this.instructed.size + this.uninstructed.size > 0;
  }

  /** All it was told so far, in one: what another state takes to be the
   * same; null for nothing. */
  soFar(): ToolsTold | null {
    if (!this.told && !this.instructedOnce && !this.failing.size) return null;
    return {
      added: [...this.present],
      removed: [...this.gone],
      instructed: [...this.instructed],
      uninstructed: [...this.uninstructed],
      failed: [...this.failing].map(([server, reason]) => ({ server, reason: reason || null })),
    };
  }

  /** What a record changes. */
  take(r: ToolsTold): ToolChange[] {
    const removed = [...new Set(r.removed)].filter((n) => !this.gone.has(n));
    const added = [...new Set(r.added)].filter((n) => !r.removed.includes(n));
    const back = added.filter((n) => this.gone.has(n));
    const fresh = this.told ? added.filter((n) => !this.gone.has(n) && !this.present.has(n)) : [];
    for (const n of removed) {
      this.present.delete(n);
      this.gone.add(n);
    }
    for (const n of added) {
      this.present.add(n);
      this.gone.delete(n);
    }

    // A server that fails again the same way is no news.
    const failed = r.failed
      .map((f) => ({ server: f.server, reason: oneLine(f.reason ?? "") }))
      .filter((f) => this.failing.get(f.server) !== f.reason);
    for (const f of failed) this.failing.set(f.server, f.reason);

    const taken = r.uninstructed.filter((s) => this.instructed.has(s) || !this.instructedOnce);
    const given = this.instructedOnce ? r.instructed.filter((s) => !this.instructed.has(s)) : [];
    for (const s of r.uninstructed) {
      this.instructed.delete(s);
      this.uninstructed.add(s);
    }
    for (const s of r.instructed) {
      this.instructed.add(s);
      this.uninstructed.delete(s);
    }

    const changes: ToolChange[] = [
      { kind: "tools-lost", names: removed },
      { kind: "tools-back", names: back },
      { kind: "tools-new", names: fresh },
      { kind: "server-failed", names: failed.map((f) => (f.reason ? `${f.server}: ${f.reason}` : f.server)) },
      {
        kind: "instructions",
        names: [...taken.map((s) => `${s} taken away`), ...given.map((s) => `${s} given`)],
      },
    ];
    return changes.filter((c) => c.names.length);
  }
}

/** A record that tells an agent of its tools, with the session whose
 * transcript holds it. */
export interface ToldOf {
  record: ToolsRecord;
  holder: string;
}

/** What each agent of some sessions was told of its tools, whichever of a
 * session's transcripts holds it: a session that goes on in another home is
 * one, and a fork's copies are what it was told before. A record written
 * again counts once. Take each record as it is read, then ask. */
export class ToolHistory {
  private readonly agents = new Map<string, { holder: string; records: ToolsRecord[]; ids: Set<string> }>();
  private readonly holderOf: ReadonlyMap<string, string>;

  /** `holderOf` says which session a transcript is of. */
  constructor(holderOf: ReadonlyMap<string, string>) {
    this.holderOf = holderOf;
  }

  take(r: ToolsRecord): void {
    const holder = this.holderOf.get(r.locator) ?? r.session,
      key = `${holder}\0${r.agent}`;
    let agent = this.agents.get(key);
    if (!agent) this.agents.set(key, (agent = { holder, records: [], ids: new Set() }));
    if (r.id !== null) {
      const id = `${r.session}\0${r.id}`;
      if (agent.ids.has(id)) return;
      agent.ids.add(id);
    }
    agent.records.push(r);
  }

  /** Each record, with what it changes. */
  *changes(): Generator<ToldOf & { changes: ToolChange[] }> {
    for (const { state, ...told } of this.inOrder()) yield { ...told, changes: state.take(told.record) };
  }

  /** Of each agent, the first record that `wanted` keeps, with what it was
   * told before it, where that is something. */
  *before(wanted: (told: ToldOf) => boolean): Generator<ToldOf & { before: ToolsTold }> {
    const done = new Set<ToolState>();
    for (const { state, ...told } of this.inOrder()) {
      if (!done.has(state) && wanted(told)) {
        done.add(state);
        const before = state.soFar();
        if (before) yield { ...told, before };
      }
      state.take(told.record);
    }
  }

  /** Each agent's records in the order of time, since its transcripts are
   * read one after the other, with its state before each. */
  private *inOrder(): Generator<ToldOf & { state: ToolState }> {
    for (const { holder, records } of this.agents.values()) {
      const state = new ToolState();
      let last = -Infinity;
      // One with no time comes where it was written.
      const timed = records.map((record) => ({ record, t: (last = record.t ?? last) }));
      timed.sort((a, b) => (a.t < b.t ? -1 : a.t > b.t ? 1 : 0));
      for (const { record } of timed) {
        if (record.before && !state.soFar()) state.take(record.before);
        yield { record, holder, state };
      }
    }
  }
}

/** The server of a tool, by its name as calls name it; null for one of the
 * host's own. */
const serverOf = (tool: string) => /^mcp__(.+?)__./.exec(tool)?.[1] ?? null;

// How many tools, or servers, a change names, and how long what is said of
// one is at most.
const NAMED = 4,
  SAID = 160;

/** What a change is of, in a few words: the tools of a server that has
 * several of them together, as `mcp__scales__* (7)`; the others by name. */
export function changeWords({ kind, names }: ToolChange): string {
  let words = names;
  if (kind !== "server-failed" && kind !== "instructions") {
    const by = new Map<string, string[]>();
    for (const n of names) {
      const server = serverOf(n);
      const key = server === null ? n : `mcp__${server}__*`;
      by.set(key, [...(by.get(key) ?? []), n]);
    }
    words = [...by]
      .sort(([, a], [, b]) => b.length - a.length)
      .map(([key, of]) => (of.length === 1 ? of[0] : `${key} (${of.length})`));
  }
  const shown = words.slice(0, NAMED).map((w) => (w.length > SAID ? `${w.slice(0, SAID - 1)}…` : w));
  return shown.join(", ") + (words.length > NAMED ? ` and ${words.length - NAMED} more` : "");
}

/** Tools by name, those of a server together, as `mcp__scales__{save, weigh}`. */
function named(tools: readonly string[]): string {
  const by = new Map<string, string[]>();
  for (const n of tools) {
    const server = serverOf(n);
    const key = server === null ? "" : `mcp__${server}__`;
    by.set(key, [...(by.get(key) ?? []), n.slice(key.length)]);
  }
  return [...by]
    .map(([key, of]) =>
      key === "" || of.length === 1 ? of.map((n) => key + n).join(", ") : `${key}{${of.join(", ")}}`,
    )
    .join(", ");
}

/** What a record tells an agent of its tools, in words, each list whole. */
export function toolsText(r: ToolsRecord): string {
  const tools = (l: readonly string[]) => `${l.length} ${l.length === 1 ? "tool" : "tools"}: ${named(l)}.`;
  const failed = r.failed.map((f) => f.server + (f.reason ? ` (${f.reason})` : ""));
  return [
    r.removed.length && `Took away ${tools(r.removed)}`,
    failed.length && `Did not reach ${failed.join(", ")}.`,
    r.added.length && `Told of ${tools(r.added)}`,
    r.uninstructed.length && `Took away the instructions of ${r.uninstructed.join(", ")}.`,
    r.instructed.length && `Gave the instructions of ${r.instructed.join(", ")}.`,
  ]
    .filter(Boolean)
    .join(" ");
}
