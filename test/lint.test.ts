// The lint's guard on the page: no markup written from a string.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

const ROOT = path.resolve(import.meta.dirname, "..");

test("the lint refuses in page/ each name that writes a string as markup or parses it, on any object", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "coding-agent-timeline-lint-"));
  try {
    fs.copyFileSync(path.join(ROOT, ".oxlintrc.json"), path.join(tmp, ".oxlintrc.json"));
    fs.mkdirSync(path.join(tmp, "page"));
    // A line each that the lint refuses, after the first two.
    const lines = [
      "declare const el: HTMLElement, frame: HTMLIFrameElement, range: Range, parser: DOMParser;",
      "const d = document;",
      'el.innerHTML = "x";',
      "export const a = el.outerHTML;",
      'el.insertAdjacentHTML("beforeend", "x");',
      'el.setHTMLUnsafe("x");',
      'export const b = Document.parseHTMLUnsafe("x");',
      'export const c = range.createContextualFragment("x");',
      'export const e = parser.parseFromString("x", "text/html");',
      'frame.srcdoc = "x";',
      'window.document.write("x");',
      'el.ownerDocument.writeln("x");',
      'd.write("x");',
      "export const { write } = document;",
    ];
    fs.writeFileSync(path.join(tmp, "page", "markup.ts"), lines.join("\n") + "\n");
    let out = "";
    try {
      out = execFileSync(
        process.execPath,
        [path.join(ROOT, "node_modules", "oxlint", "bin", "oxlint"), "-c", ".oxlintrc.json", "-f", "json", "page"],
        { cwd: tmp, encoding: "utf8" },
      );
    } catch (e) {
      out = (e as { stdout: string }).stdout;
    }
    const refused = (
      JSON.parse(out) as { diagnostics: { code: string; labels: { span: { line: number } }[] }[] }
    ).diagnostics
      .filter((d) => d.code === "eslint(no-restricted-properties)")
      .map((d) => d.labels[0].span.line);
    assert.deepEqual(
      [...new Set(refused)].sort((x, y) => x - y),
      lines.slice(2).map((_, i) => i + 3),
    );
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
