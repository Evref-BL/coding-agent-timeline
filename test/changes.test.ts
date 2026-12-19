// What is left out or replaced before sharing, by reference: lib/changes.ts,
// which `page --changes` and the page's export apply.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { changed, changedWords, named, placeOf, type Change } from "../lib/changes.ts";
import { mapTexts, type PageData } from "../lib/data.ts";

const data = JSON.parse(
  fs.readFileSync(path.join(import.meta.dirname, "fixture", "expected", "forges", "data.json"), "utf8"),
) as PageData;
const session = `claude:${data.sessions[0].uid}`;
const turn = data.prompts.findIndex((p) => p.mx?.length && p.a);

test("a reference names a session, a turn, a commit, a pull request or a release", () => {
  const p = data.prompts[turn],
    c = data.commits[0],
    pr = data.prs[0],
    repo = data.repos[c[1]];
  for (const [ref, k, i] of [
    [session, "session", 0],
    [`claude:${data.sessions[0].id}`, "session", 0],
    [`${session}/${p.id}`, "prompt", turn],
    [`${session}/#${p.n}`, "prompt", turn],
    [pr.u, "pr", 0],
    [`${pr.r}#${pr.n}`, "pr", 0],
    [data.releases[0].u, "release", 0],
    [c[2], "commit", 0],
    [c[2] + "0".repeat(40 - c[2].length), "commit", 0],
    [data.commitUrls[repo] + c[2], "commit", 0],
  ] as const)
    assert.deepEqual(placeOf(data, ref), { k, i: [i] }, ref);
  for (const ref of [`${session}/#999`, "claude:zzzz", "example/shop#999", "abc", "https://example.com/x"])
    assert.equal(placeOf(data, ref), null, ref);
});

test("an item left out is not in the data, a text left out is empty", () => {
  const pr = data.prs[0],
    c = data.commits[0],
    p = data.prompts[turn];
  const { data: d, unknown } = changed(data, [
    { ref: pr.u },
    { ref: c[2] },
    { ref: data.releases[0].u },
    { ref: `${session}/${p.id}` },
  ]);
  assert.deepEqual(unknown, []);
  assert.equal(d.prs.length, data.prs.length - 1);
  assert.ok(!d.prs.some((x) => x.u === pr.u));
  assert.ok(!d.commits.some((x) => x[2] === c[2]));
  assert.equal(d.releases.length, data.releases.length - 1);
  const q = d.prompts[turn];
  assert.deepEqual([q.x, q.a, q.mx?.map(([, x]) => x)], ["", undefined, p.mx!.map(() => "")]);
  // The rest is as it was.
  assert.deepEqual(d.prompts[turn + 1], data.prompts[turn + 1]);
  assert.equal(d.sessions.length, data.sessions.length);
});

test("a text is replaced whole, or where it holds a passage, in one part or all", () => {
  const p = data.prompts[turn],
    ref = `${session}/${p.id}`,
    word = p.x.split(" ")[1];
  const made = (...changes: Change[]) => changed(data, changes);
  assert.equal(made({ ref, text: "A prompt" }).data.prompts[turn].x, "A prompt");
  assert.equal(made({ ref, part: "prompt", find: word, text: "X" }).data.prompts[turn].x, p.x.split(word).join("X"));
  assert.equal(made({ ref, part: "answer", text: "An answer" }).data.prompts[turn].a, "An answer");
  assert.equal(made({ ref, part: "answer" }).data.prompts[turn].a, undefined);
  // A message, by its text.
  const message = made({ ref, find: p.mx![0][1], text: "A message" }).data.prompts[turn].mx![0];
  assert.deepEqual(message, [p.mx![0][0], "A message"]);
  // A passage in all its texts; two changes of one turn both made.
  const both = made({ ref, find: word, text: "X" }, { ref, part: "answer", text: "Done." }).data.prompts[turn];
  assert.deepEqual([both.x, both.a], [p.x.split(word).join("X"), "Done."]);
  assert.equal(made({ ref: session, text: "Shop" }).data.sessions[0].title, "Shop");
  assert.equal(made({ ref: data.prs[0].u, text: "A fix" }).data.prs[0].x, "A fix");
  assert.equal(made({ ref: data.commits[0][2], find: "price", text: "cost" }).data.commits[0][3], "Add the cost list");
});

