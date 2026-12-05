// The page in a browser, on the fixture's data: what it shows in each view
// is to stay what test/fixture/expected/page.json holds, its controls are to
// work, its export to open on its own, and nothing it runs to throw.
// UPDATE_EXPECTED=1 rewrites page.json when a change is meant to change it.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import zlib from "node:zlib";
import { chromium } from "playwright";
import { writePage } from "../../lib/build.js";

const ROOT = path.resolve(import.meta.dirname, "..", "..");
const EXPECTED = path.join(ROOT, "test", "fixture", "expected", "page.json");
const UPDATE = process.env.UPDATE_EXPECTED === "1";
const NOW = new Date("2026-11-05T12:00:00Z");

let tmp, browser, context, page, errors;
const shown = {};

before(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "coding-agent-timeline-page-"));
  const data = JSON.parse(fs.readFileSync(path.join(ROOT, "test", "fixture", "expected", "forges", "data.json"), "utf8"));
  data.built = "2026-11-05T12:00:00+00:00";
  writePage(tmp, JSON.stringify(data));
  browser = await chromium.launch();
  context = await browser.newContext({ viewport: { width: 1400, height: 900 }, locale: "en-GB", timezoneId: "Europe/Paris",
    acceptDownloads: true });
  page = await open(path.join(tmp, "timeline.html"));
});

after(async () => {
  await browser?.close();
  fs.rmSync(tmp, { recursive: true, force: true });
  if (UPDATE) fs.writeFileSync(EXPECTED, JSON.stringify(shown, null, 1) + "\n");
});

/** A page opened at NOW, its errors kept. */
async function open(file) {
  const p = await context.newPage();
  errors = [];
  p.on("pageerror", (e) => errors.push(String(e)));
  p.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  await p.clock.setFixedTime(NOW);
  await p.goto("file://" + file);
  await p.waitForFunction(() => document.querySelector("#stats").textContent.length > 0);
  return p;
}

/** What the page shows outside its canvases, once the counts and search it
 * puts off a moment are done. */
const view = (p = page) => p.evaluate(async () => {
  await new Promise((done) => setTimeout(done, 400));
  await new Promise((done) => requestAnimationFrame(done));
  const text = (sel) => document.querySelector(sel).innerText;
  return { sub: text("#sub"), stats: text("#stats"), panel: text("#panel"), range: [document.querySelector("#from").value, document.querySelector("#to").value] };
});

/** Records what the page shows under `name`, and checks it against page.json. */
async function expectView(name, got) {
  got ??= await view();
  shown[name] = got;
  if (!UPDATE) assert.deepEqual(got, JSON.parse(fs.readFileSync(EXPECTED, "utf8"))[name], `the page's ${name} view differs`);
  assert.deepEqual(errors, []);
}

/** The tooltips the timeline shows, by where the pointer was: the pointer
 * moved over it in small steps, in the page. */
const tooltips = () => page.evaluate(() => {
  const tl = document.querySelector("#tl"), tip = document.querySelector("#tip");
  const box = tl.getBoundingClientRect(), found = [];
  for (let y = box.top + 2; y < box.bottom; y += 3) {
    for (let x = box.left + 2; x < box.right; x += 6) {
      tl.dispatchEvent(new PointerEvent("pointermove", { clientX: x, clientY: y, bubbles: true }));
      if (!tip.hidden && tip.innerText) found.push({ x, y, t: tip.innerText });
    }
  }
  tl.dispatchEvent(new PointerEvent("pointerleave"));
  return found;
});

const press = (name) => page.locator(`#presets button:text-is("${name}")`).click();

test("it opens on the last week, and each range shows its own counts", async () => {
  await expectView("open");
  for (const name of ["All", "Day", "Hour", "Week"]) {
    await press(name);
    await expectView(name);
  }
});

test("a project, the subagents and the notifications filter what it counts", async () => {
  await press("All");
  await page.selectOption("#project", { label: "lab" });
  await expectView("project lab");
  await page.selectOption("#project", { index: 0 });
  await page.uncheck("#side");
  await expectView("no subagents");
  await page.check("#side");
  await page.check("#notes");
  await expectView("notifications");
  await page.uncheck("#notes");
});

test("a search keeps what it finds, in what its scope names", async () => {
  await press("All");
  await page.fill("#q", "image_start");
  await page.locator("#q").press("Enter");
  await expectView("search");
  await page.click("#scopeBtn");
  assert.equal(await page.locator("#scopePop").isVisible(), true);
  await expectView("search scope", { pop: await page.locator("#scopePop").innerText() });
  await page.keyboard.press("Escape");
  await page.fill("#q", "");
  await page.locator("#q").press("Enter");
});

test("the lanes' order has its choices", async () => {
  await page.click("#ordBtn");
  assert.equal(await page.locator("#ordPop").isVisible(), true);
  await expectView("order", { pop: await page.locator("#ordPop").innerText() });
  await page.keyboard.press("Escape");
});

test("a prompt opens its turn, with the agent's answer", async () => {
  await press("All");
  const at = (await tooltips()).find((h) => h.t.startsWith("Prompt") && h.t.includes("Add the price list 💶"));
  assert.ok(at, "no prompt's tooltip names Add the price list");
  await page.mouse.click(at.x, at.y);
  const panel = await page.locator("#panel").innerText();
  assert.match(panel, /Add the price list 💶/);
  assert.match(panel, /Done: the price list is in, and pull request 7 holds it\./);
  assert.deepEqual(errors, []);
});

test("the calls' tooltips name their tool, what it acted on and why it failed", async () => {
  // The Pharo session's half hour, where each call has room of its own.
  await page.fill("#from", "2026-11-03T15:00");
  await page.fill("#to", "2026-11-03T15:35");
  await page.locator("#to").press("Enter");
  const tips = (await tooltips()).map((h) => h.t).join("\n");
  for (const said of ["pharo · evaluate · Pharo", "a := 3 + 4.", "pharo · method_compile", "Parser>>parse, Parser>>next:",
    "MessageNotUnderstood: Parser>>tokens", "ParserTest", "image lab-dev", "glab mr create --fill", "declined",
    "Context compacted · asked for", "120k tokens before it", "API error · ECONNRESET", "attempt 1 of 10 retries"]) {
    assert.ok(tips.includes(said), `no tooltip says ${said}`);
  }
  assert.deepEqual(errors, []);
});

