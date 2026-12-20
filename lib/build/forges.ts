// The build's git and forges: the commits of the repositories the sessions
// worked in, each tied to the session whose git command made it; GitHub's
// pull requests and releases, and GitLab's merge requests and releases, each
// pull request tied to the session that opened it or named it. Each tie says
// what made it: see docs/where-the-data-comes-from.md.
import path from "node:path";
import type { Commit as OutCommit, PageData, PullRequest as OutPr } from "../data.ts";
import type { Unread } from "../filter.ts";
import { PR_URL, couldOpen, openedWhileRan, readGithub, readGitlab } from "../forges.ts";
import type { GithubPr, MergeRequest, Release } from "../forges.ts";
import { GIT_COMMIT, GIT_OPTS, commitUrl, readGit, sameRepo } from "../git.ts";
import type { Commit, Repo } from "../git.ts";
import { log } from "../log.ts";
import { opener } from "../shell.ts";
import { Pattern, bisect, compare, sorted } from "../text.ts";
import { utcDayOf, when } from "../time.ts";
import type { Transcripts } from "../transcripts.ts";
import type { Plugin } from "../types.ts";
import type { PageScope } from "./scope.ts";
import type { Placed } from "./sessions.ts";
import type { Turns } from "./turns.ts";

const MERGING = new Pattern(String.raw`gh pr merge|` + GIT_OPTS + String.raw`(?:merge|rebase|cherry-pick)\b`);

/** A pull request as the build reads them, GitHub's or GitLab's. */
type PullRequest = Omit<MergeRequest, "gitlab"> & {
  additions?: number;
  deletions?: number;
  gitlab?: true;
  headRefName?: string;
};

/** What git and the forges are read for: a report reads neither; a page,
 * its sessions' folders, its one repository where it names one, in its
 * window, and GitHub as the user it is given; the whole timeline, every
 * session's folders, and each forge config.json names. `since` is the day
 * they are read from, `me` whose commits, `github` false to read no forge. */
export interface ForgesTaken {
  session: boolean;
  page: PageScope | null;
  since: string;
  me: Pattern | null;
  plugins: Plugin[];
  ghUser: string | null | undefined;
  gitlabHost: string | undefined;
  github: boolean;
  /** Whether to ask the forges again, not what they answered before. */
  refresh: boolean;
  dir: string;
  /** The time whose commits and pull requests are wanted, where it is not
   * the page's: an end that is null is the page's. */
  window?: readonly [number | null, number | null];
  /** More folders whose git is read: those of sessions the data does not
   * hold, which a page of them all would read. */
  cwds?: Iterable<string>;
  /** Keep the pull requests of every repository GitHub answers, as a
   * timeline does, not only of those git found: those opened from a fork,
   * or in a repository not committed to since `since`. */
  allRepos?: boolean;
}

/** The repositories, their projects, commits, pull requests and releases,
 * as the page holds them. */
export interface Forges {
  repos: string[];
  repoProjects: number[][];
  commitUrls: Record<string, string>;
  commits: OutCommit[];
  prs: OutPr[];
  releases: PageData["releases"];
  /** What of git and GitHub was not read whole. */
  unread: Unread[];
}

/** The time whose commits and pull requests are joined: the page's, or
 * the one asked for. */
export const forgeWindow = (placed: Placed, o: Pick<ForgesTaken, "window">): [number, number] => [
  o.window?.[0] ?? placed.pageWin[0],
  o.window?.[1] ?? placed.pageWin[1],
];

