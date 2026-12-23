// The picture: a card for each session, with its subagents, the resources and
// the person in the hub between them, the lines that join them, and the
// messages that go along those lines.
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import type { Actor, Resource } from "../lib/now.ts";
import { between, layout, wire } from "./layout.ts";
import type { Arrangement, Box, Card, Layout } from "./layout.ts";
import {
  PERSON,
  actorOf,
  actors,
  arrived,
  clock,
  hosts,
  key,
  messages,
  names,
  only,
  resources,
  show,
} from "./state.ts";
import type { Message, Shown } from "./state.ts";
import { touched } from "./touched.ts";
import { callInWords, resourceInWords, saidBy, since, standingInWords } from "./words.ts";

const place = (b: Box) => ({ left: `${b.x}px`, top: `${b.y}px`, width: `${b.w}px`, height: `${b.h}px` });

/** The address of a session's timeline, which this page's server serves. */
export const timelineOf = (session: string): string =>
  `timeline/${encodeURIComponent(session)}/#${new URLSearchParams({ key })}`;

/** The sessions in the picture, those of a project together, in the order
 * they came, the projects where all is quiet last; and each one's subagents. */
function sessions(): { cards: Card[]; subagents: Map<string, Shown[]> } {
  const all = [...actors.value.values()],
    keep = touched.value;
  const subagents = new Map<string, Shown[]>();
  for (const s of all)
    if (s.actor.id !== s.actor.session) subagents.set(s.actor.session, [...(subagents.get(s.actor.session) ?? []), s]);
  // Those at work first: the ones a card has no room for are at rest.
  for (const list of subagents.values()) list.sort((a, b) => Number(a.is === "rests") - Number(b.is === "rests"));
  const cards = all
    .filter((s) => s.actor.id === s.actor.session && (!keep || keep.sessions.has(s.actor.id)))
    .map((s) => ({
      id: s.actor.id,
      project: s.actor.project,
      subagents: (subagents.get(s.actor.id) ?? []).map((x) => x.actor.id),
      quiet: s.quiet && !subagents.get(s.actor.id)?.some((x) => x.is === "works" || x.is === "asks"),
    }));
  const awake = new Set(cards.filter((c) => !c.quiet).map((c) => c.project));
  const projects = [...new Set([...awake, ...cards.map((c) => c.project)])];
  return { cards: projects.flatMap((p) => cards.filter((c) => c.project === p)), subagents };
}

const nameOf = (id: string) => actorOf(id)?.name;

/** What an agent does now, on a line: the call it runs and for how long, or
 * how it stands. */
function Doing({ s, at }: { s: Shown; at: number }) {
  const call = s.calls.at(-1);
  if (!call || s.is === "asks" || s.is === "unknown" || s.is === "rests")
    return (
      <span class="doing">
        <span class="text">{standingInWords(s.actor, s.is, at)}</span>
      </span>
    );
  const others = s.calls.length > 1 ? ` +${s.calls.length - 1}` : "";
  return (
    <span class="doing">
      <span class="text">
        <b>{call.tool}</b> {call.detail}
      </span>
      <span class="time">{`${since(call, at)}${others}`}</span>
    </span>
  );
}

/** A narrower card leaves its host to its title: its name comes first. */
const HOST = 300;

function SessionCard({ s, box, all, subagents }: { s: Shown; box: Box; all: Layout; subagents: readonly Shown[] }) {
  const at = clock.value,
    a = s.actor,
    line = all.detail === "line" || s.quiet,
    more = all.more.get(a.id),
    call = s.calls.at(-1);
  const title = [
    `${a.name} (${a.host}, ${a.project})`,
    call && s.is === "works" ? callInWords(call) : standingInWords(a, s.is, at),
    ...(a.said ? [`${saidBy(a.said, nameOf)}${a.said.text}`] : []),
  ].join("\n");
  return (
    <article class={`card ${s.is}${s.quiet ? " quiet" : ""}${line ? " line" : ""}`} style={place(box)} data-id={a.id}>
      <button
        type="button"
        class="whole"
        aria-pressed={only.value === a.id}
        aria-label={`${a.name}, ${a.host}, ${a.project}: ${call && s.is === "works" ? call.tool : standingInWords(a, s.is, at)}`}
        title={title}
        onClick={() => show(only.value === a.id ? null : a.id)}
      />
      <div class="head">
        <i class="dot" />
        <span class="name">{a.name}</span>
        {line && <Doing s={s} at={at} />}
        {only.value !== null ? (
          <a class="timeline" href={timelineOf(a.id)} target="_blank" rel="noopener">
            Timeline ↗
          </a>
        ) : (
          !line && box.w >= HOST && <span class="host">{a.host}</span>
        )}
      </div>
      {!line && <Doing s={s} at={at} />}
      {!line && all.detail === "full" && (
        <div class="said text">
          {a.said && <span class="who">{saidBy(a.said, nameOf)}</span>}
          {a.said?.text}
        </div>
      )}
      {subagents.map((x) => {
        const b = all.subagents.get(x.actor.id);
        return (
          b && (
            <div
              key={x.actor.id}
              class={`subagent ${x.is}${x.quiet ? " quiet" : ""}`}
              style={{ top: `${b.y - box.y}px`, height: `${b.h}px` }}
              data-id={x.actor.id}
              title={x.actor.name}
            >
              <i class="dot" />
              <span class="name">{x.actor.name}</span>
              <Doing s={x} at={at} />
            </div>
          )
        );
      })}
      {more !== undefined && !line && <div class="more">{`+ ${more} more`}</div>}
      {more !== undefined && line && !s.quiet && <div class="more">{`+ ${more} more`}</div>}
    </article>
  );
}