test("a change that names nothing, or finds nothing, is said", () => {
  const p = data.prompts[turn],
    ref = `${session}/${p.id}`;
  const wrong: Change[] = [
    { ref: "example/shop#999" },
    { ref, find: "no such words", text: "X" },
    { ref, part: "prompt", find: "no such words", text: "X" },
    { ref: data.releases[0].u, text: "X" },
    { ref: session, part: "answer", text: "X" },
  ];
  const { data: d, unknown } = changed(data, wrong);
  assert.deepEqual(unknown, wrong);
  assert.equal(d.prompts[turn].x, p.x);
  // A pull request left out stays left out, whatever else changes it, in either order.
  const pr: Change[] = [{ ref: data.prs[0].u }, { ref: data.prs[0].u, text: "X" }];
  for (const list of [pr, [...pr].reverse()]) {
    const out = changed(data, list);
    assert.deepEqual(out.unknown, []);
    assert.equal(out.data.prs.length, data.prs.length - 1);
  }
});

test("what a change takes out is taken out wherever else the data writes it", () => {
  // The fixture's commit "Add the price list" is also a call's command.
  const at = data.commits.findIndex((c) => c[3] === "Add the price list");
  const quoted = (d: PageData) => d.details.filter((x) => x.includes("Add the price list")).length;
  assert.ok(quoted(data) > 0);
  const { data: left } = changed(data, [{ ref: data.commits[at][2] }]);
  assert.equal(quoted(left), 0);
  const { data: renamed } = changed(data, [{ ref: data.commits[at][2], text: "A change" }]);
  assert.equal(quoted(renamed), 0);
  assert.ok(renamed.details.some((x) => x.includes("A change")));
  // A passage, in every text a person or an agent wrote, the view's too.
  const words = "price list";
  const withAll: PageData = {
    ...data,
    depth: { args: data.details.map((x) => ({ command: x, n: 1 })), answers: data.details.map((x) => x || null) },
    init: { q: words, markers: [{ t: 0, n: `the ${words}`, c: `a ${words}` }] },
  };
  const { data: d } = changed(withAll, [{ ref: `${session}/${data.prompts[turn].id}`, find: words, text: "cost" }]);
  assert.ok(JSON.stringify(withAll).includes(words));
  assert.ok(!JSON.stringify(d).includes(words));
  // What the data goes by stays.
  assert.deepEqual(
    d.commits.map((c) => c[2]),
    data.commits.map((c) => c[2]),
  );
});

/** The fixture with its turn's texts as given, and the rest of it. */
const given = (texts: Partial<PageData["prompts"][number]>, more: Partial<PageData> = {}): PageData => ({
  ...data,
  prompts: data.prompts.map((q, i) => (i === turn ? { ...q, ...texts } : q)),
  ...more,
});
const turnRef = `${session}/${data.prompts[turn].id}`;

test("each change reads the texts as they were, once", () => {
  const p = data.prompts[turn];
  assert.ok(p.x.includes("price list"));
  const once = changed(data, [
    { ref: turnRef, part: "prompt", find: "price list", text: "price list of the shop" },
  ]).data;
  assert.equal(once.prompts[turn].x, p.x.replace("price list", "price list of the shop"));
  const title = data.sessions[0].title;
  const named = changed(data, [{ ref: session, text: `${title} (draft)` }]).data;
  assert.equal(named.sessions[0].title, `${title} (draft)`);
  // What one change takes out is taken out of a text another changed, in
  // either order.
  const d = given({ x: "Now check the secret plan and Acme Corp" });
  const two: Change[] = [
    { ref: turnRef, part: "prompt", find: "secret plan", text: "X" },
    { ref: session, find: "Acme Corp", text: "Client" },
  ];
  for (const list of [two, [...two].reverse()]) {
    const { data: out, unknown } = changed(d, list);
    assert.deepEqual(unknown, [{ ref: session, find: "Acme Corp", text: "Client" }]);
    assert.equal(out.prompts[turn].x, "Now check the X and Acme Corp");
  }
  const both = given({ x: "Now check the secret plan and Acme Corp", a: "Acme Corp agreed." });
  const out = changed(both, [
    { ref: turnRef, part: "prompt", find: "secret plan", text: "X" },
    { ref: turnRef, part: "answer", find: "Acme Corp", text: "Client" },
  ]).data.prompts[turn];
  assert.deepEqual([out.x, out.a], ["Now check the X and Client", "Client agreed."]);
});

