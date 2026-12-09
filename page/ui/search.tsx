// The search field, and its scope: a popover of the toolbar naming what the
// search looks in. Both are in #find, so that a press in the field leaves the
// scope open.

import { render } from "./render.ts";
import { $ } from "../dom.ts";
import { SCOPES, state, toggled } from "../state.ts";
import { allScopes, scopeLabel, scopeShort } from "../search.ts";
import { goToRef, openRef, setScope, typeSearch, typed } from "../controls.ts";
import { looksLikeRef } from "../refs.ts";
import { Popover } from "./popover.tsx";

function Scopes() {
  const scope = state.scope;
  return (
    <ul class="list">
      <li>
        <label>
          <input
            type="checkbox"
            data-scope="*"
            checked={allScopes()}
            onChange={(e) => setScope(new Set(e.currentTarget.checked ? Object.keys(SCOPES) : []))}
          />{" "}
          <b>Everything</b>
        </label>
      </li>
      {Object.entries(SCOPES).map(([k, [name, what]]) => (
        <li key={k}>
          <label>
            <input
              type="checkbox"
              data-scope={k}
              checked={scope.has(k)}
              onChange={(e) => setScope(toggled(state.scope, [k], e.currentTarget.checked))}
            />{" "}
            <span>{name}</span> <span class="what">{what}</span>
          </label>
          <button
            class="btn only"
            data-only={k}
            title={`Search ${name.toLowerCase()} only`}
            onClick={() => setScope(new Set([k]))}
          >
            Only
          </button>
        </li>
      ))}
    </ul>
  );
}

function Search() {
  const label = scopeLabel();
  return (
    <>
      <input
        type="search"
        id="q"
        placeholder={
          allScopes()
            ? "Search everything"
            : state.scope.size
              ? "Search " + label.toLowerCase().replace(/ \+ /g, ", ")
              : "Search nothing"
        }
        aria-label="Search"
        value={typed.value}
        onInput={(e) => {
          typeSearch(e.currentTarget.value, (e as InputEvent).isComposing);
          // A reference pasted opens what it names, and empties the search.
          if ((e as InputEvent).inputType === "insertFromPaste") openRef(e.currentTarget.value);
        }}
        onCompositionEnd={(e) => typeSearch(e.currentTarget.value)}
        onKeyDown={(e) => {
          if (e.key !== "Enter" || !looksLikeRef(e.currentTarget.value)) return;
          e.preventDefault();
          goToRef(e.currentTarget.value);
        }}
      />
      <Popover name="scope" label={scopeShort()} title={"Search in: " + label.toLowerCase()}>
        <Scopes />
      </Popover>
    </>
  );
}

/** Puts the search field, and the scope closed, in their place in the
 * toolbar. */
export function mountSearch() {
  render(<Search />, $("find"));
}
