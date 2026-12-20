// Pull requests, merge requests and releases: GitHub through gh, GitLab
// through glab.
import fs from "node:fs";
import path from "node:path";
import { stripVTControlCharacters } from "node:util";
import { run, sameRepo } from "./git.ts";
import type { Repo } from "./git.ts";
import { FRESH, readPart, writePart } from "./forge-cache.ts";
import { log } from "./log.ts";
import { opener, unquoted } from "./shell.ts";
import { Pattern, escapePattern, sorted, strip } from "./text.ts";
import { dayNumber, dayText, localDay, when } from "./time.ts";

export const PR_URL = new Pattern(String.raw`https://github\.com/([\w.-]+/[\w.-]+)/pull/(\d+)`);
export const MR_URL = new Pattern(String.raw`https://[\w.-]+/([\w./-]+?)/-/merge_requests/(\d+)`);

/** A command that opens a pull request or a merge request. */
export const OPENING = /\bgh\s+pr\s+create\b|\bglab\s+mr\s+create\b/;

/** The GitHub user authenticated for the page, or null when gh cannot name one. */
export function githubUser(): string | null {
  const r = run("gh", ["api", "user", "--jq", ".login"], { timeout: 30 });
  const login = r.error || r.status !== 0 ? "" : r.stdout.trim();
  return /^[\w-]+$/.test(login) ? login : null;
}

/** The repository a --repo names, as owner/name: an address's host, a
 * trailing / and .git taken off. */
const repoNamed = (r: string) =>
  r
    .replace(/^(?:[a-z]+:\/\/|git@)[^/:]+[/:]/, "")
    .replace(/^[^/]+\/(?=[^/]+\/[^/]+$)/, "")
    .replace(/\/+$/, "")
    .replace(/\.git$/, "");

/** Whether the forge says a pull request opened, at `opened`, while a
 * call ran, from `t` to `end`, two seconds either side, all in seconds; or,
 * `offHours`, a whole number of hours from then, up to 14, for a call of a
 * minute at most: the machine's clock may have been set that far off, as
 * transcripts and commits show where it was. */
export function openedWhileRan(opened: number, t: number, end: number, offHours = false): boolean {
  if (!offHours) return t - 2 <= opened && opened <= end + 2;
  if (end - t > 60) return false;
  for (let h = -14; h <= 14; h++)
    if (h !== 0 && t - 2 <= opened - h * 3600 && opened - h * 3600 <= end + 2) return true;
  return false;
}

/** gh's and glab's answer where the pull request (merge request) is open
 * already: the address it names is not one the call opened. */
export const ALREADY_OPEN = /a pull request for branch .* already exists|another open merge request already exists/i;

/** Whether a command could have opened the pull request (or merge request)
 * of `repo` from the branch `head` while on the branch `on`, either null
 * where unknown. The gh pr create or glab mr create it runs (opener) names
 * that repository, where it names one with --repo or -R, and that branch,
 * where it names one with gh's --head or -H (an owner: before it taken off)
 * or glab's --source-branch or -s; a value a variable or a command gives
 * is none known. Naming no branch, it opens the branch it is on, `on` the
 * branch of the folder it runs in, unless the command switches branch
 * before it. */
