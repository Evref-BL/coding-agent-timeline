// Change…: what the reader leaves out or replaces before sharing, which
// Export, Play and a link hold, and which the page keeps showing as it is.
// test/changes.test.ts tests the changes themselves.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "@playwright/test";
import type { PageData } from "../../lib/data.ts";
import { writePage } from "../../lib/build.ts";
import { errors, open, page, press, ROOT, saveExport, setUp, tmp, usePage } from "./helpers.ts";

setUp();

const fixture = JSON.parse(
  fs.readFileSync(path.join(ROOT, "test", "fixture", "expected", "forges", "data.json"), "utf8"),
) as PageData;
const UID0 = fixture.sessions[0].uid!;
const at = async (ref: string, more = "") =>
  usePage(await open(path.join(tmp, "timeline.html") + "#ref=" + encodeURIComponent(ref) + more));
const dialog = () => page.locator("#changeDialog");
/** The export of all the page holds, as Export saves it. */
async function shared(name: string) {
  await press("All");
  await page.locator("#expBtn").click();
  return (await saveExport(name))[0];
}

test("Change… replaces a turn's texts in what is shared, and the page shows them as they are", async () => {
  const p = fixture.prompts.find((x) => x.a && x.mx?.length && x.s === 0)!;
  await at(`claude:${UID0}/${p.id}`);
  await page.locator("#panel #change").click();
  await dialog().waitFor();
  await dialog().getByLabel("Prompt", { exact: true }).fill("A prompt, rewritten");
  await dialog().getByLabel("Message 1", { exact: true }).fill("A message, rewritten");
  await dialog().locator(".field", { hasText: "Answer" }).getByLabel("Leave it out").check();
  await page.locator("#changeSave").click();
  assert.ok(!(await dialog().count()), "Save closes it");
  assert.equal(await page.evaluate(() => document.activeElement?.id), "change");
  assert.equal(await page.locator("#change").innerText(), "Changed…");
  assert.equal(
    await page.locator("#panel .changed").innerText(),
    "In what you share: Prompt replaced, Message replaced, Answer left out, “Add the price list 💶” replaced, “Looking at the shop fir…” replaced.",
  );
  // Opened again, the dialog holds what was saved.
  await page.locator("#panel #change").click();
  assert.equal(await dialog().getByLabel("Message 1", { exact: true }).inputValue(), "A message, rewritten");
  await page.locator("#changeCancel").click();
  // The page shows the turn as it is.
  assert.ok((await page.locator("#panel").innerText()).includes(p.x));
  // Export holds the change, and lists it with a way to undo it.
  let data = await shared("changed.html");
  let q = data.prompts.find((x) => x.id === p.id)!;
  assert.deepEqual([q.x, q.a, q.mx![0]], ["A prompt, rewritten", undefined, [p.mx![0][0], "A message, rewritten"]]);
  assert.match(await page.locator("#expChanged").innerText(), /Prompt replaced, Message replaced, Answer left out/);
  await page.locator("#expChanged button").click();
  assert.ok(!(await page.locator("#expChanged").count()));
  data = (await saveExport("unchanged.html"))[0];
  q = data.prompts.find((x) => x.id === p.id)!;
  assert.deepEqual([q.x, q.a], [p.x, p.a]);
  assert.deepEqual(errors, []);
});

