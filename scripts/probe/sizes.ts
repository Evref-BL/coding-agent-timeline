// What the page's script is made of: the bytes each module takes in the
// minified core bundle, as scripts/build-page.ts builds it, the largest first,
// and the total. To find what grew the viewer before raising its budget in
// scripts/check-package.ts. Run from the package's folder:
//
//   node --experimental-strip-types scripts/probe/sizes.ts [N] [PATTERN]
//
// N rows (default 20); PATTERN, a regular expression, lists the modules whose
// path it matches instead.
import esbuild from "esbuild";

const [n = "20", pattern] = process.argv.slice(2);
const result = await esbuild.build({
  absWorkingDir: process.cwd(),
  bundle: true,
  format: "iife",
  globalName: "CATCore",
  platform: "browser",
  target: "esnext",
  charset: "utf8",
  minify: true,
  treeShaking: true,
  write: false,
  metafile: true,
  logLevel: "silent",
  alias: { "ts-error": "./page/ts-error.ts" },
  stdin: { contents: `export * from "./entry.ts";\n`, resolveDir: "page", sourcefile: "core.ts", loader: "ts" },
});
const out = Object.values(result.metafile.outputs)[0];
const rows = Object.entries(out.inputs)
  .map(([file, { bytesInOutput }]) => [bytesInOutput, file] as const)
  .sort((a, b) => b[0] - a[0]);
const shown = pattern ? rows.filter(([, file]) => new RegExp(pattern).test(file)) : rows.slice(0, Number(n));
for (const [bytes, file] of shown) console.log(`${String(bytes).padStart(7)}  ${file}`);
console.log(`${String(out.bytes).padStart(7)}  total`);
