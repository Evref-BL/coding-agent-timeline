// What the command line does with a file it writes: prints its path as a
// link that opens it, and opens it.
import { spawn } from "node:child_process";
import { pathToFileURL } from "node:url";

/**
 * Whether `stream` shows links (OSC 8): a terminal, and not one that says it
 * shows none. FORCE_HYPERLINK=1 prints links anywhere, FORCE_HYPERLINK=0 none.
 * A terminal that knows no links ignores them, so any other terminal gets
 * them, as `ls --hyperlink=auto` does; on Windows only Windows Terminal and
 * VS Code's.
 */
/** What showsLinks reads of a stream. */
export type Stream = { isTTY?: boolean };

export function showsLinks(
  stream: Stream = process.stderr,
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): boolean {
  const forced = env.FORCE_HYPERLINK;
  if (forced !== undefined && forced !== "") return forced !== "0" && forced.toLowerCase() !== "false";
  if (!stream.isTTY || env.TERM === "dumb" || env.CI) return false;
  if (platform === "win32") return Boolean(env.WT_SESSION) || env.TERM_PROGRAM === "vscode";
  return true;
}

/** A file's path, as a link to it where `stream` shows links. */
export function linkTo(
  file: string,
  stream: Stream = process.stderr,
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): string {
  if (!showsLinks(stream, env, platform)) return file;
  // An escape in the path would end the link early: such a path stays text.
  // oxlint-disable-next-line no-control-regex -- the control characters are what it looks for
  if (/[\x00-\x1f\x7f]/.test(file)) return file;
  return `\x1b]8;;${pathToFileURL(file).href}\x1b\\${file}\x1b]8;;\x1b\\`;
}

/** The command, and its arguments, that opens a file in the app the system
 * opens its kind with: for a page, the browser, as a rule. */
export function opener(file: string, platform: NodeJS.Platform = process.platform): [command: string, args: string[]] {
  if (platform === "darwin") return ["open", [file]];
  if (platform === "win32") return ["explorer.exe", [file]];
  return ["xdg-open", [file]];
}

/**
 * Opens a file with `command`, the system's opener by default, without
 * waiting for the app. Answers whether the command started: what it does
 * then is the system's, and explorer.exe ends with status 1 when it opened
 * the file.
 */
export function openFile(file: string, [command, args]: [string, string[]] = opener(file)): Promise<boolean> {
  return new Promise((resolve) => {
    const child = spawn(command, args, { detached: true, stdio: "ignore", windowsHide: true });
    child.once("error", () => resolve(false));
    child.once("spawn", () => {
      child.unref();
      resolve(true);
    });
  });
}