export function couldOpen(command: string, repo: string, head: string | null, on: string | null = null): boolean {
  const op = opener(command, "/");
  if (op === null) return false;
  const { words } = op;
  // A dry run, or one asking for help, opens nothing.
  if (words.some((w) => w === "--dry-run" || w === "--help" || w === "-h")) return false;
  const gh = words[0] === "gh";
  // Each flag's value: undefined where it is not given, null where a
  // variable or a command gives it.
  let r: string | null | undefined, h: string | null | undefined;
  for (let i = 3; i < words.length; i++) {
    // A short flag's value may follow it in the same word: -Rowner/repo.
    const m = /^(-[RHs])(?!-)(.+)$/s.exec(words[i]) ?? /^(--?[\w-]+)(?:=(.*))?$/.exec(words[i]);
    if (!m) continue;
    const value = () => {
      const v = m[2] ?? (i + 1 < words.length ? words[++i] : "");
      return /[$`]/.test(v.replace(/'[^']*'/g, "")) ? null : unquoted(v);
    };
    if (m[1] === "--repo" || m[1] === "-R") {
      const v = value();
      r = v === null ? null : repoNamed(v);
    } else if (gh ? m[1] === "--head" || m[1] === "-H" : m[1] === "--source-branch" || m[1] === "-s") {
      const v = value();
      h = v === null ? null : v.replace(/^[^:]*:/, "");
    }
  }
  if (typeof r === "string" && !sameRepo(r, repo)) return false;
  if (head === null || h === null) return true;
  if (h !== undefined) return h === head;
  return on === null || on === "HEAD" || op.moved || on === head;
}

/** A pull request as gh's search answers it. */
export interface GithubPr {
  /** GitHub's id for it, which a rename of its repository keeps; missing
   * from what a version before this one kept. */
  id?: string;
  number: number;
  title: string;
  url: string;
  createdAt: string;
  mergedAt: string | null;
  closedAt: string | null;
  state: "OPEN" | "CLOSED" | "MERGED";
  isDraft: boolean;
  additions?: number;
  deletions?: number;
  headRefName: string;
  repository: { nameWithOwner: string };
}

/** A merge request, in the form the build reads pull requests in. */
export interface MergeRequest {
  repo: string;
  number: number;
  title: string;
  url: string;
  createdAt: string;
  mergedAt: string | null;
  closedAt: string | null;
  state: "OPEN" | "CLOSED" | "MERGED";
  isDraft: boolean;
  /** The branch it merges, where GitLab's answer gives it. */
  headRefName?: string;
  gitlab: true;
}

/** A release: its repository, tag, when (seconds since the epoch, or
 * GitLab's ISO time), page and author. */
export interface Release {
  repo: string;
  tag: string;
  t: number | string;
  url: string;
  by: string;
}

/** A GitLab project named like a repository names its clone: its last two
 * segments. */
export const shortRepo = (p: string) =>
  p
    .replace(/^\/+|\/+$/g, "")
    .split("/")
    .slice(-2)
    .join("/");

/** Where a command is on the PATH, or null. */
function which(cmd: string): string | null {
  const exts = process.platform === "win32" ? (process.env.PATHEXT || ".EXE;.CMD;.BAT").split(";") : [""];
  for (const dir of (process.env.PATH || "").split(path.delimiter)) {
    for (const ext of exts) {
      const p = path.join(dir, cmd + ext);
      try {
        if (fs.statSync(p).isFile()) {
          if (process.platform !== "win32") fs.accessSync(p, fs.constants.X_OK);
          return p;
        }
      } catch {
        // not here
      }
    }
  }
  return null;
}

/** A repository, owner/name, as GraphQL's `repository` takes it. */
export const ownerName = (repo: string) => {
  const [owner, name] = repo.split("/");
  return `owner:${JSON.stringify(owner)},name:${JSON.stringify(name)}`;
};
/** How many repositories one query asks a page of: GitHub gives a query ten
 * seconds, about what sixty take. */
export const LISTS = 20;

/** Waits `s` seconds, blocking: the forges are asked one query at a time. */
export const sleep = (s: number) => void Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, s * 1000);
/** GitHub's answer to a GraphQL query of a field per alias, through gh, as
 * `env` says who asks: the aliases it answered, or null where it could not
 * be asked, twice, two seconds apart. A repository it cannot see answers
 * null and leaves the others. */
export function askGithub(query: string, env?: NodeJS.ProcessEnv): Record<string, unknown> | null {
  const once = () => {
    const r = run("gh", ["api", "graphql", "-f", `query=${query}`], { env, timeout: 120 });
    if (r.error) return null;
    try {
      const data = (JSON.parse(r.stdout) as { data?: Record<string, unknown> | null }).data;
      return data && typeof data === "object" ? data : null;
    } catch {
      return null;
    }
  };
  const got = once();
  if (got) return got;
  sleep(2);
  return once();
}

function ghEnv(user: string): NodeJS.ProcessEnv {
  const env = { ...process.env };
  const r = run("gh", ["auth", "token", "--user", user], { timeout: 30 });
  const tok = r.error ? "" : strip(r.stdout);
  if (tok) env.GH_TOKEN = tok;
  return env;
}

const GQL = `query($q:String!,$after:String){search(query:$q,type:ISSUE,first:100,after:$after){
      issueCount pageInfo{hasNextPage endCursor}
      nodes{... on PullRequest{id number title url createdAt mergedAt closedAt state isDraft additions deletions
        headRefName repository{nameWithOwner}}}}}`;

/** A search's answer: its pull requests, how many it holds, and when
 * GitHub answered its first page, by its own clock: null where it did not
 * say. */
interface SearchAnswer {
  prs: GithubPr[];
  total: number;
  date: number | null;
}

/** The pull requests a search answers, a page at a time, each page asked
 * again up to three times; none past the first page where it holds more
 * than `cap`; null where a page could not be asked. */
function searchPrs(env: NodeJS.ProcessEnv, query: string, cap = Infinity): SearchAnswer | null {
  const prs: GithubPr[] = [];
  let after: string | null = null,
    total = 0,
    date: number | null = null;
  for (;;) {
    const args = ["api", "graphql", "--include", "-f", `query=${GQL}`, "-f", `q=${query}`];
    if (after) args.push("-f", `after=${after}`);
    let r = run("gh", args, { env, timeout: 120 });
    for (let attempt = 1; attempt < 4 && (r.error || r.status !== 0); attempt++) {
      sleep(5 * attempt);
      r = run("gh", args, { env, timeout: 120 });
    }
    if (r.error || r.status !== 0) {
      log(`GitHub did not answer ${query}: ${strip(r.stderr).slice(0, 200)}`);
      return null;
    }
    // The answer's headers, colours taken out, then its JSON.
    const cut = r.stdout.indexOf("\n\n");
    const head = cut < 0 ? "" : stripVTControlCharacters(r.stdout.slice(0, cut));
    let data: {
      issueCount: number;
      pageInfo: { hasNextPage: boolean; endCursor: string };
      nodes: (GithubPr | null)[];
    };
    try {
      data = JSON.parse(cut < 0 ? r.stdout : r.stdout.slice(cut + 2)).data.search;
    } catch {
      log(`GitHub's answer to ${query} is not one gh gives: ${strip(r.stdout).slice(0, 200)}`);
      return null;
    }
    if (!after) {
      total = data.issueCount;
      const said = Date.parse(/^date:\s*(.+)$/im.exec(head)?.[1] ?? "");
      date = Number.isFinite(said) ? said / 1000 : null;
      if (total > cap) return { prs: [], total, date };
      if (total > 1000) log(`more than 1000 pull requests for ${query}: only 1000 kept`);
    }
    prs.push(...data.nodes.filter((p) => p !== null));
    if (!data.pageInfo.hasNextPage) break;
    after = data.pageInfo.endCursor;
  }
  return { prs, total, date };
}

/** A week's search as kept: its pull requests; when they were last known
 * current, by this machine's clock and, where GitHub said, by its own; when
 * it was last asked whole; and whether it can change no more but where a
 * pull request is reopened or its repository renamed. */
interface KeptSearch {
  at: number;
  seen?: number;
  whole?: number;
  prs: GithubPr[];
  final: boolean;
}

/** What the build keeps of GitHub's answers: each search's, by its query;
 * each repository's releases and the oldest time through which they are complete. */
interface GithubKept {
  searches: Record<string, KeptSearch>;
  releases: Record<string, { at: number; list: Release[]; through?: number; complete?: boolean }>;
}

// How long a week's answer is kept before it is asked whole again, kept
// current or not: what the search of what was updated cannot see, a
// repository renamed or gone, a pull request GitHub's index showed too late,
// lasts that long at most. And how long one no run asked is kept before it
// goes.
const SETTLED = 7 * 86400;
const UNUSED = 7 * 86400;
// How far before the time the kept weeks are known current the search of
// what was updated starts: what GitHub's index shows late, which an hour
// covers but for an outage. And, where GitHub never said that time, how far
// before this machine's, whose clock may be hours off.
const SETTLE = 3600;
const OVERLAP = 2 * 3600;

/** The answers of `query`: kept, where they were asked whole less than
 * SETTLED ago and can change no more or are known current since less than
 * FRESH ago, unless `refresh`; else asked, and kept where whole. A search
 * not answered takes its last kept answer, however old, and says so, whole
 * only where it could change no more; with none, it lacks them, says so,
 * and answers null. `final` says whether the answer, once whole, can change
 * no more. */
function searched(
  env: NodeJS.ProcessEnv,
  query: string,
  kept: GithubKept,
  refresh: boolean,
  final: (prs: GithubPr[]) => boolean,
): { prs: GithubPr[]; whole: boolean } | null {
  const now = Date.now() / 1000;
  const had = Object.hasOwn(kept.searches, query) ? kept.searches[query] : undefined;
  if (had && !refresh && now - (had.whole ?? had.at) < SETTLED && (had.final || now - had.at < FRESH))
    return { prs: had.prs, whole: true };
  const got = searchPrs(env, query);
  if (got) {
    kept.searches[query] = {
      at: now,
      whole: now,
      prs: got.prs,
      final: final(got.prs),
      ...(got.date ? { seen: got.date } : {}),
    };
    return { prs: got.prs, whole: true };
  }
  if (had) {
    log(`  its answer of ${localDay(had.at)} again`);
    return { prs: had.prs, whole: !!had.final };
  }
  log("  the page lacks them");
  return null;
}

/** A week's search: the user's pull requests created in the week starting
 * on `day`, by GitHub's UTC days. */
const weekQuery = (user: string, day: number) => `author:${user} is:pr created:${dayText(day)}..${dayText(day + 6)}`;
/** The day the calendar week holding `day` starts on, whatever `since`, so
 * that a week's query stays the same. */
const weekStart = (day: number) => day - (((day % 7) + 7) % 7);

/** One search of the user's pull requests updated since every kept week of
 * `weeks` was known current, in place of asking whole again those still
 * open: each it answers in one of those weeks replaces its kept copy, the
 * one with its id, or its address where none was kept, or joins its week
 * where GitHub would list it; each of those weeks is then known current,
 * and whether it can change no more is told again. False where it cannot
 * serve: kept so long ago that SETTLED passed, GitHub not answering, or more
 * than 1000 pull requests. */
function askUpdated(
  env: NodeJS.ProcessEnv,
  user: string,
  weeks: number[],
  kept: GithubKept,
  final: (day: number, prs: GithubPr[]) => boolean,
): boolean {
  const now = Date.now() / 1000;
  const held = weeks.flatMap((day) => {
    const q = weekQuery(user, day);
    return Object.hasOwn(kept.searches, q) ? [[day, kept.searches[q]] as const] : [];
  });
  const from = Math.min(...held.map(([, k]) => k.seen ?? k.at - OVERLAP)) - SETTLE;
  if (!held.length || now - from > SETTLED) return false;
  const query = `author:${user} is:pr updated:>=${new Date(from * 1000).toISOString().slice(0, 19)}Z`;
  const got = searchPrs(env, query, 1000);
  if (!got) return false;
  if (got.total > 1000) {
    log(`more than 1000 pull requests updated since ${localDay(from)}: their weeks asked whole`);
    return false;
  }
  const ours = new Map(held);
  for (const p of got.prs) {
    const list = ours.get(weekStart(dayNumber(p.createdAt.slice(0, 10))!))?.prs;
    if (!list) continue;
    const i = list.findIndex((x) => (x.id && p.id ? x.id === p.id : x.url === p.url));
    if (i >= 0) list[i] = p;
    else {
      // Where GitHub's search puts it: the newest first.
      const at = list.findIndex((x) => x.createdAt < p.createdAt);
      list.splice(at < 0 ? list.length : at, 0, p);
    }
  }
  for (const [day, k] of held) {
    k.whole ??= k.at;
    k.at = now;
    k.seen = got.date ?? now - OVERLAP;
    k.final = final(day, k.prs);
  }
  return true;
}

/** The releases of `repos`, ten at a time until each reaches `since`:
 * kept for FRESH when the answer covers that range, unless `refresh`. A
 * query not answered takes each repository's last kept answer, however old. */
function releasesOf(
  env: NodeJS.ProcessEnv,
  repos: string[],
  kept: GithubKept,
  refresh: boolean,
  since: number,
): [Release[], lacking: boolean] {
  const now = Date.now() / 1000;
  const of = new Map<string, Release[]>();
  const ask: { repo: string; cursor: string | null; list: Release[] }[] = [];
  for (const repo of repos) {
    const had = Object.hasOwn(kept.releases, repo) ? kept.releases[repo] : undefined;
    const through = had?.through ?? Math.min(...(had?.list.map((x) => x.t as number) ?? [Infinity]));
    const complete = had?.complete ?? (had !== undefined && had.list.length < 100);
    if (had && !refresh && now - had.at < FRESH && (complete || through < since)) of.set(repo, had.list);
    else ask.push({ repo, cursor: null, list: [] });
  }
  // Those GitHub did not answer, with no answer kept, or with an old one.
  const lacking: string[] = [],
    old: string[] = [];
  const active = new Set(ask);
  while (active.size) {
    const pending = [...active];
    for (let at = 0; at < pending.length; at += LISTS) {
      const batch = pending.slice(at, at + LISTS);
      const got = askGithub(
        `{${batch
          .map(
            ({ repo, cursor }, i) =>
              `r${i}:repository(${ownerName(repo)}){releases(first:10,after:${cursor === null ? "null" : JSON.stringify(cursor)},orderBy:{field:CREATED_AT,direction:DESC}){nodes{tagName publishedAt url author{login}}pageInfo{hasNextPage endCursor}}}`,
          )
          .join(" ")}}`,
        env,
      );
      batch.forEach((state, i) => {
        const { repo } = state;
        const had = Object.hasOwn(kept.releases, repo) ? kept.releases[repo] : undefined;
        const response = got?.[`r${i}`] as
          | { releases?: { nodes?: unknown; pageInfo?: { hasNextPage?: boolean; endCursor?: string | null } } }
          | null
          | undefined;
        if (got && response === null) {
          if (had) of.set(repo, had.list);
          else {
            kept.releases[repo] = { at: now, list: [], through: Infinity, complete: true };
            of.set(repo, []);
          }
          active.delete(state);
          return;
        }
        if (!got || !response || !Array.isArray(response.releases?.nodes)) {
          if (had) {
            of.set(repo, had.list);
            old.push(repo);
          } else lacking.push(repo);
          active.delete(state);
          return;
        }
        const page = response.releases.pageInfo;
        if (
          !page ||
          typeof page.hasNextPage !== "boolean" ||
          (page.hasNextPage && typeof page.endCursor !== "string")
        ) {
          if (had) {
            of.set(repo, had.list);
            old.push(repo);
          } else lacking.push(repo);
          active.delete(state);
          return;
        }
        for (const n of response.releases.nodes as Record<string, any>[]) {
          if (!n || typeof n.publishedAt !== "string" || typeof n.tagName !== "string") continue;
          state.list.push({
            repo,
            tag: n.tagName,
            t: when(n.publishedAt),
            url: typeof n.url === "string" ? n.url : "",
            by: typeof n.author?.login === "string" ? n.author.login : "",
          });
        }
        const boundary = state.list.some((x) => (x.t as number) < since);
        const done = !page.hasNextPage || boundary;
        if (done) {
          kept.releases[repo] = {
            at: now,
            list: state.list,
            through: Math.min(...state.list.map((x) => x.t as number), Infinity),
            complete: !page.hasNextPage,
          };
          of.set(repo, state.list);
          active.delete(state);
        } else state.cursor = page.endCursor!;
      });
    }
  }
  if (lacking.length) log(`GitHub did not answer the releases of ${lacking.join(", ")}: the page lacks them`);
  return [repos.flatMap((repo) => of.get(repo) ?? []), lacking.length + old.length > 0];
}

/** The user's pull requests created since `since`, and with `opened` those
 * created before and still open or closed since; and the releases since
 * then of their repositories and of the local ones on GitHub. What GitHub
 * answered is kept: a week's search that ended before yesterday and holds
 * no open pull request for SETTLED, the others for FRESH; `refresh` asks
 * all again. `lacking` says that some of them are not known: gh is not
 * installed, or GitHub did not answer and what was kept, if anything, could
 * have changed since. */
export function readGithub(
  since: string,
  localRepos: Repo[],
  user: string,
  opened = false,
  refresh = false,
): [GithubPr[], Release[], lacking: boolean] {
  if (!which("gh")) {
    log("gh is not installed: GitHub's pull requests and releases skipped");
    return [[], [], true];
  }
  const env = ghEnv(user);
  const had = readPart<Partial<GithubKept>>("github");
  const kept: GithubKept = { searches: had?.searches ?? {}, releases: had?.releases ?? {} };
  const now = Date.now() / 1000;
  const asked = new Set<string>();
  let lacking = false;
  const search = (q: string, final: (prs: GithubPr[]) => boolean) => {
    asked.add(q);
    const got = searched(env, q, kept, refresh, final);
    // An old answer of a time that could have changed since is not whole.
    if (!got?.whole) lacking = true;
    return got?.prs ?? [];
  };
  let prs: GithubPr[] = [];
  // Search answers 1000 results at most: ask a week at a time, the
  // calendar's. A week ended a day before today's UTC day, all its pull
  // requests open no more, can change no more.
  const utcToday = Math.floor(now / 86400);
  const today = Math.max(dayNumber(localDay(now))!, utcToday);
  const weeks: number[] = [];
  for (let day = weekStart(dayNumber(since)!); day <= today; day += 7) weeks.push(day);
  const final = (day: number, got: GithubPr[]) => day + 6 < utcToday - 1 && got.every((p) => p.state !== "OPEN");
  // A week still open, kept and known current more than FRESH ago, is not
  // asked whole again, but once a SETTLED: one search of what was updated
  // since serves them all.
  const stale = (day: number) => {
    const q = weekQuery(user, day);
    return Object.hasOwn(kept.searches, q) && !kept.searches[q].final && now - kept.searches[q].at >= FRESH;
  };
  if (!refresh && weeks.some(stale)) askUpdated(env, user, weeks, kept, final);
  for (const day of weeks)
    prs.push(
      ...search(weekQuery(user, day), (got) => final(day, got)).filter((p) => p.createdAt.slice(0, 10) >= since),
    );
  if (opened)
    // Those opened before and still open, or closed since.
    for (const q of [`is:open created:<${since}`, `created:<${since} updated:>=${since}`])
      prs.push(...search(`author:${user} is:pr ${q}`, () => false));
  const seen = new Set<string>();
  prs = prs.filter((p) => !seen.has(p.url) && seen.add(p.url));
  const repos = new Set(prs.map((p) => p.repository.nameWithOwner));
  for (const r of localRepos) if (r.url.includes("github.com")) repos.add(r.name);
  // Published since the day `since`, in UTC as GitHub's days.
  const [all, lacked] = releasesOf(env, sorted(repos), kept, refresh, Date.parse(`${since}T00:00:00Z`) / 1000);
  const releases = all.filter((x) => (x.t as number) >= Date.parse(`${since}T00:00:00Z`) / 1000);
  // What no run asked for a while goes.
  for (const q of Object.keys(kept.searches))
    if (!asked.has(q) && now - kept.searches[q].at > UNUSED) delete kept.searches[q];
  for (const r of Object.keys(kept.releases))
    if (!repos.has(r) && now - kept.releases[r].at > UNUSED) delete kept.releases[r];
  writePart("github", kept);
  return [prs, releases, lacking || lacked];
}

/** What GitLab's API answers at `p`, as JSON: its shape is the caller's to say. */
function glabApi(host: string, p: string, timeout = 60): unknown {
  const r = run("glab", ["api", "--hostname", host, p], { timeout });
  if (r.error) throw r.error;
  if (r.status !== 0) throw new Error(strip(r.stderr || r.stdout).slice(0, 200));
  return JSON.parse(r.stdout);
}

/** Whether GitLab accepts a TCP connection within two seconds. The API
 * request itself keeps its longer timeout for slow reachable instances. */
export function gitlabConnects(host: string): boolean {
  let url: URL;
  try {
    url = new URL(host.includes("://") ? host : `${process.env.GLAB_API_PROTOCOL || "https"}://${host}`);
  } catch {
    return false;
  }
  const targetPort = url.port || (url.protocol === "http:" ? "80" : "443");
  const hostname = url.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  const bypass = [process.env.NO_PROXY, process.env.no_proxy]
    .filter(Boolean)
    .join(",")
    .split(",")
    .some((entry) => {
      const value = entry.trim().toLowerCase();
      if (value === "*") return true;
      const m = /^(?:\[([^\]]+)\]|([^:]+))(?::(\d+))?$/.exec(value);
      if (!m) return false;
      const name = (m[1] ?? m[2]).replace(/^\*?\.?/, "").replace(/^\[|\]$/g, "");
      return (!m[3] || m[3] === targetPort) && (hostname === name || hostname.endsWith(`.${name}`));
    });
  const proxy = bypass
    ? undefined
    : (process.env.HTTPS_PROXY ?? process.env.https_proxy ?? process.env.HTTP_PROXY ?? process.env.http_proxy);
  try {
    if (proxy) url = new URL(proxy);
  } catch {
    return false;
  }
  const code =
    "const s=require('node:net').connect({host:process.argv[1],port:Number(process.argv[2])});s.once('connect',()=>process.exit(0));s.once('error',()=>process.exit(1))";
  const port = url.port || (url.protocol === "http:" ? "80" : "443");
  return run(process.execPath, ["-e", code, url.hostname, port], { timeout: 2 }).status === 0;
}

