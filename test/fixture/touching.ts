// What a piece of work touches on the file system, and a look that does
// not answer in a folder, for the tests of what must not wait on one.
import childProcess from "node:child_process";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import path from "node:path";

/** What `work` gives, and the paths in `dir` it touched: those the file
 * system was asked about, and the folders a process ran in, as written or
 * past a link. */
export function touching<T>(dir: string, work: () => T): [T, string[]] {
  const dirs = [dir, fs.realpathSync.native(dir)];
  // Each path, with whether the call follows a link at its end.
  const asked = new Map<string, boolean>();
  const note = (p: unknown, follows = true) => {
    if (typeof p === "string") asked.set(p, follows || (asked.get(p) ?? false));
  };
  const saved: [Record<string, unknown>, string, unknown][] = [];
  const spy = (o: object, name: string, at: (args: unknown[]) => void) => {
    const own = o as Record<string, unknown>,
      f = own[name] as (...args: unknown[]) => unknown;
    saved.push([own, name, f]);
    own[name] = (...args: unknown[]) => {
      at(args);
      return f(...args);
    };
  };
  for (const name of ["statSync", "existsSync", "readFileSync", "readdirSync", "opendirSync", "accessSync"])
    spy(fs, name, (a) => note(a[0]));
  for (const name of ["lstatSync", "readlinkSync"]) spy(fs, name, (a) => note(a[0], false));
  spy(fs.realpathSync, "native", (a) => note(a[0]));
  spy(childProcess, "spawnSync", (a) => note((a[2] as { cwd?: string } | undefined)?.cwd));
  syncBuiltinESMExports();
  let got: T;
  try {
    got = work();
  } finally {
    for (const [o, name, f] of saved.reverse()) o[name] = f;
    syncBuiltinESMExports();
  }
  const real = (p: string) => {
    try {
      return fs.realpathSync.native(p);
    } catch {
      return p;
    }
  };
  const inDir = (p: string) => dirs.some((d) => p === d || p.startsWith(d + path.sep));
  // Where it leads: past every link, or but the last.
  const led = (p: string, follows: boolean) => (follows ? real(p) : path.join(real(path.dirname(p)), path.basename(p)));
  return [got, [...asked].filter(([p, f]) => !p.includes("\0") && (inDir(p) || inDir(led(p, f)))).map(([p]) => p)];
}

/** An answer to a look in which `dir`, and what is in it, says nothing. */
export const silentAt = (dir: string) => (dirs: string[]) =>
  new Map(dirs.map((d) => [d, !(d === dir || d.startsWith(dir + path.sep))]));
