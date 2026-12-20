import assert from "node:assert/strict";
import childProcess, { spawnSync } from "node:child_process";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import test from "node:test";
import {
  answering,
  checkoutsOf,
  findRepos,
  folderCheck,
  grantsOf,
  leftOut,
  mountPoints,
  parseMounts,
  readGit,
} from "../lib/git.ts";
import { Pattern, sorted } from "../lib/text.ts";
import { touching } from "./fixture/touching.ts";
import { quietly } from "../lib/log.ts";

test("a mount table names the folders of file systems that may not answer", () => {
  const mount = [
    "/dev/disk3s1s1 on / (apfs, sealed, local, read-only, journaled)",
    "devfs on /dev (devfs, local, nobrowse)",
    "/dev/disk5s1 on /Users/me/src (apfs, local, journaled)",
    "map auto_home on /System/Volumes/Data/home (autofs, automounted, nobrowse)",
    "OrbStack:/OrbStack on /Users/me/OrbStack (nfs, nodev, nosuid, noatime, mounted by me)",
    "//me@nas/share on /Volumes/my share (b) (smbfs, nodev, nosuid, mounted by me)",
    "My Drive on cloud on /Users/me/gd (macfuse, nodev, nosuid)",
    // OpenBSD's and NetBSD's.
    "/dev/sd0a on / type ffs (local)",
    "host:/x on /mnt/x type nfs (rw)",
    "",
  ];
  assert.deepEqual(
    [...parseMounts(mount.join("\n"), "mount")],
    ["/dev", "/System/Volumes/Data/home", "/Users/me/OrbStack", "/Volumes/my share (b)", "/Users/me/gd", "/mnt/x"],
  );
  const proc = [
    "/dev/sda1 / ext4 rw,relatime 0 0",
    "proc /proc proc rw,nosuid,nodev,noexec,relatime 0 0",
    // A bind mount has the type of what it shows.
    "/dev/sda2 /home/me/Projects ext4 rw,relatime 0 0",
    "sshfs#me@host: /home/me/my\\040remote fuse.sshfs rw,nosuid,nodev 0 0",
  ];
  assert.deepEqual([...parseMounts(proc.join("\n"), "proc")], ["/proc", "/home/me/my remote"]);
});

test("this system's mount table is read", (t) => {
  if (process.platform === "win32") return t.skip("Windows has none to read");
  const want = process.platform === "linux" ? "/proc" : "/dev";
  assert.ok(mountPoints().has(want), want);
});

test("the folders a folder's access hangs on are its mounts and its grant", (t) => {
  if (process.platform === "win32") return t.skip("POSIX paths");
  const home = "/home/me";
  const g = (p: string, mounts: string[] = []) => grantsOf(p, home, mounts);
  assert.deepEqual(g("/home/me/Documents/Codex/a"), ["/home/me/Documents"]);
  assert.deepEqual(g("/home/me/Library/Containers/app/Data/x"), ["/home/me/Library/Containers/app"]);
  assert.deepEqual(g("/home/me"), ["/home"]);
  assert.deepEqual(g("/home/me..x/y"), ["/home"]);
  assert.deepEqual(g("/Volumes/USB/work/x"), ["/Volumes/USB"]);
  assert.deepEqual(g("/tmp/x/y"), ["/tmp"]);
  assert.deepEqual(g("/"), ["/"]);
  // Each mount holding it, the outer one too.
  assert.deepEqual(g("/home/me/mnt/nas/x", ["/home/me/mnt/nas", "/home/me/mnt", "/home/me/other"]), [
    "/home/me/mnt",
    "/home/me/mnt/nas",
  ]);
  assert.deepEqual(g("/home/me/src/x", ["/home/me/src/x/nas"]), ["/home/me/src"]);
  // In any case where the file system ignores it.
  if (process.platform === "darwin") {
    assert.deepEqual(g("/home/ME/documents/x"), ["/home/ME/documents"]);
    assert.deepEqual(g("/home/me/library/containers/app/x"), ["/home/me/library/containers/app"]);
  }
});

