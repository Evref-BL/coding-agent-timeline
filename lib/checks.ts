// What a call does to the work: whether it edits it, and whether it checks
// it, as a test, a build, a lint or a type check. Read once per call, from
// its name and arguments, as the transcript is read.
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { shellOf } from "./calls.ts";
import { homesChosen } from "./discovery.ts";
import { BuildError } from "./errors.ts";
import { UNKNOWN, touchesOf, type Touched } from "./files.ts";
import { commandParts, scan, type CommandPart } from "./shell.ts";
import { isDict } from "./text.ts";
import { BACKGROUND, openingOf } from "./failures.ts";
import { CHECK_KINDS, type CheckKind, type CheckResult } from "./outcomes.ts";
import type { Plugin } from "./types.ts";

/** The checks of `config.json`: each kind's patterns of the commands that
 * run it, for a project's own scripts. */
export type ChecksConfig = Partial<Record<CheckKind, readonly string[]>>;

// An option after run: npm run -s test, pnpm run --filter web test.
const RUN_OPTION = String.raw`-s|--silent|-q|--quiet|--if-present|-r|--recursive|-ws|--workspaces|(?:-w|--workspace|-F|--filter|--prefix|-C|--dir)(?:=|\s+)\S+`;
// A package manager's script: npm test, npm run test:unit, pnpm lint,
// npm run -s typecheck.
const script = (names: string) =>
  String.raw`(?:npm|pnpm|yarn|bun)\s+(?:run(?:-script)?(?:\s+(?:${RUN_OPTION}))*\s+)?(?:${names})(?::[\w:.-]+)?(?=\s|$)`;
// Where a name ends: jest is not jest-cli, --test not --test-only.
const E = String.raw`(?=\s|$)`;
// Any words between a tool and the word that names what it runs.
const ANY = String.raw`(?:\s+\S+)*?\s+`;
const CARGO = String.raw`cargo(?:\s+\+\S+)?\s+`;

/** The commands each kind runs, each tried from the start of a command,
 * the kinds in this order: a call that runs several kinds counts as the
 * first, a test before a lint, a type check and a build. */
const BASE: [CheckKind, RegExp][] = (
  [
    [
      "test",
      [
        script("test|tests|e2e"),
        String.raw`npm\s+t${E}`,
        // Node's own runner, --test among node's options, before a script.
        String.raw`node(?:\s+(?:--(?:import|require|loader|experimental-loader|env-file|conditions|test-reporter|test-reporter-destination|test-name-pattern|test-concurrency)(?:=\S+|\s+\S+)|-r\s+\S+|-\S+))*\s+--test${E}`,
        String.raw`(?:vitest|jest|mocha|ava|tap|karma|jasmine|cypress\s+run|playwright\s+test|deno\s+test|bun\s+test)${E}`,
        String.raw`(?:pytest|py\.test|tox|nox|unittest|nose2|trial)${E}`,
        String.raw`${CARGO}(?:test|nextest)${E}`,
        String.raw`go\s+test${E}`,
        String.raw`mvnw?${ANY}(?:test|verify|integration-test)${E}`,
        String.raw`gradlew?${ANY}(?:test|check|connectedCheck|\S+:test)${E}`,
        String.raw`dotnet\s+test${E}`,
        String.raw`(?:rspec|minitest|phpunit|pest|bats|ctest)${E}`,
        String.raw`(?:rake\s+(?:test|spec)|mix\s+test|swift\s+test)${E}`,
        String.raw`xcodebuild${ANY}(?:test|test-without-building)${E}`,
        String.raw`make${ANY}(?:test|tests|check)${E}`,
      ],
    ],
    [
      "lint",
      [
        script("lint|format:check|fmt:check|check:format|check:lint"),
        String.raw`(?:eslint|oxlint|stylelint|markdownlint(?:-cli2)?|biome\s+(?:check|lint|ci))${E}`,
        String.raw`prettier${ANY}(?:--check|-c|--list-different|-l)${E}`,
        String.raw`ruff\s+check${E}|ruff\s+format${ANY}--check${E}`,
        String.raw`(?:flake8|pylint|pycodestyle|pydocstyle|bandit)${E}`,
        String.raw`(?:black|isort)${ANY}--check${E}`,
        String.raw`${CARGO}clippy${E}|${CARGO}fmt${ANY}--check${E}`,
        String.raw`(?:golangci-lint|staticcheck)${E}|go\s+vet${E}|gofmt\s+-l${E}`,
        String.raw`(?:rubocop|standardrb|shellcheck|hadolint|actionlint|ktlint|swiftlint|detekt)${E}`,
        String.raw`make${ANY}lint${E}`,
      ],
    ],
    [
      "types",
      [
        script("typecheck|type-check|types|check-types|check:types|tsc"),
        String.raw`(?:tsc|tsgo|vue-tsc|svelte-check|mypy|pyright|basedpyright|dialyzer)${E}`,
        String.raw`${CARGO}check${E}`,
        String.raw`flow(?:\s+(?:check|status|full-check)${E}|\s*$|\s+-)`,
        String.raw`(?:srb\s+tc|mix\s+dialyzer)${E}`,
        String.raw`make${ANY}(?:typecheck|types)${E}`,
      ],
    ],
    [
      "build",
      [
        script("build|compile|package"),
        String.raw`(?:${CARGO}|go\s+|swift\s+|dotnet\s+)build${E}`,
        String.raw`mvnw?${ANY}(?:compile|package|install)${E}`,
        String.raw`gradlew?${ANY}(?:build|assemble\w*|\S+:assemble\w*)${E}`,
        String.raw`(?:vite|next|nuxt|astro|remix|parcel)\s+build${E}`,
        String.raw`(?:webpack|esbuild|rollup|tsup)${E}(?!\s+(?:serve|watch)${E})`,
        String.raw`(?:bazel\s+build|cmake\s+--build)${E}`,
        // make alone, or with targets that build; make clean, install or
        // help builds nothing.
        String.raw`make(?:\s+(?:-[Cf]\s*\S+|-\S+|\w+=\S*))*(?:\s+(?:all|build|compile|release|debug))*\s*$`,
        String.raw`ninja${E}(?!.*\s-[tn]${E})`,
        String.raw`xcodebuild${E}(?!.*\s-(?:list|show\w*|version|help|usage)${E})(?!\s+clean\s*$)`,
      ],
    ],
  ] as [CheckKind, string[]][]
).map(([kind, list]) => [kind, new RegExp(`^(?:${list.join("|")})`, "i")]);

