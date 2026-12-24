// The records contract: how a session's history is written to a file that
// the timeline reads as it reads this machine's transcripts. Any tool may
// write such files, from whatever it has; `records` writes this machine's
// sessions so. Each field's meaning is its description, and
// docs/records.schema.json is made from it.
//
// A file holds one session, as JSON lines: the session, then its records. It
// says what happened, never what the timeline makes of it: no cost, no
// count, no pull request a call worked on. What a source does not know, it
// leaves out: a field left out is not known, which 0, false and "" are not.
import { z } from "zod";
import { HOST_NAME, SESSION_ID } from "./data-rules.ts";

/** The version of the contract these records are written in. A minor version
 * adds optional fields, types of record and values; any other change is a
 * major version. */
export const CONTRACT = "1.5";
/** The major version this package reads, whatever the minor. */
export const CONTRACT_MAJOR = 1;

/** The types of record. */
export const RECORD_TYPES = [
  "turn",
  "message",
  "call",
  "start",
  "result",
  "usage",
  "compaction",
  "api-error",
  "tools",
  "link",
] as const;
export type RecordType = (typeof RECORD_TYPES)[number];

/** The first time a session can tell of, 2020's start: no coding agent is
 * older, and a time before it counts from elsewhere than 1970. */
const FIRST = Date.UTC(2020, 0, 1) / 1000;
/** Seconds since the epoch, within what a date can say: a time in
 * milliseconds is past it. */
const time = (what: string) =>
  z
    .number()
    .min(FIRST, { error: "expected seconds since 1970, in 2020 or later" })
    .max(1e11, { error: "expected seconds since 1970, not milliseconds" })
    .describe(`${what}, in seconds since 1970, with their fraction`);
const count = (what: string) => z.number().int().min(0).describe(what);
const text = (what: string) => z.string().describe(what);

/** What every record may say of where it is from. */
const base = {
  t: time("when it was written"),
  agent: text("the subagent that wrote it, by its id in the session; left out for the session's own agent").optional(),
};
const turn = text(
  "the turn it is in, by the turn's id; left out, the timeline places it by its time, or a subagent's by the call that started it",
).optional();
const place = {
  cwd: text("the folder the agent worked in").optional(),
  branch: text("the git branch checked out there").optional(),
};

/** The first line: the session. */
export const sessionLine = z
  .object({
    type: z.literal("session"),
    contract: z
      .string()
      .regex(/^\d+\.\d+$/, { error: 'expected a version such as "1.0"' })
      .describe(`the version of this contract the file is written in, such as "${CONTRACT}"`),
    producer: z
      .object({ name: text("its name"), version: text("its version").optional() })
      .describe("the tool that wrote the file"),
    host: z
      .string()
      .regex(HOST_NAME, { error: "expected a lower-case word: letters, digits and -" })
      .describe("the agent's host, in a word that its sessions' references start with, such as claude or codex"),
    id: z
      .string()
      .regex(SESSION_ID, { error: "expected letters, digits, _ and -" })
      .describe("the session's id, which no other session has, whatever its host"),
    covers: z
      .array(z.string())
      .describe(
        `the types of record the source can tell of, among ${RECORD_TYPES.join(", ")}: one named here and not in the file did not happen; one not named here is not known`,
      ),
    partial: z
      .array(z.string())
      .describe(
        "the types of record the file may hold only some of, as usage where the host kept some requests' tokens to itself: each is not known, though the file holds some and covers names it; left out, a type the file holds counts as told whole (since 1.3)",
      )
      .optional(),
    project: text("its project's name; left out, the name of the folder it started in").optional(),
    title: text("its title").optional(),
    cwd: text("the folder it started in").optional(),
    folders: z
      .array(z.string())
      .describe("the folders it worked in; left out, those its own records name, its subagents' aside")
      .optional(),
    client: text("the program it ran in, such as cli").optional(),
    version: text("the agent's version").optional(),
    start: time("when it started, where before its first record").optional(),
    end: time(
      "when it was last active; left out, the time of its last record that is no link, for which the timeline reads the whole file",
    ).optional(),
    fork: z
      .object({ session: text("that session's id, of the same host"), t: time("when") })
      .describe("the session it was forked from, whose records it does not repeat")
      .optional(),
    subagents: z
      .array(
        z.object({
          id: text("its id in the session"),
          run: text("the workflow run it is of, which the result of the call that started it names").optional(),
        }),
      )
      .describe("its subagents, each that a record names; left out, the timeline reads the whole file to find them")
      .optional(),
  })
  .describe("the first line: the session");

const turnLine = z
  .object({
    type: z.literal("turn"),
    ...base,
    id: text("its id"),
    prompt: text("the id its host gives its prompt, where that is the turn's").optional(),
  })
  .describe(
    "a turn starting: what the person asked, and all the agent did for it until the next; where the source covers none, each prompt of the person's opens one",
  );

const messageLine = z
  .object({
    type: z.literal("message"),
    ...base,
    id: text("its id").optional(),
    role: z.enum(["user", "agent"]).describe("user for what the agent was told, agent for what it wrote"),
    kind: text(
      "what it is: of a user's, human (the person's own words, the default), command, shell, peer (another session's), notification, task (what a subagent was told), context (what the host added), summary, interruption or output; of an agent's, text (its own words, the default) or host (what the host wrote in its place)",
    ).optional(),
    text: text("its whole text"),
    turn,
    queued: z.boolean().describe("whether it was sent while the agent worked, and reached it in the turn").optional(),
    response: text("the model response it is part of, by its id").optional(),
    n: z
      .int()
      .min(1)
      .describe(
        "of the person's prompt in a file that holds part of its session, its number among those the person sent in the whole session, from 1 (since 1.2)",
      )
      .optional(),
    ...place,
  })
  .describe("a message");