test("a text written whole comes out as written, and a name goes elsewhere by find", () => {
  const was = "Email bob@acme.com the Q3 report";
  const d = given(
    { x: was, a: "I emailed bob@acme.com the report." },
    { details: [...data.details, "mail bob@acme.com < report.pdf", `echo ${was}`] },
  );
  const now = "Email [x] the Q3 report";
  const whole = changed(d, [{ ref: turnRef, part: "prompt", text: now }]).data;
  // What the person wrote, as written; quoted whole elsewhere, the same.
  assert.deepEqual(
    [whole.prompts[turn].x, whole.prompts[turn].a, whole.details.slice(-2)],
    [now, d.prompts[turn].a, ["mail bob@acme.com < report.pdf", `echo ${now}`]],
  );
  // The address, by a find of its own: in the turn's texts and wherever else.
  const both = changed(d, [
    { ref: turnRef, part: "prompt", text: now },
    { ref: turnRef, find: "bob@acme.com", text: "[x]" },
  ]).data;
  assert.deepEqual(
    [both.prompts[turn].x, both.prompts[turn].a, both.details.slice(-2)],
    [now, "I emailed [x] the report.", ["mail [x] < report.pdf", `echo ${now}`]],
  );
  // A text replaced by itself changes nothing.
  assert.deepEqual(changed(d, [{ ref: turnRef, part: "prompt", text: was }]).data, d);
});

test("what is taken out elsewhere is taken out as words, a whole text from two words on", () => {
  const d = given(
    { x: "Fix the\nlogin now", a: "Yes", mx: [[1, "顧客の合併計画を確認して"]] },
    {
      details: ["Yes, look at the token", "echo Fix the login now", "顧客の合併計画を確認", "Fix the login nowhere"],
      failMsgs: ["Fix the login now failed"],
      failPats: ["Fix the login now failed"],
    },
  );
  const of = (...list: Change[]) => changed(d, list).data;
  // One word, such as "Yes", is no quotation of a text.
  assert.deepEqual(of({ ref: turnRef, part: "answer" }).details, d.details);
  // Two words or more, whatever spaces or line breaks are between them, as words.
  const out = of({ ref: turnRef, part: "prompt" });
  assert.deepEqual(out.details.slice(1), ["echo ", d.details[2], "Fix the login nowhere"]);
  assert.deepEqual([out.failMsgs, out.failPats], [[" failed"], [" failed"]]);
  // In Chinese or Japanese, its letters are its edges.
  assert.equal(of({ ref: turnRef, find: "合併計画", text: "X" }).details[2], "顧客のXを確認");
  // Places that overlap are taken out as one.
  const over = changed(given({ x: "we said foo bar baz qux here" }), [
    { ref: turnRef, part: "prompt", find: "foo bar", text: "" },
    { ref: turnRef, part: "prompt", find: "bar baz qux", text: "" },
  ]).data;
  assert.equal(over.prompts[turn].x, "we said  here");
});

