// The files a call touched, from its arguments alone: what it read, searched
// or edited, each by its whole path. A shell command's files only where its
// words name them plainly: a wrong file is worse than a missing one.
import os from "node:os";
import path from "node:path";
import { shellOf } from "./calls.ts";
import { TOUCHES } from "./data-rules.ts";
import { commandParts, homed } from "./shell.ts";
import { ArgumentError } from "./errors.ts";
import { isDict } from "./text.ts";

export { TOUCHES };
export type Touch = (typeof TOUCHES)[number];

/** The tools that run shell commands: one that failed may have run some of
 * its commands, and touched their files; a file tool that failed touched
 * none. */
export const SHELLS = new Set(["Bash", "exec_command", "shell", "local_shell", "bash", "powershell", "run_command"]);

/** A file a call touched: its path, whole where the call's folder is known,
 * and how. */
export interface Touched {
  path: string;
  touch: Touch;
}

/** The tools that name their files in their arguments: how they touch them,
 * and the arguments that hold them, the first given. Claude Code's tools,
 * then Codex's, Copilot's and Antigravity's. */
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
  view: ["read", "path"],
  edit: ["edit", "path"],
  create: ["edit", "path"],
  str_replace_editor: ["edit", "path"],
  glob: ["search", "path"],
  grep: ["search", "path"],
  rg: ["search", "path"],
  read_file: ["read", "Path", "AbsolutePath"],
  view_file: ["read", "AbsolutePath", "Path"],
  write_to_file: ["edit", "TargetFile"],
  write_file: ["edit", "Path", "TargetFile"],
  edit_file: ["edit", "Path", "TargetFile"],
  replace_file_content: ["edit", "TargetFile"],
  multi_replace_file_content: ["edit", "TargetFile"],
  grep_search: ["search", "SearchPath"],
  find_by_name: ["search", "SearchDirectory"],
  list_dir: ["search", "DirectoryPath"],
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
   * a file, unless one of the options `given` names gave it, as -e does. */
  pattern?: boolean;
  given?: { short: string; long: readonly string[] };
  /** The options after which its words are another command's, as fd's -x. */
  stop?: readonly string[];
}
const LISTING: Reader = { touch: "search", short: "" };
const PATTERN = { short: "ef", long: ["regexp", "file", "expression"] };
const GREP: Reader = {
  touch: "search",
  short: "efmABCdD",
  long: ["regexp", "file", "max-count", "after-context", "before-context", "context", "devices", "directories"].concat([
    "include",
    "exclude",
    "exclude-dir",
    "exclude-from",
    "binary-files",
    "label",
    "group-separator",
  ]),
  pattern: true,
  given: PATTERN,
};
const RG: Reader = {
  touch: "search",
  short: "efgtTmABCjMErd",
  long: ["regexp", "file", "glob", "iglob", "type", "type-not", "max-count", "after-context", "before-context"].concat(
    ["context", "threads", "max-columns", "encoding", "sort", "sortr", "type-add", "type-clear", "max-depth"],
    ["color", "colors", "replace", "ignore-file", "pre", "pre-glob", "path-separator", "max-filesize", "engine"],
    ["context-separator", "field-match-separator", "field-context-separator", "dfa-size-limit", "regex-size-limit"],
    ["hostname-bin", "hyperlink-format"],
  ),
  pattern: true,
  given: PATTERN,
};
const PAGER: Reader = { touch: "read", short: "bhjkoOpPtTxyz", long: ["log-file", "pattern", "tag", "tabs"] };
const SHELL: Record<string, Reader> = {
  cat: { touch: "read", short: "" },
  head: { touch: "read", short: "nc", long: ["lines", "bytes"] },
  tail: { touch: "read", short: "ncs", long: ["lines", "bytes", "sleep-interval", "pid", "max-unchanged-stats"] },
  nl: { touch: "read", short: "bdfhilnsvw" },
  less: PAGER,
  more: PAGER,
  wc: { touch: "read", short: "", long: ["files0-from"] },
  bat: { touch: "read", short: "lrmH", long: ["language", "line-range", "highlight-line", "style", "theme"] },
  sed: { touch: "read", short: "efl", long: ["expression", "file", "line-length"], pattern: true, given: PATTERN },
  grep: GREP,
  egrep: GREP,
  fgrep: GREP,
  rg: RG,
  ag: {
    touch: "search",
    short: "GABCgm",
    long: ["file-search-regex", "after", "before", "context", "ignore", "ignore-dir", "depth", "max-count"],
    pattern: true,
  },
  fd: {
    touch: "search",
    short: "edtESjc",
    long: ["extension", "max-depth", "min-depth", "exact-depth", "type", "exclude", "size", "threads", "color"].concat([
      "changed-within",
      "changed-before",
      "owner",
      "max-results",
      "base-directory",
      "search-path",
      "ignore-file",
    ]),
    pattern: true,
    stop: ["-x", "-X", "--exec", "--exec-batch"],
  },
  ls: {
    touch: "search",
    short: "IwT",
    long: ["ignore", "hide", "width", "format", "sort", "time-style", "block-size", "tabsize", "quoting-style"].concat([
      "indicator-style",
    ]),
  },
  tree: { touch: "search", short: "LIPo", long: ["filelimit", "timefmt", "charset"] },
  find: LISTING,
  tee: { touch: "edit", short: "" },
};