test("the worktime ends a turn at the main agent's work, never past the next prompt", async () => {
  // The report's session in two turns, its second at 600 s. The first ends
  // at 590 s, but a call of its own runs to 780 s; a subagent's call of the
  // second runs to 3000 s, past the session's last message, at 1920 s.
  const data = JSON.parse(fs.readFileSync(path.join(ROOT, "test", "fixture", "expected", "report", "data.json"), "utf8"));
  data.built = "2026-11-05T12:00:00+00:00";
  data.prompts[0].e = 590;
  data.prompts.push({ ...data.prompts[0], t: 600, e: 1920, x: "Start the image again", tk: [0, 0, 0, 0, 0], c: 0, mr: undefined, cx: undefined });
  for (let j = 0; j < data.calls.length; j += 8) if (data.calls[j] >= 600) data.calls[j + 7] = 1;
  const testRun = data.calls.findIndex((v, j) => j % 8 === 0 && v === 180);
  data.calls[testRun + 1] = 6000;
  data.calls.push(1890, 11100, 4, 0, 1, 0, 0, 1);
  data.depth.args.push(null);
  data.depth.answers.push(null);
  const file = path.join(tmp, "report-turns.html");
  writePage(tmp, JSON.stringify(data), file);
  const main = page;
  page = await open(file);
  try {
    // 600 s, then 1320 s less the 240 s it waited for an answer.
    assert.match((await view()).panel, /Session length\n32 min\nAgent worktime\n28 min\n/);
    // A compaction opens the turn it came in: the second.
    await page.fill("#from", "2026-11-03T15:10");
    await page.fill("#to", "2026-11-03T15:14");
    await page.locator("#to").press("Enter");
    const at = (await tooltips()).find((h) => h.t.startsWith("Context compacted"));
    assert.ok(at, "no tooltip says Context compacted");
    await page.mouse.click(at.x, at.y);
    const panel = await page.locator("#panel").innerText();
    assert.match(panel, /^Parser loader\n[^]*Start the image again/);
    assert.match(panel, /Agent worktime\n18 min\n[^]*Waiting for your answers\n4 min\n[^]*Compactions\n1 · asked for\n/);
    assert.deepEqual(errors, []);
  } finally {
    await page.close();
    page = main;
  }
});

test("an export is a page of its own, holding only what its view shows", async () => {
  await press("All");
  await page.selectOption("#project", { label: "shop" });
  // Where the browser has no save dialog, the export downloads.
  await page.evaluate(() => { window.showSaveFilePicker = undefined; });
  await page.click("#expBtn");
  assert.equal(await page.locator("#expPop").isVisible(), true);
  const [download] = await Promise.all([page.waitForEvent("download"), page.click("#expSave")]);
  const file = path.join(tmp, download.suggestedFilename());
  await download.saveAs(file);
  // Its preview runs in a frame over the page.
  if (!(await page.locator("#expPop").isVisible())) await page.click("#expBtn");
  await page.click("#expPreview");
  await page.frameLocator(".expView iframe").locator("#stats").filter({ hasText: /\S/ }).waitFor();
  await page.locator('.expView [data-a="close"]').click();
  assert.deepEqual(errors, []);
  const main = page;
  page = await open(file);
  try {
    await expectView("export");
    assert.match((await view()).sub, /^3 sessions · /);
  } finally {
    await page.close();
    page = main;
  }
  await page.selectOption("#project", { index: 0 });
});

test("the page runs its own script, and nothing its data brings", async () => {
  const ran = await page.evaluate(async () => {
    document.body.insertAdjacentHTML("beforeend", '<img src="data:," onerror="window.ran = 1" hidden>');
    await new Promise((done) => setTimeout(done, 200));
    return window.ran;
  });
  assert.equal(ran, undefined);
  assert.ok(errors.length && errors.every((e) => /Content Security Policy/.test(e)), errors.join("\n"));
  errors.length = 0;
});

/** The data of the export the dialog saves, and where it saved it. */
async function saveExport(name) {
  await page.evaluate(() => { window.showSaveFilePicker = undefined; });
  const [download] = await Promise.all([page.waitForEvent("download"), page.click("#expSave")]);
  const file = path.join(tmp, name);
  await download.saveAs(file);
  const html = fs.readFileSync(file, "utf8"), start = html.indexOf('<script type="text/plain" id="data">') + 36;
  return [JSON.parse(zlib.gunzipSync(Buffer.from(html.slice(start, html.indexOf("</script>", start)), "base64")).toString("utf8")),
    file, download.suggestedFilename()];
}

