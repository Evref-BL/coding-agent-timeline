// The repositories under the sessions' folders and the author's commits in
// them.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { baseName } from "./calls.ts";
import { BuildError } from "./errors.ts";
import { readPart, writePart } from "./forge-cache.ts";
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

/** What a look into folders asks first: whether each folder, and the
 * folders its access hangs on (`grantsOf`), answer a look (`answering`),
 * asked for those not known, in one go a step; and the folders that did
 * not, left out. On Windows nothing is asked. */
export interface FolderCheck {
  /** The folders `p`'s access hangs on. */
  grants: (p: string) => string[];
  /** Asks the folders not known yet, in one go. */
  ask: (folders: string[]) => void;
  /** The folder `p`'s access hangs on that did not answer, if any. */
  silent: (p: string) => string | undefined;
  /** Of `folders`, those that answered with all their access hangs on:
   * what it hangs on first, so a folder that cannot answer is not asked;
   * then each itself, which a link in it leads on from. */
  reach: (folders: string[]) => string[];
  /** Whether `p` itself answered: undefined where it was not asked. */
  answered: (p: string) => boolean | undefined;
  /** Whether `p` and all its access hangs on answered when asked. */
  reached: (p: string) => boolean;
  /** Leaves `g` out, with `worked` more folders worked in it. */
  leave: (g: string, worked: number) => void;
  /** The folders left out, with how many worked in each holds. */
  readonly left: Map<string, number>;
  /** The mounts, as compared. */
  readonly mountKeys: Set<string>;
}

// The most a child is given to look into, in characters: far below what
// any system takes as arguments.
const ASK_CHARS = 100_000;

/** What tells which folders answer a look: a map of each to whether it
 * did, or why it could not tell. */
export type Answer = (dirs: string[]) => Map<string, boolean> | string;

/** A check of folders before a look into them, `answer` asking. */
export function folderCheck(mounts: Set<string> = mountPoints(), answer: Answer = answering): FolderCheck {
  const mountKeys = new Set([...mounts].map(folderKey));
  const home = accountHome();
  const known = new Map<string, boolean>();
  const left = new Map<string, number>();
  const grants = (p: string) => grantsOf(p, home, mounts);
  const ask = (folders: string[]) => {
    if (process.platform === "win32") return;
    // A path holding a NUL names no file: nothing to wait on, nor to ask.
    for (const f of folders) if (f.includes("\0")) known.set(f, true);
    const asked = [...new Set(folders)].filter((f) => !known.has(f));
    // A child each for as many as its arguments hold.
    for (let i = 0; i < asked.length;) {
      const part: string[] = [];
      for (let n = 0; i < asked.length && (!part.length || n + asked[i].length < ASK_CHARS); i++) {
        part.push(asked[i]);
        n += asked[i].length + 1;
      }
      const got = answer(part);
      if (typeof got === "string") log(`folders looked into unchecked: the check could not run (${got})`);
      for (const f of part) known.set(f, typeof got === "string" || got.get(f) !== false);
    }
  };
  const silent = (p: string) => grants(p).find((g) => known.get(g) === false);
  const reached = (p: string) => process.platform === "win32" || (!silent(p) && known.get(p) === true);
  return {
    grants,
    ask,
    silent,
    reach: (folders) => {
      ask(folders.flatMap(grants));
      ask(folders.filter((f) => !silent(f)));
      return folders.filter(reached);
    },
    reached,
    answered: (p) => known.get(p),
    leave: (g, worked) => left.set(g, (left.get(g) ?? 0) + worked),
    left,
    mountKeys,
  };
}

/** The folders a check left out, but those in another left out, each as
 * shown: under the home folder, from `~`. */
export function leftOut(check: FolderCheck): string[] {
  const home = accountHome();
  // One spelling of each folder: without the Data volume's path, else the
  // first in order.
  const byKey = new Map<string, string>();
  const order = sorted([...check.left.keys()]).sort((a, b) => Number(dataless(a) !== a) - Number(dataless(b) !== b));
  for (const g of order) if (!byKey.has(folderKey(g))) byKey.set(folderKey(g), g);
  return sorted(
    [...byKey]
      .filter(([k]) => ![...byKey.keys()].some((o) => o !== k && within(k, o)))
      .map(([, g]) => (g.startsWith(home + path.sep) ? "~" + g.slice(home.length) : g)),
  );
}

