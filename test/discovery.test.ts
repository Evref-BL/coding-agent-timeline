// What the agent commands, the build and the report command find: the
// session a spec names, and the sources a set of sessions needs read.
import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import { matching, neededFor } from "../lib/discovery.ts";
import type { HostName, SessionSource } from "../lib/sources.ts";

const source = (host: HostName, id: string, folder: string, parent: string | null = null): SessionSource => ({
  host,
  id,
  locator: path.join(folder, `${id}.jsonl`),
  folder,
  updated: 0,
  created: null,
  format: { name: host, version: "1" },
  parent,
  subagents: [],
});

const shop = path.join("projects", "shop"),
  lab = path.join("projects", "lab");
const found = [
  source("claude", "aaaa1111-0000-4000-8000-000000000001", shop),
  source("claude", "aaaa2222-0000-4000-8000-000000000002", shop),
  source("claude", "bbbb3333-0000-4000-8000-000000000003", lab),
  // A Codex fork of a thread of the day before, itself a fork.
  source("codex", "019a0000-0000-7000-8000-0000000000a1", path.join("sessions", "11", "01")),
  source(
    "codex",
    "019a0000-0000-7000-8000-0000000000b2",
    path.join("sessions", "11", "02"),
    "019a0000-0000-7000-8000-0000000000a1",
  ),
  source(
    "codex",
    "019a0000-0000-7000-8000-0000000000c3",
    path.join("sessions", "11", "02"),
    "019a0000-0000-7000-8000-0000000000b2",
  ),
  source("codex", "019a0000-0000-7000-8000-0000000000d4", path.join("sessions", "11", "02")),
];
const ids = (list: SessionSource[]) => list.map((s) => s.id.slice(0, 8) + "…" + s.id.slice(-2));

test("a session is read with what its forks may have copied: its folder's, or its thread's parents", () => {
  assert.deepEqual(ids(neededFor(found, new Set(["aaaa2222-0000-4000-8000-000000000002"]))), [
    "aaaa1111…01",
    "aaaa2222…02",
  ]);
  assert.deepEqual(ids(neededFor(found, new Set(["019a0000-0000-7000-8000-0000000000c3"]))), [
    "019a0000…a1",
    "019a0000…b2",
    "019a0000…c3",
  ]);
  assert.deepEqual(ids(neededFor(found, new Set(["no-such-session"]))), []);
});

test("a spec names a session by its whole id, its start, or a Codex thread's end, of a host or any", () => {
  const named = (session: string, host?: HostName) => ids(matching(found, { ...(host && { host }), session }));
  assert.deepEqual(named("AAAA1111"), ["aaaa1111…01"]);
  assert.deepEqual(named("aaaa"), ["aaaa1111…01", "aaaa2222…02"]);
  assert.deepEqual(named("0000000000d4"), ["019a0000…d4"]);
  assert.deepEqual(named("0000000000d4", "claude"), []);
  assert.deepEqual(named(""), []);
});
