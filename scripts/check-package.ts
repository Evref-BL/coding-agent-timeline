// Checks the package as its users get it: packed, installed from the tarball
// into a prefix of its own, its command run, and its library imported by
// name with its types beside it. The command runs without NODE_OPTIONS, so
// nothing it needs comes from a flag the tests set.
//   npm run package:check
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import esbuild from "esbuild";
import { homeIn } from "../test/fixture/env.ts";
import { makeFixture } from "../test/fixture/make.ts";

const ROOT = path.resolve(import.meta.dirname, "..");
const NAME = "@evref-bl/coding-agent-timeline";
const WINDOWS = process.platform === "win32";
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "coding-agent-timeline-package-"));
const plainEnv = { ...process.env };
delete plainEnv.NODE_OPTIONS;

/** Runs a command and returns what it printed; its errors show, and its
 * failure fails the check. On Windows the installed command is a .cmd file,
 * which only a shell runs: by its full path, quoted, as cmd.exe finds a
 * batch file's own folder only that way. */
const run = (cmd: string, args: string[], cwd: string, env = process.env, input?: string) => {
  const shell = WINDOWS && /\.cmd$/i.test(cmd);
  const quote = (s: string) => (shell ? `"${s}"` : s);
  return execFileSync(quote(cmd), args.map(quote), {
    cwd,
    env,
    encoding: "utf8",
    shell,
    input,
    stdio: [input === undefined ? "ignore" : "pipe", "pipe", "inherit"],
    // A server given its input ends with it; one that does not fails here.
    ...(input !== undefined && { timeout: 60_000 }),
  });
};

/** Runs a command of the installed package that serves a page, gives its
 * address to `check`, and ends it. */
async function whileServed(entry: string, args: string[], check: (url: URL) => Promise<void>): Promise<void> {
  const child = spawn(process.execPath, [entry, ...args], {
    cwd: tmp,
    // On a machine where no agent works.
    env: { ...plainEnv, ...homeIn(path.join(tmp, "home")), XDG_CACHE_HOME: path.join(tmp, "cache") },
    stdio: ["ignore", "pipe", "inherit"],
  });
  try {
    await check(
      await new Promise<URL>((done, fail) => {
        let out = "";
        child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
          out += chunk;
          const found = /http:\/\/127\.0\.0\.1:\d+\/#key=\S+/.exec(out);
          if (found) done(new URL(found[0]));
        });
        child.once("exit", () => fail(new Error(`${args.join(" ")} printed no address:\n${out}`)));
      }),
    );
  } finally {
    child.kill();
  }
}

/** The live page, as the installed command serves it: its files, and what
 * happens now to who has the key. */
const checkLive = (entry: string) =>
  whileServed(entry, ["live", "--port", "0", "--plugin", "pharo"], async (url) => {
    for (const at of ["/", "/live.js", "/live.css"]) {
      const response = await fetch(new URL(at, url.origin));
      assert(response.ok, `live answers ${at} with ${response.status}`);
    }
    const events = await fetch(new URL(`/events?key=${url.hash.replace("#key=", "")}`, url.origin));
    assert(events.ok && events.body, `live answers /events with ${events.status}`);
    const reader = events.body.pipeThrough(new TextDecoderStream()).getReader();
    let text = "";
    while (!text.includes('"now":')) {
      const { done, value } = await reader.read();
      assert(!done, `live ended before it said what happens:\n${text}`);
      text += value;
    }
    await reader.cancel();
  });

/** The timeline that follows, as the installed command serves it: its page,
 * its scripts, and the data of a records file, to who has the key. */
