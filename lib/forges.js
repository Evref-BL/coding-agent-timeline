// Pull requests, merge requests and releases: GitHub through gh, GitLab
// through glab.
import fs from "node:fs";
import path from "node:path";
import { run } from "./git.js";
import { Pattern, escapePattern, sorted, strip } from "./text.js";
import { dayNumber, dayText, localDay, when } from "./time.js";

export const PR_URL = new Pattern(String.raw`https://github\.com/([\w.-]+/[\w.-]+)/pull/(\d+)`);
export const MR_URL = new Pattern(String.raw`https://[\w.-]+/([\w./-]+?)/-/merge_requests/(\d+)`);

const log = (s) => process.stderr.write(s + "\n");

/** A GitLab project named like a repository names its clone: its last two
 * segments. */
export const shortRepo = (p) => p.replace(/^\/+|\/+$/g, "").split("/").slice(-2).join("/");

/** Where a command is on the PATH, or null. */
function which(cmd) {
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

const sleep = (s) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, s * 1000);

function ghEnv(user) {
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

function searchPrs(env, query) {
  const prs = [];
  let after = null;
  for (;;) {
    const args = ["api", "graphql", "-f", `query=${GQL}`, "-f", `q=${query}`];
    if (after) args.push("-f", `after=${after}`);
    let r;
    for (let attempt = 0; attempt < 4; attempt++) {
      r = run("gh", args, { env, timeout: 120 });
      if ((!r.error && r.status === 0) || attempt === 3) break;
      sleep(5 * (attempt + 1));
    }
    if (r.error || r.status !== 0) {
      log(`GitHub pull requests skipped (${query}): ${strip(r.stderr).slice(0, 200)}`);
      break;
    }
    const data = JSON.parse(r.stdout).data.search;
    if (data.issueCount > 1000 && !after) log(`more than 1000 pull requests for ${query}: only 1000 kept`);
    prs.push(...data.nodes.filter(Boolean));
    if (!data.pageInfo.hasNextPage) break;
    after = data.pageInfo.endCursor;
  }
  return prs;
}

/** The user's pull requests, and the releases of their repositories and of
 * the local ones on GitHub. */
export function readGithub(since, localRepos, user) {
  if (!which("gh")) {
    log("gh is not installed: GitHub's pull requests and releases skipped");
    return [[], []];
  }
  const env = ghEnv(user);
  let prs = [];
  // Search answers 1000 results at most: ask a week at a time.
  const today = dayNumber(localDay(Date.now() / 1000));
  for (let day = dayNumber(since); day <= today;) {
    const end = Math.min(day + 6, today);
    prs.push(...searchPrs(env, `author:${user} is:pr created:${dayText(day)}..${dayText(end)}`));
    day = end + 1;
  }
  const seen = new Set();
  prs = prs.filter((p) => !seen.has(p.url) && seen.add(p.url));
  const repos = new Set(prs.map((p) => p.repository.nameWithOwner));
  for (const r of localRepos) if (r.url.includes("github.com")) repos.add(r.name);
  const releases = [];
  for (const repo of sorted(repos)) {
    const r = run("gh", ["api", `repos/${repo}/releases?per_page=100`], { env, timeout: 60 });
    if (r.error || r.status !== 0) continue;
    for (const rel of JSON.parse(r.stdout)) {
      if (rel.published_at && rel.published_at >= since) {
        releases.push({ repo, tag: rel.tag_name, t: when(rel.published_at), url: rel.html_url, by: rel.author?.login ?? "" });
      }
    }
  }
  return [prs, releases];
}

function glabApi(host, p, timeout = 60) {
  const r = run("glab", ["api", "--hostname", host, p], { timeout });
  if (r.error) throw r.error;
  if (r.status !== 0) throw new Error(strip(r.stderr || r.stdout).slice(0, 200));
  return JSON.parse(r.stdout);
}

/** A path's characters escaped for a URL, `/` among them. */
const quote = (s) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase());

/** The part of a string after the first `sep`, else all of it. */
const after = (s, sep) => {
  const i = s.indexOf(sep);
  return i < 0 ? s : s.slice(i + sep.length);
};

/** The user's merge requests and the GitLab projects' releases. When GitLab
 * does not answer, as off a company network, the last answer it gave, kept
 * in `.gitlab.json` in `dir`. */
export function readGitlab(since, localRepos, host, dir) {
  const cache = path.join(dir, ".gitlab.json");
  let mrs = [];
  try {
    glabApi(host, "version", 20);
    for (let page = 1; ; page++) {
      const got = glabApi(host, `merge_requests?scope=created_by_me&state=all&created_after=${since}T00:00:00Z` +
        `&per_page=100&page=${page}`);
      mrs.push(...got);
      if (got.length < 100) break;
    }
  } catch (e) {
    if (fs.existsSync(cache)) {
      const got = JSON.parse(fs.readFileSync(cache, "utf8"));
      log(`GitLab unreachable: the merge requests of ${got.when} again`);
      return [got.mrs, got.releases];
    }
    log(`GitLab unreachable (${String(e.message ?? e).split(/\s+/).filter(Boolean).join(" ").slice(0, 80)}): merge requests skipped`);
    return [[], []];
  }
  const state = { opened: "OPEN", merged: "MERGED" };
  const projectOf = (url) => after(url.split("/-/")[0], host + "/");
  const out = mrs.map((m) => ({
    repo: shortRepo(projectOf(m.web_url)), number: m.iid, title: m.title, url: m.web_url,
    createdAt: m.created_at, mergedAt: m.merged_at ?? null,
    closedAt: m.closed_at || m.merged_at || null,
    state: state[m.state] ?? "CLOSED", isDraft: Boolean(m.draft), gitlab: true,
  }));
  const inUrl = new Pattern(escapePattern(host) + String.raw`[:/](.+?)(?:\.git)?/?$`);
  const paths = new Set(mrs.map((m) => projectOf(m.web_url)));
  for (const r of localRepos) {
    const m = inUrl.search(r.url || "");
    if (m) paths.add(m[1]);
  }
  const releases = [];
  for (const p of sorted(paths)) {
    let rels;
    try {
      rels = glabApi(host, `projects/${quote(p)}/releases?per_page=100`);
    } catch {
      continue;
    }
    for (const rel of rels) {
      const t = rel.released_at || rel.created_at;
      if (t && t >= since) {
        releases.push({ repo: shortRepo(p), tag: rel.tag_name, t, url: `https://${host}/${p}/-/releases/${rel.tag_name}`,
          by: rel.author?.username ?? "" });
      }
    }
  }
  fs.writeFileSync(cache, JSON.stringify({ when: localDay(Date.now() / 1000), mrs: out, releases }));
  return [out, releases];
}