/** What runs a check's tool and checks nothing: a version, its help, a list
 * of its tests, a new config, a dry run. */
const NO_RUN =
  /(?:^|\s)(?:--version|--help|-h|--init|--collect-only|--co|--listTests|--list-tests|--list|-list|--showConfig|--dry-run|--just-print)(?=\s|$|=)|^make(?:\s+\S+)*?\s+(?:-n|-q|-p|--question|--print-data-base)(?=\s|$)|^(?:tsc|tsgo)(?:\s+\S+)*?\s+-v(?=\s|$)/;

/** A loop, whose status is its last round's: a check in it is not told. It
 * is looked for in the command's code, its quoted words and here-documents
 * left out. */
const LOOP = /(?:^|[;&|\n({]|\b(?:then|do|else))\s*(?:for|while|until|select)\s/;
const QUOTED = /'[^']*'|"(?:[^"\\]|\\.)*"/g;

/** A word a check's command holds, tried before the patterns: most
 * commands hold none. Each word of BASE's patterns starts a word here, so
 * that a path or git checkout is not taken for one. */
const MAY_CHECK =
  /lint|\b(?:tests?|e2e|check(?!out)|connectedcheck|staticcheck|shellcheck|build|compile|package(?![.-])|assemble|verify|types|type-?check|tsc|tsgo|make|ninja|xcodebuild|bazel|cmake|webpack|esbuild|rollup|tsup|vitest|jest|mocha|ava\b|tap\b|karma|jasmine|cypress|pytest|py\.test|tox\b|nox\b|unittest|nose2|trial\b|nextest|rspec|minitest|phpunit|pest\b|bats\b|ctest|rake|clippy|fmt|vet\b|gofmt|prettier|ruff|flake8|pycodestyle|pydocstyle|bandit|black\b|isort|rubocop|standardrb|detekt|biome|mypy|\w*pyright|dialyzer|flow\b|srb\b|mvnw?|gradlew?|npm\s+t\b)/i;

// What runs a command for another: npx eslint, uv run pytest, python -m pytest.
const RUNNER =
  /^(?:(?:npx|bunx|pnpx)(?:\s+(?:-y|--yes|--no-install|--no))*|npm\s+exec(?:\s+--)?|(?:pnpm|yarn)\s+(?:exec|dlx)|bun\s+x|uv\s+run|uvx|poetry\s+run|pipenv\s+run|hatch\s+run|pdm\s+run|bundle\s+exec|python[\d.]*\s+-m|py\s+-m)\s+/i;
// A package manager's options before its command: pnpm -r test,
// npm --prefix web test, yarn workspace web test.
const PM_OPTIONS =
  /^((?:npm|pnpm|yarn|bun))((?:\s+(?:(?:--filter|-F|--prefix|-C|--dir|-w|--workspace|--cwd)(?:=|\s+)\S+|-r|--recursive|-s|--silent|-q|--quiet|--if-present|--parallel|--stream|-ws|--workspaces|workspace\s+\S+))+)(?=\s)/i;
// pnpm, yarn and bun run a tool by its name: pnpm vitest run.
const PM_TOOL = /^(?:pnpm|yarn|bun)(?:\s+(?:run|exec|x|dlx))?\s+/i;

/** The ways a part of a command reads, each tried: as written; its first
 * word's folder and env taken off; each runner taken off; a package
 * manager's options, or the manager itself, taken off. */
function formsOf(words: readonly string[]): string[] {
  const out = [words.join(" ")];
  let s = bare(bare(out[0]).replace(/^env(?:\s+(?:-\S+|[A-Za-z_]\w*=\S*))*\s+/, ""));
  out.push(s);
  for (let r = RUNNER.exec(s); r; r = RUNNER.exec(s)) {
    s = bare(s.slice(r[0].length));
    out.push(s);
  }
  const pm = PM_OPTIONS.exec(s);
  if (pm) out.push((s = pm[1] + s.slice(pm[0].length)));
  if (PM_TOOL.test(s)) out.push(s.replace(PM_TOOL, ""));
  // node running a tool's script by its path: node node_modules/typescript/bin/tsc.
  const script = /^node\s+\S*\/([\w.-]+?)(?:\.[cm]?js)?(?=\s|$)/.exec(s);
  if (script) out.push(script[1] + s.slice(script[0].length));
  // gradle's tasks left out: build -x test runs no test.
  return out.map((f) => (/^gradlew?\s/.test(f) ? f.replace(/\s(?:-x|--exclude-task)(?:\s+|=)\S+/g, "") : f));
}

/** A command without its folder, / or \, nor Windows' extension of a
 * program: .\gradlew.bat build is gradlew build. */
const bare = (command: string) =>
  command.replace(/^\S*[\\/]/, "").replace(/^([^\s.]+)\.(?:cmd|exe|bat|ps1)(?=\s|$)/i, "$1");

/** A shell that runs the script it is given: bash -c '…', cmd /c …,
 * powershell -Command …. The script, or null. */
function innerScript(words: readonly string[]): string | null {
  const name = (words[0] ?? "")
    .replace(/^.*[\\/]/, "")
    .replace(/\.exe$/i, "")
    .toLowerCase();
  if (/^(?:ba|z|da|k)?sh$/.test(name)) {
    const c = words.findIndex((w, j) => j > 0 && /^-\w*c\w*$/.test(w));
    return c > 0 ? (words.slice(c + 1).find((w) => w !== "--") ?? null) : null;
  }
  if (name === "cmd") {
    const c = words.findIndex((w, j) => j > 0 && /^\/[ck]$/i.test(w));
    return c > 0 ? words.slice(c + 1).join(" ") : null;
  }
  if (name === "powershell" || name === "pwsh") {
    const c = words.findIndex((w, j) => j > 0 && /^-(?:c|command)$/i.test(w));
    return c > 0 ? words.slice(c + 1).join(" ") : null;
  }
  return null;
}

/** A call's check: its kind, whether its result is the call's own status,
 * and, where a plugin can read its answer, what that answer says. */
export interface Check {
  kind: CheckKind;
  /** Whether the call's status is the check's, which a pipe after it, a
   * command after it but for &&, or running it in the background loses. */
  told: boolean;
  /** How it ended, read from its answer's text: true passed, false failed,
   * null where the text does not say. */
  read?: (text: string) => boolean | null;
}

/** What tells a call's work: whether it is a check, and whether it edits
 * the work. */
export interface WorkRules {
  /** `cwd` is where it ran, where known: a command is read once for its
   * files and its check. */
  checkOf(name: string, input: unknown, cwd?: string | null): Check | null;
  /** Whether a plugin says the call edits the work, as code in an image. */
  editsCode(name: string, input: unknown): boolean;
  /** Whether the call edits the work: a plugin says so, or a file it edits
   * is in `root`, the folder its session started in, where that is known.
   * Its paths are read from `cwd`, the folder it ran in. `files` are those
   * its arguments name, where they were read already. */
  edits(name: string, input: unknown, cwd: string | null, root: string | null, files?: readonly Touched[]): boolean;
}

/** How a check ended, from whether its call failed and its answer's text:
 * a plugin reads the opening of its tool's answer, as the store keeps it. */
export function resultOf(check: Check, failed: boolean, text: () => string, untold = false): CheckResult {
  if (!check.told || untold) return "unclear";
  if (failed) return "failed";
  const t = openingOf(text());
  if (BACKGROUND.test(t)) return "unclear";
  const read = check.read?.(t);
  return read === undefined || read === true ? "passed" : read === false ? "failed" : "unclear";
}

/** The check a shell command runs: of the parts of it that are checks, the
 * first kind in BASE's order, the config's patterns tried before the base's.
 * Its result is the call's only where each check's status is. */
export function checkOfCommand(
  command: string,
  extra: readonly [CheckKind, RegExp][] = [],
  cwd: string = UNKNOWN,
): Check | null {
  if (!extra.length && !MAY_CHECK.test(command)) return null;
  const parts = commandParts(command, cwd);
  const order = (k: CheckKind) => BASE.findIndex(([b]) => b === k);
  let kind: CheckKind | null = null,
    told = !LOOP.test(scan(command).code.replace(QUOTED, "''"));
  // A pipe's status is its last command's, unless pipefail is set.
  let pipefail = false;
  parts.forEach((part, i) => {
    if (!part.words.length) return;
    if (part.words[0] === "set" && part.words.includes("pipefail")) pipefail = true;
    const script = innerScript(part.words);
    const inner = script !== null ? checkOfCommand(script, extra, part.at) : null;
    const k = inner ? inner.kind : kindOfPart(part.words, extra);
    if (k === null) return;
    if (kind === null || order(k) < order(kind)) kind = k;
    if ((inner && !inner.told) || !reaches(parts, i, pipefail)) told = false;
  });
  return kind === null ? null : { kind, told };
}

/** Whether the status of part `i` of a command is the command's: nothing
 * after it but && and the ) that closes a group, no || before it. */
function reaches(parts: readonly CommandPart[], i: number, pipefail: boolean): boolean {
  if (parts[i].op === "||") return false;
  for (let j = i + 1; j < parts.length; j++) {
    const op = parts[j].op;
    if (op === "&") return false;
    if (!parts.slice(j).some((p) => p.words.length)) return true;
    if (op !== "&&" && op !== ")" && !(op === "|" && pipefail)) return false;
  }
  return true;
}

/** The kind of check a part of a command is, or null. */
function kindOfPart(words: readonly string[], extra: readonly [CheckKind, RegExp][]): CheckKind | null {
  const forms = formsOf(words);
  for (const [kind, re] of extra) if (forms.some((f) => re.test(f))) return kind;
  if (forms.some((f) => NO_RUN.test(f))) return null;
  for (const [kind, re] of BASE) if (forms.some((f) => re.test(f))) return kind;
  return null;
}

/** The config's checks as patterns, each checked: each kind a list of
 * patterns, each matching a command from its start. */
export function checksOf(config: ChecksConfig | undefined): [CheckKind, RegExp][] {
  const out: [CheckKind, RegExp][] = [];
  if (config === undefined) return out;
  if (!isDict(config)) throw new BuildError(`config.json: checks is ${JSON.stringify(config)}, not an object of lists`);
  for (const [kind, patterns] of Object.entries(config)) {
    if (!(CHECK_KINDS as readonly string[]).includes(kind))
      throw new BuildError(`config.json: checks has ${JSON.stringify(kind)}; its kinds are ${CHECK_KINDS.join(", ")}`);
    if (!Array.isArray(patterns) || !patterns.every((p) => typeof p === "string"))
      throw new BuildError(
        `config.json: checks.${kind} is ${JSON.stringify(patterns)}, not a list of patterns, as ["npm run check"]`,
      );
    for (const p of patterns) {
      try {
        out.push([kind as CheckKind, anchored(p)]);
      } catch (e) {
        throw new BuildError(
          `config.json: checks.${kind} has ${JSON.stringify(p)}, no pattern: ${(e as Error).message}`,
        );
      }
    }
  }
  return out;
}

const anchored = (p: string) => new RegExp(`^(?:${p})`, "i");

/** The checks of config.json in `dir`, where it has any that read: the
 * folder's config.json may be another tool's, so what does not read as
 * checks is left out, as no checks. */
export function checksIn(dir: string): ChecksConfig | undefined {
  let checks: unknown;
  try {
    ({ checks } = JSON.parse(fs.readFileSync(path.join(dir, "config.json"), "utf8")) as { checks?: unknown });
  } catch {
    return undefined;
  }
  if (!isDict(checks)) return undefined;
  const out: ChecksConfig = {};
  for (const kind of CHECK_KINDS) {
    const v = checks[kind];
    if (!Array.isArray(v)) continue;
    const patterns = v.filter((p): p is string => typeof p === "string" && compiles(p));
    if (patterns.length) out[kind] = patterns;
  }
  return Object.keys(out).length ? out : undefined;
}

const compiles = (p: string) => {
  try {
    anchored(p);
    return true;
  } catch {
    return false;
  }
};

/** Whether a file is in the work: in the folder `cwd`, where both are
 * known; a file outside it, as a scratch file or the agent's memory, is
 * not. The folder is made whole as a file's path is: /a is D:\a on
 * Windows. Where the folder is not known, any file is, but those the hosts
 * keep for themselves, as their plans and memory. */
export function inWork(file: string, cwd: string | null): boolean {
  if (!/^(?:\/|[A-Za-z]:[\\/])/.test(file)) return true;
  if (cwd === null) return !hostFolders().some((dir) => under(file, dir));
  return under(file, path.isAbsolute(cwd) ? path.resolve(cwd) : cwd);
}

const under = (file: string, folder: string) => {
  const dir = folder.replace(/[\\/]+$/, "");
  return file === dir || file.startsWith(dir + "/") || file.startsWith(dir + "\\");
};

/** The folders the hosts keep their own files in: Claude Code's, those of its
 * homes chosen included, Codex's, Copilot's and Antigravity's. */
const hostFolders = () =>
  [
    process.env.CLAUDE_CONFIG_DIR,
    ...(homesChosen() ?? []).map((h) => h.home),
    process.env.CODEX_HOME,
    process.env.COPILOT_HOME,
    ...[".claude", ".codex", ".copilot", ".gemini"].map((d) => path.join(os.homedir(), d)),
  ].flatMap((d) => (d ? [path.resolve(d)] : []));

/** The rules of the base, the plugins and the config's checks. */
export function workRules(plugins: readonly Plugin[] = [], config?: ChecksConfig): WorkRules {
  const extra = checksOf(config);
  const command = (name: string, input: unknown) =>
    shellOf(name, input) ?? (name === "shell" || name === "local_shell" ? shellOf("exec_command", input) : null);
  const editsCode = (name: string, input: unknown) => plugins.some((p) => p.editsCode?.(name, input));
  return {
    checkOf(name, input, cwd) {
      for (const p of plugins) {
        const kind = p.checkOf?.(name, input);
        if (kind != null) {
          if (!(CHECK_KINDS as readonly string[]).includes(kind))
            throw new BuildError(
              `plugin ${p.NAME}: checkOf gave ${JSON.stringify(kind)}; the kinds are ${CHECK_KINDS.join(", ")}`,
            );
          const read = p.checkPassed && ((text: string) => p.checkPassed!(name, input, text));
          return { kind, told: true, ...(read && { read }) };
        }
      }
      const c = command(name, input);
      const check = c === null ? null : checkOfCommand(c, extra, cwd ?? UNKNOWN);
      if (!check || !isDict(input)) return check;
      // A command run in the background answers before it ends: Claude
      // Code's run_in_background, Copilot's async mode or detached shell.
      if (input.run_in_background === true || input.mode === "async" || input.detach === true) check.told = false;
      return check;
    },
    editsCode,
    edits(name, input, cwd, root, files) {
      if (editsCode(name, input)) return true;
      return (files ?? touchesOf(name, input, cwd)).some((t) => t.touch === "edit" && inWork(t.path, root));
    },
  };
}

/** A short key of a call's whole arguments: two calls with the same key
 * were given the same. */
export const argsKey = (given: unknown) =>
  createHash("sha1")
    .update(JSON.stringify(given) ?? "")
    .digest("base64");
