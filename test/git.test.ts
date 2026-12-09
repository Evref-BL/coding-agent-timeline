import assert from "node:assert/strict";
import childProcess, { spawnSync } from "node:child_process";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { answering, findRepos, grantsOf, mountPoints, parseMounts } from "../lib/git.ts";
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
