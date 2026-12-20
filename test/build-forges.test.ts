// The build with the forges: what GitHub and GitLab answer, kept and asked
// again, and what it does when they do not answer.
import assert from "node:assert/strict";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { test } from "node:test";
import { gitlabConnects, readGithub } from "../lib/forges.ts";
import { FORGES, ROOT, STUBS, parse, run, scripts, setUpBuild, stable, tmp, LOCAL } from "./fixture/build.ts";
import type { RunResult } from "./fixture/build.ts";

setUpBuild();

test("when GitLab does not answer, its last answer is taken again", { skip: scripts }, () => {
  const first = run([], { config: FORGES });
  const again = run([], { config: FORGES, dir: first.dir, env: { FIXTURE_GITLAB: "down" } });
  assert.equal(again.status, 0, again.log);
  assert.match(again.log, /^GitLab unreachable: the merge requests of \d{4}-\d\d-\d\d again$/m);
  assert.equal(stable(again.data), stable(first.data));
});

test("when GitLab does not answer, the answer a version before kept in the folder is taken", { skip: scripts }, () => {
  const first = run([], { config: FORGES });
  const kept = JSON.parse(
    fs.readFileSync(path.join(first.dir, ".cache", "coding-agent-timeline", "forges.json"), "utf8"),
  );
  const dir = fs.mkdtempSync(path.join(tmp, "folder-"));
  fs.writeFileSync(path.join(dir, ".gitlab.json"), JSON.stringify(Object.values(kept.gitlab)[0]));
  const again = run([], { config: FORGES, dir, env: { FIXTURE_GITLAB: "down" } });
  assert.equal(again.status, 0, again.log);
  assert.match(again.log, /^GitLab unreachable: the merge requests of \d{4}-\d\d-\d\d again$/m);
  assert.equal(stable(again.data), stable(first.data));
});

