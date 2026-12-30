// Pharo: the calls to Pharo's tools as a kind of their own, and the images
// those calls made and ran as resources.
//
// A plugin is a module of this folder, named in config.json's `plugins`. The
// build reads these exports from it, each optional but NAME and LABEL:
//
// - NAME, LABEL: its key in the page's data, and how the page names it.
// - KINDS, kindOf(name): the kinds it gives calls, [{n, c}] with a colour
//   token, and the index of the one a tool takes, or null.
// - serverLabel(server): what an MCP server reads as in tool labels, or null.
// - toolOf(name, arguments): the tool a call is of, by one name, whatever
//   name its host gives the server and whichever tool passed it on, or null.
// - FAIL_PATTERNS: {failure class: pattern} added to the base's rules for
//   that class; FAIL_SUBS: [[pattern, replacement]] that a failure's pattern
//   goes through after the base's, and its message before its class is read.
//   FAIL_CLASS_SUBS applies after FAIL_SUBS to the class alone. Patterns are
//   strings read as lib/text.ts's Pattern reads them.
// - failReason(name, text): why a call failed, where the first line of its
//   answer does not say it, or null.
// - SKIP_DIRS: folders not searched for repositories.
// - callDetail(name, arguments): the detail a call shows, what it acts on,
//   or null to leave it to the base's rule.
// - callFields(name, arguments): what it keeps of a call as the transcripts
//   are read, or null for a call it has nothing to do with.
// - checkOf(name, arguments): the kind of check a call of its tools is
//   (test, build, lint or types), or null; checkPassed(name, arguments,
//   text): how such a check ended, read from its answer, or null where the
//   answer does not say; editsCode(name, arguments): whether it changes code
//   that no file holds, as an image's.
// - resources(calls, t0): its resource types (see the note on the timeline's
//   data), from the calls it kept fields of, in order: each {i, t, end, name,
//   ok, project, cwd, fields}.
// - now(): its resources as they are now, for the live page, or null;
//   resourceOf(name, arguments): the one a call of its tools names.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { log } from "../lib/log.ts";
import { Pattern, brief, cut, isDict, jsonOr, length, or, show, truthy } from "../lib/text.ts";
import type { Kind, PluginCall, ResourceItem, ResourcesNow, ResourceType } from "../lib/types.ts";

/** The tool asked, the image it names, and whether it stops all. */
export interface PharoFields {
  tool: string;
  image: string | null;
  all: boolean;
}

export const NAME = "pharo";
export const LABEL = "Pharo";
export const KINDS: Kind[] = [{ n: "Pharo", c: "k0" }];

export const kindOf = (name: string) => (name.toLowerCase().includes("pharo") ? 0 : null);

/** A call to a Pharo tool: its server, the tool's own name, and the
 * arguments that tool is given. */
interface Asked {
  server: string;
  tool: string;
  input: unknown;
}

/** What a call asks of the Pharo tools; null for a call of others'. Two
 * tools pass a call on to the one they name: tool_call, by its `name`; and
 * image_call, to the image it names, by its `tool`. Without `arguments`,
 * image_call calls nothing: it tells what the tool takes. */
function askedOf(name: string, inp: unknown): Asked | null {
  if (!name.toLowerCase().includes("pharo")) return null;
  const parts = name.split("__"),
    tool = parts.pop()!,
    server = parts.join("__");
  if (isDict(inp)) {
    const { arguments: args, image } = inp;
    // PLexus also takes the object of arguments written as JSON text.
    const given = tool === "image_call" && typeof args === "string" ? jsonOr(args) : args;
    const to = tool === "tool_call" ? inp.name : tool === "image_call" && isDict(given) ? inp.tool : null;
    if (typeof to === "string" && to)
      return { server, tool: to, input: { ...(isDict(given) && given), ...(truthy(image) && { image }) } };
  }
  return { server, tool, input: inp };
}
const ownName = (name: string, inp: unknown) => askedOf(name, inp)?.tool ?? "";

