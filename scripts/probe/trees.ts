// The trees the probes run the page of: the working tree, or a git ref
// checked out in a temporary worktree, each with the template built from its
// own page/ and the pages written with its own build.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import type { PageData } from "../../lib/data.ts";
import { END } from "./generate.ts";

export const ROOT = path.resolve(import.meta.dirname, "..", "..");
/** The working tree, named as a ref: what is on disk, changes included. */
export const WORKING = ".";

/** A probe's error that its message says in full: the probe prints it alone,
 * without a stack. */
export class ProbeError extends Error {}

const git = (args: string[], cwd = ROOT) =>
  execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const tryGit = (args: string[]) => {
  try {
    return git(args);
  } catch {
    return null;
  }
};

/** The commit compared with when none is named: the merge base of HEAD with
 * the remote's default branch, origin/HEAD. */
export function defaultBase(): { ref: string; name: string } {
  const from = tryGit(["rev-parse", "--abbrev-ref", "origin/HEAD"]) ?? "origin/main";
  const ref = tryGit(["merge-base", "HEAD", from]);
  if (!ref) throw new ProbeError(`HEAD has no merge base with ${from}: name the ref to compare with`);
  return { ref, name: `the merge base with ${from}, ${ref.slice(0, 7)}` };
}

/** What a tree needs for its pages to be built and written here. */
const NEEDS = [
  "scripts/build-page.ts",
  "lib/build.ts",
  "test/fixture/expected/forges/data.json",
  "test/fixture/expected/report/data.json",
];

/** package-lock.json without the package's own version, which a release
 * changes and nothing installed depends on. */
function lockOf(dir: string) {
  const file = path.join(dir, "package-lock.json");
  if (!fs.existsSync(file)) return null;
  const lock = JSON.parse(fs.readFileSync(file, "utf8")) as {
    version?: string;
    packages?: Record<string, { version?: string }>;
  };
  delete lock.version;
  if (lock.packages?.[""]) delete lock.packages[""].version;
  return JSON.stringify(lock);
}

/** A tree: its name, where its sources are, and its template. */
export interface Tree {
  name: string;
  dir: string;
  template: string;
}

/** The pages the probes open, written with a tree's template. */
export interface Pages {
  /** The fixture's page, built at the fixture's build time. */
  fixture: string;
  /** A generated page. */
  generated: string;
  /** The fixture's report. */
  report: string;
}

/** The trees checked out, in a temporary folder of their own, which `remove`
 * takes away with them. */
export class Trees {
  readonly tmp: string;
  readonly made: string[] = [];

  /** `what` names the folder, as the probe that makes it. */
  constructor(what: string) {
    this.tmp = fs.mkdtempSync(path.join(os.tmpdir(), `coding-agent-timeline-${what}-`));
  }

  /** The commit `ref` names, here or on origin, or the error that says it
   * names none. */
  static resolve(ref: string): string {
    if (ref === WORKING) return git(["rev-parse", "HEAD"]);
    // A branch of the remote's needs no prefix.
    const sha = [ref, `origin/${ref}`]
      .map((r) => tryGit(["rev-parse", "--verify", "--quiet", `${r}^{commit}`]))
      .find(Boolean);
    if (!sha) throw new ProbeError(`${ref}: no such commit, here or on origin`);
    return sha;
  }

