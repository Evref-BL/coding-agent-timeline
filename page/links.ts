import { env } from "./environment.ts";
// The links shared from this page: each opens an export, which the service
// keeps encrypted until it is stopped or its time is over.

import { signal, type ReadonlySignal } from "@preact/signals";
import { copyLater, linksIn, share, stopSharing, type NamedLink } from "../browser/share.ts";
import type { PageData } from "../lib/data.ts";
import { blankedWhole, namesOf, redactor } from "../lib/redact.ts";
import { D } from "./data.ts";
import { isOpen } from "./ui/popover.tsx";

// Every page opened from this browser's files, or from one server, keeps its
// links together, where the browser lets them: each page lists them all.
const kept = linksIn(env.storage, "usage-timeline.links");
const linkList = signal<readonly NamedLink[]>(kept.known());
/** The links shared that are not over, the last first. */
export const links: ReadonlySignal<readonly NamedLink[]> = linkList;

const naming = signal(false);
/** Whether the page knows a name of who built it, which a link and a film
 * blank unless Export keeps it. */
export const nameKnown = namesOf(D.who?.users ?? []).length > 0;
/** Whether a link and a film keep the name and login of who built the page.
 * The home folder reads ~ and the machine's name is blanked either way. */
export const keepName: ReadonlySignal<boolean> = naming;
export function setKeepName(on: boolean) {
  naming.value = on;
}
/** What a link and a film blank: what identifies who built the page, except
 * their name and login when Export keeps them. */
export const sharedRedactor = () => redactor(nameKnown && naming.value ? { ...D.who, users: [] } : D.who);

const working = signal(false);
/** Whether a link is being made. */
export const linking: ReadonlySignal<boolean> = working;

const said = signal<{ text: string; failed?: boolean } | null>(null);
/** What came of the last link made or stopped. */
export const linkSaid: ReadonlySignal<{ text: string; failed?: boolean } | null> = said;
// What is said while Export is closed is kept for when it opens.
let unread = false;
function say(text: string, failed = false) {
  said.value = { text, failed };
  unread = !isOpen("exp");
}

/** Reads the links again, as Export opens: another page may have shared one. */
export function readLinks() {
  linkList.value = kept.known();
  if (!unread) said.value = null;
  unread = false;
}

/** Shares an export by a link, named `title` in the list, and copies it. Call
 * it as the button is pressed, for the browser to let it copy. It is blanked
 * here as a report is: a report too, for the markers and the search typed in
 * its page. What came of it is told to `tell`, else said in Export. */
export async function copyLink(data: PageData, title: string, tell: (text: string, failed?: boolean) => void = say) {
  if (working.value || env.share === null) return;
  working.value = true;
  said.value = null;
  const sharing = (async () => {
    // The button says it first: blanking a large export takes seconds.
    await new Promise<void>((resolve) => env.setTimeout(resolve, 30));
    return share(env.share, blankedWhole(data, sharedRedactor()));
  })();
  const copying = copyLater(sharing.then(({ link }) => link));
  try {
    const remembered = kept.keep({ title, ...(await sharing) });
    linkList.value = kept.known();
    tell(
      ((await copying) ? "Copied the link." : "The link is ready: copy it from the list.") +
        (remembered ? "" : " This browser cannot remember it: you can stop it only before you close this page."),
    );
  } catch (e) {
    tell((e as Error).message, true);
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
    say((e as Error).message, true);
    return false;
  }
}
export function dropLink(link: NamedLink) {
  kept.drop(link);
  linkList.value = kept.known();
  say(`Nobody can open the link to ${link.title} any more.`);
}