/** Git and the forges, joined to the sessions placed. */
export function joinForges(read: Transcripts, placed: Placed, turns: Turns, o: ForgesTaken): Forges {
  const { calls, results, commitLinks, prlinks, prFromCalls } = read;
  const { info, sids, sidx, t0, out: sessions } = placed;
  const pageWin = forgeWindow(placed, o);
  const { shownAt } = turns;
  const { page, since } = o;
  const cwds = new Set<string>();
  for (const v of page ? sids.map(info) : read.sessions.values()) for (const c of v.cwds) cwds.add(c);
  for (const c of o.cwds ?? []) cwds.add(c);
  const skipDirs = new Set(["node_modules", "Library", ...o.plugins.flatMap((p) => [...(p.SKIP_DIRS ?? [])])]);
  const isRepo = (name: string) => !page?.repo || sameRepo(name, page.repo);
  const inWindow = (t: number) => !page || (t >= pageWin[0] && t <= pageWin[1]);
  let [repos, commits, gitMissed]: [Repo[], Commit[], boolean] = o.session
    ? [[], [], true]
    : readGit(cwds, since, o.me!, skipDirs, o.refresh);
  if (page) {
    const kept = repos.map((r, i) => (isRepo(r.name) ? i : -1)).filter((i) => i >= 0);
    const at = new Map(kept.map((i, j) => [i, j]));
    commits = commits
      .filter((c) => at.has(c[2]) && inWindow(c[0]))
      .map(([t, ct, r, ...rest]): Commit => [t, ct, at.get(r)!, ...rest]);
    repos = kept.map((i) => repos[i]);
  }
  // A repository's projects: those of the sessions that worked in it, or in
  // a folder it was found under.
  const sep = path.sep;
  const holds = (cwd: string, top: string) => {
    while (cwd.endsWith(sep)) cwd = cwd.slice(0, -1);
    return (
      cwd === top ||
      cwd.startsWith(top + sep) ||
      (top.startsWith(cwd + sep) && top.slice(cwd.length).split(sep).length - 1 <= 3)
    );
  };
  const repoProjects = repos.map((r) =>
    [
      ...new Set(
        sids
          .filter((s) => [...info(s).cwds].some((c) => [...r.tops].some((top) => holds(c, top))))
          .map((s) => sessions[sidx.get(s)!].p),
      ),
    ].sort((a, b) => a - b),
  );
  // A commit belongs to the session whose git command ran when it was
  // committed: its hash when the command printed one, else its time (a quiet
  // commit prints nothing), preferring a command that names the repository's
  // folder.
  const committing = [...calls]
    .filter(([, c]) => c.cmd && (GIT_COMMIT.search(c.cmd) || MERGING.search(c.cmd)) && sidx.has(c.sid))
    .map(([cid, c]): [start: number, end: number, cid: string] => [
      c.t,
      results.has(cid) ? c.t + Math.max(0, results.get(cid)![0] - c.t) : c.t,
      cid,
    ])
    .sort(compare);
  const starts = committing.map((x) => x[0]);
  const committedAt = (t: number, dirs: Set<string>) => {
    const near: string[] = [];
    for (let k = bisect(starts, t + 2, true); k > 0 && starts[k - 1] >= t - 3600;) {
      k--;
      const [a, b, cand] = committing[k];
      if (a - 2 <= t && t <= b + 2) near.push(cand);
    }
    const named = near.filter((x) => [...dirs].some((d) => calls.get(x)!.cmd.includes(d)));
    return (named.length ? named : near.length ? near : [null])[0];
  };

  const commitOut: OutCommit[] = [];
  for (const [t, ct, r, sha, subj] of sorted(commits)) {
    // A rebase, an amend or a cherry-pick keeps when the commit was written
    // and gives it a new hash and commit time. It is drawn where it was
    // written, so it belongs to the command that wrote it there, else to the
    // one that rewrote it.
    const dirs = repos[r].dirs;
    const linked = commitLinks.get(sha.slice(0, 7));
    const cid = ct === t ? linked || committedAt(ct, dirs) : committedAt(t, dirs) || linked || committedAt(ct, dirs);
    const c = cid ? calls.get(cid) : null;
    const s = c ? (sidx.get(c.sid) ?? -1) : -1;
    const rewritten = Math.abs(ct - t) > 60 ? Math.trunc(ct - t0) : null;
    commitOut.push([
      Math.trunc(t - t0),
      r,
      sha.slice(0, 10),
      subj,
      s,
      c ? shownAt(c.sid, c.t, c.side ? c.turn : null) : -1,
      ...(s >= 0 ? [rewritten, cid === linked ? "hash" : "time"] : rewritten !== null ? [rewritten] : []),
    ] as OutCommit);
  }
  if (!o.session)
    log(
      `git: ${repos.length} repositories, ${commits.length} commits, ${commitOut.filter((c) => c[4] >= 0).length} tied to a session`,
    );

  // Each forge is read when it is named; a page reads GitHub as the user it
  // is given: the pull requests open in its window and the releases in it,
  // of its repositories. Git answers from the local day `since`, GitHub by
  // days in UTC: from the one that holds its start. A timeline takes what
  // GitHub answers from the local day or the day in UTC, whichever is first.
  const relTime = (x: Release) => (typeof x.t === "string" ? when(x.t) : x.t);
  let [ghPrs, ghReleases, lacking]: [GithubPr[], Release[], boolean] =
    o.ghUser && o.github && !o.session
      ? readGithub(utcDayOf(since), repos, o.ghUser, !!page, o.refresh)
      : [[], [], true];
  if (page) {
    const held = new Set(repos.map((r) => r.name.toLowerCase()));
    const ours = (name: string) => (page.repo ? sameRepo(name, page.repo) : o.allRepos || held.has(name.toLowerCase()));
    const shut = (p: GithubPr) => ((p.mergedAt ?? p.closedAt) ? when(p.mergedAt ?? p.closedAt!) : Infinity);
    ghPrs = ghPrs.filter(
      (p) => ours(p.repository.nameWithOwner) && when(p.createdAt) <= pageWin[1] && shut(p) >= pageWin[0],
    );
    ghReleases = ghReleases.filter((x) => ours(x.repo) && inWindow(relTime(x)));
  } else {
    const from = Math.min(new Date(`${since}T00:00:00`).getTime(), Date.parse(`${since}T00:00:00Z`)) / 1000;
    ghPrs = ghPrs.filter((p) => when(p.createdAt) >= from);
    ghReleases = ghReleases.filter((x) => relTime(x) >= from);
  }
  const prs: PullRequest[] = ghPrs.map((p) => ({
    repo: p.repository.nameWithOwner,
    number: p.number,
    title: p.title,
    url: p.url,
    createdAt: p.createdAt,
    mergedAt: p.mergedAt ?? null,
    closedAt: p.closedAt ?? null,
    state: p.state,
    isDraft: p.isDraft,
    additions: p.additions ?? 0,
    deletions: p.deletions ?? 0,
    headRefName: p.headRefName,
  }));
  const releases = ghReleases.map((x) => ({ ...x, t: typeof x.t === "string" ? when(x.t) : x.t }));
  const [mrs, glReleases]: [MergeRequest[], Release[]] =
    o.gitlabHost && o.github && !o.session ? readGitlab(since, repos, o.gitlabHost, o.dir) : [[], []];
  prs.push(...mrs);
  releases.push(...glReleases.map((x) => ({ ...x, t: when(x.t) })));
  const linkByUrl = new Map<string, [sid: string, t: number | null]>();
  for (const [sid, url, t] of prlinks) {
    const m = PR_URL.search(typeof url === "string" ? url : "");
    const key = m && `${m[1]}#${m[2]}`;
    if (m && sidx.has(sid) && !linkByUrl.has(key!)) linkByUrl.set(key!, [sid, t]);
  }
  const keyOfPr = (p: PullRequest) => `${p.repo}${p.gitlab ? "!" : "#"}${p.number}`;
  // When a call ran, from its start to its answer.
  const ran = (cid: string) => {
    const t = calls.get(cid)!.t;
    return { a: t, b: results.has(cid) ? Math.max(t, results.get(cid)![0]) : t };
  };
  // An address names the pull request its call opened only where the forge
  // says it opened while the call ran (openedWhileRan): a later call's
  // answer may name it again. The first such call, of those that named it.
  const madeBy = (p: PullRequest) => {
    const t = when(p.createdAt);
    const named = (prFromCalls.get(keyOfPr(p)) ?? [])
      .filter((cid) => calls.has(cid))
      .sort((x, y) => calls.get(x)!.t - calls.get(y)!.t);
    const fits = (offHours: boolean) => (cid: string) => {
      const { a, b } = ran(cid);
      return openedWhileRan(t, a, b, offHours);
    };
    return named.find(fits(false)) ?? named.find(fits(true));
  };
  // A pull request no answer names: the gh pr create or glab mr create
  // running when the forge says it opened, two seconds either side, that
  // did not fail and whose answer named none, run in a checkout of the
  // pull request's repository, and that could have opened it (couldOpen);
  // one alone. A call that could have opened several opened the one of its
  // branch, else none known; those an address or the host ties count among
  // them. Its folder is the one gh runs in, cd followed.
  const within = (place: string, top: string) => place === top || place.startsWith(top + sep);
  const opening = [...read.opening].flatMap(([cid, o]) => {
    const c = calls.get(cid);
    if (!c || o.named || o.cwd === null || !path.isAbsolute(o.cwd) || !sidx.has(c.sid) || results.get(cid)?.[1])
      return [];
    const place = opener(c.cmd, o.cwd)?.at ?? o.cwd;
    return [
      {
        cid,
        cmd: c.cmd,
        place,
        on: place === o.cwd ? o.branch : null,
        ...ran(cid),
      },
    ];
  });
  const could = new Map<string, typeof opening>();
  for (const p of prs) {
    const key = keyOfPr(p);
    const t = when(p.createdAt);
    const repo = repos.find((r) => sameRepo(r.name, p.repo));
    if (repo === undefined) continue;
    could.set(
      key,
      opening.filter(
        (o) =>
          o.a - 2 <= t &&
          t <= o.b + 2 &&
          [...repo.tops].some((top) => within(o.place, top)) &&
          couldOpen(o.cmd, p.repo, p.headRefName ?? null, o.on),
      ),
    );
  }
  const headOf = new Map(prs.map((p) => [keyOfPr(p), p.headRefName ?? null]));
  const opens = new Map<string, string[]>();
  for (const [key, os] of could) for (const o of os) opens.set(o.cid, [...(opens.get(o.cid) ?? []), key]);
  const openedOne = (o: (typeof opening)[number], key: string) => {
    const keys = opens.get(o.cid)!;
    if (keys.length === 1) return true;
    const own = keys.filter((k) => o.on !== null && headOf.get(k) === o.on);
    return own.length === 1 && own[0] === key;
  };
  const tied = new Set(prs.filter((p) => madeBy(p) !== undefined || linkByUrl.has(keyOfPr(p))).map(keyOfPr));
  const openedBy = new Map<string, string>();
  for (const [key, os] of could) {
    const running = os.filter((o) => openedOne(o, key));
    if (running.length === 1 && !tied.has(key)) openedBy.set(key, running[0].cid);
  }
  const outPrs = prs.map((p) => {
    const key = keyOfPr(p);
    const named = madeBy(p);
    let s = -1,
      k = -1,
      by: OutPr["by"];
    const cid = named && calls.has(named) ? named : (openedBy.get(key) ?? null);
    if (cid) {
      const c = calls.get(cid)!;
      s = sidx.get(c.sid) ?? -1;
      k = shownAt(c.sid, c.t, c.side ? c.turn : null);
      by = cid === named ? "address" : "time";
    } else if (linkByUrl.has(key)) {
      s = sidx.get(linkByUrl.get(key)![0])!;
      by = "host";
    }
    const out: OutPr = {
      r: p.repo,
      n: p.number,
      x: p.title,
      u: p.url,
      a: Math.trunc(when(p.createdAt) - t0),
      m: p.mergedAt ? Math.trunc(when(p.mergedAt) - t0) : null,
      c: p.closedAt ? Math.trunc(when(p.closedAt) - t0) : null,
      st: p.state,
      dr: p.isDraft,
      s,
      k,
      ad: p.additions ?? 0,
      de: p.deletions ?? 0,
    };
    if (s >= 0 && by) out.by = by;
    if (p.gitlab) out.gl = 1;
    return out;
  });
  const outRel = releases.map((x) => ({ r: x.repo, g: x.tag, t: Math.trunc(x.t - t0), u: x.url, by: x.by }));
  if (!o.session)
    log(
      `github and gitlab: ${outPrs.length - mrs.length} pull requests, ${mrs.length} merge requests, ${outRel.length} releases`,
    );

  const commitUrls: Record<string, string> = {};
  for (const r of repos) {
    const u = commitUrl(r.url, o.gitlabHost);
    if (u) commitUrls[r.name] = u;
  }
  return {
    repos: repos.map((r) => r.name),
    repoProjects,
    commitUrls,
    commits: commitOut,
    prs: outPrs,
    releases: outRel,
    unread: [...(gitMissed ? (["git"] as const) : []), ...(lacking ? (["github"] as const) : [])],
  };
}