test("a second build asks GitHub only what can still change, and --refresh all again", { skip: scripts }, () => {
  const log = path.join(tmp, "forges-again.log");
  const asked = () =>
    fs
      .readFileSync(log, "utf8")
      .split("\n")
      .filter(Boolean)
      .map((l) => JSON.parse(l) as string[])
      .filter((a) => a[0] === "gh" && a[1] === "api" && a[2] === "graphql");
  const searches = (a: string[][]) => a.flatMap((x) => x.filter((f) => f.startsWith("q=")));
  const first = run([], { config: FORGES, env: { FIXTURE_LOG: log } });
  const once = asked().length;
  assert.ok(searches(asked()).length > 1);
  // Within fifteen minutes, nothing.
  const again = run([], { config: FORGES, dir: first.dir, env: { FIXTURE_LOG: log } });
  assert.equal(asked().length, once);
  assert.equal(stable(again.data), stable(first.data));
  // Later, one search of what was updated since, in place of the weeks
  // still open, and the releases.
  const file = path.join(first.dir, ".cache", "coding-agent-timeline", "forges.json");
  type Kept = {
    github: {
      searches: Record<string, { at: number; seen?: number; final: boolean }>;
      releases: Record<string, { at: number }>;
    };
  };
  const earlier = (hours: number) => {
    const all = JSON.parse(fs.readFileSync(file, "utf8")) as Kept;
    for (const x of Object.values(all.github.searches)) {
      x.at -= hours * 3600;
      if (x.seen) x.seen -= hours * 3600;
    }
    for (const x of Object.values(all.github.releases)) x.at -= hours * 3600;
    fs.writeFileSync(file, JSON.stringify(all));
    return all;
  };
  const all = earlier(1);
  const open = Object.values(all.github.searches).filter((x) => !x.final);
  assert.ok(open.length && open.length < Object.keys(all.github.searches).length);
  const later = run([], { config: FORGES, dir: first.dir, env: { FIXTURE_LOG: log } });
  const asked2 = asked().slice(once);
  // From an hour before the weeks were last known current.
  const from =
    Math.min(
      ...Object.entries(all.github.searches)
        .filter(([q]) => q.includes(".."))
        .map(([, x]) => x.seen!),
    ) - 3600;
  assert.deepEqual(searches(asked2), [
    `q=author:tester is:pr updated:>=${new Date(from * 1000).toISOString().slice(0, 19)}Z`,
  ]);
  assert.ok(asked2.some((a) => a.some((f) => f.includes("releases("))));
  assert.equal(stable(later.data), stable(first.data));
  // What changed on GitHub since, in a week still open and in one that
  // could change no more: the search of what was updated brings both, as
  // --refresh does.
  const changed = path.join(tmp, "forges-changed.json");
  const now = new Date().toISOString();
  const was = JSON.parse(fs.readFileSync(path.join(ROOT, "test", "fixture", "forges.json"), "utf8")) as {
    github: { prs: Record<string, unknown>[] };
  };
  fs.writeFileSync(
    changed,
    JSON.stringify({
      ...was,
      github: {
        ...was.github,
        prs: was.github.prs
          .map((p) =>
            p.number === 8
              ? { ...p, state: "MERGED", mergedAt: now, closedAt: now, updatedAt: now }
              : p.number === 3
                ? { ...p, title: "Sell coffee and tea", updatedAt: now }
                : p,
          )
          .concat([
            // A pull request new in a week kept, between the two it holds.
            {
              ...was.github.prs[0],
              id: "PR_kwDOshop009",
              number: 9,
              url: "https://github.com/example/shop/pull/9",
              createdAt: "2026-11-02T09:10:00Z",
              state: "OPEN",
              mergedAt: null,
              closedAt: null,
              title: "Add a basket",
              updatedAt: now,
            },
          ]),
      },
    }),
  );
  earlier(1);
  const before2 = asked().length;
  const updated = run([], { config: FORGES, dir: first.dir, env: { FIXTURE_LOG: log, FIXTURE_FORGES: changed } });
  const one = new Set(searches(asked().slice(before2)));
  assert.equal(one.size, 1);
  assert.match([...one][0], /updated:>=/);
  const whole = run(["--refresh"], { config: FORGES, env: { FIXTURE_FORGES: changed } });
  assert.equal(stable(updated.data), stable(whole.data));
  assert.notEqual(stable(updated.data), stable(first.data));
  // A repository GitHub does not show for a while keeps the releases kept.
  const hidden = path.join(tmp, "forges-no-releases.json");
  const forges = JSON.parse(fs.readFileSync(path.join(ROOT, "test", "fixture", "forges.json"), "utf8")) as {
    github: { releases: Record<string, unknown> };
  };
  fs.writeFileSync(hidden, JSON.stringify({ ...forges, github: { ...forges.github, releases: {} } }));
  const kept = JSON.parse(fs.readFileSync(file, "utf8")) as Kept;
  for (const x of Object.values(kept.github.releases)) x.at -= 3600;
  fs.writeFileSync(file, JSON.stringify(kept));
  const shown = run([], { config: FORGES, dir: first.dir, env: { FIXTURE_LOG: log, FIXTURE_FORGES: hidden } });
  assert.equal(stable(shown.data), stable(updated.data));
  // --refresh: every search again.
  const before = asked().length;
  const fresh = run(["--refresh"], { config: FORGES, dir: first.dir, env: { FIXTURE_LOG: log } });
  assert.equal(new Set(searches(asked().slice(before))).size, new Set(searches(asked().slice(0, once))).size);
  assert.equal(stable(fresh.data), stable(first.data));
});

test(
  "GitHub reads releases through the requested range and extends the cache for an earlier range",
  { skip: scripts },
  () => {
    const dir = fs.mkdtempSync(path.join(tmp, "release-range-"));
    const served = path.join(dir, "forges.json"),
      log = path.join(dir, "gh.log");
    const names = ["XDG_CACHE_HOME", "PATH", "FIXTURE_FORGES", "FIXTURE_LOG"];
    const was = Object.fromEntries(names.map((name) => [name, process.env[name]]));
    const fixture = JSON.parse(fs.readFileSync(path.join(ROOT, "test", "fixture", "forges.json"), "utf8")) as {
      github: { releases: Record<string, unknown[]> };
    };
    fixture.github.releases["example/shop"] = Array.from({ length: 23 }, (_, i) => {
      const date =
        i < 12
          ? `2026-11-${String(12 - i).padStart(2, "0")}`
          : new Date(Date.UTC(2026, 9, 43 - i)).toISOString().slice(0, 10);
      return {
        tag_name: `v${13 - i}`,
        published_at: `${date}T12:00:00Z`,
        html_url: `https://github.com/example/shop/releases/tag/v${13 - i}`,
        author: { login: "tester" },
      };
    });
    fs.writeFileSync(served, JSON.stringify(fixture));
    Object.assign(process.env, {
      XDG_CACHE_HOME: path.join(dir, "cache"),
      PATH: STUBS + path.delimiter + was.PATH,
      FIXTURE_FORGES: served,
      FIXTURE_LOG: log,
    });
    const asked = () =>
      fs
        .readFileSync(log, "utf8")
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line) as string[])
        .filter((args) => args[0] === "gh" && args.some((arg) => arg.includes("releases(first:10")));
    try {
      assert.equal(readGithub("2026-11-01", [], "tester")[1].length, 12);
      assert.equal(asked().length, 2);
      assert.ok(asked().every((args) => args.some((arg) => arg.includes("releases(first:10"))));
      assert.equal(readGithub("2026-11-01", [], "tester")[1].length, 12);
      assert.equal(asked().length, 2);
      assert.equal(readGithub("2026-10-01", [], "tester")[1].length, 23);
      assert.equal(asked().length, 5);
    } finally {
      for (const name of names)
        if (was[name] === undefined) delete process.env[name];
        else process.env[name] = was[name];
    }
  },
);

