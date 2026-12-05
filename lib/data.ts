// The timeline's data, v2: what the build packs into a page, what the page
// reads and packs again when it exports a view, and what `open` takes from a
// page someone sent. The schema below is the contract: each field's meaning
// is its description, docs/data.schema.json is made from it, and the types
// the build and the page use are read off it.
//
// Times are whole seconds from t0, which may be negative for what came before
// the first session. Strings that repeat (tools, details, failures, projects,
// repositories) are kept once, in a list, and named by their index in it.
// Fields a page from before 0.3.0 does not hold are optional.
import { z } from "zod";

/** The version of the data this contract describes. */
export const VERSION = 2;

/** A session's id in the data: the start of its UUID. */
export const SESSION_ID = /^[\w-]+$/;
/** A resource type's key: a word of its own, which names lanes, storage and markup. */
export const RESOURCE_KEY = /^[A-Za-z][\w-]*$/;
/** Keys the page uses itself, which a resource type's key would collide with. */
export const PAGE_KEYS = [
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
/** What an export may leave out, as its `left` names them. */
export const LEFT_OUT = [
  "prompts",
  "answers",
  "titles",
  "branches",
  "subjects",
  "details",
  "fails",
  "search",
  "depth",
  "logs",
] as const;
/** What a view can have picked, as its `init.pick` names it. */
export const PICKS = ["session", "call", "aprompt", "commit", "pr", "release", "item"] as const;

const time = (what: string) => z.int().describe(what);
const count = (what: string) => z.int().min(0).describe(what);
const index = (into: string, what = "") =>
  z
    .int()
    .min(0)
    .describe(`${what ? what + ": " : ""}an index into ${into}`);
const ref = (into: string, what = "") =>
  z
    .int()
    .min(-1)
    .describe(`${what ? what + ": " : ""}an index into ${into}, or -1 for none`);
const text = (what: string) => z.string().describe(what);
const url = (what: string) =>
  z
    .string()
    .regex(/^https?:\/\/\S+$/, { error: "expected an http(s) URL" })
    .describe(what);
const strings = (what: string) => z.array(z.string()).describe(what);

const kind = z
  .object({
    n: text("its name, in the legend"),
    c: z
      .string()
      .regex(/^[\w-]+$/, { error: "expected a colour token: letters, digits, _ and -" })
      .describe("its colour: the name of one of the page's colours, such as k1"),
  })
  .describe("a kind of call");

const session = z
  .object({
    id: z
      .string()
      .regex(SESSION_ID, { error: "expected a session id: letters, digits, _ and -" })
      .describe("its id: the first 8 characters of its UUID"),
    title: text("its title, as Claude Code names it, or empty"),
    p: index("projects", "its project"),
    entry: text("what it was started from: Claude Code's entrypoint, such as cli"),
    a: time("when it started"),
    b: time("when it ended: its last record"),
    cost: z.number().min(0).describe("what its model requests would cost at API list prices, in US dollars"),
    f: index("sessions", "the session it was forked from").optional(),
    ft: time("when it was forked").optional(),
    d: z.int().min(1).describe("how many forks it is from a session that was not forked").optional(),
  })
  .describe("a session of Claude Code");

const agentText = {
  a: text("the agent's answer: what it wrote after its last call in the turn").optional(),
  am: z.array(z.int()).describe("when the agent wrote its messages before the answer, in seconds after t").optional(),
  aa: z.array(z.int()).describe("when it wrote its answer's messages, in seconds after t").optional(),
  mx: z
    .array(z.tuple([z.int(), z.string()]))
    .describe("the agent's messages before the answer: [seconds after t, text]")
    .optional(),
};

const prompt = z
  .object({
    s: index("sessions", "its session"),
    t: time("when it was sent"),
    e: time("when its turn ended: the agent's last message before the next prompt"),
    k: z
      .int()
      .min(0)
      .max(4)
      .describe("its kind: 0 typed by a person, 1 a command, 2 a shell command, 3 another session's, 4 a notification"),
    x: text("its text"),
    br: text("the git branch it was sent on"),
    tk: z
      .tuple([count("input"), count("output"), count("read from the cache"), count("written to it"), count("requests")])
      .describe("its turn's tokens, and its model requests"),
    m: text("the model its turn used most"),
    c: z.number().min(0).describe("what its turn would cost at API list prices, in US dollars"),
    mr: z.record(z.string(), z.int().min(0)).describe("its turn's model requests, by model").optional(),
    cx: count("the largest context its turn sent, in tokens").optional(),
    ...agentText,
  })
  .describe("a prompt, and its turn: what the agent did until the next");

const agentPrompt = z
  .object({
    g: index("agents", "the subagent it was sent to"),
    t: time("when it was sent"),
    x: text("its text"),
    ...agentText,
  })
  .describe("a prompt to a subagent: the one that started it, or one sent to it after");

const commit = z
  .tuple([
    time("when it was written"),
    index("repos", "its repository"),
    z
      .string()
      .regex(/^[0-9a-f]+$/, { error: "expected a hash in hex" })
      .describe("its hash: the first 10 hex digits"),
    text("its subject"),
    ref("sessions", "the session that made it"),
    ref("prompts", "the turn that made it"),
    time("when it was committed, when that is more than a minute from when it was written").optional(),
  ])
  .describe("a commit");

const pr = z
  .object({
    r: text("its repository, owner/name"),
    n: count("its number"),
    x: text("its title"),
    u: url("its page on its forge"),
    a: time("when it was opened"),
    m: time("when it was merged").nullable(),
    c: time("when it was closed").nullable(),
    st: z.enum(["OPEN", "MERGED", "CLOSED"]).describe("its state"),
    dr: z.boolean().describe("whether it is a draft"),
    s: ref("sessions", "the session that opened it"),
    k: ref("prompts", "the turn that opened it"),
    ad: count("lines it adds"),
    de: count("lines it deletes"),
    gl: z.literal(1).describe("1 for a GitLab merge request").optional(),
  })
  .describe("a pull request, or a GitLab merge request");

const release = z
  .object({
    r: text("its repository, owner/name"),
    g: text("its tag"),
    t: time("when it was published"),
    u: url("its page on its forge"),
    by: text("who published it, or empty"),
  })
  .describe("a release");

const item = z
  .object({
    n: text("its name"),
    p: index("projects", "its project"),
    c: time("when it was created, or first seen").nullable(),
    d: time("when it was deleted").nullable(),
    l: time("when it was last seen").nullable(),
    r: z
      .array(
        z
          .tuple([z.int(), z.int(), z.literal(1).optional()])
          .describe("a run: [start, end], and 1 when it still ran when the data ends"),
      )
      .describe("when it ran"),
  })
  .describe("an item of a resource type: a lane of its own, keyed by its project and name");

const resource = z
  .object({
    key: z
      .string()
      .regex(RESOURCE_KEY, { error: "expected a word: a letter, then letters, digits, _ and -" })
      .refine((k) => !PAGE_KEYS.includes(k), { error: `expected none of the page's own keys: ${PAGE_KEYS.join(", ")}` })
      .describe(`its key, unique: a word of its own, none of ${PAGE_KEYS.join(", ")}`),
    name: text("its name, such as Pharo images"),
    one: text("what one item is called, such as image"),
    many: text("what several are called, such as images"),
    how: strings("how a call is tied to an item, by index: the first is the plain way, and empty"),
    items: z.array(item).describe("its items"),
    calls: z
      .array(z.int().min(0))
      .describe("the calls tied to its items, 3 integers each: call, item (into items), how (into how)"),
  })
  .describe("a plugin's kind of resource, such as Pharo images");

const plugin = z
  .object({
    label: text("how the page names it"),
    kinds: z
      .array(kind.extend({ calls: z.array(z.int().min(0)).describe("the calls of this kind, by index") }))
      .describe("its kinds of call, which come before the base's in the legend"),
    resources: z.array(resource).describe("its kinds of resource"),
  })
  .describe("what a plugin adds");

const section = z
  .object({
    source: text("the tool that gives it").optional(),
    title: text("its title"),
    facts: z
      .array(z.tuple([z.string(), z.string()]))
      .describe("its facts: [label, value]")
      .optional(),
    text: text("a log's text").optional(),
  })
  .describe("a section of evidence: a title with facts, or a log's text");

const pick = z
  .object({
    k: z.enum(PICKS).describe("what it is"),
    i: z.int().min(0).describe("its index: into sessions, calls, agentPrompts, commits, prs, releases or items"),
    rt: z.int().min(0).describe("for an item, its resource type: an index into all plugins' resources").optional(),
  })
  .describe("what the view has picked");

const view = z
  .object({
    side: z.boolean().describe("whether subagents' calls show").optional(),
    notes: z.boolean().describe("whether the notes show").optional(),
    q: text("the search").optional(),
    scope: strings("what the search looks in").optional(),
    order: z
      .record(z.string(), z.union([z.array(z.string()), z.record(z.string(), z.string())]))
      .describe("lanes moved by hand, by group, and each group's sort under sort")
      .optional(),
    sel: ref("prompts", "the turn selected").optional(),
    pick: pick.nullable().optional(),
    open: z.record(z.string(), z.boolean()).describe("the groups open, by key").optional(),
    shut: strings("the groups shut").optional(),
    subs: z
      .array(z.string().regex(SESSION_ID, { error: "expected a session id: letters, digits, _ and -" }))
      .describe("the sessions whose subagents have rows of their own, by id")
      .optional(),
    marks: strings("the marks the legend hides").optional(),
    markers: z
      .array(
        z
          .object({ t: z.number().describe("its time, in seconds since 1970"), n: text("its name") })
          .describe("a marker"),
      )
      .describe("the markers in the view")
      .optional(),
    heights: z.record(z.string(), z.number()).describe("lanes' row heights, as factors, by lane").optional(),
    colors: z.record(z.string(), z.string()).describe("lanes' colours, by lane").optional(),
    soloSafe: strings("the lanes solo safe").optional(),
  })
  .describe("an export's view: what its page opens on");

/** The contract: what the timeline's data holds. */
export const pageData = z
  .object({
    v: z.literal(VERSION).describe("the version of the data"),
    t0: z.int().describe("the time every other time counts from, in seconds since 1970: an hour"),
    built: text("when the build ran, ISO 8601; an export has none").optional(),
    kinds: z.array(kind).describe("the base's kinds of call"),
    projects: strings("the projects, by name"),
    sessions: z.array(session).describe("the sessions, a fork after the session it came from"),
    prompts: z.array(prompt).describe("the prompts, by session and time"),
    tools: strings("the tools' names, which calls name by index"),
    details: strings("what calls acted on, which calls name by index; the first is empty"),
    calls: z
      .array(z.int())
      .describe(
        "the tool calls in time order, 8 integers each: start, duration in tenths of a second, base kind (into kinds), " +
          "session, flags (1 a subagent's, 2 failed, 4 no result, 8 waits for the user's answer), tool, detail, " +
          "prompt (or -1)",
      ),
    agents: z
      .array(z.tuple([index("sessions", "its session"), ref("calls", "the call that started it")]))
      .describe("the subagents")
      .optional(),
    callAgents: z
      .array(z.int().min(0))
      .describe("by call, the agent that made it: 0 the main agent, k + 1 the k-th of agents")
      .optional(),
    agentPrompts: z.array(agentPrompt).describe("the prompts to subagents, in time order").optional(),
    failClasses: strings("the classes of failure, which fails name by index"),
    fails: z
      .array(z.int().min(0))
      .describe("the failed calls, 4 integers each: call, class, pattern (into failPats), message (into failMsgs)"),
    failPats: strings("failure messages as patterns, which several messages share"),
    failMsgs: strings("failure messages"),
    compactions: z
      .array(
        z.tuple([
          time("when"),
          index("sessions", "its session"),
          z.literal([0, 1]).describe("1 when it was asked for"),
          count("tokens before it"),
        ]),
      )
      .describe("the main agent's context compactions, in time order")
      .optional(),
    apiErrors: z
      .array(
        z.tuple([
          time("when"),
          index("sessions", "its session"),
          count("the attempt"),
          count("retries allowed"),
          text("why: an HTTP status, a connection's error code, or error"),
        ]),
      )
      .describe("the API's errors, in time order")
      .optional(),
    repos: strings("the repositories, by name"),
    repoProjects: z.array(z.array(index("projects"))).describe("by repository, the projects that worked in it"),
    commitUrls: z.record(z.string(), url("where its commits are, before the hash")).describe("by repository name"),
    commits: z.array(commit).describe("the commits"),
    prs: z.array(pr).describe("the pull and merge requests"),
    releases: z.array(release).describe("the releases"),
    plugins: z.record(z.string(), plugin).describe("what each plugin adds, by its name"),
    prices: z
      .object({
        ref: url("where the prices come from"),
        rows: z
          .array(
            z.tuple([
              text("a model name's prefix"),
              z.number().min(0).describe("input"),
              z.number().min(0).describe("output"),
              z.number().min(0).describe("cache read"),
              count("past how many tokens of prompt a long prompt's rate applies").optional(),
              z.number().min(0).describe("how many times the rates it is").optional(),
            ]),
          )
          .describe("list prices of the models used, in US dollars per million tokens"),
      })
      .describe("what costs are estimated from")
      .optional(),
    report: z.literal(1).describe("1 for a session's report").optional(),
    evidence: z.array(section).describe("a report's evidence: its own facts, then what tools say").optional(),
    id: text("an export's or report's id, at random, which its stored view is kept under").optional(),
    span: z
      .tuple([time("start"), time("end")])
      .describe("an export's or report's range")
      .optional(),
    depth: z
      .object({
        args: z.array(z.unknown()).describe("by call, its arguments"),
        answers: z.array(z.string().nullable()).describe("by call, its answer"),
      })
      .describe("a report's calls in depth")
      .optional(),
    left: z.array(z.enum(LEFT_OUT)).describe("what an export or report left out").optional(),
    init: view.optional(),
  })
  .describe(
    "what a page of the timeline holds: its sessions, calls, commits, pull requests, releases and what plugins add",
  );

export type PageData = z.output<typeof pageData>;
export type Kind = z.output<typeof kind>;
export type Session = z.output<typeof session>;
export type Prompt = z.output<typeof prompt>;
export type AgentPrompt = z.output<typeof agentPrompt>;
export type Commit = z.output<typeof commit>;
export type PullRequest = z.output<typeof pr>;
export type Release = z.output<typeof release>;
export type ResourceItem = z.output<typeof item>;
export type ResourceType = z.output<typeof resource>;
export type PluginData = z.output<typeof plugin>;
export type Section = z.output<typeof section>;
export type Depth = NonNullable<PageData["depth"]>;
export type View = z.output<typeof view>;
export type LeftOut = (typeof LEFT_OUT)[number];
