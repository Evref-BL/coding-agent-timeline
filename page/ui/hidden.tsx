// Hidden, a popover of the toolbar while lanes are hidden: the lanes hidden,
// to show again.

import { render } from "./render.ts";
import { RT, S, cap, repoIdx, repoNames } from "../data.ts";
import { $ } from "../dom.ts";
import { sessionName } from "../search.ts";
import { state } from "../state.ts";
import { setHidden, setHiddenMany } from "../stats.ts";
import { Popover, removePopover, removeRow } from "./popover.tsx";

const GROUPS = { repos: "Repositories", ...Object.fromEntries(RT.map((t) => [t.key, t.name])), sessions: "Sessions" };
/** A hidden lane's kind and name, by its key. */
function laneName(key: string): [kind: string, name: string] {
  const [kind, rest] = [key[0], key.slice(2)];
  if (kind === "s") {
    const i = S.findIndex((s) => s.id === rest);
    return ["Session", i >= 0 ? `${sessionName(i)} · ${rest}` : rest];
  }
  if (kind === "r") {
    const r = repoIdx.get(rest);
    return ["Repository", r != null ? repoNames[r] : rest];
  }
  if (kind === "x") {
    const at = rest.indexOf("/"),
      t = RT.find((t) => t.key === rest.slice(0, at));
    return [t ? cap(t.one) : "Item", rest.slice(at + 1)];
  }
  return ["Group", GROUPS[rest] || rest];
}

function Lanes() {
  return (
    <>
      <ul class="list">
        {[...state.hiddenLanes].sort().map((k) => {
          const [kind, name] = laneName(k);
          return (
            <li key={k}>
              <span class="kind">{kind}</span>
              <span class="what" title={name}>
                {name}
              </span>
              <button
                class="btn"
                data-k={k}
                onClick={(e) =>
                  // The last one takes Hidden away.
                  state.hiddenLanes.size > 1
                    ? removeRow(e.currentTarget, () => setHidden(k, false))
                    : removePopover(() => setHidden(k, false))
                }
              >
                Show
              </button>
            </li>
          );
        })}
      </ul>
      <div class="row">
        <button
          class="btn"
          id="showAll"
          onClick={() => removePopover(() => setHiddenMany([...state.hiddenLanes], false))}
        >
          Show all
        </button>
      </div>
    </>
  );
}

/** Nothing while no lane is hidden: its place goes, empty. */
function Hidden() {
  const n = state.hiddenLanes.size;
  return n ? (
    <Popover name="hid" label={`Hidden · ${n}`}>
      <Lanes />
    </Popover>
  ) : null;
}

/** Puts Hidden in its place in the toolbar, closed, shown while lanes are
 * hidden. */
export function mountHidden() {
  render(<Hidden />, $("hid"));
}
