// What the reader changes before sharing: an item left out, or a text
// replaced, in what Export, Play and a link hold. The page itself shows the
// texts as they are. The page keeps the changes by the items' references, as
// it keeps markers: a page built again keeps them.
import { computed, signal } from "@preact/signals";
import { editsOf, type Change } from "../lib/changes.ts";
import { D } from "./data.ts";
import { env } from "./environment.ts";
import { EXPORT_ID } from "./state.ts";

const KEY = D.span ? "usage-timeline.export.changes." + EXPORT_ID : "usage-timeline.changes";

function load(): Change[] {
  try {
    const v = JSON.parse(env.storage.getItem(KEY) || "null");
    return Array.isArray(v) ? v.filter((c) => c && typeof c.ref === "string") : [];
  } catch {
    return [];
  }
}

/** The changes, in the order they were made. */
export const changes = signal<Change[]>(load());

/** What the changes make of this page's items. */
export const edits = computed(() => editsOf(D, changes.value));
/** No change: the page as it is. */
export const UNCHANGED = editsOf(D, []);

/** Sets an item's changes, in place of those it had. */
export function setChanges(ref: string, list: readonly Change[]) {
  changes.value = [...changes.peek().filter((c) => c.ref !== ref), ...list];
  try {
    env.storage.setItem(KEY, JSON.stringify(changes.peek()));
  } catch {}
}

/** An item's changes. */
export const changesOf = (ref: string) => changes.value.filter((c) => c.ref === ref);

const letters = new Intl.Segmenter(undefined, { granularity: "grapheme" });

/** What a change does, in a few words: a passage by its first letters. */
export function changeText(c: Change): string {
  // Of a session, by a host's name, its title.
  const what =
    c.part === "prompt"
      ? "Prompt"
      : c.part === "answer"
        ? "Answer"
        : !c.part && /^(?!https?:)[a-z][a-z0-9-]*:[^/\s]+$/i.test(c.ref.trim())
          ? "Title"
          : "";
  if (c.part === "message") return c.text ? "Message replaced" : "Message left out";
  if (c.find !== undefined) {
    const t = c.find.trim(),
      cut = [...letters.segment(t)].slice(0, 24).map((g) => g.segment);
    return `“${cut.length > 23 ? cut.slice(0, 23).join("") + "…" : t}” ${c.text ? "replaced" : "taken out"}`;
  }
  if (c.text === undefined) return what ? `${what} left out` : "Left out";
  return `${what || "Text"} replaced`;
}
