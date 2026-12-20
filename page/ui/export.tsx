import { env } from "../environment.ts";
// Export, a popover of the toolbar: the view as a page of its own, what it
// keeps, the page previewed over this one, and a link that opens it.

import { render } from "./render.ts";
import { useLayoutEffect, useMemo, useRef } from "preact/hooks";
import { effect, signal, type ReadonlySignal } from "@preact/signals";
import type { LeftOut, PageData } from "../../lib/data.ts";
import { D, EXPORT_KEEP, PLUGINS, REPORT } from "../data.ts";
import { fmt } from "../format.ts";
import { $ } from "../dom.ts";
import { opens } from "../open.ts";
import { state, view } from "../state.ts";
import {
  BLANKED,
  exportComments,
  exportHtml,
  exportKeep,
  exportName,
  exportPlugins,
  fmtSize,
  keepable,
  makeExport,
  saveExport,
  setComments,
  setKeep,
  setPlugin,
  type Keep,
  type Plugged,
} from "../export.ts";
import { searchNow } from "../controls.ts";
import { copyLink, keepName, linking, nameKnown, readLinks, setKeepName } from "../links.ts";
import { Links } from "./links.tsx";
import { Count } from "./parts.tsx";
import { Popover, closePopover } from "./popover.tsx";
import { openFilm } from "./film.tsx";
import { changes, changeText, edits, setChanges } from "../changes.ts";
import { parseRef, targetName } from "../refs.ts";
import type { Edits } from "../../lib/changes.ts";

/** What the box shows of an export, and its page, packed once, with the
 * name it is saved under, taken with its data. */
function exported(keep: Keep, plugins: Plugged, comments: boolean, ed: Edits) {
  const { data: d, counts } = makeExport(keep, plugins, comments, ed),
    blanked = REPORT ? (JSON.stringify(d).match(BLANKED) || []).length : 0;
  const texts: Record<LeftOut, number | string> = {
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
    keeps: (Object.entries(EXPORT_KEEP) as [LeftOut, string][]).filter(([k]) => keepable(k) && (!REPORT || texts[k])),
    comments: counts.comments,
    a: fmt(view.a),
    b: fmt(view.b),
    project: state.project >= 0 ? D.projects[state.project] : null,
    name: exportName(),
    file: exportHtml(d),
  };
}

/** The export of the view as it is now, keeping what `keep`, `plugins` and
 * `comments` say, which the box shows and Save and Preview take: `changed`
 * turns true once anything it was made from changes, and `stop` stops
 * following it. */
function snapshot(keep: Keep, plugins: Plugged, comments: boolean, ed: Edits) {
  const changed = signal(false);
  let made: ReturnType<typeof exported> | undefined;
  // The effect makes the export, following all it reads, the view's range
  // and the lanes' heights and colours with the rest. It runs again at the
  // first change, which it only notes.
  const stop = effect(() => {
    if (made === undefined) made = exported(keep, plugins, comments, ed);
    else changed.value = true;
  });
  return { ...made, changed: changed as ReadonlySignal<boolean>, stop };
}
type Snapshot = ReturnType<typeof snapshot>;

// The size of the page the box packed last, with that page: the box shows it
// for that page only.
const packed = signal<{ file: Promise<string>; size: number } | null>(null);

/** A row of what the export holds: what it counts, and how many. */
const Held = ({ n, what }: { n: number; what: string }) => <Count what={what} n={n.toLocaleString()} />;

// Update makes the export again: Contents starts again, with the focus on
// Save, as Update goes.
const updates = signal(0);
let updated = false;