test("the words changed in a text are changed elsewhere where they are ticked", async () => {
  const p = fixture.prompts.find((x) => x.x === "Add the price list 💶")!;
  await at(`claude:${UID0}/${p.id}`);
  await page.locator("#panel #change").click();
  await dialog().getByLabel("Prompt", { exact: true }).fill("Add the cost list 💶");
  const answer = p.a!.replace("price list is in", "cost sheet was added");
  await dialog().getByLabel("Answer", { exact: true }).fill(answer);
  const words = dialog().locator(".elsewhere label");
  const ticks = () =>
    words.evaluateAll((all) => all.map((l) => [l.textContent!.trim(), l.querySelector("input")!.checked]));
  // A common word is not ticked; a phrase is.
  assert.deepEqual(await ticks(), [
    ["“price” → “cost”", false],
    ["“price list is in” → “cost sheet was added”", true],
  ]);
  await words.nth(0).locator("input").check();
  await words.nth(1).locator("input").uncheck();
  // Typing on keeps what was ticked.
  await dialog().getByLabel("Answer", { exact: true }).fill(answer.replace("added", "added today"));
  assert.deepEqual(await ticks(), [
    ["“price” → “cost”", true],
    ["“price list is in” → “cost sheet was added today”", false],
  ]);
  await dialog().getByLabel("Answer", { exact: true }).fill(answer);
  await page.locator("#changeSave").click();
  // Opened again, the dialog holds what was ticked.
  await page.locator("#panel #change").click();
  assert.deepEqual(await ticks(), [
    ["“price” → “cost”", true],
    ["“price list is in” → “cost sheet was added”", false],
  ]);
  await page.locator("#changeCancel").click();
  const data = await shared("elsewhere.html");
  const q = data.prompts.find((x) => x.id === p.id)!;
  assert.deepEqual([q.x, q.a, q.mx], ["Add the cost list 💶", answer, p.mx]);
  // Elsewhere, as words: a commit's subject and a call's command, not prices.md.
  assert.ok(data.commits.some((c) => c[3] === "Add the cost list"));
  assert.ok(data.details.includes("git commit -am 'Add the cost list'"));
  assert.ok(data.details.includes("prices.md"));
  assert.deepEqual(errors, []);
});

test("messages of one text are one field, and a session's title left out is said so", async () => {
  const p = fixture.prompts.find((x) => x.x === "Add the price list 💶")!;
  const [t, m] = p.mx![0];
  const twice = {
    ...fixture,
    built: "2026-11-05T12:00:00+00:00",
    prompts: fixture.prompts.map((x) =>
      x === p
        ? {
            ...x,
            x: "Ask Bob Smith today",
            a: "then Bob said hi",
            mx: [[t, m] as [number, string], [t + 1, m] as [number, string]],
          }
        : x,
    ),
  };
  const file = writePage(tmp, JSON.stringify(twice), path.join(tmp, "messages.html"));
  usePage(await open(file + "#ref=" + encodeURIComponent(`claude:${UID0}/${p.id}`)));
  await page.locator("#panel #change").click();
  await dialog().getByLabel("Messages 1 and 2", { exact: true }).fill("Looking at the store first.");
  // A word changed in two texts is one line, whatever spaces it took with it.
  await dialog().getByLabel("Prompt", { exact: true }).fill("Ask Smith today");
  await dialog().getByLabel("Answer", { exact: true }).fill("then X said hi");
  assert.deepEqual(
    await dialog()
      .locator(".elsewhere label")
      .evaluateAll((all) => all.map((l) => [l.textContent!.trim(), l.querySelector("input")!.checked])),
    [
      ["“Bob” taken out", true],
      ["“shop” → “store”", false],
    ],
  );
  await page.locator("#changeSave").click();
  const data = await shared("messages.html");
  assert.deepEqual(
    data.prompts.find((x) => x.id === p.id)!.mx!.map(([, x]) => x),
    ["Looking at the store first.", "Looking at the store first."],
  );
  usePage(await open(file + "#ref=" + encodeURIComponent(`claude:${UID0}`)));
  await page.locator("#panel #change").click();
  await dialog().getByLabel("Leave it out").check();
  await page.locator("#changeSave").click();
  assert.equal(await page.locator("#panel .changed").innerText(), "In what you share: Title left out.");
  assert.deepEqual(errors, []);
});

test("a pull request left out is in no export or film, nor named by its marker or a call", async () => {
  // Its title is a commit's subject, which a call's command quotes.
  const pr = fixture.prs.find((x) => fixture.details.some((d) => d.includes(x.x)))!;
  await at(pr.u, "&mark=" + encodeURIComponent(pr.u));
  await page.locator("#panel #change").click();
  await dialog().getByLabel("Leave the pull request out").check();
  assert.ok(await dialog().locator("textarea").isDisabled());
  await page.locator("#changeSave").click();
  assert.equal(await page.locator("#panel .changed").innerText(), "In what you share: Left out.");
  // Opened again, the page keeps it.
  await at(pr.u);
  assert.equal(await page.locator("#change").innerText(), "Changed…");
  const data = await shared("no-pr.html");
  assert.ok(!data.prs.some((x) => x.u === pr.u));
  assert.equal(data.prs.length, fixture.prs.length - 1);
  assert.ok(!JSON.stringify(data).includes(pr.x), "its title is nowhere");
  assert.deepEqual(
    data.init!.markers!.map((m) => m.n),
    ["Marker 1"],
  );
  await page.keyboard.press("Escape");
  await page.locator("#playBtn").click();
  const film = page.locator("dialog.filmView");
  await film.locator(".words summary").click();
  await film.locator(".words li").first().waitFor();
  assert.ok(!(await film.innerText()).includes(pr.x));
  assert.deepEqual(errors, []);
});