function ResourceBox({ r, box, low, using }: { r: Resource; box: Box; low: boolean; using: Shown[] }) {
  const at = clock.value,
    name = names.value.get(r.id)!,
    calls = using.flatMap((s) => s.calls.filter((c) => c.uses === r.id)).sort((a, b) => a.t - b.t),
    words = resourceInWords(r, calls, at);
  return (
    <button
      type="button"
      class={`resource${calls.length ? " used" : ""}${r.running ? "" : " stopped"}${low ? " line" : ""}`}
      style={place(box)}
      data-id={r.id}
      aria-pressed={only.value === r.id}
      aria-label={`${name}, ${words}`}
      title={`${name}\n${words}`}
      onClick={() => show(only.value === r.id ? null : r.id)}
    >
      <span class="name">{name}</span>
      {!low && <span class="text">{words}</span>}
      {low && calls.length > 0 && <span class="time">{since(calls[0], at)}</span>}
    </button>
  );
}

/** A message on its way: a dot with a word, along the line between its two
 * ends. One whose end is not in the picture is not shown. */
function Going({ m, d }: { m: Message; d: string }) {
  const el = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
    const going = el.current!.animate(
      still
        ? [
            { offsetDistance: "100%", opacity: 0 },
            { offsetDistance: "100%", opacity: 1, offset: 0.1 },
            { offsetDistance: "100%", opacity: 1, offset: 0.8 },
            { offsetDistance: "100%", opacity: 0 },
          ]
        : [
            { offsetDistance: "0%", opacity: 0 },
            { offsetDistance: "4%", opacity: 1, offset: 0.08 },
            { offsetDistance: "100%", opacity: 1, offset: 0.85 },
            { offsetDistance: "100%", opacity: 0 },
          ],
      { duration: 1600, easing: "ease-in-out" },
    );
    going.onfinish = () => arrived(m);
    return () => going.cancel();
  }, [m]);
  return (
    <div ref={el} class={`message ${m.what}`} style={{ offsetPath: `path("${d}")` }}>
      {m.label}
    </div>
  );
}

/** Takes a message whose ends are not in the picture off the list. */
function Nowhere({ m }: { m: Message }) {
  useEffect(() => arrived(m), [m]);
  return null;
}

function Messages({ all, sessionOf }: { all: Layout; sessionOf: (id: string) => string | undefined }) {
  const at = (id: string): { box: Box; hub: boolean } | null => {
    if (id === PERSON) return { box: all.person, hub: true };
    const resource = all.resources.get(id);
    if (resource) return { box: resource, hub: true };
    const box = all.subagents.get(id) ?? all.cards.get(id) ?? all.cards.get(sessionOf(id) ?? "");
    return box ? { box, hub: false } : null;
  };
  return (
    <>
      {messages.value.map((m) => {
        const [from, to] = [at(m.from), at(m.to)];
        if (!from || !to || from.box === to.box) return <Nowhere key={m.n} m={m} />;
        const d = to.hub
          ? wire(all, from.box, to.box)
          : from.hub
            ? wire(all, to.box, from.box, true)
            : between(from.box, to.box);
        return <Going key={m.n} m={m} d={d} />;
      })}
    </>
  );
}

/** The lines: from each session to the resources it used, those in use now
 * marked, and to the person from one that waits for them. */
function Wires({ all, shown, within }: { all: Layout; shown: Resource[]; within: (session: string) => Shown[] }) {
  const lines: { key: string; d: string; is: string }[] = [];
  for (const [id, box] of all.cards) {
    const agents = within(id);
    for (const r of shown) {
      const to = all.resources.get(r.id);
      const uses = agents.some((s) => s.calls.some((c) => c.uses === r.id));
      // Over one another in a narrow picture, only those in use are told apart.
      if (to && (uses || (!all.narrow && r.sessions.includes(id))))
        lines.push({ key: `${id} ${r.id}`, d: wire(all, box, to), is: uses ? "used" : "" });
    }
    if (agents.some((s) => s.is === "asks"))
      lines.push({ key: `${id} ${PERSON}`, d: wire(all, box, all.person), is: "asks" });
  }
  // Those in use are drawn over the others.
  lines.sort((a, b) => a.is.length - b.is.length);
  return (
    <svg class="wires" aria-hidden="true" height={all.height}>
      {lines.map((l) => (
        <path key={l.key} class={l.is} d={l.d} style={{ d: `path("${l.d}")` }} />
      ))}
    </svg>
  );
}

