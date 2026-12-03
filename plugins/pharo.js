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
// - FAIL_PATTERNS: {failure class: pattern} added to the base's rules for
//   that class; FAIL_SUBS: [[pattern, replacement]] that a failure's pattern
//   goes through after the base's. Patterns are strings read as
//   lib/text.js's Pattern reads them.
// - SKIP_DIRS: folders not searched for repositories.
// - callDetail(name, arguments): the detail a call shows, what it acts on,
//   or null to leave it to the base's rule.
// - callFields(name, arguments): what it keeps of a call as the transcripts
//   are read, or null for a call it has nothing to do with.
// - resources(calls, t0): its resource types (see the note on the timeline's
//   data), from the calls it kept fields of, in order: each {i, t, end, name,
//   ok, project, cwd, fields}.
// - evidence({cwd, start, end, resources}): for a session's report, what it
//   finds on the machine about the session, which ran in `cwd` from `start`
//   to `end` (seconds since the epoch) and used the resources it made:
//   sections, each {title, facts: [[label, value]]} or {title, text} for a
//   log, which a report keeps only when its logs are.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Pattern, cut, isDict, length, or, show, splitLines, strip, truthy } from "../lib/text.js";

export const NAME = "pharo";
export const LABEL = "Pharo";
export const KINDS = [{ n: "Pharo", c: "k0" }];

export const kindOf = (name) => (name.toLowerCase().includes("pharo") ? 0 : null);

/** Every Pharo server reads `pharo`, whichever plugin or project names it. */
export const serverLabel = (server) => (server.includes("pharo") ? "pharo" : null);

export const FAIL_PATTERNS = {
  compilation: String.raw`OCCompilationError|OCCodeError|SyntaxErrorNotification|undeclared variable`,
  unreachable: String.raw`no image is running`,
  exception: String.raw`\b(?:MessageNotUnderstood|ZeroDivide|SubscriptOutOfBounds|KeyNotFound|NotFound|` +
    String.raw`AssertionFailure|PrimitiveFailed|SubclassResponsibility|UndefinedObject|NonBooleanReceiver|` +
    String.raw`Error class)\b|doesNotUnderstand|did not understand|\w>>\w`,
  domain: String.raw`\bno image\b`,
};
// A method's class, in `Class>>selector`, varies like a name.
export const FAIL_SUBS = [[String.raw`(?<=[ (])[A-Z][A-Za-z0-9]+(?=>>)`, "<Class>"]];
export const SKIP_DIRS = ["pharo-local", "images"];

const HOME = os.homedir();
const LIFECYCLE = { image_create: "create", image_add: "create", image_start: "start", image_stop: "stop",
  image_delete: "delete" };

