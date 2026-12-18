// What a report blanks. The keys and tokens are made here, not written out,
// so that no scanner takes this file for one holding secrets.
import assert from "node:assert/strict";
import test from "node:test";
import { CALL, mapTexts, pageData, readData } from "../lib/data.ts";
import { generate } from "../scripts/probe/generate.ts";
import { redacted } from "../lib/blanked.ts";
import { BLANKED, entropy, redactor, secretsRedactor } from "../lib/redact.ts";

const SECRET = "[redacted secret]";
const random = (n: number, chars = "aZ3kQ9xP2mW7vB5nR8tL4yD6") =>
  Array.from({ length: n }, (_, i) => chars[(i * 7 + (i >> 2)) % chars.length]).join("");

test("the home folder reads ~, however a path writes it", () => {
  const mac = redactor({ home: "/Users/jane.doe" });
  assert.equal(mac("cd /Users/jane.doe/work && ls /Users/jane.doe"), "cd ~/work && ls ~");
  assert.equal(
    mac("/Users/jane.doe2/x /Users/jane.doe.old"),
    "/Users/[redacted user]/x /Users/[redacted user]",
    "another's home folder, of a longer name",
  );
  const win = redactor({ home: "C:\\Users\\Jane" });
  assert.equal(
    win(String.raw`C:\Users\Jane\a c:/users/jane/b C:\\Users\\Jane\\c /c/Users/Jane/d`),
    String.raw`~\a ~/b ~\\c ~/d`,
  );
  assert.equal(mac("~/.claude/projects/-Users-jane-doe-work-shop/1.jsonl"), "~/.claude/projects/~-work-shop/1.jsonl");
  assert.equal(mac.count + win.count, 2, "the home folder is rewritten, not counted");
});

test("the home folder reads ~ where a label cut it", () => {
  const r = redactor({ home: "/Users/jane.doe" });
  assert.equal(r("cd /Users/jane.d…"), "cd ~…");
  assert.equal(r("ls '/tmp/-Users-jane-do…"), "ls '/tmp/~…");
  assert.equal(r("cd /Users/jane.doe2…"), "cd /Users/[redacted user]", "another's, of a longer name");
  assert.equal(r("cd /Users/ada…"), "cd /Users/[redacted user]");
  assert.equal(r("cd /Users/jane.d"), "cd /Users/[redacted user]", "not cut: another's");
  const win = redactor({ home: "C:\\Users\\Jane Doe" });
  for (const text of [
    "C:\\Users\\Jane D…",
    "c:/users/jane d…",
    "/c/Users/Jane…",
    "C:\\\\Users\\\\J…",
    "C--Users-Jane-Do…",
  ])
    assert.equal(win(`dir "${text}`), `dir "~…`, text);
  assert.equal(
    win("dir C:\\Users\\Ada Lovelace\\x C:\\Users\\Ada L…"),
    "dir C:\\Users\\[redacted user]\\x C:\\Users\\[redacted user]…",
  );
  for (const home of ["", "~", "/", "/Users/jane/"])
    assert.equal(redactor({ home })("a… null b…"), "a… null b…", JSON.stringify(home));
});

