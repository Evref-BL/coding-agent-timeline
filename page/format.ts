// How the page writes dates, durations, counts, costs and links.

import { D, T0 } from "./data.ts";
import { priceRefOf, priceRowOf } from "../lib/data-rules.ts";

// ---- Formatting -----------------------------------------------------------
export const dfFull = new Intl.DateTimeFormat(undefined, {
  weekday: "short",
  day: "numeric",
  month: "short",
  hour: "2-digit",
  minute: "2-digit",
});
// The cursor's and the axis's: where the page is in time, its year too.
export const dfFullYear = new Intl.DateTimeFormat(undefined, {
  weekday: "short",
  day: "numeric",
  month: "short",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
});
export const dfFullSec = new Intl.DateTimeFormat(undefined, {
  weekday: "short",
  day: "numeric",
  month: "short",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
});
export const dfDay = new Intl.DateTimeFormat(undefined, { weekday: "short", day: "numeric", month: "short" });
export const dfDayYear = new Intl.DateTimeFormat(undefined, {
  weekday: "short",
  day: "numeric",
  month: "short",
  year: "numeric",
});
export const dfTime = new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit" });
export const dfSec = new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit", second: "2-digit" });
export const dateOf = (t) => new Date((T0 + t) * 1000);
export const fmt = (t) => dfFull.format(dateOf(t));
// In an export, a time at the edge of its range was clipped to it.
export const fmtIn = (t) =>
  D.span && t <= D.span[0] ? "before this view" : D.span && t >= D.span[1] ? "after this view" : fmt(t);
export const fmtDur = (s) => {
  if (s < 1) return s.toFixed(1) + " s";
  if (s < 60) return Math.round(s) + " s";
  if (s < 3600) {
    const m = Math.floor(s / 60),
      r = Math.round(s % 60);
    return r ? `${m} min ${r} s` : `${m} min`;
  }
  const h = Math.floor(s / 3600),
    m = Math.round((s % 3600) / 60);
  return m ? `${h} h ${m} min` : `${h} h`;
};
export const fmtWork = (s) => (s > 0 ? fmtDur(s) : "0 s");
export const fmtUsd = (c) => "$" + ((c = +c || 0) >= 100 ? Math.round(c).toLocaleString() : c.toFixed(c >= 10 ? 1 : 2));
// What a cost at API prices rests on: the list prices of the models named,
// and where they come from.
export const WORK_TIP = "less the time the agent waited for your answers, summed over the sessions";
export const COST_TIP = "would cost at API list prices (subagents included), estimated from their token counts";
/** Whether the page knows no price for a model: a model's name its prices
 * do not match, not a host's mark such as <synthetic>; none on a page that
 * holds no prices. */
export const noPrice = (model: string) =>
  !!D.prices && !!model && !model.startsWith("<") && !priceRowOf(D.prices.rows, model);
export function priceTip(models) {
  const ms = [...models],
    all = D.prices?.rows || [],
    used = new Set(ms.map((m) => priceRowOf(all, m))),
    rows = all.filter((r) => used.has(r));
  if (!rows.length) return "";
  // Cents, and tenths of a cent where a price has them.
  const usd = (v) =>
    "$" + (Number.isInteger(v) ? v : v.toFixed(Math.abs(v * 100 - Math.round(v * 100)) < 1e-9 ? 2 : 3));
  const three = (i, o, r) => `${usd(i)} / ${usd(o)} / ${usd(r)}`;
  // The page of each row's provider.
  const refs = [...new Set(rows.map(([m]) => priceRefOf(m)))];
  return (
    `\n\nList prices, $ per million tokens of input / output / cache read:\n` +
    rows
      .map(([m, i, o, r, long, times]) => {
        if (!long || !times) return `${m}: ${three(i, o, r)}`;
        const [ti, to, tr] = typeof times === "number" ? [times, times, times] : times;
        return `${m}: ${three(i, o, r)}; past ${fmtN(long)} tokens of prompt, ${three(i * ti, o * to, r * tr)}`;
      })
      .join("\n") +
    (rows.some(([m]) => m.startsWith("claude-"))
      ? `\nClaude's: writing to the cache costs 1.25× input for five minutes, 2× for an hour; fast mode doubles it all; a web search costs $0.01.`
      : "") +
    (refs.length ? `\nFrom ${refs.join(" and ")}` : "")
  );
}
export const fmtN = (n) =>
  (n = +n || 0) >= 1e9
    ? (n / 1e9).toFixed(n >= 1e10 ? 0 : 1) + "B"
    : n >= 1e6
      ? (n / 1e6).toFixed(n >= 1e7 ? 0 : 1) + "M"
      : n >= 1e4
        ? Math.round(n / 1e3) + "k"
        : n.toLocaleString();
/** An amount on a ruler, as precise as `step`: in k, M or B where `short`,
 * without the zeros it needs not; three digits without a step. */
export const fmtAmount = (n, step = 0, short = true) => {
  const [d, u] = !short ? [1, ""] : n >= 1e9 ? [1e9, "B"] : n >= 1e6 ? [1e6, "M"] : n >= 1e3 ? [1e3, "k"] : [1, ""];
  if (!step) return +(n / d).toPrecision(3) + u;
  const digits = Math.min(6, Math.max(0, Math.ceil(-Math.log10(step / d) - 1e-9)));
  return (+(n / d).toFixed(digits)).toLocaleString(undefined, { maximumFractionDigits: digits }) + u;
};
// An API error's reason: its HTTP status, or the connection's error code.
export const apiReason = (r) => (/^\d{3}$/.test(r) ? "HTTP " + r : r === "error" ? "no reason given" : r);
// A link from the data opens only a web page.
export const webUrl = (u) => (/^https?:\/\//i.test(u || "") ? u : "");
// GitHub numbers pull requests #n, GitLab merge requests !n.
export const prNum = (p) => (p.gl ? "!" : "#") + p.n;
export function lowerBound(arr, x, key) {
  let lo = 0,
    hi = arr.length;
  while (lo < hi) {
    const m = (lo + hi) >> 1;
    if (key(arr[m]) < x) lo = m + 1;
    else hi = m;
  }
  return lo;
}
/** The index of `list` whose time, `at` of it, is nearest `t` within `tol`,
 * and how near: -1 and `tol` where none is. Of indexes as near, the first
 * wins, or with `last` the last. */
export function nearest(list: Iterable<number>, at: (i: number) => number, t: number, tol: number, last = false) {
  let best = -1,
    d0 = tol;
  for (const i of list) {
    const d = Math.abs(at(i) - t);
    if (last ? d <= d0 : d < d0) {
      d0 = d;
      best = i;
    }
  }
  return [best, d0] as const;
}