// The pharo-agent plugin's server: `pharo` where the host names a plugin's
// server by its own name, as Codex does, or where a project's settings name
// it; Claude Code puts the plugin's name before it.
const SERVER = "mcp__pharo",
  SERVERS: ReadonlySet<string> = new Set([SERVER, "mcp__plugin_pharo-agent_pharo"]);

/** A Pharo tool has one name on that server, whichever name the host gives
 * the server and whichever tool passes the call on. Another server's stays
 * under its own: its tools may do something else. */
export function toolOf(name: string, inp: unknown): string | null {
  const asked = name.startsWith("mcp__") ? askedOf(name, inp) : null;
  return asked && `${SERVERS.has(asked.server) ? SERVER : asked.server}__${asked.tool}`;
}

/** Running tests is a test; critiquing code is a lint. */
export const checkOf = (name: string, inp: unknown) =>
  (({ test_run: "test", critique_run: "lint" }) as const)[ownName(name, inp) as "test_run"] ?? null;

/** How a test run or a critique ended, from the opening of its answer,
 * its first line, which says so even where the call did not fail: "Ran 3
 * tests (2 passed). 1 failure.", "7 critique hits in Shop". */
export function checkPassed(name: string, inp: unknown, text: string): boolean | null {
  const own = ownName(name, inp),
    t = text;
  if (own === "test_run") {
    const m = /^Ran (\d+) tests? \((\d+) passed\)\./.exec(t);
    if (!m) return null;
    const rest = t.slice(m[0].length);
    if (/^\s*\d+ (?:failures?|errors?)\b/.test(rest) || /\bTimed out after\b/.test(rest)) return false;
    return Number(m[1]) > 0 ? true : null;
  }
  // "No critique hits in …" passed; from an offset, or of a scope naming
  // nothing, it does not say.
  if (own === "critique_run")
    return t.startsWith("No critique hits in ")
      ? true
      : /^(?:(?:First )?\d+ critique hits? in |Critique hits \d+ to \d+ in |Critique hit \d+ in )/.test(t)
        ? false
        : null;
  return null;
}

/** The tools that change an image's code: a method's or a class's, made,
 * changed, removed or restored; a change of its history applied, reverted
 * or restored; and changes discarded or replaced by the files. */
const CHANGES =
  /^(?:(?:method|class|trait|package|protocol)_(?:\w+_)?(?:compile|create|update|remove|rewrite|restore|add|rename|move|delete)|history_(?:entry_apply|entry_revert|lost_change_restore)|repository_(?:change_discard|reload))$/;
export const editsCode = (name: string, inp: unknown) => CHANGES.test(ownName(name, inp));

/** Every Pharo server reads `pharo`, whichever plugin or project names it. */
export const serverLabel = (server: string) => (server.includes("pharo") ? "pharo" : null);

export const FAIL_PATTERNS: Record<string, string> = {
  compilation: String.raw`OCCompilationError|OCCodeError|SyntaxErrorNotification|undeclared variable|\bDid not compile \S`,
  unreachable: String.raw`no image is running`,
  // A name suggested for one that does not exist is no error that was raised.
  // A method's class reads `<Class>` here, after FAIL_SUBS.
  exception:
    String.raw`(?<!\bDid you mean: .*)\b(?:MessageNotUnderstood|ZeroDivide|SubscriptOutOfBounds|KeyNotFound|NotFound|` +
    String.raw`AssertionFailure|PrimitiveFailed|SubclassResponsibility|UndefinedObject|NonBooleanReceiver|` +
    String.raw`Error class)\b|doesNotUnderstand|did not understand|(?<!\bDid you mean: .*)[\w>]>>\w`,
  domain: String.raw`\bno image\b`,
};
// These names distinguish failure patterns. For the class, only the
// exception matters, even when a selector or receiver is named timeout.
export const FAIL_CLASS_SUBS: [string, string][] = [
  [String.raw`(?<=\bMessageNotUnderstood\)?: )[^·]*?>>\s*\S+`, ""],
  [String.raw`(?<=\(KeyNotFound\): key <key> not found in )\S+`, ""],
];