test("another home folder keeps its place, without whose it is", () => {
  const r = redactor({ home: "/Users/jane.doe" });
  const user = "[redacted user]";
  for (const [text, expected] of [
    ["ls /Users/ada/shop '/home/bob' /Users/jane.doe/x", `ls /Users/${user}/shop '/home/${user}' ~/x`],
    ["scp pi:/home/ada/a . && cc -I/home/ada/include", `scp pi:/home/${user}/a . && cc -I/home/${user}/include`],
    ["file:///Users/ada/a.html /mnt/c/Users/ada/b", `file:///Users/${user}/a.html /mnt/c/Users/${user}/b`],
    ["C:\\Users\\Ada Lovelace\\shop c:/Users/Ada/b", `C:\\Users\\${user}\\shop c:/Users/${user}/b`],
    ['"C:\\\\Users\\\\Ada\\\\b" && dir C:\\Users\\Ada', `"C:\\\\Users\\\\${user}\\\\b" && dir C:\\Users\\${user}`],
    ["/tmp/-Users-ada-shop/1.jsonl C--Users-ada-shop", `/tmp/-Users-${user}/1.jsonl C--Users-${user}`],
    ['"C:\\Users\\Ada Lovelace" C:\\Users\\Ada && ls src\\a', `"C:\\Users\\${user}" C:\\Users\\${user} && ls src\\a`],
    ['{"cd x\\n/Users/ada"} \\\\wsl$\\Ubuntu\\home\\ada', `{"cd x\\n/Users/${user}"} \\\\wsl$\\Ubuntu\\home\\${user}`],
    ["\x1b[32m/Users/ada\x1b[0m /mnt/c/users/ada/b", `\x1b[32m/Users/${user}\x1b[0m /mnt/c/users/${user}/b`],
    [
      "file:///c%3A/Users/Ada/b http://localhost:5173/@fs/Users/ada/b",
      `file:///c%3A/Users/${user}/b http://localhost:5173/@fs/Users/${user}/b`,
    ],
    // Those that tell nobody apart, and what only looks like one.
    ["GET /api/v1/Users/42 /api/users/ada", "GET /api/v1/Users/42 /api/users/ada"],
    ["/home/runner/work /Users/Shared/a -home-runner-work", "/home/runner/work /Users/Shared/a -home-runner-work"],
    ["https://example.org/home/pricing src/home/a.ts", "https://example.org/home/pricing src/home/a.ts"],
    ["./home/a fix-home-page ~/home/a", "./home/a fix-home-page ~/home/a"],
    ["ls /home/$USER /Users/*/a /Users/<name> /Users/.../b", "ls /home/$USER /Users/*/a /Users/<name> /Users/.../b"],
  ])
    assert.equal(r(text), expected);
  assert.equal(r(r("/Users/ada/a")), `/Users/${user}/a`, "what is blanked stays as it is");
});

test("the user's names and the machine's are blanked where they stand alone", () => {
  const r = redactor({ users: ["jdoe", "Jane Doe", "runner", ""], host: "JDOE-MBP.local" });
  assert.equal(
    r("whoami: jdoe; Author: Jane Doe; host jdoe-mbp"),
    "whoami: [redacted user]; Author: [redacted user]; host [redacted host]",
  );
  assert.equal(r("github.com/jane-doe janedoe Jane_Doe"), "github.com/[redacted user] [redacted user] [redacted user]");
  assert.equal(r("jdoes jdoe-x x.jdoe jdoe.txt runner"), "jdoes jdoe-x x.jdoe jdoe.txt runner");
  assert.equal(r("JDOE-MBP.local"), "[redacted host]");
  assert.equal(
    redactor({ host: "Mac.lan" })("VM: Mac OS - arm64"),
    "VM: Mac OS - arm64",
    "a machine named for its kind",
  );
  assert.equal(r.count, 7);
});

test("emails are blanked, but not git's SSH address or a no-reply one", () => {
  const r = redactor();
  assert.equal(
    r("Jane <jane.doe+x@mail.example.org>, git@github.com:org/r.git, noreply@example.com"),
    "Jane <[redacted email]>, git@github.com:org/r.git, noreply@example.com",
  );
});

test("keys and tokens are blanked by their shape", () => {
  const r = redactor();
  const tokens = [
    "ghp_" + random(36),
    "github_pat_" + random(82),
    "glpat-" + random(20),
    "AKIA" + "QWERTYUIOPASDFGH",
    "sk-ant-api03-" + random(40),
    "sk-proj-" + random(40),
    "AIza" + random(35),
    "npm_" + random(36),
    "xoxb-" + random(30),
    `ey${random(20)}.ey${random(20)}.${random(20)}`,
  ];
  for (const t of tokens) assert.equal(r(`token ${t} here`), `token ${SECRET} here`, t.slice(0, 8));
  assert.equal(
    r(`-----BEGIN OPENSSH PRIVATE KEY-----\n${random(70)}\n-----END OPENSSH PRIVATE KEY-----\nnext`),
    `${SECRET}\nnext`,
  );
  assert.equal(r(`-----BEGIN RSA PRIVATE KEY-----\n${random(70)}\n`), SECRET, "a key an answer's clip cut");
  assert.equal(r(`Authorization: Bearer ${random(30)}`), `Authorization: Bearer ${SECRET}`);
  assert.equal(r("https://jane:hunter22@example.com/repo"), `https://${SECRET}@example.com/repo`);
});

