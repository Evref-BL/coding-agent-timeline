// What happens now, as data: the agents at work, the calls they run, what was
// said last and the resources in use, with each change as an event. The state
// is what its events make, whoever applies them: the server that follows the
// transcripts (present.ts) and the live page, which is sent the state once and
// its events after, hold the same. Times are in seconds since 1970, and what a
// host does not tell is null: not known, never guessed.
//
// The page runs this too: it imports nothing.

/** An agent: a session's own, or a subagent of it. */
export interface Actor {
  /** Its reference: host:session, then /agent for a subagent. */
  id: string;
  /** Its session's reference, its own for a session's agent. */
  session: string;
  /** Its host's name, as a person reads it. */
  host: string;
  project: string;
  /** Its session's title, or the task a subagent was given, cut short. */
  name: string;
  /** When its first record read, and its last, were written. */
  since: number;
  last: number;
  /** Whether it works: its turn goes on. Null where no record read tells. */
  works: boolean | null;
  /** When its work last ended, and how; null while it works. */
  rested: { t: number; how: "done" | "stopped" } | null;
  said: Said | null;
  /** Whether it left the picture, at rest for a while: it is kept for the
   * calls listed that it made. */
  left: boolean;
}

/** What was said last, by an agent or to it. */
export interface Said {
  t: number;
  /** Whose words: the person's, the agent's own, another agent's, or the
   * host's, as a notification that work it ran is done. */
  who: "person" | "self" | "agent" | "host";
  /** The agent whose words they are, where another's and known. */
  from: string | null;
  /** Its start, on one line. */
  text: string;
}

export interface Call {
  /** Its agent's reference and its own id; or, of a call a plugin told
   * before its transcript did, an id made for it. */
  id: string;
  actor: string;
  /** Its tool, as the timeline names it, and what it acts on. */
  tool: string;
  detail: string;
  /** The name in the transcript, even if the tool passed the call on. */
  name?: string;
  /** The resource named in the arguments. Only a plugin can confirm use. */
  target?: string;
  t: number;
  /** When it was answered: null while it runs, and where that is not known. */
  end: number | null;
  /** Whether it succeeded: null while it runs, and where that is not known. */
  ok: boolean | null;
  /** Why it failed, on one line. */
  why?: string;
  /** Whether it waits for the person: a question, a plan to approve. */
  asks: boolean;
  /** Its agent went on or stopped without its answer: how it ended, and
   * when, is not known. */
  lost: boolean;
  /** The resource it uses, and the agent it starts or speaks to, by id. */
  uses: string | null;
  to: string | null;
}

/** A resource of a plugin's, such as a database or an image. */
export interface Resource {
  id: string;
  /** What one of its type is called. */
  type: string;
  name: string;
  running: boolean;
  /** The agents' sessions that used it, by reference. */
  sessions: string[];
  /** When a call last used it; null where none is known. */
  last: number | null;
}

export type Event =
  /** An agent appears, or its name or project changes. */
  | { is: "actor"; actor: Actor }
  | { is: "works"; id: string; t: number }
  | { is: "rests"; id: string; t: number; how: "done" | "stopped" }
  | { is: "said"; id: string; said: Said }
  | { is: "call"; call: Call }
  | { is: "answer"; id: string; t: number; ok: boolean | null; why?: string }
  /** A call's agent went on, or stopped, without its answer. */
  | { is: "lost"; id: string }
  /** What a call uses, or whom it speaks to, known after it. */
  | { is: "tied"; id: string; uses?: string; to?: string }
  /** A call told by a plugin is this one of a transcript's, which takes its place. */
  | { is: "same"; id: string; call: string }
  | { is: "resource"; resource: Resource }
  /** An agent leaves the picture. */
  | { is: "left"; id: string }
  /** What is no longer kept. */
  | { is: "gone"; actors: string[]; calls: string[]; resources: string[] };

export interface Now {
  actors: Record<string, Actor>;
  calls: Record<string, Call>;
  resources: Record<string, Resource>;
}

/** What the live page is told: the state as it opens, what changed since the last
 * word, or neither, to say the server is there. */
export interface Word {
  /** The server's time, in seconds since 1970. */
  at: number;
  /** The state, and the hosts it follows. */
  now?: Now;
  hosts?: string[];
  events?: Event[];
}

export const nothing = (): Now => ({ actors: {}, calls: {}, resources: {} });