test("a find takes only its passage out, where it finds it, and is never empty", () => {
  const p = data.prompts[turn],
    word = p.x.split(" ")[1];
  const gone = changed(data, [{ ref: turnRef, find: word }]);
  assert.deepEqual(gone.unknown, []);
  assert.equal(gone.data.prompts[turn].x, p.x.split(word).join(""));
  const at = data.commits.findIndex((c) => c[3] === "Add the price list");
  const subject = changed(data, [{ ref: data.commits[at][2], find: "price " }]).data;
  assert.equal(subject.commits.length, data.commits.length);
  assert.equal(subject.commits[at][3], "Add the list");
  // As words in its item's own texts too.
  const ana = changed(given({ x: "Analyse the logs Ana sent", mx: [[1, "Analysing the logs now."]] }), [
    { ref: turnRef, find: "Ana", text: "Bea" },
  ]).data.prompts[turn];
  assert.deepEqual([ana.x, ana.mx], ["Analyse the logs Bea sent", [[1, "Analysing the logs now."]]]);
  for (const find of ["no such words", "", "  "]) {
    const none = changed(data, [
      { ref: turnRef, find },
      { ref: data.commits[at][2], find },
    ]);
    assert.equal(none.unknown.length, 2, JSON.stringify(find));
    assert.deepEqual(none.data, data);
  }
});

test("a long text, a long word, and a text that starts with an emoji are found, and the search ends", () => {
  const long = Array.from({ length: 5000 }, (_, i) => `w${i}`).join(" ");
  const d = given({ x: long }, { details: [`said: ${long}.`] });
  assert.equal(changed(d, [{ ref: turnRef, part: "prompt" }]).data.details[0], "said: .");
  const json = `Parse this: ${JSON.stringify(Array.from({ length: 3000 }, (_, i) => ({ id: i, ok: true })))}`;
  assert.equal(
    changed(given({ x: json }, { details: [`echo ${json}`] }), [{ ref: turnRef, part: "prompt" }]).data.details[0],
    "echo ",
  );
  const party = given(
    { x: "🎉 All tests pass now and the build is green on main." },
    { details: ["🎉 All tests pass now and the build is red.", "🍵 Acmex and 🍵 Acme"] },
  );
  const ends = changed(party, [
    { ref: turnRef, part: "prompt" },
    { ref: turnRef, find: "build", text: "run" },
  ]).data;
  assert.deepEqual(ends.details, ["🎉 All tests pass now and the run is red.", "🍵 Acmex and 🍵 Acme"]);
  const tea = changed(given({ x: "🍵 Acme" }, { details: ["🍵 Acmex and 🍵 Acme"] }), [
    { ref: turnRef, find: "🍵 Acme", text: "X" },
  ]).data;
  assert.equal(tea.details[0], "🍵 Acmex and X");
});

test("changes are made the same in any order, a text written whole kept as written", () => {
  const orders = (d: PageData, list: Change[]) => [changed(d, list).data, changed(d, [...list].reverse()).data];
  const other = data.prompts.findIndex((q, i) => i !== turn && q.s === 0 && q.id);
  const otherRef = `${session}/${data.prompts[other].id}`;
  // A name replaced two ways: one rule picks.
  const d = given({ x: "Acme Corp rocks" }, { details: ["mail Acme"] });
  const picks = orders(d, [
    { ref: turnRef, find: "Acme", text: "Client" },
    { ref: turnRef, find: "Acme", text: "Customer" },
  ]);
  assert.deepEqual(picks[0], picks[1]);
  // Found wins over replaced, which wins over left out.
  const twice = (x: string, a: string) => ({
    ...d,
    prompts: d.prompts.map((q, i) => (i === turn ? { ...q, x } : i === other ? { ...q, x: a } : q)),
    details: ["Acme Corp here"],
  });
  for (const out of orders(twice("Acme Corp", "Acme Corp"), [
    { ref: turnRef, part: "prompt" },
    { ref: otherRef, text: "Client Inc" },
  ]))
    assert.equal(out.details[0], "Client Inc here");
  // A passage found that crosses another's place in a text goes whole.
  for (const out of orders(d, [
    { ref: turnRef, find: "Acme Corp", text: "Client" },
    { ref: turnRef, find: "Corp", text: "Inc" },
  ]))
    assert.equal(out.prompts[turn].x, "Client rocks");
  // A text written whole stays as written, whatever else finds in it.
  for (const out of orders(twice("Acme Corp rocks", "Acme Corp"), [
    { ref: turnRef, part: "prompt", text: "Acme Big Corp rocks" },
    { ref: turnRef, find: "rocks", text: "rolls" },
    { ref: otherRef, part: "prompt" },
  ]))
    assert.equal(out.prompts[turn].x, "Acme Big Corp rocks");
  // Left out wins over written whole.
  for (const out of orders(d, [
    { ref: turnRef, part: "prompt" },
    { ref: turnRef, part: "prompt", text: "X" },
  ]))
    assert.equal(out.prompts[turn].x, "");
});

