// The files a call touched, from its arguments alone: what it read, searched
// or edited, each by its whole path. A shell command's files only where its
// words name them plainly: a wrong file is worse than a missing one.
import os from "node:os";
import path from "node:path";
import { shellOf } from "./calls.ts";
import { commandParts, homed } from "./shell.ts";
import { isDict } from "./text.ts";

export const TOUCHES = ["read", "search", "edit"] as const;
export type Touch = (typeof TOUCHES)[number];

/** A file a call touched: its path, whole where the call's folder is known,
 * and how. */
export interface Touched {
  path: string;
  touch: Touch;
}

/** The tools that name their files in their arguments: how they touch them,
 * and the arguments that hold them, the first given. */
const TOOLS: Record<string, [Touch, ...string[]]> = {
  Read: ["read", "file_path"],
  NotebookRead: ["read", "notebook_path"],
  Edit: ["edit", "file_path"],
  MultiEdit: ["edit", "file_path"],
  Write: ["edit", "file_path"],
  NotebookEdit: ["edit", "notebook_path"],
  Grep: ["search", "path"],
  Glob: ["search", "path"],
  LS: ["search", "path"],
  view_image: ["read", "path"],
};

/** The tools of MCP servers of files, by their own name, as
 * mcp__filesystem__read_file. */
const SERVED: Record<string, [Touch, ...string[]]> = {
  read_file: ["read", "path"],
  read_text_file: ["read", "path"],
  read_media_file: ["read", "path"],
  read_multiple_files: ["read", "paths"],
  write_file: ["edit", "path"],
  edit_file: ["edit", "path"],
  edit_block: ["edit", "file_path", "path"],
  search_files: ["search", "path"],
  list_directory: ["search", "path"],
  directory_tree: ["search", "path"],
};

/** The shell commands that touch the files they are given, each with the
 * options that take a value, short as letters and long as words. */
interface Reader {
  touch: Touch;
  short: string;
  long?: readonly string[];
  /** Whether its first word that is no option is a pattern or a script, not
   * a file, unless an option gave it, as -e does. */
  pattern?: boolean;
}
const LISTING: Reader = { touch: "search", short: "" };
const GREP: Reader = {
  touch: "search",
  short: "efmABCdD",
  long: ["regexp", "file", "max-count", "after-context", "before-context", "context", "devices", "directories"],
  pattern: true,
};
const RG: Reader = {
  touch: "search",
  short: "efgtTmABCjME",
  long: ["regexp", "file", "glob", "iglob", "type", "type-not", "max-count", "after-context", "before-context"].concat([
    "context",
    "threads",
    "max-columns",
    "encoding",
    "sort",
    "sortr",
    "type-add",
    "max-depth",
    "color",
  ]),
  pattern: true,
};
const SHELL: Record<string, Reader> = {
  cat: { touch: "read", short: "" },
  head: { touch: "read", short: "nc", long: ["lines", "bytes"] },
  tail: { touch: "read", short: "ncs", long: ["lines", "bytes"] },
  nl: { touch: "read", short: "bdfhilnsvw" },
  less: { touch: "read", short: "" },
  more: { touch: "read", short: "" },
  wc: { touch: "read", short: "" },
  bat: { touch: "read", short: "lrmH", long: ["language", "line-range", "highlight-line", "style", "theme"] },
  sed: { touch: "read", short: "ef", long: ["expression", "file"], pattern: true },
  grep: GREP,
  egrep: GREP,
  fgrep: GREP,
  rg: RG,
  ag: { touch: "search", short: "GAB", long: ["file-search-regex", "after", "before", "context"], pattern: true },
  fd: { touch: "search", short: "edtE", long: ["extension", "max-depth", "type", "exclude"], pattern: true },
  ls: LISTING,
  tree: { touch: "search", short: "LIP" },
  find: LISTING,
  tee: { touch: "edit", short: "" },
};

/** Whether a word names a file plainly: no variable, substitution or glob,
 * and not standard input. */