test("a child looks into folders at once, and says which answered", (t) => {
  if (process.platform === "win32") return t.skip("not asked on Windows");
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cat-look-"));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  // Answered, the one missing too: only waiting for good is no answer.
  assert.deepEqual(
    answering([tmp, path.join(tmp, "missing")]),
    new Map([
      [tmp, true],
      [path.join(tmp, "missing"), true],
    ]),
  );
  // One that never answers is false, the others as they answered.
  const stuck = String.raw`require("node:fs").writeSync(1, "ready\n0 ok\n"); setInterval(() => {}, 1000);`;
  let t0 = Date.now();
  assert.deepEqual(
    answering(["a", "b"], 2000, 20000, stuck),
    new Map([
      ["a", true],
      ["b", false],
    ]),
  );
  assert.ok(Date.now() - t0 < 8000, `${Date.now() - t0} ms`);
  // So is one a kill does not end: here, a process it started that holds
  // its output open.
  const held = String.raw`const fs = require("node:fs"); fs.writeSync(1, "ready\n0 ok\n");
require("node:child_process").spawn(process.execPath, ["-e", "setTimeout(() => {}, 15000)"], { detached: true, stdio: "inherit" }).unref();
setInterval(() => {}, 1000);`;
  t0 = Date.now();
  assert.deepEqual(
    answering(["a", "b"], 2000, 20000, held),
    new Map([
      ["a", true],
      ["b", false],
    ]),
  );
  assert.ok(Date.now() - t0 < 8000, `${Date.now() - t0} ms`);
  // One that never starts answers none.
  assert.deepEqual(
    quietly(() => answering(["a", "b"], 1000, 1000, "setInterval(() => {}, 1000);")),
    new Map([
      ["a", false],
      ["b", false],
    ]),
  );
  // One that ends without saying is no check.
  assert.equal(typeof answering(["a"], 4000, 4000, "process.exit(3)"), "string");
  // Options given to node do not reach the child: one that waits would make
  // it miss its time.
  const wait = path.join(tmp, "wait.cjs");
  fs.writeFileSync(wait, "Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 60000);");
  const was = process.env.NODE_OPTIONS;
  process.env.NODE_OPTIONS = `--require ${JSON.stringify(wait)}`;
  try {
    assert.deepEqual(
      quietly(() => answering([tmp], 2000, 4000)),
      new Map([[tmp, true]]),
    );
  } finally {
    if (was === undefined) delete process.env.NODE_OPTIONS;
    else process.env.NODE_OPTIONS = was;
  }
});

test("the walk touches nothing in a folder that did not answer", (t) => {
  if (spawnSync("git", ["--version"]).error) return t.skip("no git");
  if (process.platform === "win32") return t.skip("not asked on Windows");
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cat-dead-"));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  for (const repo of ["work/a", "dead/proj"]) {
    fs.mkdirSync(path.join(tmp, repo), { recursive: true });
    spawnSync("git", ["init", "-q"], { cwd: path.join(tmp, repo) });
  }
  fs.mkdirSync(path.join(tmp, "src"));
  fs.symlinkSync(path.join(tmp, "dead", "proj"), path.join(tmp, "src", "link"));
  // A checkout whose git folder is in the dead one.
  fs.mkdirSync(path.join(tmp, "work", "wt"));
  fs.writeFileSync(path.join(tmp, "work", "wt", ".git"), `gitdir: ${path.join(tmp, "dead", "proj", ".git")}\n`);
  const realpath = fs.realpathSync.native;
  const dead = realpath(path.join(tmp, "dead"));
  const inDead = (p: unknown) => {
    if (typeof p !== "string") return false;
    let r: string;
    try {
      r = realpath(p);
    } catch {
      r = path.resolve(p);
    }
    return r === dead || r.startsWith(dead + path.sep);
  };
  // As a dead mount would: a look into it never answers.
  const asked: string[] = [];
  const answer = (dirs: string[]) => (asked.push(...dirs), new Map(dirs.map((d) => [d, !inDead(d)])));
  const touched: string[] = [];
  const spied = ["statSync", "lstatSync", "readdirSync", "opendirSync", "existsSync", "accessSync"] as const;
  const kept = spied.map((k) => [k, fs[k]] as const);
  for (const [k, f] of kept)
    (fs as Record<string, unknown>)[k] = (p: unknown, ...rest: unknown[]) => {
      if (inDead(p)) touched.push(`${k} ${String(p)}`);
      return (f as (...a: unknown[]) => unknown)(p, ...rest);
    };
  const native = fs.realpathSync.native;
  fs.realpathSync.native = ((p: string, ...rest: []) => {
    if (inDead(p)) touched.push(`realpath ${p}`);
    return native(p, ...rest);
  }) as typeof native;
  const run = childProcess.spawnSync;
  childProcess.spawnSync = ((cmd: string, args: string[], o?: { cwd?: string }) => {
    if (inDead(o?.cwd)) touched.push(`${cmd} in ${o?.cwd}`);
    return run(cmd, args, o as Parameters<typeof run>[2]);
  }) as typeof run;
  syncBuiltinESMExports();
  try {
    const cwds = [path.join(tmp, "src", "link"), path.join(dead, "proj"), path.join(tmp, "work"), tmp];
    const found = quietly(() => findRepos(cwds, new Set(), new Set([dead]), answer));
    assert.deepEqual(
      [...found.values()].map((top) => path.basename(top)),
      ["a"],
    );
  } finally {
    for (const [k, f] of kept) (fs as Record<string, unknown>)[k] = f;
    fs.realpathSync.native = native;
    childProcess.spawnSync = run;
    syncBuiltinESMExports();
  }
  assert.deepEqual(touched, []);
  // A folder in a mount that did not answer is not asked itself: many
  // such would keep the others from their answer.
  assert.ok(!asked.includes(path.join(dead, "proj")), JSON.stringify(asked));
});

