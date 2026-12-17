import { env } from "./environment.ts";
// The links shared from this page: each opens an export, which the service
// keeps encrypted until it is stopped or its time is over.

import { signal, type ReadonlySignal } from "@preact/signals";
import { copyLater, linksIn, share, stopSharing, type NamedLink } from "../browser/share.ts";
import type { PageData } from "../lib/data.ts";
import { blankedWhole, redactor } from "../lib/redact.ts";
import { D, REPORT } from "./data.ts";

// Every page opened from this browser's files, or from one server, keeps its
// links together, where the browser lets them: each page lists them all.
const kept = linksIn(env.storage, "usage-timeline.links");
const linkList = signal<readonly NamedLink[]>(kept.known());
/** The links shared that are not over, the last first. */
export const links: ReadonlySignal<readonly NamedLink[]> = linkList;

const working = signal(false);
/** Whether a link is being made. */
export const linking: ReadonlySignal<boolean> = working;

const said = signal<{ text: string; failed?: boolean } | null>(null);
/** What came of the last link made or stopped. */
export const linkSaid: ReadonlySignal<{ text: string; failed?: boolean } | null> = said;

/** Reads the links again, as Export opens: another page may have shared one. */
export function readLinks() {
  linkList.value = kept.known();
  said.value = null;
}

/** Shares an export by a link, named `title` in the list, and copies it. Call
 * it as the button is pressed, for the browser to let it copy. A report is
 * blanked already; anything else is blanked here, as a report is. */
export async function copyLink(data: PageData, title: string) {
  if (working.value || env.share === null) return;
  working.value = true;
  said.value = null;
  const sharing = (async () => {
    // The button says it first: blanking a large export takes seconds.
    await new Promise<void>((resolve) => env.setTimeout(resolve, 30));
    return share(env.share, REPORT ? data : blankedWhole(data, redactor(D.who)));
  })();
  const copying = copyLater(sharing.then(({ link }) => link));
  try {
    const remembered = kept.keep({ title, ...(await sharing) });
    linkList.value = kept.known();
    said.value = {
      text:
        ((await copying) ? "Copied the link." : "The link is ready: copy it from the list.") +
        (remembered ? "" : " This browser cannot remember it: to stop it, do it before you leave this page."),
    };
  } catch (e) {
    said.value = { text: (e as Error).message, failed: true };
  }
  working.value = false;
}

/** Has the service delete what `link` opens, and says whether it did:
 * `dropLink` then takes it out of the list. */
export async function stopLink(link: NamedLink): Promise<boolean> {
  said.value = null;
  try {
    await stopSharing(link);
    return true;
  } catch (e) {
    said.value = { text: (e as Error).message, failed: true };
    return false;
  }
}
export function dropLink(link: NamedLink) {
  kept.drop(link);
  linkList.value = kept.known();
  said.value = { text: `Nobody can open the link to ${link.title} any more.` };
}
