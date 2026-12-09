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

/** The first of the price rows that prices `model`: Anthropic's by the
 * prefix of its name, OpenAI's by its name or a dated snapshot of it, so
 * that `gpt-5.4` is not `gpt-5.4-mini`'s price. */
export function priceRowOf<R extends readonly unknown[]>(rows: readonly R[], model: unknown): R | undefined {
  if (typeof model !== "string") return undefined;
  return rows.find(([prefix]) => {
    if (typeof prefix !== "string" || !model.startsWith(prefix)) return false;
    const rest = model.slice(prefix.length);
    return !prefix.startsWith("gpt-") || rest === "" || /^-\d{4}-\d{2}-\d{2}$/.test(rest);
  });
}

/** Where a price row's prices come from: its provider's page. */
export const priceRefOf = (prefix: string) =>
  prefix.startsWith("gpt-")
    ? "https://developers.openai.com/api/docs/pricing"
    : "https://platform.claude.com/docs/en/about-claude/pricing";