test("the walk for repositories looks only where an answer is sure", (t) => {
  if (spawnSync("git", ["--version"]).error) return t.skip("no git");
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cat-git-"));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const root = path.join(tmp, "work");
  for (const repo of ["here/a", "mounted/b"]) {
    fs.mkdirSync(path.join(root, repo), { recursive: true });
    spawnSync("git", ["init", "-q"], { cwd: path.join(root, repo) });
  }
  const real = fs.realpathSync.native(root);
  const mounts = new Set([path.join(real, "mounted")]);
  const asked: string[][] = [];
  const all = (dirs: string[]) => (asked.push(dirs), new Map(dirs.map((d) => [d, true])));
  // As a mount whose server is gone: no look into it answers.
  const none = (dirs: string[]) => (asked.push(dirs), new Map(dirs.map((d) => [d, !/mounted$/i.test(d)])));
  const tops = (cwds: string[], m: Set<string>, answer = all) =>
    [...quietly(() => findRepos(cwds, new Set(), m, answer)).values()].map((top) => path.basename(top)).sort();
  assert.deepEqual(tops([root], new Set()), ["a", "b"]);
  // Into a mount below a folder worked in once it answers, not before; on
  // Windows, which has no mount table, nothing is asked.
  assert.deepEqual(tops([root], mounts), ["a", "b"]);
  const link = path.join(tmp, "link");
  fs.symlinkSync(root, link, "junction");
  assert.deepEqual(tops([link], new Set()), ["a", "b"]);
  if (process.platform !== "win32") {
    assert.deepEqual(tops([root], mounts, none), ["a"]);
    // Reached through a link, compared as the system names it.
    assert.deepEqual(tops([link], mounts, none), ["a"]);
  }
  // A folder worked in, in the mount: its grant is the mount, asked first.
  if (process.platform !== "win32") {
    asked.length = 0;
    assert.deepEqual(tops([path.join(root, "mounted", "b")], mounts), ["b"]);
    assert.ok(asked.flat().includes(path.join(real, "mounted")), JSON.stringify(asked));
    assert.deepEqual(tops([path.join(root, "mounted", "b"), path.join(root, "here")], mounts, none), ["a"]);
  }
  // On macOS, by the Data volume's own path too, in any case.
  if (process.platform === "darwin") {
    assert.deepEqual(tops([path.join("/System/Volumes/Data", real)], mounts, none), ["a"]);
    assert.deepEqual(tops([root], new Set([path.join(real, "MOUNTED")]), none), ["a"]);
  }
});

