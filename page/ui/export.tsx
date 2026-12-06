// Export, a popover of the toolbar: the view as a page of its own, what it
// keeps, and the page previewed over this one.

import { render } from "preact";
import { useEffect, useMemo } from "preact/hooks";
import { signal, untracked } from "@preact/signals";
import { D, EXPORT_KEEP, PLUGINS, REPORT } from "../data.ts";
import { fmt } from "../format.ts";
import { $ } from "../dom.ts";
import { state, view } from "../state.ts";
import {
  BLANKED,
  exportHtml,
  exportKeep,
  exportName,
  exportPlugins,
  fmtSize,
  keepable,
  makeExport,
  saveExport,
  setKeep,
  setPlugin,
} from "../export.ts";
import { Popover, closePopover } from "./popover.tsx";

/** An export's page, and the name it is saved under. */
interface File {
  html: string;
  name: string;
}
// The size of the file the box packed last, with the file: the box shows it
// for that file only.
const packed = signal<{ file: Promise<File>; size: number } | null>(null);

/** What the box shows: the export of the view as it is now, keeping what
 * `keep` and `plugins` say, and the file it packs into. */
function exported(keep: Readonly<Record<string, boolean>>, plugins: Readonly<Record<string, boolean>>) {
  const { data: d, counts } = makeExport(keep, plugins),
    blanked = REPORT ? (JSON.stringify(d).match(BLANKED) || []).length : 0;
  const texts = {
    prompts: d.prompts.filter((p) => p.k < 3).length,
    answers: counts.answers,
    titles: d.sessions.length,
    branches: counts.branches,
    subjects: d.commits.length + d.prs.length,
    details: d.details.length - 1,
    fails: d.failMsgs.length,
    search: "“" + state.q + "”",
    depth: counts.depth,
    logs: counts.logs,
  };
  return {
    d,
    blanked,
    texts,
    // What there is to keep, and in a report only what the export holds.
    keeps: Object.entries(EXPORT_KEEP).filter(([k]) => keepable(k) && (!REPORT || texts[k])),
    a: fmt(view.a),
    b: fmt(view.b),
    project: state.project >= 0 ? D.projects[state.project] : null,
    file: exportHtml(d).then((html): File => ({ html, name: exportName() })),
  };
}

const Count = ({ n, what }: { n: number; what: string }) => (
  <li>
    <span class="what">{what}</span>
    <span class="when" style={{ marginLeft: "auto" }}>
      {n.toLocaleString()}
    </span>
  </li>
);

