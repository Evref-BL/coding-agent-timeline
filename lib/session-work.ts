import type { PageData } from "./data.ts";

/** A session's worktime, cost and failed calls in the range `a`–`b`. */
export function sessionWork(
  d: PageData,
  s: number,
  a: number,
  b: number,
  promptIndexes?: number[],
  callIndexes?: number[],
) {
  const prompts = (promptIndexes ?? d.prompts.map((_, i) => i).filter((i) => d.prompts[i].s === s)).map((i) => ({
      p: d.prompts[i],
      i,
    })),
    ends = new Map<number, number>(prompts.map(({ p, i }) => [i, p.e ?? p.t])),
    byIndex = new Map(prompts.map(({ p, i }) => [i, p])),
    calls = d.calls;
  for (let j = 0; j < (callIndexes?.length ?? calls.length / 8); j++) {
    const i = callIndexes ? callIndexes[j] * 8 : j * 8;
    const k = calls[i + 7];
    if (calls[i + 3] === s && k >= 0 && !(calls[i + 4] & 1))
      ends.set(k, Math.max(ends.get(k) ?? 0, calls[i] + calls[i + 1] / 10));
  }
  for (let j = 0; j + 1 < prompts.length; j++) {
    const { p: next } = prompts[j + 1],
      { p } = prompts[j];
    ends.set(prompts[j].i, Math.min(ends.get(prompts[j].i)!, Math.max(p.t, next.t)));
  }
  let cost = 0,
    turns = 0,
    asked = 0,
    failed = 0;
  for (let j = 0; j < prompts.length; j++) {
    const { p } = prompts[j],
      lo = Math.max(p.t, a),
      hi = Math.min(ends.get(prompts[j].i)!, b);
    if (p.t >= a && p.t <= b) cost += p.c || 0;
    if (hi > lo) turns += hi - lo;
  }
  for (let j = 0; j < (callIndexes?.length ?? calls.length / 8); j++) {
    const i = callIndexes ? callIndexes[j] * 8 : j * 8;
    if (calls[i + 3] !== s) continue;
    const start = calls[i],
      end = start + calls[i + 1] / 10,
      flags = calls[i + 4];
    if (end < a || start > b) continue;
    if (flags & 2) failed++;
    const p = byIndex.get(calls[i + 7]);
    if (!(flags & 8) || flags & 1 || !p) continue;
    asked += Math.max(0, Math.min(end, b, ends.get(calls[i + 7])!) - Math.max(start, a, p.t));
  }
  return { work: Math.max(0, turns - asked), waiting: asked, cost, failed };
}