/** Whether a word names a file plainly: no variable, substitution, glob,
 * brace or another command's operator in it, no other person's home, not a
 * device, and not standard input. */
const plain = (w: string) => w !== "" && w !== "-" && !/[`*?[\]{}<>|&;]|(^|[^\\])\$|^~[^/]|^\/dev\//.test(w);

/** The folder a call's paths are whole from where the call's own is not
 * known: a relative path stays as written, and one from a folder a cd went
 * to from there names no file. */
/** The folder of a command whose folder is not known. */
export const UNKNOWN = path.resolve("/", "\u0000");

/** A path a call names, whole from the folder `at`; null where that folder
 * cannot be trusted. */
function whole(p: string, at: string, lost = false): string | null {
  const named = homed(p.replace(/\\\$/g, "$"));
  if (path.isAbsolute(named)) return path.resolve(named);
  if (lost || at.startsWith(UNKNOWN + path.sep)) return null;
  return at === UNKNOWN ? path.normalize(named) : path.resolve(at, named);
}

/** The files a command's words touch, its command first. */
function wordTouches(words: readonly string[], touchOf: (f: string, touch: Touch) => void): void {
  const name = words[0] ? path.basename(words[0]) : "";
  const reader = Object.hasOwn(SHELL, name) ? SHELL[name] : null;
  if (!reader) return;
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
      if (!ended && reader.stop?.includes(w.split("=")[0])) break;
      if (!ended && w === "--") ended = true;
      else if (!ended && w.startsWith("--")) {
        const [option, value] = w.slice(2).split(/=(.*)/s);
        if (name === "sed" && option === "in-place") touch = "edit";
        if (name === "rg" && option === "files") pattern = false;
        if (reader.given?.long.includes(option)) pattern = false;
        if (value === undefined && reader.long?.includes(option)) i++;
      } else if (!ended && w.startsWith("+") && reader === PAGER) continue;
      else if (!ended && w.startsWith("-") && w.length > 1) {
        for (let k = 1; k < w.length; k++) {
          const letter = w[k];
          if (name === "sed" && (letter === "i" || letter === "I")) {
            touch = "edit";
            // BSD's sed -i takes its backup's suffix apart: '' for none, or
            // one such as .bak.
            if (k === w.length - 1 && /^(?:\.[\w.~-]*)?$/.test(words[i + 1] ?? "-")) i++;
            break;
          }
          if (!reader.short.includes(letter)) continue;
          if (reader.given?.short.includes(letter)) pattern = false;
          if (k === w.length - 1) i++;
          break;
        }
      } else if (pattern) pattern = false;
      else files.push(w);
    }
  for (const f of files) touchOf(f, touch);
}

/** The files a shell command touches, from the folder `cwd`. */
function shellTouches(command: string, cwd: string): Touched[] {
  const out: Touched[] = [];
  for (const { words, out: written, at, lost, wrappers } of commandParts(command, cwd)) {
    const add = (f: string, touch: Touch) => {
      const p = plain(f) ? whole(f, at, lost) : null;
      if (p !== null) out.push({ path: p, touch });
    };
    for (const w of written) add(w, "edit");
    // What xargs runs takes its files from its input too, which no word names.
    if (!wrappers.includes("xargs")) wordTouches(words, add);
  }
  return out;
}

/** The argument vector a call ran without a shell, as Codex's may be. */
function argvOf(name: string, input: unknown): string[] | null {
  if (name !== "exec_command" && name !== "shell" && name !== "local_shell") return null;
  const argv = isDict(input) ? (Array.isArray(input.cmd) ? input.cmd : input.command) : null;
  if (!Array.isArray(argv) || !argv.every((a) => typeof a === "string")) return null;
  return argv.includes("-c") || argv.includes("-lc") ? null : argv;
}

/** The files a Codex patch changes, a moved file's new name too: from the
 * patch's text, or the changes it names. */
function patched(input: unknown, cwd: string): string[] {
  const text =
    typeof input === "string" ? input : isDict(input) && typeof input.input === "string" ? input.input : null;
  const named =
    text !== null
      ? [...text.matchAll(/^\*\*\* (?:(?:Add|Update|Delete) File|Move to): (.+)$/gm)].map((m) => m[1].trim())
      : isDict(input) && isDict(input.changes)
        ? Object.keys(input.changes)
        : [];
  return named.map((p) => whole(p, cwd)).filter((p) => p !== null);
}

/** The MCP servers whose tools act on this machine's files, by their name:
 * a remote server's read_file reads no file here. */
const LOCAL_FILES = /(?:^|[_-])(?:file-?system|filesystem|fs|files|desktop[_-]?commander)$/i;

/** The files the call `name` touched, from its arguments, in the folder
 * `cwd` where it is known; the same file and touch once. */
export function touchesOf(name: string | null, input: unknown, cwd: string | null): Touched[] {
  if (name === null) return [];
  const at = cwd ?? UNKNOWN;
  let got: Touched[] = [];
  const argv = argvOf(name, input);
  const command =
    shellOf(name, input) ?? (name === "shell" || name === "local_shell" ? shellOf("exec_command", input) : null);
  if (argv !== null)
    wordTouches(argv, (f, touch) => {
      const p = plain(f) ? whole(f, at) : null;
      if (p !== null) got.push({ path: p, touch });
    });
  else if (command !== null) got = shellTouches(command, at);
  else if (name === "apply_patch") got = patched(input, at).map((p) => ({ path: p, touch: "edit" }));
  else {
    const served = name.startsWith("mcp__") ? name.slice(5).split("__") : null;
    const rule =
      served !== null
        ? served.length === 2 && LOCAL_FILES.test(served[0]) && Object.hasOwn(SERVED, served[1])
          ? SERVED[served[1]]
          : null
        : Object.hasOwn(TOOLS, name)
          ? TOOLS[name]
          : null;
    if (rule && isDict(input)) {
      // Copilot's editor tool views a file as it edits one, by its command.
      const [touch, ...keys] =
        name === "str_replace_editor" && input.command === "view" ? (["read", ...rule.slice(1)] as const) : rule;
      const key = keys.find((k) => input[k] !== undefined && input[k] !== null);
      const given = key === undefined ? [] : Array.isArray(input[key]) ? input[key] : [input[key]];
      for (const p of given)
        if (typeof p === "string" && p.trim() && !p.trim().startsWith("/dev/")) {
          const whole_ = whole(p.trim(), at);
          if (whole_ !== null) got.push({ path: whole_, touch });
        }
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

/** A path as an answer shows it: from the session's folder where it is in
 * it, else from the home folder as ~, else whole. */
export function shownPath(p: string, folder: string | null): string {
  if (!path.isAbsolute(p)) return p;
  if (folder && (p === folder || p.startsWith(folder.endsWith(path.sep) ? folder : folder + path.sep)))
    return path.relative(folder, p) || ".";
  const home = path.resolve(os.homedir());
  return p === home || p.startsWith(home + path.sep) ? "~" + p.slice(home.length) : p;
}

/** A test of the paths a file asked for names: a whole path, or ~, that
 * file alone; another, any path that ends with it, from a folder's start,
 * the ./ and ../ it starts with left out. */
export function fileMatcher(given: readonly string[]): ((p: string) => boolean) | null {
  const asked = given.map((g) => g.trim()).filter(Boolean);
  if (!asked.length) return null;
  const tests = asked.map((g) => {
    const named = homed(g);
    if (path.isAbsolute(named)) {
      const exact = path.resolve(named);
      return (p: string) => p === exact;
    }
    // In this system's separators, as the paths it is matched against.
    const end = path
      .normalize(named)
      .replace(/^(?:\.\.?(?:[\\/]|$))+/, "")
      .replace(/[\\/]$/, "");
    if (!end) throw new ArgumentError("takes a file, such as lib/store.ts, not a folder above it", "file");
    return (p: string) => p === end || p.endsWith(path.sep + end);
  });
  return (p) => tests.some((t) => t(p));
}

/** The test of `calls --file`: null where no file is asked of. */
export function touchesAsked(given: readonly string[] | undefined) {
  const asked = fileMatcher(given ?? []);
  if (!asked) return null;
  // A name the line may write escaped, as JSON or a shell does, is no test.
  const names = [...new Set((given ?? []).map((g) => path.basename(g.trim())))];
  const plainNames = names.every((n) => /^[\w.-]+$/.test(n));
  return {
    /** Whether a line's bytes may name one, before it is parsed. */
    line: (line: Buffer) => !plainNames || names.some((n) => line.includes(n)),
    /** Whether a call touched one. */
    call: (name: string, input: unknown, cwd: string | null) => touchesOf(name, input, cwd).some((t) => asked(t.path)),
  };
}