test("a whole text is no quotation of another turn's text", () => {
  const other = data.prompts.findIndex((q, i) => i !== turn && q.s === 0 && q.a !== undefined);
  const d: PageData = {
    ...data,
    prompts: data.prompts.map((q, i) =>
      i === turn
        ? { ...q, x: "Thank you", a: "Thank you, done.", mx: [[1, "Now let me run the tests."]] }
        : i === other
          ? { ...q, a: "Thank you for the list.", mx: [[1, "Now let me run the tests."]] }
          : q,
    ),
    details: ["echo Thank you"],
  };
  const out = changed(d, [
    { ref: turnRef, part: "prompt" },
    { ref: turnRef, part: "message", find: "Now let me run the tests.", text: "Running the tests." },
  ]).data;
  // Its own turn, and the texts of no turn, quote it; another turn does not.
  assert.deepEqual(
    [out.prompts[turn].a, out.details[0], out.prompts[other].a, out.prompts[other].mx],
    [", done.", "echo ", "Thank you for the list.", [[1, "Now let me run the tests."]]],
  );
  // Each turn's own text takes the place of what it quotes of itself.
  const same = "Rename the list for Bob Smith";
  const pair: PageData = {
    ...d,
    prompts: d.prompts.map((q, i) =>
      i === turn || i === other ? { ...q, x: same, a: `Sure. ${same} is done`, mx: undefined } : q,
    ),
  };
  const both = changed(pair, [
    { ref: turnRef, part: "prompt" },
    { ref: `${session}/${data.prompts[other].id}`, part: "prompt", text: "Rename it" },
  ]).data;
  assert.deepEqual([both.prompts[turn].a, both.prompts[other].a], ["Sure.  is done", "Sure. Rename it is done"]);
  // As it was written, composed and decomposed letters mixed.
  const mixed = "Ask Ze\u0301lie Müller about it";
  const named = given({ x: mixed }, { sessions: data.sessions.map((x, i) => (i ? x : { ...x, title: mixed })) });
  assert.equal(changed(named, [{ ref: turnRef, part: "prompt" }]).data.sessions[0].title, "");
  // However it is spaced, a passage found wins over a text left out.
  const spaced = given({ x: "Acme\nCorp" }, { details: ["mail Acme Corp today"] });
  for (const list of [
    [
      { ref: turnRef, part: "prompt" },
      { ref: turnRef, find: "Acme\nCorp", text: "Client" },
    ],
    [
      { ref: turnRef, find: "Acme\nCorp", text: "Client" },
      { ref: turnRef, part: "prompt" },
    ],
  ] as Change[][])
    assert.equal(changed(spaced, list).data.details[0], "mail Client today");
  // A long run of signs is counted at once.
  const t = performance.now();
  changed(given({ x: `see ${"─".repeat(50000)} here` }), [{ ref: turnRef, part: "prompt" }]);
  assert.ok(performance.now() - t < 1000);
});

test("a text is found as words wherever it is, composed or not", () => {
  const nfd = "Gérard";
  const d = given({ x: "la la and Gérard" }, { details: ["bla la la", `with ${nfd}`, `${nfd}`] });
  const out = changed(d, [
    { ref: turnRef, find: "la la", text: "X" },
    { ref: turnRef, find: "Gérard", text: "G." },
  ]).data;
  assert.deepEqual(out.details, ["bla X", "with G.", "G."]);
  // Not inside a word that holds a mark.
  const inside = changed(given({ x: "rard" }, { details: [`with ${nfd}`] }), [
    { ref: turnRef, find: "rard", text: "X" },
  ]);
  assert.equal(inside.data.details[0], `with ${nfd}`);
});

