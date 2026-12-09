// The page's address and the view its data opens on: a range to show and
// references to mark, beside the reference to open, as an agent hands them
// to the person it answers.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "@playwright/test";
import { writePage } from "../../lib/build.ts";
import { CALL } from "../../lib/data.ts";
import { setUp, page, errors, open, view, ROOT, tmp, usePage, saveExport } from "./helpers.ts";

setUp();

const UID0 = "aaaa1111-0000-4000-8000-000000000001";
const PR = "https://github.com/example/shop/pull/7";

/** The fixture's data, as the page tests' page holds it. */
function fixture() {
  const data = JSON.parse(
    fs.readFileSync(path.join(ROOT, "test", "fixture", "expected", "forges", "data.json"), "utf8"),
  ) as Record<string, any>;
  data.built = "2026-11-05T12:00:00+00:00";
  return data;
}

/** The markers the page keeps under `key`: each one's name and time. */
const stored = (key = "usage-timeline.markers") =>
  page.evaluate(
    (key) => (JSON.parse(localStorage.getItem(key) || "[]") as { n: string; t: number }[]).map((m) => [m.n, m.t]),
    key,
  );

/** The page at `address`, opened in the test's context. */
const at = async (address: string) => usePage(await open(path.join(tmp, "timeline.html") + address));

test("#view= shows the range it names: days from the first's midnight to the end of the last", async () => {
  await at("#view=2026-11-02..2026-11-03");
  assert.deepEqual((await view()).range, ["2026-11-02T00:00", "2026-11-04T00:00"]);
  await at("#view=" + encodeURIComponent("2026-11-02T10:00/2026-11-02T11:30"));
  assert.deepEqual((await view()).range, ["2026-11-02T10:00", "2026-11-02T11:30"]);
  // As the address changes, too; a range that is none leaves the view be.
  await page.evaluate(() => (location.hash = "#view=2026-11-03..2026-11-03"));
  await page.waitForFunction(() => document.querySelector<HTMLInputElement>("#from")!.value === "2026-11-03T00:00");
  await page.evaluate(() => (location.hash = "#view=2026-11-05..2026-11-04"));
  assert.deepEqual((await view()).range, ["2026-11-03T00:00", "2026-11-04T00:00"]);
  assert.deepEqual(errors, []);
});

test("#mark= marks what each reference names, once however often the address opens", async () => {
  const address = `#mark=claude:${UID0}&mark=${encodeURIComponent(PR)}&ref=${encodeURIComponent(PR)}`;
  await at(address);
  await page.waitForFunction((r) => document.querySelector("#panel [data-ref]")?.getAttribute("data-ref") === r, PR);
  const marked = await stored();
  assert.deepEqual(
    marked.map(([n]) => n),
    ["session “Price list”", "pull request #7 “Add the price list”"],
  );
  await at(address);
  assert.deepEqual(await stored(), marked);
  // A reference that names nothing on this page marks nothing.
  await at("#mark=claude:99999999");
  assert.deepEqual(await stored(), marked);
  assert.deepEqual(errors, []);
});

test("the references the data names are marked as the page first opens, and not again", async () => {
  const d = fixture();
  d.id = "page-test";
  d.span = [0, 4 * 3600];
  // A page holds its calls' ids, which the agent's references name.
  const n = d.calls.length / CALL.size,
    first = [...Array(n).keys()].find((i) => d.calls[i * CALL.size + CALL.session] === 0)!;
  d.callIds = Array.from({ length: n }, (_, i) => (i === first ? "toolu_first" : ""));
  d.init = { markRefs: [`claude:${UID0}`, PR, `claude:${UID0}/toolu_first`] };
  const file = writePage(tmp, JSON.stringify(d), path.join(tmp, "page.html"));
  usePage(await open(file));
  // A page written for a scope keeps its markers apart, by its id, and opens
  // on its window.
  const key = "usage-timeline.export.markers.page-test";
  assert.deepEqual(
    (await stored(key)).map(([n]) => n),
    ["session “Price list”", "call Read", "pull request #7 “Add the price list”"],
  );
  assert.deepEqual((await view()).range, ["2026-11-02T10:00", "2026-11-02T14:00"]);
  // The reader removed them: opened again, the page leaves them removed.
  await page.evaluate((key) => localStorage.setItem(key, "[]"), key);
  usePage(await open(file));
  assert.deepEqual(await stored(key), []);
  assert.deepEqual(errors, []);
});

