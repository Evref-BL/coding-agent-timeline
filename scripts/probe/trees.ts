// The trees the probes run the page of: the working tree, or a git ref
// checked out in a temporary worktree, each with the template built from its
// own page/ and the pages written with its own build.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import type { PageData } from "../../lib/data.ts";
import { END } from "./generate.ts";

export const ROOT = path.resolve(import.meta.dirname, "..", "..");
/** The working tree, named as a ref: what is on disk, changes included. */
export const WORKING = ".";

const git = (args: string[], cwd = ROOT) =>
  execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const tryGit = (args: string[]) => {
  try {
    return git(args);
  } catch {
    return null;
  }
};

/** The commit a branch is compared with when none is named: its merge base
 * with the branch it was made from, which is its upstream unless that is its
 * own copy on the remote, else the remote's default branch. */
export function defaultBase(): { ref: string; name: string } {
  const branch = tryGit(["branch", "--show-current"]),
    upstream = tryGit(["rev-parse", "--abbrev-ref", "@{upstream}"]);
  const from =
    upstream && !(branch && upstream.endsWith("/" + branch))
      ? upstream
      : (tryGit(["rev-parse", "--abbrev-ref", "origin/HEAD"]) ?? "main");
  const ref = git(["merge-base", "HEAD", from]);
  return { ref, name: `the merge base with ${from}, ${ref.slice(0, 7)}` };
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

/** The trees checked out, which `remove` takes away. */
export class Trees {
  readonly tmp: string;
  readonly made: string[] = [];

  constructor(tmp: string) {
    this.tmp = tmp;
  }

  /** `ref` with its template built: the working tree for WORKING, else a
   * worktree of the commit, whose packages are the working tree's where
   * package-lock.json is the same, else installed by npm ci. */
  checkout(ref: string, name?: string): Tree {
    let dir = ROOT;
    if (ref === WORKING) {
      const changed = git(["status", "--porcelain", "--untracked-files=no"]) !== "";
      name ??= `the working tree (${git(["rev-parse", "--short=7", "HEAD"])}${changed ? " with changes" : ""})`;
    } else {
      // A branch of the remote's needs no prefix.
      const sha = [ref, `origin/${ref}`]
        .map((r) => tryGit(["rev-parse", "--verify", "--quiet", `${r}^{commit}`]))
        .find(Boolean);
      if (!sha) throw new Error(`${ref}: no such commit, here or on origin`);
      name ??= `${ref} (${sha.slice(0, 7)})`;
      dir = path.join(this.tmp, `tree-${this.made.length}-${sha.slice(0, 10)}`);
      git(["worktree", "add", "--detach", "--quiet", dir, sha]);
      this.made.push(dir);
      const lock = (where: string) => fs.readFileSync(path.join(where, "package-lock.json"), "utf8");
      if (fs.existsSync(path.join(dir, "package-lock.json")) && lock(dir) === lock(ROOT))
        fs.symlinkSync(path.join(ROOT, "node_modules"), path.join(dir, "node_modules"), "junction");
      else {
        console.error(`${name}: its packages differ from the working tree's; npm ci installs them`);
        execFileSync(process.platform === "win32" ? "npm.cmd" : "npm", ["ci", "--no-audit", "--no-fund"], {
          cwd: dir,
          stdio: ["ignore", "ignore", "inherit"],
          shell: process.platform === "win32",
        });
      }
    }
    execFileSync(
      process.execPath,
      ["--experimental-strip-types", "--disable-warning=ExperimentalWarning", "scripts/build-page.ts"],
      { cwd: dir, stdio: ["ignore", "ignore", "inherit"] },
    );
    return { name, dir, template: fs.readFileSync(path.join(dir, "dist", "template.html"), "utf8") };
  }

  /** Takes the worktrees away. */
  remove() {
    for (const dir of this.made.splice(0)) {
      // The link to the working tree's packages goes first: only the link.
      const link = path.join(dir, "node_modules");
      if (fs.lstatSync(link, { throwIfNoEntry: false })?.isSymbolicLink()) fs.unlinkSync(link);
      tryGit(["worktree", "remove", "--force", dir]);
    }
    tryGit(["worktree", "prune"]);
  }
}

/** Writes the pages in `out` with the tree's template and its own build:
 * the fixture and the report from its own fixture, and `generated`. */
export async function writePages(tree: Tree, out: string, generated: PageData): Promise<Pages> {
  const { writePage } = (await import(pathToFileURL(path.join(tree.dir, "lib", "build.ts")).href)) as {
    writePage: (dir: string, blob: string, out: string, template: string) => string;
  };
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
