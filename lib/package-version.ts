import fs from "node:fs";
import path from "node:path";

/** This package's version, from its package.json. */
export function packageVersion(): string {
  for (let dir = import.meta.dirname; ; dir = path.dirname(dir)) {
    try {
      const p = JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8")) as {
        name?: string;
        version?: string;
      };
      if (p.name === "@evref-bl/coding-agent-timeline" && p.version) return p.version;
    } catch {
      // Not here: look above.
    }
    if (path.dirname(dir) === dir) return "0.0.0";
  }
}
