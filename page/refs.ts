// References: the names of the page's elements as agent access spells them,
// to copy and to open, and the anchors markers keep, both made of the ids the
// transcripts and the forges give, never of a place in the data.

import type { Anchor, Picked } from "../lib/data.ts";
import { HOST_NAME, RECORD_ID, SESSION_ID } from "../lib/data-rules.ts";
import { HOST_LABELS } from "../lib/host-labels.ts";
import {
  AG,
  AP,
  API_ERROR_TURN,
  AREQ,
  COMPACTION_TURN,
  D,
  P,
  REQ,
  RT,
  S,
  T0,
  agentPromptsOf,
  cA,
  cF,
  cP,
  cS,
  cSe,
  cT,
  repoIdx,
  repoNames,
  sessCalls,
  sessPrompts,
  turnAt,
} from "./data.ts";
import { dateOf, dfFull, lowerBound, prNum, webUrl } from "./format.ts";
import { itemKey } from "./lanes.ts";

// ---- Elements -----------------------------------------------------------------
/** An element the panel opens: what a pick names, or a turn, by its prompt. */
export type Target = Readonly<Picked> | { readonly k: "turn"; readonly i: number; readonly rt?: undefined };

export const sameTarget = (a: Target | null, b: Target | null) =>
  !!a && !!b && a.k === b.k && a.i === b.i && (a.rt ?? -1) === (b.rt ?? -1);

/** The element of what the pointer is on, as `hit` names it, or null. */
export function targetOfHit(h): Target | null {
  if (!h) return null;
  switch (h.kind) {
    case "prompt":
      return { k: "turn", i: h.i };
    case "msg":
    case "ctx":
      return { k: "turn", i: h.k };
    case "compaction":
    case "apiError": {
      const k = (h.kind === "compaction" ? COMPACTION_TURN : API_ERROR_TURN)[h.i];
      return k >= 0 ? { k: "turn", i: k } : null;
    }
    case "amsg":
      return { k: "aprompt", i: h.k };
    case "actx":
      return { k: "aprompt", i: h.j };
    // A request with no turn, made before its session's first prompt or its
    // subagent's, opens what its lane header does.
    case "req":
      return REQ[h.j][2] >= 0 ? { k: "turn", i: REQ[h.j][2] } : { k: "session", i: REQ[h.j][1] };
    case "areq":
      return AREQ[h.j][2] >= 0 ? { k: "aprompt", i: AREQ[h.j][2] } : targetOfHit({ kind: "agent", a: AREQ[h.j][1] });
    case "aprompt":
    case "call":
    case "commit":
    case "pr":
    case "release":
      return { k: h.kind, i: h.i };
    case "selPr":
      return { k: "pr", i: h.list[0] };
    case "session":
      return { k: "session", i: h.s };
    case "agent":
      return AG[h.a][1] >= 0
        ? { k: "call", i: AG[h.a][1] }
        : agentPromptsOf[h.a].length
          ? { k: "aprompt", i: agentPromptsOf[h.a][0] }
          : null;
    case "item":
      return { k: "item", rt: h.rt, i: h.i };
    default:
      return null;
  }
}

/** When the element is, in seconds from T0. */
export function targetTime(t: Target): number {
  switch (t.k) {
    case "session":
      return S[t.i].a;
    case "turn":
      return P[t.i].t;
    case "call":
      return cS[t.i];
    case "aprompt":
      return AP[t.i].t;
    case "commit":
      return D.commits[t.i][0];
    case "pr":
      return D.prs[t.i].a;
    case "release":
      return D.releases[t.i].t;
    case "item":
      return RT[t.rt].items[t.i].c ?? 0;
  }
}

/** What the element is, in a few words: its kind, and its title, text or
 * name, cut short. */
