// What the build tests share: the fixture's machine, a GitLab that answers
// nothing, and the CLI run as its users run it, in a folder of its own.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { after, before } from "node:test";
import type { PageData } from "../../lib/data.ts";
import { makeFixture } from "./make.ts";
import { unpackData } from "../../lib/page-file.ts";

export const ROOT = path.resolve(import.meta.dirname, "..", "..");
export const BIN = path.join(ROOT, "bin", "coding-agent-timeline.ts");
export const STUBS = path.join(ROOT, "test", "fixture", "bin");
export const EXPECTED = path.join(ROOT, "test", "fixture", "expected");
export const UPDATE = process.env.UPDATE_EXPECTED === "1";

export const LOCAL = { author: "Test Author", plugins: ["pharo"] };
export const FORGES = { ...LOCAL, github: { user: "tester" }, gitlab: { host: "gitlab.example.com" } };
// gh and glab are scripts here, which Windows does not run as commands.
export const scripts =
  process.platform === "win32" && "the gh and glab of the fixture are scripts, which Windows runs only through a shell";

/** The data of a page as this version's build writes it: the fields older
 * pages may lack, and a report's parts. */
export type Data = PageData &
  Required<Pick<PageData, "agents" | "callAgents" | "agentPrompts" | "compactions" | "apiErrors" | "prices">> &
  Required<Pick<PageData, "evidence" | "depth" | "left" | "span">>;
export const parse = (text: string | null): Data => JSON.parse(text!);

export let tmp: string, machine: Record<string, string>, fixtureGitlabHost: string;
export const fixtureGitlab = net.createServer();
export const fixtureSockets = new Set<net.Socket>();
fixtureGitlab.on("connection", (socket) => {
  fixtureSockets.add(socket);
  socket.on("close", () => fixtureSockets.delete(socket));
  socket.destroy();
});
/** Registers the hooks that make the fixture's machine and the GitLab. */
export function setUpBuild() {
  before(async () => {
    tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "coding-agent-timeline-")));
    fs.mkdirSync(path.join(tmp, "machine"));
    machine = makeFixture(path.join(tmp, "machine"));
    // What runs in this process keeps the forges' answers here, not in the
    // user's cache.
    process.env.XDG_CACHE_HOME = path.join(tmp, "cache");
    await new Promise<void>((resolve) => fixtureGitlab.listen(0, "127.0.0.1", resolve));
    const address = fixtureGitlab.address();
    assert.ok(address && typeof address !== "string");
    fixtureGitlabHost = `127.0.0.1:${address.port}`;
  });
  after(async () => {
    for (const socket of fixtureSockets) socket.destroy();
    await new Promise<void>((resolve, reject) => fixtureGitlab.close((error) => (error ? reject(error) : resolve())));
    fs.rmSync(tmp, { recursive: true, force: true });
  });
}

/** The environment that reads the Claude Code sessions under `config`
 * alone, no other host's. Antigravity keeps its own in the home folder,
 * which is another one here: `atHome` gives it back. */
export const alone = (config: string) => ({
  CLAUDE_CONFIG_DIR: config,
  CODEX_HOME: path.join(tmp, "no-codex"),
  COPILOT_HOME: path.join(tmp, "no-copilot"),
  HOME: path.join(tmp, "no-home"),
  USERPROFILE: path.join(tmp, "no-home"),
});
/** The environment whose home folder is the machine's, which holds the
 * paths of its sessions and Antigravity's. */
export const atHome = () => ({ HOME: machine.HOME, USERPROFILE: machine.HOME });

/** Runs the CLI, or `bin`, in a folder holding `config` (none for null), a
 * new one unless `dir` names one, and answers what it printed and wrote. */
export function run(
  args: string[],
  {
    config = LOCAL,
    env = {},
    dir = fs.mkdtempSync(path.join(tmp, "folder-")),
    bin = BIN,
  }: { config?: object | string | null; env?: Record<string, string>; dir?: string; bin?: string } = {},
) {
  if (config !== null)
    fs.writeFileSync(path.join(dir, "config.json"), typeof config === "string" ? config : JSON.stringify(config));
  const r = spawnSync(process.execPath, [bin, ...args], {
    cwd: dir,
    encoding: "utf8",
    // What the forges answered is kept in a cache of the run's folder, so
    // that one run's answers are not another's.
    env: {
      ...process.env,
      ...machine,
      XDG_CACHE_HOME: path.join(dir, ".cache"),
      PATH: STUBS + path.delimiter + process.env.PATH,
      FIXTURE_FORGES: path.join(ROOT, "test", "fixture", "forges.json"),
      HTTPS_PROXY: `http://${fixtureGitlabHost}`,
      HTTP_PROXY: `http://${fixtureGitlabHost}`,
      NO_PROXY: "",
      FORCE_HYPERLINK: "",
      ...env,
    },
  });
  const read = (f: string) => (fs.existsSync(path.join(dir, f)) ? fs.readFileSync(path.join(dir, f), "utf8") : null);
  // Where the file system keeps no creation time, the build says so. A
  // page's size moves with the template and the length of the machine's
  // paths; the page itself is compared whole.
  const log = r.stderr
    .split("\n")
    .filter((l) => !l.startsWith("no creation time for "))
    .join("\n")
    .replaceAll(dir + path.sep, "")
    .replace(/ \(\d+(?:\.\d+)? MB\)$/gm, " (… MB)");
  return {
    dir,
    status: r.status,
    stdout: r.stdout,
    stderr: r.stderr,
    log,
    last: log.trim().split("\n").at(-1)!,
    data: read(".data.json"),
    page: read("timeline.html"),
    spans: read(path.join("spans", "host.jsonl")),
  };
}

/** What run answers. */
export type RunResult = ReturnType<typeof run>;

/** The data as the expected files hold it: without when it was built, and by
 * whom. */
export function stable(text: string | null): string {
  const data: Partial<PageData> = parse(text);
  delete data.built;
  delete data.who;
  // A report's facts about the machine building it.
  for (const x of data.evidence ?? [])
    if (x.title === "This machine") x.facts = x.facts!.map(([l, v]) => [l, l === "Agent" ? v : "…"]);
  return JSON.stringify(data, null, 1) + "\n";
}

export function expect(got: string | null, ...file: string[]) {
  const f = path.join(EXPECTED, ...file);
  if (UPDATE) fs.writeFileSync(f, got!);
  else assert.equal(got, fs.readFileSync(f, "utf8"), `${path.relative(ROOT, f)} differs`);
}

/** The data packed in a page, the page without it or its policy, and the
 * policy. */
export function unpack(page: string): [data: string, rest: string, policy: string] {
  const [head, rest] = page.split('<script type="text/plain" id="data">');
  const end = rest.indexOf("</script>");
  const policy = /<meta http-equiv="Content-Security-Policy" content="([^"]*)">/.exec(head)![1];
  return [
    unpackData(rest.slice(0, end)),
    `${head.replace(policy, "/*POLICY*/")}<script type="text/plain" id="data">/*DATA*/${rest.slice(end)}`,
    policy,
  ];
}
