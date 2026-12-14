// The sheet of pull requests: the count of pull requests merged opens it, a
// row opens that pull request's work on the timeline, and its other views
// draw the same figures, in charts and in tables.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "@playwright/test";
import { writePage } from "../../lib/build.ts";
import { ROOT, setUp, page, errors, open, press, tmp, usePage, view } from "./helpers.ts";

setUp();

const sheet = () => page.locator("#prs");
const openSheet = async () => {
  await page.getByRole("button", { name: /PRs? merged/ }).click();
  await sheet().waitFor({ state: "visible" });
};
const rows = async () =>
  (await sheet().locator("tbody tr:not(.pr-repo)").allInnerTexts()).map((r) => r.split("\t").map((c) => c.trim()));

test("the pull requests merged open what each took, and a row its work on the timeline", async () => {
  await press("All");
  await openSheet();
  // By cost, the most first, with what followed their merge.
  assert.deepEqual(
    (await rows()).map((r) => [r[0], r[1], r[4]]),
    [
      ["#7 Add the price list", "$0.05 · 4", "Followed up by #11"],
      ["#8 Try a layout", "$0.03 · 3", "Open"],
      ["#10 Show the list as a table", "$0.02 · 2", "Reverted by #12"],
    ],
  );
  // What the requests cost: on the page's pull requests, on others, and on
  // none, which add up to the page's total.
  assert.deepEqual(await sheet().locator("tfoot tr").allInnerTexts(), [
    "On these pull requests\t$0.10\t",
    "On other pull requests\t$0.00\t",
    "On no pull request\t$0.24\t",
  ]);
  await sheet().getByRole("button", { name: "Agent's time" }).click();
  assert.deepEqual(
    (await rows()).map((r) => [r[0].split(" ")[0], r[2], r[3]]),
    [
      ["#8", "1 min 26 s", "1 h 9 min"],
      ["#7", "33 s", "0 s"],
      ["#10", "5 s", "0 s"],
    ],
  );
  await sheet()
    .getByRole("button", { name: /#10 Show the list/ })
    .click();
  assert.equal(await sheet().evaluate((d: HTMLDialogElement) => d.open), false);
  const { panel, range } = await view();
  assert.match(panel, /Show the list as a table/);
  assert.match(panel, /At API prices\s+\$0\.02 · 2 requests on its branch/);
  assert.match(panel, /After merge\s+Reverted by #12/);
  // Its work and its life in view, from the call on its branch to its
  // merge.
  assert.deepEqual(range, ["2026-11-02T10:43", "2026-11-04T12:46"]);
  assert.deepEqual(errors, []);
});

test("over time and in two groups, as charts and as tables", async () => {
  await openSheet();
  await sheet().getByRole("button", { name: "Over time" }).click();
  // One week, with too few pull requests for an interval: its median alone.
  assert.equal(await sheet().locator("circle.mid.few").count(), 1);
  // Both were followed up or reverted within days, but their 14 days have
  // not run: the share counts neither yet.
  assert.equal(await sheet().locator("path.lasted").count(), 0);
  assert.match(await sheet().innerText(), /2 merged pull requests are less than 14 days past their merge/);
  // The week's whole spend, by pull request merged in it, needs 5 merges.
  await sheet().getByRole("button", { name: "All spend" }).click();
  assert.equal(await sheet().locator("circle.mid").count(), 0);
  assert.match(await sheet().innerText(), /merged in it, for 5 or more/);
  await sheet().getByLabel("Table").check();
  assert.deepEqual(await rows(), [["Mon 2 Nov", "2", "$0.04", "$1.17", "too few", "none settled, 2 waiting"]]);
  // Two groups takes its filter in the sheet, as the controls do.
  await sheet().getByRole("button", { name: "Two groups" }).click();
  assert.match(await sheet().innerText(), /A filter splits the merged/);
  await sheet().getByRole("searchbox").fill("prompts:>1");
  await sheet().getByRole("searchbox").press("Enter");
  assert.equal(await page.inputValue("#filter"), "prompts:>1");
  assert.deepEqual(await rows(), [
    ["Kept by the filter", "1", "$0.05", "$1.67", "33 s", "0 s", "none settled, 1 waiting"],
    ["The others", "1", "$0.02", "$0.67", "5 s", "0 s", "none settled, 1 waiting"],
  ]);
  await sheet().getByLabel("Table").uncheck();
  // A dot for each pull request, in each of the measures some hold.
  assert.equal(await sheet().locator("circle.dot").count(), 4);
  assert.match(await sheet().innerText(), /PERSON'S TIME\s+None on these pull requests\./i);
  await sheet().getByRole("button", { name: "Per 100 changed lines" }).click();
  assert.match(await sheet().innerText(), /PER 100 CHANGED LINES, AT API PRICES/i);
  assert.deepEqual(errors, []);
});

/** Opens the fixture's page as `change` makes it, in a folder of its own. */
async function openAs(name: string, change: (data: Record<string, unknown>) => void) {
  const dir = path.join(tmp, name);
  fs.mkdirSync(dir, { recursive: true });
  const data = JSON.parse(
    fs.readFileSync(path.join(ROOT, "test", "fixture", "expected", "forges", "data.json"), "utf8"),
  ) as Record<string, unknown>;
  change(data);
  writePage(dir, JSON.stringify(data));
  usePage(await open(path.join(dir, "timeline.html")));
}
const lastedCell = async () => {
  await openSheet();
  await sheet().getByRole("button", { name: "Over time" }).click();
  await sheet().getByLabel("Table").check();
  return (await rows())[0][5];
};

test("once their days have run, the share counts what was followed up or reverted", async () => {
  await openAs("later", (data) => (data.built = "2026-12-01T12:00:00+00:00"));
  assert.equal(await lastedCell(), "0 of 2");
  await sheet().getByLabel("Table").uncheck();
  // Neither lasted: no bar, so no word of a hollow one.
  assert.doesNotMatch(await sheet().innerText(), /less than 14 days|hollow bar/);
  assert.deepEqual(errors, []);
});

test("an export, which keeps no build time, counts the days to the end of its range", async () => {
  await openAs("export", (data) => {
    delete data.built;
    data.span = [0, Date.parse("2026-12-01T12:00:00Z") / 1000 - (data.t0 as number)];
  });
  assert.equal(await lastedCell(), "0 of 2");
  assert.deepEqual(errors, []);
});

test("Esc in the sheet's filter field closes the sheet and keeps the filter", async () => {
  await openSheet();
  await sheet().getByRole("button", { name: "Two groups" }).click();
  await sheet().getByRole("searchbox").fill("prompts:>1");
  await sheet().getByRole("searchbox").press("Enter");
  await sheet().getByRole("searchbox").press("Escape");
  assert.equal(await sheet().evaluate((d: HTMLDialogElement) => d.open), false);
  assert.equal(await page.inputValue("#filter"), "prompts:>1");
  assert.deepEqual(errors, []);
});