export function targetName(t: Target): string {
  // Its text, quoted, after a space; nothing for none, as an export that
  // left the text out holds.
  const said = (x: string, n = 50) => {
    const one = (x || "").replace(/\s+/g, " ").trim();
    return one ? ` “${one.length > n ? one.slice(0, n - 1) + "…" : one}”` : "";
  };
  switch (t.k) {
    case "session":
      return `the session${said(S[t.i].title || S[t.i].id)}`;
    case "turn":
      return P[t.i].x ? `the turn${said(P[t.i].x)}` : `the turn at ${dfFull.format(dateOf(P[t.i].t))}`;
    case "aprompt":
      return AP[t.i].x
        ? `the subagent's prompt${said(AP[t.i].x)}`
        : `the subagent's prompt at ${dfFull.format(dateOf(AP[t.i].t))}`;
    case "call":
      return `the call ${D.tools[cT[t.i]] ?? ""}`.trimEnd();
    case "commit":
      return `the commit ${D.commits[t.i][2]}${said(D.commits[t.i][3])}`;
    case "pr":
      return `the pull request ${prNum(D.prs[t.i])}${said(D.prs[t.i].x)}`;
    case "release":
      return `the release ${D.releases[t.i].g} of ${D.releases[t.i].r}`;
    case "item":
      return `the ${RT[t.rt].one}${said(RT[t.rt].items[t.i].n)}`;
  }
}

// ---- References -------------------------------------------------------------------
// A reference starts with its session's host, such as claude:. A session is
// claude:SESSION, its whole id; a turn claude:SESSION/PROMPT, its
// prompt's id; a subagent's record puts /AGENT, the subagent's id, between
// them; a call is claude:SESSION/CALL where the data holds its id, as a
// report does, else claude:SESSION/@TIME/TOOL, its start to the second, in
// UTC, and its tool, with #N for the N-th of its tool started in that second
// by the same agent. Commits, pull requests and releases are their forge's
// URL. docs/reading-the-page.md writes the forms down.

/** A session's id in a reference: its whole id, else the start of it, which
 * agent access takes where no other session starts the same way. */
const sessionPart = (s: number) => (typeof S[s].uid === "string" && SESSION_ID.test(S[s].uid) ? S[s].uid : S[s].id);
const recordPart = (id: unknown) => (typeof id === "string" && RECORD_ID.test(id) ? id : "");
/** A subagent's id, where the data holds it. */
const agentPart = (g: number) => recordPart(AG[g]?.[2]);
/** The host a session ran in, whose name its references start with. */
const hostOf = (s: number): string =>
  typeof S[s].host === "string" && HOST_NAME.test(S[s].host) ? S[s].host : "claude";
const sessionRef = (s: number) => `${hostOf(s)}:${sessionPart(s)}`;
/** A session in an anchor: its id, and its host where not claude. */
const sessionAnchor = (s: number) => ({
  s: sessionPart(s),
  ...(hostOf(s) !== "claude" && { host: hostOf(s) }),
});

/** A call's tool, as its reference names it: the tool's name, the last part
 * of an MCP tool's, which the page's label ends with. */
export const toolOf = (label: string) => (label.includes(" · ") ? label.split(" · ").at(-1) : label);
/** A part of a reference, its characters but letters, digits, _, . and -
 * written as %XX of their UTF-8 bytes. */
const encodePart = (s: string) =>
  s.replace(/[^\w.-]/gu, (c) =>
    [...new TextEncoder().encode(c)].map((b) => "%" + b.toString(16).toUpperCase().padStart(2, "0")).join(""),
  );
const second = (t: number) => new Date((T0 + t) * 1000).toISOString().slice(0, 19) + "Z";

/** The calls of call `i`'s session started in the same second, by the same
 * agent, of a tool of the same name, as references write it: the call is the
 * N-th of them. */
function sameSecond(s: number, t: number, g: number, tool: string) {
  const cs = sessCalls[s],
    out: number[] = [];
  for (let j = lowerBound(cs, t, (c) => cS[c]); j < cs.length && cS[cs[j]] === t; j++) {
    const c = cs[j];
    if (cA[c] === g && toolOf(D.tools[cT[c]]) === tool) out.push(c);
  }
  return out;
}

/** What follows the session in a call's reference, the subagent's id first
 * for a subagent's call: its id, else its time and tool. None where the data
 * cannot name it: a subagent's call where the data holds no subagent ids, or
 * a call whose start an export cut at its range's start. */
function callPart(i: number): string {
  const g = cA[i],
    agent = g >= 0 ? agentPart(g) : "";
  const id = recordPart(D.callIds?.[i]);
  if (id) return (agent ? agent + "/" : "") + id;
  if (cF[i] & 1 && !agent) return "";
  if (D.span && cS[i] <= D.span[0]) return "";
  const tool = toolOf(D.tools[cT[i]] ?? "");
  if (!tool) return "";
  const n = sameSecond(cSe[i], cS[i], g, tool).indexOf(i) + 1;
  return `${agent ? agent + "/" : ""}@${second(cS[i])}/${encodePart(tool)}${n > 1 ? "#" + n : ""}`;
}