test("a report opens on its session, and its call shows its arguments and answer", async () => {
  const data = JSON.parse(fs.readFileSync(path.join(ROOT, "test", "fixture", "expected", "report", "data.json"), "utf8"));
  data.built = "2026-11-05T12:00:00+00:00";
  data.details[7] = "git commit -m '[redacted secret]'";
  const report = path.join(tmp, "report-cccc3333.html");
  writePage(tmp, JSON.stringify(data), report);
  const main = page;
  page = await open(report);
  try {
    const opened = await view();
    assert.deepEqual(opened.range, ["2026-11-03T14:59", "2026-11-03T15:33"]);
    assert.match(opened.sub, / · a session's report$/);
    assert.match(opened.panel, /This machine\n[^]*Agent\nClaude Code 2\.1\.0 \(claude-desktop\)/i);
    assert.match(opened.panel, /lab-tools · Versions\n[^]*Image\n~\/\.lab\/images\/dev\/dev\.image/i);
    assert.match(opened.panel, /lab-tools · Debug log\nMessageNotUnderstood: Parser>>tokens/i);
    // How long the agent worked, and what got in its way.
    assert.match(opened.panel, /Agent work\nSession length\n32 min\nAgent worktime\n28 min\nIn tool calls\n1 min 48 s · 6% of it\nWaiting for your answers\n4 min\n/i);
    assert.match(opened.panel, /Compactions\n1 · asked for\nAPI errors\n1 · ECONNRESET\n/i);
    assert.match(opened.stats, /\n28 min\s*agent worktime\n/i);
    const at = (await tooltips()).find((h) => h.t.includes("method_compile"));
    assert.ok(at, "no call's tooltip names method_compile");
    await page.mouse.click(at.x, at.y);
    const panel = await page.locator("#panel").innerText();
    assert.match(panel, /Arguments\s+image: lab-dev\nclass: Parser\nsource: \["parse \^ self","next: n \^ n"\]/i);
    assert.match(panel, /Answer\s+Error: MessageNotUnderstood: Parser>>tokens/i);

    // Its export keeps only what holds nothing private, unless ticked.
    await page.click("#expBtn");
    const keep = await page.locator("#expPop [data-keep]").evaluateAll((boxes) => boxes.map((b) => [b.dataset.keep, b.checked]));
    assert.deepEqual(keep, [["prompts", false], ["answers", false], ["titles", false], ["branches", false], ["details", true],
      ["fails", true], ["depth", false], ["logs", false]]);
    assert.match(await page.locator("#expPop .warn").innerText(),
      /^A report is for the maintainers you send it to, never for a public issue, .* 1 string shaped like a secret, an email or a name is blanked: a best effort/);
    const [plain, file, name] = await saveExport("report-export.html");
    assert.match(name, /^report-cccc3333-20261103-1459-20261103-1533\.html$/);
    assert.equal(plain.report, 1);
    assert.equal(plain.calls.length, data.calls.length);
    assert.equal("depth" in plain, false);
    assert.deepEqual(plain.prompts.map((p) => [p.x, p.a, p.br]), [["", undefined, ""]]);
    assert.deepEqual(plain.sessions.map((s) => s.title), ["Session cccc3333"]);
    assert.deepEqual(plain.left, ["prompts", "answers", "titles", "branches", "depth", "logs"]);
    assert.deepEqual(plain.evidence, data.evidence.filter((x) => x.facts));
    // The compactions and the API's errors, from the export's start.
    const shift = ([t, ...rest]) => [t - (plain.t0 - data.t0), ...rest];
    assert.deepEqual([plain.compactions, plain.apiErrors], [data.compactions.map(shift), data.apiErrors.map(shift)]);
    assert.deepEqual(plain.prompts.map((p) => [p.mr, p.cx]), data.prompts.map((p) => [p.mr, p.cx]));
    assert.ok(plain.details.includes("rm -rf build"));

    // Ticked, a call's arguments and answer go with the calls in range.
    await page.fill("#from", "2026-11-03T15:01");
    await page.fill("#to", "2026-11-03T15:10");
    await page.locator("#to").press("Enter");
    await page.click("#expBtn");
    if (!(await page.locator("#expPop").isVisible())) await page.click("#expBtn");
    await page.check('#expPop [data-keep="depth"]');
    const [deep] = await saveExport("report-export-deep.html");
    assert.deepEqual(deep.depth.args, data.depth.args.slice(1, 6));
    assert.deepEqual(deep.depth.answers, data.depth.answers.slice(1, 6));
    assert.deepEqual(deep.left, ["prompts", "answers", "titles", "branches", "logs"]);
    assert.deepEqual([deep.compactions, deep.apiErrors], [[], []]);
    assert.deepEqual(errors, []);

    const shared = await open(file);
    try {
      assert.match((await view(shared)).sub,
        / · a session's report, without prompt text, agent answers, session titles, branch names, each call's arguments and answer, logs from this machine$/);
      // It opens on the call picked when it was saved.
      await shared.locator("#panel").getByText("Close", { exact: true }).click();
      assert.match((await view(shared)).panel, /Logs\n+The logs from the machine are left out of this report\./i);
    } finally {
      await shared.close();
    }
  } finally {
    await page.close();
    page = main;
  }
});

test("the cards' buttons collapse and expand each group a step, and open a session's subagents", async () => {
  // Session A's first hour, its subagent's call among its own.
  await page.fill("#from", "2026-11-02T09:58");
  await page.fill("#to", "2026-11-02T10:30");
  await page.locator("#to").press("Enter");
  // The tooltips on the cards, where the buttons are.
  const cards = () => page.evaluate(() => {
    const tl = document.querySelector("#tl"), tip = document.querySelector("#tip"), box = tl.getBoundingClientRect(), found = [];
    for (let y = box.top + 2; y < box.bottom; y += 3) for (let x = box.left + 2; x < box.left + 420; x += 4) {
      tl.dispatchEvent(new PointerEvent("pointermove", { clientX: x, clientY: y, bubbles: true }));
      if (!tip.hidden && tip.innerText && found.at(-1)?.t !== tip.innerText) found.push({ x, y, t: tip.innerText });
    }
    tl.dispatchEvent(new PointerEvent("pointerleave"));
    return found;
  });
  const says = async (said) => (await cards()).some((h) => h.t.includes(said));
  const tap = async (said) => {
    const at = (await cards()).find((h) => h.t.includes(said));
    assert.ok(at, `no card's tooltip says ${said}`);
    await page.mouse.click(at.x, at.y);
  };
  await tap("Open its subagents' rows");
  assert.ok(await says("Look around · subagent of Price list"), "no row for the subagent");
  assert.ok((await tooltips()).some((h) => h.t.startsWith("Grep · Files · subagent")), "the subagent's call is not in view");
  // What it was told, marked in its row, opens its turn.
  const told = (await tooltips()).find((h) => h.t.startsWith("Subagent prompt"));
  assert.ok(told, "no subagent prompt in its row");
  assert.match(told.t, /Look around[^]*Find the totals[^]*The totals are in prices\.md\./);
  await page.mouse.click(told.x, told.y);
  assert.match(await page.locator("#panel").innerText(), /^↳ Look around\n+Subagent prompt[^]*Find the totals[^]*The totals are in prices\.md\.[^]*Grep/);
  await page.keyboard.press("Escape");
  // Its card opens the call that started it.
  await tap("Look around · subagent of Price list");
  assert.match(await page.locator("#panel").innerText(), /Agent[^]*Look around/);
  // Its arguments and answer are in its session's report.
  assert.match(await page.locator("#panel").innerText(), /Its session's report holds them\.\n+coding-agent-timeline report --session aaaa1111 --open/);
  await page.keyboard.press("Escape");
  // The exports keep its rows open.
  await page.click("#expBtn");
  const [data] = await saveExport("subagents.html");
  assert.deepEqual([data.init.subs, data.agents.length, data.callAgents.filter(Boolean).length], [["aaaa1111"], 1, 1]);
  await page.keyboard.press("Escape");
  if (await page.locator("#expPop").isVisible()) await page.click("#expBtn");
  // Sessions: their subagents' rows, a lane each, one lane for all, the
  // header only, and back.
  await tap("Collapse · the sessions without their subagents' rows");
  assert.equal(await says("subagent of"), false);
  await tap("Collapse · one lane for all the sessions");
  assert.equal(await says("Open its subagents' rows"), false);
  assert.ok(await says("All sessions · 1 session in view"));
  assert.ok((await tooltips()).some((h) => h.t.startsWith("Grep · Files · subagent")), "the joined lane holds no call");
  await tap("Collapse · no lane for the sessions, only this header");
  assert.equal(await says("All sessions"), false);
  assert.ok(await says("Fully collapsed"));
  // The header brings back what the group held.
  await tap("Expand this group");
  assert.ok(await says("All sessions · 1 session in view"));
  await tap("Expand · a lane for each session");
  await tap("Expand · each session's subagents in rows of their own");
  assert.ok(await says("Look around · subagent of Price list"));
  assert.ok(await says("Fully expanded"));
  await tap("Collapse · the sessions without their subagents' rows");
  // The repositories and the images: one lane for all, a lane each. A
  // double click on a button is two clicks, and zooms nothing.
  await press("All");
  const range = (await view()).range, plus = (await cards()).find((h) => h.t.includes("Expand · a lane for each repository"));
  await page.mouse.dblclick(plus.x, plus.y);
  assert.deepEqual((await view()).range, range);
  await tap("Collapse · one lane for all the repositories");
  for (const [one, many, all] of [["repository", "repositories", "All repositories"], ["image", "images", "Running at once"]]) {
    await tap(`Expand · a lane for each ${one}`);
    await tap(`Collapse · one lane for all the ${many}`);
    assert.ok(await says(`Expand · a lane for each ${one}`));
    // Only its header, as the sessions'.
    const lanes = (await cards()).length;
    await tap(`Collapse · no lane for the ${many}, only this header`);
    assert.ok(await says(`Expand · one lane for all the ${many}`));
    assert.ok((await cards()).length < lanes, `the ${many} still show a lane`);
    await tap(`Expand · one lane for all the ${many}`);
    assert.ok(await says(`Expand · a lane for each ${one}`));
  }
  assert.deepEqual(errors, []);
});

test("a cost at API prices says the list prices it rests on, and where they come from", async () => {
  const tip = await page.locator("#sub span", { hasText: "at API prices" }).getAttribute("title");
  assert.match(tip, /claude-haiku-4-5: \$1 \/ \$5 \/ \$0\.10\n[^]*From https:\/\/platform\.claude\.com\/docs\/en\/about-claude\/pricing$/);
  assert.match(await page.locator(".stat", { hasText: "at API prices" }).getAttribute("title"), /^What the turns started in view [^]*From https:/);
});

test("a turn steps to every turn of its session, or to your prompts only", async () => {
  await page.keyboard.press("Escape");
  await page.fill("#from", "2026-11-02T10:14");
  await page.fill("#to", "2026-11-02T10:23");
  await page.locator("#to").press("Enter");
  const coffee = (await tooltips()).find((h) => h.t.startsWith("Prompt") && h.t.includes("and the coffee"));
  assert.ok(coffee, "no prompt's tooltip names and the coffee");
  await page.mouse.click(coffee.x, coffee.y);
  const panel = () => page.locator("#panel").innerText();
  // Next: the notification's turn, hidden as notifications are, then back.
  await page.click("#nx");
  assert.match(await panel(), /Notification[^]*Background command "npm run build" completed/);
  await page.click("#pv");
  assert.match(await panel(), /and the coffee/);
  // Prompt →: past the notification, to your next prompt; ⇧← back.
  await page.click("#np");
  assert.match(await panel(), /line one/);
  await page.keyboard.press("Shift+ArrowLeft");
  assert.match(await panel(), /and the coffee/);
  await page.keyboard.press("ArrowRight");
  assert.match(await panel(), /Background command/);
  await page.keyboard.press("Escape");
});

test("an agent's message and its answer read on the timeline, and open their turn", async () => {
  await page.fill("#from", "2026-11-02T09:59");
  await page.fill("#to", "2026-11-02T10:02");
  await page.locator("#to").press("Enter");
  const tips = await tooltips(), said = tips.find((h) => h.t.startsWith("Agent message"));
  assert.ok(said, "no message's tooltip");
  assert.match(said.t, /Looking at the shop first\.[^]*click for its turn/);
  assert.ok(tips.some((h) => h.t.startsWith("Answer") && h.t.includes("Done: the price list is in")), "no answer's tooltip");
  await page.mouse.click(said.x, said.y);
  assert.match(await page.locator("#panel").innerText(), /MESSAGES · 1\n10:00:03\nLooking at the shop first\./);
  assert.equal(await page.locator("#panel li.on .said").innerText(), "Looking at the shop first.");
  await page.keyboard.press("Escape");
  assert.deepEqual(errors, []);
});

/** How many pixels of the accent colour each point has around it, on the
 * timeline. */
const accentNear = (pts, r = 6) => page.evaluate(([pts, r]) => {
  const tl = document.querySelector("#tl"), box = tl.getBoundingClientRect(), k = tl.width / box.width, ctx = tl.getContext("2d");
  const [ar, ag, ab] = getComputedStyle(document.documentElement).getPropertyValue("--accent").trim().match(/\w\w/g).map((h) => parseInt(h, 16));
  return pts.map(({ x, y }) => {
    const d = ctx.getImageData(Math.round((x - box.left - r) * k), Math.round((y - box.top - r) * k), Math.round(2 * r * k), Math.round(2 * r * k)).data;
    let n = 0;
    for (let i = 0; i < d.length; i += 4) if (Math.abs(d[i] - ar) < 14 && Math.abs(d[i + 1] - ag) < 14 && Math.abs(d[i + 2] - ab) < 14) n++;
    return n;
  });
}, [pts, r]);

test("the legend keeps each mark with what it belongs to", async () => {
  const groups = await page.locator("#legend .grp").evaluateAll((gs) => gs.map((g) => [g.querySelector("b").innerText, [...g.querySelectorAll(":scope > span")].map((s) => s.innerText.trim())]));
  assert.deepEqual(groups.slice(0, 3).map(([g]) => g.toLowerCase()), ["sessions", "calls", "repositories"]);
  assert.deepEqual(groups[0][1], ["Prompt", "Subagent prompt", "Agent message", "Answer", "Error", "Compaction", "Branch", "API error", "Context"]);
  assert.deepEqual(groups[2][1], ["Commit", "PR", "Open", "Closed", "Release"]);
  assert.deepEqual([groups[3][0].toLowerCase(), groups[3][1]], ["images", ["Image", "Running"]]);
});

test("a release lights the commits and merges it holds, and they name their release", async () => {
  await page.keyboard.press("Escape");
  await page.fill("#from", "2026-11-02T09:58");
  await page.fill("#to", "2026-11-02T18:30");
  await page.locator("#to").press("Enter");
  // A lane for each repository, where its PRs are bars.
  const each = (await tooltips()).find((h) => h.t.startsWith("Expand · a lane for each repository"));
  assert.ok(each, "no card expands the repositories");
  await page.mouse.click(each.x, each.y);
  const tips = await tooltips(), at = (start) => tips.find((h) => h.t.startsWith(start));
  const commits = ["Add the price list", "Fix the totals", "Rename the list"].map((s) => at(s));
  const release = at("example/shop v1.0"), pr = at("example/shop#7");
  assert.ok(commits.every(Boolean) && release && pr, "a commit, the release or the PR has no tooltip");
  assert.ok((await accentNear(commits, 5)).every((n) => n === 0), "a commit is lit before anything is open");
  await page.mouse.click(release.x, release.y);
  assert.match(await page.locator("#panel").innerText(), /COMMITS BEFORE IT · 5[^]*MERGED BEFORE IT · 1\n[^]*Add the price list/);
  assert.ok((await accentNear(commits, 5)).every((n) => n > 0), "the release's commits are not lit");
  assert.ok((await accentNear([pr], 8))[0] > 0, "the release's PR is not lit");
  // A commit names its release, lit on the timeline, and opens it.
  await page.mouse.click(commits[1].x, commits[1].y);
  assert.match(await page.locator("#panel").innerText(), /Released in\nv1\.0 · /);
  assert.ok((await accentNear([release], 8))[0] > 0, "the commit's release is not lit");
  await page.locator('#panel [data-pk^="release:"]').click();
  assert.match(await page.locator("#panel").innerText(), /Release · example\/shop/);
  // A merge does too.
  await page.mouse.click(pr.x, pr.y);
  assert.match(await page.locator("#panel").innerText(), /Released in\nv1\.0 · /);
  await page.keyboard.press("Escape");
  assert.deepEqual(errors, []);
});

test("the panel's messages, answer and subagents select what they name", async () => {
  await page.fill("#from", "2026-11-02T09:59");
  await page.fill("#to", "2026-11-02T10:02");
  await page.locator("#to").press("Enter");
  const tips = await tooltips(), said = tips.find((h) => h.t.startsWith("Agent message")), answer = tips.find((h) => h.t.startsWith("Answer"));
  await page.mouse.click(said.x, said.y);
  assert.ok((await accentNear([said], 6))[0] > 0, "the message clicked is not ringed");
  await page.locator('#panel [data-ans="1"]').click();
  assert.equal(await page.locator("#panel [data-msg].on").count(), 1);
  assert.ok(await page.locator('#panel [data-ans="1"]').evaluate((el) => el.classList.contains("on")), "the answer is not marked");
  assert.ok((await accentNear([answer], 6))[0] > 0, "the answer clicked is not ringed");
  assert.ok((await accentNear([said], 3))[0] === 0, "the message is still ringed");
  // The turn that told a subagent lists it; it opens the subagent's prompt,
  // then what it answered.
  await page.fill("#from", "2026-11-02T10:04");
  await page.fill("#to", "2026-11-02T10:07");
  await page.locator("#to").press("Enter");
  const command = (await tooltips()).find((h) => h.t.startsWith("Command"));
  await page.mouse.click(command.x, command.y);
  const subs = page.locator('#panel [data-pk^="aprompt:"]');
  assert.match(await subs.first().innerText(), /↳ Look around/);
  await subs.first().click();
  assert.match(await page.locator("#panel").innerText(), /Subagent prompt · [^]*Find the totals/);
  await page.locator('#panel [data-ans="1"]').click();
  assert.ok(await page.locator('#panel [data-ans="1"]').evaluate((el) => el.classList.contains("on")), "the subagent's answer is not marked");
  // The call that started it names it, and its session lists it.
  await page.locator('#panel [data-pk^="call:"]').first().click();
  assert.match(await page.locator("#panel").innerText(), /Subagent\nLook around/);
  await page.locator('#panel [data-pk^="session:"]').first().click();
  assert.match(await page.locator("#panel").innerText(), /SUBAGENTS · 1\n[^]*↳ Look around/);
  await page.keyboard.press("Escape");
  assert.deepEqual(errors, []);
});

test("a card's tooltip follows the click that changes it", async () => {
  await page.fill("#from", "2026-11-02T09:58");
  await page.fill("#to", "2026-11-02T10:30");
  await page.locator("#to").press("Enter");
  const at = await page.evaluate(() => {
    const tl = document.querySelector("#tl"), tip = document.querySelector("#tip"), box = tl.getBoundingClientRect();
    for (let y = box.top + 2; y < box.bottom; y += 3) for (let x = box.left + 2; x < box.left + 420; x += 4) {
      tl.dispatchEvent(new PointerEvent("pointermove", { clientX: x, clientY: y, bubbles: true }));
      if (!tip.hidden && tip.innerText.startsWith("Collapse")) return { x, y, t: tip.innerText };
    }
  });
  assert.ok(at, "no card says Collapse");
  await page.mouse.move(at.x, at.y);
  await page.mouse.down(); await page.mouse.up();
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
  const now = await page.locator("#tip").innerText();
  assert.notEqual(now, at.t, "the tooltip still says what the click changed");
  assert.match(now, /^(Collapse|Expand)/);
  assert.deepEqual(errors, []);
});

test("the legend hides a mark on the timeline, or a group's, and shows it again", async () => {
  await page.keyboard.press("Escape");
  await page.fill("#from", "2026-11-02T09:59");
  await page.fill("#to", "2026-11-02T10:02");
  await page.locator("#to").press("Enter");
  const { stats } = await view();
  const has = async (re) => (await tooltips()).some((h) => re.test(h.t));
  assert.ok(await has(/^Bash · Shell/) && await has(/^Prompt ·/), "the view has no Shell call or prompt to hide");
  const mark = (name) => page.locator(`#legend [data-mark]`, { hasText: new RegExp(`^${name}$`) });
  // A Files call's row, in points that answer for it: taller once Shell's
  // row is given to the others.
  const filesRow = async () => (await tooltips()).filter((h) => h.t.startsWith("Read · Files")).length;
  const before = await filesRow();
  await mark("Shell").click();
  assert.equal(await mark("Shell").getAttribute("class"), "off");
  assert.ok(!(await has(/^Bash · Shell/)), "a Shell call still answers the pointer");
  assert.ok(await filesRow() > before, "the Files row did not take the room Shell's left");
  assert.equal((await view()).stats, stats, "hiding a mark changed the counts");
  // A group's name hides all of its marks, then shows them all.
  const calls = page.locator("#legend [data-grp]", { hasText: "Calls" });
  // The lowest point that answers the pointer: higher once the lanes give
  // the calls' room back.
  const bottom = async () => Math.max(...(await tooltips()).map((h) => h.y));
  const tall = await bottom();
  await calls.click();
  assert.ok(!(await has(/ · (Shell|Files|Agents)/)), "a call still answers the pointer");
  assert.ok(await bottom() < tall, "the lanes kept the calls' room");
  assert.ok(await has(/^Prompt ·/), "the prompts went with the calls");
  await calls.click();
  assert.ok(await has(/^Bash · Shell/) && await has(/^Read · Files/), "the calls did not come back");
  // The joined repositories' lane counts only the pull requests shown.
  await page.fill("#from", "2026-11-02T09:58");
  await page.fill("#to", "2026-11-02T18:30");
  await page.locator("#to").press("Enter");
  // To the joined lane, from whichever level the tests before left.
  for (let n = 0; n < 3 && !(await has(/pull requests? open/)); n++) {
    const step = (await tooltips()).find((h) => /^(Expand this group|(Collapse|Expand) · one lane for all the repositories)/.test(h.t));
    if (!step) break;
    await page.mouse.click(step.x, step.y);
  }
  assert.ok(await has(/^2 pull requests open/), "the joined lane does not count two open");
  await mark("Open").click();
  assert.ok(!(await has(/^2 pull requests open/)) && await has(/^1 pull request open/), "the hidden open PR is still counted");
  await mark("PR").click(); await mark("Closed").click();
  assert.ok(!(await has(/pull requests? open/)), "the lane still counts hidden PRs");
  for (const name of ["PR", "Open", "Closed"]) await mark(name).click();
  await page.fill("#from", "2026-11-02T09:59");
  await page.fill("#to", "2026-11-02T10:02");
  await page.locator("#to").press("Enter");
  await mark("Prompt").click();
  assert.ok(!(await has(/^Prompt ·/)), "a prompt still answers the pointer");
  await mark("Prompt").click();
  // Context alone is off until clicked.
  assert.deepEqual(await page.locator("#legend .off").evaluateAll((ms) => ms.map((m) => m.dataset.mark)), ["+context"]);
  assert.deepEqual(errors, []);
});

test("a card's solo button shows its lane alone in its group, ⌘ or ctrl adds one, and the header shows them all again", async () => {
  await page.keyboard.press("Escape");
  await page.fill("#from", "2026-11-02T09:58");
  await page.fill("#to", "2026-11-02T18:30");
  await page.locator("#to").press("Enter");
  const mod = await page.evaluate(() => /Mac|iP/.test(navigator.platform) ? "Meta" : "Control");
  const cards = () => page.evaluate(() => {
    const tl = document.querySelector("#tl"), tip = document.querySelector("#tip"), box = tl.getBoundingClientRect(), found = [];
    for (let y = box.top + 2; y < box.bottom; y += 3) for (let x = box.left + 2; x < box.left + 230; x += 3) {
      tl.dispatchEvent(new PointerEvent("pointermove", { clientX: x, clientY: y, bubbles: true }));
      if (!tip.hidden && tip.innerText && found.at(-1)?.t !== tip.innerText) found.push({ x, y, t: tip.innerText });
    }
    tl.dispatchEvent(new PointerEvent("pointerleave"));
    return found;
  });
  const names = async () => (await cards()).map((h) => h.t.split("\n")[0]);
  const { stats } = await view();
  let c = await cards();
  assert.ok(c.some((h) => h.t.startsWith("Price list")), "the first session is not in view");
  const last = c.filter((h) => h.t.startsWith("Solo · only this session among the sessions")).at(-1);
  await page.mouse.click(last.x, last.y);
  assert.ok(!(await names()).includes("Price list"), "the other sessions still show");
  assert.notEqual((await view()).stats, stats, "the counts did not follow the solo");
  // While the key is held the others come back, to add one.
  await page.keyboard.down(mod);
  c = await cards();
  const add = c.find((h) => h.t.startsWith("Solo · only this session among the sessions"));
  assert.ok(add, "holding the key does not show the others");
  await page.mouse.click(add.x, add.y);
  await page.keyboard.up(mod);
  const now = await names();
  assert.ok(now.includes("Price list") && now.filter((t) => t === "Solo · only this session").length >= 1, "the session ⌘-clicked was not added");
  // Over the cards, the key's scroll moves no time.
  const range = (await view()).range;
  await page.evaluate(() => { const tl = document.querySelector("#tl"), box = tl.getBoundingClientRect();
    tl.dispatchEvent(new WheelEvent("wheel", { clientX: box.left + 40, clientY: box.top + 120, deltaY: 120, metaKey: true, ctrlKey: !/Mac|iP/.test(navigator.platform), bubbles: true, cancelable: true })); });
  assert.deepEqual((await view()).range, range, "scrolling over the cards with the key zoomed");
  // The group's own solo button shows them all again.
  const all = (await cards()).find((h) => h.t.startsWith("Show all the sessions again"));
  await page.mouse.click(all.x, all.y);
  assert.equal((await view()).stats, stats);
  assert.ok(!(await names()).some((t) => t.startsWith("Show all the sessions")), "a solo is left");
  assert.deepEqual(errors, []);
});

test("a lane's row with nothing shown leaves: how many images ran, once the legend hides their runs", async () => {
  await page.fill("#from", "2026-11-03T14:55");
  await page.fill("#to", "2026-11-03T16:45");
  await page.locator("#to").press("Enter");
  const join = (await tooltips()).find((h) => /^(Collapse|Expand) · one lane for all the images/.test(h.t));
  if (join) await page.mouse.click(join.x, join.y);
  const running = async () => (await tooltips()).some((h) => /^\d+ (image|images) running/.test(h.t));
  assert.ok(await running(), "no lane says how many images ran");
  const mark = page.locator("#legend [data-mark]", { hasText: /^Running$/ });
  await mark.click();
  assert.ok(!(await running()), "the lane stayed with its runs hidden");
  await mark.click();
  assert.deepEqual(errors, []);
});

test("a call's panel says the page keeps its summary only, and a session's card copies the command for its report", async () => {
  await page.keyboard.press("Escape");
  await page.fill("#from", "2026-11-02T09:59");
  await page.fill("#to", "2026-11-02T10:02");
  await page.locator("#to").press("Enter");
  const bash = (await tooltips()).find((h) => h.t.startsWith("Bash · Shell"));
  await page.mouse.click(bash.x, bash.y);
  const text = await page.locator("#panel").innerText();
  assert.match(text, /ITS ARGUMENTS AND ANSWER\n[^]*keeps a summary of each call[^]*coding-agent-timeline report --session aaaa1111 --open/);
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.locator("#panel [data-copy]").click();
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), "coding-agent-timeline report --session aaaa1111 --open");
  await page.evaluate(() => navigator.clipboard.writeText(""));
  // The button on the session's card, where the pointer is on it.
  const card = await page.evaluate(() => {
    const tl = document.querySelector("#tl"), tip = document.querySelector("#tip"), box = tl.getBoundingClientRect();
    for (let y = box.top + 2; y < box.bottom; y += 2) for (let x = box.left + 2; x < box.left + 230; x += 2) {
      tl.dispatchEvent(new PointerEvent("pointermove", { clientX: x, clientY: y, bubbles: true }));
      if (!tip.hidden && tip.innerText.startsWith("Copy the command for its report")) return { x, y };
    }
  });
  assert.ok(card, "no session's card copies its report's command");
  await page.mouse.move(card.x, card.y);
  await page.mouse.down(); await page.mouse.up();
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
  assert.match(await page.locator("#tip").innerText(), /^Copied\ncoding-agent-timeline report --session aaaa1111 --open/);
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), "coding-agent-timeline report --session aaaa1111 --open");
  await page.keyboard.press("Escape");
  assert.deepEqual(errors, []);
});

