// Builds the page's template, dist/template.html, from page/: the shell,
// index.html, with style.css in its <style> and the modules bundled into one
// inline module from main.ts. One module, for the page's policy allows one
// script by its hash, and an export clones the page it runs in.
//   npm run build:page          the template
//   npm run watch:page          the template and dist/dev/timeline.html, a
//                               page of the test fixture, on each change
import esbuild from "esbuild";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(import.meta.dirname, "..");
const PAGE = path.join(ROOT, "page");
const ENTRY = path.join(PAGE, "main.ts");
export const TEMPLATE = path.join(ROOT, "dist", "template.html");
const DEV = path.join(ROOT, "dist", "dev");

/** The packages bundled into the page, which every page and export ships:
 * the script opens with their licences, and `npm run audit:page` audits
 * them. The build fails when what it bundles is not this list. */
export const BUNDLED = ["preact", "@preact/signals", "@preact/signals-core"];

/** The script's opening comment: each bundled package's copyright, and the
 * licence they share, from their LICENSE files. */
function notice(): string {
  const copyright = /^Copyright .*$/gm;
  const read = BUNDLED.map((name) => {
    const text = fs.readFileSync(path.join(ROOT, "node_modules", name, "LICENSE"), "utf8").replace(/\r\n/g, "\n");
    return { name, lines: text.match(copyright) ?? [], terms: text.replace(copyright, "").replace(/\n{3,}/g, "\n\n") };
  });
  if (read.some((l) => !l.lines.length)) throw new Error("each bundled package's LICENSE is to name its copyright");
  if (new Set(read.map((l) => l.terms)).size !== 1)
    throw new Error("the bundled packages' licences differ: scripts/build-page.ts is to write each in the notice");
  const text = [
    "The page bundles these packages, under the licence below.",
    ...read.flatMap((l) => l.lines.map((line) => `${l.name}: ${line}`)),
    "",
    ...read[0].terms.trim().split("\n"),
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
const options: esbuild.BuildOptions = {
  absWorkingDir: ROOT,
  entryPoints: [ENTRY],
  bundle: true,
  format: "esm",
  platform: "browser",
  target: "esnext",
  charset: "utf8",
  minify: false,
  treeShaking: false,
  write: false,
  metafile: true,
  logLevel: "warning",
};

/** The template: the shell with the style and the script put in. */
function template(script: string): string {
  const shell = fs.readFileSync(path.join(PAGE, "index.html"), "utf8");
  const style = fs.readFileSync(path.join(PAGE, "style.css"), "utf8");
  const once = (text: string, part: string) => text.split(part).length === 2;
  if (!once(shell, "<style></style>")) throw new Error("page/index.html is to hold one empty <style></style>");
  if (!once(shell, '<script type="module"></script>'))
    throw new Error('page/index.html is to hold one empty <script type="module"></script>');
  if (/<\/style/i.test(style)) throw new Error("page/style.css cannot hold </style");
  // What would end the script, or start a comment the parser reads across it.
  if (/<\/script|<!--/i.test(script)) throw new Error("the page's script cannot hold </script or <!--");
  const page = shell
    .replace("<style></style>", () => `<style>\n${style}</style>`)
    .replace('<script type="module"></script>', () => `<script type="module">\n${script}</script>`);
  for (const part of ["/*POLICY*/", "/*DATA*/"])
    if (!once(page, part)) throw new Error(`the page is to hold ${part} once, in page/index.html`);
  return page;
}

function write(result: esbuild.BuildResult): string {
  const got = bundled(result);
  if (got.size !== BUNDLED.length || BUNDLED.some((name) => !got.has(name)))
    throw new Error(
      `the page bundles ${[...got].join(", ") || "no package"}, and BUNDLED in scripts/build-page.ts names ${BUNDLED.join(", ")}`,
    );
  const page = template(result.outputFiles![0].text);
  fs.mkdirSync(path.dirname(TEMPLATE), { recursive: true });
  fs.writeFileSync(TEMPLATE, page);
  return page;
}

/** Writes dist/template.html. */
export async function buildPage(): Promise<void> {
  write(await esbuild.build({ ...options, banner: { js: notice() } }));
}

/** A template for a script that reads the page's own values, as
 * `npm run docs:parts` reads its layout: its module runs `after` once the
 * page's modules have run. `after` is a module of page/, which imports
 * them by `./`. It is answered, never written: the template the package
 * ships holds no such module. */
export async function probeTemplate(after: string): Promise<string> {
  const { entryPoints: _, ...rest } = options;
  const result = await esbuild.build({
    ...rest,
    stdin: { contents: `import "./main.ts";\n${after}`, resolveDir: PAGE, sourcefile: "probe.ts", loader: "ts" },
  });
  return template(result.outputFiles![0].text);
}

/** Rebuilds the template on each change to page/, and writes a page of the
 * fixture with it, to open in a browser and reload. */
async function watch(): Promise<void> {
  const { writePage } = await import("../lib/build.ts");
  const data = JSON.parse(
    fs.readFileSync(path.join(ROOT, "test", "fixture", "expected", "forges", "data.json"), "utf8"),
  ) as { built: string };
  data.built = new Date().toISOString();
  const blob = JSON.stringify(data);
  const context = await esbuild.context({
    ...options,
    banner: { js: notice() },
    plugins: [
      {
        name: "page",
        setup(build) {
          // The shell and the style are no module's imports: they are
          // watched as the entry's.
          build.onLoad({ filter: /[\\/]page[\\/]main\.ts$/ }, (args) => ({
            contents: fs.readFileSync(args.path, "utf8"),
            loader: "ts",
            watchFiles: [path.join(PAGE, "index.html"), path.join(PAGE, "style.css")],
          }));
          build.onEnd((result) => {
            if (result.errors.length) return;
            try {
              write(result);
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
  console.log("watching page/; reload the page after each change");
}

// Run as a script, not imported by the page tests' setup.
if (process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url))) {
  if (process.argv.includes("--watch")) await watch();
  else await buildPage();
}
