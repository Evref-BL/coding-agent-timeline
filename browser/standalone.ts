import { createCore } from "cat:core";
import { documentRoots, environment } from "./environment.ts";
import { pack, unpack } from "./packing.ts";
import { VERSION } from "../lib/data-rules.ts";
import type { PageData } from "../lib/data.ts";

const dataEl = document.getElementById("data")!;
const data = JSON.parse(await unpack(dataEl.textContent!)) as PageData;
const version: unknown = (data as { v?: unknown } | null)?.v;
if (version !== VERSION) {
  const which = typeof version === "number" ? `data v${version}` : "data of no version";
  const p = document.createElement("p");
  p.style.cssText = "margin: 2em; max-width: 40em";
  p.textContent = `This page holds the timeline's ${which}, and it reads v${VERSION} only: open it with the coding-agent-timeline that made it.`;
  document.body.replaceChildren(p);
  throw new Error(`the page holds ${which}, not v${VERSION}`);
}
dataEl.textContent = "";
const skeleton = document.documentElement.cloneNode(true) as HTMLElement;
const env = environment({
  data,
  roots: documentRoots(document),
  async exportPage(given) {
    const doc = skeleton.cloneNode(true) as HTMLElement;
    doc.querySelector("#data")!.textContent = await pack(JSON.stringify(given));
    // oxlint-disable-next-line eslint/no-restricted-properties -- serialize this page's trusted shell
    return "<!doctype html>\n" + doc.outerHTML;
  },
});
// As before, surfaces remain available if a first draw throws.
createCore(env);
