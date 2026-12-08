// Shell commands read as the shell reads them, as far as a command alone
// tells: their words, the folders they name and the folder they act in.
import os from "node:os";
import path from "node:path";
import { shellOf } from "./calls.ts";

/** A command's here-documents, by its lines: the lines after a <<WORD up
 * to the line that is WORD, the file a cat > or tee writes them to, as
 * spelt, and whether a shell reads them. */
function heredocs(lines: string[]): { from: number; to: number; file?: string; shell: boolean }[] {
  const docs: { from: number; to: number; file?: string; shell: boolean }[] = [];
  for (let i = 0; i < lines.length; i++) {
    const ends = [...lines[i].matchAll(/(?<!<)<<-?\s*(?:"([^"\n]+)"|'([^'\n]+)'|\\?([A-Za-z_][\w.-]*))/g)].map((m) => ({
      end: m[1] ?? m[2] ?? m[3],
      before: lines[i].slice(0, m.index),
    }));
    for (const { end, before } of ends) {
      let j = i + 1;
      while (j < lines.length && lines[j].trim() !== end) j++;
      const file = /(?:\bcat\s*>|\btee)\s*("[^"]*"|'[^']*'|[^\s;&|<>]+)\s*$/.exec(before)?.[1];
      docs.push({ from: i + 1, to: j, file, shell: /(?:^|[;&|(]\s*|\s)(?:ba|z)?sh(?:\s+-\w+)*\s*$/.test(before) });
      i = j;
    }
  }
  return docs;
}

/** A shell command with its here-documents as the shell reads them: those
 * a shell reads, or the command writes to a file it then runs, are a
 * script, and stay; any other is input, a message or a file's text, and is
 * left out. */
export function heredocsAsRun(command: string): string {
  const lines = command.split("\n");
  const dropped = new Set(
    heredocs(lines)
      .filter((d) => !d.shell && !(d.file !== undefined && runs(lines.slice(d.to + 1).join("\n"), d.file)))
      .flatMap((d) => range(d.from, d.to + 1)),
  );
  return lines.filter((_, i) => !dropped.has(i)).join("\n");
}

/** The scripts a command writes to files with a here-document, by the
 * file's path from the folder `cwd`, where a variable other than $HOME or
 * $PWD hides none of it. */
export function scriptsWritten(command: string, cwd: string): Map<string, string> {
  const lines = command.split("\n");
  const out = new Map<string, string>();
  for (const d of heredocs(lines)) {
    const file = d.file === undefined ? undefined : shellPath(unquoted(d.file), cwd);
    if (file !== undefined && !file.includes("$"))
      out.set(path.resolve(cwd, file), lines.slice(d.from, d.to).join("\n"));
  }
  return out;
}

/** The files a command runs, as a command or by a shell, source or ., by
 * their paths from the folder it is in when it runs them. */
export function scriptsRun(command: string, cwd: string): string[] {
  const out: string[] = [];
  let base = cwd;
  for (const words of commandParts(command)) {
    const to = goesTo(words, base);
    if (to !== null) {
      base = to;
      continue;
    }
    const by = ["bash", "sh", "zsh", "source", "."].includes(words[0]);
    const file = by ? words.slice(1).find((w) => !w.startsWith("-")) : words[0];
    if (file !== undefined && (by || file.includes("/"))) {
      const at = shellPath(file, base);
      if (!at.includes("$")) out.push(path.resolve(base, at));
    }
  }
  return out;
}

const range = (a: number, b: number) => Array.from({ length: Math.max(0, b - a) }, (_, k) => a + k);

/** Whether `rest` runs the file `file` is spelt as: as a command, or by a
 * shell, source or . */
function runs(rest: string, file: string): boolean {
  const spelt = [...new Set([file, unquoted(file)])].map((f) => f.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  return new RegExp(
    String.raw`(?:^|[;&|(]\s*|\n\s*|(?:^|\s)(?:(?:ba|z)?sh|source|\.)\s+)(?:${spelt.join("|")})(?=\s|$|[;&|)])`,
  ).test(rest);
}

/** A shell command's words and operators, in order, quotes kept: a word
 * runs on across its quoted pieces, as `"$PWD"/x` does; a line continued
 * with a backslash is one line; a redirection such as 2>&1 is a word; the
 * text of a here-document nothing runs is left out. */
export function shellWords(command: string): string[] {
  return [
    ...heredocsAsRun(command)
      .replace(/\\\n/g, " ")
      .matchAll(
        /\n|&&|\|\||[|;]|&(?!>)|(?:"(?:[^"\\]|\\.)*"|\$'(?:[^'\\]|\\.)*'|'[^']*'|\\.|(?<=[<>])&|&>|[^\s"'|;&\\])+/g,
      ),
  ].map((m) => m[0]);
}

/** Whether a word of shellWords is an operator that ends a command. */
export const isOperator = (w: string) => /^(?:\n|&&|\|\||[|;&])$/.test(w);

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

/** A shell command's parts, between &&, ||, ; and line ends, each its
 * words, quotes taken off, without the variables it sets for itself before
 * its first word. */
export function commandParts(command: string): string[][] {
  const parts: string[][] = [[]];
  for (const w of shellWords(command))
    if (w === "&&" || w === "||" || w === ";" || w === "\n") parts.push([]);
    else parts[parts.length - 1].push(w);
  return parts.map((raw) => {
    const words = raw.map((w, i) => unquoted(i === 0 ? w.replace(/^\(/, "") : w)).filter((w, i) => i > 0 || w !== "");
    let i = 0;
    while (i < words.length && /^[A-Za-z_]\w*=/.test(words[i])) i++;
    return words.slice(i);
  });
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
  let base = cwd;
  for (const words of commandParts(command)) {
    if (!words.length) continue;
    const to = goesTo(words, base);
    if (to !== null) {
      base = to;
      continue;
    }
    return words[0] === "git" ? gitAt(words, base).at : base;
  }
  return base;
}
