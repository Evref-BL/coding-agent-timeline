// Compact lanes and Fit: a session and its many subagents on one screen,
// each still its own lane, and the layout from before given back.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "@playwright/test";
import { writePage } from "../../lib/build.ts";
import { setUp, page, errors, open, view, usePage, tmp, ROOT, tooltips, tooltip, starts, holds } from "./helpers.ts";

setUp();

const UID = "fafa0000-0000-4000-8000-000000000008",
  AGENTS = 33;

/** The fixture's page with one more session, which sent `n` subagents, each
 * running a Bash call and a Read at once, the Read failing. */
function fanOut(n = AGENTS) {
  const d = JSON.parse(fs.readFileSync(path.join(ROOT, "test", "fixture", "expected", "forges", "data.json"), "utf8"));
  d.built = "2026-11-05T12:00:00+00:00";
  const s = d.sessions.length,
    a = 200_000,
    p = d.prompts.length;
  d.sessions.push({ ...d.sessions[0], id: "fafa0000", uid: UID, title: "Fan-out", a, b: a + 1200, np: 1 });
  d.prompts.push({ ...d.prompts[0], id: "fafa0000-u001", s, t: a, e: 1200, x: "Look everywhere", n: 1 });
  const bash = d.tools.indexOf("Bash"),
    read = d.tools.indexOf("Read");
  for (let g = 0; g < n; g++) {
    const agent = d.agents.length,
      t = a + 10 + g * 30;
    d.agents.push([s, -1, `agent-fa${String(g).padStart(2, "0")}`]);
    // A subagent's call (1), the second failed (2).
    d.calls.push(t, 400, 0, s, 1, bash, 0, p, t, 400, 1, s, 3, read, 0, p);
    d.callAgents.push(agent + 1, agent + 1);
    d.agentPrompts.push({ id: `fafa0000-s${g}`, g: agent, t, x: `Look in part ${g + 1}`, n: 1 });
  }
  return writePage(tmp, JSON.stringify(d), path.join(tmp, "fan-out.html"));
}

/** The subagents of Fan-out whose lane shows in the timeline's height. */
const shown = async () =>
  new Set(
    (await tooltips({ width: 200, dx: 60, dy: 4, changes: true }))
      .filter((h) => h.t.includes("subagent of Fan-out"))
      .map((h) => h.t),
  ).size;

const openFanOut = async (height: number, n = AGENTS) => {
  await page.setViewportSize({ width: 1280, height });
  usePage(await open(fanOut(n) + "#ref=" + encodeURIComponent(`claude:${UID}`)));
  await page.locator("#zt").click();
};

test("Fit session puts a session and its 33 subagents on one screen, compact, and Restore gives back the layout", async () => {
  await openFanOut(1000);
  const range = (await view()).range;
  assert.equal(await shown(), 0);
  await page.locator("#fitS").click();
  assert.equal(await page.locator("#compact").isChecked(), true);
  assert.equal(await page.locator("#fitBtn").textContent(), "Restore");
  assert.equal(await page.locator("#fitNote").textContent(), "Compact on: its rows by kind do not fit");
  assert.equal(await shown(), AGENTS);
  // Each subagent's band shows the failed call over the other, and names it.
  const band = await tooltip(starts("Read · Files · subagent"), { dx: 4, dy: 2 });
  assert.ok(band, "no call in a subagent's band");
  assert.match(band.t, /✕[^]*1 other call here: Bash/);
  // Restore: rows by kind, the subagents' rows shut, the same range.
  await page.locator("#fitBtn").click();
  assert.equal(await page.locator("#compact").isChecked(), false);
  assert.equal(await page.locator("#fitBtn").textContent(), "Fit");
  assert.equal(await page.locator("#fitNote").textContent(), "");
  assert.equal(await shown(), 0);
  assert.deepEqual((await view()).range, range);
  assert.deepEqual(errors, []);
});

test("while compact, a lane's ☰ gives it its rows by kind, the others keeping their band", async () => {
  await openFanOut(1000);
  await page.locator("#fitS").click();
  const headers = () => tooltips({ width: 200, dx: 4, dy: 4, changes: true });
  const byKind = await tooltip(starts("Its calls by kind"), { width: 200, dx: 4, dy: 4, changes: true });
  assert.ok(byKind, "no ☰ on a lane header");
  await page.mouse.click(byKind.x, byKind.y);
  const after = await headers(),
    ys = after.filter((h) => h.t.startsWith("Its calls in one band")).map((h) => h.y);
  // One lane's button, met on each step down it.
  assert.ok(ys.length && Math.max(...ys) - Math.min(...ys) <= 20, ys.join(", "));
  assert.ok(after.some((h) => h.t.startsWith("Its calls by kind")));
  assert.deepEqual(errors, []);
});

test("in Compact, a session's subagents button is clear of its header's buttons", async () => {
  await openFanOut(1000);
  await page.locator("#fitS").click();
  const hits = (await tooltips({ width: 420, dx: 2, dy: 4 })).filter((h) =>
    h.t.startsWith("Close its subagents' rows"),
  );
  // Its widest row: the whole button, which none of the others covers.
  const widest = Math.max(0, ...hits.map((h) => hits.filter((o) => o.y === h.y).length * 2));
  assert.ok(widest >= 60, `the button answers on ${widest} px`);
  await page.mouse.click(hits[0].x, hits[0].y);
  assert.equal(await shown(), 0);
  assert.deepEqual(errors, []);
});