/** A turn's or a subagent's prompt's reference, by its own id, or "". */
function promptRef(k: number): string {
  const id = recordPart(P[k].id);
  return id ? `${sessionRef(P[k].s)}/${id}` : "";
}
function apromptRef(j: number): string {
  const id = recordPart(AP[j].id),
    g = AP[j].g,
    agent = agentPart(g);
  return id ? `${sessionRef(AG[g][0])}/${agent ? agent + "/" : ""}${id}` : "";
}
/** A commit's page on its forge, where the data knows where its commits are. */
function commitUrl(i: number) {
  const c = D.commits[i],
    repo = repoNames[c[1]],
    at = D.commitUrls && Object.hasOwn(D.commitUrls, repo) ? D.commitUrls[repo] : "";
  return at ? webUrl(at + c[2]) : "";
}

/** An element's reference, and what it names when that is not the element
 * itself: its turn's or its session's, where the data holds no id of its
 * own for it. Null for an element no reference names, as a resource, or a
 * commit of a repository with no forge. */
export function refOf(t: Target): { ref: string; of?: "turn" | "session" } | null {
  const holder = (turn: number, s: number): { ref: string; of: "turn" | "session" } => {
    const r = turn >= 0 ? promptRef(turn) : "";
    return r ? { ref: r, of: "turn" } : { ref: sessionRef(s), of: "session" };
  };
  switch (t.k) {
    case "session":
      return { ref: sessionRef(t.i) };
    case "turn": {
      const r = promptRef(t.i);
      return r ? { ref: r } : { ref: sessionRef(P[t.i].s), of: "session" };
    }
    case "aprompt": {
      const r = apromptRef(t.i),
        s = AG[AP[t.i].g][0];
      return r ? { ref: r } : holder(turnAt(s, AP[t.i].t), s);
    }
    case "call": {
      const part = callPart(t.i);
      return part ? { ref: `${sessionRef(cSe[t.i])}/${part}` } : holder(cP[t.i], cSe[t.i]);
    }
    case "commit": {
      const u = commitUrl(t.i);
      return u ? { ref: u } : null;
    }
    case "pr":
      return webUrl(D.prs[t.i].u) ? { ref: D.prs[t.i].u } : null;
    case "release":
      return webUrl(D.releases[t.i].u) ? { ref: D.releases[t.i].u } : null;
    default:
      return null;
  }
}

// ---- Reading a reference -------------------------------------------------------------
/** The host a reference starts with, and what follows: null for a text that
 * starts with the name of no host of the page's sessions, nor of those
 * whose transcripts the timeline reads. */
function hostRef(text: string): [host: string, rest: string] | null {
  const m = /^([a-z][a-z0-9-]*):(\S+)$/i.exec(text),
    host = m?.[1].toLowerCase() ?? "";
  return m && (Object.hasOwn(HOST_LABELS, host) || S.some((_, s) => hostOf(s) === host)) ? [host, m[2]] : null;
}
/** Whether a text is shaped as a reference: a host's, or a link. */
export const looksLikeRef = (text: string) => /^https?:\/\/\S+$/i.test(text.trim()) || hostRef(text.trim()) !== null;

/** The session of `host` that `id` names: its whole id, or the start of it
 * where no other session of the host starts the same way, or the end of a
 * Codex thread's, its short id; a page whose data holds only the start of
 * each id takes a whole one that starts with it. -1 for none. */
function sessionOf(id: string, host = "claude"): number {
  if (!id) return -1;
  let exact = -1,
    exacts = 0,
    starts = -1,
    n = 0;
  S.forEach((s, i) => {
    if (hostOf(i) !== host) return;
    const whole = typeof s.uid === "string" ? s.uid : "";
    if (whole === id || (!whole && s.id === id)) {
      exact = i;
      exacts++;
    } else if (
      (whole || s.id).startsWith(id) ||
      (host === "codex" && whole.endsWith(id)) ||
      (!whole && id.startsWith(s.id))
    ) {
      starts = i;
      n++;
    }
  });
  // Two sessions of older data may share the start of their ids: it names
  // neither.
  return exacts === 1 ? exact : exacts ? -1 : n === 1 ? starts : -1;
}
/** The subagent of session `s` whose id is `id`, or -1. */
const agentOf = (s: number, id: string) => AG.findIndex((a, g) => a[0] === s && agentPart(g) === id);
const callById = (s: number, id: string) => (D.callIds ? D.callIds.findIndex((c, i) => c === id && cSe[i] === s) : -1);