test("the header's Clear takes off what a click or a search left highlighted, wherever the panel is", async () => {
  await page.keyboard.press("Escape");
  await page.fill("#from", "2026-11-02T09:59");
  await page.fill("#to", "2026-11-02T10:02");
  await page.locator("#to").press("Enter");
  const clear = page.locator("#clearBtn");
  assert.ok(await clear.isDisabled(), "Clear is on with nothing highlighted");
  await page.locator("#panel [data-fs]").first().click();
  assert.equal(await clear.getAttribute("title"), "Clear the failed calls outlined (Esc)");
  // A failed call's panel has no clear of its own; the outline stays.
  await page.locator("#panel [data-fc]").first().click();
  assert.equal(await page.locator("#fclear").count(), 0);
  await page.fill("#q", "price");
  await page.waitForFunction(() => document.querySelector("#clearBtn").title.startsWith("Clear the search"));
  assert.equal(await clear.getAttribute("title"), "Clear the search “price”, the failed calls outlined and what is picked (Esc)");
  await clear.click();
  assert.ok(await clear.isDisabled(), "Clear stayed on after clearing");
  assert.equal(await page.inputValue("#q"), "");
  assert.equal(await page.locator("#fpicked").count(), 0, "the failed calls are still picked");
  // Escape does the same.
  await page.locator("#panel [data-fs]").first().click();
  await page.locator("#tl").focus();
  await page.keyboard.press("Escape");
  assert.ok(await clear.isDisabled(), "Escape left the failed calls outlined");
  assert.deepEqual(errors, []);
});