test("Fit session gives a session of the sessions' one lane a lane of its own, and Restore joins them again", async () => {
  await openFanOut(1000);
  const HEAD = { width: 420, dx: 4, changes: true };
  const one = async () => !!(await tooltip(holds("All sessions"), HEAD));
  const tap = async (said: string) => {
    const at = await tooltip(holds(said), HEAD);
    assert.ok(at, `no header's tooltip says ${said}`);
    await page.mouse.click(at.x, at.y);
  };
  await tap("Collapse · one lane for all the sessions");
  assert.ok(await one());
  await page.locator("#fitS").click();
  assert.equal(await one(), false);
  assert.equal(await shown(), AGENTS);
  await page.locator("#fitBtn").click();
  assert.ok(await one());
  assert.deepEqual(errors, []);
});

test("where even compact rows cannot fit, Fit says how much room they lack, and the lanes scroll", async () => {
  // The timeline keeps a height of its own in a short window: more subagents
  // than its compact rows can hold.
  await openFanOut(560, 80);
  await page.locator("#fitS").click();
  assert.equal(await page.locator("#compact").isChecked(), true);
  assert.match(
    (await page.locator("#fitNote").textContent())!,
    /^Even in Compact, its lanes are \d+ px taller than the timeline: scroll to see them all$/,
  );
  const s = await shown();
  assert.ok(s > 0 && s < 80, `${s} subagents shown`);
  await page.locator("#fitBtn").click();
  assert.equal(await page.locator("#fitNote").textContent(), "");
  assert.deepEqual(errors, []);
});

test("Fit keeps rows by kind where they fit, and the Compact choice across a reload", async () => {
  await page.locator("#fitBtn").click();
  assert.equal(await page.locator("#compact").isChecked(), false);
  assert.equal(await page.locator("#fitBtn").textContent(), "Restore");
  await page.locator("#fitBtn").click();
  await page.locator("#compact").check();
  await page.reload();
  await page.waitForFunction(() => document.querySelector("#stats")!.textContent.length > 0);
  assert.equal(await page.locator("#compact").isChecked(), true);
  // A range with no lane fits nothing, and says nothing.
  await page.fill("#from", "2026-10-01T00:00");
  await page.fill("#to", "2026-10-01T01:00");
  await page.locator("#to").press("Enter");
  const vz = await page.evaluate(() => localStorage.getItem("usage-timeline.vz"));
  await page.locator("#fitBtn").click();
  assert.equal(await page.locator("#fitNote").textContent(), "");
  assert.equal(await page.locator("#fitBtn").textContent(), "Fit");
  assert.equal(await page.evaluate(() => localStorage.getItem("usage-timeline.vz")), vz);
  assert.deepEqual(errors, []);
});

test("Shorter rows, at its shortest, says Compact puts more in view, until the rows change", async () => {
  const note = () => page.locator("#fitNote").textContent();
  const vz = () => page.evaluate(() => localStorage.getItem("usage-timeline.vz"));
  // Said as the rows reach the shortest, not a press later.
  for (let n = 0; n < 20 && !(await note()); n++) await page.locator("#vout").click();
  assert.equal(await note(), "Shortest rows: Compact puts more in view");
  assert.equal(await vz(), "0.6");
  await page.locator("#vin").click();
  assert.equal(await note(), "");
  // Taller rows, at the tallest, say nothing.
  for (let n = 0; n < 20; n++) await page.locator("#vin").click();
  assert.equal(await vz(), "4");
  assert.equal(await note(), "");
  for (let n = 0; n < 20 && !(await note()); n++) await page.locator("#vout").click();
  await page.locator("#vout").click();
  await page.locator("#vout").click();
  assert.equal(await note(), "Shortest rows: Compact puts more in view");
  // Compact on, it is said no more.
  await page.locator("#compact").check();
  assert.equal(await note(), "");
  await page.locator("#vout").click();
  assert.equal(await note(), "");
  assert.deepEqual(errors, []);
});

test("Fit says Compact on only where this Fit turned it on", async () => {
  await openFanOut(1000);
  await page.locator("#compact").check();
  await page.locator("#fitS").click();
  assert.equal(await page.locator("#fitBtn").textContent(), "Restore");
  assert.equal(await page.locator("#fitNote").textContent(), "");
  assert.deepEqual(errors, []);
});

test("Restore stays while the lanes are as Fit laid them out; a change to them says Fit again", async () => {
  const btn = () => page.locator("#fitBtn").textContent();
  await page.locator("#fitBtn").click();
  assert.equal(await btn(), "Restore");
  await page.locator("#vout").click();
  assert.equal(await btn(), "Fit");
  await page.locator("#fitBtn").click();
  assert.equal(await btn(), "Restore");
  await page.locator("#compact").check();
  assert.equal(await btn(), "Fit");
  await page.locator("#compact").uncheck();
  assert.deepEqual(errors, []);
});
