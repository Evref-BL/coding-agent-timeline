// The repositories under the sessions' folders and the author's commits in
// them.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { baseName } from "./calls.ts";
import { BuildError } from "./errors.ts";
import { log } from "./log.ts";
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
  // A clone of a local folder is named after that folder's origin; one in a
  // folder that does not answer, after its own.
  if (path.isAbsolute(local) && depth < 3 && answers(local) && isDir(local)) return repoName(local, depth + 1);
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

/** File systems on a disk of this machine, which answer while it runs. */
const LOCAL_FS = new Set([
  "apfs",
  "hfs",
  "ext2",
  "ext3",
  "ext4",
  "xfs",
  "btrfs",
  "zfs",
  "f2fs",
  "bcachefs",
  "ntfs",
  "ntfs3",
  "exfat",
  "vfat",
  "msdos",
  "ufs",
  "ffs",
  "tmpfs",
  "overlay",
]);

/** The folders a mount table names a file system mounted on that may not
 * answer: any not known to be on a local disk, such as a network share, a
 * FUSE or an automounted one. A bind mount has the type of what it shows.
 * The table is Linux's /proc/self/mounts, with its octal escapes, or what
 * `mount` prints on macOS and the BSDs: `DEVICE on FOLDER (TYPE, OPTIONS)`,
 * or `DEVICE on FOLDER type TYPE (OPTIONS)`. */
export function parseMounts(table: string, form: "proc" | "mount"): Set<string> {
  const out = new Set<string>();
  for (const line of table.split("\n")) {
    let at: string | undefined, type: string | undefined;
    if (form === "proc") {
      const f = line.split(" ");
      at = f[1]?.replace(/\\([0-7]{3})/g, (_, o: string) => String.fromCharCode(parseInt(o, 8)));
      type = f[2];
    } else {
      // A folder is absolute: a device named with " on " stays the device's.
      const m = /^.+? on (\/.*?)(?: type (\S+))? \(([^,()]*)[^()]*\)$/.exec(line.trimEnd());
      at = m?.[1];
      type = m?.[2] ?? m?.[3];
    }
    if (at && type && !LOCAL_FS.has(type.trim().toLowerCase())) out.add(at);
  }
  return out;
}

/** The folders a file system that may not answer is mounted on, from this
 * system's mount table; none where it has none to read, as on Windows. */
export function mountPoints(): Set<string> {
  if (process.platform === "win32") return new Set();
  try {
    return parseMounts(fs.readFileSync("/proc/self/mounts", "utf8"), "proc");
  } catch {
    const r = run("/sbin/mount", [], { timeout: 10 });
    return r.error || r.status !== 0 ? new Set() : parseMounts(r.stdout, "mount");
  }
}

/** A folder as the system names it, links followed; as given where it cannot
 * be told. */
const realOf = (p: string) => {
  try {
    return fs.realpathSync.native(p);
  } catch {
    return p;
  }
};

/** A folder without macOS's path to the Data volume, which names the same
 * folder. */
const dataless = (p: string) => {
  if (process.platform !== "darwin") return p;
  const data = "/System/Volumes/Data";
  return p === data ? "/" : p.startsWith(data + "/") ? p.slice(data.length) : p;
};

/** A folder's name as compared with another: without macOS's Data volume
 * path, and in one case where the file system usually ignores it. */
const folderKey = (p: string) => {
  const d = dataless(p);
  return process.platform === "darwin" || process.platform === "win32" ? d.toLowerCase() : d;
};

/** Whether folder key `p` is `dir` or in it. */
const within = (p: string, dir: string) => p === dir || p.startsWith(dir.endsWith(path.sep) ? dir : dir + path.sep);

/** The account's home folder, which macOS guards whatever HOME says. */
function accountHome(): string {
  if (process.platform === "darwin")
    try {
      return os.userInfo().homedir;
    } catch {
      // No account entry: HOME's.
    }
  return os.homedir();
}

/** The folders whose answers tell whether a look into `p` can wait for good:
 * each of `mounts` holding it, outermost first; and, as macOS grants access,
 * the home folder's own folder it is in, or an app's folder in Library, each
 * granted alone; else a volume; else its root's first folder. */
export function grantsOf(p: string, home: string, mounts: Iterable<string>): string[] {
  const at = dataless(path.resolve(p));
  const key = folderKey(at);
  const grants = [...mounts].filter((m) => within(key, folderKey(m))).sort((x, y) => x.length - y.length);
  const root = path.parse(at).root;
  const parts = at.slice(root.length).split(path.sep).filter(Boolean);
  const named = (n: number) => root + parts.slice(0, n).join(path.sep);
  const homeKey = folderKey(dataless(home));
  const homeParts = home.split(path.sep).filter(Boolean).length;
  const is = (i: number, name: string) => folderKey(parts[i] ?? "") === folderKey(name);
  const grant =
    key !== homeKey && within(key, homeKey)
      ? named(homeParts + (is(homeParts, "Library") ? 3 : 1))
      : named(is(0, "Volumes") ? 2 : 1);
  if (!grants.some((g) => folderKey(g) === folderKey(grant))) grants.push(grant);
  return grants;
}

