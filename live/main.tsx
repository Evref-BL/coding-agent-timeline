// The live page: what the agents of this machine do now. Its server
// (lib/live.ts) sends it the state and each change; state.ts keeps them.
import { render } from "preact";
import { runs } from "../lib/now.ts";
import { Calls } from "./calls.tsx";
import { actorOf, actors, calls, clock, key, link, names, only, resources, show, start } from "./state.ts";
import { Stage, timelineOf } from "./stage.tsx";
import { count } from "./words.ts";

/** How many agents there are, and what they do. */
function Counts() {
  const all = [...actors.value.values()],
    sessions = all.filter((s) => s.actor.id === s.actor.session).length,
    works = all.filter((s) => s.is === "works").length,
    asks = all.filter((s) => s.is === "asks").length,
    open = calls.value.filter(runs).length;
  const parts = [count(sessions, "session")];
  if (all.length > sessions) parts.push(count(all.length - sessions, "subagent"));
  if (all.length) parts.push(`${works} at work`);
  if (asks) parts.push(asks === 1 ? "1 waits for you" : `${asks} wait for you`);
  if (open) parts.push(open === 1 ? "1 call runs" : `${open} calls run`);
  return <span class="counts">{parts.join(" · ")}</span>;
}

const clockTime = new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });

function Link() {
  const words = {
    opening: "Connecting…",
    open: "Live",
    lost: `Not connected. This is what was known at ${clockTime.format(clock.value * 1000)}. Trying again…`,
    refused: "This address is no longer good. Open the one the command printed.",
  }[link.value];
  return (
    <span class={`link ${link.value}`} role="status">
      <i class="dot" />
      {words}
    </span>
  );
}

/** What is kept alone, the way to its timeline and the way back. */
function Kept() {
  const id = only.value;
  if (id === null) return null;
  const resource = resources.value.find((r) => r.id === id),
    name = names.value.get(id) ?? actorOf(id)?.name;
  return (
    <div class="kept">
      <span class="text">
        Only what touches <b>{name ?? "one no longer listed"}</b>
      </span>
      {!resource && (
        <a href={timelineOf(id)} target="_blank" rel="noopener">
          Open in the timeline ↗
        </a>
      )}
      <button type="button" onClick={() => show(null)}>
        Show all
      </button>
    </div>
  );
}

function Page() {
  return (
    <>
      <header>
        <h1>Agents at work</h1>
        <Counts />
        <Kept />
        <Link />
      </header>
      <div class={`now ${link.value}`}>
        <Stage />
        <Calls />
      </div>
    </>
  );
}

addEventListener("keydown", (e) => {
  if (e.key === "Escape" && !e.isComposing) show(null);
});
render(<Page />, document.getElementById("live")!);
if (key) start();
else link.value = "refused";