test("a message left out shows as it was, and a marker on the turn changed is named apart", async () => {
  const p = fixture.prompts.find((x) => x.mx?.length && x.s === 0)!,
    ref = `claude:${UID0}/${p.id}`;
  await at(ref, "&mark=" + encodeURIComponent(ref));
  await page.locator("#panel #change").click();
  const message = dialog().locator(".field", { hasText: "Message 1" });
  await message.getByLabel("Leave it out").check();
  await page.locator("#changeSave").click();
  assert.equal(await page.locator("#panel .changed").innerText(), "In what you share: Message left out.");
  // Opened again, it is left out; unticked, its box holds it as it was.
  await page.locator("#panel #change").click();
  assert.ok(await message.getByLabel("Leave it out").isChecked());
  await message.getByLabel("Leave it out").uncheck();
  assert.equal(await message.locator("textarea").inputValue(), p.mx![0][1]);
  await page.locator("#changeCancel").click();
  const data = await shared("no-message.html");
  const q = data.prompts.find((x) => x.id === p.id)!;
  assert.deepEqual([q.x, q.mx![0]], [p.x, [p.mx![0][0], ""]]);
  // The name the page gave its marker quotes the turn.
  assert.deepEqual(
    data.init!.markers!.map((m) => m.n),
    ["Marker 1"],
  );
  assert.deepEqual(errors, []);
});

test("a marker whose name quotes a text the export leaves out is named apart", async () => {
  const pr = fixture.prs[0];
  await at(pr.u, "&mark=" + encodeURIComponent(pr.u));
  await press("All");
  await page.locator("#expBtn").click();
  await page.locator("[data-keep=subjects]").uncheck();
  const data = (await saveExport("no-titles.html"))[0];
  assert.ok(!data.prs.some((x) => x.x));
  assert.deepEqual(
    data.init!.markers!.map((m) => m.n),
    ["Marker 1"],
  );
  assert.deepEqual(errors, []);
});

test("a pull request left out is put back by unticking it", async () => {
  const pr = fixture.prs[0];
  await at(pr.u);
  for (const leave of [true, false]) {
    await page.locator("#panel #change").click();
    await dialog().getByLabel("Leave the pull request out").setChecked(leave);
    assert.equal(await dialog().locator("textarea").isDisabled(), leave);
    if (!leave) assert.equal(await dialog().locator("textarea").inputValue(), pr.x);
    await page.locator("#changeSave").click();
  }
  assert.equal(await page.locator("#change").innerText(), "Change…");
  assert.ok(!(await page.locator("#panel .changed").count()));
  assert.deepEqual(errors, []);
});

test("a change that finds nothing is said not made", async () => {
  const ref = `claude:${UID0}/${fixture.prompts.find((x) => x.s === 0)!.id}`;
  await page.evaluate(
    (ref) =>
      localStorage.setItem("usage-timeline.changes", JSON.stringify([{ ref, find: "no such words", text: "x" }])),
    ref,
  );
  await at(ref);
  assert.equal(
    await page.locator("#panel .changed").innerText(),
    "Not made, as it finds nothing here: “no such words” replaced.",
  );
  assert.deepEqual(errors, []);
});

test("Cancel and Esc change nothing", async () => {
  await at(`claude:${UID0}`);
  for (const close of [() => page.locator("#changeCancel").click(), () => page.keyboard.press("Escape")]) {
    await page.locator("#panel #change").click();
    await dialog().getByLabel("Title").fill("Another title");
    await close();
    assert.ok(!(await dialog().count()));
    assert.equal(await page.locator("#change").innerText(), "Change…");
    assert.equal(await page.evaluate(() => document.activeElement?.id), "change");
  }
  assert.deepEqual(errors, []);
});