// A method's class, in `Class>>selector`, varies like a name. So do the class,
// method or package that is not there, the class compiled into, the name not
// declared, the key not found, the image called and the method that a critique
// blocks, with what the tool suggests of each: as far as the next reason of a
// message, after a `·`. A long name leaves no room for the words after it: a
// reason cut in them has the pattern of the whole one. A call for several
// targets that says why they failed has the pattern of a call for one.
export const FAIL_SUBS: [string, string][] = [
  [String.raw`^[A-Z][a-z]+ N of N \w+\. N failed\. · `, ""],
  [String.raw`(?<=[ (])[A-Z][A-Za-z0-9]+(?: class)?(?=>>)`, "<Class>"],
  [String.raw`(?<=\bClass )[A-Z]\w*(?: class)?( does not exist\.)(?:(?! · ).)*`, String.raw`<Class>\1`],
  [String.raw`(?<=\bMethod <Class>>>)\S+( does not exist\.)(?:(?! · ).)*`, String.raw`<selector>\1`],
  [String.raw`(?<=\bPackage )\S+( does not exist\.)(?:(?! · ).)*`, String.raw`<Package>\1`],
  [String.raw`^Image \S+(?= (?:did not answer|closed the connection|stopped|quit|is not running)\b)`, "Image <image>"],
  // Keep the missing selector. A suggestion such as onTimeout: is no cause.
  [String.raw`(?<=\bMessageNotUnderstood\b[^·]+) Did you mean: (?:(?! · ).)*`, ""],
  [String.raw`(?<=\(KeyNotFound\): key )(?:(?! not found in ).)+(?= not found in )`, "<key>"],
  [String.raw`(?<=\bCompilation )of <Class>>>\S* (?=failed with following errors:)`, ""],
  [
    String.raw`- OCUndeclaredVariableNotice\([^:]*:Undeclared variable named (?:(?! · ).)+`,
    "Undeclared variable: <name>",
  ],
  [String.raw`(?<=\bUndeclared variable named )\S+ in \S+`, "<name>"],
  [String.raw`(?<=\bwould read undeclared variables: )(?:(?! · ).)+`, "<names>"],
  [String.raw`(?<=\bUnable to compile method on )[A-Z]\w*(?: class)?(?=:)`, "<Class>"],
  [String.raw`(?<=\bUnable to compile method on <Class>: )Undec[a-z ]*…`, "Undeclared variable: <name>"],
  [String.raw`(?<=\bUndeclared variable: )(?:(?! · ).)+`, "<name>"],
  [
    String.raw`(?<=\bDid not compile <Class>>>)\S+, because (?:a critique blocks|N critiques block) (compiling it)(?:(?! · ).)*`,
    String.raw`<selector>, because critiques block \1`,
  ],
  [
    String.raw`(?<=\bDid not compile <Class>>>)(?!<selector>)[^\s…]+(?: (?:(?! · ).)*)?…`,
    "<selector>, because critiques block compiling it",
  ],
];