test(
  "the search of what was updated goes by GitHub's clock, and gives way to asking weeks whole",
  { skip: scripts },
  () => {
    const dir = fs.mkdtempSync(path.join(tmp, "updated-"));
    const log = path.join(dir, "gh.log"),
      file = path.join(dir, "coding-agent-timeline", "forges.json"),
      served = path.join(dir, "forges.json");
    const names = [
      "PATH",
      "XDG_CACHE_HOME",
      "FIXTURE_LOG",
      "FIXTURE_FORGES",
      "FIXTURE_GITHUB_SKEW",
      "FIXTURE_GITHUB_UPDATED",
    ];
    const was = Object.fromEntries(names.map((n) => [n, process.env[n]]));
    // GitHub's clock three hours behind this machine's.
    const skew = -3 * 3600;
    Object.assign(process.env, {
      PATH: STUBS + path.delimiter + was.PATH,
      XDG_CACHE_HOME: dir,
      FIXTURE_LOG: log,
      FIXTURE_FORGES: served,
      FIXTURE_GITHUB_SKEW: String(skew),
    });
    type Kept = { at: number; seen: number; whole: number; final: boolean; prs: { id: string; url: string }[] };
    type Pr = { id: string; number: number; url: string; state: string; repository: { nameWithOwner: string } };
    try {
      const fixture = JSON.parse(fs.readFileSync(path.join(ROOT, "test", "fixture", "forges.json"), "utf8")) as {
        github: { prs: Pr[] };
      };
      const serve = (change: (p: Pr) => Pr) =>
        fs.writeFileSync(
          served,
          JSON.stringify({ ...fixture, github: { ...fixture.github, prs: fixture.github.prs.map(change) } }),
        );
      const build = (refresh = false) => readGithub("2026-11-01", [], "tester", false, refresh)[0];
      // The searches asked since the last call.
      const asked = () => {
        const lines = fs.existsSync(log) ? fs.readFileSync(log, "utf8").split("\n").filter(Boolean) : [];
        fs.rmSync(log, { force: true });
        return lines.flatMap((l) =>
          (JSON.parse(l) as string[]).filter((f) => f.startsWith("q=")).map((f) => f.slice(2)),
        );
      };
      const kept = () =>
        (JSON.parse(fs.readFileSync(file, "utf8")) as { github: { searches: Record<string, Kept> } }).github.searches;
      const age = (s: number, whole = s) => {
        const all = JSON.parse(fs.readFileSync(file, "utf8")) as { github: { searches: Record<string, Kept> } };
        for (const k of Object.values(all.github.searches)) {
          k.at -= s;
          k.seen -= s;
          k.whole -= whole;
        }
        fs.writeFileSync(file, JSON.stringify(all));
      };
      const github = () => Date.now() / 1000 + skew;
      const week8 = () =>
        Object.keys(kept()).find((q) => {
          const m = /created:(\S+)\.\.(\S+)/.exec(q);
          return m && m[1] <= "2026-11-02" && "2026-11-02" <= m[2];
        })!;
      serve((p) => p);
      build();
      asked();
      // What GitHub's clock said is kept, not this machine's.
      for (const k of Object.values(kept())) assert.ok(Math.abs(k.seen - github()) < 60, `${k.seen} ${github()}`);
      // An hour later, #8 merged: one search from an hour before GitHub last
      // answered, and its week can change no more.
      age(3600);
      const from = Math.min(...Object.values(kept()).map((k) => k.seen)) - 3600;
      const t = new Date(github() * 1000).toISOString();
      serve((p) => (p.number === 8 ? { ...p, state: "MERGED", mergedAt: t, closedAt: t, updatedAt: t } : p));
      assert.equal(build().find((p) => p.number === 8)!.state, "MERGED");
      assert.deepEqual(asked(), [`author:tester is:pr updated:>=${new Date(from * 1000).toISOString().slice(0, 19)}Z`]);
      assert.equal(kept()[week8()].final, true);
      assert.ok(Math.abs(kept()[week8()].seen - github()) < 60);
      // Reopened in its repository, renamed: its copy replaced, not doubled.
      age(3600);
      serve((p) =>
        p.number === 8
          ? {
              ...p,
              url: "https://github.com/example/store/pull/8",
              repository: { nameWithOwner: "example/store" },
              updatedAt: new Date(github() * 1000).toISOString(),
            }
          : p,
      );
      build();
      assert.deepEqual(
        kept()
          [week8()].prs.filter((p) => p.id === "PR_kwDOshop008")
          .map((p) => p.url),
        ["https://github.com/example/store/pull/8"],
      );
      assert.equal(kept()[week8()].final, false);
      assert.deepEqual(build(), build(true));
      asked();
      // A week asked whole more than a week ago is asked whole again, open or
      // not, though the search of what was updated serves.
      age(3600, 8 * 86400);
      build();
      const all = Object.keys(kept());
      assert.deepEqual(new Set(asked().filter((q) => !q.includes("updated:"))), new Set(all));
      // More than 1000 updated: the open weeks asked whole.
      age(3600);
      process.env.FIXTURE_GITHUB_UPDATED = "1001";
      const open = Object.keys(kept()).filter((q) => !kept()[q].final);
      build();
      delete process.env.FIXTURE_GITHUB_UPDATED;
      const again = asked();
      assert.match(again[0], /updated:>=/);
      assert.deepEqual(new Set(again.slice(1)), new Set(open));
      // Kept more than a week: no search of what was updated, every week whole.
      age(8 * 86400);
      build();
      assert.deepEqual(new Set(asked()), new Set(all));
    } finally {
      for (const n of names)
        if (was[n] === undefined) delete process.env[n];
        else process.env[n] = was[n];
    }
  },
);