// Says `ready`, then looks into each folder it is given at once and says
// `INDEX CODE` of each as it answers: ok, or the error's code.
const LOOK = String.raw`const fs = require("node:fs");
fs.writeSync(1, "ready\n");
const ds = process.argv.slice(1);
let left = ds.length;
const done = (i, c) => { fs.writeSync(1, i + " " + c + "\n"); if (--left === 0) process.exit(0); };
if (!left) process.exit(0);
ds.forEach((d, i) => fs.opendir(d, (e, h) => {
  if (e) return done(i, e.code || "error");
  h.read((e2) => { h.close(() => {}); done(i, e2 ? e2.code || "error" : "ok"); });
}));`;

// Runs the look in a process group of its own and passes on what it says,
// touching no folder itself: it gives the look `start` milliseconds to say
// `ready`, then `limit` more, then kills its group, says `timeout` and
// ends, even when a look the kill cannot end still holds its pipe.
const RELAY = String.raw`const fs = require("node:fs");
const [limit, start, look, ...dirs] = process.argv.slice(1);
const child = require("node:child_process").spawn(process.execPath, ["--input-type=commonjs", "-e", look, ...dirs], { detached: true, stdio: ["ignore", "pipe", "ignore"] });
const end = () => { try { process.kill(-child.pid, "SIGKILL"); } catch {} fs.writeSync(1, "timeout\n"); process.exit(0); };
let timer = setTimeout(end, Number(start)), head = "";
child.stdout.on("data", (b) => {
  fs.writeSync(1, b);
  if (head === null) return;
  head += b;
  if (head.length < 6) return;
  if (head.startsWith("ready\n")) { clearTimeout(timer); timer = setTimeout(end, Number(limit)); }
  head = null;
});
child.stdout.on("end", () => process.exit(0));
child.on("error", () => process.exit(2));`;

/** Which folders answer a look into them within `limit` milliseconds, asked
 * of a child process all at once. On macOS, looking into a folder its
 * privacy settings guard (Documents, Music, a network volume, another app's
 * data) without leave waits for the answer to a prompt that may never show;
 * a network or FUSE mount whose server is gone never answers; no time limit
 * stops either in this process, and a kill may not end it in a child. The
 * look runs under a relay that ends at the limit whatever the look does. A
 * folder that answered, with an error or not, is true; one that did not,
 * false. A look that does not start within `start` milliseconds leaves
 * every folder false. Where no child could run, or the look ended without
 * saying, why. `look` is the child's script, for tests. */
export function answering(dirs: string[], limit = 4000, start = 20000, look = LOOK): Map<string, boolean> | string {
  if (!dirs.length) return new Map();
  const r = spawnSync(
    process.execPath,
    ["--input-type=commonjs", "-e", RELAY, String(limit), String(start), look, ...dirs],
    {
      // The relay touches no folder: past this, it is stuck as no child is.
      timeout: start + limit + 10000,
      killSignal: "SIGKILL",
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      windowsHide: true,
      env: { ...process.env, NODE_OPTIONS: "", UV_THREADPOOL_SIZE: String(Math.min(1024, Math.max(4, dirs.length))) },
    },
  );
  const lines = (r.stdout ?? "").split("\n");
  const said = new Set(lines.flatMap((l) => /^(\d+) \S+$/.exec(l)?.[1] ?? []).map(Number));
  const timedOut = lines.includes("timeout") || (r.error as NodeJS.ErrnoException | undefined)?.code === "ETIMEDOUT";
  if (r.error && !timedOut) return (r.error as NodeJS.ErrnoException).code ?? r.error.message;
  if (said.size === dirs.length) return new Map(dirs.map((d) => [d, true]));
  if (!timedOut) return `the check ended with ${r.status ?? r.signal}`;
  if (lines[0] === "ready") return new Map(dirs.map((d, i) => [d, said.has(i)]));
  log(`folders not looked into: the check did not start within ${start / 1000} s`);
  return new Map(dirs.map((d) => [d, false]));
}

/** Whether a folder answers a look into it, as `answering` tells; true
 * where nothing can tell, and on Windows. */
export function answers(dir: string): boolean {
  if (process.platform === "win32") return true;
  const got = answering([dir]);
  return typeof got === "string" || got.get(dir) !== false;
}

/** The repositories in the folders and two levels below them: their git
 * folder, and their top. The walk never waits for good: it looks into a
 * folder only once the folders its access hangs on (`grantsOf`), and a
 * folder worked in itself, have answered `answer`, asked once a level for
 * those not known; and runs git in a repository only once its git folder
 * has too. A folder that did not answer is left out, with a line saying
 * so. On Windows nothing is asked. */
