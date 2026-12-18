// Change…, beside an item's reference in the panel: leave it out of what is
// shared, or replace its texts there. Its dialog edits a turn's prompt, its
// messages and its answer, a session's title, a commit's subject or a pull
// request's title; Export, Play and a link hold what it saves, and the page
// keeps showing the item as it is, with what was changed said under it.
import { signal } from "@preact/signals";
import { useLayoutEffect, useRef, useState } from "preact/hooks";
import { changedWords, type Change, type Part } from "../../lib/changes.ts";
import { D, P, S } from "../data.ts";
import { $ } from "../dom.ts";
import { env } from "../environment.ts";
import { opens } from "../open.ts";
import { refOf, targetName, type Target } from "../refs.ts";
import { changeText, changesOf, edits, setChanges } from "../changes.ts";
import { render } from "./render.ts";

/** The reference an item's changes are kept under: its own, never its
 * turn's or session's; null for an item that cannot be changed. */
export function changeRef(t: Target): string | null {
  if (t.k === "commit" && !refOf(t)) return D.commits[t.i][2];
  if (t.k === "pr" && !refOf(t)) return `${D.prs[t.i].r}#${D.prs[t.i].n}`;
  if (!["turn", "session", "commit", "pr", "release"].includes(t.k)) return null;
  const r = refOf(t);
  return r && !r.of ? r.ref : null;
}

/** One text the dialog edits: its part, its name, and its text as it is.
 * A message is changed by its text, which stays where a window moves it:
 * messages of one text are one field. */
interface Field {
  part?: Part;
  name: string;
  was: string;
  message?: true;
}

function fieldsOf(t: Target): Field[] {
  switch (t.k) {
    case "turn": {
      const p = P[t.i],
        of = new Map<string, number[]>();
      (p.mx ?? []).forEach(([, x], i) => of.set(x!, [...(of.get(x!) ?? []), i + 1]));
      return [
        { part: "prompt", name: "Prompt", was: p.x },
        ...[...of].map(([was, n]): Field => ({
          part: "message",
          name: n.length > 1 ? `Messages ${n.slice(0, -1).join(", ")} and ${n.at(-1)}` : `Message ${n[0]}`,
          was,
          message: true,
        })),
        ...(p.a !== undefined ? [{ part: "answer", name: "Answer", was: p.a } as Field] : []),
      ];
    }
    case "session":
      return [{ name: "Title", was: S[t.i].title }];
    case "commit":
      return [{ name: "Subject", was: D.commits[t.i][3] }];
    case "pr":
      return [{ name: "Title", was: D.prs[t.i].x }];
    default:
      return [];
  }
}

// The item whose dialog shows, and the button that opened it.
const shown = signal<{ t: Target; ref: string } | null>(null);
opens(shown);
let back: HTMLElement | null = null;

const hide = () => {
  shown.value = null;
};

function openChange(t: Target, ref: string, from: HTMLElement) {
  env.adopt($("changeSheet"), from);
  back = from;
  shown.value = { t, ref };
}

/** Change…, for an item that can be changed. */
export function ChangeButton({ t }: { t: Target }) {
  const ref = changeRef(t);
  if (!ref) return null;
  const n = changesOf(ref).length;
  return (
    <button
      class="btn"
      id="change"
      aria-haspopup="dialog"
      title="Leave it out of what you share, or replace its texts there: Export, Play and the link hold the change, and this page keeps showing it as it is"
      onClick={(e) => openChange(t, ref, e.currentTarget)}
    >
      {n ? "Changed…" : "Change…"}
    </button>
  );
}

/** What was changed of an item, under its actions; nothing where nothing was. */
export function ChangedNote({ t }: { t: Target }) {
  const ref = changeRef(t),
    list = ref ? changesOf(ref) : [];
  if (!list.length) return null;
  // A change whose text is no longer here, as after the page was built again.
  const missed = new Set(edits.value.unknown),
    made = list.filter((c) => !missed.has(c)),
    not = list.filter((c) => missed.has(c));
  const said = [
    made.length ? `In what you share: ${made.map(changeText).join(", ")}.` : "",
    not.length ? `Not made, as it finds nothing here: ${not.map(changeText).join(", ")}.` : "",
  ];
  return <p class="meta changed">{said.filter(Boolean).join(" ")}</p>;
}

