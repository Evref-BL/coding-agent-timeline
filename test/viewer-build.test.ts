import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { pathToFileURL } from "node:url";
import { test } from "node:test";

const ROOT = path.resolve(import.meta.dirname, "..");
const FLAGS = ["--experimental-strip-types", "--disable-warning=ExperimentalWarning"];
function scratch() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cat-viewer-build-"));
  for (const file of [
    "browser",
    "page",
    "live",
    "lib",
    "plugins",
    "scripts",
    "test/fixture/expected",
    "package.json",
    "package-lock.json",
    "tsconfig.json",
  ])
    fs.cpSync(path.join(ROOT, file), path.join(dir, file), { recursive: true });
  fs.symlinkSync(
    path.join(ROOT, "node_modules"),
    path.join(dir, "node_modules"),
    process.platform === "win32" ? "junction" : "dir",
  );
  return dir;
}
const build = (dir: string) =>
  execFileSync(process.execPath, [...FLAGS, "scripts/build-page.ts"], { cwd: dir, encoding: "utf8", stdio: "pipe" });
async function until(test: () => boolean, explain: () => string) {
  const start = Date.now();
  while (!test()) {
    if (Date.now() - start > 20_000) throw new Error(explain());
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

test("watch updates public browser JS and ensureTemplate repairs missing outputs", async () => {
  const dir = scratch();
  const child = spawn(process.execPath, [...FLAGS, "scripts/build-page.ts", "--watch"], {
    cwd: dir,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let log = "";
  child.stdout.on("data", (value) => {
    log += String(value);
  });
  child.stderr.on("data", (value) => {
    log += String(value);
  });
  try {
    const viewer = path.join(dir, "dist/viewer.js"),
      data = path.join(dir, "dist/browser/data.js"),
      live = path.join(dir, "dist/live.js");
    await until(
      () => fs.existsSync(path.join(dir, "dist/dev/timeline.html")) && fs.existsSync(viewer),
      () => log,
    );
    fs.appendFileSync(path.join(dir, "browser/index.ts"), '\nexport const WATCH_REVISION = "cat_watch_revision_1";\n');
    await until(
      () => fs.readFileSync(viewer, "utf8").includes("cat_watch_revision_1"),
      () => log,
    );
    fs.appendFileSync(path.join(dir, "browser/data.ts"), '\nexport const WATCH_DATA = "cat_watch_data_1";\n');
    await until(
      () => fs.readFileSync(data, "utf8").includes("cat_watch_data_1"),
      () => log,
    );
    fs.appendFileSync(path.join(dir, "lib/data.ts"), '\nconsole.debug("cat_watch_contract_2");\n');
    await until(
      () => fs.readFileSync(data, "utf8").includes("cat_watch_contract_2"),
      () => log,
    );
    fs.appendFileSync(path.join(dir, "live/words.ts"), '\nconsole.debug("cat_watch_live_3");\n');
    await until(
      () => fs.readFileSync(live, "utf8").includes("cat_watch_live_3"),
      () => log,
    );
    const closed = once(child, "exit");
    child.kill();
    await closed;
    const { ensureTemplate } = (await import(pathToFileURL(path.join(dir, "lib/build.ts")).href)) as {
      ensureTemplate: () => Promise<void>;
    };
    fs.unlinkSync(viewer);
    fs.unlinkSync(data);
    fs.unlinkSync(live);
    await ensureTemplate();
    assert(fs.existsSync(viewer) && fs.existsSync(data) && fs.existsSync(live));
    fs.utimesSync(viewer, 1, 1);
    await ensureTemplate();
    assert(fs.statSync(viewer).mtimeMs > 1000);
  } finally {
    if (child.exitCode === null && child.signalCode === null) {
      const closed = once(child, "exit");
      child.kill();
      await closed;
    }
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("every browser build layer refuses an unregistered bundled package", () => {
  const dir = scratch();
  try {
    for (const folder of ["browser", "page", "live"]) {
      const module = path.join(dir, folder, "node_modules/unregistered-viewer-test");
      fs.mkdirSync(module, { recursive: true });
      fs.writeFileSync(
        path.join(module, "package.json"),
        JSON.stringify({ name: "unregistered-viewer-test", type: "module", main: "index.js" }),
      );
      fs.writeFileSync(path.join(module, "index.js"), "export const value = 42;");
    }
    for (const entry of [
      "page/entry.ts",
      "browser/standalone.ts",
      "browser/index.ts",
      "browser/data.ts",
      "live/state.ts",
    ]) {
      const file = path.join(dir, entry),
        original = fs.readFileSync(file, "utf8");
      try {
        fs.appendFileSync(file, '\nexport {value as UNREGISTERED} from "unregistered-viewer-test";\n');
        assert.throws(() => build(dir), /Unregistered bundled packages: unregistered-viewer-test/);
      } finally {
        fs.writeFileSync(file, original);
      }
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