function Contents() {
  // The export as the view is when the box opens, and again after each
  // choice; what changes while it is open, the export takes the next time.
  // Packing the file is what costs: it is not packed again on every change.
  const keep = exportKeep.value,
    plugins = exportPlugins.value;
  const { d, blanked, texts, keeps, a, b, project, file } = useMemo(
    () => untracked(() => exported(keep, plugins)),
    [keep, plugins],
  );
  useEffect(() => {
    let latest = true;
    void file.then((f) => {
      if (latest) packed.value = { file, size: f.html.length };
    });
    return () => {
      latest = false;
    };
  }, [file]);
  const size = packed.value?.file === file ? fmtSize(packed.value.size) : "…";
  return (
    <>
      {REPORT ? (
        <>
          <p class="note">{`The report to send: this session from ${a} to ${b}, its calls, their tools, times and failures, and what you tick below. Anything else is not in the file.`}</p>
          <p class="note warn">{`A report is for the maintainers you send it to, never for a public issue, a gist or a paste service. Tick a part only if you would let them read it. The home folder reads ~, and ${blanked ? blanked.toLocaleString() + " string" + (blanked === 1 ? " shaped like a secret, an email or a name is" : "s shaped like secrets, emails or names are") : "strings shaped like secrets, emails or names are"} blanked: a best effort, so preview it before you send it.`}</p>
        </>
      ) : (
        <p class="note">{`A page of its own, the same timeline holding only what this view shows: ${a} – ${b}, the lanes shown${project != null ? ", " + project : ""}. Anything else is not in the file. The names of projects, repositories and resources, release tags and commit hashes are always in it.`}</p>
      )}
      {/* A report holds one session, and no commits, pull requests or releases. */}
      <ul class="list">
        {!REPORT && <Count n={d.sessions.length} what="Sessions" />}
        <Count n={d.prompts.length} what="Prompts" />
        <Count n={d.calls.length / 8} what="Tool calls" />
        {!REPORT && (
          <>
            <Count n={d.commits.length} what="Commits" />
            <Count n={d.prs.length} what="Pull requests" />
            <Count n={d.releases.length} what="Releases" />
          </>
        )}
        {Object.values<any>(d.plugins)
          .flatMap((p) => p.resources)
          .map((t) => (
            <Count key={t.key} n={t.items.length} what={t.name} />
          ))}
      </ul>
      <p class="note">{`Projects: ${d.projects.join(", ") || "none"}${d.repos.length || d.prs.length ? ` · Repositories: ${[...new Set([...d.repos, ...d.prs.map((p) => p.r), ...d.releases.map((r) => r.r)])].map((r) => r.split("/").pop()).join(", ")}` : ""}`}</p>
      <fieldset>
        <legend>Keep</legend>
        {keeps.map(([k, label]) => (
          <label key={k}>
            <input
              type="checkbox"
              data-keep={k}
              checked={!!keep[k]}
              onChange={(e) => setKeep(k, e.currentTarget.checked)}
            />
            {` ${label} `}
            <span class="note">{`· ${texts[k].toLocaleString()}`}</span>
          </label>
        ))}
      </fieldset>
      {PLUGINS.length > 0 && (
        <fieldset>
          <legend title="A plugin left out takes its kinds and resources out of the file. Its calls stay, under the base's kinds, with their details and failure messages unless left out above.">
            Plugins
          </legend>
          {PLUGINS.map(([name, p]) => (
            <label key={name}>
              <input
                type="checkbox"
                data-plugin={name}
                checked={!!plugins[name]}
                onChange={(e) => setPlugin(name, e.currentTarget.checked)}
              />
              {` ${p.label || name} `}
              <span class="note">{`· ${[...(p.kinds || []).map((k) => k.n + " calls"), ...(p.resources || []).map((t) => t.name)].join(", ")}`}</span>
            </label>
          ))}
        </fieldset>
      )}
      <div class="row">
        <button class="btn" id="expPreview" onClick={preview}>
          Preview
        </button>
        <button class="btn" id="expSave" onClick={() => file.then((f) => saveExport(f.html, f.name))}>
          Save…
        </button>
        <span class="note" id="expSize" style={{ marginLeft: "auto", alignSelf: "center" }}>
          {size}
        </span>
      </div>
    </>
  );
}

const Export = () => (
  <Popover name="exp" label="Export view" title="Save this view as a page of its own, holding only what it shows">
    <Contents />
  </Popover>
);

// ---- Preview ----------------------------------------------------------------
// The export in a frame over the page, as someone opening the file sees it.
const previewed = signal<(File & { id: string }) | null>(null);
async function preview() {
  const { data } = makeExport(),
    name = exportName(),
    html = await exportHtml(data);
  closePopover("exp");
  previewed.value = { html, name, id: data.id };
}
function closePreview(id: string) {
  previewed.value = null;
  // The frame shares this page's storage: what it kept goes with it.
  try {
    for (const k of ["order", "hidden", "scopeOff"]) localStorage.removeItem(`usage-timeline.export.${k}.${id}`);
  } catch {}
}
function Preview() {
  const p = previewed.value;
  if (!p) return null;
  return (
    <div class="expView">
      <div class="bar">
        <b>Preview of the export</b>
        <span class="note">{`${p.name} · ${fmtSize(p.html.length)}`}</span>
        <button class="btn" data-a="save" onClick={() => saveExport(p.html, p.name)}>
          Save…
        </button>
        <button class="btn" data-a="close" onClick={() => closePreview(p.id)}>
          Close
        </button>
      </div>
      <iframe title="Preview of the export" srcdoc={p.html} />
    </div>
  );
}

/** Puts Export, closed, in its place in the toolbar, and its preview, shown
 * while there is one, in its own. */
export function mountExport() {
  render(<Export />, $("exp"));
  render(<Preview />, $("exportPreview"));
}