test("the words changed in a text are found, names, addresses and numbers among them", () => {
  const was = "Please update the README for Acme, then mail bob@acme.com from 10.20.30.40";
  const now = "Please update this README for Client, then mail bob@example.com from 1.2.3.4";
  assert.deepEqual(
    changedWords(was, now).map(({ find, text, name }) => [find, text, name]),
    [
      ["the", "this", false],
      ["Acme", "Client", true],
      ["bob@acme.com", "bob@example.com", true],
      ["10.20.30.40", "1.2.3.4", true],
    ],
  );
  // A capital that starts a line, a list's item or a sentence is no name; one
  // after "Mr." or "e.g.", or inside a word, is.
  const name = (text: string, word: string) => named(text, text.indexOf(word), text.indexOf(word) + word.length);
  for (const [text, word, is] of [
    ["Mr. Smith came", "Smith", true],
    ["see e.g. Acme", "Acme", true],
    ["Client: Acme", "Acme", true],
    ["ask the iPhone team", "iPhone", true],
    ["Continue", "Continue", false],
    ["Done. Please check", "Please", false],
    ["notes:\n- Update the docs", "Update", false],
    ["Why? Because", "Because", false],
    ["I don't know", "don't", false],
    ["read about the contract terms", "about the contract", true],
    ["the docs", "the docs", false],
    ["pull request 7 holds it", "7", false],
    ["then I said", "I", false],
    ["so I'm here", "I'm", false],
    ["that is OK now", "OK", false],
    ["Hi. Please look", "Please", false],
    ["it ends here... Then", "Then", false],
    ["see v1.2. Then", "Then", false],
    ["that is, i.e. this", "i.e.", false],
    ["please ask J. Smith about it", "Smith", true],
    ["envoyer à M. Dupont demain", "Dupont", true],
    ["made in the U.S. Then", "Then", false],
    ["see https://x.ai now", "https://x.ai", true],
    ["call 555-1234", "555-1234", true],
    ["顧客の合併計画", "合併", true],
  ] as const)
    assert.equal(name(text, word), is, `${word} in ${text}`);
  // Spaces both sides share stay out of it.
  assert.deepEqual(
    changedWords("ask Bobby now", "ask [y] now").map((r) => r.find),
    ["Bobby"],
  );
  // A Latin word ends where Chinese or Japanese starts.
  assert.deepEqual(
    changedWords("请联系Acme合作", "请联系Client合作").map((r) => r.find),
    ["Acme"],
  );
});

test("the words changed in a long text are found apart, and put back give the text", () => {
  const filler = (n: number, s: string) => Array.from({ length: n }, (_, i) => `${s}${i}`);
  const words = filler(3000, "w");
  words[10] = "Acme";
  const after = filler(3000, "v");
  after[2990] = "Bobby";
  const log = filler(40, "log line ").join("\n");
  const was = [...words, log, ...after].join(" ");
  const now = [...words, ...after].join(" ").replace("Acme", "[x]").replace("Bobby", "[y]");
  const finds = changedWords(was, now).map((r) => r.find);
  assert.ok(finds.includes("Acme") && finds.includes("Bobby"), JSON.stringify(finds.map((f) => f.slice(0, 20))));
  // Made-up edits, the same each run: the places changed, put back, give the text.
  let seed = 7;
  const random = (n: number) => (((seed = (seed * 48271) % 2147483647) % n) + n) % n;
  const pieces = ["the", "Acme", " ", "  ", "\n", ",", "bob@acme.com", "10.2.3.4", "合併", "Gérard", "é", "🍵", "x"];
  const text = (n: number) => Array.from({ length: n }, () => pieces[random(pieces.length)]).join("");
  for (let k = 0; k < 300; k++) {
    const a = text(random(k < 290 ? 40 : 4000)),
      list = a.match(/[^]/gu) ?? [];
    for (let e = random(k < 290 ? 6 : 900); e >= 0; e--)
      list.splice(random(list.length + 1), random(3), text(random(3)));
    const b = list.join("");
    let out = "",
      at = 0;
    for (const r of changedWords(a, b)) {
      assert.ok(r.at >= at && a.startsWith(r.find, r.at));
      out += a.slice(at, r.at) + r.text;
      at = r.at + r.find.length;
    }
    assert.equal(out + a.slice(at), b, JSON.stringify([a.slice(0, 80), b.slice(0, 80)]));
  }
});