/** The call of session `s`, by subagent `g` (-1 for the main agent), that
 * `at` and `tool` name: @TIME, to the second (a fraction is dropped), and
 * TOOL with #N for the N-th. -1 for none. */
function callByTime(s: number, g: number, at: string, tool: string): number {
  const m = /^@(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)(?:\.\d+)?Z$/.exec(at),
    h = /^(.+?)(?:#(\d+))?$/.exec(tool);
  if (!m || !h) return -1;
  let name: string;
  try {
    name = decodeURIComponent(h[1]);
  } catch {
    return -1;
  }
  const t = Date.parse(m[1] + "Z") / 1000 - T0;
  // An export cut what started before its range at its start.
  if (D.span && t <= D.span[0]) return -1;
  const list = sameSecond(s, t, g, name);
  return list[(h[2] ? +h[2] : 1) - 1] ?? -1;
}

/** What `rest`, the parts after a session's id, names in session `s`. */
function inSession(s: number, rest: string[]): Target | null {
  if (!rest.length) return { k: "session", i: s };
  const at = rest.findIndex((x) => x.startsWith("@"));
  if (at >= 0) {
    if (at !== rest.length - 2 || at > 1) return null;
    const g = at ? agentOf(s, rest[0]) : -1;
    if (at && g < 0) return null;
    const i = callByTime(s, g, rest[at], rest[at + 1]);
    return i >= 0 ? { k: "call", i } : null;
  }
  if (rest.length > 2) return null;
  const id = rest.at(-1),
    g = rest.length === 2 ? agentOf(s, rest[0]) : -1;
  if (rest.length === 2 && g < 0) return null;
  // A prompt by its number: the session's, or its subagent's.
  const numbered = /^#([1-9]\d*)$/.exec(id);
  if (numbered) {
    const n = +numbered[1];
    if (g < 0) {
      const k = sessPrompts[s].find((k) => P[k].n === n);
      return k != null ? { k: "turn", i: k } : null;
    }
    const j = agentPromptsOf[g].find((j) => AP[j].n === n);
    return j != null ? { k: "aprompt", i: j } : null;
  }
  if (g < 0) {
    const k = sessPrompts[s].find((k) => P[k].id === id);
    if (k != null) return { k: "turn", i: k };
  }
  const j = AP.findIndex((p) => p.id === id && AG[p.g][0] === s && (g < 0 || p.g === g));
  if (j >= 0) return { k: "aprompt", i: j };
  const i = callById(s, id);
  if (i >= 0 && (g < 0 || cA[i] === g)) return { k: "call", i };
  // A subagent, by its id: the call that started it, else its first prompt.
  const a = rest.length === 1 ? agentOf(s, id) : -1;
  if (a >= 0)
    return AG[a][1] >= 0
      ? { k: "call", i: AG[a][1] }
      : agentPromptsOf[a].length
        ? { k: "aprompt", i: agentPromptsOf[a][0] }
        : null;
  return null;
}

const sameUrl = (a: string, b: string) => a.replace(/\/+$/, "").toLowerCase() === b.replace(/\/+$/, "").toLowerCase();

/** The element of this page a link to its forge names, or null. */
function atForge(url: string): Target | null {
  const pr = D.prs.findIndex((p) => sameUrl(p.u, url));
  if (pr >= 0) return { k: "pr", i: pr };
  const rel = D.releases.findIndex((r) => sameUrl(r.u, url));
  if (rel >= 0) return { k: "release", i: rel };
  for (const [repo, at] of Object.entries(D.commitUrls || {})) {
    if (!url.toLowerCase().startsWith(at.toLowerCase())) continue;
    const hash = /^[0-9a-f]{7,40}/i.exec(url.slice(at.length))?.[0].toLowerCase();
    const r = repoIdx.get(repo.toLowerCase());
    if (!hash || r == null) continue;
    const i = D.commits.findIndex((c) => c[1] === r && (hash.startsWith(c[2]) || c[2].startsWith(hash)));
    if (i >= 0) return { k: "commit", i };
  }
  return null;
}

/** The element of this page a reference names, or null: none on this page,
 * or a text that is no reference. */
export function parseRef(text: string): Target | null {
  const r = text.trim().replace(/\/+$/, "");
  if (/^https?:\/\//i.test(r)) return atForge(r);
  const m = hostRef(r);
  if (!m) return null;
  const [s, ...rest] = m[1].split("/"),
    i = sessionOf(s, m[0]);
  return i >= 0 ? inSession(i, rest) : null;
}

// ---- Anchors -----------------------------------------------------------------------
/** What a marker anchored to the element keeps of it: the ids that name it,
 * or null where the data holds none for it. */
export function anchorOf(t: Target): Anchor | null {
  switch (t.k) {
    case "session":
      return sessionAnchor(t.i);
    case "turn": {
      const p = recordPart(P[t.i].id);
      return p ? { ...sessionAnchor(P[t.i].s), p } : null;
    }
    case "aprompt": {
      const p = recordPart(AP[t.i].id),
        g = agentPart(AP[t.i].g);
      return p ? { ...sessionAnchor(AG[AP[t.i].g][0]), ...(g && { g }), p } : null;
    }
    case "call": {
      const part = callPart(t.i);
      if (!part) return null;
      const g = cA[t.i] >= 0 ? agentPart(cA[t.i]) : "";
      return { ...sessionAnchor(cSe[t.i]), ...(g && { g }), c: g ? part.slice(g.length + 1) : part };
    }
    case "commit":
      return { r: repoNames[D.commits[t.i][1]], h: D.commits[t.i][2] };
    case "pr":
      return { r: D.prs[t.i].r, pr: D.prs[t.i].n };
    case "release":
      return { r: D.releases[t.i].r, tag: D.releases[t.i].g };
    case "item":
      return { i: itemKey(RT[t.rt], t.i).slice(2) };
  }
}

/** The element an anchor names on this page, or null. */
export function resolveAnchor(a: Anchor): Target | null {
  if (a.i != null) {
    for (let rt = 0; rt < RT.length; rt++) {
      const i = RT[rt].items.findIndex((_, j) => itemKey(RT[rt], j) === "x:" + a.i);
      if (i >= 0) return { k: "item", rt, i };
    }
    return null;
  }
  if (a.r != null) {
    const repo = a.r.toLowerCase();
    if (a.h != null) {
      const r = repoIdx.get(repo),
        h = a.h.toLowerCase(),
        i = r == null ? -1 : D.commits.findIndex((c) => c[1] === r && (c[2].startsWith(h) || h.startsWith(c[2])));
      return i >= 0 ? { k: "commit", i } : null;
    }
    if (a.pr != null) {
      const i = D.prs.findIndex((p) => p.r.toLowerCase() === repo && p.n === a.pr);
      return i >= 0 ? { k: "pr", i } : null;
    }
    if (a.tag != null) {
      const i = D.releases.findIndex((x) => x.r.toLowerCase() === repo && x.g === a.tag);
      return i >= 0 ? { k: "release", i } : null;
    }
    return null;
  }
  if (a.s == null) return null;
  const s = sessionOf(a.s, a.host ?? "claude");
  if (s < 0) return null;
  const rest = [a.g, a.p ?? a.c].filter((x) => x != null);
  if (a.c != null && a.c.startsWith("@")) rest.splice(-1, 1, ...a.c.split("/"));
  return inSession(s, rest);
}

/** An anchor's reference, as the element it names would spell it, which
 * holds where the element is not on this page: else what names it, in
 * words. */
export function anchorText(a: Anchor): string {
  const t = resolveAnchor(a),
    r = t && refOf(t);
  if (r && !r.of) return r.ref;
  if (a.s != null) return [`${a.host ?? "claude"}:${a.s}`, a.g, a.p ?? a.c].filter(Boolean).join("/");
  if (a.i != null) return a.i;
  if (a.h != null) return `commit ${a.h} of ${a.r}`;
  if (a.pr != null) return `${a.r}#${a.pr}`;
  return `${a.r} ${a.tag ?? ""}`.trim();
}
