// Writes docs/data.schema.json, the JSON Schema of the timeline's data, from
// the contract in lib/data.ts, and docs/records.schema.json, that of a line
// of a records file, from lib/record-format.ts. Tests check that both files
// are current.
//   npm run schema
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { pageData } from "../lib/data.ts";
import { VERSION } from "../lib/data-rules.ts";
import { CONTRACT, recordsLine } from "../lib/record-format.ts";

export const SCHEMA = fileURLToPath(new URL("../docs/data.schema.json", import.meta.url));
export const RECORDS_SCHEMA = fileURLToPath(new URL("../docs/records.schema.json", import.meta.url));

/** The schema of the timeline's data, as its file holds it. */
export const schemaText = () => textOf(pageData, `coding-agent-timeline's data, v${VERSION}`);
/** The schema of a line of a records file, as its file holds it. */
export const recordsSchemaText = () =>
  textOf(recordsLine, `a line of a coding-agent-timeline records file, ${CONTRACT}`);

/** A contract's JSON Schema: what a reader of the data accepts, so that
 * fields it does not name are let through. An integer's bounds are left out
 * where they are only JavaScript's safe integers'. */
function textOf(contract: z.ZodType, title: string): string {
  const { $schema, ...schema } = z.toJSONSchema(contract, { io: "input" });
  const safe = (k: string, v: unknown) =>
    (k === "minimum" && v === Number.MIN_SAFE_INTEGER) || (k === "maximum" && v === Number.MAX_SAFE_INTEGER);
  return (
    JSON.stringify(
      { $schema, title, ...schema },
      (_, v: unknown) =>
        v && typeof v === "object" && !Array.isArray(v)
          ? Object.fromEntries(Object.entries(v).filter(([k, x]) => !safe(k, x)))
          : v,
      2,
    ) + "\n"
  );
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  for (const [file, text] of [
    [SCHEMA, schemaText()],
    [RECORDS_SCHEMA, recordsSchemaText()],
  ] as const) {
    fs.writeFileSync(file, text);
    process.stderr.write(`wrote ${path.relative(process.cwd(), file)}\n`);
  }
}
