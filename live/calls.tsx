// The latest calls, under the picture: which, by whom, on what, for how long,
// and whether they failed.
import type { Call } from "../lib/now.ts";
import { runs } from "../lib/now.ts";
import { actorOf, calls, clock, link, names, only, show } from "./state.ts";
import { touched } from "./touched.ts";
import { outcome } from "./words.ts";

const time = new Intl.DateTimeFormat(undefined, {
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
});

function Row({ c, resource }: { c: Call; resource: string | undefined }) {
  const agent = actorOf(c.actor),
    session = agent && actorOf(agent.session),
    words = outcome(c, runs(c) ? clock.value : 0);
  return (
    <tr class={c.ok === false ? "failed" : c.lost ? "lost" : runs(c) ? "runs" : ""} data-id={c.id}>
      <td class="at">{time.format(c.t * 1000)}</td>
      <td class="who">
        {agent && (
          <button
            type="button"
            class="plain"
            title={`Keep only what touches ${session?.name ?? agent.name}`}
            onClick={() => show(only.value === agent.session ? null : agent.session)}
          >
            {session && session !== agent ? `${session.name} › ${agent.name}` : agent.name}
          </button>
        )}
      </td>
      <td class="what" title={c.detail}>
        <b title={c.name === c.tool ? undefined : c.name}>{c.tool}</b> {c.detail}
      </td>
      <td class="on">
        {c.uses && resource ? (
          <button type="button" class="plain" title={`Keep only what touches ${resource}`} onClick={() => show(c.uses)}>
            {resource}
          </button>
        ) : (
          c.target
        )}
      </td>
      <td class="took" title={c.why}>
        {c.asks && runs(c) ? `waits for you, ${words}` : words}
        {c.why && <span class="why">{c.why}</span>}
      </td>
    </tr>
  );
}

export function Calls() {
  const keep = touched.value,
    shown = keep ? calls.value.filter(keep.call) : calls.value;
  return (
    <section class="calls" aria-label="Latest calls">
      <table>
        <thead>
          <tr>
            <th class="at">Time</th>
            <th class="who">Agent</th>
            <th class="what">Call</th>
            <th class="on">Resource</th>
            <th class="took">Took</th>
          </tr>
        </thead>
        <tbody>
          {shown.map((c) => (
            <Row key={c.id} c={c} resource={names.value.get(c.uses ?? "")} />
          ))}
        </tbody>
      </table>
      {!shown.length && link.value === "open" && <p class="none">No call yet.</p>}
    </section>
  );
}