test("the walk for repositories lists no folder that does not answer, as one macOS guards", (t) => {
  if (spawnSync("git", ["--version"]).error) return t.skip("no git");
  if (process.platform === "win32") return t.skip("Windows asks no folder");
  const tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "cat-git-guarded-")));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  for (const repo of ["Movies/a", "Movies/TV/b", "Movies/TV/c"]) {
    fs.mkdirSync(path.join(tmp, repo), { recursive: true });
    if (!repo.endsWith("c")) spawnSync("git", ["init", "-q"], { cwd: path.join(tmp, repo) });
  }
  const guarded = path.join(tmp, "Movies", "TV");
  // As the TV app's folder: a look into it waits for an answer to a prompt.
  const answer = (dirs: string[]) => new Map(dirs.map((d) => [d, d !== guarded]));
  const listed: string[] = [];
  const readdir = fs.readdirSync;
  (fs as Record<string, unknown>).readdirSync = (p: fs.PathLike, ...rest: unknown[]) => {
    listed.push(String(p));
    return (readdir as (...a: unknown[]) => unknown)(p, ...rest);
  };
  syncBuiltinESMExports();
  try {
    const found = quietly(() => findRepos([tmp], new Set(), new Set(), answer));
    assert.deepEqual(
      [...found.values()].map((top) => path.basename(top)),
      ["a"],
    );
  } finally {
    (fs as Record<string, unknown>).readdirSync = readdir;
    syncBuiltinESMExports();
  }
  assert.ok(!listed.includes(guarded), JSON.stringify(listed));
});

test("the checkout of each place is read once it answered, all asked at once", (t) => {
  if (spawnSync("git", ["--version"]).error) return t.skip("no git");
  const tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "cat-git-held-")));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const at = (...p: string[]) => path.join(tmp, ...p);
  fs.mkdirSync(at("shop", "lib"), { recursive: true });
  fs.mkdirSync(at("loose"));
  gitIn(at("shop"), "init", "-q");
  gitIn(at("shop"), "commit", "-q", "--allow-empty", "-m", "one");
  // A worktree whose git folder is in another repository's, which may not
  // answer.
  fs.mkdirSync(at("kept"));
  gitIn(at("kept"), "init", "-q");
  gitIn(at("kept"), "commit", "-q", "--allow-empty", "-m", "one");
  gitIn(at("kept"), "worktree", "add", "-q", at("wt"));
  // A .git that links to a git folder elsewhere; a worktree's git folder
  // naming the repository's elsewhere than above it.
  fs.mkdirSync(at("hidden", "g"), { recursive: true });
  fs.writeFileSync(at("hidden", "g", "HEAD"), "ref: refs/heads/main\n");
  fs.mkdirSync(at("linked"));
  fs.symlinkSync(at("hidden", "g"), at("linked", ".git"), "junction");
  fs.mkdirSync(at("gd", "w2"), { recursive: true });
  fs.writeFileSync(at("gd", "w2", "HEAD"), "ref: refs/heads/w2\n");
  fs.writeFileSync(at("gd", "w2", "commondir"), at("far", "c.git") + "\n");
  fs.mkdirSync(at("far", "c.git"), { recursive: true });
  fs.mkdirSync(at("w2"));
  fs.writeFileSync(at("w2", ".git"), `gitdir: ${at("gd", "w2")}\n`);
  // A folder reached through a link, its real one in a mount.
  fs.mkdirSync(at("mnt", "x"), { recursive: true });
  fs.symlinkSync(at("mnt", "x"), at("near"), "junction");
  const places = {
    file: at("shop", "lib", "x.ts"),
    sub: at("shop", "lib"),
    gone: at("shop", "lib", "new", "y.ts"),
    nul: at("shop", "a\0b.ts"),
    loose: at("loose", "z.ts"),
    wt: at("wt", "w.ts"),
    linked: at("linked", "l.ts"),
    w2: at("w2", "v.ts"),
    near: at("near", "n.ts"),
  };
  const asked: string[][] = [];
  const read = (silent: (d: string) => boolean = () => false) => {
    asked.length = 0;
    const check = folderCheck(new Set([at("mnt")]), (dirs) => {
      // As the child's arguments: a NUL ends the run.
      if (dirs.some((d) => d.includes("\0"))) throw new TypeError("a path holding a NUL");
      asked.push(dirs);
      return new Map(dirs.map((d) => [d, !silent(d)]));
    });
    const held = checkoutsOf(Object.values(places), check);
    return [
      Object.fromEntries(
        Object.entries(places).map(([k, p]) => {
          const h = held.get(p);
          return [k, h ? path.basename(h.top) + (h.gitDir ? "+" : "") : h];
        }),
      ),
      leftOut(check),
    ];
  };
  const under = (dir: string) => (d: string) => d === dir || d.startsWith(dir + path.sep);
  // A file, one written since below it, a name no file has, a folder in
  // none, worktrees, a .git link, a folder through a link.
  const all = {
    file: "shop",
    sub: "shop",
    gone: "shop",
    nul: "shop",
    loose: null,
    wt: "wt+",
    linked: "linked+",
    w2: "w2+",
    near: null,
  };
  if (process.platform === "win32") {
    // Nothing is asked; a junction may read as a link or as a folder.
    const [got, left] = read() as [Record<string, unknown>, string[]];
    delete got.linked;
    const { linked: _, ...rest } = all;
    return assert.deepEqual([got, left], [rest, []]);
  }
  assert.deepEqual(read(), [all, []]);
  // Asked at once: what they hang on, the places and their folders, their
  // real folders' grants, the git folders and what they hang on, the
  // repositories' git folders.
  assert.ok(asked.length <= 6, JSON.stringify(asked));
  // A git folder elsewhere, or the repository's it names, that does not
  // answer: the checkout is not known, and nothing in it is looked into.
  const [quiet, touched] = touching(at("hidden"), () => read(under(at("hidden"))));
  assert.deepEqual([quiet, touched], [[{ ...all, linked: false }, [at("hidden", "g")]], []]);
  assert.deepEqual(read(under(at("kept", ".git"))), [{ ...all, wt: false }, [at("kept", ".git", "worktrees", "wt")]]);
  assert.deepEqual(read(under(at("far"))), [{ ...all, w2: false }, [at("far", "c.git")]]);
  // A folder that does not answer, a file in it that does: the folder is
  // named, once.
  const quietLib = { ...all, file: false, sub: false, gone: false };
  assert.deepEqual(read(under(at("shop", "lib"))), [quietLib, [at("shop", "lib")]]);
  // Only below it, what answered: the folder itself is not looked into.
  const [exact, inLib] = touching(at("shop", "lib"), () => read((d) => d === at("shop", "lib")));
  assert.deepEqual(
    [exact, sorted(inLib.filter((p) => p === at("shop", "lib") || path.dirname(p) === at("shop", "lib")))],
    [
      [quietLib, [at("shop", "lib")]],
      [at("shop", "lib", "new"), at("shop", "lib", "x.ts")],
    ],
  );
  // A folder that answers below one that does not: not looked up past it.
  assert.deepEqual(
    read((d) => d === at("shop")),
    [{ ...quietLib, nul: false }, [at("shop")]],
  );
  // A link whose real folder is in a mount that does not answer.
  assert.deepEqual(read(under(at("mnt"))), [{ ...all, near: false }, [at("mnt")]]);
});

