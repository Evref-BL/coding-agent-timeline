// Search: its scopes, and what a query matches.

import { D, N, P, RT, S, cDe, cF, cSe, cT, prRepo, repoNames, repoOf } from "./data.ts";
import { prNum } from "./format.ts";
import { SCOPES, markOn, repoInProject, state, visibleProject, visibleSession } from "./state.ts";

// ---- Search ---------------------------------------------------------------
// One query finds sessions (name, project or id), prompts, repositories
// (name), commits (message or hash), pull requests (title or number),
// releases, resources (name) and calls (tool, detail or a file they touched).
// Worked out once per query and filter, then read by the drawing and the
// panel.
export const allScopes = () => Object.keys(SCOPES).every((k) => state.scope.has(k));
export const scopeLabel = () =>
  allScopes()
    ? "Everything"
    : state.scope.size
      ? Object.keys(SCOPES)
          .filter((k) => state.scope.has(k))
          .map((k) => SCOPES[k][0])
          .join(" + ")
      : "Nothing";
/** What the scope's button says, in its fixed width: Everything, Nothing,
 * the one scope's name, or how many; its tooltip and the field's
 * placeholder name them all. */
export const scopeShort = () => (allScopes() || state.scope.size <= 1 ? scopeLabel() : `${state.scope.size} scopes`);
let QM = null;
export function search() {
  if (!state.q) return null;
  const key = [state.q, state.project, state.filter, markOn("subagent"), [...state.scope].sort()].join("|");
  if (QM && QM.key === key) return QM;
  const q = state.q,
    has = (v) => v != null && String(v).toLowerCase().includes(q),
    hex = /^[0-9a-f]{4,}$/.test(q),
    in_ = (k) => state.scope.has(k);
  const m = (QM = {
    key,
    sessions: [],
    repos: [],
    prompts: [],
    answers: [],
    commits: [],
    prs: [],
    rels: [],
    res: RT.map(() => []),
    calls: [],
    session: new Uint8Array(S.length),
    repo: new Uint8Array(repoNames.length),
    prompt: new Uint8Array(P.length),
    commit: new Uint8Array(D.commits.length),
    pr: new Uint8Array(D.prs.length),
    rel: new Uint8Array(D.releases.length),
    item: RT.map((t) => new Uint8Array(t.items.length)),
    call: new Uint8Array(N),
  });
  if (in_("sessions")) {
    S.forEach((x, i) => {
      // Its id matches whole or by its start, as a reference spells it.
      const byId = [x.id, x.uid].some((v) => typeof v === "string" && v.toLowerCase().startsWith(q));
      if (visibleSession(i) && (has(sessionName(i)) || has(D.projects[x.p]) || byId)) {
        m.session[i] = 1;
        m.sessions.push(i);
      }
    });
    m.sessions.sort((a, b) => S[a].a - S[b].a);
  }
  if (in_("repos"))
    repoNames.forEach((n, r) => {
      if (repoInProject(r) && has(n)) {
        m.repo[r] = 1;
        m.repos.push(r);
      }
    });
  if (in_("prompts")) {
    P.forEach((p, i) => {
      if (p.k < 4 && visibleSession(p.s) && has(p.x)) {
        m.prompt[i] = 1;
        m.prompts.push(i);
      }
    });
    m.prompts.sort((a, b) => P[a].t - P[b].t);
  }
  if (in_("answers"))
    P.forEach((p, i) => {
      if (p.a && visibleSession(p.s) && has(p.a)) {
        m.prompt[i] = 1;
        m.answers.push(i);
      }
    });
  if (in_("commits"))
    D.commits.forEach((c, i) => {
      if (!repoInProject(c[1])) return;
      if (has(c[3]) || (hex && c[2].startsWith(q))) {
        m.commit[i] = 1;
        m.commits.push(i);
      }
    });
  if (in_("prs")) {
    D.prs.forEach((p, i) => {
      if (!repoInProject(prRepo[i])) return;
      if (has(p.x) || has(p.r.split("/")[1] + prNum(p)) || prNum(p) === q) {
        m.pr[i] = 1;
        m.prs.push(i);
      }
    });
    m.prs.sort((a, b) => D.prs[a].a - D.prs[b].a);
  }
  if (in_("rels")) {
    D.releases.forEach((r, i) => {
      if (!repoInProject(repoOf(r.r))) return;
      if (has(r.r + " " + r.g)) {
        m.rel[i] = 1;
        m.rels.push(i);
      }
    });
    m.rels.sort((a, b) => D.releases[a].t - D.releases[b].t);
  }
  RT.forEach((t, rt) => {
    if (!in_(t.key)) return;
    t.items.forEach((it, i) => {
      if (it.c != null && visibleProject(it.p) && has(it.n)) {
        m.item[rt][i] = 1;
        m.res[rt].push(i);
      }
    });
    m.res[rt].sort((a, b) => t.items[a].c - t.items[b].c);
  });
  if (in_("calls")) {
    const tm = D.tools.map(has),
      dm = D.details.map(has),
      t = D.touches || [],
      file = new Uint8Array(N);
    // A call is found by the files it touched too.
    for (let j = 0; j < t.length; j += 3) if (dm[t[j + 1]]) file[t[j]] = 1;
    for (let i = 0; i < N; i++)
      if ((tm[cT[i]] || dm[cDe[i]] || file[i]) && (markOn("subagent") || !(cF[i] & 1)) && visibleSession(cSe[i])) {
        m.call[i] = 1;
        m.calls.push(i);
      }
  }
  return m;
}
export const sessionName = (s) => S[s].title || "Untitled session";