const callLine = z
  .object({
    type: z.literal("call"),
    ...base,
    id: text(
      "its id, which its result names; left out, or an earlier call's, the timeline names it by its line",
    ).optional(),
    name: text("the tool's name, as the agent called it"),
    input: z.unknown().describe("its arguments, as recorded").optional(),
    message: text("the agent's message that made it, by its id").optional(),
    turn,
    ...place,
  })
  .describe("a tool call starting");

const startLine = z
  .object({
    type: z.literal("start"),
    ...base,
    call: text("the call it started, by its id"),
    tool: text("the tool's name, as the host noted it").optional(),
  })
  .describe(
    "the host noting that it started a call, at the time it noted it (since 1.4): it may stand before the call's own line; of a call without one, whatever covers names, how long it waited to start is not known",
  );

const resultLine = z
  .object({
    type: z.literal("result"),
    ...base,
    call: text("the call it answers, by its id"),
    tool: text("the tool's name, where the file does not hold the call").optional(),
    outcome: z.enum(["ok", "error"]).describe("whether the call failed").optional(),
    content: z.unknown().describe("what the tool answered, as recorded").optional(),
    turn,
    subagent: text("the subagent the call started, by its id").optional(),
    run: text("the workflow run the call started, by its id").optional(),
    untold: z.literal(true).describe("its host does not tell how the command it ran ended (since 1.3)").optional(),
  })
  .describe("a tool call's result, at the time it came");

const usageLine = z
  .object({
    type: z.literal("usage"),
    ...base,
    response: text("the model response it counts, by its id").optional(),
    model: text("the model, by the name its provider's API gives it").optional(),
    input: count("the tokens sent that were neither read from the cache nor written to it").optional(),
    output: count("the tokens it wrote, its reasoning included").optional(),
    cacheRead: count("the tokens read from the cache").optional(),
    cacheWrite: count("the tokens written to the cache").optional(),
    cacheWrite1h: count("of those, the tokens kept for an hour").optional(),
    reasoning: count("of the output, the tokens it reasoned in").optional(),
    effort: text("how hard the model was asked to reason, as the host names it, such as high").optional(),
    webSearches: count("the web searches it made").optional(),
    fast: z.boolean().describe("whether it ran in a fast mode billed higher").optional(),
    estimated: z.boolean().describe("whether the counts are an estimate, not the provider's").optional(),
    turn,
  })
  .describe("a model request's tokens: one record a response, whole, before the calls the response made");

const compactionLine = z
  .object({
    type: z.literal("compaction"),
    ...base,
    id: text("its id").optional(),
    request: text("the model response that wrote its summary, by its id").optional(),
    manual: z.boolean().describe("whether the person asked for it").optional(),
    tokensBefore: count("the context's size before it, in tokens").optional(),
  })
  .describe("a compaction of the agent's context");

const apiErrorLine = z
  .object({
    type: z.literal("api-error"),
    ...base,
    id: text("its id").optional(),
    attempt: count("which attempt failed, from 1").optional(),
    retries: count("how many the host makes at most").optional(),
    reason: text("why, as a code: an HTTP status or a connection's error"),
  })
  .describe("a model request that failed, which the host tries again");

const names = (what: string) => z.array(z.string()).describe(what).optional();
const toldOfTools = {
  added: names("the tools it told the agent of, as calls name them; one it told of before may be among them"),
  removed: names("the tools it took away"),
  instructed: names("the servers whose instructions it gave"),
  uninstructed: names("the servers whose instructions it took away"),
  failed: z
    .array(
      z.object({ server: text("the server's name"), reason: text("why, as the host said or coded it").optional() }),
    )
    .describe("the servers it did not reach")
    .optional(),
};
const toolsLine = z
  .object({
    type: z.literal("tools"),
    ...base,
    id: text("its id; left out, its line names it").optional(),
    ...toldOfTools,
    before: z
      .object(toldOfTools)
      .describe(
        "what the host had told the agent before this record, all in one, where the file does not hold it: of the agent's first such record in a file of a part of a session, or of a fork, whose copies it leaves out",
      )
      .optional(),
    turn,
  })
  .describe("the host telling the agent which tools it can call from then on, and which it no longer can (since 1.5)");

const linkLine = z
  .object({ type: z.literal("link"), ...base, url: text("the pull or merge request's address") })
  .describe("a pull or merge request the host tied to the session");

/** Each type of record's schema. */
export const recordLines = {
  turn: turnLine,
  message: messageLine,
  call: callLine,
  start: startLine,
  result: resultLine,
  usage: usageLine,
  compaction: compactionLine,
  "api-error": apiErrorLine,
  tools: toolsLine,
  link: linkLine,
} satisfies Record<RecordType, z.ZodType>;

/** Any line of a file. */
export const recordsLine = z.discriminatedUnion("type", [
  sessionLine,
  turnLine,
  messageLine,
  callLine,
  startLine,
  resultLine,
  usageLine,
  compactionLine,
  apiErrorLine,
  toolsLine,
  linkLine,
]);

export type SessionLine = z.infer<typeof sessionLine>;
export type RecordLine = Exclude<z.infer<typeof recordsLine>, SessionLine>;