/** Of the places given, as written, the folders that answered, each with
 * its name as the system gives it, once what that hangs on answered too;
 * with `nearest`, a place that is no folder too, by the nearest folder
 * above it that is, its folder asked with it: where that folder does not
 * answer, it is left out, not the place in it. Those that did not answer
 * are left out, each counted as a folder worked in. */
function realsOf(given: string[], check: FolderCheck, nearest: boolean): Map<string, string> {
  const dirOf = (c: string) => (nearest ? path.dirname(c) : c);
  const reached = new Set(check.reach([...new Set([...given, ...given.map(dirOf)])]));
  const named = new Map<string, string>();
  for (const c of given) {
    if (!reached.has(c)) {
      const up = dirOf(c);
      check.leave(reached.has(up) ? (check.silent(c) ?? c) : (check.silent(up) ?? up), 1);
      continue;
    }
    // The nearest folder that is, past none that did not answer.
    let d = c,
      quiet: string | undefined;
    if (nearest)
      for (; !isDir(d) && path.dirname(d) !== d;) {
        d = path.dirname(d);
        if (check.answered(d) === false) {
          quiet = d;
          break;
        }
      }
    else if (!isDir(d)) continue;
    if (quiet !== undefined) check.leave(quiet, 1);
    else named.set(c, realOf(d));
  }
  check.ask([...named.values()].flatMap(check.grants));
  for (const [c, real] of named) {
    const g = check.silent(real);
    if (g) {
      named.delete(c);
      check.leave(g, 1);
    }
  }
  return named;
}

/** A checkout: its top, and the git folder its `.git` names, where it is a
 * file, as a worktree's or a submodule's is. */
export interface Held {
  top: string;
  gitDir?: string;
}

/** The checkout above each folder, named as the system names it: the
 * nearest folder holding a repository's `.git`, as git looks up for it,
 * past an empty one; null where none is. A worktree's or a submodule's git
 * folder may be elsewhere: git reads it, so it must answer too; a folder
 * whose checkout's git folder did not, or below one that did not answer,
 * is left out of the map. A folder above one that answered is looked
 * into, but one asked that did not answer. */
function checkoutsAbove(reals: Iterable<string>, check: FolderCheck): Map<string, Held | null> {
  // Each folder's top; false past a folder that did not answer, left out.
  const topOf = new Map<string, string | null | false>();
  const above = (real: string) => {
    const seen: string[] = [];
    let top: string | null | false = null;
    for (let up = real, at = ""; up !== at; at = up, up = path.dirname(up)) {
      const was = topOf.get(up);
      if (was !== undefined) {
        top = was;
        break;
      }
      seen.push(up);
      if (check.answered(up) === false) {
        check.leave(up, 0);
        top = false;
        break;
      }
      if (holdsGit(up)) {
        top = up;
        break;
      }
    }
    for (const f of seen) topOf.set(f, top);
    return top;
  };
  const tops = new Map<string, string | null | false>();
  for (const real of reals) tops.set(real, above(real));
  // The git folders elsewhere: that a `.git` file names, or a `.git` link
  // leads to.
  const gitDirs = new Map<string, string>();
  for (const top of new Set(tops.values()))
    if (top)
      try {
        const dot = join(top, ".git");
        if (fs.lstatSync(dot).isSymbolicLink()) gitDirs.set(top, path.resolve(top, fs.readlinkSync(dot)));
        else {
          const link = /^gitdir: (.+)$/m.exec(fs.readFileSync(dot, "utf8"));
          if (link) gitDirs.set(top, path.resolve(top, link[1].trim()));
        }
      } catch {
        // A git folder: its own.
      }
  const dirs = [...new Set(gitDirs.values())];
  const reachedGit = new Set(check.reach(dirs));
  for (const d of dirs) if (!reachedGit.has(d)) check.leave(check.silent(d) ?? d, 0);
  // A worktree's git folder names the repository's, which git reads too:
  // asked where it is not above it, as it is where git made it.
  const commons = new Map<string, string>();
  for (const d of reachedGit)
    try {
      const named = strip(fs.readFileSync(join(d, "commondir"), "utf8"));
      const c = named && path.resolve(d, named);
      if (c && !within(folderKey(d), folderKey(c))) commons.set(d, c);
    } catch {
      // Its own.
    }
  const reachedCommon = new Set(check.reach([...new Set(commons.values())]));
  for (const [d, c] of commons)
    if (!reachedCommon.has(c)) {
      reachedGit.delete(d);
      check.leave(check.silent(c) ?? c, 0);
    }
  const out = new Map<string, Held | null>();
  for (const [real, top] of tops) {
    if (top === false) continue;
    const gitDir = top === null ? undefined : gitDirs.get(top);
    if (gitDir !== undefined && !reachedGit.has(gitDir)) continue;
    out.set(real, top === null ? null : { top, ...(gitDir !== undefined && { gitDir }) });
  }
  return out;
}

