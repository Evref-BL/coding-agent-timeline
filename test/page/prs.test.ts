// The sheet of pull requests: the count of pull requests merged opens it, a
// row opens that pull request's work on the timeline, and its other views
// draw the same figures, in charts and in tables.
import assert from "node:assert/strict";
import { test } from "@playwright/test";
import { setUp, page, errors, press, view } from "./helpers.ts";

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
  assert.equal(await sheet().locator("line.iv").count(), 1);
  await sheet().getByLabel("Table").check();
  assert.deepEqual(await rows(), [["Mon 2 Nov", "2", "$0.04", "0 of 2"]]);
  await sheet().getByRole("button", { name: "Two groups" }).click();
  assert.match(await sheet().innerText(), /Give a filter over the timeline/);
  await page.keyboard.press("Escape");
  await page.fill("#filter", "prompts:>1");
  await page.keyboard.press("Enter");
  await openSheet();
  assert.deepEqual(await rows(), [
    ["Kept by the filter", "1", "$0.05", "33 s", "0 s", "0 of 1"],
    ["The others", "1", "$0.02", "5 s", "0 s", "0 of 1"],
  ]);
  await sheet().getByLabel("Table").uncheck();
  // A dot for each pull request, in each of the measures some hold.
  assert.equal(await sheet().locator("circle.dot").count(), 4);
  assert.match(await sheet().innerText(), /PERSON'S TIME\s+None on these pull requests\./i);
  assert.deepEqual(errors, []);
});