function Contents() {
  // The export as the view is when the box opens, and again after each
  // choice and on Update: the box, Save and Preview take the same one. Once
  // the view changes, the box says so, and Save and Preview wait for Update.
  // Packing the page is what costs: it is not packed again on every change.
  const keep = exportKeep.value,
    plugins = exportPlugins.value,
    comments = exportComments.value;
  // A change made while the box is open makes the export again too.
  const ed = edits.value;
  const snap = useMemo(() => snapshot(keep, plugins, comments, ed), [keep, plugins, comments, ed]);
  useLayoutEffect(() => snap.stop, [snap]);
  const { d, blanked, texts, keeps, a, b, project, file } = snap,
    changed = snap.changed.value;
  useLayoutEffect(() => {
    let latest = true;
    void file.then((html) => {
      if (latest) packed.value = { file, size: html.length };
    });
    return () => {
      latest = false;
    };
  }, [file]);
  useLayoutEffect(() => {
    if (updated) $("expSave").focus();
    updated = false;
  }, []);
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
        {!REPORT && <Held n={d.sessions.length} what="Sessions" />}
        <Held n={d.prompts.length} what="Prompts" />
        <Held n={d.calls.length / 8} what="Tool calls" />
        {!REPORT && (
          <>
            <Held n={d.commits.length} what="Commits" />
            <Held n={d.prs.length} what="Pull requests" />
            <Held n={d.releases.length} what="Releases" />
          </>
        )}
        {Object.values<any>(d.plugins)
          .flatMap((p) => p.resources)
          .map((t) => (
            <Held key={t.key} n={t.items.length} what={t.name} />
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
        {snap.comments > 0 && (
          <label title="The comments of the markers in range: your own words, and the reason to send it">
            <input
              type="checkbox"
              data-keep="comments"
              checked={comments}
              onChange={(e) => setComments(e.currentTarget.checked)}
            />
            {" Comments "}
            <span class="note">{`· ${snap.comments.toLocaleString()}`}</span>
          </label>
        )}
        {!REPORT && nameKnown && (
          <label title="A link and a film blank your name and login unless you keep them. The home folder reads ~ and your machine's name is blanked either way.">
            <input
              type="checkbox"
              data-keep="name"
              checked={keepName.value}
              onChange={(e) => setKeepName(e.currentTarget.checked)}
            />
            {env.share !== null ? " Your name, in a link and a film" : " Your name, in the film"}
          </label>
        )}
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
      <Changed />
      {changed && (
        <div class="row">
          <span class="note warn">The view changed: this export is of the view as it was.</span>
          <button
            class="btn"
            id="expUpdate"
            onClick={() => {
              updated = true;
              updates.value = updates.peek() + 1;
            }}
          >
            Update
          </button>
        </div>
      )}
      <div class="row">
        <button class="btn" id="expPreview" disabled={changed} onClick={() => preview(snap)}>
          Preview
        </button>
        <button
          class="btn"
          id="expFilm"
          disabled={changed}
          aria-haspopup="dialog"
          title="Save what it holds as a film: a video, or a page or a link that opens on it"
          onClick={() => openFilm(d, $("expBtn"))}
        >
          Film…
        </button>
        <button
          class="btn"
          id="expSave"
          disabled={changed}
          onClick={() => file.then((html) => saveExport(html, snap.name))}
        >
          Save…
        </button>
        {env.share !== null && (
          <button
            class="btn"
            id="expLink"
            // Not disabled: pressed with the keyboard, it keeps the focus as the view changes.
            aria-disabled={changed || linking.value}
            onClick={() => {
              if (!changed) void copyLink(d, `${project ?? (REPORT ? "Report" : "Timeline")}, ${a} – ${b}`);
            }}
          >
            {linking.value ? "Making the link…" : "Copy a link"}
          </button>
        )}
        <span class="note" id="expSize" style={{ marginLeft: "auto", alignSelf: "center" }}>
          {size}
        </span>
      </div>
      <Links />
    </>
  );
}

/** The items changed before sharing that this page holds, each with what
 * was changed and a way to share it as it is. Change…, in the panel, makes
 * them. */
function Changed() {
  const unknown = new Set(edits.value.unknown);
  const byRef = new Map<string, string[]>();
  for (const c of changes.value) if (!unknown.has(c)) byRef.set(c.ref, [...(byRef.get(c.ref) ?? []), changeText(c)]);
  if (!byRef.size) return null;
  return (
    <fieldset id="expChanged">
      <legend title="Changed with Change…, in the panel: what you share holds the change">Changed</legend>
      {[...byRef].map(([ref, what]) => {
        const t = parseRef(ref);
        return (
          <div class="row" key={ref}>
            <span>{`${t ? targetName(t) : ref}: ${what.join(", ")}`}</span>
            <button class="btn" title="Share it as it is" onClick={() => setChanges(ref, [])}>
              Undo
            </button>
          </div>
        );
      })}
    </fieldset>
  );
}

// A search typed a moment before runs first: the export holds it.
const Export = () => (
  <Popover
    name="exp"
    label="Export"
    title={`Save this view as a page of its own${env.share === null ? "" : ", or share it by a link"}, holding only what it shows`}
    onOpen={() => {
      searchNow();
      readLinks();
    }}
  >
    <Contents key={updates.value} />
  </Popover>
);

// ---- Preview ----------------------------------------------------------------
// The export in a frame over the page, as someone opening the file sees it:
// a modal dialog, which the page's keys wait for.
const previewed = signal<{ html: string; name: string; id: string; data: PageData } | null>(null);
opens(previewed);
/** Previews the export the box shows, and closes the box. */
async function preview(snap: Snapshot) {
  const html = await snap.file;
  env.adopt($("exportPreview"), $("expBtn"));
  closePopover("exp");
  previewed.value = { html, name: snap.name, id: snap.d.id, data: snap.d };
}
/** Takes the preview away, with what its page kept, and gives the focus back
 * to Export's button. */
function closePreview(id: string, refocus = true) {
  previewed.value = null;
  // The frame shares this page's storage: what it kept goes with it.
  try {
    for (const k of env.storage.keys())
      if (k.startsWith("usage-timeline.export.") && k.endsWith("." + id)) env.storage.removeItem(k);
  } catch {}
  if (refocus) $("expBtn").focus();
}
// A surface taken out takes the preview away, closed.
env.onLeave(() => {
  const p = previewed.value;
  if (!p) return;
  const dialog = $("exportPreview").querySelector("dialog");
  if (dialog?.open) dialog.close();
  closePreview(p.id, false);
});
// Shown while there is a preview. Close and Esc close it, and the page takes
// the focus back once it is closed: a modal dialog leaves nothing else to
// focus while it shows.
function Preview() {
  const p = previewed.value,
    dialog = useRef<HTMLDialogElement>(null),
    viewport = useRef<HTMLDivElement>(null),
    close = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    if (!p) return;
    if (dialog.current.open) dialog.current.close();
    dialog.current.showModal();
    close.current.focus();
    if (env.preview) return env.preview(viewport.current, p.data);
  }, [p]);
  if (!p) return null;
  const done = () => {
    if (dialog.current.open) dialog.current.close();
    closePreview(p.id);
  };
  return (
    <dialog class="expView" aria-label="Preview of the export" ref={dialog} onCancel={done}>
      <div class="bar">
        <b>Preview of the export</b>
        <span class="note">{`${p.name} · ${fmtSize(p.html.length)}`}</span>
        <button class="btn" data-a="save" onClick={() => saveExport(p.html, p.name)}>
          Save…
        </button>
        <button class="btn" data-a="close" ref={close} onClick={done}>
          Close
        </button>
      </div>
      {env.preview ? (
        <div class="preview-page" ref={viewport} />
      ) : (
        <iframe title="Preview of the export" srcdoc={p.html} />
      )}
    </dialog>
  );
}

/** Puts Export, closed, in its place in the toolbar, and its preview, shown
 * while there is one, in its own. */
export function mountExport() {
  render(<Export />, $("exp"));
  render(<Preview />, $("exportPreview"));
}
