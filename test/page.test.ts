// A page of the timeline read as the commands' source: a session's report,
// which holds each call's id, arguments and answer, and a whole timeline,
// which holds none of them. The pages are built on the fixture's machine;
// they are read on an empty one, so that every answer comes from the page.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import zlib from "node:zlib";
import { isMissing, resolve, search, sessions, show, toolPart } from "../lib/access.ts";
import { answer } from "../lib/ask.ts";
import type { Missing, ResolveAnswer, SearchAnswer, SessionsAnswer } from "../lib/access.ts";
import { ArgumentError, BuildError } from "../lib/errors.ts";
import { cost } from "../lib/spend.ts";
import type { CostAnswer } from "../lib/spend.ts";
import { calls, events } from "../lib/work.ts";
import type { CallsAnswer } from "../lib/work.ts";
import { makeFixture } from "./fixture/make.ts";

// The machine's answers come from the CLI, run in the fixture's zone; the
// page's are read here, so this process takes the same zone.
process.env.TZ = "Europe/Paris";
const BIN = path.join(import.meta.dirname, "..", "bin", "coding-agent-timeline.ts");
const C = "cccc3333-0000-4000-8000-000000000003";

let tmp: string, machine: Record<string, string>, report: string, timeline: string;

/** Runs the CLI on the fixture's machine, in `dir`, and answers what it printed. */
function run(args: string[], dir = tmp): string {
  const r = spawnSync(process.execPath, ["--conditions=timeline-source", BIN, ...args], {
    cwd: dir,
    env: { ...process.env, ...machine },
    encoding: "utf8",
  });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout;
}

before(() => {
  tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "coding-agent-timeline-")));
  fs.mkdirSync(path.join(tmp, "machine"));
  machine = makeFixture(path.join(tmp, "machine"));
  run(["report", "--session", "cccc"]);
  report = path.join(tmp, "report-cccc3333.html");
  const whole = path.join(tmp, "whole");
  fs.mkdirSync(whole);
  fs.writeFileSync(path.join(whole, "config.json"), JSON.stringify({ author: "Test Author" }));
  run(["--no-github"], whole);
  timeline = path.join(whole, "timeline.html");
  // From here on, this machine holds no session: the pages hold them all.
  const empty = path.join(tmp, "empty");
  fs.mkdirSync(empty);
  Object.assign(process.env, { CLAUDE_CONFIG_DIR: empty, CODEX_HOME: empty, HOME: empty, USERPROFILE: empty });
});
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

/** The answer, where it is no Missing. */
function found<T extends object>(a: object): T {
  assert.ok(!isMissing(a as never), JSON.stringify(a));
  return a as T;
}

/** The machine's answer to a command, as JSON. */
const machineSays = <T>(...args: string[]): T => JSON.parse(run(args)) as T;

/** A copy of `file` whose data `change` changed, in a new file. */
function changed(file: string, change: (data: Record<string, unknown>) => void): string {
  const html = fs.readFileSync(file, "utf8");
  const element = /(<script type="text\/plain" id="data">)([A-Za-z0-9+/=\s]+)(<\/script>)/;
  const [, , packed] = html.match(element)!;
  const data = JSON.parse(zlib.gunzipSync(Buffer.from(packed, "base64")).toString("utf8"));
  change(data);
  const out = path.join(tmp, `changed-${crypto.randomUUID()}.html`);
  const repacked = zlib.gzipSync(JSON.stringify(data)).toString("base64");
  fs.writeFileSync(
    out,
    html.replace(element, (_, open: string, __: string, close: string) => open + repacked + close),
  );
  return out;
}

test("a report's sessions are the page's, with its evidence", () => {
  const a = found<SessionsAnswer>(sessions({ page: report }));
  assert.deepEqual(a.scope, { page: report, sessions: 1 });
  assert.deepEqual(
    a.sessions.map((s) => "ref" in s && s.ref),
    [`claude:${C}`],
  );
  assert.ok(a.evidence?.some((e) => e.title === "This machine"));
});

test("a report's calls are the machine's, their tools named as the page shows them", () => {
  const page = found<CallsAnswer>(calls({ page: report, limit: 50 }));
  const here = machineSays<CallsAnswer>("calls", "--session", "cccc", "--limit", "50");
  assert.deepEqual(
    page.calls!.map((c) => [c.ref, c.t, toolPart(c.tool), c.args, c.secs, c.error, c.failure]),
    here.calls!.map((c) => [c.ref, c.t, toolPart(c.tool), c.args, c.secs, c.error, c.failure]),
  );
  assert.ok(page.calls!.some((c) => c.tool === "pharo · evaluate"));
  assert.deepEqual(page.total, here.total);
});

test("a call of a report resolves to the page by its id or by its time and tool", () => {
  const here = machineSays<ResolveAnswer>("resolve", "claude:cccc3333/toolu_c07");
  for (const ref of [here.ref, here.page!]) {
    const r = found<ResolveAnswer>(resolve(ref, { page: report }));
    assert.equal(r.ref, here.ref);
    assert.equal(r.page, here.page);
    assert.equal(r.file, `${report}#claude:${C}`);
  }
  assert.ok(isMissing(resolve(here.ref)), "the page is read only where it is named");
});