// Its item's reference is `named`: Preact keeps `ref` for itself.
function ChangeDialog({ t, named: ref }: { t: Target; named: string }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const fields = fieldsOf(t);
  const had = changesOf(ref);
  const whole = t.k !== "turn" && t.k !== "session";
  const at = (f: Field) => had.find((c) => c.part === f.part && (f.message ? c.find === f.was : c.find === undefined));
  // A message left out is replaced by nothing: its box shows it as it was.
  const [texts, setTexts] = useState(() =>
    fields.map((f) => (f.message && at(f)?.text === "" ? f.was : (at(f)?.text ?? f.was))),
  );
  // A commit, a pull request or a release is left out whole, not its text.
  const [left, setLeft] = useState(() =>
    fields.map((f) => !whole && !!at(f) && (f.message ? at(f)!.text === "" : at(f)!.text === undefined)),
  );
  const [gone, setGone] = useState(
    () => whole && had.some((c) => c.part === undefined && c.find === undefined && c.text === undefined),
  );
  // The words changed in the texts, by the words they were, each changed
  // elsewhere too where it is ticked: as saved, else where one of them looks
  // like a name. What first takes their place is what takes it elsewhere.
  const runsOf = (all: string[], out: boolean[], none: boolean) => {
    const seen = new Map<string, ReturnType<typeof changedWords>[number]>();
    fields.forEach((f, i) => {
      if (!none && !out[i] && all[i] !== f.was)
        for (const r of changedWords(f.was, all[i]))
          if (/[\p{L}\p{N}]/u.test(r.find)) {
            const key = r.find.trim().replace(/\s+/g, " "),
              had = seen.get(key);
            seen.set(
              key,
              had ? { ...had, name: had.name || r.name } : { ...r, find: r.find.trim(), text: r.text.trim() },
            );
          }
    });
    return seen;
  };
  const [ticks, setTicks] = useState(() => {
    const saved = new Set(
      had.filter((c) => !c.part && c.find !== undefined).map((c) => c.find!.trim().replace(/\s+/g, " ")),
    );
    return new Map(had.length ? [...runsOf(texts, left, gone).keys()].map((k) => [k, saved.has(k)]) : []);
  });
  const runs = runsOf(texts, left, gone);
  useLayoutEffect(() => {
    dialog.current!.showModal();
  }, []);
  const close = () => {
    if (dialog.current?.open) dialog.current.close();
    hide();
    if (back?.isConnected) back.focus();
  };
  const save = () => {
    const list: Change[] = gone
      ? [{ ref }]
      : fields.flatMap((f, i): Change[] => {
          const part = f.message ? { part: f.part, find: f.was } : f.part === undefined ? {} : { part: f.part };
          if (left[i]) return [{ ref, ...part, ...(f.message && { text: "" }) }];
          return texts[i] !== f.was ? [{ ref, ...part, text: texts[i] }] : [];
        });
    for (const [k, r] of runs) if (ticks.get(k) ?? r.name) list.push({ ref, find: r.find, text: r.text });
    setChanges(ref, list);
    close();
  };
  const what = t.k === "commit" ? "commit" : t.k === "pr" ? "pull request" : "release";
  return (
    <dialog
      class="change"
      id="changeDialog"
      aria-labelledby="changeTitle"
      ref={dialog}
      onCancel={(e) => {
        e.preventDefault();
        close();
      }}
    >
      <h2 id="changeTitle">Change before sharing</h2>
      <p class="note">{`${targetName(t)}. Export, Play and the link hold what you change here. This page keeps showing it as it is.`}</p>
      {whole && (
        <label class="leave">
          <input type="checkbox" checked={gone} onChange={(e) => setGone(e.currentTarget.checked)} />
          {` Leave the ${what} out`}
        </label>
      )}
      {fields.map((f, i) => (
        <div class="field" key={i}>
          <label for={`changeText${i}`}>{f.name}</label>
          <textarea
            id={`changeText${i}`}
            rows={Math.min(8, Math.max(2, f.was.split("\n").length))}
            value={left[i] ? "" : texts[i]}
            disabled={gone || left[i]}
            onInput={(e) => {
              const v = e.currentTarget.value;
              setTexts((all) => all.map((x, j) => (j === i ? v : x)));
            }}
          />
          {!whole && (
            <label class="leave">
              <input
                type="checkbox"
                checked={left[i]}
                onChange={(e) => {
                  const on = e.currentTarget.checked;
                  setLeft((all) => all.map((x, j) => (j === i ? on : x)));
                }}
              />
              {" Leave it out"}
            </label>
          )}
        </div>
      ))}
      {runs.size > 0 && (
        <fieldset class="elsewhere">
          <legend>Elsewhere too</legend>
          <p class="note">What you share changes the words ticked wherever else it writes them.</p>
          {[...runs].map(([k, r]) => (
            <label key={k}>
              <input
                type="checkbox"
                checked={ticks.get(k) ?? r.name}
                onChange={(e) => {
                  const on = e.currentTarget.checked;
                  setTicks((all) => new Map(all).set(k, on));
                }}
              />
              {r.text.trim() ? ` “${r.find.trim()}” → “${r.text.trim()}”` : ` “${r.find.trim()}” taken out`}
            </label>
          ))}
        </fieldset>
      )}
      <div class="row">
        <button class="btn" id="changeSave" onClick={save}>
          Save
        </button>
        {had.length > 0 && (
          <button
            class="btn"
            id="changeUndo"
            title="Share it as it is"
            onClick={() => {
              setChanges(ref, []);
              close();
            }}
          >
            Undo its changes
          </button>
        )}
        <button class="btn" id="changeCancel" onClick={close}>
          Cancel
        </button>
      </div>
    </dialog>
  );
}

function ChangeSheet() {
  const s = shown.value;
  return s && <ChangeDialog key={s.ref} t={s.t} named={s.ref} />;
}

// A surface taken out takes the dialog with it, closed.
env.onLeave(() => {
  const dialog = $("changeDialog") as HTMLDialogElement | null;
  if (dialog?.open) dialog.close();
  shown.value = null;
});

/** Puts the dialog, closed, in its place in the page. */
export function mountChange() {
  render(<ChangeSheet />, $("changeSheet"));
}
