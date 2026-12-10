// Recovery stays beside the timeline, including while the header is folded.
import { $ } from "../dom.ts";
import { deletedMarker, undoMarker } from "../markers.ts";
import { render } from "./render.ts";

function MarkerUndo() {
  return (
    <div role="status">
      {deletedMarker.value && (
        <>
          <span>Marker deleted.</span>
          <button
            class="btn"
            onClick={() => {
              $("markerUndo").focus();
              undoMarker();
            }}
          >
            Undo
          </button>
        </>
      )}
    </div>
  );
}

export function mountMarkerUndo() {
  render(<MarkerUndo />, $("markerUndo"));
}