/** The checkout each place is in, read once it answered, and the folders
 * its access and its checkout's hang on did: that of the nearest folder of
 * it that exists, as a file written later or deleted since is in its
 * checkout; null where it is in none; false where it is not known, as a
 * folder it hangs on did not answer, which `check` leaves out. */
export function checkoutsOf(places: Iterable<string>, check: FolderCheck): Map<string, Held | null | false> {
  const given = new Map([...places].map((p) => [p, path.resolve(p)]));
  const reals = realsOf([...new Set(given.values())], check, true);
  const above = checkoutsAbove(new Set(reals.values()), check);
  const out = new Map<string, Held | null | false>();
  for (const [p, at] of given) {
    const real = reals.get(at);
    const held = real === undefined ? undefined : above.get(real);
    out.set(p, held === undefined ? false : held);
  }
  return out;
}

/** The repositories in the folders and two levels below them: their git
 * folder, and their top. The walk never waits for good: it looks into a
 * folder only once the folders its access hangs on, and a folder worked in
 * itself, have answered (`folderCheck`), asked once a level for those not
 * known; and runs git in a repository only once its git folder has too. A
 * folder that did not answer is left out, with a line saying so; `missed`
 * counts the folders worked in it left out, or whose checkout's git folder
 * did not answer. */
export function findRepos(
  cwds: Iterable<string>,
  skipDirs: Set<string>,
  mounts: Set<string> = mountPoints(),
  answer: Answer = answering,
): Map<string, string> & { missed: number } {
  const check = folderCheck(mounts, answer);
  const { mountKeys } = check;
  const holding = new Set([...mountKeys].map((m) => path.dirname(m)));
  // The folders sessions worked in, where they are written, then where the
  // system names them.
  const named = realsOf([...new Set([...cwds].map((c) => path.resolve(c)))], check, false);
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
    // Each folder answers before it is listed: macOS guards some deep in
    // the home folder, as the TV app's in Movies, and a look into one waits
    // for good.
    const reached = new Set(check.reach(next.map(([, real]) => real)));
    level = next.filter(([, real]) => {
      if (reached.has(real)) return true;
      check.leave(check.silent(real) ?? real, 0);
      return false;
    });
  }
  // Each folder as the system names it, as git sees it past a link; one
  // worked in below a repository's top, that top.
  const reals = new Set([...candidates].map(realOf));
  const above = checkoutsAbove(reals, check);
  const home = accountHome();
  const shown = (g: string) => (g.startsWith(home + path.sep) ? "~" + g.slice(home.length) : g);
  const listed = (ls: [string, number][]) =>
    ls.map(([g, n]) => (n ? `${shown(g)} (${n} folder${n === 1 ? "" : "s"} worked in)` : shown(g))).join(", ");
  const [deadMounts, kept] = [true, false].map((m) =>
    [...check.left].filter(([g]) => mountKeys.has(folderKey(g)) === m),
  );
  if (deadMounts.length)
    log(`not looked into: ${listed(deadMounts)}: no answer within 4 s, as from a network mount whose server is gone`);
  if (kept.length)
    log(
      `not looked into: ${listed(kept)}: no answer within 4 s` +
        (process.platform === "darwin"
          ? ", as when macOS's privacy settings keep them from the app running the build: allow it in System Settings > Privacy & Security > Files and Folders"
          : ""),
    );
  const held = new Map<string, Held>();
  for (const h of above.values()) if (h) held.set(h.top, h);
  const repos = new Map<string, string>();
  for (const top of sorted(held.keys())) {
    const at = repoAt(top, held.get(top)!.gitDir);
    if (at && !repos.has(at[1])) repos.set(at[1], at[0]);
  }
  // Missed: a folder worked in left out, or whose checkout's git folder did
  // not answer.
  const dropped = [...new Set([...named.keys()].map(realOf))].filter((r) => !above.has(r)).length;
  return Object.assign(repos, { missed: dropped + [...check.left.values()].reduce((a, n) => a + n, 0) });
}