// A call given several targets answers one line, `Compiled 0 of 3 methods. 3
// failed.`, then a paragraph for each target, as a call for it alone answers.
const BATCH = /^[A-Z][a-z]+ (\d+) of (\d+) \w+\. (\d+) failed\.[ \t]*(?:\n|$)/;
// How a paragraph that tells a failure opens: another may be what the call
// did, or lines of a source after an empty one. And the kinds of reasons, of
// which one is told once.
const REFUSED = new RegExp(
  [
    String.raw`^Unable to .+?:(?: \S|$)`,
    String.raw`^Did not .+?, because `,
    String.raw`^The source (?:is|holds|begins) `,
    String.raw`^The change history records no `,
    String.raw`^[A-Z][a-z]+ \S+(?: class)? (?:does not exist|already exists)\b`,
    String.raw`^\S+(?: class)? (?:already names|names the class side|is the class side of) `,
  ].join("|"),
);
const REASONS = [
  /^[A-Z][a-z]+ \S+(?: class)? does not exist\./,
  /^Unable to .*: Undeclared variable: \S/,
  /^Did not .*, because (?:a critique blocks|\d+ critiques block) compiling it:/,
];
// What a host writes where it cut an answer, as `… [90 characters truncated] …`.
const CUT = /(?:…|\.{3}) ?\[?(?:\d+ \w+ )?truncated\b.*/;
/** How many reasons a message shows, and how much it has room for of them
 * and of what it says of the others, after its first line. */
const REASONS_MAX = 2,
  REASONS_ROOM = 240;

/** Why each target of a call failed, from the paragraphs under its first
 * line: the kinds of reasons, one of each, and how many targets it reads
 * none for, as where the answer is cut short. Null for a call of one target,
 * whose first line says why, and for an answer with no paragraph that does. */
export function failReason(name: string, text: string): string | null {
  const head = name.toLowerCase().includes("pharo") ? BATCH.exec(text.replaceAll("\r\n", "\n")) : null;
  if (!head) return null;
  const failed = Number(head[3]);
  const [, ...told] = text.replaceAll("\r\n", "\n").split(/\n[ \t]*\n\s*/);
  const kinds = new Map<unknown, string>();
  let known = 0;
  for (const paragraph of told) {
    if (known === failed) break;
    const [line, second] = paragraph.split("\n", 2).map((line) => line.trim());
    const first = line.replace(CUT, "…");
    const kind = REASONS.find((r) => r.test(first));
    // Of a line that was cut, what is left tells a reason of a known kind only.
    if (!kind && (first !== line || !REFUSED.test(first))) continue;
    known++;
    const sentence = first.replace(/\. .*$/s, first.includes(" does not exist. ") ? "." : "");
    const why = first.endsWith(":") && second ? `${first} ${second}` : sentence;
    if (!kinds.has(kind ?? sentence)) kinds.set(kind ?? sentence, why);
  }
  if (!known) return null;
  const count = (n: number, what: string) => `${n} ${n === 1 ? what : `${what}s`}`;
  const shown = [...kinds.values()].slice(0, REASONS_MAX),
    rest: string[] = [];
  if (kinds.size > shown.length) rest.push(count(kinds.size - shown.length, "other reason"));
  if (known < failed) rest.push(`${count(failed - known, "reason")} not known`);
  const room = Math.floor((REASONS_ROOM - rest.join(" · ").length) / shown.length) - 3;
  return [...shown.map((why) => brief(why, room)), ...rest].join(" · ");
}
export const SKIP_DIRS = ["pharo-local", "images"];

const HOME = os.homedir();
const LIFECYCLE: Record<string, string> = {
  image_create: "create",
  image_add: "create",
  image_start: "start",
  image_stop: "stop",
  image_delete: "delete",
};

/** Names joined to fit the width, the rest counted: `A, B +3`. */
export function listing(items: unknown, width = 60): string {
  const all = (Array.isArray(items) ? items : [items]).filter(truthy).map(show);
  let out = "";
  for (const [k, item] of all.entries()) {
    const more = k ? ` +${all.length - k}` : "";
    if (out && length(out) + 2 + length(item) + length(` +${all.length - k - 1}`) > width) return out + more;
    out = out ? `${out}, ${item}` : cut(item, width);
  }
  return cut(out, width);
}

const METHOD_HEAD = new Pattern(String.raw`\s*[A-Z]\w*(?:\s+class)?\s*>>\s*`);
const KEYWORD = new Pattern(String.raw`\s*([A-Za-z_]\w*:)\s*[A-Za-z_]\w*`);
const BINARY = new Pattern(String.raw`\s*([-+*/\\<>=~@%|&?,]+)\s*[A-Za-z_]\w*`);
const UNARY = new Pattern(String.raw`\s*([A-Za-z_]\w*)`);

/** A method's selector, from its source's pattern: `at:put:`, `+`, `size`. */
export function selectorOf(source: unknown): string {
  if (typeof source !== "string") return "";
  const head = METHOD_HEAD.match(source);
  let s = head ? source.slice(head[0].length) : source;
  const keywords: string[] = [];
  for (let m; (m = KEYWORD.match(s));) {
    keywords.push(m[1]);
    s = s.slice(m[0].length);
  }
  if (keywords.length) return keywords.join("");
  const m = BINARY.match(s) || UNARY.match(s);
  return m ? m[1] : "";
}

const TEMPS = new Pattern(String.raw`\s*(?:\|[^|]*\||"[^"]*")\s*`);

/** The code past the temporaries and comments it starts with. */
function statements(given: unknown): string {
  if (typeof given !== "string") return "";
  let code = given;
  for (let m; (m = TEMPS.match(code)) && m[0].length;) code = code.slice(m[0].length);
  return code;
}

/** `Class>>selector` for each, or the bare selectors without a class. */
function methods(cls: unknown, side: unknown, selectors: unknown[]): unknown[] {
  const owner = truthy(cls) && side === "class" ? `${show(cls)} class` : cls;
  return selectors.filter(truthy).map((s) => (truthy(owner) ? `${show(owner)}>>${show(s)}` : s));
}

/** What a scope argument names: its first value that is a name or names. */
function scoped(scope: unknown): unknown {
  if (isDict(scope))
    return Object.values(scope).find((v) => truthy(v) && (typeof v === "string" || Array.isArray(v))) ?? [];
  return typeof scope === "string" || Array.isArray(scope) ? scope : [];
}

const asList = (v: unknown): unknown[] => (Array.isArray(v) ? v : [v]);
const orNull = (s: string) => (truthy(s) ? s : null);

/** What a Pharo call acts on: `Class>>selector`, the tests it ran, the image
 * it started, its code's statements. null for the base's rule. */
export function callDetail(name: string, given: unknown): string | null {
  const { tool, input: inp } = askedOf(name, given) ?? {};
  if (!tool || !isDict(inp)) return null;
  const cls = or(inp.class, inp.className);
  const side = inp.side;
  if (tool === "evaluate" || tool === "image_evaluate") return brief(statements(or(inp.code, inp.expression)));
  if (tool === "method_compile") return listing(methods(cls, side, asList(inp.source).map(selectorOf)));
  if (tool === "method_get" || tool === "method_remove") {
    return orNull(listing(methods(cls, side, asList(or(inp.selector, inp.selectors)))));
  }
  if (tool === "test_run") return orNull(listing(or(inp.methods, inp.classes, inp.packages, [])));
  if (tool === "critique_run") return orNull(listing(or(inp.classes, scoped(inp.scope))));
  if (tool.startsWith("image_")) return orNull(listing(or(inp.image, inp.name, inp.id, inp.template, [])));
  if (tool.startsWith("repository_")) return orNull(listing(or(inp.repository, [])));
  if (tool.startsWith("class_")) return orNull(listing(or(inp.name, inp.classes, inp.query, [])));
  if (tool.startsWith("method_")) {
    const given = or(inp.selector, inp.filter, inp.query, inp.name, inp.protocol);
    return orNull(listing(or(given, scoped(inp.scope))));
  }
  return null;
}

/** Keep the tool that took the call, even when another passed it on. */
export function callFields(name: string, given: unknown): PharoFields | null {
  const { tool, input: inp } = askedOf(name, given) ?? {};
  if (!tool || !isDict(inp)) return null;
  let v = inp.image;
  if (!truthy(v) && tool.startsWith("image_")) v = or(inp.name, inp.id);
  return { tool, image: typeof v === "string" && v ? v : null, all: truthy(inp.all) };
}

const defaults = new Map<string, string | null>();

/** The image a Pharo call naming none goes to: the default the pharo-agent
 * plugin's settings name in the session's folder or one above it. */
function defaultImage(cwd: string): string | null {
  if (!defaults.has(cwd)) {
    let found: unknown = null;
    for (let d = cwd; d && d.startsWith(HOME) && d !== HOME; d = path.dirname(d)) {
      const file = path.join(d, ".pharo-agent", "config.json");
      if (fs.existsSync(file)) {
        try {
          const cfg = JSON.parse(fs.readFileSync(file, "utf8"));
          if (isDict(cfg)) found = cfg.defaultImage ?? null;
        } catch {
          // unreadable: none
        }
        break;
      }
    }
    defaults.set(cwd, typeof found === "string" && found ? found : null);
  }
  return defaults.get(cwd) ?? null;
}

/** An image's event: when, what (create, start, call, stop, delete), and
 * when it ended. */
type Event = [t: number, what: string, end: number];
/** An image's item: its name and project, and when it was created, deleted,
 * ran and last seen, none until its events say. */
type Image = ResourceItem;

const isCall = (t: string) => !t.startsWith("image_") || t === "image_evaluate";
const groupOf = <K, V>(map: Map<K, V[]>, key: K): V[] => {
  if (!map.has(key)) map.set(key, []);
  return map.get(key)!;
};
const byTime = (a: [number, ...unknown[]], b: [number, ...unknown[]]) => a[0] - b[0];
const byAll = (a: Event, b: Event) => a[0] - b[0] || (a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0) || a[2] - b[2];

/** The images, from their lifecycle calls and the calls they took. A call is
 * tied to the image it names (how 0); through the pharo-agent plugin, naming
 * none, to the project's default image (1); else to the project's one image
 * up then (2). */
export function resources(calls: PluginCall<PharoFields>[], t0: number): ResourceType[] {
  const images: Image[] = [],
    iidx = new Map<string, number>(),
    tied: [call: number, image: number, how: number][] = [];
  // By image index, or by project for a stop of every image ("all <p>").
  const events = new Map<number | string, Event[]>();
  const unnamed: [start: number, end: number, project: number, call: number][] = []; // calls naming no image
  for (const c of calls) {
    const f = c.fields,
      t = f.tool;
    let name = f.image,
      how = 0;
    if (!name && c.name.startsWith("mcp__plugin_pharo-agent_") && !t.startsWith("image_")) {
      name = defaultImage(c.cwd);
      how = 1;
    }
    let img = -1;
    if (name) {
      const key = `${c.project}\0${name}`;
      if (!iidx.has(key)) {
        iidx.set(key, images.length);
        images.push({ n: name, p: c.project, c: null, d: null, r: [], l: null });
      }
      img = iidx.get(key)!;
      tied.push([c.i, img, how]);
    }
    if (Object.hasOwn(LIFECYCLE, t)) {
      if (c.ok) {
        if (f.image) groupOf(events, img).push([c.t, LIFECYCLE[t], c.end]);
        else if (t === "image_stop" && f.all) groupOf(events, `all ${c.project}`).push([c.t, "stop", c.end]);
      }
    } else if (img >= 0 && isCall(t)) {
      // Listing an image says nothing of whether it runs.
      groupOf(events, img).push([c.t, "call", c.end]);
    } else if (isCall(t)) {
      unnamed.push([c.t, c.end, c.project, c.i]);
    }
  }

  // A call that names no image goes to its project's one image up then
  // (created, started or called, and neither stopped nor deleted since, nor
  // idle for half a day), if only one.
  // By project: [time, what, the image or "all <p>", or a call naming none's [end, call]].
  const stream = new Map<number, [t: number, what: string, x: number | string | [end: number, call: number]][]>();
  for (const [key, evs] of events) {
    const all = typeof key === "string";
    const project = all ? Number(key.slice(4)) : images[key].p;
    groupOf(stream, project).push(...evs.map(([t, what]): [number, string, number | string] => [t, what, key]));
  }
  for (const [t, end, project, i] of unnamed) groupOf(stream, project).push([t, "unnamed", [end, i]]);
  let inferred = 0,
    noneUp = 0,
    severalUp = 0;
  for (const evs of stream.values()) {
    const up = new Map<number, number>();
    for (const [t, what, x] of [...evs].sort(byTime)) {
      if (what === "unnamed") {
        const live = [...up].filter(([, seen]) => t - seen <= 12 * 3600).map(([img]) => img);
        if (live.length === 1) {
          const [img] = live,
            [end, i] = x as [number, number];
          tied.push([i, img, 2]);
          groupOf(events, img).push([t, "call", end]);
          up.set(img, t);
          inferred++;
        } else {
          noneUp += Number(live.length === 0);
          severalUp += Number(live.length > 1);
        }
      } else if (typeof x === "string") {
        up.clear(); // every image of the project stopped
      } else if (what === "stop" || what === "delete") {
        up.delete(x as number);
      } else {
        up.set(x as number, t);
      }
    }
  }
  const n = (x: number) => x.toLocaleString("en-US");
  log(
    `images: ${n(inferred)} of ${n(unnamed.length)} Pharo calls naming no image given to the one image up ` +
      `(${n(noneUp)} with none up, ${n(severalUp)} with several)`,
  );

  // When each image ran: from a create, start or call to a stop or delete.
  for (const [i, im] of images.entries()) {
    const own = events.get(i) ?? [];
    if (!own.length) continue;
    const first = own.reduce((m, e) => (e[0] < m ? e[0] : m), Infinity);
    const evs = [...own, ...(events.get(`all ${im.p}`) ?? []).filter((e) => e[0] >= first)].sort(byAll);
    const runs: Image["r"] = [];
    let start: number | null = null,
      last: number | null = null,
      created: number | null = null,
      deleted: number | null = null;
    for (const [t, what, end] of evs) {
      if ((what === "create" || what === "start" || what === "call") && start === null) start = t;
      if (what === "create" && created === null) created = t;
      if ((what === "stop" || what === "delete") && start !== null) {
        runs.push([Math.trunc(start - t0), Math.trunc(end - t0)]);
        start = null;
      }
      if (what === "delete") deleted = end;
      last = Math.max(last || end, end);
    }
    // Each event sets last, and an image here has some.
    if (start !== null) runs.push([Math.trunc(start - t0), Math.trunc(last! - t0), 1]);
    Object.assign(im, {
      c: Math.trunc((created || first) - t0),
      d: deleted ? Math.trunc(deleted - t0) : null,
      r: runs,
      l: Math.trunc(last! - t0),
    });
  }

  tied.sort((a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2]);
  return [
    {
      key: "images",
      name: "Pharo images",
      one: "image",
      many: "images",
      how: ["", "the project's default", "the one running"],
      items: images,
      calls: tied.flat(),
    },
  ];
}

/** The images PLexus keeps, as they are now: whether each runs, and the
 * sessions that used it. PLexus knows them before the transcripts tell: a
 * call that runs, an image started. Null without PLexus's package. */
export async function now(): Promise<ResourcesNow | null> {
  let plexus;
  try {
    plexus = await import("@evref-bl/plexus");
  } catch {
    return null;
  }
  return imagesNow(await new plexus.Images({ home: plexus.plexusHome() }).list());
}

/** The image a Pharo call names; null for the default one. */
export const resourceOf = (name: string, inp: unknown): string | null | undefined =>
  name.toLowerCase().includes("pharo") ? (callFields(name, inp)?.image ?? null) : undefined;

/** What one of its resources is called. */
export const RESOURCES = { images: "Pharo image" };

/** An image, as far as `now` reads what PLexus lists of it. */
interface ListedImage {
  name: string;
  running: boolean;
  sessions?: {
    id: string;
    calls?: { tool: string; started: string; ended?: string; failed?: true; cancelled?: true; running?: true }[];
  }[];
}

/** What PLexus lists of its images, as the pages served take it. */
export function imagesNow(images: ListedImage[]): ResourcesNow {
  return {
    images: images.map((image) => ({
      // Its folder is the project's scope, which holds no dash, then the name calls give.
      name: image.name.slice(image.name.indexOf("-") + 1),
      key: image.name,
      running: image.running,
      sessions: (image.sessions ?? []).map((s) => s.id),
      calls: (image.sessions ?? []).flatMap((s) =>
        (s.calls ?? []).map((c) => ({
          session: s.id,
          tool: c.tool,
          t: Date.parse(c.started) / 1000,
          ...(c.ended !== undefined && { end: Date.parse(c.ended) / 1000, ok: !c.failed && !c.cancelled }),
          running: c.running === true,
        })),
      ),
    })),
  };
}