test("back and forward go through what was selected, ‹ › as the browser's own", async () => {
  await page.keyboard.press("Escape");
  await page.fill("#from", "2026-11-02T09:59");
  await page.fill("#to", "2026-11-02T10:02");
  await page.locator("#to").press("Enter");
  const title = () => page.locator("#panel h2").first().innerText();
  const tips = await tooltips();
  const bash = tips.find((h) => h.t.startsWith("Bash · Shell")), read = tips.find((h) => h.t.startsWith("Read"));
  await page.mouse.click(bash.x, bash.y);
  await page.mouse.click(read.x, read.y);
  assert.equal(await title(), "Read");
  assert.match(await page.locator("#back").getAttribute("title"), /^Back to “Bash”/);
  assert.ok(await page.locator("#fwd").isDisabled());
  await page.locator("#back").click();
  await page.waitForFunction(() => document.querySelector("#panel h2")?.textContent === "Bash");
  assert.match(await page.locator("#fwd").getAttribute("title"), /^Forward to “Read”/);
  await page.locator("#fwd").click();
  await page.waitForFunction(() => document.querySelector("#panel h2")?.textContent === "Read");
  // Clearing is an entry too: the browser's back brings the selection back.
  await page.keyboard.press("Escape");
  assert.equal(await title(), "In view");
  await page.goBack();
  await page.waitForFunction(() => document.querySelector("#panel h2")?.textContent === "Read");
  await page.keyboard.press("Escape");
  assert.deepEqual(errors, []);
});

