// What the command line prints to a terminal: a file's path as a link that
// opens the file.
import { pathToFileURL } from "node:url";

/**
 * Whether `stream` shows links (OSC 8): a terminal, and not one that says it
 * shows none. FORCE_HYPERLINK=1 prints links anywhere, FORCE_HYPERLINK=0 none.
 * A terminal that knows no links ignores them, so any other terminal gets
 * them, as `ls --hyperlink=auto` does; on Windows only Windows Terminal and
 * VS Code's.
 */
export function showsLinks(stream = process.stderr, env = process.env, platform = process.platform) {
  const forced = env.FORCE_HYPERLINK;
  if (forced !== undefined && forced !== "") return forced !== "0" && forced.toLowerCase() !== "false";
  if (!stream.isTTY || env.TERM === "dumb" || env.CI) return false;
  if (platform === "win32") return Boolean(env.WT_SESSION) || env.TERM_PROGRAM === "vscode";
  return true;
}

/** A file's path, as a link to it where `stream` shows links. */
export function linkTo(file, stream = process.stderr, env = process.env, platform = process.platform) {
  if (!showsLinks(stream, env, platform)) return file;
  // An escape in the path would end the link early: such a path stays text.
  if (/[\x00-\x1f\x7f]/.test(file)) return file;
  return `\x1b]8;;${pathToFileURL(file).href}\x1b\\${file}\x1b]8;;\x1b\\`;
}
