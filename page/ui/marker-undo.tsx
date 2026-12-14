// Recovery stays beside the timeline, including while the header is folded,
// for a while: as long as the pointer or the focus is on it, and ten seconds
// after.
import { $ } from "../dom.ts";
import { deletedMarker, dropUndo, holdUndo, undoMarker } from "../markers.ts";
import { render } from "./render.ts";

function MarkerUndo() {
  return (
    <div
      role="status"
      onPointerEnter={() => holdUndo("pointer", true)}
      onPointerLeave={() => holdUndo("pointer", false)}
      onFocusIn={() => holdUndo("focus", true)}
      onFocusOut={() => holdUndo("focus", false)}
    >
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
          <button
            class="btn"
            aria-label="Close"
            title="Close: the marker stays deleted"
            onClick={() => {
              $("markerUndo").focus();
              dropUndo();
            }}
          >
            ×
          </button>
        </>
      )}
    </div>
  );
}

export function mountMarkerUndo() {
  render(<MarkerUndo />, $("markerUndo"));
}
