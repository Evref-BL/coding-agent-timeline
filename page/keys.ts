// The sheet of keys and gestures.

import { esc } from "./format.ts";
import { $ } from "./dom.ts";
import { stepZoom } from "./zoom.ts";
import { MAC } from "./lanes.ts";

// ---- Keys and gestures --------------------------------------------------------
// Every key and gesture the page has, in the platform's keys. ? opens it.
export function openKeys() {
  const k = (...ks) => ks.map((x) => `<kbd>${esc(x)}</kbd>`).join(" "),
    mod = MAC ? "⌘" : "Ctrl",
    alt = MAC ? "⌥" : "Alt";
  const part = (title, rows) =>
    `<section><h3>${title}</h3><dl>${rows.map(([a, b]) => `<dt>${a}</dt><dd>${b}</dd>`).join("")}</dl></section>`;
  $("keys").innerHTML =
    `<h2 id="keysTitle">Keys and gestures</h2><p class="meta">Esc closes this.</p><div class="cols">` +
    part("Moving", [
      ["Drag, or scroll sideways", "Move in time"],
      [`${k("⇧")}-scroll`, "Move in time"],
      [`${k(mod)}-scroll, pinch, ${k("+")} ${k("−")}`, "Zoom"],
      ["Double-click", "Zoom in there"],
      [`${k("Z")} ${k("⇧Z")}, ↶ ↷`, "Back and forth through the ranges looked at"],
      [`${k(alt)}-scroll, ↕ − ↕ +`, "Shorter or taller rows"],
      ["Drag across the strip above", "Pick a range"],
      [`${k("Space")}, ▶`, "Play: the playhead sweeps the view, which follows it"],
      ["Click the time axis", "Put the playhead there"],
    ]) +
    part("Selecting", [
      ["Click", "Open it in the panel"],
      [`${k("←")} ${k("→")}`, "The one before and after"],
      [`${k("⇧←")} ${k("⇧→")}`, "Your prompt before and after"],
      [
        `${MAC ? k("⌘[") + " " + k("⌘]") : k("Alt+←") + " " + k("Alt+→")}, ‹ ›`,
        "Back and forth through what was selected",
      ],
      [`${k("Esc")}, Clear`, "Clear the selection, the search and the outlines"],
    ]) +
    part("Lanes", [
      ["Drag a card", "Move the lane"],
      ["S on a card", "Show it alone in its group (solo)"],
      [`${k(mod)}-click, ${k("⇧")}-click S`, "Add one, add a range"],
      [`${k(alt)}-click S`, "Solo safe: no solo hides it"],
      [`${k(mod)}- or ${k("⇧")}-scroll over the cards`, "Scroll the lanes"],
      ["× on a card", "Hide it (mute)"],
      [
        `Drag a session card's lower edge, ${k(alt)}-scroll over it`,
        "Its rows taller or shorter; double-click the edge to reset",
      ],
      ["Right-click a card", "Give the lane a colour"],
      ["A legend item", "Hide or show its marks"],
      ["Align", `Sessions, turns, repositories or resources from their own start; ${k("Esc")} leaves`],
    ]) +
    part("Markers and views", [
      [k("M"), "Drop a marker where the pointer is"],
      [`${k(",")} ${k(".")}`, "Go to the marker before, after"],
      [`${k("1")} … ${k("9")}`, "Bring back a saved view"],
      ["Locations", "Name markers, save and update views"],
    ]) +
    part("Page", [
      [k("?"), "This sheet"],
      ["» on the axis", "Fold the panel"],
      ["⌃ beside the title", "Fold the header"],
    ]) +
    `</div>`;
  $("keys").showModal();
}
$("keysBtn").onclick = openKeys;
$("keys").addEventListener("click", (e) => {
  if (e.target === $("keys")) $("keys").close();
});
$("zback").onclick = () => stepZoom(-1);
$("zfwd").onclick = () => stepZoom(1);
