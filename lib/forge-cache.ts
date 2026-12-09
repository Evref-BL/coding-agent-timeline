/**
 * What the forges and git answered, kept between commands in one file of
 * the user's cache folder, a part for each command that asks them: `prs`'s
 * pull requests by repository, the build's searches and releases, GitLab's
 * last answer, each repository's commits. It holds titles and branch names,
 * never prompts.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/** The folder this package keeps what it can make again in: the forges'
 * answers, the pages written for a question. */
export function cacheDir(): string {
  const base =
    process.env.XDG_CACHE_HOME ||
    (process.platform === "win32" && process.env.LOCALAPPDATA) ||
    path.join(os.homedir(), ".cache");
  return path.join(base, "coding-agent-timeline");
}

/** How long an answer that can still change is kept before the forge is
 * asked again, in seconds. */
export const FRESH = 15 * 60;

const file = () => path.join(cacheDir(), "forges.json");
// The file a version before this one kept `prs`'s answers in.
const OLD = "github-prs.json";

/** What `f` holds: {} where it is missing or not an object of JSON, null
 * where it could not be read, as while another command renames it. */
function readFile(f: string): Record<string, unknown> | null {
  let text: string;
  try {
    text = fs.readFileSync(f, "utf8");
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "ENOENT" ? {} : null;
  }
  try {
    const v: unknown = JSON.parse(text);
    return v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/** The part `name` of what is kept, or undefined; for `prs`, what the
 * version before kept, where nothing is kept yet. */
export function readPart<T>(name: string): T | undefined {
  const all = readFile(file()) ?? {};
  if (Object.hasOwn(all, name)) return all[name] as T;
  if (name === "prs" && fs.existsSync(path.join(cacheDir(), OLD)))
    return (readFile(path.join(cacheDir(), OLD)) ?? undefined) as T | undefined;
  return undefined;
}

/** Keeps `value` as the part `name`, and the other parts as the file holds
 * them now, read again just before: two commands writing at once lose at
 * most the other's latest part, never the file, which a rename replaces
 * whole. Where the file cannot be read, nothing is written, lest the other
 * parts be lost. Answers whether it was kept; kept or not, the answer
 * stands. */
export function writePart(name: string, value: unknown): boolean {
  const tmp = `${file()}.${process.pid}.tmp`;
  try {
    const all = readFile(file());
    if (all === null) return false;
    all[name] = value;
    fs.mkdirSync(cacheDir(), { recursive: true });
    fs.writeFileSync(tmp, JSON.stringify(all));
    fs.renameSync(tmp, file());
  } catch {
    // Not kept: asked again next time.
    try {
      fs.rmSync(tmp, { force: true });
    } catch {
      // No folder to leave it in.
    }
    return false;
  }
  // What the version before kept is in the new file once `prs` wrote it.
  if (name === "prs")
    try {
      fs.rmSync(path.join(cacheDir(), OLD), { force: true });
    } catch {
      // Read again, and removed, next time.
    }
  return true;
}
