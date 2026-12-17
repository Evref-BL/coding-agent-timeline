/** Builds the service's page into dist/. Wrangler builds the service itself. */
import fs from "node:fs";
import { build } from "esbuild";

process.chdir(import.meta.dirname);
fs.rmSync("dist", { recursive: true, force: true });
fs.mkdirSync("dist");
for (const file of ["index.html", "style.css", "_headers"]) fs.copyFileSync(`site/${file}`, `dist/${file}`);
// The viewer carries its packages' licences, which stay with it.
await build({
  absWorkingDir: import.meta.dirname,
  entryPoints: ["site/main.ts"],
  outdir: "dist",
  bundle: true,
  minify: true,
  format: "esm",
  target: "es2023",
});