test("when GitLab refuses the connection, merge requests are skipped quickly", { skip: scripts }, async () => {
  const log = path.join(tmp, "gitlab-down.log");
  const server = net.createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const port = address.port;
  server.close();
  const start = Date.now();
  const r = run([], {
    config: { ...FORGES, gitlab: { host: `127.0.0.1:${port}` } },
    env: { FIXTURE_LOG: log, GLAB_API_PROTOCOL: "http", NO_PROXY: "127.0.0.1" },
  });
  assert.ok(Date.now() - start < 5000);
  assert.equal(r.status, 0, r.log);
  assert.match(r.log, /^GitLab unreachable \(could not connect to GitLab\): merge requests skipped$/m, r.log);
  assert.ok(
    fs
      .readFileSync(log, "utf8")
      .trim()
      .split("\n")
      .every((line) => !(JSON.parse(line) as string[]).at(-1)?.startsWith("merge_requests?")),
  );
  const data = parse(r.data);
  assert.deepEqual(
    data.prs.map((p) => `${p.r}#${p.n}`),
    ["example/shop#11", "example/shop#12", "example/shop#10", "example/shop#8", "example/shop#7", "example/tea#3"],
  );
  assert.deepEqual(
    data.releases.map((x) => x.g),
    ["v1.0"],
  );
});

test("a slow but reachable GitLab can still answer", { skip: scripts }, async () => {
  const server = net.createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const r = run([], {
    config: { ...FORGES, gitlab: { host: `127.0.0.1:${address.port}` } },
    env: { FIXTURE_GITLAB_DELAY: "1200", GLAB_API_PROTOCOL: "http", NO_PROXY: "127.0.0.1" },
  });
  await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  assert.equal(r.status, 0, r.log);
  assert.doesNotMatch(r.log, /^GitLab unreachable/m);
  assert.ok(parse(r.data).prs.some((pr) => pr.gl === 1));
});

