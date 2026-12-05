// Checks the package as its users get it: packed, installed from the tarball
// into a prefix of its own, its command run, and its library imported by
// name with its types beside it. The command runs without NODE_OPTIONS, so
// nothing it needs comes from a flag the tests set.
//   npm run package:check
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "..");
const NAME = "@evref-bl/coding-agent-timeline";
const WINDOWS = process.platform === "win32";
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "coding-agent-timeline-package-"));
const plainEnv = { ...process.env };
delete plainEnv.NODE_OPTIONS;

/** Runs a command and returns what it printed; its errors show, and its
 * failure fails the check. On Windows, npm and the installed command are
 * .cmd files, which only a shell runs. */
const run = (cmd: string, args: string[], cwd: string, env = process.env) => {
  const shell = WINDOWS && cmd !== process.execPath;
  const quote = (s: string) => (shell ? `"${s}"` : s);
  return execFileSync(quote(cmd), args.map(quote), {
    cwd,
    env,
    encoding: "utf8",
    shell,
    stdio: ["ignore", "pipe", "inherit"],
  });
};

try {
  run("npm", ["pack", "--silent", "--pack-destination", tmp], ROOT);
  const tarball = path.join(
    tmp,
    fs.readdirSync(tmp).find((f) => f.endsWith(".tgz"))!,
  );

  // The command, as `npm install --global` gives it.
  const prefix = path.join(tmp, "prefix");
  run("npm", ["install", "--global", "--no-audit", "--no-fund", "--prefix", prefix, tarball], tmp);
  const bin = WINDOWS
    ? path.join(prefix, "coding-agent-timeline.cmd")
    : path.join(prefix, "bin", "coding-agent-timeline");
  const help = run(bin, ["--help"], tmp, plainEnv);
  if (!help.startsWith("usage: coding-agent-timeline")) throw new Error(`--help says:\n${help}`);

  // The library, as a project that depends on it imports it.
  const project = path.join(tmp, "project");
  fs.mkdirSync(project);
  fs.writeFileSync(path.join(project, "package.json"), JSON.stringify({ private: true, type: "module" }));
  run("npm", ["install", "--no-audit", "--no-fund", tarball], project);
  const installed = path.join(project, "node_modules", ...NAME.split("/"));
  for (const file of ["dist/lib/index.d.ts", "dist/template.html", "config.example.json"])
    if (!fs.existsSync(path.join(installed, file))) throw new Error(`the package has no ${file}`);
  const check = `import { report } from "${NAME}"; if (typeof report !== "function") process.exit(1);`;
  run(process.execPath, ["--input-type=module", "-e", check], project, plainEnv);
  console.log(`${path.basename(tarball)}: its command runs and its library imports`);
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
