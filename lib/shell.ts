// Shell commands read as the shell reads them, as far as a command alone
// tells: their words, the folders they name and the folder they act in.
import os from "node:os";
import path from "node:path";
import { shellOf } from "./calls.ts";

/** A command's here-document: its text, and whether a shell reads it as
 * a script, as bash <<EOF does. */
export interface Heredoc {
  text: string;
  shell: boolean;
}

/** A here-document's mark, in a scanned command's code: <<, a mark no
 * command writes, and its number. */
const HEREDOC = "<<\u0001";

/** Where a shell reads text other than plain words: in $(…) or `…`, which
 * run commands, in quotes, in $((…)) and in ${…}. */
type Nest = "sub" | "tick" | "dq" | "sq" | "ansi" | "arith" | "brace";

/** What the text at `i` does in `nest` (none: the command itself), `depth`
 * the ( it has open: how many characters it takes, and the nest it opens or
 * closes, or the depth it leaves. */
function step(
  s: string,
  i: number,
  nest: Nest | undefined,
  depth: number,
): { len: number; open?: Nest; close?: true; depth?: number } {
  const c = s[i];
  switch (nest) {
    case "sq":
      return c === "'" ? { len: 1, close: true } : { len: 1 };
    case "ansi":
      return c === "\\" ? { len: 2 } : c === "'" ? { len: 1, close: true } : { len: 1 };
    case "arith":
      if (c === "(") return { len: 1, depth: depth + 1 };
      if (c === ")") return depth === 0 && s[i + 1] === ")" ? { len: 2, close: true } : { len: 1, depth: depth - 1 };
      return { len: 1 };
    case "dq":
    case "brace":
      if (c === "\\") return { len: 2 };
      if (c === (nest === "dq" ? '"' : "}")) return { len: 1, close: true };
      if (nest === "brace" && (c === "'" || c === '"')) return { len: 1, open: c === "'" ? "sq" : "dq" };
      break;
    default:
      if (c === "\\") return { len: 2 };
      if (c === "'") return { len: 1, open: "sq" };
      if (c === '"') return { len: 1, open: "dq" };
      if (c === "$" && s[i + 1] === "'") return { len: 2, open: "ansi" };
      if ((c === "<" || c === ">") && s[i + 1] === "(") return { len: 2, open: "sub" };
      if (nest === "sub" && c === "(") return { len: 1, depth: depth + 1 };
      if (nest === "sub" && c === ")") return depth === 0 ? { len: 1, close: true } : { len: 1, depth: depth - 1 };
  }
  if (c === "`") return nest === "tick" ? { len: 1, close: true } : { len: 1, open: "tick" };
  if (c === "$" && s.startsWith("((", i + 1)) return { len: 3, open: "arith" };
  if (c === "$" && s[i + 1] === "(") return { len: 2, open: "sub" };
  if (c === "$" && s[i + 1] === "{") return { len: 2, open: "brace" };
  return { len: 1 };
}

/** Whether a nest's text is commands, where words, comments and
 * here-documents are read as in the command itself. */
const runs = (nest: Nest | undefined) => nest === undefined || nest === "sub" || nest === "tick";

let lastScan: [string, { code: string; docs: Heredoc[] }] | undefined;

/** A shell command as the shell reads it before its words: its comments
 * left out, and its here-documents taken apart, each <<WORD replaced by a
 * mark and the lines up to WORD by nothing, or kept as code where a shell
 * reads them. Quotes, $(…), `…`, $((…)) and ${…} are followed, so that a #
 * or a << in quotes is no comment or here-document, and one in a $(…), even
 * in quotes, is. */
