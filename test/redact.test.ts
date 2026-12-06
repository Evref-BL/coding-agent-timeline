// What a report blanks. The keys and tokens are made here, not written out,
// so that no scanner takes this file for one holding secrets.
import assert from "node:assert/strict";
import test from "node:test";
import { BLANKED, entropy, redactor, secretsRedactor } from "../lib/redact.ts";

const SECRET = "[redacted secret]";
const random = (n: number, chars = "aZ3kQ9xP2mW7vB5nR8tL4yD6") =>
  Array.from({ length: n }, (_, i) => chars[(i * 7 + (i >> 2)) % chars.length]).join("");

test("the home folder reads ~, however a path writes it", () => {
  const mac = redactor({ home: "/Users/jane.doe" });
  assert.equal(mac("cd /Users/jane.doe/work && ls /Users/jane.doe"), "cd ~/work && ls ~");
  assert.equal(mac("/Users/jane.doe2/x /Users/jane.doe.old"), "/Users/jane.doe2/x /Users/jane.doe.old");
  const win = redactor({ home: "C:\\Users\\Jane" });
  assert.equal(
    win(String.raw`C:\Users\Jane\a c:/users/jane/b C:\\Users\\Jane\\c /c/Users/Jane/d`),
    String.raw`~\a ~/b ~\\c ~/d`,
  );
  assert.equal(mac("~/.claude/projects/-Users-jane-doe-work-shop/1.jsonl"), "~/.claude/projects/~-work-shop/1.jsonl");
  assert.equal(mac.count + win.count, 0, "a home folder is rewritten, not counted");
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

test("a value named like a secret is blanked when it looks like one", () => {
  const r = redactor();
  assert.equal(r("DB_PASSWORD=hunter22 password: string"), `DB_PASSWORD=${SECRET} password: string`);
  assert.equal(r(`API_KEY="${random(32)}" cacheKey: "users"`), `API_KEY="${SECRET}" cacheKey: "users"`);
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
  assert.ok(performance.now() - t < 2000, `took ${Math.round(performance.now() - t)} ms`);
});

test("entropy is in bits per character", () => {
  assert.equal(entropy("aaaa"), 0);
  assert.equal(entropy("abcd"), 2);
});