test("a message is changed by its whole text, and only the messages", () => {
  const d = given({
    mx: [
      [1, "ok"],
      [2, "look at the token"],
      [3, "Done."],
      [4, "Done. Pushing now."],
    ],
  });
  const p = d.prompts[turn];
  const out = changed(d, [
    { ref: turnRef, part: "message", find: "ok", text: "" },
    { ref: turnRef, part: "message", find: "Done.", text: "Done!" },
  ]).data.prompts[turn];
  assert.deepEqual([out.x, out.a], [p.x, p.a]);
  assert.deepEqual(
    out.mx!.map(([, m]) => m),
    ["", "look at the token", "Done!", "Done. Pushing now."],
  );
  assert.equal(changed(d, [{ ref: turnRef, part: "message", find: "no such words", text: "" }]).unknown.length, 1);
});

test("changes reach every text the contract shows, or one it names as a name", () => {
  // The texts mapTexts reaches, by their path; those a change leaves are names.
  const NAMES = new Set([
    ".apiErrors[][]",
    ".checkKinds[]",
    ".evidence[].source",
    ".failClasses[]",
    ".kinds[].n",
    ".prices.rows[][]",
    ".projects[]",
    ".prompts[].br",
    ".prompts[].m",
    ".prs[].r",
    ".releases[].by",
    ".releases[].g",
    ".releases[].r",
    ".repos[]",
    ".sessions[].entry",
    ".tools[]",
  ]);
  // The fixture, with each part a page or a report may hold.
  const all: PageData = {
    ...data,
    depth: { args: data.details.map((x) => ({ command: x })), answers: data.details.map((x) => x || null) },
    evidence: [{ source: "a tool", title: "Versions", facts: [["Pharo", "13"]], text: "a log" }],
    init: { q: "a search", markers: [{ t: 0, n: "a marker", c: "a comment" }] },
  };
  const paths = (d: unknown, take: (s: string) => boolean) => {
    const out = new Set<string>();
    const walk = (v: unknown, p: string) => {
      if (typeof v === "string") {
        if (take(v)) out.add(p.replace(/\[\d+\]/g, "[]").replace(/^\.plugins\.[^.]+/, ".plugins.*"));
      } else if (Array.isArray(v)) v.forEach((x, i) => walk(x, `${p}[${i}]`));
      else if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) walk(x, `${p}.${k}`);
    };
    walk(d, "");
    return out;
  };
  const MARK = " zzqq";
  const marked = mapTexts(all, (s) => s + MARK);
  const shown = paths(marked, (s) => s.endsWith(MARK));
  const { data: d } = changed(marked, [{ ref: `${session}/${data.prompts[turn].id}`, find: "zzqq", text: "" }]);
  const reached = paths(d, (s) => s.endsWith(" "));
  const missed = [...shown].filter((p) => !reached.has(p) && !NAMES.has(p) && !p.startsWith(".plugins.*"));
  assert.deepEqual(missed, []);
  assert.ok(reached.has(".evidence[].facts[][]") && reached.has(".init.markers[].n"));
});

test("a hash, or an address, names the same commit in each repository that holds it", () => {
  const c = data.commits[0];
  const twice: PageData = {
    ...data,
    repos: [...data.repos, "fork/shop"],
    commits: [...data.commits, [c[0], data.repos.length, ...c.slice(2)] as typeof c],
  };
  for (const ref of [c[2], data.commitUrls[data.repos[c[1]]] + c[2]]) {
    const { data: d, unknown } = changed(twice, [{ ref }]);
    assert.deepEqual(unknown, [], ref);
    assert.ok(!d.commits.some((x) => x[2] === c[2]), ref);
  }
});
