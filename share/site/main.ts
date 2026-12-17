// The page of the service: it shows the timeline that a link opens. What is
// shared is data, which the viewer checks before it draws any of it.
import { mountTimeline } from "../../dist/viewer.js";
import { opened } from "../../browser/share.ts";

const place = document.getElementById("timeline")!,
  said = document.getElementById("said")!,
  secret = location.hash.slice(1);

async function show(): Promise<void> {
  if (secret === "") {
    said.textContent = "This page opens the timelines that coding-agent-timeline shares by a link.";
    return;
  }
  said.textContent = "Opening the timeline…";
  try {
    const data = await opened(secret);
    try {
      mountTimeline(place, { data });
    } catch (error) {
      console.error(error);
      throw new Error("This page cannot show what the link opens. It may be of another version of the timeline.");
    }
    said.textContent = "";
  } catch (error) {
    said.setAttribute("role", "alert");
    said.textContent = (error as Error).message;
  }
}

// Another link opened in the same tab changes only what is after "#".
addEventListener("hashchange", () => location.reload());
void show();
