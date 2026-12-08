// Shell commands read as the shell reads them, as far as a command alone
// tells: their words, the folders they name and the folder they act in.
import os from "node:os";
import path from "node:path";
import { shellOf } from "./calls.ts";

/** A shell command's words and operators, in order, quotes kept: a word
 * runs on across its quoted pieces, as `"$PWD"/x` does; a line continued
 * with a backslash is one line; a redirection such as 2>&1 is a word. */
export function shellWords(command: string): string[] {
  return [
    ...command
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