test("a key or token is blanked where a label cuts it", () => {
  const r = redactor();
  for (const t of [
    "ghp_" + random(36),
    "sk-ant-api03-" + random(40),
    "AKIA" + "QWERTYUIOPASDFGH",
    "glpat-" + random(20),
  ])
    for (const n of [15, t.length - 1])
      assert.equal(r(`curl ?t=${t.slice(0, n)}…`), `curl ?t=${SECRET}…`, t.slice(0, 8));
  assert.equal(r(`curl ?t=ghp_${random(30)}`), `curl ?t=${SECRET}`, "a message is cut without a mark");
  const jwt = `ey${random(20)}.ey${random(20)}`;
  assert.equal(r(`token ${jwt}…`), `token ${SECRET}…`);
  assert.equal(r("git clone https://jane:hunter2…"), `git clone https://${SECRET}…`);
  for (const text of ["open http://localhost:517…", "npm_configuration", "cat npm_configuration…", "ghp_x and more"])
    assert.equal(r(text), text);
});

test("a value named like a secret is blanked when it looks like one", () => {
  const r = redactor();
  assert.equal(r("DB_PASSWORD=hunter22 password: string"), `DB_PASSWORD=${SECRET} password: string`);
  assert.equal(r(`API_KEY="${random(32)}" cacheKey: "users"`), `API_KEY="${SECRET}" cacheKey: "users"`);
  const key = random(32);
  assert.equal(
    redactor()(`**Password:** hunter2x9, password: \`hunter2x9\` **API key:** \`${key}\` key: \`string\``),
    `**Password:** ${SECRET}, password: \`${SECRET}\` **API key:** \`${SECRET}\` key: \`string\``,
    "in Markdown",
  );
  assert.equal(r("token: aaaaaaaaaaaaaaaaaaaa"), "token: aaaaaaaaaaaaaaaaaaaa", "a long value of little entropy");
  assert.equal(
    r('const authorization = this.authorizationHeader; PASSWORD = /passw(?:or)?d/; MAX_SIZE_KEY = "max_request_size"'),
    'const authorization = this.authorizationHeader; PASSWORD = /passw(?:or)?d/; MAX_SIZE_KEY = "max_request_size"',
    "code",
  );
  assert.deepEqual(r.args({ password: "s3cret!", token: "short", nested: [{ apiKey: random(24) }], code: "1 + 1" }), {
    password: SECRET,
    token: "short",
    nested: [{ apiKey: SECRET }],
    code: "1 + 1",
  });
  assert.equal(r.count, 4);
});

test("a secret in a call's arguments is blanked wherever it stands", () => {
  const r = redactor({ home: "/Users/jdoe", users: ["jdoe"] });
  const key = "ghp_" + random(36);
  assert.deepEqual(
    r.args({
      headers: { [key]: "v", "jane@example.com": 1, "/Users/jdoe/lab/k.ts": "c" },
      password: ["hunter22xyz"],
      pwd: 8675309123,
      secret: { value: random(24), type: "text" },
      env: [
        { name: "DB_PASSWORD", value: "hunter22" },
        { key: "MODE", value: "hunter22" },
      ],
      max_tokens: 200000,
    }),
    {
      headers: { [SECRET]: "v", "[redacted email]": 1, "~/lab/k.ts": "c" },
      password: [SECRET],
      pwd: SECRET,
      secret: { value: SECRET, type: "text" },
      env: [
        { name: "DB_PASSWORD", value: SECRET },
        { key: "MODE", value: "hunter22" },
      ],
      max_tokens: 200000,
    },
  );
  for (const quote of ['"', '\\"', '\\\\\\"'])
    assert.equal(
      r(`{${quote}password${quote}: ${quote}hunter22xyz${quote}}`),
      `{${quote}password${quote}: ${quote}${SECRET}${quote}}`,
    );
});

test("the agents' commands blank secrets only", () => {
  const key = "ghp_" + random(36);
  assert.equal(
    secretsRedactor()(`jane@example.com pushed with ${key} from /Users/jane`),
    `jane@example.com pushed with ${SECRET} from /Users/jane`,
  );
});

test("each blank leaves a mark the page counts", () => {
  const r = redactor({ users: ["jdoe"], host: "box1" });
  const s = r(`jdoe@box1 jdoe box1 ${"ghp_" + random(36)}`);
  assert.equal(s.match(BLANKED)!.length, r.count);
  assert.equal(r.deep({ a: ["jdoe", 3, null], b: { c: "box1" } }).b.c, "[redacted host]");
});