const plain = (w: string) => w !== "" && w !== "-" && !/[`*?[]|(^|[^\\])\$/.test(w);

/** A path a call names, whole from the folder `at`, where it is known. */
function whole(p: string, at: string | null): string {
  const named = homed(p.replace(/\\\$/g, "$"));
  if (path.isAbsolute(named)) return path.normalize(named);
  return at ? path.resolve(at, named) : path.normalize(named);
}

/** The files a shell command's parts touch, from the folder `cwd`. */
function shellTouches(command: string, cwd: string | null): Touched[] {
  const out: Touched[] = [];
  for (const { words, out: written, at } of commandParts(command, cwd ?? "")) {
    const base = cwd ? at : null;
    for (const w of written) if (plain(w) && !w.startsWith("/dev/")) out.push({ path: whole(w, base), touch: "edit" });
    const name = words[0] ? path.basename(words[0]) : "";
    const reader = Object.hasOwn(SHELL, name) ? SHELL[name] : null;
    if (!reader) continue;
    let touch = reader.touch,
      pattern = reader.pattern === true,
      ended = false;
    const files: string[] = [];
    // find's folders come first, after -H, -L or -P, then its expression.
    if (name === "find")
      for (const w of words.slice(1).filter((w) => !/^-[HLP]$/.test(w))) {
        if (/^[-(!]/.test(w)) break;
        files.push(w);
      }
    else
      for (let i = 1; i < words.length; i++) {
        const w = words[i];
        if (!ended && w === "--") ended = true;
        else if (!ended && w.startsWith("--")) {
          const [option, value] = w.slice(2).split(/=(.*)/s);
          if (name === "sed" && option === "in-place") touch = "edit";
          if (name === "rg" && option === "files") pattern = false;
          if (option === "regexp" || option === "file" || option === "expression") pattern = false;
          if (value === undefined && reader.long?.includes(option)) i++;
        } else if (!ended && w.startsWith("-") && w.length > 1) {
          for (let k = 1; k < w.length; k++) {
            const letter = w[k];
            if (name === "sed" && letter === "i") {
              touch = "edit";
              // BSD's sed -i takes its backup's suffix apart, '' for none.
              if (k === w.length - 1 && words[i + 1] === "") i++;
              break;
            }
            if (!reader.short.includes(letter)) continue;
            if (letter === "e" || letter === "f") pattern = false;
            if (k === w.length - 1) i++;
            break;
          }
        } else if (pattern) pattern = false;
        else files.push(w);
      }
    for (const f of files) if (plain(f)) out.push({ path: whole(f, base), touch });
  }
  return out;
}

/** The files a Codex patch changes, a moved file's new name too: from the
 * patch's text, or the changes it names. */
function patched(input: unknown, cwd: string | null): string[] {
  const text =
    typeof input === "string" ? input : isDict(input) && typeof input.input === "string" ? input.input : null;
  if (text !== null)
    return [...text.matchAll(/^\*\*\* (?:(?:Add|Update|Delete) File|Move to): (.+)$/gm)].map((m) =>
      whole(m[1].trim(), cwd),
    );
  return isDict(input) && isDict(input.changes) ? Object.keys(input.changes).map((p) => whole(p, cwd)) : [];
}

/** The files the call `name` touched, from its arguments, in the folder
 * `cwd` where it is known; the same file and touch once. */
export function touchesOf(name: string | null, input: unknown, cwd: string | null): Touched[] {
  if (name === null) return [];
  let got: Touched[] = [];
  const command =
    shellOf(name, input) ?? (name === "shell" || name === "local_shell" ? shellOf("exec_command", input) : null);
  if (command !== null) got = shellTouches(command, cwd);
  else if (name === "apply_patch") got = patched(input, cwd).map((p) => ({ path: p, touch: "edit" }));
  else {
    const own = name.startsWith("mcp__") ? name.slice(name.lastIndexOf("__") + 2) : null;
    const rule =
      own !== null
        ? Object.hasOwn(SERVED, own)
          ? SERVED[own]
          : null
        : Object.hasOwn(TOOLS, name)
          ? TOOLS[name]
          : null;
    if (rule && isDict(input)) {
      const [touch, ...keys] = rule;
      const key = keys.find((k) => input[k] !== undefined && input[k] !== null);
      const given = key === undefined ? [] : Array.isArray(input[key]) ? input[key] : [input[key]];
      for (const p of given) if (typeof p === "string" && p.trim()) got.push({ path: whole(p.trim(), cwd), touch });
    }
  }
  const seen = new Set<string>();
  return got.filter((t) => {
    const key = `${t.touch}\0${t.path}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** Whether a call of this tool may touch a file, by its name alone. */
export function mayTouch(name: string): boolean {
  if (name.startsWith("mcp__")) return Object.hasOwn(SERVED, name.slice(name.lastIndexOf("__") + 2));
  return (
    Object.hasOwn(TOOLS, name) ||
    name === "apply_patch" ||
    name === "Bash" ||
    name === "exec_command" ||
    name === "shell" ||
    name === "local_shell"
  );
}

/** A path as an answer shows it: from the session's folder where it is in
 * it, else from the home folder as ~, else whole. */
export function shownPath(p: string, folder: string | null): string {
  if (!path.isAbsolute(p)) return p;
  if (folder && (p === folder || p.startsWith(folder.endsWith(path.sep) ? folder : folder + path.sep)))
    return path.relative(folder, p) || ".";
  const home = os.homedir();
  return p === home || p.startsWith(home + path.sep) ? "~" + p.slice(home.length) : p;
}

/** A test of the paths a file asked for names: a whole path, or ~, that
 * file alone; another, any path that ends with it, from a folder's start. */
export function fileMatcher(given: readonly string[]): ((p: string) => boolean) | null {
  const asked = given.map((g) => g.trim()).filter(Boolean);
  if (!asked.length) return null;
  const tests = asked.map((g) => {
    const named = homed(g);
    if (path.isAbsolute(named)) {
      const exact = path.normalize(named).replace(/(.)\/$/, "$1");
      return (p: string) => p === exact;
    }
    const end = path.normalize(named).replace(/^\.\//, "").replace(/\/$/, "");
    return (p: string) => p === end || p.endsWith("/" + end);
  });
  return (p) => tests.some((t) => t(p));
}

/** The test of `calls --file`: null where no file is asked of. */
export function touchesAsked(given: readonly string[] | undefined) {
  const asked = fileMatcher(given ?? []);
  if (!asked) return null;
  const names = [...new Set((given ?? []).map((g) => path.basename(g.trim())).filter(Boolean))];
  return {
    /** Whether a line's bytes may name one, before it is parsed. */
    line: (line: Buffer) => names.some((n) => line.includes(n)),
    /** Whether a call touched one. */
    call: (name: string, input: unknown, cwd: string | null) => touchesOf(name, input, cwd).some((t) => asked(t.path)),
  };
}