/** Changes the state by an event. One about what is not kept changes nothing. */
export function apply(now: Now, e: Event): void {
  switch (e.is) {
    case "actor":
      now.actors[e.actor.id] = { ...e.actor };
      return;
    case "works": {
      const a = now.actors[e.id];
      if (!a) return;
      a.works = true;
      a.rested = null;
      a.left = false;
      a.last = Math.max(a.last, e.t);
      return;
    }
    case "rests": {
      const a = now.actors[e.id];
      if (!a) return;
      a.works = false;
      a.rested = { t: e.t, how: e.how };
      a.last = Math.max(a.last, e.t);
      return;
    }
    case "said": {
      const a = now.actors[e.id];
      if (!a) return;
      a.said = e.said;
      a.last = Math.max(a.last, e.said.t);
      return;
    }
    case "call": {
      now.calls[e.call.id] = { ...e.call };
      const a = now.actors[e.call.actor];
      if (a) a.last = Math.max(a.last, e.call.t);
      return;
    }
    case "answer": {
      const c = now.calls[e.id];
      if (!c) return;
      c.end = e.t;
      c.ok = e.ok;
      c.lost = false;
      if (e.why) c.why = e.why;
      const a = now.actors[c.actor];
      if (a) a.last = Math.max(a.last, e.t);
      return;
    }
    case "lost": {
      const c = now.calls[e.id];
      if (c) c.lost = true;
      return;
    }
    case "tied": {
      const c = now.calls[e.id];
      if (!c) return;
      if (e.uses !== undefined) c.uses = e.uses;
      if (e.to !== undefined) c.to = e.to;
      return;
    }
    case "same": {
      const [told, call] = [now.calls[e.id], now.calls[e.call]];
      if (told && call) call.uses = told.uses;
      delete now.calls[e.id];
      return;
    }
    case "resource":
      now.resources[e.resource.id] = { ...e.resource };
      return;
    case "left": {
      const a = now.actors[e.id];
      if (a) a.left = true;
      return;
    }
    case "gone":
      for (const id of e.actors) delete now.actors[id];
      for (const id of e.calls) delete now.calls[id];
      for (const id of e.resources) delete now.resources[id];
  }
}

/** Whether a call runs: not answered, and its answer still to come. */
export const runs = (c: Call): boolean => c.end === null && !c.lost;

/** The calls that run, by their agent, the last made last. */
export function running(now: Now): Map<string, Call[]> {
  const out = new Map<string, Call[]>();
  for (const c of Object.values(now.calls)) if (runs(c)) out.set(c.actor, [...(out.get(c.actor) ?? []), c]);
  for (const list of out.values()) list.sort((a, b) => a.t - b.t);
  return out;
}

/** After how long without a word, in seconds, it is not known whether an
 * agent still works: a model may think for minutes, and a call may run for
 * longer, and writes nothing. Nor, after a day, whether one that asked the
 * person still waits. */
export const SILENT = { thinking: 10 * 60, calling: 60 * 60, asking: 24 * 3600 };

/** For how long an agent may write nothing before that says it no longer
 * does what it did, given the calls it runs. */
const silence = (calls: readonly Call[]): number =>
  calls.some((c) => c.asks) ? SILENT.asking : calls.length ? SILENT.calling : SILENT.thinking;

/** What an agent does: it works, waits for the person's answer, or rests; or
 * that is not known, as of one whose host was stopped, which writes nothing. */
export type Standing = "works" | "asks" | "rests" | "unknown";

export function standing(a: Actor, calls: readonly Call[], at: number): Standing {
  if (a.works === false) return "rests";
  if (at - a.last > silence(calls)) return "unknown";
  if (calls.some((c) => c.asks)) return "asks";
  return a.works === null ? "unknown" : "works";
}

/** For how long, in seconds, an agent has been at rest, or not known to work;
 * 0 for one that works or asks. */
export function idle(a: Actor, calls: readonly Call[], at: number): number {
  const is = standing(a, calls, at);
  if (is === "works" || is === "asks") return 0;
  // One whose silence says that it is not known was taken to work until then.
  return at - a.last - (is === "unknown" && a.works ? silence(calls) : 0);
}

/** After how long idle, in seconds, an agent steps back, and leaves. */
export const QUIET = { back: 60, session: 20 * 60, subagent: 2 * 60 };