test("redacting takes linear time on a long run of letters", () => {
  const r = redactor({ home: "/Users/jdoe", users: ["jdoe"], host: "box1" });
  const long = "a".repeat(200_000) + "@" + "b".repeat(100_000) + " key" + "c".repeat(100_000);
  const t = performance.now();
  r(long);
  r("/" + "a".repeat(200_000) + " /a".repeat(50_000) + "C:\\Users\\" + "a ".repeat(100_000));
  r(
    "sk-ant-".repeat(40_000) +
      " C:\\Users\\a".repeat(20_000) +
      "[3;".repeat(50_000) +
      "https://a:".repeat(20_000) +
      "…",
  );
  assert.ok(performance.now() - t < 2000, `took ${Math.round(performance.now() - t)} ms`);
});

test("a page's data is blanked whole, and is still a page's", () => {
  const key = "ghp_" + random(36);
  const plain = generate({ sessions: 60, seed: 1, days: 3 });
  const url = "https://example.org/jane.doe/shop/";
  const calls = Array.from({ length: plain.calls.length / CALL.size });
  // In every text that the page shows, and where the page does not take one for a text.
  const data = pageData.parse({
    ...mapTexts(plain, (s) => `${s} by jane.doe with ${key}`),
    prompts: plain.prompts.map((p) => ({ ...p, x: "Ask jane.doe", mr: { "/Users/jane.doe/models/q.gguf": 3 } })),
    prs: plain.prs.map((p) => ({ ...p, u: url + "pull/1" })),
    releases: plain.releases.map((r) => ({ ...r, u: url + "releases/1" })),
    commitUrls: { "jane.doe/shop": url + "commit/" },
    evidence: [{ title: "Of jane.doe", facts: [["Password", "hunter2x"]], text: `key ${key}` }],
    depth: {
      args: calls.map(() => ({ password: "hunter2x", file: "/Users/jane.doe/a" })),
      answers: calls.map((_, i) => (i ? "jane.doe" : null)),
    },
    init: { colors: { "jane.doe": "red" } },
    who: { home: "/Users/jane.doe", users: ["jane.doe"], host: "box1" },
  });
  for (const k of ["sessions", "agentPrompts", "details", "failMsgs", "plugins", "commits", "kinds"] as const)
    assert.match(JSON.stringify(data[k]), /jane.*ghp_/, k);
  const before = structuredClone(data);
  const out = redacted(data);
  assert.ok(!("who" in out));
  assert.deepEqual(data, before, "the data given stays as it was");
  assert.doesNotMatch(JSON.stringify(out), /jane|ghp_|hunter2x/);
  assert.equal(out.prs[0].u, "https://example.org/%5Bredacted%20user%5D/shop/pull/1");
  assert.deepEqual(Object.keys(out.commitUrls), ["[redacted user]/shop"], "a repository's address is under its name");
  assert.deepEqual(out.prompts[0].mr, { "~/models/q.gguf": 3 });
  assert.deepEqual(out.calls, data.calls);
  assert.equal(readData(out).problems, undefined);
});

test("a name that is a word of the data leaves the data a page's", () => {
  const data = generate({ sessions: 60, seed: 1, days: 3 });
  const words = [
    ...data.prs.map((p) => p.st),
    ...Object.values(data.plugins).flatMap((p) => p.resources.map((r) => r.key)),
  ];
  for (const word of new Set([...words, ...data.kinds.map((k) => k.c), ...Object.keys(data.plugins)])) {
    const out = redacted(data, { users: [word.toLowerCase()], host: word });
    assert.deepEqual([readData(out).problems, readData(out).warnings], [undefined, undefined], word);
  }
});

test("a project named after a home folder is blanked", () => {
  const plain = generate({ sessions: 60, seed: 1, days: 3 });
  const [first, second, ...others] = plain.projects;
  const data = {
    ...plain,
    projects: ["ada", "jane", ...others],
    details: [...plain.details.slice(0, -1), "/home/ada/x"],
  };
  assert.ok(first && second);
  assert.deepEqual(redacted(data, { home: "/Users/jane" }).projects.slice(0, 3), [
    "[redacted user]",
    "[redacted user]",
    others[0],
  ]);
});

test("entropy is in bits per character", () => {
  assert.equal(entropy("aaaa"), 0);
  assert.equal(entropy("abcd"), 2);
});