async function checkFollow(entry: string): Promise<void> {
  const records = path.join(tmp, "follow");
  fs.mkdirSync(records);
  const t = Math.floor(Date.now() / 1000) - 60;
  fs.writeFileSync(
    path.join(records, "s1.jsonl"),
    [
      {
        type: "session",
        contract: "1.0",
        producer: { name: "check" },
        host: "claude",
        id: "s1",
        project: "shop",
        covers: ["message"],
      },
      { type: "message", t, role: "user", text: "Fix the price list" },
    ]
      .map((o) => JSON.stringify(o) + "\n")
      .join(""),
  );
  const args = ["page", "--follow", "--records", records, "--port", "0", "--no-github"];
  await whileServed(entry, args, async (url) => {
    for (const at of ["/", "/follow.js", "/viewer.js", "/browser/data.js"]) {
      const response = await fetch(new URL(at, url.origin));
      assert(response.ok, `page --follow answers ${at} with ${response.status}`);
    }
    // Its builds run in a thread of their own, which the package must hold.
    const key = url.hash.replace("#key=", "");
    let got: { whole?: boolean; data?: unknown; problem?: string | null } = {};
    for (let i = 0; i < 600 && !got.whole; i++) {
      if (i) await new Promise((done) => setTimeout(done, 100));
      const data = await fetch(new URL("/data", url.origin), { headers: { authorization: `Bearer ${key}` } });
      assert(data.ok, `page --follow answers /data with ${data.status}`);
      got = (await data.json()) as typeof got;
    }
    assert(got.whole && got.data && !got.problem, `page --follow built no data: ${got.problem ?? "none in a minute"}`);
  });
}

/** Runs npm: the one running this script, through node, when there is one. */
const npm = (args: string[], cwd: string) =>
  process.env.npm_execpath
    ? run(process.execPath, [process.env.npm_execpath, ...args], cwd)
    : run(WINDOWS ? "npm.cmd" : "npm", args, cwd);

