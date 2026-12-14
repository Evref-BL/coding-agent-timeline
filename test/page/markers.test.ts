// Markers with anchors and comments, and references: what the page keeps of
// a marker, what Mark and M anchor it to, what a page built again does with
// it, the references the panel gives to copy and opens from the search box
// and the address, and what an export keeps of the markers.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "@playwright/test";
import { writePage } from "../../lib/build.ts";
import {
  setUp,
  page,
  context,
  errors,
  ROOT,
  open,
  press,
  saveExport,
  tmp,
  usePage,
  tooltips,
  tooltip,
  starts,
  NOW,
} from "./helpers.ts";

setUp();

const MARKERS_KEY = "usage-timeline.markers";
const UID0 = "aaaa1111-0000-4000-8000-000000000001",
  UID3 = "cccc3333-0000-4000-8000-000000000003";

/** The fixture's data, as the page tests' page holds it. */
function fixture() {
  const data = JSON.parse(
    fs.readFileSync(path.join(ROOT, "test", "fixture", "expected", "forges", "data.json"), "utf8"),
  ) as Record<string, any>;
  data.built = "2026-11-05T12:00:00+00:00";
  return data;
}

/** The fixture's data built again with a session and its prompt before all
 * the others: every session and prompt one place on, each id as it was. */
function sessionFirst(d: Record<string, any>) {
  const on = (i: number) => (i >= 0 ? i + 1 : i);
  const { f: _f, ft: _ft, d: _d, ...first } = d.sessions[0];
  d.sessions = [
    { ...first, id: "99990000", uid: "99990000-0000-4000-8000-000000000009", title: "Earlier", a: 0, b: 30, cost: 0 },
    ...d.sessions.map((s: any) => (s.f != null ? { ...s, f: s.f + 1 } : s)),
  ];
  d.prompts = [
    { ...d.prompts[0], id: "99990000-u001", s: 0, t: 0, e: 30, x: "Earlier", a: "Done." },
    ...d.prompts.map((p: any) => ({ ...p, s: p.s + 1 })),
  ];
  for (let i = 0; i < d.calls.length; i += 8) {
    d.calls[i + 3] += 1;
    d.calls[i + 7] = on(d.calls[i + 7]);
  }
  d.agents = d.agents.map(([s, ...rest]: any[]) => [s + 1, ...rest]);
  d.commits = d.commits.map((c: any[]) => [c[0], c[1], c[2], c[3], on(c[4]), on(c[5]), ...c.slice(6)]);
  d.prs = d.prs.map((p: any) => ({ ...p, s: on(p.s), k: on(p.k) }));
  d.compactions = d.compactions.map(([t, s, ...rest]: any[]) => [t, s + 1, ...rest]);
  d.apiErrors = d.apiErrors.map(([t, s, ...rest]: any[]) => [t, s + 1, ...rest]);
  return d;
}

/** The page opened again, holding `list` as the markers it keeps. */
async function keep(list: unknown[], hidden: string[] = []) {
  await page.evaluate(
    ([key, list, hidden]) => {
      localStorage.setItem(key as string, JSON.stringify(list));
      localStorage.setItem("usage-timeline.hidden", JSON.stringify(hidden));
    },
    [MARKERS_KEY, list, hidden] as const,
  );
  await page.reload();
  await page.waitForFunction(() => document.querySelector("#stats")!.textContent.length > 0);
}
/** The markers the page keeps. */
const stored = () => page.evaluate((key) => JSON.parse(localStorage.getItem(key) || "[]"), MARKERS_KEY);
/** The markers the page keeps once a comment typed is saved, as the typing
 * pauses. */
async function storedOnceSaved(comment: string) {
  await page.waitForFunction(
    ([key, c]) => (localStorage.getItem(key as string) || "").includes(JSON.stringify(c).slice(1, -1)),
    [MARKERS_KEY, comment] as const,
  );
  return stored();
}
/** Searches for `q`, what the panel showed cleared, and waits for what it
 * found. */
async function search(q: string) {
  if (await page.locator("#clearBtn").isEnabled()) await page.locator("#clearBtn").click();
  await page.fill("#q", q);
  await page.waitForFunction(() => document.querySelector("#panel [data-go]"));
}
/** Searches for `q` and opens the first of what it found of kind `go`
 * holding `text`. */
