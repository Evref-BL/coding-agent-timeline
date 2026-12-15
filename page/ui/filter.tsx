// The filter field, among the controls: the sessions to keep, by their
// fields, written as host:codex or model:opus-5.5 AND cost:>2.

import type { ComponentProps } from "preact";
import { render } from "./render.ts";
import { useLayoutEffect, useRef } from "preact/hooks";
import { $, keepInView } from "../dom.ts";
import { typeFilter, typedFilter } from "../controls.ts";
import { filterCount, filterProblem } from "../filter.ts";
import { openCompare } from "./compare.tsx";
import { FIELDS } from "../../lib/filter.ts";

const HOW =
  "Keep the sessions whose fields match, such as host:codex, model:opus-5.5 AND cost:>2, or " +
  "(tool:Agent OR subagents:>0) -project:lab. Join them with AND, OR, NOT or -, and parentheses; " +
  "compare numbers with >, < or [1 TO 5]; * stands for any end.\n\nFields:\n" +
  FIELDS.map((f) => `${f.name}: ${f.help}`).join("\n");

/** A field that sets the filter, as the controls' does: another than
 * theirs takes no `id`. */
export function FilterInput(
  props: Pick<ComponentProps<"input">, "id" | "class" | "style" | "placeholder" | "aria-describedby" | "onFocus">,
) {
  const problem = filterProblem.value,
    count = filterCount.value;
  return (
    <input
      type="search"
      placeholder="Filter sessions"
      aria-label="Filter sessions"
      aria-invalid={problem ? "true" : undefined}
      title={problem || (count ? `${count.kept} of ${count.total} sessions kept` : HOW)}
      spellcheck={false}
      value={typedFilter.value}
      onInput={(e) => {
        if (!(e as InputEvent).isComposing) typeFilter(e.currentTarget.value);
      }}
      onCompositionEnd={(e) => typeFilter(e.currentTarget.value)}
      onKeyDown={(e) => {
        if (e.key === "Enter") typeFilter(e.currentTarget.value, true);
      }}
      {...props}
    />
  );
}

function Filter() {
  const problem = filterProblem.value,
    count = filterCount.value,
    note = useRef<HTMLSpanElement>(null),
    place = () => note.current && keepInView(note.current),
    shown = count && !problem ? `${count.kept} of ${count.total}` : "";
  useLayoutEffect(place, [problem]);
  return (
    <>
      <FilterInput
        id="filter"
        // The query's text stops short of the count.
        class={shown ? "counted" : undefined}
        style={shown ? { "--count": shown.length } : undefined}
        aria-describedby="filterNote"
        onFocus={place}
      />
      {shown ? (
        // The count opens the sessions kept against the others.
        <button
          type="button"
          class="filter-count"
          title="Compare the sessions kept with the others"
          aria-label={`${shown} sessions kept: compare them with the others`}
          onClick={(e) => openCompare(e.currentTarget)}
        >
          {shown}
        </button>
      ) : null}
      <span class="float-note" id="filterNote" role="status" title={problem} ref={note}>
        {problem}
      </span>
    </>
  );
}

/** Puts the filter field in its place among the controls. */
export function mountFilter() {
  render(<Filter />, $("filt"));
}
