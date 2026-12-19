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
//
// The contract comes in two readings. The strict one is the build's: its data
// and the tests keep to it, and the JSON Schema is made from it. The lenient
// one is for data that comes from elsewhere: text that is only shown reads as
// empty when it is not a string, and everything that keeps the page whole
// (indexes, ids, URLs, keys, times) is as strict as in the other.
import { z } from "zod";
import { COLOR_TOKEN, HOST_NAME, PAGE_KEYS, RECORD_ID, RESOURCE_KEY, SESSION_ID, VERSION } from "./data-rules.ts";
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
/** What a build may leave unread, whole: git, or GitHub. */
export const UNREAD = ["git", "github"] as const;
export type Unread = (typeof UNREAD)[number];
/** The positions in a call's 8 integers. */
export const CALL = { start: 0, tenths: 1, kind: 2, session: 3, flags: 4, tool: 5, detail: 6, prompt: 7, size: 8 };
/** How far a time may be from t0, in seconds: about 3,000 years, each a date
 * the page can show and draw. A call's start, which the page holds in 32
 * bits, may be about 68 years from it. */
export const TIME_RANGE = 1e11;
const CALL_TIME_RANGE = 2 ** 31 - 1;

const time = (what: string) => z.int().min(-TIME_RANGE).max(TIME_RANGE).describe(what);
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
const url = (what: string) =>
  z
    .string()
    .regex(/^https?:\/\/\S+$/, { error: "expected an http(s) URL" })
    .describe(what);
/** Strings the page goes by, which no reading lets be anything else. */
const keys = (what: string) => z.array(z.string()).describe(what);
const sessionId = (what: string) =>
  z.string().regex(SESSION_ID, { error: "expected a session id: letters, digits, _ and -" }).describe(what);
/** A record's id as the transcript gives it, which a reference ends with. */
const recordId = (what: string) =>
  z.string().regex(RECORD_ID, { error: "expected a record's id: 1 to 200 letters, digits, _, . and -" }).describe(what);

/** The contract's schemas, with `plain` the schema of a text that is only
 * shown: a string, or in the lenient reading anything, read as empty when it
 * is not a string. */