async function find(q: string, go: string, text?: string) {
  await search(q);
  await page
    .locator(`#panel [data-go="${go}"]`, text ? { hasText: text } : {})
    .first()
    .click();
}
/** The reference the panel shows. */
const ref = () => page.locator("#panel [data-ref]").getAttribute("data-ref");
const clipboard = () => page.evaluate(() => navigator.clipboard.readText());

test("a marker an older page kept, its time and name only, is a time marker; Copy markers copies those in view", async () => {
  await keep([{ t: 1793613600, n: "Old" }]);
  await press("All");
  const flag = await tooltip(starts("Old · marker 1\n"));
  assert.ok(flag, "no flag for the marker an older page kept");
  assert.ok(!/On the|not on this page/.test(flag.t), `its tooltip names an element: ${flag.t}`);
  await page.locator("#locBtn").click();
  assert.equal(await page.locator("#locPop [data-mk] input").inputValue(), "Old");
  assert.equal(await page.locator("#locPop [data-mk] [data-go]").innerText(), "Go");
  assert.equal(await page.locator("#locPop [data-mk] [data-mcopy]").getAttribute("aria-label"), "Copy marker 1");
  await page.locator("#locPop [data-mk] textarea").fill("Before the totals\nand after the list");
  assert.deepEqual(await storedOnceSaved("Before the totals\nand after the list"), [
    { t: 1793613600, n: "Old", c: "Before the totals\nand after the list" },
  ]);
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.locator("#mcopy").click();
  assert.equal(await clipboard(), "1. Old · 2026-11-02 11:00:00 +01:00\n   Before the totals\n   and after the list");
  assert.deepEqual(errors, []);
});

test("Mark anchors a marker to the turn open; a page built again in another order keeps it on that turn", async () => {
  await find("catalogue", "p");
  await page.click("#mark");
  // The focus goes to its comment.
  await page.keyboard.type("Prices from the supplier");
  assert.deepEqual(await storedOnceSaved("Prices from the supplier"), [
    { t: 1793610900, n: "Marker 1", at: { s: UID0, p: "aaaa1111-u031" }, c: "Prices from the supplier" },
  ]);
  assert.equal(await page.locator("#panel [data-sec=t-markers] [data-marker]").count(), 1);
  // The same data, another session first: each turn has another place.
  usePage(await open(writePage(tmp, JSON.stringify(sessionFirst(fixture())), path.join(tmp, "again.html"))));
  // Its flag opens the turn.
  await press("All");
  const flag = (await tooltip(starts("Marker 1 · marker 1\n"), { dy: 40 }))!;
  assert.match(flag.t, /\nOn the turn “Write the catalogue/);
  await page.mouse.click(flag.x, flag.y);
  assert.equal(await ref(), `claude:${UID0}/aaaa1111-u031`);
  await page.locator("#cl").click();
  await page.locator("#locBtn").click();
  assert.match(await page.locator("#locPop [data-mk]").innerText(), /On the turn “Write the catalogue/);
  assert.equal(await page.locator("#locPop [data-mk] [data-go]").innerText(), "Open");
  await page.locator("#locPop [data-mk] [data-go]").click();
  assert.match(await page.locator("#panel").innerText(), /Write the catalogue/);
  assert.equal(await ref(), `claude:${UID0}/aaaa1111-u031`);
  assert.equal(await page.locator("#panel [data-sec=t-markers] textarea").inputValue(), "Prices from the supplier");
  assert.deepEqual(errors, []);
});

