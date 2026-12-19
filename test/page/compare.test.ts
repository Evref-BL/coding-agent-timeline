// The comparison sheet: the filter's count opens it, with the sessions the
// filter keeps against the others, by a person's turn and a merged pull
// request.
import assert from "node:assert/strict";
import { test } from "@playwright/test";
import { setUp, page, errors } from "./helpers.ts";

setUp();

const sheet = () => page.locator("#compare");
const filter = async (text: string) => {
  await page.fill("#filter", text);
  await page.press("#filter", "Enter");
};
const rows = async () =>
  (await sheet().locator("tbody tr").allInnerTexts()).map((r) => r.split("\t").map((c) => c.trim()));

test("the filter's count opens the sessions kept against the others", async () => {
  // No filter, no count to open it.
  assert.equal(await page.locator("button.filter-count").count(), 0);
  await filter("project:shop");
  await page.getByRole("button", { name: /sessions kept: compare them with the others/ }).click();
  await sheet().waitFor({ state: "visible" });
  const text = await sheet().innerText();
  assert.match(
    text,
    /Kept by the filter: 9 turns in 4 sessions, 2 merged pull requests, lasted: none settled, 2 waiting\. claude 89%/,
  );
  assert.match(text, /The others: 4 turns in 4 sessions, 0 merged pull requests\. claude 100%/);
  const all = await rows();
  assert.deepEqual(
    all.map((r) => r[0]),
    [
      "Cost at API prices",
      "Tokens",
      "Model requests",
      "Largest context",
      "Input read from the cache",
      "Agent's time",
      "Person's reply before it",
      "Time in slow calls and answers",
      "Turns that ran subagents",
      "Turns that asked the person",
      "Turns with a failed call",
      "Turns that made a failed call again, unchanged",
      "Edited turns whose checks passed",
      "Cost at API prices",
      "Cost per 100 changed lines",
      "Agent's time",
      "Person's time",
    ],
  );
  // Eight turns have an interval, the ninth on a model with no price left
  // out; four do not.
  assert.deepEqual(all[0].slice(1, 3), ["$0.016 ($0.004 to $1.08)", "$0.010"]);
  assert.equal(all[0][4], "8 · 4");
  assert.equal(all[1][4], "9 · 4");
  // The others worked on no merged pull request.
  assert.deepEqual(all[13].slice(1, 3), ["$0.035", "none"]);
  // A dashed tick where too few make no interval: the others' turns, but
  // for their replies and their share verified, as none replied or edited
  // the work; the five replies kept; the kept turns that edited the work,
  // too few to share; the two pull requests.
  assert.deepEqual(all[12].slice(1, 3), ["0%", "none"]);
  assert.equal(await sheet().locator("line.tick.few").count(), 11 + 1 + 1 + 4);
  assert.equal(await sheet().locator(".cmp-apart").count(), 0);
  // Its field sets the page's filter; Esc in it closes the sheet.
  await sheet().getByRole("searchbox").fill("prompts:>1");
  await sheet().getByRole("searchbox").press("Enter");
  assert.equal(await page.inputValue("#filter"), "prompts:>1");
  assert.match(await sheet().innerText(), /Kept by the filter: 8 turns in 3 sessions/);
  await sheet().getByRole("searchbox").press("Escape");
  assert.equal(await sheet().evaluate((d: HTMLDialogElement) => d.open), false);
  assert.equal(await page.inputValue("#filter"), "prompts:>1");
  assert.deepEqual(errors, []);
});
