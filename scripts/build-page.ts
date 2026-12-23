// Builds the page's template, dist/template.html, from page/: the shell,
// index.html, with style.css in its <style> and the modules bundled into one
// inline module from main.ts. One module, for the page's policy allows one
// script by its hash, and an export clones the page it runs in. The browser
// runtimes and the live page (live/) are built beside it.
//   npm run build:page          the template
//   npm run watch:page          the template and dist/dev/timeline.html, a
//                               page of the test fixture, on each change
import esbuild from "esbuild";
import fs from "node:fs";
import path from "node:path";
import { gzipSync } from "node:zlib";
import { fileURLToPath } from "node:url";
import { pagePolicy } from "../lib/build.ts";

const ROOT = path.resolve(import.meta.dirname, "..");
const PAGE = path.join(ROOT, "page");
const BROWSER = path.join(ROOT, "browser");
const LIVE = path.join(ROOT, "live");
export const TEMPLATE = path.join(ROOT, "dist", "template.html");
const DEV = path.join(ROOT, "dist", "dev");

/** A source file's text, its lines ended as on Linux: a Windows checkout
 * ends them in CRLF, and the page would differ by a byte a line. */
const source = (file: string) => fs.readFileSync(file, "utf8").replace(/\r\n/g, "\n");

/** page/style.css minified, as the template and the viewer's shell carry it:
 * its comments and spaces are no part of what the page shows. */
const style = () =>
  esbuild.transformSync(source(path.join(PAGE, "style.css")), { loader: "css", minify: true, charset: "utf8" }).code;

/** Packages admitted to all browser bundles: their notices and audit share
 * this list, and every build layer rejects an unlisted package. */
export const BUNDLED = ["preact", "@preact/signals", "@preact/signals-core", "zod", "liqe", "nearley"];

/** The scripts' opening notice, grouped by the packages' licence texts. */
function notice(names: readonly string[] = BUNDLED): string {
  const copyright = /^Copyright .*$/gm;
  const read = names.map((name) => {
    // A package's licence, named LICENSE, or LICENSE.txt as nearley's.
    const dir = path.join(ROOT, "node_modules", name),
      file = ["LICENSE", "LICENSE.txt"].map((f) => path.join(dir, f)).find((f) => fs.existsSync(f)) ?? "LICENSE";
    const text = source(file);
    return { name, lines: text.match(copyright) ?? [], terms: text.replace(copyright, "").replace(/\n{3,}/g, "\n\n") };
  });
  if (read.some((l) => !l.lines.length)) throw new Error("each bundled package's LICENSE is to name its copyright");
  const groups = new Map<string, typeof read>();
  for (const item of read) groups.set(item.terms, [...(groups.get(item.terms) ?? []), item]);
  const text = [
    "Licences carried with CAT's browser bundles.",
    ...[...groups].flatMap(([terms, items]) => [
      "",
      ...items.flatMap((item) => item.lines.map((line) => `${item.name}: ${line}`)),
      "",
      ...terms.trim().split("\n"),
    ]),
  ];
  if (text.some((line) => line.includes("*/"))) throw new Error("a bundled package's licence cannot hold */");
  return "/*!\n" + text.map((line) => (line ? " * " + line : " *")).join("\n") + "\n */";
}

/** The packages a build bundled, by name, from its metafile. */
function bundled(result: esbuild.BuildResult): Set<string> {
  return new Set(
    Object.keys(result.metafile!.inputs).flatMap((file) => {
      const name = /(?:^|\/)node_modules\/((?:@[^/]+\/)?[^/]+)\/(?:(?!node_modules\/).)*$/.exec(file)?.[1];
      return name ? [name] : [];
    }),
  );
}

// The surfaces' JSX is compiled as page/tsconfig.json says, which esbuild
// reads: Preact's automatic runtime, bundled with the rest.
function checked(result: esbuild.BuildResult): esbuild.BuildResult {
  const unknown = [...bundled(result)].filter((name) => !BUNDLED.includes(name));
  if (unknown.length)
    throw new Error(`Unregistered bundled packages: ${unknown.join(", ")}; update BUNDLED, its notice and audit first`);
  return result;
}

const options: esbuild.BuildOptions = {
  absWorkingDir: ROOT,
  bundle: true,
  format: "esm",
  platform: "browser",
  target: "esnext",
  charset: "utf8",
  minify: true,
  treeShaking: true,
  write: false,
  metafile: true,
  logLevel: "warning",
  // liqe's errors extend ts-error's, whose code esbuild warns of: the
  // bundles take page/ts-error.ts in its place.
  alias: { "ts-error": "./page/ts-error.ts" },
};