test("a turn's cost says what its subagents' requests cost of it", async () => {
  await at("#ref=" + encodeURIComponent(`claude:${UID0}/aaaa1111-u023`));
  const fact = page.locator("#panel .facts > div", { hasText: "At API prices" });
  await fact.waitFor();
  assert.equal((await fact.textContent())!.replace(/\s+/g, " ").trim(), "At API prices$0.02 ($0.00 by subagents)");
  assert.deepEqual(errors, []);
});

test("a Codex turn says the reasoning of its output, and its prices say where they come from", async () => {
  const thread = "019a0000-0000-7000-8000-00000000c0de";
  await at("#ref=" + encodeURIComponent(`codex:${thread}/#1`));
  await page.locator("#panel .meta", { hasText: " · Prompt 1 of 4 · " }).first().waitFor();
  assert.match(await page.locator("#panel").innerText(), /Output tokens\n80\nof which 30 reasoning\n/);
  // The prices of what is in view: OpenAI's long-prompt rates each, and
  // OpenAI's page, Anthropic's not.
  const tip = (await page.locator(".stat", { hasText: "at API prices" }).getAttribute("title"))!;
  assert.match(tip, /\ngpt-5\.5: \$5 \/ \$30 \/ \$0\.50; past 272k tokens of prompt, \$10 \/ \$45 \/ \$1\n/);
  assert.match(tip, /\nFrom https:\/\/developers\.openai\.com\/api\/docs\/pricing$/);
  // What is in view says it of its output too.
  await page.keyboard.press("Escape");
  assert.match(
    await page.locator("[data-sec=cost]").innerText(),
    /\nOutput\n\$0\.00 · 80 tokens\nOf the output, reasoning\n30 tokens$/,
  );
  assert.deepEqual(errors, []);
});

test("a Codex thread's reference opens it, and its prompts and its subagent's by their numbers", async () => {
  const thread = "019a0000-0000-7000-8000-00000000c0de",
    helper = "019a0000-0000-7000-8000-0000000005ab";
  await at("#ref=" + encodeURIComponent(`codex:${thread}`));
  await page.locator("#panel", { hasText: "Price the jams and damsons" }).first().waitFor();
  // Its panel gives the command that makes its report, which takes its host.
  assert.match(
    await page.locator("#panel").innerText(),
    /coding-agent-timeline report --session codex:0000c0de --open/,
  );
  const go = (r: string) => page.evaluate((r) => (location.hash = "#ref=" + encodeURIComponent(r)), r);
  await go(`codex:${thread}/#2`);
  await page.locator("#panel .meta", { hasText: " · Prompt 2 of 4 · " }).first().waitFor();
  assert.match(await page.locator("#panel").innerText(), /ask a helper to check the marmalade/);
  // A call by its time and tool, as the agent commands give it; the thread by
  // its short id.
  await go(`codex:0000c0de/@2026-11-03T09:00:05Z/class_get`);
  await page.waitForFunction(
    (r) => document.querySelector("#panel [data-ref]")?.getAttribute("data-ref") === r,
    `codex:${thread}/@2026-11-03T09:00:05Z/class_get`,
  );
  await go(`codex:${thread}/${helper}/#1`);
  await page.locator("#panel .meta", { hasText: "Subagent prompt 1" }).first().waitFor();
  assert.match(await page.locator("#panel").innerText(), /Check the marmalade/);
  // An export keeps whose thread it is.
  await page.keyboard.press("Escape");
  await page.click("#expBtn");
  const [data] = await saveExport("codex.html");
  assert.ok(
    data.sessions.some((s) => s.uid === thread && s.host === "codex"),
    "the export lost the thread's host",
  );
  await page.keyboard.press("Escape");
  // A Claude Code session of that id there is none.
  await go(`claude:${thread}`);
  await page.locator("#panel", { hasText: "Price the jams and damsons" }).first().waitFor({ state: "detached" });
  assert.deepEqual(errors, []);
});

test("a prompt's number names it in the address, as the panel says it", async () => {
  // The prompt sent while the agent worked is numbered with the others.
  await at("#ref=" + encodeURIComponent(`claude:${UID0}/#5`));
  const meta = page.locator("#panel .meta").first();
  await meta.waitFor();
  assert.match((await meta.textContent())!, / · Prompt 5 of 6 · /);
  assert.match((await page.locator("#panel").innerText())!, /and the coffee/);
  await page.evaluate((r) => (location.hash = "#ref=" + encodeURIComponent(r)), `claude:${UID0}/agent-a1b2c3/#1`);
  await page.locator("#panel .meta", { hasText: "Subagent prompt 1" }).first().waitFor();
  assert.deepEqual(errors, []);
});
