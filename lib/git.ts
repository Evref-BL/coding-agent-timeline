// The repositories under the sessions' folders and the author's commits in
// them.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { baseName } from "./calls.ts";
import { BuildError } from "./errors.ts";
import { when } from "./time.ts";
import { Pattern, cut, escapePattern, sorted, strip, stripChars } from "./text.ts";

// git, with options such as -C <dir> or -c <key=value> before its command.
export const GIT_OPTS = String.raw`\bgit(?:\s+(?:-[Cc]\s+\S+|--?[\w-]+(?:=\S+)?))*\s+`;
export const GIT_COMMIT = new Pattern(GIT_OPTS + String.raw`commit\b`);
export const COMMIT_OUT = new Pattern(String.raw`^\[([^\]\n]+?) ([0-9a-f]{7,40})\] `, "m");

/** A command's output, line breaks as \n, or "" when it could not run. */
export function run(
  cmd: string,
  args: string[],
  { cwd, env, timeout = 60 }: { cwd?: string; env?: NodeJS.ProcessEnv; timeout?: number } = {},
) {
  const r = spawnSync(cmd, args, {
    cwd,
    env,
    encoding: "utf8",
    timeout: timeout * 1000,
    maxBuffer: 1 << 30,
    windowsHide: true,
  });
  return { ...r, stdout: (r.stdout ?? "").replace(/\r\n?/g, "\n"), stderr: (r.stderr ?? "").replace(/\r\n?/g, "\n") };
}

export function git(args: string[], cwd: string): string {
  const r = run("git", args, { cwd });
  return r.error ? "" : r.stdout;
}

const isDir = (p: string) => {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
};

const REMOTE_NAME = new Pattern(String.raw`[:/]([\w.-]+/[\w.-]+?)(?:\.git)?/?$`);

/** owner/name from the origin remote, following a clone of a local clone,
 * and the remote. */
export function repoName(cwd: string, depth = 0): [name: string, url: string] {
  const url = strip(git(["remote", "get-url", "origin"], cwd));
  const local = url.startsWith("file://") ? url.slice(7) : url;
  if (path.isAbsolute(local) && isDir(local) && depth < 3) return repoName(local, depth + 1);
  const m = REMOTE_NAME.search(url);
  return [m ? m[1] : baseName(cwd.replace(/\/+$/, "")), url];
}

const REMOTE = new Pattern(
  String.raw`^(?:[a-z+]+://)?(?:[^@/]+@)?([^/:?#]+)(?::\d+)?[:/]([\w.~/-]+?)(?:\.git)?/?(?:[?#].*)?$`,
);

/** Where the forge of a remote shows a commit, the hash to append, or null:
 * GitHub, or GitLab (the configured host, or one named so). */
export function commitUrl(remote: string, gitlabHost: string | undefined): string | null {
  // Neither the credentials nor a query string go into the link.
  const m = REMOTE.match(remote);
  if (!m) return null;
  let host = m[1].toLowerCase();
  const p = m[2];
  // SSH through port 443 has hosts of its own.
  host =
    ({ "ssh.github.com": "github.com", "altssh.gitlab.com": "gitlab.com" } as Record<string, string>)[host] ?? host;
  if (host === "github.com") return `https://${host}/${p}/commit/`;
  if (host === (gitlabHost || "").toLowerCase() || host.includes("gitlab")) return `https://${host}/${p}/-/commit/`;
  return null;
}

const join = (a: string, b: string) => (a.endsWith(path.sep) ? a + b : a + path.sep + b);

/** The repositories under the folders and two levels below them: their git
 * folder, and their top. */
