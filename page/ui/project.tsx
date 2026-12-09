// The project the page shows, among the controls: all of them, or one.

import { render } from "./render.ts";
import { D } from "../data.ts";
import { $ } from "../dom.ts";
import { state } from "../state.ts";
import { pickProject } from "../controls.ts";

function Project() {
  return (
    <select
      id="project"
      aria-label="Project"
      title={state.project < 0 ? "All projects" : D.projects[state.project]}
      value={String(state.project)}
      onChange={(e) => pickProject(+e.currentTarget.value)}
    >
      <option value="-1">All projects</option>
      {D.projects
        .map((p, i): [string, number] => [p, i])
        .sort((x, y) => x[0].localeCompare(y[0]))
        .map(([p, i]) => (
          <option key={i} value={String(i)}>
            {p}
          </option>
        ))}
    </select>
  );
}

/** Puts the project's select in its place among the controls. */
export function mountProject() {
  render(<Project />, $("proj"));
}
