// The retrospective an agent runs with the tools: which questions to ask,
// in what order, what to keep from the answers, and to ask before acting.
import { COMMANDS } from "./ask.ts";
import type { CommandName, Given } from "./ask.ts";

/** A question of the retrospective: a tool, its arguments, and what its
 * answer tells. */
export interface Step {
  tool: CommandName;
  args: Given;
  tells: string;
}

/** The retrospective's questions, in the order to ask them. */
export const STEPS: readonly Step[] = [
  { tool: "calls", args: { by: ["tool"] }, tells: "each tool's calls, failures and seconds" },
  {
    tool: "calls",
    args: { failed: true, by: ["tool", "pattern"] },
    tells: "how each tool failed: one row for each kind of message, with its newest call",
  },
  {
    tool: "calls",
    args: { failed: true, by: ["failure"] },
    tells: "the failures by class: an exception, a wrong input, a timeout, a call the host refused",
  },
  {
    tool: "cost",
    args: { by: ["trigger"] },
    tells: "what the requests read before them: a prompt, a tool's result, a compaction",
  },
  { tool: "cost", args: { by: ["request"], limit: 10 }, tells: "the ten costliest requests, each with its reference" },
];

/** The arguments that say which sessions the retrospective looks at, in the
 * order a host asks for them. */
export const SCOPE = ["since", "until", "project", "session"] as const;
export type Scope = Partial<Record<(typeof SCOPE)[number], string>>;

/** What each scope argument holds, as the tools say it. */
export function scopeHelp(name: (typeof SCOPE)[number]): string {
  return COMMANDS.calls.args[name].help;
}

/** The sessions `scope` names, in words. */
function scopeWords(scope: Scope): string {
  const which = scope.session
    ? `the session ${scope.session} and its subagents`
    : scope.project
      ? `the sessions of the project ${scope.project}`
      : "the sessions started in the working folder or under it";
  const when = [scope.since && `since ${scope.since}`, scope.until && `until ${scope.until}`].filter(Boolean);
  return [which, ...when].join(", ");
}

/** The retrospective's text for the sessions `scope` names. */
export function retrospective(scope: Scope): string {
  const given = Object.fromEntries(SCOPE.flatMap((k) => (scope[k] ? [[k, scope[k]]] : [])));
  const steps = STEPS.map((s, i) => `${i + 1}. ${s.tool} ${JSON.stringify({ ...s.args, ...given })}: ${s.tells}.`);
  return [
    `Look back at ${scopeWords(scope)}: how the tools served the coding agents, to fix what got in their way.`,
    "",
    "Call these tools of the coding-agent-timeline MCP server, in this order, with these arguments:",
    "",
    ...steps,
    "",
    "Then open with show what the answers point to: the newest call of each failure pattern that came more than once, and the costliest requests.",
    "",
    "Keep what a tool, its description, its errors or its guidance did wrong:",
    "",
    "- a call failed in the same way more than once;",
    "- a call failed on its input, and the tool's description or its error did not say what to give;",
    "- a step took several calls, or the same call was made again;",
    "- a tool was slow, or its answer was too large to use;",
    "- a request cost much for what it read: a large context, a compaction, a long result.",
    "",
    "Leave out what happened once, the agent's own slips that a clear error caught, bugs in the project worked on, and passing trouble such as a network outage.",
    "",
    "Report by tool, the largest first: what happened, with counts and references; its likely cause; a fix, in the tool or in its guidance; and what the fix would save. Say what you could not see.",
    "",
    "Then ask the person which findings to act on. File nothing and change nothing without their yes. Before you propose an issue, look for the same problem among the tool's issues, open and closed.",
  ].join("\n");
}