/** The template: the shell with the style and the script put in. */
function template(script: string): string {
  const shell = source(path.join(PAGE, "index.html"));
  const css = style();
  const once = (text: string, part: string) => text.split(part).length === 2;
  if (!once(shell, "<style></style>")) throw new Error("page/index.html is to hold one empty <style></style>");
  if (!once(shell, '<script type="module"></script>'))
    throw new Error('page/index.html is to hold one empty <script type="module"></script>');
  if (/<\/style/i.test(css)) throw new Error("page/style.css cannot hold </style");
  // What would end the script, or start a comment the parser reads across it.
  if (/<\/script|<!--/i.test(script)) throw new Error("the page's script cannot hold </script or <!--");
  const page = shell
    .replace("<style></style>", () => `<style>\n${css}</style>`)
    .replace('<script type="module"></script>', () => `<script type="module">\n${script}</script>`);
  for (const part of ["/*POLICY*/", "/*DATA*/"])
    if (!once(page, part)) throw new Error(`the page is to hold ${part} once, in page/index.html`);
  return page;
}

function write(result: esbuild.BuildResult): string {
  checked(result);
  const page = template(result.outputFiles![0].text);
  fs.mkdirSync(path.dirname(TEMPLATE), { recursive: true });
  fs.writeFileSync(TEMPLATE, page);
  return page;
}

/** Bundles the page's modules, from entry.ts, `after` added, into one
 * statically scoped instance: the core, with its metafile. */
export const coreBuild = (after = "", minify = true) =>
  esbuild.build({
    ...options,
    minify,
    format: "iife",
    globalName: "CATCore",
    stdin: { contents: `export * from "./entry.ts";\n${after}`, resolveDir: PAGE, sourcefile: "core.ts", loader: "ts" },
  });

/** The core as the viewer's module holds it, and the files it is built from. */
async function core(after = "", minify = true): Promise<{ source: string; files: string[] }> {
  const result = checked(await coreBuild(after, minify));
  return {
    source: `export function createCore(catEnvironment) {\n${result.outputFiles![0].text}\nreturn CATCore;\n}`,
    files: [
      ...Object.keys(result.metafile!.inputs)
        .filter((file) => !file.includes("node_modules") && fs.existsSync(path.resolve(ROOT, file)))
        .map((file) => path.resolve(ROOT, file)),
      path.join(PAGE, "index.html"),
      path.join(PAGE, "style.css"),
      path.join(ROOT, "lib/data.ts"),
      ...fs.readdirSync(BROWSER, { recursive: true, encoding: "utf8" }).map((file) => path.join(BROWSER, file)),
    ],
  };
}

function generated(after = "", minify = true): esbuild.Plugin {
  return {
    name: "cat-viewer",
    setup(build) {
      build.onResolve({ filter: /^cat:/ }, (args) => ({ path: args.path, namespace: "cat" }));
      build.onLoad({ filter: /^cat:core$/, namespace: "cat" }, async () => {
        const built = await core(after, minify);
        return { contents: built.source, loader: "js", watchFiles: built.files };
      });
      build.onLoad({ filter: /^cat:shell$/, namespace: "cat" }, () => {
        const html = source(path.join(PAGE, "index.html"));
        const shell = /<body>([\s\S]*?)<script type="text\/plain"/.exec(html)?.[1];
        if (!shell || /<script\b/i.test(shell)) throw new Error("the viewer shell must be static markup");
        return {
          contents: `export const shell=${JSON.stringify(shell)}; export const style=${JSON.stringify(style())};`,
          loader: "js",
        };
      });
      build.onLoad({ filter: /^cat:template$/, namespace: "cat" }, () => {
        const text = fs.readFileSync(TEMPLATE, "utf8");
        return {
          // In base64: as a string of the script, seven-bit text would be
          // escaped. What an embed exports shares with no service: its host
          // has not chosen one.
          contents: `export const packedTemplate=${JSON.stringify(gzipSync(text, { level: 9 }).toString("base64"))}; export const policy=${JSON.stringify(pagePolicy(text, false))};`,
          loader: "js",
        };
      });
    },
  };
}

function standalone(after = "", minify = true): esbuild.BuildOptions {
  return {
    ...options,
    minify,
    entryPoints: [path.join(BROWSER, "standalone.ts")],
    plugins: [generated(after, minify)],
    banner: { js: notice() },
  };
}

