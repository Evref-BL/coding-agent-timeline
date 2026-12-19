// The hosts' names as a person reads them, for the page as for the
// commands: the readers' labels, without the readers.

/** Each host's name as a person reads it, by the word that names it. */
export const HOST_LABELS: Readonly<Record<string, string>> = {
  claude: "Claude Code",
  codex: "Codex",
  copilot: "Copilot",
  antigravity: "Antigravity",
};

/** A host's name as a person reads it; the word that names it where it is
 * none of these. */
export const hostLabel = (host: string): string => (Object.hasOwn(HOST_LABELS, host) ? HOST_LABELS[host] : host);
