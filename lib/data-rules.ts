// What the data's contract and the page both check, without the contract's
// schema: the page imports these, and Zod stays out of it.

/** The version of the data the contract describes and the page reads. */
export const VERSION = 2;

/** A session's id in the data: the start of its UUID, or the whole of it. */
export const SESSION_ID = /^[\w-]+$/;
/** A host's name: the word its sessions' references start with. */
export const HOST_NAME = /^[a-z][a-z0-9-]{0,39}$/;
/** A session's short id, as the page and the report name it: the first 8
 * characters of its UUID; of a Codex thread's, which start with its time,
 * the last 8; and an id that is no UUID, whole. */
export const shortId = (host: string, id: string) =>
  host === "codex" ? id.slice(-8) : host === "claude" || /^[0-9a-f]{8}-/i.test(id) ? id.slice(0, 8) : id;
/** A record's id, as a reference spells it: a prompt's, a call's, a
 * subagent's, as the transcript gives it. */
export const RECORD_ID = /^[\w.-]{1,200}$/;
/** What a count of tokens cannot do without, and a cost: each as a
 * session's `lacks` names it where its source does not tell it. What the
 * cache held is no such thing: a source may know none of it, and the rest is
 * worth counting. */
export const USAGE_TOKENS = ["usage", "usage.input", "usage.output"] as const;
export const USAGE_COST = [...USAGE_TOKENS, "usage.model"] as const;
/** How a call touched a file, as the data's touches number them. */
export const TOUCHES = ["read", "search", "edit"] as const;
/** The positions in a call's 8 integers. */
export const CALL = { start: 0, tenths: 1, kind: 2, session: 3, flags: 4, tool: 5, detail: 6, prompt: 7, size: 8 };
/** Bits of a call's flags: a subagent's, failed, no result, and waits for
 * the person's answer. */
export const FLAG = { subagent: 1, failed: 2, noResult: 4, waits: 8 };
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
 * prefix of its name, unless a further version follows it, so that
 * `claude-opus-5` is not `claude-opus-5-6`'s price; OpenAI's by its name or
 * a dated snapshot of it, so that `gpt-5.4` is not `gpt-5.4-mini`'s. Copilot
 * writes `claude-opus-5.6`. The rows of Claude 4 price what follows too:
 * earlier pages hold only those for 4.5 to 4.8, and no other will come. */
export function priceRowOf<R extends readonly unknown[]>(rows: readonly R[], model: unknown): R | undefined {
  if (typeof model !== "string") return undefined;
  const claude = model.startsWith("claude-") ? model.replace(/(\d)\.(?=\d)/, "$1-") : model;
  return rows.find(([prefix]) => {
    if (typeof prefix !== "string" || !claude.startsWith(prefix)) return false;
    const rest = claude.slice(prefix.length);
    if (prefix.startsWith("gpt-")) return rest === "" || /^-\d{4}-\d{2}-\d{2}$/.test(rest);
    return /^claude-(opus|sonnet)-4$/.test(prefix) || !/^(\d|-\d{1,3}(?!\d))/.test(rest);
  });
}

/** Where a price row's prices come from: its provider's page. */
export const priceRefOf = (prefix: string) =>
  prefix.startsWith("gpt-")
    ? "https://developers.openai.com/api/docs/pricing"
    : "https://platform.claude.com/docs/en/about-claude/pricing";