test("Shift-click deletes only the hit marker and Undo restores its full saved record", async () => {
  const marker = { t: 1793610900, n: "Annotated", at: { s: UID0, p: "aaaa1111-u031" }, c: "Keep this note" },
    overlap = { t: marker.t, n: "Time mark" };
  await keep([overlap, marker]);
  const flag = await tooltip(starts("Annotated · marker 2\n"));
  assert.ok(flag, "the overlapping anchored marker has no flag");
  const before = await page.locator("#from").inputValue();
  await page.mouse.move(flag.x, flag.y);
  assert.ok((await page.locator("#tip").innerText()).startsWith("Annotated"), "the pointer did not reach the flag");
  await page.keyboard.down("Shift");
  await page.mouse.click(flag.x, flag.y);
  await page.keyboard.up("Shift");
  assert.deepEqual(await stored(), [overlap]);
  assert.equal(await page.locator("#from").inputValue(), before, "deleting moved the view");
  assert.equal(await page.locator("#panel [data-ref]").count(), 0, "deleting opened the anchored element");
  await page.getByRole("button", { name: "Undo" }).click();
  assert.deepEqual(await stored(), [overlap, marker]);
  await page.reload();
  assert.deepEqual(await stored(), [overlap, marker], "Undo did not persist the restored markers");

  await press("All");
  const anchored = await tooltip(starts("Annotated · marker 2\n"));
  assert.ok(anchored, "the anchored marker has no flag");
  await page.mouse.move(anchored.x, anchored.y);
  await page.keyboard.down("Shift");
  await page.mouse.down();
  await page.mouse.move(anchored.x + 10, anchored.y + 10);
  await page.mouse.up();
  await page.keyboard.up("Shift");
  assert.deepEqual(await stored(), [overlap, marker], "a drag removed a marker");
  assert.deepEqual(errors, []);
});