test("the panel folds away, its button on the timeline naming what is open, and the header folds into its title", async () => {
  const size = () => page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() =>
    done([document.querySelector("#tl").clientWidth, document.querySelector("#tl").clientHeight])))));
  const [w, h] = await size();
  const home = () => page.evaluate(() => document.querySelector("#foldPanel").parentElement.className);
  assert.equal(await home(), "panel-box", "the fold is not in the panel's corner");
  await page.locator("#foldPanel").click();
  assert.equal(await home(), "tl-box", "the fold is not on the timeline");
  // The timeline takes the panel's room a frame later, and the call moves with it.
  await size();
  const bash = (await tooltips()).find((t) => t.t.startsWith("Bash · Shell"));
  await page.mouse.click(bash.x, bash.y);
  assert.ok(await page.locator("#panel").isHidden());
  assert.equal(await page.locator("#foldPanel").getAttribute("title"), "Unfold the panel, open on “Bash”");
  assert.ok((await size())[0] > w + 380, "the timeline did not take all the panel's room");
  await page.locator("#foldTop").click();
  assert.ok(await page.locator("#from").isHidden() && await page.locator("#legend").isHidden());
  const h1 = (await size())[1];
  assert.ok(h1 > h + 80, `the timeline did not take the header's room: ${h} to ${h1}`);
  await page.locator("#foldPanel").click();
  await page.locator("#foldTop").click();
  assert.ok(await page.locator("#panel").isVisible() && await page.locator("#from").isVisible());
  assert.deepEqual(await size(), [w, h]);
  await page.keyboard.press("Escape");
  assert.deepEqual(errors, []);
});

