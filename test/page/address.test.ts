// The page's address and the view its data opens on: a range to show and
// references to mark, beside the reference to open, as an agent hands them
// to the person it answers.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "@playwright/test";
import { writePage } from "../../lib/build.ts";
import { CALL } from "../../lib/data.ts";
import { setUp, page, errors, open, view, ROOT, tmp, usePage } from "./helpers.ts";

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
  await page.waitForFunction((r) => document.querySelector("#panel .ref code")?.textContent === r, PR);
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
