// What the pages that share by a link, the service that keeps what they share
// and the build agree on.

/** The service a page shares with unless config.json names another. */
export const SHARE = "https://timeline.evref-bl.workers.dev";

/** How long the service keeps what it is sent. */
export const daysKept = 90;

/** The most it takes, compressed and encrypted. */
export const mostBytes = 10 * 1024 * 1024;

/** What names something in the service. */
export const keptName = /^[0-9a-f]{32}$/;

/** Whether a host is this machine. */
export const isLocal = (hostname: string): boolean => ["127.0.0.1", "localhost"].includes(hostname);

/** The address to ask a service at, from what a person gave, or null when it
 * is none, or not a safe one. */
export function serviceAt(address: string): string | null {
  const url = URL.canParse(address) ? new URL(address) : null;
  if (url === null || url.href !== `${url.origin}/`) return null;
  return url.protocol === "https:" || (url.protocol === "http:" && isLocal(url.hostname)) ? url.origin : null;
}