/** A path's characters escaped for a URL, `/` among them. */
const quote = (s: string) =>
  encodeURIComponent(s).replace(/[!'()*]/g, (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase());

/** The part of a string after the first `sep`, else all of it. */
const after = (s: string, sep: string) => {
  const i = s.indexOf(sep);
  return i < 0 ? s : s.slice(i + sep.length);
};

/** A merge request as GitLab's API answers it. */
interface GitlabMr {
  iid: number;
  title: string;
  web_url: string;
  created_at: string;
  merged_at?: string | null;
  closed_at?: string | null;
  state: string;
  draft?: boolean;
  source_branch?: string;
}

/** GitLab's last answer, by the build's folder and the host: when, and what
 * it was. */
type GitlabKept = Record<string, { when: string; mrs: MergeRequest[]; releases: Release[] }>;

/** The user's merge requests and the GitLab projects' releases. When GitLab
 * does not answer, as off a company network, the last answer it gave, kept
 * with the other forges' answers; else the one a version before kept in
 * `.gitlab.json` in `dir`. */
export function readGitlab(since: string, localRepos: Repo[], host: string, dir: string): [MergeRequest[], Release[]] {
  const old = path.join(dir, ".gitlab.json");
  const key = `${path.resolve(dir)} ${host}`;
  let mrs: GitlabMr[] = [];
  try {
    if (!gitlabConnects(host)) throw new Error("could not connect to GitLab");
    for (let page = 1; ; page++) {
      const got = glabApi(
        host,
        `merge_requests?scope=created_by_me&state=all&created_after=${since}T00:00:00Z` + `&per_page=100&page=${page}`,
      ) as GitlabMr[];
      mrs.push(...got);
      if (got.length < 100) break;
    }
  } catch (e) {
    const kept = readPart<GitlabKept>("gitlab");
    const got =
      kept && Object.hasOwn(kept, key)
        ? kept[key]
        : fs.existsSync(old)
          ? (JSON.parse(fs.readFileSync(old, "utf8")) as GitlabKept[string])
          : undefined;
    if (got) {
      log(`GitLab unreachable: the merge requests of ${got.when} again`);
      return [got.mrs, got.releases];
    }
    log(
      `GitLab unreachable (${String((e as Error).message ?? e)
        .split(/\s+/)
        .filter(Boolean)
        .join(" ")
        .slice(0, 80)}): merge requests skipped`,
    );
    return [[], []];
  }
  const state: Record<string, "OPEN" | "MERGED"> = { opened: "OPEN", merged: "MERGED" };
  const projectOf = (url: string) => after(url.split("/-/")[0], host + "/");
  const out = mrs.map((m): MergeRequest => ({
    repo: shortRepo(projectOf(m.web_url)),
    number: m.iid,
    title: m.title,
    url: m.web_url,
    createdAt: m.created_at,
    mergedAt: m.merged_at ?? null,
    closedAt: m.closed_at || m.merged_at || null,
    state: state[m.state] ?? "CLOSED",
    isDraft: Boolean(m.draft),
    ...(m.source_branch && { headRefName: m.source_branch }),
    gitlab: true,
  }));
  const inUrl = new Pattern(escapePattern(host) + String.raw`[:/](.+?)(?:\.git)?/?$`);
  const paths = new Set(mrs.map((m) => projectOf(m.web_url)));
  for (const r of localRepos) {
    const m = inUrl.search(r.url || "");
    if (m) paths.add(m[1]);
  }
  const releases: Release[] = [];
  for (const p of sorted(paths)) {
    let rels: { released_at?: string; created_at?: string; tag_name: string; author?: { username?: string } }[];
    try {
      rels = glabApi(host, `projects/${quote(p)}/releases?per_page=100`) as typeof rels;
    } catch {
      continue;
    }
    for (const rel of rels) {
      const t = rel.released_at || rel.created_at;
      if (t && t >= since) {
        releases.push({
          repo: shortRepo(p),
          tag: rel.tag_name,
          t,
          url: `https://${host}/${p}/-/releases/${rel.tag_name}`,
          by: rel.author?.username ?? "",
        });
      }
    }
  }
  const now = localDay(Date.now() / 1000);
  if (writePart("gitlab", { ...readPart<GitlabKept>("gitlab"), [key]: { when: now, mrs: out, releases } }))
    fs.rmSync(old, { force: true });
  return [out, releases];
}
