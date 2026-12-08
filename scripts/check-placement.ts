// Checks how prs places work against pull requests whose sessions are
// known: of the sessions it places on them, how many worked there
// (precision), and of those that did, how many it places (recall).
//   npm run check:placement -- LABELS.json
//
// The labels name this machine's sessions, so they stay on it, with the
// timeline's own data. Each pull request lists every session that worked on
// it, as prs refers to them; a pull request lists none where no session did:
//   {"prs": [{"pr": "owner/name#12", "sessions": ["claude:…"], "why": "…"}]}
import fs from "node:fs";
import { isMissing } from "../lib/access.ts";
import { prPlacements } from "../lib/work.ts";

interface Label {
  pr: string;
  sessions: string[];
  why?: string;
}

const file = process.argv[2];
if (!file) {
  console.error("Name the labels' file: npm run check:placement -- LABELS.json");
  process.exit(2);
}
const read = (JSON.parse(fs.readFileSync(file, "utf8")) as { prs?: unknown }).prs;
const isLabel = (l: unknown): l is Label =>
  typeof (l as Label)?.pr === "string" &&
  Array.isArray((l as Label).sessions) &&
  (l as Label).sessions.every((s) => typeof s === "string");
if (!Array.isArray(read) || !read.every(isLabel)) {
  console.error(`${file} has no "prs" list of {"pr": "owner/name#12", "sessions": ["claude:…"]}`);
  process.exit(2);
}
const labels = read;
const found = prPlacements({ all: true });
if (isMissing(found)) {
  console.error(JSON.stringify(found));
  process.exit(1);
}
const byPr = new Map(found.map((p) => [p.pr.toLowerCase(), p.sessions]));

let right = 0,
  wrong = 0,
  missed = 0,
  wrongWeak = 0,
  rightWeak = 0;
for (const label of labels) {
  const placed = byPr.get(label.pr.toLowerCase()) ?? [];
  const known = new Set(label.sessions);
  const bad = placed.filter((s) => !known.has(s.ref));
  const lost = label.sessions.filter((s) => !placed.some((p) => p.ref === s));
  right += placed.length - bad.length;
  wrong += bad.length;
  missed += lost.length;
  wrongWeak += bad.filter((s) => s.weak).length;
  rightWeak += placed.filter((s) => s.weak && known.has(s.ref)).length;
  for (const s of bad) console.log(`${label.pr}: placed ${s.ref}${s.weak ? " (weak)" : ""}, which did not work on it`);
  for (const s of lost) console.log(`${label.pr}: missed ${s}`);
}
const ratio = (n: number, d: number) => (d ? (n / d).toFixed(3) : "—");
console.log(
  `${labels.length} pull requests: precision ${ratio(right, right + wrong)}, recall ${ratio(right, right + missed)}; ` +
    `${right} sessions placed right, ${wrong} wrong (${wrongWeak} marked weak), ${missed} missed; ` +
    `${rightWeak} placed right were marked weak`,
);