test("GitLab reachability checks only the connection", async () => {
  const noProxy = process.env.NO_PROXY,
    noProxyLower = process.env.no_proxy;
  process.env.NO_PROXY = process.env.no_proxy = "127.0.0.1";
  const server = net.createServer();
  try {
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    assert.equal(gitlabConnects(`127.0.0.1:${address.port}`), true);
    await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
    assert.equal(gitlabConnects("127.0.0.1:1"), false);
  } finally {
    if (noProxy === undefined) delete process.env.NO_PROXY;
    else process.env.NO_PROXY = noProxy;
    if (noProxyLower === undefined) delete process.env.no_proxy;
    else process.env.no_proxy = noProxyLower;
  }
});

test("without gh, GitHub is left out", { skip: scripts }, () => {
  // A PATH with git and the fixture's glab, and no gh.
  const bin = fs.mkdtempSync(path.join(tmp, "bin-"));
  const git = process.env
    .PATH!.split(path.delimiter)
    .map((d) => path.join(d, "git"))
    .find((p) => fs.existsSync(p));
  fs.symlinkSync(git!, path.join(bin, "git"));
  fs.symlinkSync(path.join(STUBS, "glab"), path.join(bin, "glab"));
  fs.symlinkSync(process.execPath, path.join(bin, "node"));
  const r = run([], { config: FORGES, env: { PATH: bin } });
  assert.equal(r.status, 0, r.log);
  assert.match(r.log, /^gh is not installed: GitHub's pull requests and releases skipped$/m);
  assert.deepEqual(
    parse(r.data).prs.map((p) => `${p.r}!${p.n}`),
    ["sub/lab!3", "sub/lab!4"],
  );
});

test("a folder with no config.json takes git's own author", () => {
  const r = run([], {
    config: null,
    env: { GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "user.name", GIT_CONFIG_VALUE_0: "Test Author" },
  });
  assert.equal(r.status, 0, r.log);
  assert.deepEqual(parse(r.data).commits, parse(run([]).data).commits);
});

test("--since bounds the commits, before config.json's `since`", () => {
  const subjects = (r: RunResult) => parse(r.data).commits.map((c) => c[3]);
  assert.deepEqual(subjects(run([], { config: { ...LOCAL, since: "2026-11-03" } })), [
    "Note the quince season",
    "Load the parser",
    "Add the runner",
  ]);
  assert.deepEqual(subjects(run(["--since", "2026-11-04"], { config: { ...LOCAL, since: "2026-11-03" } })), [
    "Add the runner",
  ]);
});

test(
  "a timeline takes GitHub's answers from the start of its first day, or of that day in UTC",
  { skip: scripts },
  () => {
    // Pull requests and releases the evening before in UTC, after midnight in
    // Paris, and the night before in Los Angeles.
    const forges = JSON.parse(fs.readFileSync(path.join(ROOT, "test", "fixture", "forges.json"), "utf8"));
    const at = ["2026-11-01T01:00:00Z", "2026-11-01T23:30:00Z", "2026-11-02T03:00:00Z"];
    forges.github.prs.push(
      ...at.map((createdAt, i) => ({
        ...forges.github.prs[0],
        id: `PR_night${i}`,
        number: 301 + i,
        url: `https://github.com/example/shop/pull/${301 + i}`,
        createdAt,
      })),
    );
    forges.github.releases["example/shop"].push(
      ...at.map((published_at, i) => ({
        ...forges.github.releases["example/shop"][0],
        tag_name: `n${i}`,
        published_at,
        html_url: `https://github.com/example/shop/releases/tag/n${i}`,
      })),
    );
    const file = path.join(tmp, "forges-night.json");
    fs.writeFileSync(file, JSON.stringify(forges));
    const night = (TZ: string) => {
      const r = run([], { config: { ...FORGES, since: "2026-11-02" }, env: { TZ, FIXTURE_FORGES: file } });
      assert.equal(r.status, 0, r.log);
      const d = parse(r.data);
      return [
        ...d.prs
          .filter((p) => p.n > 300)
          .map((p) => `#${p.n}`)
          .sort(),
        ...d.releases.filter((x) => x.u.includes("/n")).map((x) => x.u.slice(-2)),
      ];
    };
    assert.deepEqual(night("Europe/Paris"), ["#302", "#303", "n1", "n2"]);
    assert.deepEqual(night("Asia/Tokyo"), ["#302", "#303", "n1", "n2"]);
    // West of UTC, the day in UTC starts first.
    assert.deepEqual(night("America/Los_Angeles"), ["#303", "n2"]);
    assert.deepEqual(night("UTC"), ["#303", "n2"]);
  },
);