test("the folders left out are named once each, the outermost", () => {
  const at = (...p: string[]) => path.join(path.parse(process.cwd()).root, ...p);
  const check = folderCheck(new Set(), () => new Map());
  for (const g of [at("opt", "x", "proj"), at("opt", "x", "proj", "sub"), at("opt", "y")]) check.leave(g, 1);
  if (process.platform === "darwin") {
    // The same folder by the Data volume's path, or in another case.
    check.leave("/System/Volumes/Data/opt/x/proj", 1);
    check.leave("/opt/Y", 1);
  }
  assert.deepEqual(
    leftOut(check),
    sorted([at("opt", "x", "proj"), process.platform === "darwin" ? "/opt/Y" : at("opt", "y")]),
  );
});

test("a check asks many folders in as many children as their names need", () => {
  const sizes: number[] = [];
  const check = folderCheck(new Set(), (dirs) => {
    sizes.push(dirs.reduce((n, d) => n + d.length + 1, 0));
    return new Map(dirs.map((d) => [d, true]));
  });
  const many = Array.from({ length: 3000 }, (_, i) =>
    path.join(path.parse(process.cwd()).root, "x".repeat(80), String(i)),
  );
  check.ask(many);
  if (process.platform === "win32") return assert.deepEqual(sizes, []);
  assert.ok(sizes.length > 1 && sizes.every((n) => n <= 100_000), JSON.stringify(sizes));
  assert.ok(many.every(check.reached));
});

/** Runs git in `cwd` as a tester, and says what it wrote. */
const gitIn = (cwd: string, ...args: string[]) => {
  const r = spawnSync("git", ["-c", "user.name=Tester", "-c", "user.email=tester@example.com", ...args], {
    cwd,
    encoding: "utf8",
  });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.trim();
};

