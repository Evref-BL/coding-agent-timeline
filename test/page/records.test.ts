// A page whose sessions came from partial sources: what a session's source
// does not tell is said to be not recorded, never shown as 0.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "@playwright/test";
import { writePage } from "../../lib/build.ts";
import type { PageData } from "../../lib/data.ts";
import { ROOT, errors, holds, open, page, press, saveExport, setUp, tmp, tooltip, usePage } from "./helpers.ts";

setUp();

/** The fixture's page, its data changed by `change`. */
async function changed(name: string, change: (d: PageData) => void): Promise<void> {
  const d = JSON.parse(
    fs.readFileSync(path.join(ROOT, "test", "fixture", "expected", "forges", "data.json"), "utf8"),
  ) as PageData;
  d.built = "2026-11-05T12:00:00+00:00";
  change(d);
  usePage(await open(writePage(tmp, JSON.stringify(d), path.join(tmp, `${name}.html`))));
}
/** Leaves out of `d` what the model requests of the sessions `of` took. */
function noUsage(d: PageData, of: (s: number) => boolean): void {
  for (const p of d.prompts)
    if (of(p.s)) for (const k of ["c", "sc", "tk", "m", "mr", "cx", "ck"] as const) delete p[k];
}
const panel = () => page.locator("#panel").innerText();
/** Opens the prompt that adds the price list, in the first session. */
async function openTurn(): Promise<void> {
  await page.fill("#q", "price");
  await page.locator("#panel [data-go='p']", { hasText: "Add the price list" }).click();
}

test("a session whose source tells of no request or result has an unknown cost and failures", async () => {
  await changed("partial", (d) => {
    d.sessions[0].lacks = ["usage", "result", "api-error", "compaction"];
    noUsage(d, (s) => s === 0);
    d.compactions = d.compactions!.filter((c) => c[1] !== 0);
    d.apiErrors = d.apiErrors!.filter((e) => e[1] !== 0);
  });
  // It, an older Copilot's session, which counts no tokens, and a Copilot
  // session whose subagent's tokens Copilot kept to itself.
  assert.match(await page.locator("#sub").innerText(), /at API prices \(not recorded for 3 sessions\)/);
  await press("All");
  // One session of them tells of no compaction: what the others' tell is all
  // that can be said.
  assert.match(await panel(), /Compactions\s+None recorded/);
  assert.ok(
    await tooltip(holds("At API prices: not recorded"), { width: 420, dx: 4, changes: true }),
    "no header's tooltip says it",
  );
  await openTurn();
  const turn = await panel();
  assert.match(turn, /Failed calls\s+not recorded/);
  assert.match(turn, /Output tokens\s+not recorded\s+Input tokens\s+not recorded/);
  assert.match(turn, /At API prices\s+not recorded/);
  await page.locator("#panel [data-pk='session:0']").first().click();
  const session = await panel();
  assert.match(session, /Failed calls\s+not recorded\s+At API prices\s+not recorded/);
  assert.match(session, /Model requests\s+not recorded\s+Largest context\s+not recorded/);
  assert.match(session, /Compactions\s+not recorded\s+API errors\s+not recorded/);
  assert.deepEqual(errors, []);
});

test("a page whose sources tell of no request or call has no total of them", async () => {
  await changed("untold", (d) => {
    for (const s of d.sessions) s.lacks = ["usage", "call", "result"];
    noUsage(d, () => true);
    d.calls = [];
    d.callAgents = [];
    d.fails = [];
    d.requests = [];
    d.agentRequests = [];
  });
  const sub = await page.locator("#sub").innerText();
  assert.match(sub, /output tokens not recorded · cost not recorded · tool calls not recorded/);
  assert.doesNotMatch(sub, /\$0/);
  assert.doesNotMatch(await page.locator("#stats").innerText(), /\$0/);
  await press("All");
  assert.match(await panel(), /LANES[^]*calls not recorded/);
  await openTurn();
  const turn = await panel();
  assert.match(turn, /Tool calls\s+not recorded/);
  assert.doesNotMatch(turn, /CALLS BY KIND/);
  assert.deepEqual(errors, []);
});

test("a cost counted without the cache's tokens says so", async () => {
  await changed("counted", (d) => {
    d.sessions[0].lacks = ["usage.cacheRead", "usage.cacheWrite"];
  });
  await openTurn();
  assert.match(await panel(), /At API prices\s+\$[\d.]+, from the counts recorded/);
});

test("a reference to a session of any host opens it, and other words with a colon are searched for", async () => {
  await changed("hosts", (d) => {
    d.records = true;
    d.sessions[0].host = "my-agent";
  });
  const { uid, id } = JSON.parse(
    fs.readFileSync(path.join(ROOT, "test", "fixture", "expected", "forges", "data.json"), "utf8"),
  ).sessions[0] as { uid?: string; id: string };
  await page.fill("#q", "TODO:fix");
  assert.doesNotMatch(await panel(), /reference/i);
  await page.fill("#q", `my-agent:${uid ?? id}`);
  await page.locator("#q").press("Enter");
  assert.match(await panel(), /^Session ·|\nSession ·/);
  // Its transcript is elsewhere: there is no command to report it with.
  assert.doesNotMatch(await panel(), /coding-agent-timeline report/);
  assert.deepEqual(errors, []);
});

test("an export leaves out each call's arguments and answer, unless ticked", async () => {
  await changed("whole", (d) => {
    const each = Array.from({ length: d.calls.length / 8 }, (_, i) => i);
    d.depth = { args: each.map((i) => ({ code: `given ${i}` })), answers: each.map((i) => `answered ${i}`) };
  });
  await page.click("#expBtn");
  const [plain] = await saveExport("whole-plain.html");
  assert.ok(plain.calls.length > 0);
  assert.equal("depth" in plain, false);
  assert.ok(plain.left!.includes("depth"));
  assert.doesNotMatch(JSON.stringify(plain), /given \d|answered \d/);
  if (!(await page.locator("#expPop").isVisible())) await page.click("#expBtn");
  await page.check('#expPop [data-keep="depth"]');
  const [deep] = await saveExport("whole-deep.html");
  assert.equal(deep.depth!.args.length, deep.calls.length / 8);
  assert.match(JSON.stringify(deep.depth), /given \d.*answered \d/);
  assert.deepEqual(errors, []);
});