export function findRepos(
  cwds: Iterable<string>,
  skipDirs: Set<string>,
  mounts: Set<string> = mountPoints(),
  answer: (dirs: string[]) => Map<string, boolean> | string = answering,
): Map<string, string> {
  const mountKeys = new Set([...mounts].map(folderKey));
  const holding = new Set([...mountKeys].map((m) => path.dirname(m)));
  const home = accountHome();
  const known = new Map<string, boolean>();
  const grants = (p: string) => grantsOf(p, home, mounts);
  /** Asks the folders not known yet, in one go. */
  const ask = (folders: string[]) => {
    if (process.platform === "win32") return;
    const asked = [...new Set(folders)].filter((f) => !known.has(f));
    if (!asked.length) return;
    const got = answer(asked);
    if (typeof got === "string") log(`folders looked into unchecked: the check could not run (${got})`);
    for (const f of asked) known.set(f, typeof got === "string" || got.get(f) !== false);
  };
  /** The folder `p`'s access hangs on that did not answer, if any. */
  const silent = (p: string) => grants(p).find((g) => known.get(g) === false);
  /** Of `folders`, those that answered with all their access hangs on: what
   * it hangs on first, so a folder that cannot answer is not asked; then
   * each itself, which a link in it leads on from. */
  const reach = (folders: string[]) => {
    ask(folders.flatMap(grants));
    ask(folders.filter((f) => !silent(f)));
    return folders.filter((f) => !silent(f) && known.get(f) !== false);
  };
  // The folders that did not answer, with how many worked in each holds.
  const left = new Map<string, number>();
  const leave = (g: string, worked: number) => left.set(g, (left.get(g) ?? 0) + worked);
  // The folders sessions worked in, where they are written, then where the
  // system names them.
  const given = [...new Set([...cwds].map((c) => path.resolve(c)))];
  const reached = new Set(reach(given));
  const named = new Map<string, string>();
  for (const c of given) {
    if (!reached.has(c)) leave(silent(c) ?? c, 1);
    else if (isDir(c)) named.set(c, realOf(c));
  }
  ask([...named.values()].flatMap(grants));
  for (const [c, real] of named) {
    const g = silent(real);
    if (g) {
      named.delete(c);
      leave(g, 1);
    }
  }
  const candidates = new Set<string>(named.keys());
  // Level by level: each folder, and its name as the system gives it; a
  // folder listed is no link, so its own is its parent's and its name.
  let level: [string, string][] = [...named];
  for (let depth = 0; level.length; depth++) {
    const next: [string, string][] = [];
    for (const [dir, real] of level) {
      let names: string[], isFolder: (name: string) => boolean;
      try {
        if (holding.has(folderKey(real))) {
          // A listing with types looks into an entry whose file system
          // gives none, a mount too: names only, then a look at each but
          // the mounts, which their answer says whether to enter.
          names = fs.readdirSync(dir);
          isFolder = (name) => {
            try {
              return fs.lstatSync(join(dir, name)).isDirectory();
            } catch {
              return false;
            }
          };
        } else {
          const entries = fs.readdirSync(dir, { withFileTypes: true });
          const folders = new Set(entries.filter((e) => e.isDirectory()).map((e) => e.name));
          names = entries.map((e) => e.name);
          isFolder = (name) => folders.has(name);
        }
      } catch {
        continue;
      }
      if (names.includes(".git")) candidates.add(dir);
      if (depth >= 2) continue;
      for (const name of names) {
        if (skipDirs.has(name) || name.startsWith(".")) continue;
        const own = join(real, name);
        if (mountKeys.has(folderKey(own)) || isFolder(name)) next.push([join(dir, name), own]);
      }
    }
    ask(next.flatMap(([, real]) => grants(real)));
    level = next.filter(([, real]) => {
      const g = silent(real);
      if (g) leave(g, 0);
      return !g;
    });
  }
  // A worktree's or a submodule's git folder may be elsewhere: git reads
  // it, so it must answer too.
  const gitDirs = new Map<string, string>();
  for (const c of candidates) {
    try {
      const link = /^gitdir: (.+)$/m.exec(fs.readFileSync(join(c, ".git"), "utf8"));
      if (link) gitDirs.set(c, path.resolve(c, link[1].trim()));
    } catch {
      // A git folder, or none: git looks up from here.
    }
  }
  const reachedGit = new Set(reach([...gitDirs.values()]));
  for (const [c, d] of gitDirs)
    if (!reachedGit.has(d)) {
      candidates.delete(c);
      leave(silent(d) ?? d, 0);
    }
  const shown = (g: string) => (g.startsWith(home + path.sep) ? "~" + g.slice(home.length) : g);
  const listed = (ls: [string, number][]) =>
    ls.map(([g, n]) => (n ? `${shown(g)} (${n} folder${n === 1 ? "" : "s"} worked in)` : shown(g))).join(", ");
  const [deadMounts, kept] = [true, false].map((m) => [...left].filter(([g]) => mountKeys.has(folderKey(g)) === m));
  if (deadMounts.length)
    log(`not looked into: ${listed(deadMounts)}: no answer within 4 s, as from a network mount whose server is gone`);
  if (kept.length)
    log(
      `not looked into: ${listed(kept)}: no answer within 4 s` +
        (process.platform === "darwin"
          ? ", as when macOS's privacy settings keep them from the app running the build: allow it in System Settings > Privacy & Security > Files and Folders"
          : ""),
    );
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