/** Browser runtime JS is bundled; tsc emits its declarations only. */
async function browserAssets(): Promise<void> {
  for (const [entry, output] of [
    ["data.ts", "browser/data.js"],
    ["index.ts", "viewer.js"],
    ["share.ts", "browser/share.js"],
    ["follow.ts", "follow.js"],
  ]) {
    const result = checked(
      await esbuild.build({
        ...options,
        entryPoints: [path.join(BROWSER, entry)],
        plugins: [
          generated(),
          {
            name: "private-validator",
            setup(build) {
              if (entry === "index.ts")
                build.onResolve({ filter: /^\.\/data\.ts$/ }, () => ({ path: "./browser/data.js", external: true }));
              // The timeline that follows loads the viewer beside it.
              if (entry === "follow.ts")
                build.onResolve({ filter: /^\.\/index\.ts$/ }, () => ({ path: "./viewer.js", external: true }));
            },
          },
          {
            // Zod's messages in English only: its other locales would be
            // two thirds of the validator.
            name: "zod-english",
            setup(build) {
              build.onResolve({ filter: /^\.\.\/locales\/index\.js$/ }, (args) =>
                /[\\/]zod[\\/]v4[\\/](?:classic|core)[\\/]/.test(args.importer)
                  ? { path: path.resolve(path.dirname(args.importer), "../locales/en.js"), namespace: "zod-english" }
                  : undefined,
              );
              build.onLoad({ filter: /.*/, namespace: "zod-english" }, (args) => ({
                contents: `export { default as en } from ${JSON.stringify(args.path)};`,
                resolveDir: path.dirname(args.path),
              }));
            },
          },
        ],
        // Zod's global configuration lives in this validator bundle only.
        // Its interpreter never probes eval or changes the host's Zod settings.
        ...(entry === "data.ts"
          ? { minify: true, treeShaking: true, define: { globalThis: "catValidatorGlobals" } }
          : {}),
        banner: {
          // share.ts bundles no package.
          js:
            (entry === "share.ts" || entry === "follow.ts" ? "" : notice()) +
            (entry === "data.ts" ? "\nconst catValidatorGlobals = { __zod_globalConfig: { jitless: true } };" : ""),
        },
      }),
    );
    const file = path.join(ROOT, "dist", output);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, result.outputFiles![0].text);
  }
}

/** The live page's script, with its metafile: a bundle of its own, which
 * holds nothing of the timeline's page. */
export const liveBuild = () => esbuild.build({ ...options, entryPoints: [path.join(LIVE, "main.tsx")] });

/** Writes the live page's script and style, which its server serves. */
async function livePage(): Promise<void> {
  const result = checked(await liveBuild());
  const css = esbuild.transformSync(source(path.join(LIVE, "style.css")), {
    loader: "css",
    minify: true,
    charset: "utf8",
  }).code;
  // Its notice names what it bundles alone.
  const names = BUNDLED.filter((name) => bundled(result).has(name));
  fs.writeFileSync(path.join(ROOT, "dist", "live.js"), `${notice(names)}\n${result.outputFiles![0].text}`);
  fs.writeFileSync(path.join(ROOT, "dist", "live.css"), css);
}

/** Writes the offline page, every importable browser runtime and the live
 * page. */
export async function buildPage(): Promise<void> {
  write(await esbuild.build(standalone()));
  await browserAssets();
  await livePage();
}

/** A probe runs its private module inside the same instance as the page. */
export async function probeTemplate(after: string, minify = true): Promise<string> {
  const result = await esbuild.build(standalone(after, minify));
  return template(checked(result).outputFiles![0].text);
}

/** Rebuilds all browser outputs and the fixture page on source changes. */
async function watch(): Promise<void> {
  const { writePage } = await import("../lib/build.ts");
  const data = JSON.parse(
    fs.readFileSync(path.join(ROOT, "test", "fixture", "expected", "forges", "data.json"), "utf8"),
  ) as { built: string };
  data.built = new Date().toISOString();
  const blob = JSON.stringify(data);
  const context = await esbuild.context({
    ...standalone(),
    plugins: [
      generated(),
      {
        name: "page",
        setup(build) {
          // The shell and the style are no module's imports: they are
          // watched as the entry's.
          build.onLoad({ filter: /[\\/]browser[\\/]standalone\.ts$/ }, (args) => ({
            contents: fs.readFileSync(args.path, "utf8"),
            loader: "ts",
            watchFiles: [
              path.join(PAGE, "index.html"),
              path.join(PAGE, "style.css"),
              path.join(ROOT, "lib/now.ts"),
              ...fs.readdirSync(LIVE).map((file) => path.join(LIVE, file)),
            ],
          }));
          build.onEnd(async (result) => {
            if (result.errors.length) return;
            try {
              write(result);
              await browserAssets();
              await livePage();
              writePage(DEV, blob);
            } catch (e) {
              console.error((e as Error).message);
            }
          });
        },
      },
    ],
  });
  await context.watch();
  console.log("watching page/, browser/, live/ and the data contract; reload after each change");
}

// Run as a script, not imported by the page tests' setup.
if (process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url))) {
  if (process.argv.includes("--watch")) await watch();
  else await buildPage();
}
