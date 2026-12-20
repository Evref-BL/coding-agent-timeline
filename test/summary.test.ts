// summary on the fixture's machine: what its work came to, in total, by a
// dimension and either side of a time, the same of a page as of the
// machine, and what it says of arguments it cannot take.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, describe, test } from "node:test";
import { sessions } from "../lib/access.ts";
import type { SessionsAnswer } from "../lib/access.ts";
import { compare, scopeWork } from "../lib/compare.ts";
import type { CompareAnswer } from "../lib/compare.ts";
import { ArgumentError } from "../lib/errors.ts";
import { page } from "../lib/page.ts";
import type { PageAnswer } from "../lib/page.ts";
import { summary } from "../lib/summary.ts";
import type { Figures, SummaryAnswer, SummaryOptions, SummaryRow } from "../lib/summary.ts";
import { makeFixture } from "./fixture/make.ts";

// gh is a script here, which Windows does not run as a command.
const scripts =
  process.platform === "win32" && "the gh of the fixture is a script, which Windows runs only through a shell";

let tmp: string, saved: NodeJS.ProcessEnv;
before(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cat-summary-"));
  saved = { ...process.env };
  Object.assign(process.env, makeFixture(tmp), {
    PATH: [path.join(import.meta.dirname, "fixture", "bin"), process.env.PATH].filter(Boolean).join(path.delimiter),
  });
});
after(() => {
  process.env = saved;
  fs.rmSync(tmp, { recursive: true, force: true });
});

const answer = (o: SummaryOptions) => {
  const a = summary(o);
  assert.ok("scope" in a && !("missing" in a), JSON.stringify(a));
  return a as SummaryAnswer;
};
const at = (iso: string) => Date.parse(iso) / 1000;

// The figures that add up across rows and sides, each in whole units: times
// in tenths of a second, costs in hundredths of a cent. Sessions, which may
// work on both sides of a time, and projects do not.
const UNITS = {
  prompts: 1,
  subagents: 1,
  calls: 1,
  failed: 1,
  worktime: 10,
  waiting: 10,
  requests: 1,
  tokens: 1,
  cost: 10_000,
  unknown: 1,
  commits: 1,
  prs: 1,
  merged: 1,
  releases: 1,
} as const;
type Added = keyof typeof UNITS;
const ADDED = Object.keys(UNITS) as Added[];
const whole = (x: Figures, k: Added) => Math.round((x[k] ?? 0) * UNITS[k]);
const added = (xs: readonly Figures[], k: Added) => xs.reduce((n, x) => n + whole(x, k), 0);
// What the turns hold, and not the forges: what a window of its own counts
// as the side of a split does.
const TURNS = ADDED.filter((k) => !["commits", "prs", "merged", "releases"].includes(k));