test("a report's turn shows as the machine shows it, its messages named by their turn", () => {
  type Shown = { turn: string; items: { ref: string; call?: string }[] };
  const page = found<Shown>(show("claude:cccc3333/toolu_c07", { page: report }));
  const here = machineSays<Shown>("show", "claude:cccc3333/toolu_c07");
  const call = (i: { ref: string }) => i.ref.startsWith("toolu_");
  const named = (i: Shown["items"][number]) => ({ ...i, call: toolPart(i.call!) });
  assert.deepEqual(page.items.filter(call).map(named), here.items.filter(call).map(named));
  assert.deepEqual(
    page.items.filter((i) => !call(i)).map((i) => i.ref),
    here.items.filter((i) => !call(i)).map(() => here.turn),
  );
});

test("a whole timeline holds no call ids: its calls are numbered in the page", () => {
  const a = found<CallsAnswer>(calls({ page: timeline, limit: 100 }));
  const all = a.calls!;
  assert.deepEqual(a.scope, { page: timeline, sessions: a.scope.sessions, lacks: ["depth", "ids"] });
  assert.equal(all.length, a.total!.calls);
  assert.ok(all.every((c) => /\/call-\d+$/.test(c.ref)));
  const numbers = all.map((c) => Number(c.ref.split("-").at(-1)));
  assert.equal(new Set(numbers).size, numbers.length);
  for (const c of all.slice(0, 5)) {
    const r = found<ResolveAnswer>(resolve(c.ref, { page: timeline }));
    assert.equal(found<ResolveAnswer>(resolve(r.page!, { page: timeline })).ref, c.ref);
  }
  // Without its arguments, a call says what it acted on.
  const edit = all.find((c) => c.tool === "Edit")!;
  assert.equal(edit.args, "prices.md");
});

test("a project or a session narrows a page", () => {
  const all = found<SessionsAnswer>(sessions({ page: timeline, limit: 100 }));
  const lab = found<SessionsAnswer>(sessions({ page: timeline, project: "lab", limit: 100 }));
  assert.ok(lab.sessions.length > 0 && lab.sessions.length < all.sessions.length);
  assert.ok(lab.sessions.every((s) => "project" in s && s.project === "lab"));
  const hits = found<SearchAnswer>(search({ query: "parser", page: timeline, session: "cccc" }));
  assert.equal(hits.scope.session, `claude:${C}`);
  assert.ok(hits.hits.length > 0 && hits.hits.every((h) => h.ref.startsWith(`claude:${C}/`)));
});

test("a page's cost is by turn, which is what it holds, never by request", () => {
  const a = found<CostAnswer>(cost({ page: report }));
  assert.ok(a.rows?.length && a.rows.every((r) => "turn" in r));
  const here = machineSays<CostAnswer>("cost", "--session", "cccc");
  assert.equal(a.total!.requests, here.total!.requests);
  assert.equal(a.total!.tokens.output, here.total!.tokens.output);
  // A turn with no request is none of its cost's.
  assert.ok(a.rows!.every((r) => r.requests > 0));
  for (const by of ["who", "agent", "model", "request"])
    assert.throws(
      () => cost({ page: report, by: [by] }),
      (e) => e instanceof ArgumentError && e.arg === "by",
    );
  assert.throws(
    () => cost({ page: report, who: "agent" }),
    (e) => e instanceof ArgumentError && e.arg === "who",
  );
  // A page counts turns started in the window, which is all it can.
  assert.equal(a.window.basis, "turns");
  assert.throws(
    () => cost({ page: report, basis: "requests" }),
    (e) => e instanceof ArgumentError && e.arg === "basis",
  );
  // Its requests with no price, by the prices it was built with.
  const unpriced = Object.values(a.unpriced ?? {}).reduce((n, k) => n + k, 0);
  assert.equal(a.total!.noPrice ?? 0, unpriced);
  // Ranked as asked.
  const outputs = found<CostAnswer>(cost({ page: report, order: "output" })).rows!.map((r) => r.tokens.output ?? 0);
  assert.deepEqual(
    outputs,
    [...outputs].sort((x, y) => y - x),
  );
  // One turn alone, by the reference its row gives.
  const one = found<CostAnswer>(cost({ page: report, of: a.rows![0].turn! }));
  assert.deepEqual([one.total!.requests, one.rows!.length], [a.rows![0].requests, 1]);
});

test("a page's events are its releases and the settings its calls wrote, not its plugins or versions", () => {
  assert.deepEqual(events({ page: timeline }), { page: timeline, lacks: ["plugin", "host"], events: [] });
  const released = changed(timeline, (d) => {
    d.releases = [{ r: "owner/lab", g: "v1.0.0", t: 3600, u: "https://example.com/r", by: "" }];
  });
  const a = events({ page: released, kinds: ["release"] });
  assert.equal(a.lacks, undefined);
  assert.deepEqual(
    a.events.map((e) => [e.kind, e.what]),
    [["release", "tagged lab v1.0.0"]],
  );
});