function Empty() {
  if (!hosts.value.length) return null;
  const names = hosts.value.join(" and ");
  return only.value !== null ? (
    <div class="empty">
      <p>What you kept is no longer in the picture.</p>
      <p class="text">The calls listed below may still show what it did.</p>
    </div>
  ) : (
    <div class="empty">
      <p>No agent is at work.</p>
      <p class="text">{`A session of ${names} shows here within a second or two of its next prompt.`}</p>
    </div>
  );
}

/** For how long a roomier arrangement is to fit before it is taken, in seconds. */
const ROOMIER = 20;
/** The arrangement shown, for which window and what kept alone, and when a
 * roomier one last did not fit. */
let kept: { view: string; as: Arrangement; tight: number } | null = null;

/** The layout: arranged as it was while that fits, so that the cards stay in
 * their places. One that says more, or is wider, is taken once it would have
 * fitted for a while. */
function arranged(
  view: string,
  at: number,
  cards: readonly Card[],
  resources: readonly string[],
  w: number,
  h: number,
  used: number,
): Layout {
  const had = kept?.view === view && at - kept.tight < ROOMIER ? kept : null;
  const all = layout(cards, resources, w, h, had?.as, used);
  kept = { view, as: all.arrangement, tight: had && all.roomier ? had.tight : at };
  return all;
}

export function Stage() {
  const ref = useRef<HTMLElement>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  useLayoutEffect(() => {
    const el = ref.current!;
    const measure = () => setSize({ w: el.clientWidth, h: el.clientHeight });
    measure();
    const seen = new ResizeObserver(measure);
    seen.observe(el);
    return () => seen.disconnect();
  }, []);
  const { cards, subagents } = sessions(),
    keep = touched.value,
    here = new Set(cards.map((c) => c.id));
  // Those the sessions here use come first: the others show while there is
  // room for them.
  const used = (r: Resource) => r.sessions.some((s) => here.has(s));
  const running = resources.value.filter((r) => (keep ? keep.resources.has(r.id) : r.running || used(r)));
  const shown = [...running.filter(used), ...running.filter((r) => !used(r))];
  const margin = size.w < 720 ? 12 : 20;
  const all = arranged(
    `${size.w} ${size.h} ${only.value ?? ""}`,
    clock.value,
    cards,
    shown.map((r) => r.id),
    Math.max(0, size.w - 2 * margin),
    Math.max(0, size.h - 2 * 8),
    running.filter(used).length,
  );
  const others = shown.filter((r) => !all.resources.has(r.id));
  const within = (id: string): Shown[] => {
    const s = actors.value.get(id);
    return s ? [s, ...(subagents.get(id) ?? [])] : [];
  };
  const everyone = cards.flatMap((c) => within(c.id));
  const parentOf = (id: string): string | undefined => (actorOf(id) as Actor | undefined)?.session;
  const empty = !cards.length && !(keep && shown.length);
  return (
    <section class="stage" ref={ref} aria-label="Agents, and the resources they use">
      {empty ? (
        <Empty />
      ) : (
        size.w > 0 && (
          <div class="picture" style={{ height: `${all.height}px`, margin: `8px ${margin}px` }}>
            <Wires all={all} shown={shown} within={within} />
            {all.labels.map((l, i) => (
              <h2 key={`${l.project} ${i}`} style={place(l.box)}>
                {l.project}
              </h2>
            ))}
            <div class="person" style={place(all.person)}>
              You
            </div>
            {shown
              .filter((r) => all.resources.has(r.id))
              .map((r) => (
                <ResourceBox key={r.id} r={r} box={all.resources.get(r.id)!} low={all.low} using={everyone} />
              ))}
            {all.others && (
              <div
                class="others text"
                style={place(all.others.box)}
                title={others.map((r) => names.value.get(r.id)).join("\n")}
              >
                {`+ ${all.others.count} more, not in use`}
              </div>
            )}
            {cards.map((c) => (
              <SessionCard
                key={c.id}
                s={actors.value.get(c.id)!}
                box={all.cards.get(c.id)!}
                all={all}
                subagents={subagents.get(c.id) ?? []}
              />
            ))}
            <Messages all={all} sessionOf={parentOf} />
          </div>
        )
      )}
    </section>
  );
}