test("M anchors a marker to what the pointer is on, else drops a time marker where it is", async () => {
  await page.fill("#from", "2026-11-02T10:00");
  await page.fill("#to", "2026-11-02T10:02");
  await page.locator("#to").press("Enter");
  const bash = (await tooltip(starts("Bash · Shell")))!;
  await page.mouse.move(bash.x, bash.y);
  await page.keyboard.press("m");
  const [m] = await stored();
  assert.match(m.at.s, /^[0-9a-f]{8}-0000-4000-8000-[0-9a-f]{12}$/);
  assert.match(m.at.c, /^@2026-11-0\dT\d\d:\d\d:\d\dZ\/Bash(#\d+)?$/);
  // Nowhere on an element: a time marker.
  const box = (await page.locator("#tl").boundingBox())!;
  await page.mouse.move(box.x + box.width * 0.6, box.y + box.height - 4);
  await page.keyboard.press("m");
  assert.equal((await stored()).filter((x: { at?: unknown }) => !x.at).length, 1);
  // What is under the pointer now, though the view moved and it did not.
  await page.mouse.move(bash.x, bash.y);
  await page.fill("#from", "2026-11-04T03:00");
  await page.fill("#to", "2026-11-04T03:02");
  await page.locator("#to").press("Enter");
  await page.evaluate(() => (document.activeElement as HTMLElement).blur());
  await page.keyboard.press("m");
  assert.deepEqual(
    (await stored()).map((x: { at?: unknown }) => !!x.at),
    [true, false, false],
  );
  assert.deepEqual(errors, []);
});

test("a marker whose element is not on the page marks its time only, keeps its anchor, and says so", async () => {
  const gone = {
    t: 1793718000,
    n: "Gone",
    c: "Another build left it out",
    at: { s: "99999999-0000-4000-8000-000000000009", p: "99999999-u001" },
  };
  await keep([gone]);
  const flag = (await tooltip(starts("Gone · marker 1\n")))!;
  assert.ok(flag, "no flag for the marker");
  assert.match(
    flag.t,
    /Its element, claude:99999999-0000-4000-8000-000000000009\/99999999-u001, is not on this page: it marks the time only\./,
  );
  assert.match(flag.t, /Another build left it out/);
  await page.mouse.click(flag.x, flag.y);
  assert.match(await page.locator("#panel h2").first().innerText(), /^In view/);
  await page.locator("#locBtn").click();
  assert.match(await page.locator("#locPop [data-mk]").innerText(), /is not on this page/);
  const name = page.locator("#locPop [data-mk] input");
  await name.fill("Still gone");
  await name.press("Enter");
  assert.deepEqual(await stored(), [{ ...gone, n: "Still gone" }]);
  // Named, the field keeps the keyboard; emptied, it shows the default name.
  assert.equal(await name.evaluate((el) => el === document.activeElement), true);
  await name.fill("");
  await name.press("Enter");
  assert.deepEqual([await name.inputValue(), (await stored())[0].n], ["Marker 1", "Marker 1"]);
  await name.fill("");
  await name.press("Enter");
  assert.equal(await name.inputValue(), "Marker 1");
  assert.deepEqual(errors, []);
});

test("the panel gives what it opens a reference to copy, in agent access's spelling", async () => {
  await find("aaaa1111", "s");
  assert.equal(await ref(), `claude:${UID0}`);
  await find("catalogue", "p");
  assert.equal(await ref(), `claude:${UID0}/aaaa1111-u031`);
  await find("image_create", "x");
  assert.equal(await ref(), `claude:${UID3}/@2026-11-03T14:00:05Z/image_create`);
  await find("review the prices", "p");
  await page.locator("#panel [data-pk^='aprompt:']").first().click();
  assert.equal(await ref(), `claude:${UID0}/agent-a1b2c3/aaaa1111-s001`);
  await page.locator("#panel [data-pk='call:7']").click();
  assert.equal(await ref(), `claude:${UID0}/agent-a1b2c3/@2026-11-02T09:05:15Z/Grep`);
  await find("Fix the totals", "c");
  assert.equal(await ref(), "https://github.com/example/shop/commit/0b158d7c24");
  await find("price list", "r");
  assert.equal(await ref(), "https://github.com/example/shop/pull/7");
  await find("v1.0", "l");
  assert.equal(await ref(), "https://github.com/example/shop/releases/tag/v1.0");
  // A resource has none.
  await find("lab-dev", "m0");
  assert.equal(await page.locator("#panel [data-ref]").count(), 0);
  await find("v1.0", "l");
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.locator("#panel [data-ref]").click();
  assert.equal(await clipboard(), "https://github.com/example/shop/releases/tag/v1.0");
  assert.deepEqual(errors, []);
});

test("the reference's icon copies what the panel shows, by the keyboard too, and shows it where copying is refused", async () => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await find("catalogue", "p");
  const icon = page.locator("#panel [data-ref]");
  assert.equal(await icon.getAttribute("aria-label"), "Copy reference");
  // Copied, then Next: the next turn's is not said copied.
  await icon.click();
  await page.waitForFunction(
    () => document.querySelector("#panel [data-ref]")?.getAttribute("aria-label") === "Copied",
  );
  await page.locator("#nx").click();
  assert.equal(await icon.getAttribute("aria-label"), "Copy reference");
  // The turn shown, copied by the keyboard alone, the focus kept.
  const next = (await icon.getAttribute("data-ref"))!;
  assert.notEqual(next, `claude:${UID0}/aaaa1111-u031`);
  await icon.focus();
  await page.keyboard.press("Enter");
  await page.waitForFunction(
    () => document.querySelector("#panel [data-ref]")?.getAttribute("aria-label") === "Copied",
  );
  assert.equal(await clipboard(), next);
  assert.equal(await page.evaluate(() => document.activeElement?.id), "ref");
  // The icon within the panel, beside its other actions.
  assert.ok(
    await page.evaluate(() => {
      const p = document.querySelector("#panel")!.getBoundingClientRect(),
        b = document.querySelector("#ref")!.getBoundingClientRect();
      return b.left >= p.left && b.right <= p.right && b.width > 0;
    }),
  );
  // Refused, the reference shows in a field, selected, until the focus
  // leaves it.
  await page.evaluate(() => {
    Object.defineProperty(navigator.clipboard, "writeText", { value: () => Promise.reject(new Error("refused")) });
    document.execCommand = () => false;
  });
  await icon.click();
  const field = page.locator("#panel .refshown");
  await field.waitFor();
  assert.deepEqual(
    await field.evaluate((e: HTMLInputElement) => [
      e.value,
      e === document.activeElement,
      e.selectionStart,
      e.selectionEnd,
    ]),
    [next, true, 0, next.length],
  );
  await page.keyboard.press("Tab");
  await field.waitFor({ state: "detached" });
  // Esc takes it away, the focus back on the icon.
  await icon.click();
  await field.waitFor();
  await page.keyboard.press("Escape");
  await field.waitFor({ state: "detached" });
  assert.equal(await page.evaluate(() => document.activeElement?.id), "ref");
  // Another turn opened while it has the focus, as by the address: gone, the
  // focus on its icon.
  await icon.click();
  await field.waitFor();
  await page.evaluate((r) => (location.hash = "#ref=" + encodeURIComponent(r)), `claude:${UID0}/aaaa1111-u031`);
  await page.waitForFunction((r) => document.querySelector("#ref")?.getAttribute("data-ref") !== r, next);
  assert.equal(await field.count(), 0);
  assert.equal(await page.evaluate(() => document.activeElement?.id), "ref");
  await page.goBack();
  await page.waitForFunction((r) => document.querySelector("#ref")?.getAttribute("data-ref") === r, next);
  // A session opened while it has the focus: gone, the focus on the panel,
  // its other view, and not back with the turn.
  await icon.click();
  await field.waitFor();
  await page.evaluate(
    () => (location.hash = "#ref=" + encodeURIComponent("claude:aaaa1111-0000-4000-8000-000000000001")),
  );
  await page.waitForFunction((r) => document.querySelector("#ref")?.getAttribute("data-ref") !== r, next);
  assert.equal(await field.count(), 0);
  await page.waitForFunction(() => document.activeElement?.id === "panel");
  await page.goBack();
  await page.waitForFunction((r) => document.querySelector("#ref")?.getAttribute("data-ref") === r, next);
  assert.equal(await field.count(), 0);
  // Another window takes the focus: the field stays for its return.
  await icon.click();
  await field.waitFor();
  await page.evaluate(() => {
    Object.defineProperty(document, "hasFocus", { value: () => false, configurable: true });
    document.querySelector<HTMLInputElement>("#panel .refshown")!.blur();
  });
  assert.equal(await field.count(), 1);
  assert.deepEqual(errors, []);
});

test("where the page holds no id of its own for it, the icon says it copies its session's reference", async () => {
  const d = fixture();
  delete d.prompts.find((p: { id: string }) => p.id === "aaaa1111-u031").id;
  usePage(await open(writePage(tmp, JSON.stringify(d), path.join(tmp, "no-id.html"))));
  await find("catalogue", "p");
  const icon = page.locator("#panel [data-ref]");
  assert.equal(await icon.getAttribute("aria-label"), "Copy session reference");
  assert.equal(await icon.getAttribute("data-ref"), `claude:${UID0}`);
  assert.match((await icon.getAttribute("title"))!, /holds no id of its own/);
  assert.deepEqual(errors, []);
});

test("a call's reference counts the calls of its tool started in its second; a report's names it by its id", async () => {
  const d = fixture();
  // Call 3, a Bash call, starts in the second of call 2, the Bash call before.
  d.calls[3 * 8] = d.calls[2 * 8];
  usePage(await open(writePage(tmp, JSON.stringify(d), path.join(tmp, "same-second.html"))));
  await search("Bash");
  await page.locator("#panel [data-go='x'][data-i='2']").click();
  assert.equal(await ref(), `claude:${UID0}/@2026-11-02T09:00:20Z/Bash`);
  await search("Bash");
  await page.locator("#panel [data-go='x'][data-i='3']").click();
  const second = `claude:${UID0}/@2026-11-02T09:00:20Z/Bash#2`;
  assert.equal(await ref(), second);
  // The reference opens the call it names.
  await page.fill("#q", second);
  await page.locator("#q").press("Enter");
  await page.waitForFunction(() => document.querySelector("#q")!.matches(":placeholder-shown"));
  assert.equal(await ref(), second);
  const report = JSON.parse(
    fs.readFileSync(path.join(ROOT, "test", "fixture", "expected", "report", "data.json"), "utf8"),
  ) as Record<string, any>;
  usePage(await open(writePage(tmp, JSON.stringify(report), path.join(tmp, "report.html"))));
  await find("method_compile", "x");
  assert.equal(await ref(), `claude:${UID3}/toolu_c03`);
  assert.deepEqual(errors, []);
});

test("a reference pasted or entered in the search box opens what it names, as #ref= in the address does", async () => {
  await page.fill("#q", `claude:${UID0}/aaaa1111-u031`);
  await page.locator("#q").press("Enter");
  await page.waitForFunction(() => document.querySelector("#panel")!.textContent!.includes("Write the catalogue"));
  assert.equal(await page.inputValue("#q"), "");
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.evaluate(() => navigator.clipboard.writeText("https://github.com/example/shop/pull/7"));
  await page.locator("#q").focus();
  await page.keyboard.press("ControlOrMeta+V");
  await page.waitForFunction(
    () =>
      document.querySelector("#panel [data-ref]")?.getAttribute("data-ref") ===
      "https://github.com/example/shop/pull/7",
  );
  assert.equal(await page.inputValue("#q"), "");
  // One that names nothing on this page is searched for, and says so.
  await page.fill("#q", "claude:99999999");
  await page.locator("#q").press("Enter");
  await page.waitForFunction(() =>
    document.querySelector("#panel")!.textContent!.includes("A reference to nothing on this page"),
  );
  // In the address, as the page opens and as the address changes.
  const call = `claude:${UID3}/@2026-11-03T14:00:05Z/image_create`;
  usePage(await open(path.join(tmp, "timeline.html") + "#ref=" + encodeURIComponent(call)));
  assert.equal(await ref(), call);
  await page.evaluate((r) => (location.hash = "#ref=" + encodeURIComponent(r)), `claude:${UID0}`);
  await page.waitForFunction(
    (r) => document.querySelector("#panel [data-ref]")?.getAttribute("data-ref") === r,
    `claude:${UID0}`,
  );
  assert.deepEqual(errors, []);
});

test("Back and Forward after a reference in the address go to what each entry had open", async () => {
  const waitRef = (r: string) =>
    page.waitForFunction((r) => document.querySelector("#panel [data-ref]")?.getAttribute("data-ref") === r, r);
  const session = `claude:${UID0}`,
    catalogue = `claude:${UID0}/aaaa1111-u031`,
    first = `claude:${UID0}/aaaa1111-u001`;
  usePage(await open(path.join(tmp, "timeline.html") + "#ref=" + encodeURIComponent(session)));
  await waitRef(session);
  await page.fill("#q", catalogue);
  await page.locator("#q").press("Enter");
  await waitRef(catalogue);
  await page.evaluate((r) => (location.hash = "#ref=" + encodeURIComponent(r)), first);
  await waitRef(first);
  // The page's ‹ › go through the same entries, the new address's after the
  // others.
  const back = page.locator("#back"),
    fwd = page.locator("#fwd");
  assert.ok(await back.isEnabled());
  assert.match((await back.getAttribute("title"))!, /^Back to “Price list”/);
  assert.ok(await fwd.isDisabled());
  await back.click();
  await waitRef(catalogue);
  assert.ok(await fwd.isEnabled());
  await fwd.click();
  await waitRef(first);
  await page.goBack();
  await waitRef(catalogue);
  await page.goBack();
  await waitRef(session);
  await page.goForward();
  await waitRef(catalogue);
  assert.deepEqual(errors, []);
});

test("an export keeps the markers in its range with their comments, and leaves the comments out unticked", async () => {
  const catalogue = { t: 1793610900, n: "Catalogue", c: "From the supplier", at: { s: UID0, p: "aaaa1111-u031" } },
    // On a turn of a session the view hides: the export does not hold it.
    totals = { t: 1793615400, n: "Totals", at: { s: "bbbb2222-0000-4000-8000-000000000002", p: "bbbb2222-u001" } },
    pause = { t: 1793613600, n: "Pause", c: "Coffee" },
    later = { t: 1793718000, n: "Later", c: "Out of range" };
  await keep([catalogue, pause, totals, later], ["s:bbbb2222"]);
  await page.fill("#from", "2026-11-02T10:00");
  await page.fill("#to", "2026-11-02T12:00");
  await page.locator("#to").press("Enter");
  await page.click("#expBtn");
  const tick = page.locator("[data-keep=comments]");
  assert.ok(await tick.isChecked(), "Comments is not ticked");
  const [kept, file] = await saveExport("comments.html");
  assert.deepEqual(kept.init.markers, [catalogue, pause, { t: totals.t, n: totals.n }]);
  await tick.uncheck();
  const [left] = await saveExport("no-comments.html");
  assert.deepEqual(left.init.markers, [
    { t: catalogue.t, n: catalogue.n, at: catalogue.at },
    { t: pause.t, n: pause.n },
    { t: totals.t, n: totals.n },
  ]);
  // The export's markers open their elements.
  usePage(await open(file));
  await page.locator("#locBtn").click();
  assert.match(await page.locator("#locPop [data-mk='0']").innerText(), /On the turn “Write the catalogue/);
  assert.deepEqual(errors, []);
});

test("Mark opens the shut Markers section at its comment, and what is typed stays in the comment", async () => {
  await page.evaluate(() => localStorage.setItem("usage-timeline.shut", JSON.stringify(["t-markers"])));
  await keep([{ t: 1793610900, n: "First", at: { s: UID0, p: "aaaa1111-u031" } }]);
  await find("catalogue", "p");
  assert.equal(await page.locator("#panel [data-sec=t-markers].shut").count(), 1);
  const from = await page.inputValue("#from");
  await page.click("#mark");
  // M marks and Z zooms, outside a field.
  await page.keyboard.type("zoom m");
  const list = await storedOnceSaved("zoom m");
  assert.equal(list.length, 2);
  assert.deepEqual(
    list.map((m: { c?: string }) => m.c ?? null),
    [null, "zoom m"],
  );
  assert.equal(await page.locator("#panel [data-sec=t-markers].shut").count(), 0);
  assert.equal(await page.inputValue("#from"), from);
  assert.deepEqual(errors, []);
});

test("the deleted marker's Undo closes on its ×, and goes by itself while the pointer is elsewhere", async () => {
  await page.clock.install({ time: NOW });
  const marker = { t: 1793610900, n: "Gone" };
  await keep([marker]);
  const undo = page.locator("#markerUndo [role=status]");
  async function remove() {
    const flag = (await tooltip(starts("Gone · marker 1\n")))!;
    await page.keyboard.down("Shift");
    await page.mouse.click(flag.x, flag.y);
    await page.keyboard.up("Shift");
    assert.match(await undo.innerText(), /^Marker deleted\./);
  }
  await remove();
  await page.getByRole("button", { name: "Close", exact: true }).click();
  assert.equal(await undo.innerText(), "");
  assert.deepEqual(await stored(), [], "closing brought the marker back");

  await keep([marker]);
  await remove();
  // Held while the pointer is on it.
  await undo.hover();
  await page.clock.runFor(20_000);
  assert.match(await undo.innerText(), /^Marker deleted\./);
  await page.mouse.move(5, 5);
  await page.clock.runFor(9_000);
  assert.match(await undo.innerText(), /^Marker deleted\./);
  await page.clock.runFor(2_000);
  assert.equal(await undo.innerText(), "");

  // Held while the focus is on it, whatever the pointer does.
  await keep([marker]);
  await remove();
  await page.getByRole("button", { name: "Undo" }).focus();
  await undo.hover();
  await page.mouse.move(5, 5);
  await page.clock.runFor(20_000);
  assert.match(await undo.innerText(), /^Marker deleted\./, "the pointer leaving let go of a focused Undo");
  await page.locator("#q").focus();
  await page.clock.runFor(11_000);
  assert.equal(await undo.innerText(), "");
  assert.deepEqual(errors, []);
});

test("a comment is saved once its typing pauses, and as the page is left", async () => {
  await find("catalogue", "p");
  await page.click("#mark");
  await page.evaluate((key) => {
    // oxlint-disable-next-line typescript/unbound-method -- it is called on the storage it was taken from
    const set = Storage.prototype.setItem,
      w = window as unknown as { writes: number };
    w.writes = 0;
    Storage.prototype.setItem = function (k: string, v: string) {
      if (k === key) w.writes++;
      return set.call(this, k, v);
    };
  }, MARKERS_KEY);
  await page.keyboard.type("Prices", { delay: 40 });
  await storedOnceSaved("Prices");
  assert.equal(await page.evaluate(() => (window as unknown as { writes: number }).writes), 1);
  // Left before the typing paused.
  await page.keyboard.type(" from the supplier");
  await page.reload();
  assert.equal((await stored())[0].c, "Prices from the supplier");
  assert.deepEqual(errors, []);
});

test("M over an agent message or a turn's context drops a time marker", async () => {
  await page.fill("#from", "2026-11-02T10:00");
  await page.fill("#to", "2026-11-02T10:30");
  await page.locator("#to").press("Enter");
  const tips = await tooltips();
  const over = [/^(Agent message|Answer) ·/, /^[\d,]+ tokens of context/].map((re) => tips.find((h) => re.test(h.t)));
  assert.ok(over[0], "no agent message on the timeline");
  let n = 0;
  for (const h of over.filter(Boolean)) {
    await page.mouse.move(h!.x, h!.y);
    await page.keyboard.press("m");
    n++;
    const list = await stored();
    assert.equal(list.length, n);
    assert.ok(
      list.every((m: { at?: unknown }) => !m.at),
      `M anchored a marker over “${h!.t.split("\n")[0]}”`,
    );
  }
  assert.deepEqual(errors, []);
});

test("an anchored marker takes its element's time; Copy markers indents a comment under a number of any width", async () => {
  const list: Record<string, unknown>[] = Array.from({ length: 10 }, (_, i) => ({
    t: 1793700000 + 600 * i,
    n: `M${i + 1}`,
  }));
  // Kept at another time than its turn's, 10:15.
  list[0] = { t: 1793613600, n: "Catalogue", at: { s: UID0, p: "aaaa1111-u031" } };
  list[9].c = "First line\nsecond line";
  await keep(list);
  await press("All");
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.locator("#locBtn").click();
  await page.locator("#mcopy").click();
  const text = await clipboard();
  assert.ok(text.startsWith(`1. Catalogue · 2026-11-02 10:15:00 +01:00\n   claude:${UID0}/aaaa1111-u031`), text);
  assert.ok(text.endsWith("\n    First line\n    second line"), text);
  assert.deepEqual(errors, []);
});

test("a marker anchored to a Codex thread keeps its host, and its element, as the page opens again", async () => {
  const thread = "019a0000-0000-7000-8000-00000000c0de";
  const marker = { t: 1793700000, n: "Jams", at: { s: thread, host: "codex", p: "msg_u1" } };
  await keep([marker]);
  assert.deepEqual(await stored(), [marker]);
  const flag = await tooltip(starts("Jams · marker 1\n"));
  assert.ok(flag, "no flag for the marker");
  assert.doesNotMatch(flag.t, /is not on this page/);
  await press("All");
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.locator("#locBtn").click();
  await page.locator("#mcopy").click();
  assert.match(
    await clipboard(),
    new RegExp(`^1\\. Jams · 2026-11-03 10:00:\\d\\d \\+01:00\\n   codex:${thread}/msg_u1$`),
  );
  assert.deepEqual(errors, []);
});

test("in older data, two sessions sharing an id are named by neither, a session matches by the start of its id, and a turn without its id has no Mark", async () => {
  const d = fixture();
  delete d.sessions[0].uid;
  delete d.sessions[1].uid;
  d.sessions[1].id = d.sessions[0].id;
  delete d.prompts.find((p: { id: string }) => p.id === "aaaa1111-u031").id;
  d.commits[1][3] = "";
  usePage(await open(writePage(tmp, JSON.stringify(d), path.join(tmp, "older.html")) + "#ref=claude:aaaa1111"));
  await page.waitForFunction(() =>
    document.querySelector("#panel")!.textContent!.includes("A reference to nothing on this page"),
  );
  // By the start of its id, not by a part within.
  await search("cccc3333-0000");
  assert.ok((await page.locator('#panel [data-go="s"]').count()) > 0);
  await page.locator("#clearBtn").click();
  await page.fill("#q", "3333-0000-4000");
  await page.waitForFunction(() => /found/.test(document.querySelector("#panel h2")?.textContent ?? ""));
  assert.equal(await page.locator('#panel [data-go="s"]').count(), 0);
  await find("catalogue", "p");
  assert.match(await page.locator("#panel").innerText(), /Write the catalogue/);
  assert.equal(await page.locator("#mark").count(), 0);
  // A commit whose message the data does not hold is named by its hash.
  await keep([{ t: 1793615405, n: "Totals", at: { r: "example/shop", h: "0b158d7c24" } }]);
  await page.locator("#locBtn").click();
  assert.match(await page.locator("#locPop [data-mk]").innerText(), /On the commit 0b158d7c24(?! “)/);
  assert.deepEqual(errors, []);
});