test("a file that is no page of this version is refused, and text that is not text is named", () => {
  const other = path.join(tmp, "other.html");
  fs.writeFileSync(other, "<!doctype html><p>no data</p>");
  assert.throws(
    () => sessions({ page: other }),
    (e) => e instanceof BuildError && /not a page of the timeline/.test(e.message),
  );
  const older = changed(report, (d) => (d.v = 1));
  assert.throws(
    () => sessions({ page: older }),
    (e) => e instanceof BuildError && /another version/.test(e.message),
  );
  const odd = changed(report, (d) => ((d.sessions as { title: unknown }[])[0].title = 5));
  const a = found<SessionsAnswer>(sessions({ page: odd }));
  assert.ok(a.scope.warnings?.length);
});

test("the command line takes --page for each command that reads sessions", () => {
  const a = JSON.parse(run(["calls", "--page", report, "--limit", "1"])) as CallsAnswer;
  assert.deepEqual(a.scope, { page: report, sessions: 1 });
  const shown = JSON.parse(run(["resolve", "claude:cccc3333/toolu_c07", "--page", report])) as ResolveAnswer;
  assert.equal(shown.file, `${report}#claude:${C}`);
  const e = JSON.parse(run(["events", "--page", report, "--kind", "plugin"])) as ReturnType<typeof events>;
  assert.deepEqual(e.lacks, ["plugin"]);
});

test("a subagent's messages and calls are in its own turn, and their references come back to it", () => {
  const hits = found<SearchAnswer>(search({ query: "totals", who: ["subagent"], page: timeline }));
  assert.ok(hits.hits.length > 0);
  for (const h of hits.hits) {
    const agent = h.subagent!;
    assert.ok(h.ref.includes(`/${agent}`), h.ref);
    const r = found<ResolveAnswer>(resolve(h.ref, { page: timeline }));
    assert.ok(r.ref.includes(`/${agent}`), `${h.ref} resolved to ${r.ref}`);
    assert.ok(!r.turn || r.turn.includes(`/${agent}/`), `${h.ref} is in ${r.turn}`);
  }
  const subCalls = found<CallsAnswer>(calls({ page: timeline, who: "subagent", limit: 100 })).calls!;
  assert.ok(subCalls.length > 0);
  for (const c of subCalls) {
    const r = found<ResolveAnswer>(resolve(c.ref, { page: timeline }));
    assert.ok(!r.turn || r.turn.includes(`/${c.subagent}/`), `${c.ref} is in ${r.turn}`);
  }
});

test("a Codex thread's calls on a page resolve to it", () => {
  const codex = found<CallsAnswer>(calls({ page: timeline, limit: 100 })).calls!.filter((c) =>
    c.ref.startsWith("codex:"),
  );
  assert.ok(codex.length > 0);
  for (const c of codex) assert.equal(found<ResolveAnswer>(resolve(c.ref, { page: timeline })).ref, c.ref);
});

test("a page holds no asking session, is read from the command's folder, and is never empty", async () => {
  const all = (await answer("calls", { page: report })) as CallsAnswer;
  const asked = (await answer("calls", { page: report }, { current: C })) as CallsAnswer;
  assert.equal(asked.total!.calls, all.total!.calls);
  const here = (await answer(
    "sessions",
    { page: path.basename(report) },
    { cwd: path.dirname(report) },
  )) as SessionsAnswer;
  assert.ok("page" in here.scope && here.scope.page === report, JSON.stringify(here.scope));
  assert.throws(
    () => answer("sessions", { page: " " }),
    (e) => e instanceof ArgumentError && e.arg === "page",
  );
});

test("a page that changed is read again", () => {
  const file = path.join(tmp, `moving-${crypto.randomUUID()}.html`);
  fs.copyFileSync(report, file);
  const before = found<SessionsAnswer>(sessions({ page: file, limit: 100 })).sessions.length;
  fs.copyFileSync(timeline, file);
  const after = found<SessionsAnswer>(sessions({ page: file, limit: 100 })).sessions.length;
  assert.equal(before, 1);
  assert.ok(after > 1);
});

test("a prompt keeps the number the page shows, and a page says what it does not hold", () => {
  const later = changed(report, (d) => {
    for (const p of d.prompts as { n?: number }[]) if (p.n !== undefined) p.n += 10;
  });
  const first = found<ResolveAnswer>(resolve(`claude:${C}/#11`, { page: later }));
  assert.equal(first.type, "turn");
  const none = resolve(`claude:${C}/#1`, { page: later }) as Missing;
  assert.match(none.message, /has no prompt 1: it has prompts 11 to \d+/);
  const absent = show("claude:zzzz9999", { page: timeline }) as Missing;
  assert.equal(absent.error, "absent");
  assert.match(absent.message, /holds no session zzzz9999$/);
});

test("a page whose calls nest too deep is refused", () => {
  const deep = changed(report, (d) => {
    let v: unknown = "end";
    for (let i = 0; i < 1000; i++) v = [v];
    (d.depth as { args: unknown[] }).args[0] = v;
  });
  assert.throws(
    () => sessions({ page: deep }),
    (e) => e instanceof BuildError && /nest deeper than/.test(e.message),
  );
});