try {
  npm(["pack", "--silent", "--pack-destination", tmp], ROOT);
  const tarball = path.join(
    tmp,
    fs.readdirSync(tmp).find((f) => f.endsWith(".tgz"))!,
  );

  // The command, as `npm install --global` gives it.
  const prefix = path.join(tmp, "prefix");
  npm(["install", "--global", "--no-audit", "--no-fund", "--prefix", prefix, tarball], tmp);
  const bin = WINDOWS
    ? path.join(prefix, "coding-agent-timeline.cmd")
    : path.join(prefix, "bin", "coding-agent-timeline");
  const help = run(bin, ["--help"], tmp, plainEnv);
  if (!help.startsWith("usage: coding-agent-timeline")) throw new Error(`--help says:\n${help}`);
  // Its MCP server, as a host starts it: it answers the opening request,
  // and ends when the host closes its input.
  const opening = {
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "check", version: "0" } },
  };
  const served = run(bin, ["mcp"], tmp, plainEnv, JSON.stringify(opening) + "\n");
  if (!served.includes('"name":"coding-agent-timeline"')) throw new Error(`mcp answers:\n${served}`);
  // By node itself, which stops as it is told on Windows too.
  const entry = path.join(
    prefix,
    ...(WINDOWS ? [] : ["lib"]),
    "node_modules",
    ...NAME.split("/"),
    "dist/bin/coding-agent-timeline.js",
  );
  await checkFollow(entry);
  await checkLive(entry);

  // The library, as a project that depends on it imports it.
  const project = path.join(tmp, "project");
  fs.mkdirSync(project);
  fs.writeFileSync(path.join(project, "package.json"), JSON.stringify({ private: true, type: "module" }));
  npm(["install", "--no-audit", "--no-fund", tarball], project);
  const installed = path.join(project, "node_modules", ...NAME.split("/"));
  for (const file of [
    "dist/lib/index.d.ts",
    "dist/template.html",
    "dist/viewer.js",
    "dist/follow.js",
    "dist/live.js",
    "dist/live.css",
    "dist/browser/index.d.ts",
    "dist/browser/contracts.d.ts",
    "dist/browser/data.d.ts",
    "dist/browser/share.d.ts",
    "dist/share/service.js",
    "dist/share/service.d.ts",
    "config.example.json",
    "docs/data.schema.json",
    "docs/records.schema.json",
  ])
    if (!fs.existsSync(path.join(installed, file))) throw new Error(`the package has no ${file}`);
  // The page's code, minified, with what it bundles and the page's template.
  // The live page has a budget of its own, its style sheet included.
  for (const [what, files, budget] of [
    ["viewer", ["dist/viewer.js"], 659 * 1024],
    ["live page", ["dist/live.js", "dist/live.css"], 56 * 1024],
  ] as const) {
    const size = files.reduce((sum, file) => sum + fs.statSync(path.join(installed, file)).size, 0);
    assert(size <= budget, `the ${what} is ${size} bytes, over its browser payload budget of ${budget}`);
  }
  for (const file of fs
    .readdirSync(path.join(installed, "dist"), { recursive: true, encoding: "utf8" })
    .filter((file) => file.endsWith(".js"))) {
    const text = fs.readFileSync(path.join(installed, "dist", file), "utf8");
    assert(!/(?:from\s*|import\s*\()\s*["']cat:/.test(text), `${file} ships an unresolved build-only import`);
  }
  // The browser entry must import without reading document or window.
  const check = `import { pageData, redacted, report } from "${NAME}"; import { createTimeline, mountTimeline, timelineSurfaces } from "${NAME}/viewer"; import { readData, dataVersion } from "${NAME}/data"; import { share, stopSharing, opened } from "${NAME}/share"; if ([share, stopSharing, opened].some((f) => typeof f !== "function") || typeof report !== "function" || typeof pageData !== "function" || typeof redacted !== "function" || typeof mountTimeline !== "function" || typeof createTimeline !== "function" || !timelineSurfaces.includes("panel") || typeof readData !== "function" || typeof dataVersion !== "number") process.exit(1);`;
  run(process.execPath, ["--input-type=module", "-e", check], project, plainEnv);
  fs.writeFileSync(
    path.join(project, "consumer.ts"),
    `import type { Timeline, TimelineOptions, TimelineSurface, TimelineView } from "${NAME}/viewer"; import type { PageData } from "${NAME}/data"; export function view(host: HTMLElement, side: HTMLElement, data: PageData, create: (options: TimelineOptions) => Timeline): TimelineView { const surface: TimelineSurface = "panel"; const timeline = create({ data, surfaces: { timeline: host } }); timeline.mount(surface, side); timeline.replaceData(data); return timeline.getView(); }`,
  );
  for (const [module, moduleResolution] of [
    ["nodenext", "nodenext"],
    ["esnext", "bundler"],
  ]) {
    fs.writeFileSync(
      path.join(project, "tsconfig.json"),
      JSON.stringify({
        compilerOptions: {
          noEmit: true,
          strict: true,
          module,
          moduleResolution,
          target: "es2023",
          lib: ["es2023", "dom"],
          types: [],
          skipLibCheck: false,
        },
      }),
    );
    run(process.execPath, [path.join(ROOT, "node_modules/typescript/bin/tsc"), "-p", project], project, plainEnv);
  }
  fs.writeFileSync(
    path.join(project, "browser-entry.ts"),
    `export { createTimeline, mountTimeline } from "${NAME}/viewer"; export { readData } from "${NAME}/data";`,
  );
  await esbuild.build({
    absWorkingDir: project,
    entryPoints: [path.join(project, "browser-entry.ts")],
    bundle: true,
    write: false,
    platform: "browser",
    format: "esm",
    target: "es2023",
  });
  // The build, by the installed command and by the sources, on the tests'
  // made-up machine: the same data, read with the plugin the package ships,
  // and a page written from its template.
  const machineDir = path.join(tmp, "machine");
  fs.mkdirSync(machineDir);
  const machine = makeFixture(machineDir);
  const PATH = path.join(ROOT, "test", "fixture", "bin") + path.delimiter + process.env.PATH;
  const build = (cmd: string, args: string[], name: string, env: NodeJS.ProcessEnv) => {
    const dir = path.join(tmp, name);
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, "config.json"), JSON.stringify({ author: "Test Author", plugins: ["pharo"] }));
    run(cmd, args, dir, { ...env, ...machine, PATH });
    if (!fs.existsSync(path.join(dir, "timeline.html"))) throw new Error(`the ${name} build wrote no page`);
    const data = JSON.parse(fs.readFileSync(path.join(dir, ".data.json"), "utf8"));
    delete data.built;
    delete data.who;
    return data;
  };
  const installedData = build(bin, [], "installed", plainEnv);
  const sourcesData = build(
    process.execPath,
    [path.join(ROOT, "bin", "coding-agent-timeline.ts")],
    "sources",
    process.env,
  );
  assert.deepEqual(installedData, sourcesData, "the installed command's data differs from the sources'");
  console.log(
    `${path.basename(tarball)}: its command runs, serves MCP, the live page and the timeline that follows, and builds as the sources do, and its library imports`,
  );
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