/** Whether `dir`'s `.git` is a repository's: a file, which names its git
 * folder; a link to a git folder elsewhere, not followed here, as it may
 * not answer; or a git folder, which holds a HEAD. */
function holdsGit(dir: string): boolean {
  const dot = join(dir, ".git");
  try {
    const st = fs.lstatSync(dot);
    return st.isFile() || st.isSymbolicLink() || fs.statSync(join(dot, "HEAD")).isFile();
  } catch {
    return false;
  }
}

/** The repository whose top is `dir`, which holds a `.git`: its top and its
 * git folder, the system's paths as git gives them, read from the files
 * rather than asked of git. A worktree's `.git` names its own git folder
 * (`gitDir`), whose `commondir` names the repository's. Null where the git
 * folder holds no HEAD: none. */
export function repoAt(dir: string, gitDir?: string): [top: string, common: string] | null {
  const own = gitDir ?? join(dir, ".git");
  let common = own;
  try {
    const named = strip(fs.readFileSync(join(own, "commondir"), "utf8"));
    if (named) common = path.resolve(own, named);
  } catch {
    // Its own.
  }
  try {
    if (!fs.statSync(join(own, "HEAD")).isFile()) return null;
    return [fs.realpathSync.native(dir), fs.realpathSync.native(common)];
  } catch {
    return null;
  }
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

/** A repository's commits by the author, as `git log` gave them, kept with
 * what they were asked under, when, and the repository's name and URL. */
interface Kept {
  key: string;
  at: number;
  name: string;
  url: string;
  mine: [t: number, ct: number, sha: string, subject: string][];
}
/** How long a repository's answer is kept though its refs stay, in seconds:
 * for what they do not show, as the origin a local clone follows. */
export const GIT_SETTLED = 7 * 86400;

/** What `git log --all` reads of the repository whose git folder is
 * `common`, as one hash: its HEAD, its refs but the stash, its packed refs,
 * each worktree's HEAD and own refs, where a shallow clone's history stops,
 * its grafts, and its config, which names its origin. The same where none of them changed, since commits do not; null
 * where its refs are no files, as in a reftable. */
export function refsPrint(common: string): string | null {
  if (fs.existsSync(join(common, "reftable"))) return null;
  const h = createHash("sha1");
  const add = (file: string, as: string) => {
    h.update(as + "\0");
    try {
      h.update(fs.readFileSync(file));
    } catch {
      h.update("\x01none");
    }
    h.update("\0");
  };
  const walk = (dir: string, as: string) => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries.sort((x, y) => (x.name < y.name ? -1 : x.name > y.name ? 1 : 0))) {
      const at = `${as}/${e.name}`;
      if (at === "refs/stash") continue;
      if (e.isDirectory()) walk(join(dir, e.name), at);
      else add(join(dir, e.name), at);
    }
  };
  for (const f of ["HEAD", "packed-refs", "config", "shallow", "info/grafts"]) add(path.join(common, f), f);
  walk(join(common, "refs"), "refs");
  let worktrees: string[] = [];
  try {
    worktrees = fs.readdirSync(join(common, "worktrees")).sort();
  } catch {
    // None.
  }
  for (const w of worktrees) {
    add(path.join(common, "worktrees", w, "HEAD"), `worktrees/${w}/HEAD`);
    walk(path.join(common, "worktrees", w, "refs"), `worktrees/${w}/refs`);
  }
  return h.digest("hex");
}

