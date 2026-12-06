// What the data's contract and the page both check, without the contract's
// schema: the page imports these, and Zod stays out of it.

/** The version of the data the contract describes and the page reads. */
export const VERSION = 2;

/** A session's id in the data: the start of its UUID, or the whole of it. */
export const SESSION_ID = /^[\w-]+$/;
/** A record's id, as a reference spells it: a prompt's, a call's, a
 * subagent's, as the transcript gives it. */
export const RECORD_ID = /^[\w.-]{1,200}$/;
/** A colour's token: the name of one of the page's colours, such as k1. */
export const COLOR_TOKEN = /^[\w-]+$/;
/** A resource type's key: a word of its own, which names lanes, storage and markup. */
export const RESOURCE_KEY = /^[A-Za-z][\w-]*$/;
/** Keys the page uses itself, which a resource type's key would collide with. */
export const PAGE_KEYS: readonly string[] = [
  "repos",
  "sessions",
  "groups",
  "sort",
  "prompts",
  "commits",
  "prs",
  "rels",
  "calls",
  "kinds",
  "tools",
];