test("a repository's top and git folder are read from its .git, as git gives them", (t) => {
  if (spawnSync("git", ["--version"]).error) return t.skip("no git");
  const tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "cat-git-tops-")));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const a = path.join(tmp, "a");
  fs.mkdirSync(path.join(a, "deep", "er"), { recursive: true });
  gitIn(a, "init", "-q");
  gitIn(a, "commit", "-q", "--allow-empty", "-m", "first");
  gitIn(a, "worktree", "add", "-q", path.join(tmp, "a-wt"));
  fs.mkdirSync(path.join(a, "inner"));
  gitIn(path.join(a, "inner"), "init", "-q");
  // A .git folder that holds no repository, alone and below a repository's
  // top, which git looks past.
  fs.mkdirSync(path.join(tmp, "fake", ".git"), { recursive: true });
  fs.mkdirSync(path.join(a, "deep", ".git"));
  // Folders reached through links: below a repository's top, and a
  // worktree, whose .git names its git folder from where it is.
  fs.symlinkSync(path.join(a, "deep"), path.join(tmp, "deep-link"), "junction");
  const b = path.join(tmp, "b");
  fs.mkdirSync(path.join(b, "sub"), { recursive: true });
  gitIn(b, "init", "-q");
  fs.symlinkSync(path.join(b, "sub"), path.join(tmp, "b-link"), "junction");
  fs.symlinkSync(path.join(tmp, "a-wt"), path.join(tmp, "wt-link"), "junction");
  const cwds = [
    path.join(a, "deep", "er"),
    path.join(tmp, "a-wt"),
    path.join(a, "inner"),
    path.join(tmp, "fake"),
    path.join(tmp, "deep-link", "er"),
    path.join(tmp, "wt-link"),
    path.join(tmp, "b-link"),
  ];
  const found = quietly(() => findRepos(cwds, new Set(), new Set(), (d) => new Map(d.map((x) => [x, true]))));
  const asGit = new Map<string, string>();
  for (const c of cwds) {
    const r = spawnSync("git", ["rev-parse", "--show-toplevel", "--git-common-dir"], { cwd: c, encoding: "utf8" });
    const out = r.stdout.trim().split("\n");
    if (r.status !== 0 || out.length < 2) continue;
    // git names it from the folder as the system names it.
    const common = fs.realpathSync.native(path.resolve(fs.realpathSync.native(c), out[1]));
    if (!asGit.has(common)) asGit.set(common, path.resolve(out[0]));
  }
  assert.deepEqual(Object.fromEntries(found), Object.fromEntries(asGit));
  assert.deepEqual(sorted([...found.values()].map((top) => path.relative(tmp, top))), [
    "a",
    path.join("a", "inner"),
    "b",
  ]);
});

