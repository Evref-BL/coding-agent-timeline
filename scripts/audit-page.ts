// Audits the packages bundled into the page, which every page and export
// ships. They are devDependencies, which `npm audit --omit=dev` leaves out,
// and the other devDependencies are tools that never reach a page: this
// reads npm's whole audit and fails on the bundled packages only.
//   npm run audit:page
import { spawnSync } from "node:child_process";
import { BUNDLED } from "./build-page.ts";

interface Vulnerability {
  severity: string;
  range: string;
  via: (string | { title: string; url: string; severity: string })[];
}
interface Audit {
  vulnerabilities?: Record<string, Vulnerability>;
  error?: { summary?: string };
}

// npm audit exits 1 when it finds anything, in any package: its JSON says what.
const run = spawnSync(process.platform === "win32" ? "npm.cmd" : "npm", ["audit", "--json"], {
  encoding: "utf8",
  shell: process.platform === "win32",
});
let audit: Audit;
try {
  audit = JSON.parse(run.stdout) as Audit;
} catch {
  console.error(`npm audit gave no report:\n${run.stderr}`);
  process.exit(1);
}
if (audit.error) {
  console.error(`npm audit failed: ${audit.error.summary ?? JSON.stringify(audit.error)}`);
  process.exit(1);
}
const found = BUNDLED.flatMap((name) => {
  const v = audit.vulnerabilities?.[name];
  return v ? [[name, v] as const] : [];
});
for (const [name, v] of found) {
  console.error(`${name} ${v.range}: ${v.severity}`);
  for (const via of v.via) console.error(typeof via === "string" ? `  through ${via}` : `  ${via.title} ${via.url}`);
}
if (found.length) process.exit(1);
console.log(`no known vulnerability in the packages the page bundles: ${BUNDLED.join(", ")}`);