describe("summary", { skip: scripts }, () => {
  test("counts a person's turns as compare does, and the commits, pull requests and releases", () => {
    const total = answer({ all: true }).total!;
    const groups = (compare({ all: true, group: "host:codex" }) as CompareAnswer).groups;
    // Each turn opens on a person's prompt.
    assert.equal(total.prompts, groups[0].turns + groups[1].turns);
    assert.equal(total.sessions, groups[0].sessions + groups[1].sessions);
    assert.ok(total.projects! >= 2 && total.projects! <= total.sessions);
    assert.ok(total.calls > total.failed && total.failed > 0);
    assert.ok(total.worktime > 0 && total.waiting > 0 && total.requests > 0 && total.tokens > 0 && total.cost > 0);
    assert.ok(total.subagents > 0);
    // Turns on a model with no price, or from a host that does not tell it.
    assert.ok(total.unknown! >= 1 && total.unknown! < total.prompts);
    assert.ok(total.commits! > 0 && total.prs! > 0 && total.merged! > 0 && total.releases! > 0);
    // Without --since, from the first session's start: the shop's first
    // commit came the day before.
    const lines = (sessions({ all: true, limit: 100 }) as SessionsAnswer).sessions;
    const first = Math.min(...lines.flatMap((s) => ("start" in s ? [at(s.start)] : [])));
    assert.deepEqual(answer({ all: true, since: first }).total, total);
    assert.equal(answer({ all: true, since: first - 2 * 86400 }).total!.commits, total.commits! + 1);
  });

  test("counts each side of a time apart, and they add up", () => {
    const all = answer({ all: true }).total!;
    for (const iso of ["2026-11-04T00:00:00+01:00", "2026-11-03T14:10:00Z"]) {
      const split = answer({ all: true, split: at(iso) });
      const sides = [split.before!, split.after!];
      assert.ok(sides.every((s) => s.prompts > 0));
      for (const k of ADDED) assert.equal(added(sides, k), whole(all, k), `${iso} ${k}`);
      // In a window of its own, the turns that started in it, whole: a turn
      // of the fixture runs from 14:00 to 14:32, with most of its calls
      // after 14:10.
      const since = answer({ all: true, since: at(iso) }).total!,
        until = answer({ all: true, until: at(iso) }).total!;
      for (const k of TURNS) {
        assert.equal(whole(since, k), whole(split.after!, k), `since ${iso} ${k}`);
        assert.equal(whole(until, k), whole(split.before!, k), `until ${iso} ${k}`);
      }
    }
    assert.match(answer({ all: true, split: at("2026-11-04T00:00:00+01:00") }).split!, /^2026-11-04T00:00/);
  });

  test("counts a pull request opened when it opened, and merged when it merged", () => {
    // example/shop#7 opened at 09:00 and was merged at 15:00.
    const split = answer({ all: true, split: at("2026-11-02T12:00:00Z") });
    assert.equal(split.before!.merged, 0);
    assert.equal(split.after!.merged, answer({ all: true }).total!.merged);
    assert.equal(split.before!.prs, 2);
    // And not after --until.
    const until = answer({ all: true, until: at("2026-11-02T12:00:00Z") }).total!;
    assert.deepEqual([until.prs, until.merged], [2, 0]);
  });

  test("counts the commits and pull requests that no session made where the scope is every session", () => {
    const rows = answer({ all: true, by: ["project"] }).rows!;
    const none = rows.find((r) => r.project === null)!,
      shop = rows.find((r) => r.project === "shop")!;
    // Last, with the person's own work only: no turn of an agent.
    assert.equal(rows.at(-1), none);
    assert.ok(none.commits! > 0 && none.prs! > 0 && none.releases! > 0);
    assert.equal(none.sessions + none.prompts + none.calls + none.subagents, 0);
    // A session's own, under its project.
    assert.ok(shop.commits! > 0 && shop.prs! > 0 && shop.subagents > 0);
    // A narrower scope counts its sessions' own, and the releases.
    for (const [o, project] of [
      [{ project: "shop" }, "shop"],
      [{ all: true, filter: "project:lab" }, "lab"],
    ] as const) {
      const total = answer(o).total!,
        row = rows.find((r) => r.project === project)!;
      assert.deepEqual([total.commits, total.prs, total.merged], [row.commits, row.prs, row.merged], project);
    }
    assert.ok(answer({ project: "shop" }).total!.releases! > 0);
    // Every session's scope counts the pull requests no session in its time
    // opened; the lab's, only its own.
    const since = at("2026-11-03T14:10:00Z");
    assert.equal(answer({ all: true, since }).total!.prs, 3);
    assert.equal(answer({ project: "lab", since }).total!.prs, 0);
  });

  test("leaves out the asking session's current turn, and names it", () => {
    const all = answer({ all: true });
    const asked = answer({ all: true, current: "cccc3333-0000-4000-8000-000000000003" });
    assert.equal(asked.total!.prompts, all.total!.prompts - 1);
    assert.equal(asked.scope.current, "claude:cccc3333-0000-4000-8000-000000000003");
    // Its commits too, made after its last prompt.
    assert.equal(asked.total!.commits, all.total!.commits! - 1);
    const compared = compare({ all: true, group: "host:codex", current: "cccc3333-0000-4000-8000-000000000003" });
    assert.equal((compared as CompareAnswer).scope.current, "claude:cccc3333-0000-4000-8000-000000000003");
  });

  test("counts rows by project, host, day or week, and they add up", () => {
    const all = answer({ all: true });
    for (const by of ["project", "host", "day", "week"] as const) {
      const a = answer({ all: true, by: [by] });
      const rows = a.rows!;
      assert.deepEqual(a.total, all.total);
      for (const k of ADDED) assert.equal(added(rows, k), whole(all.total!, k), `${by} ${k}`);
      assert.ok(rows.every((r: SummaryRow) => by in r && !("projects" in r)));
      if (by === "day" || by === "week") {
        const keys = rows.map((r) => r[by]!);
        assert.deepEqual(keys, [...keys].sort());
      }
    }
    const projects = answer({ all: true, by: ["project"] }).rows!.filter((r) => r.sessions > 0);
    assert.equal(projects.length, all.total!.projects);
  });

  test("answers of a page as of this machine, whatever the scope, but for git and GitHub", async () => {
    const written = (await page({ all: true, out: path.join(tmp, "page.html") })) as PageAnswer;
    for (const o of [
      { all: true },
      { all: true, filter: "project:lab" },
      { all: true, filter: "host:codex" },
      { project: "shop" },
      { session: "aaaa1111" },
      { all: true, until: at("2026-11-03T12:00:00Z") },
      { all: true, since: at("2026-11-02T10:00:00Z"), until: at("2026-11-04T00:00:00Z") },
    ] as SummaryOptions[]) {
      const turns = (a: SummaryAnswer) =>
        [a.total!, ...a.rows!.filter((r) => r.sessions > 0)].map((x) => {
          const { commits: _c, prs: _p, merged: _m, releases: _r, ...rest } = x;
          return rest;
        });
      const mine = answer({ ...o, by: ["project"] }),
        paged = answer({ ...o, all: undefined, page: written.page, by: ["project"] });
      assert.deepEqual(turns(paged), turns(mine), JSON.stringify(o));
      // A page holds what its build kept, of its own repositories and time.
      assert.ok(mine.total!.commits! > 0, JSON.stringify(o));
      for (const k of ["commits", "prs", "merged", "releases"])
        assert.ok(!(k in paged.total!), `${k} ${JSON.stringify(o)}`);
    }
  });

  test("counts a turn whose requests went unrecorded, its cost unknown", async () => {
    const codex = answer({ all: true, filter: "host:codex" }).total!;
    // Codex's two turns: one with its requests, one with none recorded.
    assert.deepEqual([codex.prompts, codex.requests, codex.unknown], [2, 1, 1]);
    // Each call of the fixture is in a person's turn.
    const written = (await page({ all: true, out: path.join(tmp, "every-call.html") })) as PageAnswer;
    assert.equal(answer({ all: true }).total!.calls, written.calls);
  });

  test("says nothing of commits and pull requests where no session of the time read them", () => {
    const empty = answer({ all: true, since: at("2026-11-02T13:30:00Z"), until: at("2026-11-02T16:30:00Z") }).total!;
    assert.equal(empty.sessions, 0);
    assert.ok(!("commits" in empty) && !("prs" in empty) && !("merged" in empty) && !("releases" in empty));
  });

  test("counts the merge, in the asking session's current turn, of a pull request it opened before", () => {
    const until = at("2026-11-03T00:00:00Z");
    const all = answer({ all: true, until }).total!,
      asked = answer({ all: true, until, current: "aaaa1111-0000-4000-8000-000000000001" }).total!;
    // #8, opened in that turn, is left out; #7, opened before it and merged
    // during it, counts.
    assert.deepEqual([asked.prs, asked.merged], [all.prs! - 1, all.merged]);
  });

  test("counts the releases of the repositories a narrower scope worked in, in the time", () => {
    const until = at("2026-11-03T00:00:00Z");
    const releases = (o: SummaryOptions) => answer({ ...o, until }).total!.releases;
    // example/shop's release, the afternoon #7 was merged.
    assert.equal(releases({ session: "aaaa1111" }), 1);
    // A session of the shop that worked then, but made no commit or pull
    // request, made none of it.
    const since = at("2026-11-02T10:00:00Z");
    assert.equal(releases({ all: true, since }), 1);
    assert.equal(releases({ session: "ffff6666", since }), 0);
  });

  test("counts every pull request of the person with --all, in a repository no folder holds too", () => {
    // example/tea#3, opened on the 10th, has no checkout on the machine.
    const since = at("2026-11-04T00:00:00Z");
    const prs = (until: string) => answer({ all: true, since, until: at(until) }).total!.prs;
    assert.equal(prs("2026-11-12T00:00:00Z"), prs("2026-11-10T00:00:00Z")! + 1);
    // compare keeps those of the repositories git holds, as a page does.
    const tea = (whole: boolean) => {
      const work = scopeWork({ all: true, since }, true, whole);
      return "data" in work && (work.data.prs ?? []).some((p) => p.r === "example/tea");
    };
    assert.deepEqual([tea(false), tea(true)], [false, true]);
    // And git in the folders of the sessions active then: "tools" is
    // worked in the day after.
    const repos = (whole: boolean) => {
      const work = scopeWork(
        { all: true, since: at("2026-11-03T13:59:00Z"), until: at("2026-11-03T14:01:00Z") },
        true,
        whole,
      );
      return "data" in work ? work.data.repos?.includes("tools") : undefined;
    };
    assert.deepEqual([repos(false), repos(true)], [false, true]);
  });

  test("counts a release once where git and GitHub name its repository in two cases", () => {
    const until = at("2026-11-03T00:00:00Z");
    const before = answer({ all: true, until }).total!.releases;
    // The shop's origin as one may type it; GitHub answers any case.
    const shop = path.join(process.env.HOME!, "work", "shop");
    const origin = execFileSync("git", ["remote", "get-url", "origin"], { cwd: shop, encoding: "utf8" }).trim();
    const forges = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, "fixture", "forges.json"), "utf8"));
    forges.github.releases["Example/Shop"] = forges.github.releases["example/shop"];
    const file = path.join(tmp, "forges-case.json");
    fs.writeFileSync(file, JSON.stringify(forges));
    const env = { FIXTURE_FORGES: process.env.FIXTURE_FORGES, XDG_CACHE_HOME: process.env.XDG_CACHE_HOME };
    execFileSync("git", ["remote", "set-url", "origin", "git@github.com:Example/Shop.git"], { cwd: shop });
    Object.assign(process.env, { FIXTURE_FORGES: file, XDG_CACHE_HOME: fs.mkdtempSync(path.join(tmp, "cache-")) });
    try {
      assert.equal(answer({ all: true, until }).total!.releases, before);
    } finally {
      execFileSync("git", ["remote", "set-url", "origin", origin], { cwd: shop });
      for (const [k, v] of Object.entries(env))
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
    }
  });

  test("counts a release once, under any name of a repository renamed", () => {
    const until = at("2026-11-03T00:00:00Z"),
      since = at("2026-11-02T10:00:00Z");
    const releases = (o: SummaryOptions) => answer({ ...o, until }).total!.releases;
    // The shop's clone names it as it was called; GitHub answers both names.
    const shop = path.join(process.env.HOME!, "work", "shop");
    const origin = execFileSync("git", ["remote", "get-url", "origin"], { cwd: shop, encoding: "utf8" }).trim();
    const forges = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, "fixture", "forges.json"), "utf8"));
    forges.github.releases["example/shop-old"] = forges.github.releases["example/shop"];
    const file = path.join(tmp, "forges-renamed.json");
    fs.writeFileSync(file, JSON.stringify(forges));
    const env = { FIXTURE_FORGES: process.env.FIXTURE_FORGES, XDG_CACHE_HOME: process.env.XDG_CACHE_HOME };
    execFileSync("git", ["remote", "set-url", "origin", "git@github.com:example/shop-old.git"], { cwd: shop });
    Object.assign(process.env, { FIXTURE_FORGES: file, XDG_CACHE_HOME: fs.mkdtempSync(path.join(tmp, "cache-")) });
    try {
      assert.equal(releases({ all: true }), 1);
      // A session that made commits only, in the clone of the old name.
      assert.equal(releases({ session: "bbbb2222", since }), 1);
    } finally {
      execFileSync("git", ["remote", "set-url", "origin", origin], { cwd: shop });
      for (const [k, v] of Object.entries(env))
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
    }
  });

  test("counts the same commits, pull requests and releases in every time zone", () => {
    // Pull requests and releases about midnight in Tokyo (15:00Z), Paris
    // (23:00Z) and Los Angeles (08:00Z), and one opened the day before.
    const forges = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, "fixture", "forges.json"), "utf8"));
    const pr = (number: number, createdAt: string, mergedAt: string) => ({
      ...forges.github.prs[0],
      id: `PR_zone${number}`,
      number,
      url: `https://github.com/example/shop/pull/${number}`,
      createdAt,
      mergedAt,
      closedAt: mergedAt,
      state: "MERGED",
      repository: { nameWithOwner: "example/shop" },
    });
    forges.github.prs.push(
      pr(201, "2026-11-02T15:30:00Z", "2026-11-02T16:30:00Z"),
      pr(202, "2026-11-02T23:30:00Z", "2026-11-03T00:30:00Z"),
      pr(203, "2026-11-03T07:30:00Z", "2026-11-03T08:30:00Z"),
      pr(204, "2026-11-01T22:00:00Z", "2026-11-03T09:00:00Z"),
    );
    const release = (tag: string, at: string) => ({
      ...forges.github.releases["example/shop"][0],
      tag_name: tag,
      published_at: at,
      html_url: `https://github.com/example/shop/releases/tag/${tag}`,
    });
    forges.github.releases["example/shop"].push(
      release("z1", "2026-11-02T23:30:00Z"),
      release("z2", "2026-11-03T07:30:00Z"),
    );
    const file = path.join(tmp, "forges-zones.json");
    fs.writeFileSync(file, JSON.stringify(forges));
    const env = {
      FIXTURE_FORGES: process.env.FIXTURE_FORGES,
      XDG_CACHE_HOME: process.env.XDG_CACHE_HOME,
      TZ: process.env.TZ,
    };
    process.env.FIXTURE_FORGES = file;
    try {
      const counted = (tz: string, since: string) => {
        Object.assign(process.env, { TZ: tz, XDG_CACHE_HOME: fs.mkdtempSync(path.join(tmp, "cache-")) });
        const t = answer({ all: true, since: at(since), until: at("2026-11-05T00:00:00Z") }).total!;
        return [t.commits, t.prs, t.merged, t.releases];
      };
      for (const since of ["2026-11-02T15:00:00Z", "2026-11-02T23:00:00Z", "2026-11-03T08:00:00Z"]) {
        const utc = counted("UTC", since);
        for (const tz of ["Asia/Tokyo", "Europe/Paris", "America/Los_Angeles"])
          assert.deepEqual(counted(tz, since), utc, `${tz} from ${since}`);
      }
    } finally {
      for (const [k, v] of Object.entries(env))
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
    }
  });

  test("says nothing of commits and releases where git did not answer", () => {
    const bin = fs.mkdtempSync(path.join(tmp, "bin-")),
      cache = fs.mkdtempSync(path.join(tmp, "cache-"));
    const real = execFileSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).trim();
    fs.writeFileSync(path.join(bin, "git"), `#!/bin/sh\n[ "$1" = log ] && exit 128\nexec "${real}" "$@"\n`, {
      mode: 0o755,
    });
    const env = { PATH: process.env.PATH, XDG_CACHE_HOME: process.env.XDG_CACHE_HOME };
    Object.assign(process.env, { PATH: [bin, env.PATH].join(path.delimiter), XDG_CACHE_HOME: cache });
    try {
      const total = answer({ all: true }).total!;
      assert.ok(total.prompts > 0 && total.prs! > 0);
      assert.ok(!("commits" in total) && !("releases" in total));
    } finally {
      for (const [k, v] of Object.entries(env))
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
    }
  });

  test("says nothing of pull requests and releases where GitHub could not be read on this machine", () => {
    const bin = fs.mkdtempSync(path.join(tmp, "bin-"));
    fs.writeFileSync(path.join(bin, "gh"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
    const PATH = process.env.PATH;
    process.env.PATH = [bin, PATH].join(path.delimiter);
    try {
      const total = answer({ all: true }).total!;
      assert.ok(total.commits! > 0);
      assert.ok(!("prs" in total) && !("merged" in total) && !("releases" in total));
    } finally {
      process.env.PATH = PATH;
    }
  });

  test("takes its dimension in any case, given again or with commas", () => {
    const day = answer({ all: true, by: ["day"] }).rows;
    assert.deepEqual(answer({ all: true, by: ["Day"] }).rows, day);
    assert.deepEqual(answer({ all: true, by: [" day ", "day,"] }).rows, day);
  });

  test("says what it cannot take", () => {
    const wrong = (o: SummaryOptions, message: RegExp) =>
      assert.throws(
        () => summary({ all: true, ...o }),
        (e: unknown) => e instanceof ArgumentError && message.test(e.message),
      );
    wrong({ by: ["tool"] }, /takes project, host, day, week, not "tool"/);
    wrong({ by: ["day", "project"] }, /takes one of/);
    wrong({ by: ["day,project"] }, /takes one of/);
    wrong({ since: 100, split: 50 }, /takes a time after --since/);
    wrong({ until: 100, split: 100 }, /takes a time before --until/);
  });
});