test("a repository's commits are asked of git only where its refs moved", (t) => {
  if (spawnSync("git", ["--version"]).error) return t.skip("no git");
  const tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "cat-git-kept-")));
  const was = process.env.XDG_CACHE_HOME;
  process.env.XDG_CACHE_HOME = path.join(tmp, "cache");
  t.after(() => {
    if (was === undefined) delete process.env.XDG_CACHE_HOME;
    else process.env.XDG_CACHE_HOME = was;
    fs.rmSync(tmp, { recursive: true, force: true });
  });
  const work = path.join(tmp, "work");
  for (const r of ["jam", "tea"]) {
    fs.mkdirSync(path.join(work, r), { recursive: true });
    gitIn(path.join(work, r), "init", "-q");
    gitIn(path.join(work, r), "commit", "-q", "--allow-empty", "-m", `start ${r}`);
  }
  const asked: string[] = [];
  const run = childProcess.spawnSync;
  childProcess.spawnSync = ((cmd: string, args: string[], o?: { cwd?: string }) => {
    if (cmd === "git") asked.push(`${args[0]} ${path.basename(o?.cwd ?? "")}`);
    return run(cmd, args, o as Parameters<typeof run>[2]);
  }) as typeof run;
  syncBuiltinESMExports();
  const me = new Pattern("Tester");
  const read = (refresh = false) => {
    asked.length = 0;
    const [repos, commits] = quietly(() => readGit([work], "2000-01-01", me, new Set(), refresh));
    return sorted(commits.map(([, , r, , subject]) => `${repos[r].dirs.values().next().value}: ${subject}`));
  };
  try {
    assert.deepEqual(read(), ["jam: start jam", "tea: start tea"]);
    assert.deepEqual(sorted(asked), ["log jam", "log tea", "remote jam", "remote tea"]);
    // Nothing moved: nothing asked, the same commits.
    assert.deepEqual(read(), ["jam: start jam", "tea: start tea"]);
    assert.deepEqual(asked, []);
    // A stash moves no ref git log reads.
    fs.writeFileSync(path.join(work, "jam", "f"), "x");
    gitIn(path.join(work, "jam"), "add", "f");
    gitIn(path.join(work, "jam"), "stash", "-q");
    assert.deepEqual(read(), ["jam: start jam", "tea: start tea"]);
    assert.deepEqual(asked, []);
    // A commit in one: that one asked again.
    gitIn(path.join(work, "tea"), "commit", "-q", "--allow-empty", "-m", "more tea");
    assert.deepEqual(read(), ["jam: start jam", "tea: more tea", "tea: start tea"]);
    assert.deepEqual(sorted(asked), ["log tea", "remote tea"]);
    // Another author asked for: every one asked again.
    const other = readGit([work], "2000-01-01", new Pattern("Nobody"), new Set());
    assert.deepEqual(other[1], []);
    assert.deepEqual(read(), ["jam: start jam", "tea: more tea", "tea: start tea"]);
    assert.deepEqual(sorted(asked), ["log jam", "log tea", "remote jam", "remote tea"]);
    // Asked to refresh: every one asked again.
    read(true);
    assert.deepEqual(sorted(asked), ["log jam", "log tea", "remote jam", "remote tea"]);
    // A read of one keeps what is kept of the other.
    readGit([path.join(work, "jam")], "2000-01-01", me, new Set());
    read();
    assert.deepEqual(asked, []);
    // What is kept, spoilt: asked again, not thrown.
    const cache = path.join(tmp, "cache", "coding-agent-timeline", "forges.json");
    const all = JSON.parse(fs.readFileSync(cache, "utf8"));
    for (const k of Object.values(all.git) as { mine: unknown[] }[]) k.mine = [null];
    fs.writeFileSync(cache, JSON.stringify(all));
    assert.deepEqual(read(), ["jam: start jam", "tea: more tea", "tea: start tea"]);
    assert.deepEqual(sorted(asked), ["log jam", "log tea", "remote jam", "remote tea"]);
    // A shallow clone given more of its history: asked again, though no
    // ref moved.
    const orchard = path.join(tmp, "orchard");
    fs.mkdirSync(orchard);
    gitIn(orchard, "init", "-q");
    for (const n of [1, 2, 3]) gitIn(orchard, "commit", "-q", "--allow-empty", "-m", `pick ${n}`);
    gitIn(work, "clone", "-q", "--depth", "1", pathToFileURL(orchard).href, "shallow");
    assert.deepEqual(
      read().filter((c) => c.startsWith("shallow")),
      ["shallow: pick 3"],
    );
    gitIn(path.join(work, "shallow"), "fetch", "-q", "--unshallow");
    assert.deepEqual(
      read().filter((c) => c.startsWith("shallow")),
      ["shallow: pick 1", "shallow: pick 2", "shallow: pick 3"],
    );
  } finally {
    childProcess.spawnSync = run;
    syncBuiltinESMExports();
  }
});

test("the walk for repositories says it missed a worktree whose repository does not answer", (t) => {
  if (spawnSync("git", ["--version"]).error) return t.skip("no git");
  if (process.platform === "win32") return t.skip("Windows asks no folder");
  const tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "cat-git-far-")));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const far = path.join(tmp, "far", "main"),
    wt = path.join(tmp, "near", "wt");
  fs.mkdirSync(far, { recursive: true });
  gitIn(far, "init", "-q");
  gitIn(far, "commit", "-q", "--allow-empty", "-m", "a");
  fs.mkdirSync(path.dirname(wt), { recursive: true });
  gitIn(far, "worktree", "add", "-q", wt);
  const answer = (far: boolean) => (dirs: string[]) =>
    new Map(dirs.map((d) => [d, far || !d.startsWith(path.join(tmp, "far"))]));
  assert.equal(quietly(() => findRepos([wt], new Set(), new Set(), answer(true))).missed, 0);
  // The worktree's git folder is in the repository's, which does not answer.
  const found = quietly(() => findRepos([wt], new Set(), new Set(), answer(false)));
  assert.deepEqual([found.size, found.missed > 0], [0, true]);
  // Found below a folder worked in, it is not: it is left out, as a folder
  // the walk finds that does not answer.
  const below = quietly(() => findRepos([path.dirname(wt)], new Set(), new Set(), answer(false)));
  assert.deepEqual([below.size, below.missed], [0, 0]);
});
