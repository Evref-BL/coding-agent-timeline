// What the live page knows: the state the server sent and its changes, by the
// same rules as the server's (lib/now.ts), and the messages those changes
// say were sent, which the picture shows going. It keeps a stream open to the
// server, and opens another by itself once the server, the network or the
// machine is back.
import { computed, signal } from "@preact/signals";
import { QUIET, apply, idle, nothing, running, standing } from "../lib/now.ts";
import type { Actor, Call, Event, Now, Standing, Word } from "../lib/now.ts";

const keyOf = () => new URLSearchParams(location.hash.slice(1)).get("key") ?? "";
export const key = keyOf();

/** The state, which its events change in place: held in a new object after,
 * which tells who reads it. */
const held = signal<{ now: Now }>({ now: nothing() });
/** The hosts whose sessions the server follows. */
export const hosts = signal<readonly string[]>([]);
/** The server's time, in seconds since 1970, to the second. */
export const clock = signal(Date.now() / 1000);
/** How far the server's clock is from this one's, in seconds. */
let ahead = 0;

/** How the page stands with its server: opening, open, trying again since a
 * while, or refused, its key being another server's. */
export const link = signal<"opening" | "open" | "lost" | "refused">("opening");

/** What a session or a resource alone is shown for, by its id; null for all. */
export const only = signal<string | null>(new URLSearchParams(location.hash.slice(1)).get("only"));

export function show(id: string | null): void {
  only.value = id;
  const hash = new URLSearchParams({ key, ...(id !== null && { only: id }) });
  history.replaceState(null, "", `#${hash}`);
}

// The address of another run, pasted where this page shows, loads nothing by
// itself; nor does one that names a session alone.
addEventListener("hashchange", () => {
  if (keyOf() !== key) location.reload();
  else only.value = new URLSearchParams(location.hash.slice(1)).get("only");
});

// --- What the picture and the table show --------------------------------------

export interface Shown {
  actor: Actor;
  is: Standing;
  quiet: boolean;
  /** The calls it runs, the last made last. */
  calls: Call[];
}

/** The agents in the picture, by id: those that have not left. */
export const actors = computed((): Map<string, Shown> => {
  const { now } = held.value,
    at = clock.value,
    open = running(now);
  return new Map(
    Object.values(now.actors)
      .filter((a) => !a.left)
      .sort((a, b) => a.since - b.since || (a.id < b.id ? -1 : 1))
      .map((actor) => {
        const calls = open.get(actor.id) ?? [],
          is = standing(actor, calls, at);
        return [actor.id, { actor, is, quiet: idle(actor, calls, at) > QUIET.back, calls }];
      }),
  );
});

/** The calls listed, the last made first. */
export const calls = computed((): Call[] => Object.values(held.value.now.calls).sort((a, b) => b.t - a.t));

export const resources = computed(() =>
  Object.values(held.value.now.resources).sort((a, b) => (a.name + a.id < b.name + b.id ? -1 : 1)),
);

/** What the resources are called, by id: those of one name, as two projects
 * may have, with a project that uses each. */
export const names = computed((): Map<string, string> => {
  const count = new Map<string, number>();
  for (const { name } of resources.value) count.set(name, (count.get(name) ?? 0) + 1);
  return new Map(
    resources.value.map((r) => {
      const project = count.get(r.name)! > 1 && r.sessions.map((s) => actorOf(s)?.project).find(Boolean);
      return [r.id, project ? `${r.name} (${project})` : r.name];
    }),
  );
});

/** An agent, whether or not it left. */
export const actorOf = (id: string): Actor | undefined => held.value.now.actors[id];

// --- The messages ------------------------------------------------------------

/** The person, as an end of a message. */
export const PERSON = "you";

/** A message on its way, from one part of the picture to another. */
export interface Message {
  n: number;
  from: string;
  to: string;
  what: "prompt" | "call" | "answer" | "failure" | "word";
  /** What it is, in a word or two. */
  label: string;
}

/** The messages that go now: the picture takes each off as it arrives. */
export const messages = signal<readonly Message[]>([]);
let count = 0;
/** One older than this as it comes, in seconds, is not shown going. */
const FRESH = 15;
/** The most that go at once: more would hide the picture. */
const MOST = 24;

export const arrived = (m: Message): void => {
  messages.value = messages.value.filter((x) => x !== m);
};

function send(out: Message[], t: number, m: Omit<Message, "n">): void {
  if (clock.value - t < FRESH && m.from !== m.to) out.push({ n: ++count, ...m });
}

/** The calls whose answer a plugin told, and showed, before the transcript
 * writes it: it goes once. */
const answered = new Set<string>();

