// Writes docs/data.schema.json, the JSON Schema of the timeline's data, from
// the contract in lib/data.ts. A test checks that the file is current.
//   npm run schema
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { pageData } from "../lib/data.ts";
import { VERSION } from "../lib/data-rules.ts";

export const SCHEMA = fileURLToPath(new URL("../docs/data.schema.json", import.meta.url));

/** The schema, as the file holds it: what a reader of the data accepts, so
 * that fields it does not name are let through. An integer's bounds are left
 * out where they are only JavaScript's safe integers'. */
export function schemaText(): string {
  const { $schema, ...schema } = z.toJSONSchema(pageData, { io: "input" });
  const safe = (k: string, v: unknown) =>
    (k === "minimum" && v === Number.MIN_SAFE_INTEGER) || (k === "maximum" && v === Number.MAX_SAFE_INTEGER);
  return (
    JSON.stringify(
      { $schema, title: `coding-agent-timeline's data, v${VERSION}`, ...schema },
      (_, v: unknown) =>
        v && typeof v === "object" && !Array.isArray(v)
          ? Object.fromEntries(Object.entries(v).filter(([k, x]) => !safe(k, x)))
          : v,
      2,
    ) + "\n"
  );
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  fs.writeFileSync(SCHEMA, schemaText());
  process.stderr.write(`wrote ${path.relative(process.cwd(), SCHEMA)}\n`);
}