export function scan(command: string): { code: string; docs: Heredoc[] } {
  if (lastScan?.[0] === command) return lastScan[1];
  const docs: Heredoc[] = [];
  const nests: { nest: Nest; depth: number }[] = [];
  let out = "",
    i = 0,
    line = 0;
  const pending: { end: string; tabs: boolean; doc: Heredoc }[] = [];
  const n = command.length;
  while (i < n) {
    const c = command[i];
    const top = nests[nests.length - 1];
    if (runs(top?.nest)) {
      if (c === "#" && (i === 0 || /[\s;&|()`]/.test(command[i - 1]))) {
        while (i < n && command[i] !== "\n") i++;
        continue;
      }
      if (c === "<" && command[i + 1] === "<" && command[i + 2] !== "<" && command[i - 1] !== "<") {
        const m = /^<<(-?)[ \t]*(?:"([^"\n]+)"|'([^'\n]+)'|\\?([A-Za-z_][\w.-]*))/.exec(command.slice(i, i + 200));
        if (m) {
          const doc: Heredoc = {
            text: "",
            shell: /(?:^|[;&|(]\s*|\s)(?:ba|z)?sh(?:\s+-\w+)*\s*$/.test(out.slice(line)),
          };
          pending.push({ end: m[2] ?? m[3] ?? m[4], tabs: m[1] === "-", doc });
          out += HEREDOC + docs.length + " ";
          docs.push(doc);
          i += m[0].length;
          continue;
        }
      }
      if (c === "\n" && pending.length) {
        out += "\n";
        i++;
        for (const { end, tabs, doc } of pending.splice(0)) {
          const body: string[] = [];
          while (i < n) {
            const stop = command.indexOf("\n", i);
            const text = command.slice(i, stop < 0 ? n : stop);
            i = stop < 0 ? n : stop + 1;
            if ((tabs ? text.replace(/^\t+/, "") : text).replace(/\r$/, "") === end) break;
            body.push(text);
          }
          doc.text = body.join("\n");
          // The text a shell reads is read as code too: its comments and
          // here-documents taken out, these numbered after the command's.
          if (doc.shell) {
            const inner = scan(doc.text);
            const [first, ...marked] = inner.code.split(HEREDOC);
            out += [first, ...marked.map((m) => m.replace(/^\d+/, (k) => String(docs.length + Number(k))))].join(
              HEREDOC,
            );
            out += "\n";
            docs.push(...inner.docs);
          }
        }
        line = out.length;
        continue;
      }
      if (c === "\n") line = out.length + 1;
    }
    const r = step(command, i, top?.nest, top?.depth ?? 0);
    if (r.open) nests.push({ nest: r.open, depth: 0 });
    else if (r.close) nests.pop();
    else if (r.depth !== undefined) top.depth = r.depth;
    out += command.slice(i, i + r.len);
    i += r.len;
  }
  const scanned = { code: out, docs };
  lastScan = [command, scanned];
  return scanned;
}

/** A shell command's words and operators, in order, quotes kept: a word
 * runs on across its quoted pieces and substitutions, as `"$PWD"/x` and
 * a=$(b c) do; a line continued with a backslash is one line; a redirection
 * such as 2>&1 is a word; ( and ) are operators; its comments, and the text
 * of its here-documents no shell reads, are left out (see scan). */
export function shellWords(command: string): string[] {
  return codeWords(scan(command).code);
}

/** The words of code scan answered. */
function codeWords(code: string): string[] {
  // A backslash at a line's end, not one escaped, continues it.
  const s = code.replace(/(?<!\\)((?:\\\\)*)\\\n/g, "$1 ");
  const out: string[] = [];
  const nests: { nest: Nest; depth: number }[] = [];
  let word = "";
  const end = () => {
    if (word !== "") out.push(word);
    word = "";
  };
  for (let i = 0; i < s.length;) {
    const c = s[i];
    if (!nests.length) {
      if (c === " " || c === "\t" || c === "\r") {
        end();
        i++;
        continue;
      }
      if (s.startsWith(HEREDOC, i)) {
        end();
        const m = /^\d+/.exec(s.slice(i + HEREDOC.length))!;
        out.push(HEREDOC + m[0]);
        i += HEREDOC.length + m[0].length;
        continue;
      }
      const op = /^(?:\n|&&|\|\||[|;()]|&(?!>))/.exec(s.slice(i, i + 2));
      if (op && !(op[0] === "&" && /[<>]$/.test(word))) {
        end();
        out.push(op[0]);
        i += op[0].length;
        continue;
      }
    }
    const top = nests[nests.length - 1];
    const r = step(s, i, top?.nest, top?.depth ?? 0);
    if (r.open) nests.push({ nest: r.open, depth: 0 });
    else if (r.close) nests.pop();
    else if (r.depth !== undefined) top.depth = r.depth;
    word += s.slice(i, i + r.len);
    i += r.len;
  }
  end();
  return out;
}

/** Whether a word of shellWords is an operator that ends a command. */
export const isOperator = (w: string) => /^(?:\n|&&|\|\||[|;&()])$/.test(w);

/** The commands of a word: the text of each $(…) and `…` in it, quoted or
 * not, outermost first. */
function substitutions(w: string): string[] {
  const out: string[] = [];
  const nests: { nest: Nest; depth: number; from: number }[] = [];
  for (let i = 0; i < w.length;) {
    const top = nests[nests.length - 1];
    const r = step(w, i, top?.nest, top?.depth ?? 0);
    i += r.len;
    if (r.open) nests.push({ nest: r.open, depth: 0, from: i });
    else if (r.close) {
      const done = nests.pop()!;
      if (runs(done.nest) && !nests.some((x) => x.nest === "sub" || x.nest === "tick"))
        out.push(w.slice(done.from, i - 1));
    } else if (r.depth !== undefined) top.depth = r.depth;
  }
  return out;
}

/** A word with its quotes taken off. A $ the shell keeps as written, in
 * single quotes or escaped, stays as \$, so that no variable is read from
 * it. */
export const unquoted = (w: string) =>
  w.replace(
    /"((?:[^"\\]|\\.)*)"|\$'((?:[^'\\]|\\.)*)'|'([^']*)'|\\(.)/g,
    (_, d?: string, c?: string, s?: string, e?: string) =>
      d !== undefined
        ? d.replace(/\\(["\\`])/g, "$1")
        : c !== undefined
          ? c
          : s !== undefined
            ? s.replace(/\$/g, "\\$")
            : e === "$"
              ? "\\$"
              : e!,
  );

export const homed = (p: string) => p.replace(/^~(?=\/|$)/, os.homedir());

/** A folder a shell command names, as the shell reads it in the folder
 * `shell`: ~, $HOME and ${HOME} at its start the home folder, $PWD, ${PWD},
 * $(pwd) and `pwd` the shell's own folder. Another variable stays as
 * written, a folder nobody knows. */
export const shellPath = (w: string, shell: string) =>
  homed(w)
    .replace(/^(?:\$HOME|\$\{HOME\})(?=\/|$)/, os.homedir())
    .replace(/^(?:\$PWD|\$\{PWD\}|\$\(pwd\)|`pwd`)(?=\/|$)/, () => shell);

/** A redirection, as spelt: 2>&1, >file, < in; the file it names, where
 * it names none itself, is the next word. */
const REDIRECT = /^(?:\d+|&)?(?:>>?|<|>&|<&|&>>?)(.*)$/s;

/** A part of a command, between &&, ||, ;, |, &, ( and ) and line ends:
 * its words, quotes kept; the files its > and >> write; the here-documents
 * it reads, by number; the folder it runs in, and whether a cd before it
 * went to a folder no word names plainly. */
interface Part {
  words: string[];
  out: string[];
  docs: number[];
  at: string;
  lost: boolean;
}

/** The parts of scanned code (see Part), from the folder `cwd`: cd and
 * pushd followed, and a subshell's own left where its ) ends it. */
function partsOf(code: string, cwd: string): (Part & { after: string })[] {
  const parts: (Part & { after: string })[] = [{ words: [], out: [], docs: [], at: cwd, lost: false, after: "" }];
  const raw = codeWords(code);
  for (let k = 0; k < raw.length; k++) {
    const w = raw[k];
    const part = parts[parts.length - 1];
    // An arithmetic command, (( … )), compares: its > writes no file.
    if (w === "(" && raw[k + 1] === "(") {
      const end = raw.findIndex((x, j) => j > k + 1 && x === ")" && raw[j + 1] === ")");
      if (end > 0) {
        k = end + 1;
        continue;
      }
    }
    if (isOperator(w)) parts.push({ words: [], out: [], docs: [], at: cwd, lost: false, after: w });
    else if (w.startsWith(HEREDOC)) part.docs.push(Number(w.slice(HEREDOC.length)));
    else {
      const r = REDIRECT.exec(w);
      if (!r) part.words.push(w);
      else {
        const target = r[1] !== "" ? r[1] : k + 1 < raw.length && !isOperator(raw[k + 1]) ? raw[++k] : "";
        // In [[ … ]], > compares.
        const compares = part.words[lead(part.words)] === "[[";
        if (
          !compares &&
          /^(?:\d+|&)?>>?$/.test(w.slice(0, w.length - r[1].length)) &&
          target &&
          !target.startsWith("&")
        )
          part.out.push(target);
      }
    }
  }
  const outer: { at: string; lost: boolean }[] = [];
  let at = cwd,
    lost = false;
  for (const p of parts) {
    if (p.after === "(") outer.push({ at, lost });
    else if (p.after === ")") ({ at, lost } = outer.pop() ?? { at, lost });
    p.at = at;
    p.lost = lost;
    const words = clean(p.words);
    const to = goesTo(words, at);
    if (to !== null) {
      const named = shellPath(words[1], at);
      lost = /[$`*?[{]|^~/.test(named) || (lost && !path.isAbsolute(named));
      at = to;
    } else if (/^(?:cd|pushd|popd)$/.test(words[0] ?? "")) lost = true;
  }
  return parts;
}

/** The words that open a command or a block, not a command themselves. */
const KEYWORD = new Set(["if", "then", "else", "elif", "fi", "do", "done", "while", "until", "!", "{", "}"]);

/** Where a part's command starts among its words, quotes kept: after the
 * words that open a block, as then and { do, a function's name, and the
 * variables it sets for itself. */
function lead(raw: string[]): number {
  let i = 0;
  while (i < raw.length)
    if (KEYWORD.has(raw[i]) || /^[A-Za-z_]\w*=/.test(raw[i])) i++;
    else if (raw[i] === "function") i += 2;
    else break;
  return i;
}

/** A part's words, quotes taken off, from its command on (see lead and
 * unwrapped). */
function clean(raw: string[]): string[] {
  const words = raw.slice(lead(raw)).map((w) => unquoted(w));
  return words.slice(unwrapped(words));
}

/** A shell command's parts, between &&, ||, ;, |, &, ( and ) and line
 * ends, each its words, quotes and redirections taken off, from its
 * command on: without the words that open a block, as then, the variables
 * it sets for itself, and the wrappers that run it, as env or timeout, which
 * `wrappers` names; the files its > and >> write, quotes taken off; and the
 * folder it runs in, from `cwd`, cd and pushd followed, a subshell's own
 * left where it ends. */
export function commandParts(command: string, cwd: string): readonly CommandPart[] {
  // The same command is often asked again at once, of where it runs git
  // and of where it acts.
  if (lastParts?.command !== command || lastParts.cwd !== cwd)
    lastParts = {
      command,
      cwd,
      parts: partsOf(scan(command).code, cwd).map((p) => {
        const words = p.words.slice(lead(p.words)).map((w) => unquoted(w));
        const n = unwrapped(words);
        return {
          words: words.slice(n),
          out: p.out.map((w) => unquoted(w)),
          at: p.at,
          lost: p.lost,
          wrappers: words.slice(0, n).filter((w) => WRAPPER.has(w)),
          op: p.after,
        };
      }),
    };
  return lastParts.parts;
}
/** A part of a shell command: see commandParts. */
export interface CommandPart {
  words: string[];
  out: string[];
  at: string;
  /** Whether a cd before it went to a folder no word names plainly, as
   * cd "$TMPDIR", cd - or popd: `at` is then no folder to trust. */
  lost: boolean;
  /** The wrappers that run its command, as xargs or timeout. */
  wrappers: string[];
  /** The operator before it, as && or |; "" for the first. */
  op: string;
}
let lastParts: { command: string; cwd: string; parts: readonly CommandPart[] } | null = null;

/** The commands that run another, each with its options that take a
 * value, as env's -u NAME. */
const WRAPPER = new Map([
  ["builtin", ""],
  ["caffeinate", "tw"],
  ["command", ""],
  ["doas", "uC"],
  ["env", "uCSP"],
  ["exec", "a"],
  ["gtimeout", "sk"],
  ["nice", "n"],
  ["nohup", ""],
  ["rtk", ""],
  ["stdbuf", "ioe"],
  ["sudo", "ughpCDRTU"],
  ["time", ""],
  ["timeout", "sk"],
  ["unbuffer", ""],
  ["xargs", "IJLnPsdERSa"],
]);

/** Where a command run through wrappers, as env, sudo, timeout, xargs or
 * rtk, starts among a part's words, quotes taken off: after each wrapper's
 * options and their values, the variables env sets, the duration timeout
 * waits and rtk's proxy. */
function unwrapped(words: string[]): number {
  let i = 0;
  while (i < words.length && WRAPPER.has(words[i])) {
    const w = words[i++];
    for (; i < words.length; i++) {
      const o = /^-([A-Za-z])$/.exec(words[i]);
      if (o && WRAPPER.get(w)!.includes(o[1])) i++;
      else if (
        !words[i].startsWith("-") &&
        !(w === "env" && /^[A-Za-z_]\w*=/.test(words[i])) &&
        !(w.endsWith("timeout") && /^\d+(?:\.\d+)?[smhd]?$/.test(words[i])) &&
        !(w === "rtk" && words[i] === "proxy")
      )
        break;
    }
  }
  return i;
}

/** Whether git's words, from git on, switch the branch: git switch, or
 * git checkout of a branch, new or not, and not of files. */
function switches(words: string[]): boolean {
  const { i } = gitAt(words, "/");
  if (words[i] === "switch") return true;
  if (words[i] !== "checkout") return false;
  const rest = words.slice(i + 1);
  return (
    !rest.includes("--") &&
    (rest.some((w) => /^-[bBc]$/.test(w) || w === "--orphan") || rest.filter((w) => !w.startsWith("-")).length === 1)
  );
}

/** Where gh pr create or glab mr create runs in scanned code, first of
 * them, from the folder `cwd`: see opener. */
function openerIn(code: string, cwd: string, moved: boolean): { words: string[]; at: string; moved: boolean } | null {
  for (const p of partsOf(code, cwd)) {
    const raw = p.words.slice(lead(p.words));
    const all = raw.map((w) => unquoted(w));
    const i = unwrapped(all);
    const words = all.slice(i);
    if (
      (words[0] === "gh" && words[1] === "pr" && words[2] === "create") ||
      (words[0] === "glab" && words[1] === "mr" && words[2] === "create")
    )
      return { words: raw.slice(i), at: p.at, moved };
    // A shell that runs a script it is given, as bash -c '…' does.
    const c = /^(?:ba|z)?sh$/.test(words[0] ?? "") ? words.findIndex((w, j) => j > 0 && /^-\w*c\w*$/.test(w)) : -1;
    const script = c > 0 ? words.slice(c + 1).find((w) => w !== "--") : undefined;
    if (script !== undefined) {
      const inner = openerIn(scan(script).code, p.at, moved);
      if (inner) return inner;
    }
    for (const w of p.words)
      for (const sub of substitutions(w)) {
        const inner = openerIn(sub, p.at, moved);
        if (inner) return inner;
      }
    if (words[0] === "git" && switches(words)) moved = true;
  }
  return null;
}

/** The gh pr create or glab mr create a shell command runs, first of them,
 * as a command, through a wrapper such as env, sudo, timeout, xargs or rtk,
 * in a $(…), `…` or a function's body, in a script given to bash -c, or
 * else in a script the command writes and then runs: its words, quotes
 * kept, from gh or glab to its end; the folder it runs in, from `cwd`, cd
 * and pushd followed; and whether a git checkout or switch before it
 * changes its branch. Null where it runs none: words in quotes, a comment
 * or a here-document's text open nothing. */
export function opener(command: string, cwd: string): { words: string[]; at: string; moved: boolean } | null {
  const found = openerIn(scan(command).code, cwd, false);
  if (found !== null || !command.includes("<<")) return found;
  const written = new Map<string, string>();
  for (const e of scriptEvents(command, cwd))
    if ("write" in e) written.set(e.write, e.text);
    else if (written.has(e.run)) {
      const inner = openerIn(scan(written.get(e.run)!).code, e.at, false);
      if (inner) return inner;
    }
  return null;
}

/** What a shell command does with scripts, in order: the files it writes
 * a here-document to with cat > or tee, and the files it runs, as a
 * command or by a shell, source or ., each with the folder it runs in.
 * Paths are from `cwd`, cd and pushd followed, with the variables the
 * command set before; one a variable still hides is left out. */
export function scriptEvents(
  command: string,
  cwd: string,
): ({ write: string; text: string } | { run: string; at: string })[] {
  const { code, docs } = scan(command);
  const out: ({ write: string; text: string } | { run: string; at: string })[] = [];
  const vars = new Map<string, string>();
  for (const p of partsOf(code, cwd)) {
    const base = p.at;
    const file = (w: string | undefined) => {
      if (w === undefined) return null;
      const f = shellPath(w, base).replace(/\$\{?([A-Za-z_]\w*)\}?/g, (v, name: string) => vars.get(name) ?? v);
      return f.includes("$") ? null : path.resolve(base, f);
    };
    const words = clean(p.words);
    if (!words.length || words[0] === "export") {
      for (const w of p.words.map((x) => unquoted(x)).slice(words[0] === "export" ? 1 : 0)) {
        const m = /^([A-Za-z_]\w*)=(.*)$/s.exec(w);
        if (m) vars.set(m[1], shellPath(m[2], base));
      }
      continue;
    }
    if (goesTo(words, base) !== null) continue;
    if (p.docs.length && (words[0] === "cat" || words[0] === "tee")) {
      const target =
        words[0] === "cat" ? unquoted(p.out[0] ?? "") || undefined : words.slice(1).find((w) => !w.startsWith("-"));
      const f = file(target);
      if (f !== null) out.push({ write: f, text: docs[p.docs[0]].text });
    }
    const by = ["bash", "sh", "zsh", "source", "."].includes(words[0]);
    if (by && p.docs.length) continue;
    const f = file(by ? words.slice(1).find((w) => !w.startsWith("-")) : words[0].includes("/") ? words[0] : undefined);
    if (f !== null) out.push({ run: f, at: base });
  }
  return out;
}

/** The folder a part that goes to one, with cd or pushd, goes to; else null. */
export const goesTo = (words: string[], base: string) =>
  (words[0] === "cd" || words[0] === "pushd") && words.length === 2 && words[1] !== "-"
    ? path.resolve(base, shellPath(words[1], base))
    : null;

/** Where git's options before its verb send it, -C followed, and where its
 * verb is. */
export function gitAt(words: string[], base: string): { at: string; i: number } {
  let i = 1,
    at = base;
  for (; i < words.length && words[i].startsWith("-"); i++)
    if (words[i] === "-C" && i + 1 < words.length) at = path.resolve(at, shellPath(words[++i], base));
    else if (words[i] === "-c" && i + 1 < words.length) i++;
  return { at, i };
}

/** Where a call acts: the file it reads or writes, the folder it searches,
 * the folder a shell command goes to with cd, pushd or git's -C before it
 * does anything, else the folder it ran in. */
export function placeOf(name: string, input: unknown, cwd: string): string {
  const inp = (input !== null && typeof input === "object" ? input : {}) as Record<string, unknown>;
  const at = [inp.file_path, inp.notebook_path, inp.filePath, inp.path].find(
    (v): v is string => typeof v === "string" && v !== "",
  );
  if (at) return path.resolve(cwd, homed(at));
  const command = shellOf(name, input);
  if (command === null) return cwd;
  // A command that spells no cd, pushd or -C, even across quotes, and
  // escapes nothing, goes nowhere.
  if (!command.includes("\\") && !/cd|pushd|-C/.test(command.replace(/["']/g, ""))) return cwd;
  let base = cwd;
  for (const { words, at } of commandParts(command, cwd)) {
    if (!words.length) continue;
    const to = goesTo(words, at);
    if (to !== null) {
      base = to;
      continue;
    }
    return words[0] === "git" ? gitAt(words, at).at : at;
  }
  return base;
}