/** The messages an event says were sent, `now` being the state before it. */
function sent(now: Now, e: Event, out: Message[]): void {
  const uses = (c: Call | undefined, resource: string) => {
    if (c) send(out, c.t, { from: c.actor, to: resource, what: "call", label: c.tool });
  };
  const answers = ({ actor }: Call, resource: string, t: number, ok: boolean | null) =>
    send(out, t, {
      from: resource,
      to: actor,
      what: ok === false ? "failure" : "answer",
      label: ok === false ? "failed" : "answer",
    });
  switch (e.is) {
    case "said":
      if (e.said.who === "person") send(out, e.said.t, { from: PERSON, to: e.id, what: "prompt", label: "prompt" });
      else if (e.said.who === "agent" && e.said.from)
        send(out, e.said.t, { from: e.said.from, to: e.id, what: "word", label: "message" });
      return;
    case "call":
      if (e.call.uses) uses(e.call, e.call.uses);
      return;
    case "tied": {
      const c = now.calls[e.id];
      if (!c || !e.uses) return;
      uses(c, e.uses);
      // Answered before its resource was known.
      if (c.end !== null) answers(c, e.uses, c.end, c.ok);
      return;
    }
    case "same": {
      const [told, c] = [now.calls[e.id], now.calls[e.call]];
      if (!told?.uses || !c) return;
      if (told.end !== null && c.end === null) answered.add(c.id);
      if (told.end === null && c.end !== null) answers(c, told.uses, c.end, c.ok);
      return;
    }
    case "gone":
      for (const id of e.calls) answered.delete(id);
      return;
    case "answer": {
      const c = now.calls[e.id];
      if (c?.uses && !answered.delete(e.id)) answers(c, c.uses, e.t, e.ok);
      return;
    }
    case "rests": {
      const a = now.actors[e.id];
      if (a && e.how === "done" && a.works !== false)
        send(out, e.t, {
          from: a.id,
          to: a.id === a.session ? PERSON : a.session,
          what: "answer",
          label: a.id === a.session ? "done" : "answer",
        });
    }
  }
}

function changed(events: readonly Event[]): void {
  const { now } = held.value,
    out: Message[] = [];
  for (const e of events) {
    sent(now, e, out);
    apply(now, e);
  }
  held.value = { now };
  if (out.length && !document.hidden) messages.value = [...messages.value, ...out].slice(-MOST);
}

// --- The stream --------------------------------------------------------------

/** After how long without a word the stream is taken for lost, in
 * milliseconds: the server says one every ten seconds at least. */
const SILENCE = 25_000;
/** How long a hidden page keeps its stream: past it the server need not look
 * for it. */
const HIDDEN = 60_000;

let stream: EventSource | null = null,
  heard = 0,
  hidden: number | null = null,
  tries = 0,
  again: ReturnType<typeof setTimeout> | null = null;

function close(): void {
  stream?.close();
  stream = null;
  if (again !== null) clearTimeout(again);
  again = null;
}

function open(): void {
  close();
  heard = Date.now();
  const s = (stream = new EventSource(`events?${new URLSearchParams({ key })}`));
  s.onmessage = (m) => {
    heard = Date.now();
    const word = JSON.parse(m.data as string) as Word;
    ahead = word.at - Date.now() / 1000;
    clock.value = word.at;
    if (word.now) {
      held.value = { now: word.now };
      hosts.value = word.hosts ?? [];
      messages.value = [];
      answered.clear();
    }
    if (word.events) changed(word.events);
    tries = 0;
    link.value = "open";
  };
  s.onerror = () => {
    // Closed by the browser itself: the server refused the key, or, in some
    // browsers, none answered. One that serves the page's files did refuse.
    if (s.readyState === EventSource.CLOSED)
      void fetch("live.css", { cache: "no-store" }).then(
        (r) => r.ok && link.value !== "open" && (link.value = "refused"),
        () => (link.value = "lost"),
      );
    if (link.value !== "refused") link.value = "lost";
    close();
    // Soon at first, then less often; a page that comes back tries at once.
    again = setTimeout(open, Math.min(1000 * 1.5 ** tries++, 10_000));
  };
}

/** Opens the stream, and keeps it: called once, as the page starts. */
export function start(): void {
  open();
  // A machine that slept, or a server that went without a word, leaves a
  // stream open that says nothing more. Timers rest as the machine sleeps:
  // the time tells.
  setInterval(() => {
    // What is shown is as it was, while the server is not there.
    if (link.value === "open") clock.value = Date.now() / 1000 + ahead;
    if (stream && Date.now() - heard > SILENCE) {
      link.value = "lost";
      open();
    }
  }, 1000);
  document.addEventListener("visibilitychange", () => {
    if (hidden !== null) clearTimeout(hidden);
    hidden = null;
    if (document.hidden) hidden = window.setTimeout(close, HIDDEN);
    else if (!stream) open();
  });
  addEventListener("online", () => {
    if (link.value === "lost") open();
  });
}