function contract<T extends z.ZodType<string>>(plain: () => T) {
  const text = (what: string) => plain().describe(what);
  const strings = (what: string) => z.array(plain()).describe(what);

  const kind = z
    .object({
      n: text("its name, in the legend"),
      c: z
        .string()
        .regex(COLOR_TOKEN, { error: "expected a colour token: letters, digits, _ and -" })
        .describe("its colour: the name of one of the page's colours, such as k1"),
    })
    .describe("a kind of call");

  const session = z
    .object({
      id: sessionId(
        "its short id: the first 8 characters of its UUID; of a Codex thread's, which start with its time, the last 8",
      ),
      uid: sessionId("its whole id: the UUID its host gave it, which its references spell").optional(),
      host: z
        .string()
        .regex(HOST_NAME, { error: "expected a host's name: lower-case letters, digits and -" })
        .describe(
          "the host it ran in, whose name its references start with: codex for Codex, copilot for Copilot, antigravity for Antigravity; claude where absent",
        )
        .optional(),
      title: text("its title, as its host names it, or empty"),
      p: index("projects", "its project"),
      entry: text("what it was started from: Claude Code's entrypoint, such as cli, or Codex's or Copilot's client"),
      a: time("when it started"),
      b: time("when it ended: its last record"),
      cost: z.number().min(0).describe("what its model requests would cost at API list prices, in US dollars"),
      f: index("sessions", "the session it was forked from").optional(),
      ft: time("when it was forked").optional(),
      d: z.int().min(1).describe("how many forks it is from a session that was not forked").optional(),
      np: z
        .int()
        .min(0)
        .describe("how many prompts a person sent in it, in its whole transcript: those its prompts' n count")
        .optional(),
      lacks: keys(
        "what its source does not tell: types of record, such as usage, or api-error of a Codex thread, and a records file's fields, such as usage.cacheRead; unknown, not 0",
      ).optional(),
    })
    .describe("a session of an agent host: Claude Code's, a thread of Codex, Copilot's, a conversation of Antigravity");

  const agentText = {
    a: text("the agent's answer: what it wrote after its last call in the turn").optional(),
    am: z.array(time("seconds after t")).describe("when the agent wrote its messages before the answer").optional(),
    aa: z.array(time("seconds after t")).describe("when it wrote its answer's messages").optional(),
    mx: z
      .array(z.tuple([time("seconds after t"), plain()]))
      .describe("the agent's messages before the answer: [seconds after t, text]")
      .optional(),
  };

  const prompt = z
    .object({
      id: recordId("its record's id in the transcript, which its references spell").optional(),
      s: index("sessions", "its session"),
      t: time("when it was sent"),
      e: time("when its turn ended: the agent's last message before the next prompt"),
      k: z
        .int()
        .min(0)
        .max(4)
        .describe(
          "its kind: 0 typed by a person, 1 a command, 2 a shell command, 3 another session's, 4 a notification",
        ),
      x: text("its text"),
      n: z
        .int()
        .min(1)
        .describe(
          "its number among the prompts a person sent in its session, kinds 0 to 2, from 1, in the session's whole transcript",
        )
        .optional(),
      br: text("the git branch it was sent on"),
      tk: z
        .tuple([
          count("input"),
          count("output"),
          count("read from the cache"),
          count("written to it"),
          count("requests"),
          count("of the output, the reasoning, where the host says").optional(),
        ])
        .describe("its turn's tokens, and its model requests"),
      m: text("the model its turn used most"),
      c: z.number().min(0).describe("what its turn would cost at API list prices, in US dollars"),
      ck: z
        .tuple([
          z.number().min(0).describe("input"),
          z.number().min(0).describe("written to the cache"),
          z.number().min(0).describe("read from the cache"),
          z.number().min(0).describe("output"),
        ])
        .describe("what its turn's tokens of each kind would cost of it, in US dollars")
        .optional(),
      sc: z.number().min(0).describe("what its subagents' requests would cost of it, in US dollars").optional(),
      mr: z.record(z.string(), z.int().min(0)).describe("its turn's model requests, by model").optional(),
      es: z
        .tuple([count("requests"), z.number().min(0).describe("what they would cost of it, in US dollars")])
        .describe("its turn's requests the timeline estimated: compactions', which their transcripts do not count")
        .optional(),
      cx: count("the largest context its turn sent, in tokens").optional(),
      ...agentText,
    })
    .describe("a prompt, and its turn: what the agent did until the next");

  /** A model request: when, whose, the turn it is part of, its tokens of
   * each kind and its cost. */
  const requestFields = (whose: string, who: string, turns: string, turn: string) =>
    [
      time("when it was made"),
      index(whose, who),
      ref(turns, turn),
      count("tokens of input, neither read from the cache nor written to it"),
      count("tokens of output, its reasoning included"),
      count("tokens of input read from the cache"),
      count("tokens of input written to it"),
      z
        .number()
        .min(0)
        .nullable()
        .describe("what it would cost at API list prices, in US dollars; null when its model has no known price"),
    ] as const;
  const estimated = () =>
    z
      .literal(1)
      .describe("1 when the timeline estimated it: a compaction's request, which its transcript does not count")
      .optional();
  const request = z.tuple([...requestFields("sessions", "its session", "prompts", "its turn"), estimated()]);
  /** A subagent's, with the turn of its session whose figures hold it. */
  const agentRequest = z.tuple([
    ...requestFields("agents", "its subagent", "agentPrompts", "the prompt it worked for"),
    ref("prompts", "the turn whose figures hold it"),
    estimated(),
  ]);

  const agentPrompt = z
    .object({
      id: recordId("its record's id in the subagent's transcript, which its references spell").optional(),
      g: index("agents", "the subagent it was sent to"),
      t: time("when it was sent"),
      x: text("its text"),
      n: z.int().min(1).describe("its number among its subagent's prompts, from 1").optional(),
      cx: count("the largest context its subagent sent until its next prompt, in tokens").optional(),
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
      time("when it was committed, when that is more than a minute from when it was written").nullable().optional(),
      z
        .enum(["hash", "time"])
        .describe(
          "what ties it to its session: hash, its hash in the answer of the git command that made it; time, a git command of the session ran when it was committed",
        )
        .optional(),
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
      by: z
        .enum(["address", "host", "time"])
        .describe(
          "what ties it to its session: address, its address in the answer of the call that opened it; host, the host's own record of its address, which names no turn; time, a call that opens one ran when it was opened",
        )
        .optional(),
      rq: count("the model requests placed on it, its subagents' included, as prs places them").optional(),
      co: z.number().min(0).describe("what those requests would cost at API list prices, in US dollars").optional(),
      ck: z
        .tuple([
          z.number().min(0).describe("input"),
          z.number().min(0).describe("written to the cache"),
          z.number().min(0).describe("read from the cache"),
          z.number().min(0).describe("output"),
          z.number().min(0).describe("web searches").optional(),
        ])
        .describe("what their tokens of each kind, and their web searches, would cost of it, in US dollars")
        .optional(),
      aw: z.number().min(0).describe("the agent's time on it, in seconds, as prs gives it").optional(),
      pw: z
        .tuple([
          z.number().min(0).describe("waits: the calls on it that waited for the person's answer"),
          z.number().min(0).describe("replies: from the agent's answer to the person's next prompt on it"),
        ])
        .describe("the person's time on it, in seconds")
        .optional(),
      nf: count("how many files it changes").optional(),
      lt: z
        .literal([0, 1])
        .describe(
          "after its merge: 1 when it lasted, neither reverted nor followed up within 14 days; 0 when either came; absent while the 14 days run",
        )
        .optional(),
      rv: count("the pull request of its repository that reverted it, by its number").optional(),
      fu: z
        .array(count("a pull request of its repository, by its number"))
        .describe("the pull requests that followed it up within 14 days of its merge")
        .optional(),
      ws: z.array(index("sessions")).describe("the sessions whose calls ran on it or opened it").optional(),
      w: z
        .tuple([time("start"), time("end")])
        .describe("when the first call on it started and the last ended")
        .optional(),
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
            .tuple([time("start"), time("end"), z.literal(1).optional()])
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
        .refine((k) => !PAGE_KEYS.includes(k), {
          error: `expected none of the page's own keys: ${PAGE_KEYS.join(", ")}`,
        })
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
        .array(z.tuple([plain(), plain()]))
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

  const anchor = z
    .object({
      s: sessionId("a session, by its whole id, or the start of it").optional(),
      host: z
        .string()
        .regex(HOST_NAME, { error: "expected a host's name: lower-case letters, digits and -" })
        .describe("the session's host: codex, copilot or antigravity; claude where absent")
        .optional(),
      g: recordId("a subagent of the session, by its id").optional(),
      p: recordId("a turn, or a subagent's prompt, by its prompt's id").optional(),
      c: z
        .string()
        .min(1)
        .max(300)
        .describe("a call of the session: its id, or @TIME/TOOL as its reference spells it")
        .optional(),
      r: z.string().min(1).describe("a repository: owner/name, or its name").optional(),
      h: z
        .string()
        .regex(/^[0-9a-f]+$/, { error: "expected a hash in hex" })
        .describe("a commit of the repository, by its hash")
        .optional(),
      pr: count("a pull request of the repository, by its number").optional(),
      tag: z.string().min(1).describe("a release of the repository, by its tag").optional(),
      i: z.string().min(1).describe("a resource's item: its kind's key, project and name, joined by /").optional(),
    })
    .describe("what a marker is about, by the ids its source gives it, never by a place in the data");

  const view = z
    .object({
      side: z
        .boolean()
        .describe('false hides subagents\' calls, as marks holding "subagent" does: read, no longer written')
        .optional(),
      notes: z
        .boolean()
        .describe('true shows the notifications, as marks holding "+notification" does: read, no longer written')
        .optional(),
      q: text("the search").optional(),
      scope: keys("what the search looks in").optional(),
      order: z
        .record(z.string(), z.union([z.array(z.string()), z.record(z.string(), z.string())]))
        .describe("lanes moved by hand, by group, and each group's sort under sort")
        .optional(),
      sel: ref("prompts", "the turn selected").optional(),
      pick: pick.nullable().optional(),
      open: z.record(z.string(), z.boolean()).describe("the groups open, by key").optional(),
      shut: keys("the groups shut").optional(),
      subs: z
        .array(sessionId("a session's id"))
        .describe("the sessions whose subagents have rows of their own, by id")
        .optional(),
      marks: keys("the marks the legend hides").optional(),
      markers: z
        .array(
          z
            .object({
              t: z.number().min(-TIME_RANGE).max(TIME_RANGE).describe("its time, in seconds since 1970"),
              n: text("its name"),
              c: text("its comment: the reader's own words").optional(),
              at: anchor.optional(),
            })
            .describe("a marker"),
        )
        .describe("the markers in the view")
        .optional(),
      heights: z.record(z.string(), z.number()).describe("lanes' row heights, as factors, by lane").optional(),
      colors: z.record(z.string(), z.string()).describe("lanes' colours, by lane").optional(),
      soloSafe: keys("the lanes solo safe").optional(),
      markRefs: z
        .array(text("a reference, as the agent commands and the panel give it"))
        .describe("what the page marks as it opens, where no marker is on it yet")
        .optional(),
      film: z
        .object({
          title: text("its title"),
          length: z
            .number()
            .min(1)
            .max(3600)
            .describe("how long it lasts, in seconds, where one was chosen")
            .optional(),
        })
        .describe("the film of the export, which its page opens on")
        .optional(),
    })
    .describe("an export's view: what its page opens on");

  const pageData = z
    .object({
      v: z.literal(VERSION).describe("the version of the data"),
      t0: z
        .int()
        .min(0)
        .max(2 ** 32)
        .describe("the time every other time counts from, in seconds since 1970"),
      built: text("when the build ran, ISO 8601; an export has none").optional(),
      records: z
        .literal(true)
        .describe("its sessions were read from records files: their transcripts are not where it was built")
        .optional(),
      kinds: z.array(kind).describe("the base's kinds of call"),
      projects: strings("the projects, by name"),
      sessions: z.array(session).describe("the sessions, a fork after the session it came from"),
      prompts: z.array(prompt).describe("the prompts, by session and time"),
      tools: strings("the tools' names, which calls name by index"),
      details: strings(
        "what calls acted on, which calls and touches name by index; the first is empty. A file a call touched is its path from its session's folder, else from the home folder as ~, else whole",
      ),
      calls: z
        .array(z.int())
        .describe(
          `the tool calls in time order, 8 integers each: start (within ${CALL_TIME_RANGE} seconds of t0), ` +
            "duration in tenths of a second, base kind (into kinds), session, flags (1 a subagent's, 2 failed, " +
            "4 no result, 8 waits for the user's answer, 16 edits the work, 32 a check, its kind's index in " +
            "checkKinds times 64, 256 the check failed, 512 how it ended is unclear, 1024 a failed call made " +
            "again with the same arguments), tool, detail, prompt (or -1)",
        ),
      agents: z
        .array(
          z.tuple([
            index("sessions", "its session"),
            ref("calls", "the call that started it"),
            recordId("its id in its session: its transcript's name, such as agent-a1b2c3").optional(),
          ]),
        )
        .describe("the subagents")
        .optional(),
      callAgents: z
        .array(z.int().min(0))
        .describe("by call, the agent that made it: 0 the main agent, k + 1 the k-th of agents")
        .optional(),
      touches: z
        .array(z.int().min(0))
        .describe(
          "the files the calls read, searched or edited, as their arguments name them, 3 integers each: call, file (into details), touch (0 read, 1 search, 2 edit). A failed call of a file tool touched none",
        )
        .optional(),
      agentPrompts: z.array(agentPrompt).describe("the prompts to subagents, in time order").optional(),
      requests: z.array(request).describe("the main agents' model requests, in time order").optional(),
      agentRequests: z.array(agentRequest).describe("the subagents' model requests, in time order").optional(),
      failClasses: strings("the classes of failure, which fails name by index"),
      checkKinds: strings(
        "the kinds of check, which a call's flags name by index; a page without them holds flags 0 to 15 only",
      ).optional(),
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
            z.literal([0, 1]).nullable().describe("1 when it was asked for; null when not known"),
            count("tokens before it"),
            z
              .number()
              .min(0)
              .nullable()
              .describe(
                "what the request that made its summary would cost at API list prices, in US dollars; null when its model has no known price",
              )
              .optional(),
            estimated(),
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
      prSpend: z
        .tuple([
          z.number().min(0).describe("on the pull requests the page does not hold"),
          z.number().min(0).describe("on none"),
          time("from when: the requests before it were not read"),
        ])
        .describe(
          "what the requests prs read for the page's pull requests would cost at API list prices, in US dollars, and from when",
        )
        .optional(),
      releases: z.array(release).describe("the releases"),
      unread: z
        .array(z.enum(UNREAD))
        .describe(
          "what the build did not read, whole: git, so the commits are not known; GitHub, so some of its pull requests and releases are not",
        )
        .optional(),
      plugins: z.record(z.string(), plugin).describe("what each plugin adds, by its name"),
      prices: z
        .object({
          ref: z
            .union([url("the page they come from"), z.array(url("a page they come from")).min(1)])
            .describe("where the prices come from: one page, or one for each provider"),
          rows: z
            .array(
              z.tuple([
                text("a model name's prefix"),
                z.number().min(0).describe("input"),
                z.number().min(0).describe("output"),
                z.number().min(0).describe("cache read"),
                count("past how many tokens of prompt a long prompt's rate applies").optional(),
                z
                  .union([
                    z.number().min(0).describe("of every rate"),
                    z.tuple([
                      z.number().min(0).describe("of input"),
                      z.number().min(0).describe("of output"),
                      z.number().min(0).describe("of cache read"),
                    ]),
                  ])
                  .describe("how many times the rates it is")
                  .optional(),
              ]),
            )
            .describe("list prices of the models used, in US dollars per million tokens"),
        })
        .describe("what costs are estimated from")
        .optional(),
      report: z.literal(1).describe("1 for a session's report").optional(),
      evidence: z.array(section).describe("a report's evidence: its own facts, then what tools say").optional(),
      id: z
        .string()
        .describe(
          "what an export's or report's stored view and markers are kept under: an export's at random, a report's its session's, so that a report built again keeps them",
        )
        .optional(),
      span: z
        .tuple([time("start"), time("end")])
        .describe("an export's or report's range")
        .optional(),
      callIds: z
        .array(
          z.string().regex(/^[\w.-]{0,200}$/, { error: "expected a call's id: up to 200 letters, digits, _, . and -" }),
        )
        .describe("a report's calls' ids, by call: Claude Code's tool_use id, or empty where it gave none")
        .optional(),
      depth: z
        .object({
          args: z.array(z.unknown()).describe("by call, its arguments"),
          answers: z.array(plain().nullable()).describe("by call, its answer"),
        })
        .describe("the calls in depth, of a report and of a page asked to keep them")
        .optional(),
      left: z.array(z.enum(LEFT_OUT)).describe("what an export or report left out").optional(),
      who: z
        .object({
          home: z.string().describe("the home folder").optional(),
          users: z.array(z.string()).describe("the user's names").optional(),
          host: z.string().describe("the machine's name").optional(),
        })
        .describe("whose names a link to the page blanks, as well as secrets and emails; an export has none")
        .optional(),
      init: view.optional(),
    })
    .describe(
      "what a page of the timeline holds: its sessions, calls, commits, pull requests, releases and what plugins add",
    );

  return {
    kind,
    session,
    prompt,
    agentPrompt,
    commit,
    pr,
    release,
    item,
    resource,
    plugin,
    section,
    anchor,
    view,
    pageData,
  };
}

const strict = contract(() => z.string());
const lenient = contract(() => z.string().catch(""));

/** The data, each of its texts that are only shown as `text` gives it. What
 * the page goes by, as ids, addresses and words of its own, stays. */
export function mapTexts(data: PageData, text: (s: string) => string): PageData {
  return contract(() => z.string().overwrite(text)).pageData.parse(data);
}

/** The contract: what the timeline's data holds, as the build writes it. */
export const pageData = strict.pageData;

export type PageData = z.output<typeof pageData>;
export type Kind = z.output<typeof strict.kind>;
export type Session = z.output<typeof strict.session>;
export type Prompt = z.output<typeof strict.prompt>;
export type AgentPrompt = z.output<typeof strict.agentPrompt>;
export type Request = NonNullable<PageData["requests"]>[number];
export type AgentRequest = NonNullable<PageData["agentRequests"]>[number];
export type Commit = z.output<typeof strict.commit>;
export type PullRequest = z.output<typeof strict.pr>;
export type Release = z.output<typeof strict.release>;
export type ResourceItem = z.output<typeof strict.item>;
export type ResourceType = z.output<typeof strict.resource>;
export type PluginData = z.output<typeof strict.plugin>;
export type Section = z.output<typeof strict.section>;
export type Depth = NonNullable<PageData["depth"]>;
export type View = z.output<typeof strict.view>;
export type Anchor = z.output<typeof strict.anchor>;
export type SavedMarker = NonNullable<View["markers"]>[number];
export type Picked = NonNullable<View["pick"]>;
export type LeftOut = (typeof LEFT_OUT)[number];

/** A field's path, as `sessions[3].id`. */
function where(path: readonly PropertyKey[]): string {
  let out = "";
  for (const k of path)
    out +=
      typeof k === "number"
        ? `[${k}]`
        : typeof k === "string" && /^[A-Za-z_$][\w$]*$/.test(k)
          ? (out ? "." : "") + k
          : `[${JSON.stringify(String(k))}]`;
  return out || "the data";
}

type Bad = (path: PropertyKey[], what: string) => void;

/** What the schema cannot say: that each index points inside its list, a
 * fork after the session it came from, the flat lists' groups and ranges,
 * and resource keys unique. */
function crossCheck(d: PageData, bad: Bad): void {
  const into = (path: PropertyKey[], v: number, length: number, of: string, none = false, what = "") => {
    if ((none && v === -1) || (v >= 0 && v < length)) return;
    const range = length ? `0 to ${length - 1}${none ? ", or -1" : ""}` : `${none ? "-1" : "none"}, as it is empty`;
    bad(path, `${what}expected an index into ${of} (${range}), got ${v}`);
  };
  // A flat list's whole groups.
  const groups = (path: PropertyKey[], list: number[], size: number) => {
    if (list.length % size) bad(path, `expected groups of ${size} integers, got ${list.length} integers`);
    return Math.floor(list.length / size);
  };
  const S = d.sessions.length,
    P = d.prompts.length,
    G = d.agents?.length ?? 0,
    R = d.repos.length,
    J = d.projects.length;
  d.sessions.forEach((s, i) => {
    into(["sessions", i, "p"], s.p, J, "projects");
    // The page walks a fork's sessions up to the first: each comes before.
    if (s.f != null && !(s.f >= 0 && s.f < i))
      bad(
        ["sessions", i, "f"],
        i
          ? `expected a session before it (0 to ${i - 1}), got ${s.f}`
          : `expected none, as it is the first, got ${s.f}`,
      );
    // A host forks only its own sessions.
    else if (s.f != null && (d.sessions[s.f].host ?? "claude") !== (s.host ?? "claude"))
      bad(["sessions", i, "f"], `expected a session of its host, ${s.host ?? "claude"}, got ${s.f}`);
  });
  d.prompts.forEach((p, i) => into(["prompts", i, "s"], p.s, S, "sessions"));

  const c = d.calls,
    n = groups(["calls"], c, CALL.size);
  for (let i = 0; i < n; i++) {
    const at = i * CALL.size,
      call = (k: keyof typeof CALL) => ["calls", at + CALL[k]],
      of = (what: string) => `call ${i}'s ${what}: `;
    const start = c[at + CALL.start],
      tenths = c[at + CALL.tenths],
      flags = c[at + CALL.flags];
    // The page holds calls' starts in 32 bits.
    if (Math.abs(start) > CALL_TIME_RANGE)
      bad(call("start"), `${of("start")}expected a time within ${CALL_TIME_RANGE} seconds of t0, got ${start}`);
    if (tenths < 0) bad(call("tenths"), `${of("duration")}expected 0 or more, got ${tenths}`);
    if (
      flags < 0 ||
      flags > (d.checkKinds ? 2047 : 15) ||
      (flags & 960 && !(flags & 32)) ||
      (flags & 768) === 768 ||
      (flags & 32 && ((flags >> 6) & 3) >= (d.checkKinds?.length ?? 0))
    )
      bad(
        call("flags"),
        `${of("flags")}expected 0 to ${d.checkKinds ? 2047 : 15}, a check's kind and result only with 32, ` +
          `failed or unclear, not both, got ${flags}`,
      );
    into(call("kind"), c[at + CALL.kind], d.kinds.length, "kinds", false, of("kind"));
    into(call("session"), c[at + CALL.session], S, "sessions", false, of("session"));
    into(call("tool"), c[at + CALL.tool], d.tools.length, "tools", false, of("tool"));
    into(call("detail"), c[at + CALL.detail], d.details.length, "details", false, of("detail"));
    into(call("prompt"), c[at + CALL.prompt], P, "prompts", true, of("prompt"));
  }

  d.agents?.forEach(([s, start], g) => {
    into(["agents", g, 0], s, S, "sessions");
    into(["agents", g, 1], start, n, "calls", true);
  });
  if (d.callAgents) {
    if (d.callAgents.length !== n) bad(["callAgents"], `expected one per call, ${n}, got ${d.callAgents.length}`);
    d.callAgents.forEach((a, i) => {
      if (a > G) bad(["callAgents", i], `expected 0 for the main agent, or up to ${G} for the agents, got ${a}`);
    });
  }
  if (d.touches)
    for (let j = 0, m = groups(["touches"], d.touches, 3); j < m; j++) {
      const at = j * 3,
        of = (what: string) => `touch ${j}'s ${what}: `;
      into(["touches", at], d.touches[at], n, "calls", false, of("call"));
      into(["touches", at + 1], d.touches[at + 1], d.details.length, "details", false, of("file"));
      if (d.touches[at + 2] > 2) bad(["touches", at + 2], `${of("touch")}expected 0, 1 or 2, got ${d.touches[at + 2]}`);
    }
  d.agentPrompts?.forEach((p, i) => into(["agentPrompts", i, "g"], p.g, G, "agents"));
  d.requests?.forEach((r, i) => {
    into(["requests", i, 1], r[1], S, "sessions");
    into(["requests", i, 2], r[2], P, "prompts", true);
  });
  d.agentRequests?.forEach((r, i) => {
    into(["agentRequests", i, 1], r[1], G, "agents");
    into(["agentRequests", i, 2], r[2], d.agentPrompts?.length ?? 0, "agentPrompts", true);
    into(["agentRequests", i, 8], r[8], P, "prompts", true);
  });

  const f = d.fails;
  for (let j = 0, m = groups(["fails"], f, 4); j < m; j++) {
    const at = j * 4,
      of = (what: string) => `failure ${j}'s ${what}: `;
    into(["fails", at], f[at], n, "calls", false, of("call"));
    into(["fails", at + 1], f[at + 1], d.failClasses.length, "failClasses", false, of("class"));
    into(["fails", at + 2], f[at + 2], d.failPats.length, "failPats", false, of("pattern"));
    into(["fails", at + 3], f[at + 3], d.failMsgs.length, "failMsgs", false, of("message"));
  }
  d.compactions?.forEach((e, i) => into(["compactions", i, 1], e[1], S, "sessions"));
  d.apiErrors?.forEach((e, i) => into(["apiErrors", i, 1], e[1], S, "sessions"));

  if (d.repoProjects.length !== R)
    bad(["repoProjects"], `expected one list per repository, ${R}, got ${d.repoProjects.length}`);
  d.repoProjects.forEach((ps, i) => ps.forEach((p, j) => into(["repoProjects", i, j], p, J, "projects")));
  d.commits.forEach((k, i) => {
    into(["commits", i, 1], k[1], R, "repos");
    into(["commits", i, 4], k[4], S, "sessions", true);
    into(["commits", i, 5], k[5], P, "prompts", true);
  });
  d.prs.forEach((p, i) => {
    into(["prs", i, "s"], p.s, S, "sessions", true);
    into(["prs", i, "k"], p.k, P, "prompts", true);
    p.ws?.forEach((s, j) => into(["prs", i, "ws", j], s, S, "sessions"));
  });

  // Plugins: their kinds' calls, and their resources, whose keys are each
  // one plugin's.
  const owner = new Map<string, [plugin: string, at: number]>(),
    types: ResourceType[] = [];
  for (const [name, p] of Object.entries(d.plugins)) {
    p.kinds.forEach((k, j) =>
      k.calls.forEach((i, m) => into(["plugins", name, "kinds", j, "calls", m], i, n, "calls")),
    );
    p.resources.forEach((t, j) => {
      const at = ["plugins", name, "resources", j],
        first = owner.get(t.key);
      if (first)
        bad(
          [...at, "key"],
          first[0] === name
            ? `expected a key of its own, repeated in this plugin: resources[${first[1]}] has it too`
            : `expected a key of its own, which ${JSON.stringify(first[0])} has too`,
        );
      else owner.set(t.key, [name, j]);
      t.items.forEach((it, m) => into([...at, "items", m, "p"], it.p, J, "projects"));
      for (let k = 0, m = groups([...at, "calls"], t.calls, 3); k < m; k++) {
        const of = (what: string) => `tie ${k}'s ${what}: `;
        into([...at, "calls", k * 3], t.calls[k * 3], n, "calls", false, of("call"));
        into([...at, "calls", k * 3 + 1], t.calls[k * 3 + 1], t.items.length, "items", false, of("item"));
        into([...at, "calls", k * 3 + 2], t.calls[k * 3 + 2], t.how.length, "how", false, of("how"));
      }
      types.push(t);
    });
  }

  if (d.callIds && d.callIds.length !== n) bad(["callIds"], `expected one per call, ${n}, got ${d.callIds.length}`);
  if (d.depth) {
    if (d.depth.args.length !== n) bad(["depth", "args"], `expected one per call, ${n}, got ${d.depth.args.length}`);
    if (d.depth.answers.length !== n)
      bad(["depth", "answers"], `expected one per call, ${n}, got ${d.depth.answers.length}`);
  }

  // An export's view: the turn and the thing it has picked.
  if (d.init?.sel != null) into(["init", "sel"], d.init.sel, P, "prompts", true);
  const q = d.init?.pick;
  if (q?.k === "item") {
    if (q.rt == null || q.rt >= types.length)
      bad(["init", "pick", "rt"], `expected an index into the plugins' resources (${types.length}), got ${q.rt}`);
    else into(["init", "pick", "i"], q.i, types[q.rt].items.length, "its resource's items");
  } else if (q) {
    const lists = {
      session: [S, "sessions"],
      call: [n, "calls"],
      aprompt: [d.agentPrompts?.length ?? 0, "agentPrompts"],
      commit: [d.commits.length, "commits"],
      pr: [d.prs.length, "prs"],
      release: [d.releases.length, "releases"],
    } as const;
    const [length, of] = lists[q.k];
    into(["init", "pick", "i"], q.i, length, of);
  }
}

/** What is said of the data: the first `most` lines, each a field's path and
 * what was expected, and how many more there are. */
function said(most: number) {
  const lines: string[] = [];
  let all = 0;
  return {
    add: ((path, what) => {
      if (all++ < most) lines.push(`${where(path)}: ${what}`);
    }) as Bad,
    lines: () => (all > most ? [...lines, `and ${all - most} more`] : all ? lines : undefined),
  };
}

/** The data in `given` as the contract reads it, or what in it breaks the
 * contract. Read strictly, or else leniently: then `warnings` names the text
 * that was not a string and reads as empty in `data`. `data` holds only the
 * fields the contract names. */
export function readData(
  given: unknown,
  most = 5,
):
  | { data: PageData; warnings?: string[]; problems?: undefined }
  | { data?: undefined; warnings?: undefined; problems: string[] } {
  const problems = said(most),
    warnings = said(most);
  const strictly = strict.pageData.safeParse(given);
  let data = strictly.data;
  if (!strictly.success) {
    // The lenient reading differs only in the text it takes: what it finds
    // is what the strict one found but the text.
    const leniently = lenient.pageData.safeParse(given);
    if (leniently.success) {
      for (const issue of strictly.error.issues) warnings.add(issue.path, issue.message);
      data = leniently.data as PageData;
    } else for (const issue of leniently.error.issues) problems.add(issue.path, issue.message);
  }
  if (data) crossCheck(data, problems.add);
  const bad = problems.lines();
  if (bad) return { problems: bad };
  const text = warnings.lines();
  return text ? { data: data!, warnings: text } : { data: data! };
}