test("the buttons that have a gesture or a key say it", async () => {
  const mod = await page.evaluate(() => /Mac|iP/.test(navigator.platform) ? "⌘" : "Ctrl");
  assert.match(await page.locator("#zin").getAttribute("title"), new RegExp(`^Zoom in \\(${mod}-scroll or pinch`));
  assert.match(await page.locator("#zout").getAttribute("title"), new RegExp(`^Zoom out \\(${mod}-scroll or pinch`));
  const tips = await tooltips();
  const read = tips.find((t) => t.t.startsWith("Read"));
  await page.mouse.click(read.x, read.y);
  assert.match(await page.locator("#nx").getAttribute("title"), /\(→\)$/);
  assert.match(await page.locator("#cl").getAttribute("title"), /^Close it \(Esc/);
  await page.keyboard.press("Escape");
  assert.deepEqual(errors, []);
});

test("the search finds sessions and repositories, and shows only or hides the lanes of what it found", async () => {
  await page.keyboard.press("Escape");
  await page.locator("[data-span=all]").click();
  await page.fill("#q", "shop");
  const sessions = page.locator('#panel [data-sec="q-sessions"]');
  await sessions.waitFor();
  assert.match(await sessions.innerText(), /^SESSIONS · 3\n/);
  assert.match(await page.locator('#panel [data-sec="q-repos"]').innerText(), /example\/shop · 5 commits/);
  const prompts = (n) => page.waitForFunction((n) => new RegExp(`^${n}\\s*PROMPTS`).test(document.querySelector("#stats").innerText), n);
  await sessions.locator("[data-act=only]").click();
  await prompts(9);
  // A found session's panel offers its lane too; Hide hides it.
  await sessions.locator("[data-go=s]").last().click();
  await page.locator("#panel [data-act=hide]").click();
  assert.match(await page.locator("#hidBtn").innerText(), /^Hidden · 1/);
  await page.locator("#hidBtn").click();
  await page.locator("#showAll").click();
  await page.keyboard.press("Escape");
  const groupSolo = (await tooltips()).find((h) => h.t.startsWith("Show all the sessions again"));
  await page.mouse.click(groupSolo.x, groupSolo.y);
  await page.locator("[data-span=all]").click();
  await prompts(13);
  // All found, each group's lanes: the sessions found or holding a prompt or
  // call found, the repository found or holding a pull request or release.
  await page.fill("#q", "shop");
  const all = page.locator("#panel .lanes").first();
  assert.equal(await all.innerText(), "Show only all found\nHide all found");
  assert.match(await all.locator("[data-act=only]").getAttribute("title"), /: 4 sessions, 1 repository;/);
  await all.locator("[data-act=only]").click();
  await prompts(10);
  // Each group's header S shows its lanes again, the layout moving after each.
  for (const many of ["repositories", "sessions"]) {
    const t = (await tooltips()).find((h) => h.t.startsWith(`Show all the ${many} again`));
    await page.mouse.click(t.x, t.y);
  }
  await page.fill("#q", "");
  await prompts(13);
  assert.deepEqual(errors, []);
});

test("a cursor line follows the pointer down the lanes, its time on the axis", async () => {
  await page.keyboard.press("Escape");
  await page.fill("#from", "2026-11-02T09:59");
  await page.fill("#to", "2026-11-02T10:02");
  await page.locator("#to").press("Enter");
  const box = await page.locator("#tl").boundingBox();
  await page.mouse.move(box.x + box.width * 0.6, box.y + 200);
  assert.ok(await page.locator("#cursor").isVisible());
  assert.match(await page.locator("#cursorAt").innerText(), /^10:0\d:\d\d$/);
  await page.mouse.move(box.x + 40, box.y + 200);
  assert.ok(await page.locator("#cursor").isHidden(), "the cursor stays over the cards");
  assert.deepEqual(errors, []);
});

test("Z and ⇧Z go back and forth through the ranges looked at", async () => {
  const range = () => page.evaluate(() => [document.querySelector("#from").value, document.querySelector("#to").value]);
  const settle = () => page.waitForTimeout(650);
  await page.fill("#from", "2026-11-02T09:00");
  await page.fill("#to", "2026-11-02T12:00");
  await page.locator("#to").press("Enter");
  await settle();
  await page.fill("#from", "2026-11-02T09:59");
  await page.fill("#to", "2026-11-02T10:02");
  await page.locator("#to").press("Enter");
  await settle();
  assert.match(await page.locator("#zback").getAttribute("title"), /^Back to .* \(Z\)$/);
  await page.locator("#tl").focus();
  await page.keyboard.press("z");
  assert.deepEqual(await range(), ["2026-11-02T09:00", "2026-11-02T12:00"]);
  await page.keyboard.press("Shift+Z");
  assert.deepEqual(await range(), ["2026-11-02T09:59", "2026-11-02T10:02"]);
  assert.ok(await page.locator("#zfwd").isDisabled());
  await page.locator("#zback").click();
  assert.deepEqual(await range(), ["2026-11-02T09:00", "2026-11-02T12:00"]);
  await page.locator("#zfwd").click();
  assert.deepEqual(errors, []);
});

test("M drops a marker where the pointer is; Locations names it, and saves views that 1 to 9 bring back", async () => {
  const range = () => page.evaluate(() => [document.querySelector("#from").value, document.querySelector("#to").value]);
  const box = await page.locator("#tl").boundingBox();
  await page.mouse.move(box.x + box.width * 0.6, box.y + 200);
  await page.keyboard.press("m");
  assert.equal(await page.locator("#locBtn").innerText(), "Locations · 1");
  const flag = (await tooltips()).find((h) => /^Marker 1 · marker 1\n/.test(h.t));
  assert.ok(flag, "no marker's flag on the axis");
  await page.locator("#locBtn").click();
  await page.locator("#locPop [data-mk] input").fill("Lunch");
  await page.locator("#locPop [data-mk] input").press("Enter");
  // A view keeps the range and the lanes hidden.
  await page.locator("#vsave").click();
  assert.match(await page.locator("#locPop [data-vw] input").inputValue(), /^View 1$/);
  await page.locator("#locBtn").click();
  const kept = await range();
  await page.locator("[data-span=all]").click();
  const hide = (await tooltips()).find((h) => h.t.startsWith("Hide this lane"));
  await page.mouse.click(hide.x, hide.y);
  await page.locator("#tl").focus();
  await page.keyboard.press("1");
  assert.deepEqual(await range(), kept);
  assert.ok(await page.locator("#hid").isHidden(), "the view did not bring the hidden lane back");
  assert.ok((await tooltips()).some((h) => /^Lunch · marker 1\n/.test(h.t)), "the marker kept its old name");
  // Deleted, they leave the page.
  await page.locator("#locBtn").click();
  await page.locator("#locPop [data-mk] [data-del]").click();
  await page.locator("#locPop [data-vw] [data-del]").click();
  await page.locator("#locBtn").click();
  assert.equal(await page.locator("#locBtn").innerText(), "Locations");
  assert.deepEqual(errors, []);
});

test("? lists the keys and gestures, and Esc closes it", async () => {
  await page.locator("#tl").focus();
  await page.keyboard.press("?");
  const sheet = page.locator("#keys");
  assert.ok(await sheet.isVisible());
  const text = await sheet.innerText();
  for (const part of ["MOVING", "SELECTING", "LANES", "MARKERS AND VIEWS", "PAGE"]) assert.ok(text.includes(part), part);
  await page.keyboard.press("Escape");
  assert.ok(await sheet.isHidden());
  assert.deepEqual(errors, []);
});

test("Context adds a row of each session's context; a card meters its calls, takes a colour, a height and solo safe", async () => {
  await page.locator("[data-span=all]").click();
  await page.locator('[data-mark="+context"]').click();
  await page.fill("#from", "2026-11-02T09:58");
  await page.fill("#to", "2026-11-02T10:25");
  await page.locator("#to").press("Enter");
  const tips = await tooltips();
  assert.ok(tips.some((h) => /^5,800 tokens of context · /.test(h.t)), "no context row");
  const card = tips.find((h) => h.t.startsWith("Price list\n"));
  assert.match(card.t, /10 calls in view, the busiest of its group/);
  // A colour, from a right-click on the card.
  await page.mouse.click(card.x, card.y, { button: "right" });
  await page.locator('#colorPop [data-c="green"]').click();
  assert.ok(await page.locator("#colorPop").isHidden());
  assert.equal(await page.evaluate(() => localStorage.getItem("usage-timeline.colors")), '{"s:aaaa1111":"green"}');
  // Taller rows, from the card's lower edge; a double click puts it back.
  const edge = tips.find((h) => h.t.startsWith("Drag for taller"));
  const h0 = await page.evaluate(() => document.querySelector("#spacer").offsetHeight);
  await page.mouse.move(edge.x, edge.y);
  await page.mouse.down();
  await page.mouse.move(edge.x, edge.y + 60, { steps: 4 });
  await page.mouse.up();
  assert.match(await page.evaluate(() => localStorage.getItem("usage-timeline.heights")), /"s:aaaa1111":/);
  await page.mouse.dblclick(edge.x, edge.y + 60);
  assert.equal(await page.evaluate(() => localStorage.getItem("usage-timeline.heights")), "{}");
  assert.equal(await page.evaluate(() => document.querySelector("#spacer").offsetHeight), h0);
  // Solo safe: ⌥-click on S, and the tooltip says it.
  await page.locator("[data-span=all]").click();
  const solo = (await tooltips()).find((h) => h.t.startsWith("Solo · only this session"));
  await page.keyboard.down("Alt");
  await page.mouse.click(solo.x, solo.y);
  await page.keyboard.up("Alt");
  assert.equal(await page.evaluate(() => localStorage.getItem("usage-timeline.soloSafe")), '["s:aaaa1111"]');
  // Put back.
  await page.keyboard.down("Alt");
  await page.mouse.click(solo.x, solo.y);
  await page.keyboard.up("Alt");
  assert.equal(await page.evaluate(() => localStorage.getItem("usage-timeline.soloSafe")), "[]");
  const card2 = (await tooltips()).find((h) => h.t.startsWith("Price list\n"));
  await page.mouse.click(card2.x, card2.y, { button: "right" });
  await page.locator('#colorPop [data-c=""]').click();
  assert.equal(await page.evaluate(() => localStorage.getItem("usage-timeline.colors")), "{}");
  await page.locator('[data-mark="+context"]').click();
  assert.deepEqual(errors, []);
});

test("the panel's Lanes lists the lanes in view, busiest first, with their S and ×", async () => {
  await page.locator("[data-span=all]").click();
  const mixer = page.locator("[data-sec=mixer]");
  const names = await mixer.locator(".nm").allInnerTexts();
  assert.deepEqual(names.slice(0, 2), ["Parser loader", "Price list"]);
  assert.match(await mixer.innerText(), /28 min · 13 calls · 3 failed · \$0\.14/);
  await mixer.locator("[data-mg=sessions]").nth(1).click();
  await page.waitForFunction(() => document.querySelector("#stats").innerText.includes("10TOOL CALLS"));
  assert.equal(await page.locator("[data-sec=mixer] .mix.off").count(), 6, "the others are not dimmed");
  await page.locator("[data-sec=mixer] [data-mg=sessions]").nth(1).click();
  await page.waitForFunction(() => document.querySelector("#stats").innerText.includes("28TOOL CALLS"));
  assert.deepEqual(errors, []);
});

test("Align lays the sessions, turns, repositories or resources in view from their own start; a click opens one, Esc leaves", async () => {
  await page.locator("[data-span=all]").click();
  await page.locator("#alignBtn").click();
  assert.ok(await page.locator("#align").isVisible());
  const box = await page.locator("#align").boundingBox();
  await page.mouse.move(box.x + 60, box.y + 45);
  assert.match(await page.locator("#tip").innerText(), /^Price list\n21 min 5 s long/);
  await page.mouse.click(box.x + 60, box.y + 45);
  assert.equal(await page.locator("#panel h2").innerText(), "Price list");
  // Turns, repositories and resources align too.
  assert.deepEqual(await page.locator("#alignBy option").allInnerTexts(), ["Sessions · 7", "Turns · 14", "Repositories · 4", "Images · 1"]);
  await page.selectOption("#alignBy", "turns");
  await page.mouse.move(box.x + 60, box.y + 45);
  assert.match(await page.locator("#tip").innerText(), /^Add the price list/);
  await page.selectOption("#alignBy", "repos");
  await page.mouse.move(box.x + 60, box.y + 40);
  assert.match(await page.locator("#tip").innerText(), /^example\/shop\nFirst seen/);
  await page.selectOption("#alignBy", "sessions");
  await page.keyboard.press("Escape");
  assert.ok(await page.locator("#align").isHidden());
  await page.keyboard.press("Escape");
  assert.deepEqual(errors, []);
});

test("a click on the time axis puts the playhead; Space plays it, and the view follows", async () => {
  await page.fill("#from", "2026-11-02T09:50");
  await page.fill("#to", "2026-11-02T10:10");
  await page.locator("#to").press("Enter");
  const box = await page.locator("#tl").boundingBox();
  // 10:05, past three quarters of the view.
  const x = await page.evaluate(() => { const tl = document.querySelector("#tl"), g = 210, w = tl.clientWidth; return g + 0.75 * (w - g - 10) + 1; });
  await page.mouse.click(box.x + x + 20, box.y + 10);
  assert.ok(await page.locator("#playhead").isVisible());
  await page.locator("#tl").focus();
  await page.keyboard.press("Space");
  assert.equal(await page.locator("#play").getAttribute("aria-pressed"), "true");
  await page.waitForTimeout(1200);
  await page.keyboard.press("Space");
  assert.equal(await page.locator("#play").getAttribute("aria-pressed"), "false");
  assert.notEqual(await page.inputValue("#from"), "2026-11-02T09:50", "the view did not follow the playhead");
  assert.deepEqual(errors, []);
});
