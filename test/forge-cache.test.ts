import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { cacheDir, readPart, writePart } from "../lib/forge-cache.ts";

let tmp: string, was: string | undefined;
before(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "coding-agent-timeline-cache-"));
  was = process.env.XDG_CACHE_HOME;
  process.env.XDG_CACHE_HOME = tmp;
});
after(() => {
  if (was === undefined) delete process.env.XDG_CACHE_HOME;
  else process.env.XDG_CACHE_HOME = was;
  fs.rmSync(tmp, { recursive: true, force: true });
});

test("each part is written alone, the others kept as the file holds them", () => {
  writePart("a", { n: 1 });
  writePart("b", [2]);
  writePart("a", { n: 3 });
  assert.deepEqual([readPart("a"), readPart("b"), readPart("c")], [{ n: 3 }, [2], undefined]);
  assert.deepEqual(
    fs.readdirSync(cacheDir()).filter((f) => f.endsWith(".tmp")),
    [],
  );
});

test("what a version before kept for prs is read until prs writes its own part", () => {
  const old = path.join(cacheDir(), "github-prs.json");
  fs.writeFileSync(old, JSON.stringify({ repos: { "o/r": { at: 1, prs: [] } }, details: {} }));
  // Another part written first leaves it.
  writePart("github", { searches: {} });
  assert.deepEqual(readPart("prs"), { repos: { "o/r": { at: 1, prs: [] } }, details: {} });
  writePart("prs", { repos: {}, details: {} });
  assert.equal(fs.existsSync(old), false);
  assert.deepEqual(readPart("prs"), { repos: {}, details: {} });
});

test("a file that is not JSON is taken as empty, and written anew", () => {
  fs.writeFileSync(path.join(cacheDir(), "forges.json"), "{ not json");
  assert.equal(readPart("a"), undefined);
  writePart("a", 1);
  assert.equal(readPart("a"), 1);
});
