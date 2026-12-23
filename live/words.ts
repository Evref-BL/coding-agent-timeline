// What the live page says of an agent, a call and a resource, in words.
import { durationInWords } from "../lib/duration.ts";
import type { Actor, Call, Resource, Said, Standing } from "../lib/now.ts";

/** How long ago, to the minute past one: what rests counts no seconds. */
export function ago(s: number): string {
  if (s < 60) return `${Math.max(0, Math.round(s))} s`;
  return durationInWords(Math.floor(s / 60) * 60);
}

/** How long a call has run, to the second. */
export const since = (c: Call, at: number): string => durationInWords(Math.max(0, Math.floor(at - c.t)));

/** What an agent does, where no call says it. */
export function standingInWords(a: Actor, is: Standing, at: number): string {
  if (is === "asks") return "waits for your answer";
  if (is === "works") return "works";
  if (is === "rests" && a.rested) return `${a.rested.how} ${ago(at - a.rested.t)} ago`;
  // Its host may have been stopped, or its model still think.
  return `silent for ${ago(at - a.last)}, not known if it works`;
}

export const callInWords = (c: Call): string => (c.detail ? `${c.tool} ${c.detail}` : c.tool);

/** Whose words were said last, before them. */
export function saidBy(s: Said, nameOf: (id: string) => string | undefined): string {
  if (s.who === "person") return "You: ";
  if (s.who === "agent") return `${(s.from && nameOf(s.from)) || "Another agent"}: `;
  return s.who === "host" ? "Notice: " : "";
}

/** How a call ended, or that it runs. */
export function outcome(c: Call, at: number): string {
  if (c.lost) return "end not known";
  if (c.end === null) return since(c, at);
  // To the tenth, as the timeline's data keeps it: the two say the same.
  const took = durationInWords(Math.max(0, Math.round((c.end - c.t) * 10) / 10));
  if (c.ok === false) return `failed after ${took}`;
  return c.ok === null ? `${took}, outcome not known` : took;
}

export function resourceInWords(r: Resource, calls: readonly Call[], at: number): string {
  if (calls.length) return `${r.type} · in use${at - calls[0].t < 1 ? "" : ` for ${since(calls[0], at)}`}`;
  if (!r.running) return `${r.type} · stopped`;
  if (r.last === null) return r.type;
  return `${r.type} · used ${at - r.last < 5 ? "just now" : `${ago(at - r.last)} ago`}`;
}

export const count = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;