export function findRepos(cwds: Iterable<string>, skipDirs: Set<string>): Map<string, string> {
  const roots = new Set([...cwds].filter(isDir));
  const candidates = new Set<string>();
  for (const r of roots) {
    candidates.add(r);
    const todo = [r];
    while (todo.length) {
      const dir = todo.pop()!;
      let entries;
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        continue;
      }
      if (entries.some((e) => e.name === ".git")) candidates.add(dir);
      if (dir.slice(r.length).split(path.sep).length - 1 >= 2) continue;
      for (const e of entries) {
        if (e.isDirectory() && !skipDirs.has(e.name) && !e.name.startsWith(".")) todo.push(join(dir, e.name));
      }
    }
  }
  const repos = new Map<string, string>();
  for (const c of sorted(candidates)) {
    const out = git(["rev-parse", "--show-toplevel", "--git-common-dir"], c).split("\n");
    if (out.length < 2 || !out[0]) continue;
    // git writes its paths with `/` on Windows too: in the system's own form,
    // they compare with the sessions' folders.
    const common = path.resolve(c, out[1]);
    if (!repos.has(common)) repos.set(common, path.resolve(out[0]));
  }
  return repos;
}

/** config.json's `author`, else git's own user.name and user.email; where
 * neither names one, any author if `anyone`, else a BuildError. */
export function authorPattern(config: { author?: string }, cwd: string, anyone = false): Pattern {
  let pat = config.author;
  if (!pat) {
    const names = ["user.name", "user.email"].map((key) => strip(git(["config", key], cwd)));
    if (!names.some(Boolean) && anyone) return new Pattern("", "i");
    if (!names.some(Boolean))
      throw new BuildError("config.json names no author, and git has no user.name or user.email");
    pat = "^(?:" + names.filter(Boolean).map(escapePattern).join("|") + ")$";
  }
  return new Pattern(pat, "i");
}

/** The author's commits since `since`, once each, by repository: clones and
 * worktrees of one repository count as one, named after its remote. */
/** A repository the author committed to: its name, top folder, remote, and
 * the folders' names and tops of its clones and worktrees. */
export interface Repo {
  name: string;
  path: string;
  url: string;
  dirs: Set<string>;
  tops: Set<string>;
}

/** Whether a repository's name, owner/name, is the one `wanted` names, as
 * owner/name or name, in any case. */
export function sameRepo(name: string, wanted: string): boolean {
  const n = name.toLowerCase(),
    w = wanted.trim().toLowerCase();
  return n === w || n.endsWith("/" + w);
}

/** A commit: written, committed, repository, hash, subject. */
export type Commit = [t: number, ct: number, repo: number, sha: string, subject: string];

export function readGit(cwds: Iterable<string>, since: string, me: Pattern, skipDirs: Set<string>): [Repo[], Commit[]] {
  const repos = findRepos(cwds, skipDirs);
  const names: Repo[] = [],
    nidx = new Map<string, number>(),
    commits: Commit[] = [],
    seen = new Set<string>();
  for (const top of repos.values()) {
    const out = git(
      [
        "log",
        "--exclude=refs/stash",
        "--all",
        `--since=${since}T00:00`,
        "--format=%H%x1f%aI%x1f%cI%x1f%an%x1f%ae%x1f%s%x1e",
      ],
      top,
    );
    const mine: [number, number, string, string][] = [];
    for (const rec of out.split("\x1e")) {
      const f = stripChars(rec, "\n").split("\x1f");
      if (f.length < 6 || seen.has(f[0])) continue;
      if (!(me.search(f[3]) || me.search(f[4]))) continue;
      seen.add(f[0]);
      mine.push([when(f[1]), when(f[2]), f[0], cut(f[5], 160)]);
    }
    if (!mine.length) continue;
    const [name, url] = repoName(top);
    const key = name.toLowerCase();
    if (!nidx.has(key)) {
      nidx.set(key, names.length);
      names.push({ name, path: top, url, dirs: new Set(), tops: new Set() });
    }
    const r = nidx.get(key)!;
    names[r].dirs.add(baseName(top));
    names[r].tops.add(top);
    for (const [t, ct, sha, subj] of mine) commits.push([t, ct, r, sha, subj]);
  }
  return [names, commits];
}
