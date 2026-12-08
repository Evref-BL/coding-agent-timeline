// A report's evidence: what this machine runs, and what the tools that ran
// in the session say of it, as the report's own facts and the sections each
// tool gives.
import os from "node:os";
import type { PluginData as OutPlugin, Section } from "../data.ts";
import { BuildError } from "../errors.ts";
import { READERS } from "../hosts/index.ts";
import { log } from "../log.ts";
import { isDict } from "../text.ts";
import type { Dict } from "../text.ts";
import type { Plugin } from "../types.ts";
import type { Placed } from "./sessions.ts";

/** Evidence: the tool that gives it, and its sections. */
export interface Evidence {
  source: string;
  sections: Section[];
}

/** What an evidence function is called with: the session's folder and range,
 * in seconds since the epoch, and the resources its calls used,
 * {plugin: {kind: [name]}}. */
export interface EvidenceRange {
  cwd: string;
  start: number;
  end: number;
  resources: Record<string, Record<string, string[]>>;
}

/** Evidence as given: what checkEvidence takes, or a function answering it,
 * or a list of them. */
export type EvidenceGiven = object | ((range: EvidenceRange) => unknown) | null | undefined | EvidenceGiven[];

/**
 * Evidence, as {source, sections}: the name of the tool that gives it, and
 * sections, each a title with facts, [label, value] strings, or a log's text.
 * A list of them is taken, sections with or without a source, and numbers
 * and booleans as facts, which become strings.
 */
export function checkEvidence(given: unknown): Evidence[] {
  const str = (x: unknown): x is string => typeof x === "string";
  const scalar = (x: unknown) => str(x) || typeof x === "number" || typeof x === "boolean";
  const section = (x: unknown): x is Dict =>
    isDict(x) &&
    str(x.title) &&
    ("facts" in x
      ? Array.isArray(x.facts) &&
        x.facts.every((f) => Array.isArray(f) && f.length === 2 && f.every(scalar)) &&
        !("text" in x)
      : str(x.text));
  const plain = (x: Dict): Section => ({
    ...(str(x.source) && { source: x.source }),
    title: x.title as string,
    ...(x.facts
      ? { facts: (x.facts as unknown[][]).map((f) => f.map(String) as [string, string]) }
      : { text: x.text as string }),
  });
  const out: Evidence[] = [];
  const take = (x: unknown): unknown => {
    if (Array.isArray(x)) return x.forEach(take);
    if (
      isDict(x) &&
      (x.source === undefined || str(x.source)) &&
      Array.isArray(x.sections) &&
      x.sections.every(section)
    ) {
      return out.push({
        source: (x.source ?? "") as string,
        sections: [...(section(x) ? [x] : []), ...x.sections].map(plain),
      });
    }
    if (section(x)) return out.push({ source: str(x.source) ? x.source : "", sections: [plain(x)] });
    throw new BuildError(
      "evidence is to be {source, sections}, each section {title, facts: [[label, value]]} or {title, text}",
    );
  };
  take(given);
  return out;
}

/** What `f` answers, or `otherwise` if it throws. */
const attempt = <T>(f: () => T, otherwise: T): T => {
  try {
    return f();
  } catch {
    return otherwise;
  }
};

/** The evidence given, as a list, without the nothing a caller may pass. */
export const evidenceItems = (given: EvidenceGiven) =>
  ([given] as unknown[]).flat(Infinity).filter((x): x is object | ((range: EvidenceRange) => unknown) => x != null);

/** The evidence given, the functions among it called with the session's
 * range. A function that throws or answers what is not evidence leaves why
 * in the report, under its source when it named one, and says so. */
async function gather(given: EvidenceGiven, range: EvidenceRange): Promise<Evidence[]> {
  const out: Evidence[] = [];
  for (const item of evidenceItems(given)) {
    if (typeof item !== "function") {
      out.push(...checkEvidence(item));
      continue;
    }
    let raw: unknown, answer: Evidence[];
    try {
      raw = await (item as (range: EvidenceRange) => unknown)(range);
      answer = checkEvidence(raw ?? []);
    } catch (e) {
      const source = attempt(() => (isDict(raw) && typeof raw.source === "string" ? raw.source : ""), "");
      const why = attempt(() => String((e as Error | null)?.message ?? e).split("\n")[0], "it threw what says nothing");
      log(`evidence not read${source ? " from " + source : ""}: ${why}`);
      answer = [{ source, sections: [{ title: "Evidence", facts: [["Not read", why]] }] }];
    }
    out.push(...answer);
  }
  return out;
}

/** The evidence of a report's session: this machine's facts, then what the
 * tools that ran in it say, each section under its tool's name. */
export async function reportEvidence(
  placed: Placed,
  plugins: Plugin[],
  outPlugins: Record<string, OutPlugin>,
  given: EvidenceGiven,
): Promise<Section[]> {
  const { win } = placed;
  const v = placed.info(placed.sids[0]);
  const evidence: Section[] = [
    {
      title: "This machine",
      facts: [
        ["System", `${os.platform()} ${os.release()}`],
        ["Processor", os.arch()],
        ["Agent", `${READERS[v.host].label}${v.version ? " " + v.version : ""}${v.client ? ` (${v.client})` : ""}`],
      ],
    },
  ];
  // The resources the session's calls used, by plugin and kind, by name.
  const resources = Object.fromEntries(
    plugins.map((p) => [
      p.NAME,
      Object.fromEntries(outPlugins[p.NAME].resources.map((t) => [t.key, t.items.map((it) => it.n)])),
    ]),
  );
  const range: EvidenceRange = {
    cwd: v.cwd ?? "",
    start: win ? Math.max(win[0], v.start) : v.start,
    end: win ? Math.min(win[1], v.end) : v.end,
    resources,
  };
  for (const { source, sections } of await gather(given, range)) {
    evidence.push(...sections.map((x) => (source && !x.source ? { source, ...x } : x)));
    log(`evidence${source ? " from " + source : ""}: ${sections.map((x) => x.title).join(", ") || "none"}`);
  }
  return evidence;
}
