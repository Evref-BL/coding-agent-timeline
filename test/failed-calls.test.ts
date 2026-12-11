// Why calls failed, as calls tells it: a secret in what a call answered is
// redacted in its message and in its pattern alike.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { calls } from "../lib/work.ts";
import type { CallsAnswer } from "../lib/work.ts";
import { session, write } from "./fixture/make.ts";

const S = "eeee0001-0000-4000-8000-000000000001";
const TOKEN = "ghp_" + "Ab1Cd2Ef3Gh4Ij5Kl6Mn7Op8Qr9St0Uv1Wx2Y";
const saved = {
  HOME: process.env.HOME,
  CLAUDE_CONFIG_DIR: process.env.CLAUDE_CONFIG_DIR,
  CODEX_HOME: process.env.CODEX_HOME,
};
let tmp: string;

before(() => {
  tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "coding-agent-timeline-failed-")));
  const home = path.join(tmp, "home");
  process.env.HOME = home;
  process.env.CLAUDE_CONFIG_DIR = path.join(home, ".claude");
  process.env.CODEX_HOME = path.join(home, ".codex");
  const repo = path.join(home, "repo");
  const s = session(S, repo)
    .prompt("2026-12-01T09:00:00.000Z", "Push it")
    .call("2026-12-01T09:00:05.000Z", "toolu_p1", "Bash", { command: "git push" })
    .result("2026-12-01T09:00:06.000Z", "toolu_p1", `Exit code 1\nbad credentials for token ${TOKEN}`, true);
  write(path.join(home, ".claude", "projects", repo.replace(/[^a-zA-Z0-9]/g, "-"), `${S}.jsonl`), s.lines);
});

after(() => {
  for (const [k, v] of Object.entries(saved))
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  fs.rmSync(tmp, { recursive: true, force: true });
});

test("a secret a failed call answered is redacted in its message and in its pattern", () => {
  const listed = calls({ all: true, failed: true }) as CallsAnswer;
  const byPattern = calls({ all: true, by: ["pattern"] }) as CallsAnswer;
  const said = JSON.stringify([listed, byPattern]);
  assert.ok(!said.includes(TOKEN.slice(4, 12)) && !said.includes("AbNCdN"), said);
  assert.match(listed.calls![0].message!, /^Exit code 1 · bad credentials for token \[redacted/);
  assert.equal(byPattern.rows![0].failure, undefined);
  assert.match(byPattern.rows![0].pattern!, /^Exit code N · bad credentials for token \[redacted/);
});
