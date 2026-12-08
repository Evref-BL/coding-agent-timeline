// Pull requests, merge requests and releases: GitHub through gh, GitLab
// through glab.
import fs from "node:fs";
import path from "node:path";
import { run, sameRepo } from "./git.ts";
import type { Repo } from "./git.ts";
import { log } from "./log.ts";
import { opener, unquoted } from "./shell.ts";
import { Pattern, escapePattern, sorted, strip } from "./text.ts";
import { dayNumber, dayText, localDay, when } from "./time.ts";

export const PR_URL = new Pattern(String.raw`https://github\.com/([\w.-]+/[\w.-]+)/pull/(\d+)`);
export const MR_URL = new Pattern(String.raw`https://[\w.-]+/([\w./-]+?)/-/merge_requests/(\d+)`);

/** A command that opens a pull request or a merge request. */
export const OPENING = /\bgh\s+pr\s+create\b|\bglab\s+mr\s+create\b/;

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

const sleep = (s: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, s * 1000);

function ghEnv(user: string): NodeJS.ProcessEnv {
  const env = { ...process.env };
  const r = run("gh", ["auth", "token", "--user", user], { timeout: 30 });
  const tok = r.error ? "" : strip(r.stdout);
  if (tok) env.GH_TOKEN = tok;
  return env;
}

const GQL = `query($q:String!,$after:String){search(query:$q,type:ISSUE,first:100,after:$after){
      issueCount pageInfo{hasNextPage endCursor}
      nodes{... on PullRequest{number title url createdAt mergedAt closedAt state isDraft additions deletions
        headRefName repository{nameWithOwner}}}}}`;

function searchPrs(env: NodeJS.ProcessEnv, query: string): GithubPr[] {
  const prs: GithubPr[] = [];
  let after: string | null = null;
  for (;;) {
    const args = ["api", "graphql", "-f", `query=${GQL}`, "-f", `q=${query}`];
    if (after) args.push("-f", `after=${after}`);
    let r = run("gh", args, { env, timeout: 120 });
    for (let attempt = 1; attempt < 4 && (r.error || r.status !== 0); attempt++) {
      sleep(5 * attempt);
      r = run("gh", args, { env, timeout: 120 });
    }
    if (r.error || r.status !== 0) {
      log(`GitHub pull requests skipped (${query}): ${strip(r.stderr).slice(0, 200)}`);
      break;
    }
    const data: {
      issueCount: number;
      pageInfo: { hasNextPage: boolean; endCursor: string };
      nodes: (GithubPr | null)[];
    } = JSON.parse(r.stdout).data.search;
    if (data.issueCount > 1000 && !after) log(`more than 1000 pull requests for ${query}: only 1000 kept`);
    prs.push(...data.nodes.filter((p) => p !== null));
    if (!data.pageInfo.hasNextPage) break;
    after = data.pageInfo.endCursor;
  }
  return prs;
}

/** The user's pull requests created since `since`, and with `opened` those
 * created before and still open or closed since; and the releases since
 * then of their repositories and of the local ones on GitHub. */
export function readGithub(since: string, localRepos: Repo[], user: string, opened = false): [GithubPr[], Release[]] {
  if (!which("gh")) {
    log("gh is not installed: GitHub's pull requests and releases skipped");
    return [[], []];
  }
  const env = ghEnv(user);
  let prs: GithubPr[] = [];
  // Search answers 1000 results at most: ask a week at a time.
  const today = dayNumber(localDay(Date.now() / 1000))!;
  for (let day = dayNumber(since)!; day <= today;) {
    const end = Math.min(day + 6, today);
    prs.push(...searchPrs(env, `author:${user} is:pr created:${dayText(day)}..${dayText(end)}`));
    day = end + 1;
  }
  if (opened)
    // Those opened before and still open, or closed since.
    for (const q of [`is:open created:<${since}`, `created:<${since} updated:>=${since}`])
      prs.push(...searchPrs(env, `author:${user} is:pr ${q}`));
  const seen = new Set<string>();
  prs = prs.filter((p) => !seen.has(p.url) && seen.add(p.url));
  const repos = new Set(prs.map((p) => p.repository.nameWithOwner));
  for (const r of localRepos) if (r.url.includes("github.com")) repos.add(r.name);
  const releases: Release[] = [];
  for (const repo of sorted(repos)) {
    const r = run("gh", ["api", `repos/${repo}/releases?per_page=100`], { env, timeout: 60 });
    if (r.error || r.status !== 0) continue;
    const rels: { published_at?: string; tag_name: string; html_url: string; author?: { login?: string } }[] =
      JSON.parse(r.stdout);
    for (const rel of rels) {
      if (rel.published_at && rel.published_at >= since) {
        releases.push({
          repo,
          tag: rel.tag_name,
          t: when(rel.published_at),
          url: rel.html_url,
          by: rel.author?.login ?? "",
        });
      }
    }
  }
  return [prs, releases];
}

/** What GitLab's API answers at `p`, as JSON: its shape is the caller's to say. */
function glabApi(host: string, p: string, timeout = 60): unknown {
  const r = run("glab", ["api", "--hostname", host, p], { timeout });
  if (r.error) throw r.error;
  if (r.status !== 0) throw new Error(strip(r.stderr || r.stdout).slice(0, 200));
  return JSON.parse(r.stdout);
}

/** A path's characters escaped for a URL, `/` among them. */
const quote = (s: string) =>
  encodeURIComponent(s).replace(/[!'()*]/g, (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase());

/** The part of a string after the first `sep`, else all of it. */
const after = (s: string, sep: string) => {
  const i = s.indexOf(sep);
  return i < 0 ? s : s.slice(i + sep.length);
};

/** The user's merge requests and the GitLab projects' releases. When GitLab
 * does not answer, as off a company network, the last answer it gave, kept
 * in `.gitlab.json` in `dir`. */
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

export function readGitlab(since: string, localRepos: Repo[], host: string, dir: string): [MergeRequest[], Release[]] {
  const cache = path.join(dir, ".gitlab.json");
  let mrs: GitlabMr[] = [];
  try {
    glabApi(host, "version", 20);
    for (let page = 1; ; page++) {
      const got = glabApi(
        host,
        `merge_requests?scope=created_by_me&state=all&created_after=${since}T00:00:00Z` + `&per_page=100&page=${page}`,
      ) as GitlabMr[];
      mrs.push(...got);
      if (got.length < 100) break;
    }
  } catch (e) {
    if (fs.existsSync(cache)) {
      const got: { when: string; mrs: MergeRequest[]; releases: Release[] } = JSON.parse(
        fs.readFileSync(cache, "utf8"),
      );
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
  fs.writeFileSync(cache, JSON.stringify({ when: localDay(Date.now() / 1000), mrs: out, releases }));
  return [out, releases];
}