/** Names joined to fit the width, the rest counted: `A, B +3`. */
export function listing(items, width = 60) {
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
export function selectorOf(source) {
  if (typeof source !== "string") return "";
  const head = METHOD_HEAD.match(source);
  let s = head ? source.slice(head[0].length) : source;
  const keywords = [];
  for (let m; (m = KEYWORD.match(s));) {
    keywords.push(m[1]);
    s = s.slice(m[0].length);
  }
  if (keywords.length) return keywords.join("");
  const m = BINARY.match(s) || UNARY.match(s);
  return m ? m[1] : "";
}

const TEMPS = new Pattern(String.raw`\s*(?:\|[^|]*\||"[^"]*")\s*`);

/** The first line of code past its temporaries and comments. */
export function firstStatement(code) {
  if (typeof code !== "string") return "";
  for (let m; (m = TEMPS.match(code)) && m[0].length;) code = code.slice(m[0].length);
  return splitLines(code).map(strip).find(Boolean) ?? "";
}

/** `Class>>selector` for each, or the bare selectors without a class. */
function methods(cls, side, selectors) {
  const owner = truthy(cls) && side === "class" ? `${show(cls)} class` : cls;
  return selectors.filter(truthy).map((s) => (truthy(owner) ? `${show(owner)}>>${show(s)}` : s));
}

/** What a scope argument names: its first value that is a name or names. */
function scoped(scope) {
  if (isDict(scope)) return Object.values(scope).find((v) => truthy(v) && (typeof v === "string" || Array.isArray(v))) ?? [];
  return typeof scope === "string" || Array.isArray(scope) ? scope : [];
}

const asList = (v) => (Array.isArray(v) ? v : [v]);
const orNull = (s) => (truthy(s) ? s : null);

/** What a Pharo call acts on: `Class>>selector`, the tests it ran, the image
 * it started, its code's first statement. null for the base's rule. */
export function callDetail(name, inp) {
  if (!name.toLowerCase().includes("pharo") || !isDict(inp)) return null;
  const tool = name.split("__").at(-1);
  const cls = or(inp.class, inp.className);
  const side = inp.side;
  if (tool === "evaluate" || tool === "image_evaluate") return cut(firstStatement(or(inp.code, inp.expression)), 60);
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

/** The image a Pharo call names, and whether it stops all of them. */
export function callFields(name, inp) {
  if (!name.toLowerCase().includes("pharo") || !isDict(inp)) return null;
  const tool = name.split("__").at(-1);
  let v = inp.image;
  if (!truthy(v) && tool.startsWith("image_")) v = or(inp.name, inp.id);
  return { image: typeof v === "string" && v ? v : null, all: truthy(inp.all) };
}

const defaults = new Map();

/** The image a Pharo call naming none goes to: the default the pharo-agent
 * plugin's settings name in the session's folder or one above it. */
function defaultImage(cwd) {
  if (!defaults.has(cwd)) {
    let found = null;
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
  return defaults.get(cwd);
}

const tool = (c) => c.name.split("__").at(-1);
const isCall = (t) => !t.startsWith("image_") || t === "image_evaluate";
const groupOf = (map, key) => {
  if (!map.has(key)) map.set(key, []);
  return map.get(key);
};
const byTime = (a, b) => a[0] - b[0];
const byAll = (a, b) => a[0] - b[0] || (a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0) || a[2] - b[2];

/** The images, from their lifecycle calls and the calls they took. A call is
 * tied to the image it names (how 0); through the pharo-agent plugin, naming
 * none, to the project's default image (1); else to the project's one image
 * up then (2). */
export function resources(calls, t0) {
  const images = [], iidx = new Map(), tied = [];
  // By image index, or by project for a stop of every image ("all <p>").
  const events = new Map();
  const unnamed = []; // calls naming no image: [start, end, project, call]
  for (const c of calls) {
    const f = c.fields, t = tool(c);
    let name = f.image, how = 0;
    if (!name && c.name.startsWith("mcp__plugin_pharo-agent_") && !t.startsWith("image_")) {
      name = defaultImage(c.cwd);
      how = 1;
    }
    let img = -1;
    if (name) {
      const key = `${c.project}\0${name}`;
      if (!iidx.has(key)) {
        iidx.set(key, images.length);
        images.push({ n: name, p: c.project });
      }
      img = iidx.get(key);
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
  const stream = new Map();
  for (const [key, evs] of events) {
    const all = typeof key === "string";
    const project = all ? Number(key.slice(4)) : images[key].p;
    groupOf(stream, project).push(...evs.map(([t, what]) => [t, what, key]));
  }
  for (const [t, end, project, i] of unnamed) groupOf(stream, project).push([t, "unnamed", [end, i]]);
  let inferred = 0, noneUp = 0, severalUp = 0;
  for (const evs of stream.values()) {
    const up = new Map();
    for (const [t, what, x] of [...evs].sort(byTime)) {
      if (what === "unnamed") {
        const live = [...up].filter(([, seen]) => t - seen <= 12 * 3600).map(([img]) => img);
        if (live.length === 1) {
          const [img] = live, [end, i] = x;
          tied.push([i, img, 2]);
          groupOf(events, img).push([t, "call", end]);
          up.set(img, t);
          inferred++;
        } else {
          noneUp += live.length === 0;
          severalUp += live.length > 1;
        }
      } else if (typeof x === "string") {
        up.clear(); // every image of the project stopped
      } else if (what === "stop" || what === "delete") {
        up.delete(x);
      } else {
        up.set(x, t);
      }
    }
  }
  const n = (x) => x.toLocaleString("en-US");
  process.stderr.write(`images: ${n(inferred)} of ${n(unnamed.length)} Pharo calls naming no image given to the one image up ` +
    `(${n(noneUp)} with none up, ${n(severalUp)} with several)\n`);

  // When each image ran: from a create, start or call to a stop or delete.
  for (const [i, im] of images.entries()) {
    const own = events.get(i) ?? [];
    if (!own.length) {
      Object.assign(im, { c: null, d: null, r: [], l: null });
      continue;
    }
    const first = own.reduce((m, e) => (e[0] < m ? e[0] : m), Infinity);
    const evs = [...own, ...(events.get(`all ${im.p}`) ?? []).filter((e) => e[0] >= first)].sort(byAll);
    const runs = [];
    let start = null, last = null, created = null, deleted = null;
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
    if (start !== null) runs.push([Math.trunc(start - t0), Math.trunc(last - t0), 1]);
    Object.assign(im, { c: Math.trunc((created || first) - t0), d: deleted ? Math.trunc(deleted - t0) : null,
      r: runs, l: Math.trunc(last - t0) });
  }

  tied.sort((a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2]);
  return [{ key: "images", name: "Pharo images", one: "image", many: "images",
    how: ["", "the project's default", "the one running"], items: images, calls: tied.flat() }];
}

// --- Evidence ----------------------------------------------------------------

/** The pharo-agent plugin as Claude Code installed it: a project's own
 * install for a session in that project, else the user's. */
function installedPlugin(cwd) {
  let records;
  try {
    const dir = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), ".claude");
    records = JSON.parse(fs.readFileSync(path.join(dir, "plugins", "installed_plugins.json"), "utf8")).plugins;
  } catch {
    return null;
  }
  const installs = Object.entries(isDict(records) ? records : {}).filter(([key]) => key.split("@")[0] === "pharo-agent")
    .flatMap(([, list]) => (Array.isArray(list) ? list.filter(isDict) : []));
  const inside = (dir) => typeof dir === "string" && dir && (cwd === dir || cwd.startsWith(dir + path.sep));
  return installs.find((x) => x.scope !== "user" && inside(x.projectPath)) ?? installs.find((x) => x.scope === "user") ?? installs[0] ?? null;
}

/** The PLexus version an installed plugin runs: the pin its .mcp.json gives npx. */
function plexusPin(install) {
  try {
    const servers = JSON.parse(fs.readFileSync(path.join(install.installPath, ".mcp.json"), "utf8")).mcpServers;
    for (const server of Object.values(servers)) {
      for (const arg of server.args ?? []) {
        const m = /^@evref-bl\/plexus@(.+)$/.exec(arg);
        if (m) return m[1];
      }
    }
  } catch {}
  return null;
}

/** PLexus's own list of the project's images, through npx, from its cache
 * when it has the version. */
function plexusImages(pin, cwd) {
  const r = spawnSync("npx", ["--yes", "--prefer-offline", `@evref-bl/plexus${pin ? "@" + pin : ""}`, "image", "list", "--project", "."],
    { cwd, encoding: "utf8", timeout: 120000, windowsHide: true, shell: process.platform === "win32" });
  if (r.error) throw new Error(r.error.code === "ENOENT" && !fs.existsSync(cwd) ? "the session's folder is gone" : r.error.message);
  let answer;
  try {
    answer = JSON.parse(r.stdout);
  } catch {
    throw new Error(strip(r.stderr).split("\n").at(-1) || `exit code ${r.status}`);
  }
  if (!Array.isArray(answer)) throw new Error(isDict(answer) && answer.error ? answer.error : "not a list of images");
  return answer.filter(isDict);
}

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const LOGGED = new RegExp(String.raw`^(\d{1,2}) (${MONTHS.join("|")}) (\d{4}) (\d{1,2}):(\d{2}):(\d{2})(?:\.\d+)? ([ap]m)$`);

/** The entries of a PharoDebug.log dated from `start` to `end`, each cut to
 * its head. */
export function debugEntries(text, start, end, size = 3000) {
  const entries = [];
  for (const part of text.split(/^THERE_BE_DRAGONS_HERE\r?$/m).slice(1)) {
    const lines = part.replace(/^\r?\n/, "").split(/\r?\n/);
    const m = LOGGED.exec((lines[1] ?? "").trim());
    if (!m) continue;
    const hour = (Number(m[4]) % 12) + (m[7] === "pm" ? 12 : 0);
    const t = new Date(Number(m[3]), MONTHS.indexOf(m[2]), Number(m[1]), hour, Number(m[5]), Number(m[6])).getTime() / 1000;
    if (t < start || t > end) continue;
    const entry = lines.join("\n").trimEnd();
    entries.push(length(entry) <= size ? entry : cut(entry, size).replace(/\n[^\n]*$/, "") + "\n[… the rest of this entry is cut …]");
  }
  return entries;
}

const day = (ms) => new Date(ms).toISOString().slice(0, 16).replace("T", " ") + " UTC";

/** The versions of the pharo-agent plugin and PLexus, and of each image the
 * session used: its Pharo and MCP, and the debug log it wrote then. */
export async function evidence({ cwd, start, end, resources }) {
  const install = installedPlugin(cwd), pin = install ? plexusPin(install) : null;
  const updated = install && Date.parse(install.lastUpdated ?? "") > start * 1000;
  const sections = [{ title: "Versions", facts: [
    ["pharo-agent plugin", install ? `${install.version ?? "unknown"}${updated ? `, updated ${day(Date.parse(install.lastUpdated))}, after the session started` : ""}` : "not installed in Claude Code"],
    ["PLexus", pin ?? "unknown"],
  ] }];
  const used = [...new Set((resources.find((t) => t.key === "images")?.items ?? []).map((it) => it.n))];
  if (!used.length) return sections;
  let listed;
  try {
    listed = new Map(plexusImages(pin, cwd).map((x) => [x.name, x]));
  } catch (e) {
    sections.push({ title: "Images", facts: [["PLexus did not list them", e.message]] });
    return sections;
  }
  // Within a minute before the session and five after it, for a log written late.
  const [from, to] = [start - 60, end + 300];
  for (const name of used) {
    const x = listed.get(name);
    if (!x) {
      sections.push({ title: `Image ${name}`, facts: [["On this machine", "no: deleted since, or made elsewhere"]] });
      continue;
    }
    const mcp = isDict(x.mcp) ? (x.mcp.version ?? (x.mcp.source === "script" ? "loaded by a script" : x.mcp.source)) : null;
    const pharo = !x.template ? x.pharoVersion ?? "unknown" : !x.pharoVersion || x.template.includes(x.pharoVersion) ? x.template
      : `${x.template}, Pharo ${x.pharoVersion}`;
    const facts = [["Pharo", String(pharo)], ["MCP", String(mcp ?? "unknown")],
      ["Now", String(x.state ?? "unknown")], ["Last used", x.lastUsed ? day(Date.parse(x.lastUsed)) : "unknown"]];
    const log = typeof x.path === "string" ? path.join(path.dirname(x.path), "PharoDebug.log") : null;
    let entries = [];
    if (log && fs.existsSync(log)) entries = debugEntries(fs.readFileSync(log, "utf8"), from, to);
    const n = entries.length;
    facts.push(["Debug log", !log || !fs.existsSync(log) ? "none" : n ? `${n} ${n === 1 ? "entry" : "entries"} during the session${n > 5 ? ", the last 5 kept" : ""}` : "no entry during the session"]);
    sections.push({ title: `Image ${name}`, facts });
    if (n) sections.push({ title: `Image ${name}: PharoDebug.log`, text: entries.slice(-5).join("\n\n") });
  }
  return sections;
}