  /** `ref` with its template built: the working tree for WORKING, else a
   * worktree of the commit, whose packages are the working tree's where
   * package-lock.json is the same but for the package's version, else
   * installed by npm ci. */
  checkout(ref: string, name?: string): Tree {
    const sha = Trees.resolve(ref);
    let dir = ROOT;
    if (ref === WORKING) {
      const changed = git(["status", "--porcelain", "--untracked-files=no"]) !== "";
      name ??= `the working tree (${sha.slice(0, 7)}${changed ? " with changes" : ""})`;
    } else {
      name ??= `${ref} (${sha.slice(0, 7)})`;
      dir = path.join(this.tmp, `tree-${this.made.length}-${sha.slice(0, 10)}`);
      git(["worktree", "add", "--detach", "--quiet", dir, sha]);
      this.made.push(dir);
    }
    const missing = NEEDS.find((f) => !fs.existsSync(path.join(dir, f)));
    if (missing) throw new ProbeError(`${name}: it has no ${missing}, so its page cannot be built here`);
    if (dir !== ROOT) {
      const lock = lockOf(dir);
      if (lock && lock === lockOf(ROOT))
        fs.symlinkSync(path.join(ROOT, "node_modules"), path.join(dir, "node_modules"), "junction");
      else {
        console.error(`${name}: its packages differ from the working tree's; npm ci installs them`);
        this.run(name, "npm ci", dir, process.platform === "win32" ? "npm.cmd" : "npm", [
          "ci",
          "--no-audit",
          "--no-fund",
        ]);
      }
    }
    this.run(name, "its page", dir, process.execPath, [
      "--experimental-strip-types",
      "--disable-warning=ExperimentalWarning",
      "scripts/build-page.ts",
    ]);
    return { name, dir, template: fs.readFileSync(path.join(dir, "dist", "template.html"), "utf8") };
  }

  /** Runs a step of a tree's checkout, its errors shown as they come; a step
   * that fails says which. */
  private run(name: string, what: string, cwd: string, command: string, args: string[]) {
    try {
      execFileSync(command, args, {
        cwd,
        stdio: ["ignore", "ignore", "inherit"],
        shell: process.platform === "win32" && command.endsWith(".cmd"),
      });
    } catch {
      throw new ProbeError(`${name}: ${what} failed to build, as said above`);
    }
  }

  /** Takes the worktrees away, and the folder they were in. */
  remove() {
    for (const dir of this.made.splice(0)) {
      // The link to the working tree's packages goes first: only the link.
      const link = path.join(dir, "node_modules");
      if (fs.lstatSync(link, { throwIfNoEntry: false })?.isSymbolicLink()) fs.unlinkSync(link);
      tryGit(["worktree", "remove", "--force", dir]);
    }
    tryGit(["worktree", "prune"]);
    fs.rmSync(this.tmp, { recursive: true, force: true });
  }
}

/** Writes the pages in `out` with the tree's template and its own build:
 * the fixture and the report from its own fixture, and `generated`. */
export async function writePages(tree: Tree, out: string, generated: PageData): Promise<Pages> {
  const { writePage } = (await import(pathToFileURL(path.join(tree.dir, "lib", "build.ts")).href)) as {
    writePage?: (dir: string, blob: string, out: string, template: string) => string;
  };
  if (typeof writePage !== "function")
    throw new ProbeError(`${tree.name}: its lib/build.ts has no writePage, so its pages cannot be written here`);
  const expected = (name: string) => {
    const data = JSON.parse(
      fs.readFileSync(path.join(tree.dir, "test", "fixture", "expected", name, "data.json"), "utf8"),
    ) as { built?: string };
    data.built = END;
    return data;
  };
  // The build says what it wrote: here, nobody needs to hear it.
  const write = (name: string, data: object) => {
    const said = process.stderr.write.bind(process.stderr);
    process.stderr.write = () => true;
    try {
      return writePage(out, JSON.stringify(data), path.join(out, name + ".html"), tree.template);
    } catch (e) {
      throw new ProbeError(`${tree.name}: its build failed to write the ${name} page: ${(e as Error).message}`);
    } finally {
      process.stderr.write = said;
    }
  };
  fs.mkdirSync(out, { recursive: true });
  return {
    fixture: write("fixture", expected("forges")),
    generated: write("generated", generated),
    report: write("report", expected("report")),
  };
}

/** Runs a probe: a ProbeError is said in one line, and exits with 2. */
export async function main(probe: () => Promise<number | void>) {
  try {
    process.exitCode = (await probe()) ?? 0;
  } catch (e) {
    if (!(e instanceof ProbeError)) throw e;
    console.error(e.message);
    process.exitCode = 2;
  }
}