// The form of what is kept, in its key: a copy of the package that keeps
// another reads none of it.
const KEPT_FORM = 1;
const isKept = (v: unknown): v is Kept =>
  !!v &&
  typeof v === "object" &&
  typeof (v as Kept).key === "string" &&
  typeof (v as Kept).at === "number" &&
  typeof (v as Kept).name === "string" &&
  typeof (v as Kept).url === "string" &&
  Array.isArray((v as Kept).mine) &&
  (v as Kept).mine.every(
    (m) =>
      Array.isArray(m) &&
      m.length === 4 &&
      typeof m[0] === "number" &&
      typeof m[1] === "number" &&
      typeof m[2] === "string" &&
      typeof m[3] === "string",
  );

/** The repositories under the folders worked in, and the author's commits
 * in them since `since`: asked of git where a repository's refs moved
 * since it was last asked, or a week ago, or `refresh`; else as kept. What
 * is kept of the repositories not found here stays, for a week. `missed`
 * says that some are not known: a folder worked in did not answer, or git
 * did not in a repository. */
export function readGit(
  cwds: Iterable<string>,
  since: string,
  me: Pattern,
  skipDirs: Set<string>,
  refresh = false,
): [Repo[], Commit[], missed: boolean] {
  const repos = findRepos(cwds, skipDirs);
  let missed = repos.missed > 0;
  const names: Repo[] = [],
    nidx = new Map<string, number>(),
    commits: Commit[] = [],
    seen = new Set<string>();
  const had = readPart<Record<string, unknown>>("git"),
    kept = had && typeof had === "object" && !Array.isArray(had) ? had : {},
    keep: Record<string, Kept> = {},
    now = Math.floor(Date.now() / 1000);
  for (const [c, v] of Object.entries(kept)) if (isKept(v) && now - v.at < GIT_SETTLED) keep[c] = v;
  let changed = Object.keys(keep).length !== Object.keys(kept).length;
  for (const [common, top] of repos) {
    const print = refsPrint(common),
      key =
        print &&
        createHash("sha1")
          .update(JSON.stringify([KEPT_FORM, print, since, me.source, me.flags]))
          .digest("hex"),
      was = Object.hasOwn(keep, common) ? keep[common] : undefined;
    let k: Kept;
    if (!refresh && key && was?.key === key) k = was;
    else {
      const r = run(
        "git",
        [
          "log",
          "--exclude=refs/stash",
          "--all",
          `--since=${since}T00:00`,
          "--format=%H%x1f%aI%x1f%cI%x1f%an%x1f%ae%x1f%s%x1e",
        ],
        { cwd: top },
      );
      // A git that does not answer, or fails, says nothing of the
      // repository's commits: nothing is kept of it, and it is asked again.
      if (r.error || r.status !== 0) {
        log(`git did not answer in ${top}: its commits are not known`);
        missed = true;
        continue;
      }
      changed = true;
      const mine: Kept["mine"] = [];
      for (const rec of r.stdout.split("\x1e")) {
        const f = stripChars(rec, "\n").split("\x1f");
        if (f.length < 6 || !(me.search(f[3]) || me.search(f[4]))) continue;
        mine.push([when(f[1]), when(f[2]), f[0], cut(f[5], 160)]);
      }
      const [name, url] = mine.length ? repoName(top) : ["", ""];
      k = { key: key ?? "", at: now, name, url, mine };
    }
    if (key) keep[common] = k;
    else if (was) {
      delete keep[common];
      changed = true;
    }
    // A commit in two repositories, as a clone's, is the first's.
    const ours = k.mine.filter(([, , sha]) => !seen.has(sha));
    for (const [, , sha] of ours) seen.add(sha);
    if (!ours.length) continue;
    const lower = k.name.toLowerCase();
    if (!nidx.has(lower)) {
      nidx.set(lower, names.length);
      names.push({ name: k.name, path: top, url: k.url, dirs: new Set(), tops: new Set() });
    }
    const r = nidx.get(lower)!;
    names[r].dirs.add(baseName(top));
    names[r].tops.add(top);
    for (const [t, ct, sha, subj] of ours) commits.push([t, ct, r, sha, subj]);
  }
  if (changed) writePart("git", keep);
  return [names, commits, missed];
}
