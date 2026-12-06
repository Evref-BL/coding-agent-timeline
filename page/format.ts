// How the page writes dates, durations, counts, costs and links.

import { D, T0 } from "./data.ts";

// ---- Formatting -----------------------------------------------------------
export const dfFull = new Intl.DateTimeFormat(undefined, {
  weekday: "short",
  day: "numeric",
  month: "short",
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
export function priceTip(models) {
  const ms = [...models],
    rows = (D.prices?.rows || []).filter(([prefix]) => ms.some((m) => m.startsWith(prefix)));
  if (!rows.length) return "";
  const usd = (v) => "$" + (Number.isInteger(v) ? v : v.toFixed(2));
  return (
    `\n\nList prices, $ per million tokens of input / output / cache read:\n` +
    rows
      .map(
        ([m, i, o, r, long, times]) =>
          `${m}: ${usd(i)} / ${usd(o)} / ${usd(r)}${long ? `, ${times}× for a prompt over ${fmtN(long)} tokens` : ""}`,
      )
      .join("\n") +
    `\nWriting to the cache costs 1.25× input for five minutes, 2× for an hour; fast mode doubles it all; a web search costs $0.01.` +
    (D.prices.ref ? `\nFrom ${D.prices.ref}` : "")
  );
}
export const fmtN = (n) =>
  (n = +n || 0) >= 1e6
    ? (n / 1e6).toFixed(n >= 1e7 ? 0 : 1) + "M"
    : n >= 1e4
      ? Math.round(n / 1e3) + "k"
      : n.toLocaleString();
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
