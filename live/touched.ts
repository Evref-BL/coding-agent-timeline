// What a session or a resource kept alone touches: the sessions, the
// resources and the calls that stay in view.
import { computed } from "@preact/signals";
import type { Call } from "../lib/now.ts";
import { actorOf, actors, calls, only, resources } from "./state.ts";

export interface Touched {
  sessions: ReadonlySet<string>;
  resources: ReadonlySet<string>;
  call: (c: Call) => boolean;
}

/** Null while all is shown. */
export const touched = computed((): Touched | null => {
  const id = only.value;
  if (id === null) return null;
  const sessionOf = (actor: string | null) => (actor && actorOf(actor)?.session) || null;
  const resource = resources.value.find((r) => r.id === id);
  if (resource) return { sessions: new Set(resource.sessions), resources: new Set([id]), call: (c) => c.uses === id };
  const sessions = new Set([id]);
  const call = (c: Call) => sessionOf(c.actor) === id || sessionOf(c.to) === id;
  // The sessions it spoke with, either way.
  for (const c of calls.value)
    if (c.to && call(c)) for (const s of [sessionOf(c.actor), sessionOf(c.to)]) if (s) sessions.add(s);
  for (const { actor } of actors.value.values()) {
    const from = sessionOf(actor.said?.from ?? null);
    if (from === id) sessions.add(actor.session);
    else if (from && actor.session === id) sessions.add(from);
  }
  return {
    sessions,
    resources: new Set(resources.value.filter((r) => r.sessions.includes(id)).map((r) => r.id)),
    call,
  };
});
