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
  const page = template(result.outputFiles![0].text);
  fs.mkdirSync(path.dirname(TEMPLATE), { recursive: true });
  fs.writeFileSync(TEMPLATE, page);
  return page;
}

/** Writes dist/template.html. */
export async function buildPage(): Promise<void> {
  write(await esbuild.build(options));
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
